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
  access.require(write ? 'sprint.manage' : 'project.viewInternal');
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
  res.json({ data: await list(a.project.id), unplanned, canManage: a.can('sprint.manage') && !READ_ONLY_PROJECT.has(a.project.status), planApproved: Boolean(a.project.planApprovedAt) });
});

const body = z.object({ name: z.string().trim().min(1).max(80).optional(), goal: z.string().trim().max(500).nullable().optional(), startDate: dateOnly, endDate: dateOnly });
const nextNumber = async (tx, projectId) => ((await tx.sprint.aggregate({ where: { projectId }, _max: { number: true } }))._max.number ?? 0) + 1;

const needApproved = (a) => { if (!a.project.planApprovedAt) throw badRequest('Sprints are created once the project director approves the plan'); };

r.post('/sprints', async (req, res) => {
  const a = await load(req, true);
  needApproved(a);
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
  needApproved(a);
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

const UNFINISHED = { notIn: ['DONE', 'CANCELLED'] };

/** Everything needed to review a sprint before closing it: its tasks, which are done, which are still open. */
r.get('/sprints/:sprintId/review', async (req, res) => {
  const a = await load(req);
  const s = await sprintOf(a, req.params.sprintId);
  const items = await prisma.workItem.findMany({
    where: { sprintId: s.id, type: { in: ['TASK', 'SUBTASK'] } },
    orderBy: [{ status: 'asc' }, { number: 'asc' }],
    select: { id: true, number: true, title: true, type: true, status: true, estimateHours: true, plannedFinish: true, actualFinish: true,
      parent: { select: { title: true } }, assigneeId: true },
  });
  const logged = await prisma.timeEntry.groupBy({ by: ['workItemId'], where: { workItemId: { in: items.map((i) => i.id) } }, _sum: { hours: true } });
  const hrs = new Map(logged.map((l) => [l.workItemId, Number(l._sum.hours ?? 0)]));
  const people = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(items.map((i) => i.assigneeId).filter(Boolean))] } }, select: { id: true, name: true } })).map((u) => [u.id, u]));
  const tasks = items.map((i) => ({ id: i.id, number: i.number, title: i.title, type: i.type, status: i.status, parentTitle: i.parent?.title ?? null,
    assignee: people.get(i.assigneeId) ?? null, estimateHours: i.estimateHours == null ? null : Number(i.estimateHours), loggedHours: hrs.get(i.id) ?? 0,
    plannedFinish: fmtDate(i.plannedFinish), actualFinish: fmtDate(i.actualFinish), done: i.status === 'DONE', cancelled: i.status === 'CANCELLED' }));
  const later = await prisma.sprint.findMany({ where: { projectId: a.project.id, status: 'PLANNED', id: { not: s.id } }, orderBy: { startDate: 'asc' } });
  const counted = tasks.filter((t) => !t.cancelled);
  const carried = Array.isArray(s.carriedOver) ? s.carriedOver : [];
  const cw = new Map((await prisma.workItem.findMany({ where: { id: { in: carried.map((c) => c.id) } }, select: { id: true, number: true, title: true, status: true, assigneeId: true } })).map((w) => [w.id, w]));
  res.json({
    sprint: out(s, { tasks: counted.length, done: counted.filter((t) => t.done).length }),
    tasks, pending: counted.filter((t) => !t.done).length,
    carriedOver: carried.filter((c) => cw.has(c.id)).map((c) => ({ ...c, number: cw.get(c.id).number, title: cw.get(c.id).title, statusNow: cw.get(c.id).status })),
    nextSprints: later.filter((x) => fmtDate(x.startDate) >= fmtDate(s.startDate)).map((x) => out(x)),
    canManage: a.can('sprint.manage') && !READ_ONLY_PROJECT.has(a.project.status),
  });
});

/**
 * Move the unfinished tasks of a sprint to a later planned sprint ("new" creates the next sprint, same length).
 * Only after this can the sprint be completed.
 */
r.post('/sprints/:sprintId/carry-over', async (req, res) => {
  const a = await load(req, true);
  const s = await sprintOf(a, req.params.sprintId);
  if (s.status === 'COMPLETED') throw badRequest(`${s.name} is already completed`);
  const { to, itemIds } = parse(z.object({ to: z.union([uuid, z.literal('new')]), itemIds: z.array(uuid).max(500).optional() }), req.body ?? {});
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'sprint:' + a.project.id}))`;
    let target;
    if (to === 'new') {
      const last = await tx.sprint.findFirst({ where: { projectId: a.project.id }, orderBy: { endDate: 'desc' } });
      const days = Math.round((s.endDate - s.startDate) / 86400000);
      let start = addDays(fmtDate(last.endDate), 1);
      while (new Date(`${start}T00:00:00Z`).getUTCDay() !== 1) start = addDays(start, 1);
      const number = await nextNumber(tx, a.project.id);
      target = await tx.sprint.create({ data: { projectId: a.project.id, number, name: `Sprint ${number}`, startDate: toDate(start), endDate: toDate(addDays(start, days)) } });
    } else {
      target = await tx.sprint.findFirst({ where: { id: to, projectId: a.project.id } });
      if (!target || target.id === s.id) throw badRequest('Choose another sprint');
      if (target.status !== 'PLANNED') throw badRequest(`Unfinished work can only move to a planned sprint; ${target.name} is ${target.status.toLowerCase()}`);
    }
    const open = await tx.workItem.findMany({ where: { sprintId: s.id, status: UNFINISHED, ...(itemIds && { id: { in: itemIds } }) }, select: { id: true, status: true } });
    if (!open.length) throw badRequest('There are no unfinished tasks to move');
    await tx.workItem.updateMany({ where: { id: { in: open.map((i) => i.id) } }, data: { sprintId: target.id, version: { increment: 1 } } });
    const at = new Date().toISOString();
    const prev = Array.isArray(s.carriedOver) ? s.carriedOver.filter((c) => !open.some((o) => o.id === c.id)) : [];
    await tx.sprint.update({ where: { id: s.id }, data: { carriedOver: [...prev, ...open.map((o) => ({ id: o.id, status: o.status, toSprintId: target.id, toName: target.name, at }))], version: { increment: 1 } } });
    await audit(tx, req.auth, { action: 'sprint.carried_over', entityType: 'Sprint', entityId: s.id, projectId: a.project.id, metadata: { name: s.name, moved: open.length, to: target.name } }, req.ip);
    return { moved: open.length, to: out(target) };
  });
  res.json(result);
});

/** Close the running sprint. Every task in it must be done (or cancelled); move the rest to another sprint first. */
r.post('/sprints/:sprintId/complete', async (req, res) => {
  const a = await load(req, true);
  const s = await sprintOf(a, req.params.sprintId);
  if (s.status !== 'ACTIVE') throw badRequest('Only the running sprint can be completed');
  const open = await prisma.workItem.count({ where: { sprintId: s.id, status: UNFINISHED } });
  if (open) throw conflict(`${open} task${open === 1 ? ' is' : 's are'} not finished. Move ${open === 1 ? 'it' : 'them'} to the next sprint before completing ${s.name}.`, { pending: open });
  await prisma.$transaction(async (tx) => {
    const n = await tx.sprint.updateMany({ where: { id: s.id, status: 'ACTIVE' }, data: { status: 'COMPLETED', completedAt: new Date(), version: { increment: 1 } } });
    if (!n.count) throw conflict('This sprint was changed by someone else. Reload and try again.');
    await audit(tx, req.auth, { action: 'sprint.completed', entityType: 'Sprint', entityId: s.id, projectId: a.project.id, metadata: { name: s.name, carriedOver: (s.carriedOver || []).length } }, req.ip);
  });
  res.json({ ok: true, data: await list(a.project.id) });
});

export default r;
