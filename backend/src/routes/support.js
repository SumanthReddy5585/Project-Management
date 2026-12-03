// Support desk extras: canned replies for agents and a knowledge base that clients can search.
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { parse, uuid, partialNoDefaults } from '../lib/http.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { saveUpload, sendFile, uploadMiddleware } from './files.js';
import { orgCan } from '../policies/permissions.js';
import { audit } from '../services/audit.js';
import { publish } from '../services/events.js';

const r = Router();
const staff = (auth) => { if (auth.isCustomer || !orgCan(auth, 'ticket.work')) throw forbidden(); };
const lead = (auth) => ['ADMIN', 'MANAGER'].includes(auth.orgRole);
const id = (v) => { if (!uuid.safeParse(v).success) throw notFound(); return v; };

// ---------- Canned replies ----------
const cannedBody = z.object({ title: z.string().trim().min(2).max(120), body: z.string().trim().min(1).max(10000) });

r.get('/canned-responses', async (req, res) => {
  staff(req.auth);
  const rows = await prisma.cannedResponse.findMany({ where: { organizationId: req.auth.orgId }, orderBy: { title: 'asc' } });
  res.json({ data: rows.map((c) => ({ id: c.id, title: c.title, body: c.body, canEdit: lead(req.auth) || c.createdById === req.auth.userId, updatedAt: c.updatedAt })) });
});

r.post('/canned-responses', async (req, res) => {
  staff(req.auth);
  const b = parse(cannedBody, req.body);
  const c = await prisma.cannedResponse.create({ data: { ...b, organizationId: req.auth.orgId, createdById: req.auth.userId } });
  await audit(prisma, req.auth, { action: 'canned.created', entityType: 'CannedResponse', entityId: c.id }, req.ip);
  res.status(201).json({ id: c.id, title: c.title, body: c.body, canEdit: true });
});

async function ownCanned(req) {
  staff(req.auth);
  const c = await prisma.cannedResponse.findFirst({ where: { id: id(req.params.id), organizationId: req.auth.orgId } });
  if (!c) throw notFound('Canned reply');
  if (!lead(req.auth) && c.createdById !== req.auth.userId) throw forbidden('Only the author or a manager can change this reply');
  return c;
}

r.patch('/canned-responses/:id', async (req, res) => {
  const c = await ownCanned(req);
  const b = parse(partialNoDefaults(cannedBody), req.body);
  const u = await prisma.cannedResponse.update({ where: { id: c.id }, data: b });
  res.json({ id: u.id, title: u.title, body: u.body, canEdit: true });
});

r.delete('/canned-responses/:id', async (req, res) => {
  const c = await ownCanned(req);
  await prisma.cannedResponse.delete({ where: { id: c.id } });
  await audit(prisma, req.auth, { action: 'canned.deleted', entityType: 'CannedResponse', entityId: c.id }, req.ip);
  res.status(204).end();
});

// ---------- Knowledge base ----------
// Articles and documents. Clients see published articles shared with them; the team sees everything.
// a project's articles are for that project's client only
const articleWhere = (auth) => (auth.isCustomer ? { organizationId: auth.orgId, published: true, visibility: 'PUBLIC',
  OR: [{ projectId: null }, { project: { customerCompanyId: auth.customerCompanyId ?? '00000000-0000-0000-0000-000000000000' } }] } : { organizationId: auth.orgId });
const articleOut = (a, auth, ctx = {}, full = false) => ({
  id: a.id, title: a.title, category: a.category, published: a.published, createdAt: a.createdAt, updatedAt: a.updatedAt, views: a.views,
  excerpt: (() => { const t = a.body.replace(/\s+/g, ' '); return t.length > 180 ? `${t.slice(0, 180).replace(/\s+\S*$/, '')}…` : t; })(),
  file: a.fileId && ctx.files?.get(a.fileId) ? { id: a.fileId, name: ctx.files.get(a.fileId).originalName, size: ctx.files.get(a.fileId).size, mimeType: ctx.files.get(a.fileId).mimeType } : null,
  project: a.projectId && ctx.projects?.get(a.projectId) ? { id: a.projectId, code: ctx.projects.get(a.projectId).code, name: ctx.projects.get(a.projectId).name } : null,
  ...(full && { body: a.body }),
  ...(!auth.isCustomer && { visibility: a.visibility, authorId: a.authorId, authorName: ctx.names?.get(a.authorId) ?? null, helpfulYes: a.helpfulYes, helpfulNo: a.helpfulNo,
    ticket: a.ticketId && ctx.tickets?.get(a.ticketId) ? { id: a.ticketId, number: ctx.tickets.get(a.ticketId).number } : null }),
});
const articleBody = z.object({ title: z.string().trim().min(3).max(200), body: z.string().trim().min(1).max(50000), category: z.string().trim().min(1).max(60).default('General'),
  visibility: z.enum(['PUBLIC', 'INTERNAL']).default('PUBLIC'), published: z.boolean().default(false), projectId: uuid.nullable().optional() });

async function context(rows, auth) {
  const ids = (k) => [...new Set(rows.map((a) => a[k]).filter(Boolean))];
  const [users, files, projects, tickets] = await Promise.all([
    auth.isCustomer ? [] : prisma.user.findMany({ where: { id: { in: ids('authorId') } }, select: { id: true, name: true } }),
    prisma.fileObject.findMany({ where: { id: { in: ids('fileId') }, deletedAt: null }, select: { id: true, originalName: true, size: true, mimeType: true } }),
    prisma.project.findMany({ where: { id: { in: ids('projectId') } }, select: { id: true, code: true, name: true } }),
    auth.isCustomer ? [] : prisma.ticket.findMany({ where: { id: { in: ids('ticketId') } }, select: { id: true, number: true } }),
  ]);
  const m = (xs) => new Map(xs.map((x) => [x.id, x]));
  return { names: new Map(users.map((u) => [u.id, u.name])), files: m(files), projects: m(projects), tickets: m(tickets) };
}

async function checkProject(auth, projectId) {
  if (!projectId) return;
  const p = await prisma.project.findFirst({ where: { id: projectId, organizationId: auth.orgId }, select: { id: true } });
  if (!p) throw badRequest('Unknown project');
}

r.get('/kb/articles', async (req, res) => {
  const q = parse(z.object({ q: z.string().max(100).optional(), category: z.string().max(60).optional(), projectId: z.union([uuid, z.literal('none')]).optional(),
    authorId: uuid.optional(), kind: z.enum(['documents', 'articles', 'resolutions']).optional() }), req.query);
  const base = articleWhere(req.auth);
  const where = { ...base, ...(q.category && { category: q.category }),
    ...(q.projectId && { projectId: q.projectId === 'none' ? null : q.projectId }),
    ...(q.authorId && !req.auth.isCustomer && { authorId: q.authorId }),
    ...(q.kind === 'documents' && { fileId: { not: null } }), ...(q.kind === 'articles' && { fileId: null }), ...(q.kind === 'resolutions' && !req.auth.isCustomer && { ticketId: { not: null } }),
    // every word must appear in the title or body, in any order ("password reset" finds "How to reset your password")
    ...(q.q && { AND: q.q.trim().split(/\s+/).slice(0, 6).map((w) => ({ OR: [{ title: { contains: w, mode: 'insensitive' } }, { body: { contains: w, mode: 'insensitive' } }] })) }) };
  const rows = await prisma.knowledgeArticle.findMany({ where, orderBy: [{ published: 'desc' }, { updatedAt: 'desc' }], take: 300 });
  const [cats, authors, projects, docs] = await Promise.all([
    prisma.knowledgeArticle.groupBy({ by: ['category'], where: base, _count: { _all: true } }),
    req.auth.isCustomer ? [] : prisma.knowledgeArticle.groupBy({ by: ['authorId'], where: base, _count: { _all: true } }),
    prisma.knowledgeArticle.groupBy({ by: ['projectId'], where: base, _count: { _all: true } }),
    prisma.knowledgeArticle.count({ where: { ...base, fileId: { not: null } } }),
  ]);
  const ctx = await context(rows, req.auth);
  const people = req.auth.isCustomer ? [] : await prisma.user.findMany({ where: { id: { in: authors.map((x) => x.authorId) } }, select: { id: true, name: true } });
  const projs = await prisma.project.findMany({ where: { id: { in: projects.map((x) => x.projectId).filter(Boolean) } }, select: { id: true, code: true, name: true } });
  res.json({
    data: rows.map((a) => articleOut(a, req.auth, ctx)),
    categories: cats.map((c) => ({ name: c.category, count: c._count._all })).sort((a, b) => a.name.localeCompare(b.name)),
    authors: people.map((u) => ({ id: u.id, name: u.name, count: authors.find((x) => x.authorId === u.id)._count._all })).sort((a, b) => a.name.localeCompare(b.name)),
    projects: projs.map((p) => ({ ...p, count: projects.find((x) => x.projectId === p.id)._count._all })).sort((a, b) => a.code.localeCompare(b.code)),
    totals: { all: cats.reduce((t, c) => t + c._count._all, 0), documents: docs },
  });
});

r.get('/kb/articles/:id', async (req, res) => {
  const a = await prisma.knowledgeArticle.findFirst({ where: { id: id(req.params.id), ...articleWhere(req.auth) } });
  if (!a) throw notFound('Article');
  if (a.published) await prisma.knowledgeArticle.update({ where: { id: a.id }, data: { views: { increment: 1 } } });
  res.json({ ...articleOut(a, req.auth, await context([a], req.auth), true), canEdit: !req.auth.isCustomer && orgCan(req.auth, 'ticket.work'), canDelete: lead(req.auth) });
});

/** The document attached to an article (served to whoever may read the article). */
r.get('/kb/articles/:id/file', async (req, res) => {
  const a = await prisma.knowledgeArticle.findFirst({ where: { id: id(req.params.id), ...articleWhere(req.auth) } });
  if (!a?.fileId) throw notFound('Document');
  const f = await prisma.fileObject.findFirst({ where: { id: a.fileId, organizationId: req.auth.orgId, deletedAt: null } });
  if (!f) throw notFound('Document');
  await sendFile(req, res, f);
});

/** Attach (or replace) the document of an article. */
r.post('/kb/articles/:id/file', uploadMiddleware.single('file'), async (req, res) => {
  staff(req.auth);
  const a = await prisma.knowledgeArticle.findFirst({ where: { id: id(req.params.id), organizationId: req.auth.orgId } });
  if (!a) throw notFound('Article');
  if (!req.file) throw badRequest('Choose a document to upload');
  const f = await saveUpload(req.auth, req.file, { visibility: a.visibility });
  await prisma.knowledgeArticle.update({ where: { id: a.id }, data: { fileId: f.id } });
  await audit(prisma, req.auth, { action: 'kb.document_uploaded', entityType: 'KnowledgeArticle', entityId: a.id, metadata: { name: f.originalName } }, req.ip);
  publish({ orgId: req.auth.orgId, type: 'kb.changed', actorId: req.auth.userId });
  res.status(201).json({ id: f.id, name: f.originalName, size: f.size });
});

r.post('/kb/articles', async (req, res) => {
  staff(req.auth);
  const b = parse(articleBody, req.body);
  await checkProject(req.auth, b.projectId);
  const a = await prisma.knowledgeArticle.create({ data: { ...b, projectId: b.projectId ?? null, organizationId: req.auth.orgId, authorId: req.auth.userId } });
  await audit(prisma, req.auth, { action: 'kb.created', entityType: 'KnowledgeArticle', entityId: a.id, metadata: { title: a.title } }, req.ip);
  publish({ orgId: req.auth.orgId, type: 'kb.changed', actorId: req.auth.userId });
  res.status(201).json(articleOut(a, req.auth, {}, true));
});

r.patch('/kb/articles/:id', async (req, res) => {
  staff(req.auth);
  const a = await prisma.knowledgeArticle.findFirst({ where: { id: id(req.params.id), organizationId: req.auth.orgId } });
  if (!a) throw notFound('Article');
  const b = parse(partialNoDefaults(articleBody), req.body);
  if ('projectId' in b) await checkProject(req.auth, b.projectId);
  const u = await prisma.knowledgeArticle.update({ where: { id: a.id }, data: b });
  if (b.visibility && u.fileId) await prisma.fileObject.updateMany({ where: { id: u.fileId, ticketId: null, workItemId: null }, data: { visibility: b.visibility } });
  await audit(prisma, req.auth, { action: 'kb.updated', entityType: 'KnowledgeArticle', entityId: a.id, metadata: { fields: Object.keys(b) } }, req.ip);
  publish({ orgId: req.auth.orgId, type: 'kb.changed', actorId: req.auth.userId });
  res.json(articleOut(u, req.auth, await context([u], req.auth), true));
});

r.delete('/kb/articles/:id', async (req, res) => {
  if (!lead(req.auth)) throw forbidden('Only managers can delete articles');
  const a = await prisma.knowledgeArticle.findFirst({ where: { id: id(req.params.id), organizationId: req.auth.orgId } });
  if (!a) throw notFound('Article');
  await prisma.knowledgeArticle.delete({ where: { id: a.id } });
  await audit(prisma, req.auth, { action: 'kb.deleted', entityType: 'KnowledgeArticle', entityId: a.id, metadata: { title: a.title } }, req.ip);
  res.status(204).end();
});

r.post('/kb/articles/:id/feedback', async (req, res) => {
  const { helpful } = parse(z.object({ helpful: z.boolean() }), req.body);
  const a = await prisma.knowledgeArticle.findFirst({ where: { id: id(req.params.id), ...articleWhere(req.auth), published: true } });
  if (!a) throw notFound('Article');
  await prisma.knowledgeArticle.update({ where: { id: a.id }, data: helpful ? { helpfulYes: { increment: 1 } } : { helpfulNo: { increment: 1 } } });
  res.json({ ok: true });
});

export default r;
