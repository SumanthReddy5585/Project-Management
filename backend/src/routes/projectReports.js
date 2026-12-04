import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { parse, dateOnly, fmtDate } from '../lib/http.js';
import { badRequest, notFound } from '../lib/errors.js';
import { projectAccess, requireOrg } from '../policies/access.js';
import { rollup } from '../domain/progress.js';
import { addDays } from '../domain/calendar.js';
import { scheduleSummary } from '../services/planVariance.js';
import { projectBudget } from '../services/budget.js';

/**
 * Project reports: a period report (a week, a month or the whole project so far) and a sprint report.
 * Every figure is computed here from the live data so the screen, the PDF and the Excel file agree.
 */
const r = Router({ mergeParams: true });

const STATUS = ['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED', 'DONE'];
const WORK = new Set(['TASK', 'SUBTASK']);
const OPEN_TICKET = ['NEW', 'OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER'];
const r1 = (n) => Math.round((n || 0) * 10) / 10;
const todayISO = () => new Date().toISOString().slice(0, 10);
const days = (from, to) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; };
const isWeekday = (d) => { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6; };

async function load(req) {
  requireOrg(req.auth, 'reports.project'); // employees do not get reports
  const a = await projectAccess(req.auth, req.params.projectId);
  a.require('project.viewInternal');
  return a;
}

/** Everything a report needs about the project's work, people and time. */
async function base(a) {
  const p = a.project;
  const [rows, members, sched] = await Promise.all([
    prisma.workItem.findMany({ where: { projectId: p.id }, select: { id: true, parentId: true, phaseId: true, sprintId: true, type: true, number: true, title: true, status: true, priority: true,
      percentComplete: true, assigneeId: true, plannedStart: true, plannedFinish: true, actualStart: true, actualFinish: true, estimateHours: true, customerVisible: true } }),
    prisma.projectMember.findMany({ where: { projectId: p.id, role: { not: 'CUSTOMER' } }, include: { user: { select: { id: true, name: true, title: true } } } }),
    scheduleSummary(p),
  ]);
  const customer = p.customerCompanyId ? (await prisma.customerCompany.findUnique({ where: { id: p.customerCompanyId }, select: { name: true } }))?.name ?? null : null;
  const items = rows.map((i) => ({ ...i, plannedStart: fmtDate(i.plannedStart), plannedFinish: fmtDate(i.plannedFinish), actualStart: fmtDate(i.actualStart), actualFinish: fmtDate(i.actualFinish),
    estimateHours: i.estimateHours == null ? null : Number(i.estimateHours) }));
  const people = new Map(members.map((m) => [m.userId, { id: m.userId, name: m.user.name, title: m.user.title, role: m.role }]));
  const missing = [...new Set(items.map((i) => i.assigneeId).filter((id) => id && !people.has(id)))];
  if (missing.length) for (const u of await prisma.user.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, title: true } })) people.set(u.id, { ...u, role: 'FORMER' });
  const roll = rollup(items);
  const parent = new Map(items.map((i) => [i.id, i.title]));
  const row = (i) => ({ id: i.id, key: `${p.code}-${i.number}`, title: i.title, type: i.type, parentTitle: i.parentId ? parent.get(i.parentId) ?? null : null, status: i.status, priority: i.priority,
    assignee: people.get(i.assigneeId)?.name ?? null, plannedStart: i.plannedStart, plannedFinish: i.plannedFinish, actualFinish: i.actualFinish, estimateHours: i.estimateHours });
  return { p, items, people, roll, sched, row, customer };
}

function header(a, b, extra = {}) {
  const { p, sched, roll } = b;
  return {
    project: { id: p.id, code: p.code, name: p.name, status: p.status, health: p.health, plannedStart: fmtDate(p.plannedStart), plannedFinish: fmtDate(p.plannedFinish),
      customer: b.customer, priority: p.priority, manager: b.people.get(p.managerId)?.name ?? null, director: b.people.get(p.directorId)?.name ?? null, planApproved: Boolean(p.planApprovedAt),
      progress: Math.round(sched?.actualPct ?? roll.project.percent ?? 0) },
    schedule: sched && { status: sched.status, finishVariance: sched.finishVariance, originalFinish: sched.originalFinish, forecastFinish: sched.forecastFinish, plannedPct: sched.plannedPct, actualPct: sched.actualPct, delayed: sched.delayed },
    generatedAt: new Date().toISOString(), ...extra,
  };
}

async function hoursIn(projectId, from, to, itemIds) {
  const entries = await prisma.timeEntry.findMany({ where: { projectId, date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) }, ...(itemIds && { workItemId: { in: itemIds } }) },
    select: { userId: true, workItemId: true, date: true, hours: true, billable: true } });
  return entries.map((e) => ({ ...e, date: fmtDate(e.date), hours: Number(e.hours) }));
}

/** Cumulative scope / planned / done at the end of each bucket — the burn-up behind "are we keeping up with the plan?". */
function burnup(work, ends) {
  const today = todayISO();
  return ends.map((e, k) => ({ date: e, scope: work.length, planned: work.filter((i) => i.plannedFinish && i.plannedFinish <= e).length,
    // "done" is only known up to today; the plan line carries on to the finish
    done: k > 0 && ends[k - 1] >= today ? null : work.filter((i) => i.status === 'DONE' && (i.actualFinish || i.plannedFinish) && (i.actualFinish || i.plannedFinish) <= e).length }));
}

/** A week, a month or the project so far. */
r.get('/reports/period', async (req, res) => {
  const a = await load(req);
  const q = parse(z.object({ from: dateOnly, to: dateOnly, kind: z.enum(['week', 'month', 'project']).default('week') }), req.query);
  if (q.to < q.from) throw badRequest('The period ends before it starts');
  if ((Date.parse(q.to) - Date.parse(q.from)) / 864e5 > 800) throw badRequest('Choose a period of at most two years');
  const b = await base(a);
  const { items, people, row, p } = b;
  const { from, to } = q;
  const today = todayISO();
  const len = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  const nextTo = addDays(to, q.kind === 'month' ? 31 : 7);
  const work = items.filter((i) => WORK.has(i.type) && i.status !== 'CANCELLED');
  const inRange = (d) => d && d >= from && d <= to;

  const completed = work.filter((i) => i.status === 'DONE' && inRange(i.actualFinish)).sort((x, y) => x.actualFinish.localeCompare(y.actualFinish));
  const plannedInPeriod = work.filter((i) => inRange(i.plannedFinish));
  const missed = plannedInPeriod.filter((i) => i.status !== 'DONE' && i.plannedFinish < today);
  const inProgress = work.filter((i) => ['IN_PROGRESS', 'IN_REVIEW'].includes(i.status));
  const blocked = work.filter((i) => i.status === 'BLOCKED');
  const overdueNow = work.filter((i) => i.status !== 'DONE' && i.plannedFinish && i.plannedFinish < today);
  const upcoming = work.filter((i) => i.status !== 'DONE' && i.plannedFinish && i.plannedFinish > to && i.plannedFinish <= nextTo).sort((x, y) => x.plannedFinish.localeCompare(y.plannedFinish));
  const milestones = items.filter((i) => i.type === 'MILESTONE' && i.status !== 'CANCELLED' && (inRange(i.plannedFinish) || inRange(i.actualFinish)))
    .map((m) => ({ ...row(m), state: m.status === 'DONE' ? (m.actualFinish && m.plannedFinish && m.actualFinish > m.plannedFinish ? 'MET_LATE' : 'MET') : m.plannedFinish < today ? 'MISSED' : 'DUE' }));

  const entries = await hoursIn(p.id, from, to);
  const total = entries.reduce((s, e) => s + e.hours, 0);
  const billable = entries.filter((e) => e.billable).reduce((s, e) => s + e.hours, 0);
  // hours over time: by day for a week, by week otherwise
  const buckets = q.kind === 'week' || len <= 14
    ? days(from, to).map((d) => ({ label: d, from: d, to: d }))
    : (() => { const out = []; for (let d = from; d <= to; d = addDays(d, 7)) out.push({ label: d, from: d, to: [addDays(d, 6), to].sort()[0] }); return out; })();
  const bucket = q.kind === 'week' || len <= 14 ? 'day' : 'week';
  const series = buckets.map((bk) => ({ label: bk.label, hours: r1(entries.filter((e) => e.date >= bk.from && e.date <= bk.to).reduce((s, e) => s + e.hours, 0)),
    completed: completed.filter((i) => i.actualFinish >= bk.from && i.actualFinish <= bk.to).length }));

  const byPerson = new Map();
  const person = (id) => { if (!byPerson.has(id)) byPerson.set(id, { id, name: people.get(id)?.name ?? 'Unknown', title: people.get(id)?.title ?? null, hours: 0, billable: 0, completed: 0, open: 0, overdue: 0 }); return byPerson.get(id); };
  for (const e of entries) { const x = person(e.userId); x.hours += e.hours; if (e.billable) x.billable += e.hours; }
  for (const i of completed) if (i.assigneeId) person(i.assigneeId).completed += 1;
  for (const i of work) if (i.assigneeId && i.status !== 'DONE') { const x = person(i.assigneeId); x.open += 1; if (i.plannedFinish && i.plannedFinish < today) x.overdue += 1; }
  const team = [...byPerson.values()].map((x) => ({ ...x, hours: r1(x.hours), billable: r1(x.billable) })).filter((x) => x.hours || x.completed || x.open).sort((x, y) => y.hours - x.hours || y.completed - x.completed);

  const byTask = new Map();
  for (const e of entries) { const k = e.workItemId || 'general'; byTask.set(k, (byTask.get(k) || 0) + e.hours); }
  const itemById = new Map(items.map((i) => [i.id, i]));
  const topTasks = [...byTask.entries()].sort((x, y) => y[1] - x[1]).slice(0, 10)
    .map(([id, h]) => (id === 'general' ? { id, key: p.code, title: 'General time (meetings, admin)', hours: r1(h) } : { ...row(itemById.get(id) || { id, number: '?', title: 'Removed task' }), hours: r1(h) }));

  const [opened, resolved, openNow] = await Promise.all([
    prisma.ticket.count({ where: { projectId: p.id, createdAt: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(`${addDays(to, 1)}T00:00:00Z`) } } }),
    prisma.ticket.count({ where: { projectId: p.id, resolvedAt: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(`${addDays(to, 1)}T00:00:00Z`) } } }),
    prisma.ticket.count({ where: { projectId: p.id, status: { in: OPEN_TICKET } } }),
  ]);
  const registers = a.can('register.view') ? await Promise.all([
    prisma.risk.findMany({ where: { projectId: p.id, status: { not: 'CLOSED' } }, orderBy: { createdAt: 'desc' }, take: 20 }),
    prisma.issue.findMany({ where: { projectId: p.id, status: { not: 'CLOSED' } }, orderBy: { createdAt: 'desc' }, take: 20 }),
  ]) : [[], []];
  const status = Object.fromEntries(STATUS.map((s) => [s, work.filter((i) => i.status === s).length]));
  const allLogged = await prisma.timeEntry.groupBy({ by: ['workItemId'], where: { projectId: p.id }, _sum: { hours: true } });
  const loggedBy = new Map(allLogged.map((x) => [x.workItemId, Number(x._sum.hours ?? 0)]));
  const phases = (await prisma.phase.findMany({ where: { projectId: p.id }, orderBy: { sortOrder: 'asc' } })).map((ph) => ({ id: ph.id, name: ph.name, progress: Math.round(b.roll.phase(ph.id).percent ?? 0),
    tasks: work.filter((i) => i.phaseId === ph.id).length, done: work.filter((i) => i.phaseId === ph.id && i.status === 'DONE').length,
    start: work.filter((i) => i.phaseId === ph.id).map((i) => i.plannedStart).filter(Boolean).sort()[0] ?? fmtDate(ph.plannedStart),
    estimate: r1(work.filter((i) => i.phaseId === ph.id).reduce((t, i) => t + (i.estimateHours || 0), 0)),
    logged: r1(items.filter((i) => i.phaseId === ph.id).reduce((t, i) => t + (loggedBy.get(i.id) || 0), 0)),
    finish: work.filter((i) => i.phaseId === ph.id).map((i) => i.plannedFinish).filter(Boolean).sort().at(-1) ?? fmtDate(ph.plannedFinish) }));
  // budget — confidential: project director and administrators only
  const budget = a.can('project.financials') ? await projectBudget(p) : null;
  const periodCost = budget && q.kind !== 'project' ? await projectBudget(p, { from, to }) : null;
  // burn-up: whole project by week for the summary; inside the period otherwise
  const ends = q.kind === 'project'
    ? (() => { // whole plan, week by week, through the planned finish (or the last task's finish)
      const s0 = fmtDate(p.plannedStart); const last = [to, fmtDate(p.plannedFinish), ...work.map((i) => i.plannedFinish).filter(Boolean)].sort().at(-1);
      const out = []; for (let d = addDays(s0, 6); d < last; d = addDays(d, 7)) out.push(d); out.push(last);
      if (!out.includes(to)) { out.push(to); out.sort(); } return out;
    })()
    : buckets.map((bk) => bk.to);
  const loggedTotal = [...loggedBy.values()].reduce((t, v) => t + v, 0);

  res.json({
    ...header(a, b, { kind: q.kind, from, to }),
    totals: {
      completed: completed.length, plannedInPeriod: plannedInPeriod.length, plannedDone: plannedInPeriod.filter((i) => i.status === 'DONE').length,
      onTime: completed.filter((i) => i.plannedFinish && i.actualFinish <= i.plannedFinish).length, missed: missed.length, inProgress: inProgress.length, blocked: blocked.length,
      overdueNow: overdueNow.length, hours: r1(total), billableHours: r1(billable), estimateTotal: r1(work.reduce((s, i) => s + (i.estimateHours || 0), 0)),
      tasksTotal: work.length, tasksDone: status.DONE, ticketsOpened: opened, ticketsResolved: resolved, ticketsOpen: openNow,
      loggedTotal: r1(loggedTotal), remainingEstimate: r1(work.filter((i) => i.status !== 'DONE').reduce((t, i) => t + (i.estimateHours || 0), 0)),
    },
    ...(budget && { budget: { ...budget, period: periodCost && { hours: periodCost.hours, spent: periodCost.spent, people: periodCost.people } } }),
    burnup: burnup(work, ends),
    status, series, bucket, team, topTasks, phases, milestones,
    completed: completed.map((i) => ({ ...row(i), onTime: !i.plannedFinish || i.actualFinish <= i.plannedFinish })),
    missed: missed.map(row), inProgress: inProgress.map(row), blocked: blocked.map(row), overdue: overdueNow.sort((x, y) => x.plannedFinish.localeCompare(y.plannedFinish)).map(row), upcoming: upcoming.map(row),
    risks: registers[0].map((x) => ({ id: x.id, title: x.title, score: x.probability * x.impact, probability: x.probability, impact: x.impact, owner: people.get(x.ownerId)?.name ?? null, mitigation: x.mitigation })).sort((x, y) => y.score - x.score),
    issues: registers[1].map((x) => ({ id: x.id, title: x.title, severity: x.severity, owner: people.get(x.ownerId)?.name ?? null, targetDate: fmtDate(x.targetDate) })).sort((x, y) => y.severity - x.severity),
  });
});

/** A sprint: what was committed, what got done, what moved on, who did it and how the work burned down. */
r.get('/reports/sprint/:sprintId', async (req, res) => {
  const a = await load(req);
  const s = await prisma.sprint.findFirst({ where: { id: req.params.sprintId, projectId: a.project.id } });
  if (!s) throw notFound('Sprint');
  const b = await base(a);
  const { items, people, row, p } = b;
  const from = fmtDate(s.startDate); const to = fmtDate(s.endDate);
  const carried = Array.isArray(s.carriedOver) ? s.carriedOver : [];
  const carriedIds = new Set(carried.map((c) => c.id));
  const inSprint = items.filter((i) => i.sprintId === s.id && WORK.has(i.type) && i.status !== 'CANCELLED');
  const moved = items.filter((i) => carriedIds.has(i.id) && i.sprintId !== s.id);
  const committed = [...inSprint, ...moved];
  const done = inSprint.filter((i) => i.status === 'DONE');
  const open = inSprint.filter((i) => i.status !== 'DONE');
  const end = s.status === 'COMPLETED' ? fmtDate(s.completedAt) : [todayISO(), to].sort()[0];
  const entries = await hoursIn(p.id, from, [to, end].sort().at(-1), committed.map((i) => i.id));
  const logged = new Map(); for (const e of entries) logged.set(e.workItemId, (logged.get(e.workItemId) || 0) + e.hours);
  // burndown over the sprint's working days: tasks still open at the end of each day
  const wd = days(from, to).filter(isWeekday);
  const finishDay = (i) => (i.status === 'DONE' ? (i.actualFinish && i.actualFinish < from ? from : i.actualFinish) : null);
  const burndown = wd.map((d, k) => ({ date: d, ideal: r1(committed.length - (committed.length * (k + 1)) / wd.length),
    remaining: d > todayISO() && s.status !== 'COMPLETED' ? null : committed.filter((i) => !(finishDay(i) && finishDay(i) <= d) ).length }));
  const team = new Map();
  for (const i of committed) {
    const id = i.assigneeId || 'none';
    if (!team.has(id)) team.set(id, { id, name: people.get(i.assigneeId)?.name ?? 'Unassigned', tasks: 0, done: 0, movedOn: 0, estimate: 0, hours: 0 });
    const x = team.get(id); x.tasks += 1; x.estimate += i.estimateHours || 0;
    if (i.sprintId === s.id && i.status === 'DONE') x.done += 1; if (carriedIds.has(i.id) && i.sprintId !== s.id) x.movedOn += 1;
  }
  for (const e of entries) { const it = items.find((i) => i.id === e.workItemId); const x = team.get(it?.assigneeId || 'none'); if (x) x.hours += e.hours; }
  const estimate = committed.reduce((t, i) => t + (i.estimateHours || 0), 0);
  const hours = entries.reduce((t, e) => t + e.hours, 0);
  const others = await prisma.sprint.findMany({ where: { projectId: p.id }, orderBy: { startDate: 'asc' }, select: { id: true, name: true, status: true, startDate: true, endDate: true } });
  const withHours = (i) => ({ ...row(i), loggedHours: r1(logged.get(i.id) || 0) });
  const rate = a.can('project.financials') && p.hourlyRate != null ? Number(p.hourlyRate) : null; // confidential
  // budget — confidential: project director and administrators only (never project managers or team members)
  const budget = a.can('project.financials') ? await projectBudget(p) : null;
  const sprintCost = budget ? await projectBudget(p, { from, to }) : null;
  res.json({
    ...header(a, b, { kind: 'sprint', from, to }),
    sprint: { id: s.id, number: s.number, name: s.name, goal: s.goal, status: s.status, startDate: from, endDate: to, startedAt: s.startedAt, completedAt: s.completedAt },
    totals: { committed: committed.length, done: done.length, open: open.length, movedOn: moved.length, completion: committed.length ? Math.round((done.length / committed.length) * 100) : 0,
      estimate: r1(estimate), hours: r1(hours), ...(rate != null && { cost: Math.round(hours * rate * 100) / 100, rate, currency: p.budgetCurrency || null }), onTime: done.filter((i) => !i.plannedFinish || (i.actualFinish && i.actualFinish <= i.plannedFinish)).length },
    burndown, team: [...team.values()].map((x) => ({ ...x, estimate: r1(x.estimate), hours: r1(x.hours) })).sort((x, y) => y.tasks - x.tasks),
    done: done.sort((x, y) => (x.actualFinish || '').localeCompare(y.actualFinish || '')).map(withHours), open: open.map(withHours),
    movedOn: moved.map((i) => ({ ...withHours(i), to: carried.find((c) => c.id === i.id)?.toName ?? null, statusWhenMoved: carried.find((c) => c.id === i.id)?.status ?? null })),
    sprints: others.map((x) => ({ id: x.id, name: x.name, status: x.status, startDate: fmtDate(x.startDate), endDate: fmtDate(x.endDate) })),
    ...(budget && { budget: { ...budget, period: sprintCost && { hours: sprintCost.hours, spent: sprintCost.spent, people: sprintCost.people } } }),
  });
});

/** What the report pickers need: sprints and the project's dates. */
r.get('/reports/options', async (req, res) => {
  const a = await load(req);
  const sprints = await prisma.sprint.findMany({ where: { projectId: a.project.id }, orderBy: { startDate: 'asc' }, select: { id: true, name: true, status: true, startDate: true, endDate: true } });
  res.json({ plannedStart: fmtDate(a.project.plannedStart), plannedFinish: fmtDate(a.project.plannedFinish), sprints: sprints.map((x) => ({ ...x, startDate: fmtDate(x.startDate), endDate: fmtDate(x.endDate) })) });
});

export default r;
