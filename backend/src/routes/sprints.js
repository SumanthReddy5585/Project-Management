import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { parse, dateOnly, toDate, fmtDate, uuid } from '../lib/http.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { projectAccess } from '../policies/access.js';
import { audit } from '../services/audit.js';
import { READ_ONLY_PROJECT } from '../domain/workflow.js';
import { addDays } from '../domain/calendar.js';

/**
 * Sprints: time-boxes (usually two weeks) that the project manager plans tasks and sub-tasks into.
 * Sprints are an execution view: they do not move task dates and are not part of the approved plan.
 */
const r = Router({ mergeParams: true });

async function load(req, write = false) {
  const access = await projectAccess(req.auth, req.params.projectId);
  access.require(write ? 'work.editAny' : 'project.viewInternal');
  if (write && READ_ONLY_PROJECT.has(access.project.status)) throw conflict(`${access.project.status.toLowerCase()} projects are read-only`);
  return access;
}

const out = (s, stats) => ({
  id: s.id, number: s.number, name: s.name, goal: s.goal, startDate: fmtDate(s.startDate), endDate: fmtDate(s.endDate), status: s.status,
  startedAt: s.startedAt, completedAt: s.completedAt, version: s.version, ...stats,
});

async function list(projectId) {
  const [sprints, items] = await Promise.all([
    prisma.sprint.findMany({ where: { projectId }, orderBy: [{ startDate: 'asc' }, { number: 'asc' }] }),
    prisma.workItem.findMany({ where: { projectId, sprintId: { not: null }, type: { in: ['TASK', 'SUBTASK'] }, status: { not: 'CANCELLED' } }, select: { sprintId: true, status: true, estimateHours: true } }),
  ]);
  return sprints.map((s) => {
    const mine = items.filter((i) => i.sprintId === s.id);
    return out(s, { tasks: mine.length, done: mine.filter((i) => i.status === 'DONE').length, hours: mine.reduce((a, i) => a + Number(i.estimateHours ?? 0), 0) });
  });
}

r.get('/sprints', async (req, res) => {
  const a = await load(req);
  const unplanned = await prisma.workItem.count({ where: { projectId: a.project.id, sprintId: null, type: { in: ['TASK', 'SUBTASK'] }, status: { notIn: ['CANCELLED', 'DONE'] } } });
  res.json({ data: await list(a.project.id), unplanned, canManage: a.can('work.editAny') && !READ_ONLY_PROJECT.has(a.project.status), planApproved: Boolean(a.project.planApprovedAt) });
});

const body = z.object({ name: z.string().trim().min(1).max(80).optional(), goal: z.string().trim().max(500).nullable().optional(), startDate: dateOnly, endDate: dateOnly });
const nextNumber = async (tx, projectId) => ((await tx.sprint.aggregate({ where: { projectId }, _max: { number: true } }))._max.number ?? 0) + 1;

r.post('/sprints', async (req, res) => {
  const a = await load(req, true);
  const b = parse(body, req.body);
  if (b.endDate < b.startDate) throw badRequest('A sprint cannot end before it starts');
  const s = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'sprint:' + a.project.id}))`;
    const number = await nextNumber(tx, a.project.id);
    const row = await tx.sprint.create({ data: { projectId: a.project.id, number, name: b.name || `Sprint ${number}`, goal: b.goal ?? null, startDate: toDate(b.startDate), endDate: toDate(b.endDate) } });
    await audit(tx, req.auth, { action: 'sprint.created', entityType: 'Sprint', entityId: row.id, projectId: a.project.id, metadata: { name: row.name } }, req.ip);
    return row;
  });
  res.status(201).json(out(s));
});

/** Create back-to-back sprints of the chosen length from the project start (or after the last sprint) to the planned finish. */
r.post('/sprints/generate', async (req, res) => {
  const a = await load(req, true);
  const { weeks, assign } = parse(z.object({ weeks: z.number().int().min(1).max(6).default(2), assign: z.boolean().default(true) }), req.body ?? {});
  const p = a.project;
  const created = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'sprint:' + p.id}))`;
    const last = await tx.sprint.findFirst({ where: { projectId: p.id }, orderBy: { endDate: 'desc' } });
    const latestTask = await tx.workItem.aggregate({ where: { projectId: p.id, status: { not: 'CANCELLED' } }, _max: { plannedFinish: true } });
    // a project already under way gets sprints from this week on (past work stays without a sprint)
    const today = new Date().toISOString().slice(0, 10);
    const from = [fmtDate(p.plannedStart), today].filter(Boolean).sort().at(-1);
    let start = last ? addDays(fmtDate(last.endDate), 1) : from;
    // sprints start on a Monday
    const dow = new Date(`${start}T00:00:00Z`).getUTCDay();
    if (dow !== 1) start = addDays(start, dow === 0 ? 1 : 8 - dow);
    if (!last && start > from) start = addDays(start, -7);
    const end = [fmtDate(p.plannedFinish), fmtDate(latestTask._max.plannedFinish)].filter(Boolean).sort().at(-1);
    if (!end || start > end) throw badRequest(last ? 'Sprints already cover the whole project' : 'Set the project dates first');
    let number = await nextNumber(tx, p.id);
    const rows = [];
    for (let s = start; s <= end && rows.length < 60; s = addDays(s, weeks * 7)) {
      rows.push(await tx.sprint.create({ data: { projectId: p.id, number, name: `Sprint ${number}`, startDate: toDate(s), endDate: toDate(addDays(s, weeks * 7 - 3)) } })); // Monday to Friday
      number += 1;
    }
    await audit(tx, req.auth, { action: 'sprint.generated', entityType: 'Project', entityId: p.id, projectId: p.id, metadata: { count: rows.length, weeks } }, req.ip);
    return rows;
  });
  const assigned = assign ? await autoAssign(p.id, false) : 0;
  res.status(201).json({ created: created.length, assigned, data: await list(p.id) });
});

/** Put each task without a sprint into the sprint its planned start falls in (sub-tasks follow their own dates). */
async function autoAssign(projectId, overwrite) {
  const [sprints, items] = await Promise.all([
    prisma.sprint.findMany({ where: { projectId, status: { not: 'COMPLETED' } }, orderBy: { startDate: 'asc' } }),
    prisma.workItem.findMany({ where: { projectId, type: { in: ['TASK', 'SUBTASK'] }, status: { notIn: ['CANCELLED', 'DONE'] }, ...(!overwrite && { sprintId: null }), plannedStart: { not: null } }, select: { id: true, plannedStart: true } }),
  ]);
  if (!sprints.length) return 0;
  const pick = (d) => sprints.find((s) => fmtDate(s.startDate) <= d && d <= addDays(fmtDate(s.endDate), 2)) // a weekend after a sprint still counts
    ?? (d < fmtDate(sprints[0].startDate) ? sprints[0] : null);
  const by = new Map();
  for (const i of items) { const s = pick(fmtDate(i.plannedStart)); if (s) by.set(s.id, [...(by.get(s.id) || []), i.id]); }
  let n = 0;
  for (const [sid, ids] of by) n += (await prisma.workItem.updateMany({ where: { id: { in: ids } }, data: { sprintId: sid, version: { increment: 1 } } })).count;
  return n;
}

r.post('/sprints/auto-assign', async (req, res) => {
  const a = await load(req, true);
  const { overwrite } = parse(z.object({ overwrite: z.boolean().default(false) }), req.body ?? {});
  const assigned = await autoAssign(a.project.id, overwrite);
  await audit(prisma, req.auth, { action: 'sprint.auto_assigned', entityType: 'Project', entityId: a.project.id, projectId: a.project.id, metadata: { assigned, overwrite } }, req.ip);
  res.json({ assigned, data: await list(a.project.id) });
});

/** Put tasks (and their sub-tasks that were in the same sprint) into a sprint, or take them out (sprintId null). */
r.put('/sprints/assign', async (req, res) => {
  const a = await load(req, true);
  const { itemIds, sprintId } = parse(z.object({ itemIds: z.array(uuid).min(1).max(500), sprintId: uuid.nullable() }), req.body);
  if (sprintId) {
    const s = await prisma.sprint.findFirst({ where: { id: sprintId, projectId: a.project.id } });
    if (!s) throw notFound('Sprint');
    if (s.status === 'COMPLETED') throw badRequest(`${s.name} is completed; choose an open sprint`);
  }
  const items = await prisma.workItem.findMany({ where: { id: { in: itemIds }, projectId: a.project.id, type: { in: ['TASK', 'SUBTASK'] } }, select: { id: true, sprintId: true } });
  if (items.length !== new Set(itemIds).size) throw badRequest('Only tasks and sub-tasks of this project can go into a sprint');
  const n = await prisma.$transaction(async (tx) => {
    let count = 0;
    for (const it of items) {
      // sub-tasks that were planned with their task move with it; ones placed in another sprint on purpose stay
      const kids = await tx.workItem.updateMany({ where: { parentId: it.id, sprintId: it.sprintId, status: { not: 'CANCELLED' } }, data: { sprintId, version: { increment: 1 } } });
      count += kids.count;
    }
    count += (await tx.workItem.updateMany({ where: { id: { in: items.map((i) => i.id) } }, data: { sprintId, version: { increment: 1 } } })).count;
    await audit(tx, req.auth, { action: 'sprint.assigned', entityType: 'Sprint', entityId: sprintId ?? a.project.id, projectId: a.project.id, metadata: { items: items.length, sprintId } }, req.ip);
    return count;
  });
  res.json({ updated: n });
});

async function sprintOf(a, id) {
  const s = await prisma.sprint.findFirst({ where: { id, projectId: a.project.id } });
  if (!s) throw notFound('Sprint');
  return s;
}

r.patch('/sprints/:sprintId', async (req, res) => {
  const a = await load(req, true);
  const s = await sprintOf(a, req.params.sprintId);
  const b = parse(body.partial().extend({ version: z.number().int() }), req.body);
  const start = b.startDate ?? fmtDate(s.startDate); const end = b.endDate ?? fmtDate(s.endDate);
  if (end < start) throw badRequest('A sprint cannot end before it starts');
  if (s.status === 'COMPLETED' && (b.startDate || b.endDate)) throw badRequest('A completed sprint keeps its dates');
  const n = await prisma.sprint.updateMany({ where: { id: s.id, version: b.version }, data: { ...(b.name && { name: b.name }), ...(b.goal !== undefined && { goal: b.goal }), startDate: toDate(start), endDate: toDate(end), version: { increment: 1 } } });
  if (!n.count) throw conflict('This sprint was changed by someone else. Reload and try again.');
  res.json(out(await prisma.sprint.findUnique({ where: { id: s.id } })));
});

r.delete('/sprints/:sprintId', async (req, res) => {
  const a = await load(req, true);
  const s = await sprintOf(a, req.params.sprintId);
  if (s.status !== 'PLANNED') throw badRequest(`A ${s.status.toLowerCase()} sprint cannot be deleted`);
  await prisma.$transaction(async (tx) => {
    await tx.sprint.delete({ where: { id: s.id } }); // its tasks go back to "no sprint"
    await audit(tx, req.auth, { action: 'sprint.deleted', entityType: 'Sprint', entityId: s.id, projectId: a.project.id, metadata: { name: s.name } }, req.ip);
  });
  res.status(204).end();
});

r.post('/sprints/:sprintId/start', async (req, res) => {
  const a = await load(req, true);
  const s = await sprintOf(a, req.params.sprintId);
  if (!a.project.planApprovedAt) throw badRequest('A sprint can start once the project plan is approved');
  if (s.status !== 'PLANNED') throw badRequest(`${s.name} is already ${s.status.toLowerCase()}`);
  const running = await prisma.sprint.findFirst({ where: { projectId: a.project.id, status: 'ACTIVE' } });
  if (running) throw badRequest(`Complete ${running.name} first — one sprint runs at a time`);
  await prisma.sprint.update({ where: { id: s.id }, data: { status: 'ACTIVE', startedAt: new Date(), version: { increment: 1 } } });
  await audit(prisma, req.auth, { action: 'sprint.started', entityType: 'Sprint', entityId: s.id, projectId: a.project.id, metadata: { name: s.name } }, req.ip);
  res.json({ ok: true, data: await list(a.project.id) });
});

/** Close the running sprint; unfinished work moves to the next sprint, or back to "no sprint". */
r.post('/sprints/:sprintId/complete', async (req, res) => {
  const a = await load(req, true);
  const s = await sprintOf(a, req.params.sprintId);
  if (s.status !== 'ACTIVE') throw badRequest(`Only the running sprint can be completed`);
  const { moveTo } = parse(z.object({ moveTo: z.union([uuid, z.literal('none')]).default('none') }), req.body ?? {});
  const target = moveTo === 'none' ? null : await prisma.sprint.findFirst({ where: { id: moveTo, projectId: a.project.id, status: 'PLANNED' } });
  if (moveTo !== 'none' && !target) throw badRequest('Choose a planned sprint to move the unfinished work to');
  const moved = await prisma.$transaction(async (tx) => {
    const m = await tx.workItem.updateMany({ where: { sprintId: s.id, status: { notIn: ['DONE', 'CANCELLED'] } }, data: { sprintId: target?.id ?? null, version: { increment: 1 } } });
    await tx.sprint.update({ where: { id: s.id }, data: { status: 'COMPLETED', completedAt: new Date(), version: { increment: 1 } } });
    await audit(tx, req.auth, { action: 'sprint.completed', entityType: 'Sprint', entityId: s.id, projectId: a.project.id, metadata: { name: s.name, moved: m.count, to: target?.name ?? null } }, req.ip);
    return m.count;
  });
  res.json({ ok: true, moved, data: await list(a.project.id) });
});

export default r;
