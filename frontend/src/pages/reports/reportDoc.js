// Builds one description of a report ("doc") that the screen, the PDF and the Excel file all render,
// so the three always show the same figures.

export const STATUS = { TODO: 'To do', IN_PROGRESS: 'In progress', IN_REVIEW: 'In review', BLOCKED: 'Blocked', DONE: 'Done', CANCELLED: 'Cancelled' };
export const HEALTH = { GREEN: 'On track', AMBER: 'At risk', RED: 'Off track' };
export const SCHED = { AHEAD: 'Ahead of plan', ON_TRACK: 'On schedule', AT_RISK: 'At risk', DELAYED: 'Running late', COMPLETED: 'Completed' };
const MS = { MET: 'Met', MET_LATE: 'Met late', MISSED: 'Missed', DUE: 'Due' };

export const d = (s) => (s ? new Date(`${s}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');
export const dShort = (s) => (s ? new Date(`${s}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—');
const h = (n) => `${Math.round((n || 0) * 10) / 10} h`;
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
const money = (v, c) => (v == null ? '—' : new Intl.NumberFormat('en-GB', { style: 'currency', currency: c || 'USD', maximumFractionDigits: 0 }).format(v));
export const money2 = (v, c) => (v == null ? '—' : new Intl.NumberFormat('en-GB', { style: 'currency', currency: c || 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Red / amber / green for the schedule, from the approved plan. */
function scheduleTone(data) {
  const s = data.schedule;
  if (!data.project.planApproved || !s) return 'muted';
  if (s.status === 'COMPLETED' || s.status === 'AHEAD' || (s.finishVariance || 0) <= 0) return s.status === 'AT_RISK' ? 'warn' : 'ok';
  return s.finishVariance > 5 ? 'bad' : 'warn';
}

/** Budget lines for the executive summary and the scorecard (only present for directors and administrators). */
function budgetFacts(b, progress) {
  if (!b) return { line: null, rag: null };
  if (b.amount == null || b.spent == null) return { line: b.spent != null ? { tone: 'muted', text: `${money(b.spent, b.currency)} spent so far (${b.hours} h × ${money2(b.rate, b.currency)}); no budget amount is set.` } : null, rag: null };
  const over = b.remaining < 0;
  const tone = over ? 'bad' : b.usedPct - progress > 15 ? 'warn' : 'ok';
  return {
    line: { tone, text: over ? `Budget: ${money(b.spent, b.currency)} spent of ${money(b.amount, b.currency)} — over budget by ${money(-b.remaining, b.currency)} (${b.usedPct}% used for ${progress}% of the work).`
      : `Budget: ${money(b.spent, b.currency)} spent of ${money(b.amount, b.currency)} (${b.usedPct}%), ${money(b.remaining, b.currency)} left, for ${progress}% of the work.` },
    rag: { label: 'Budget', tone, value: over ? `Over by ${money(-b.remaining, b.currency)}` : `${b.usedPct}% used` },
  };
}

const TASK_COLS = [
  { key: 'key', label: 'ID', width: 11 }, { key: 'title', label: 'Task', width: 44, grow: true }, { key: 'assignee', label: 'Assignee', width: 20 },
];
const taskTitle = (t) => (t.parentTitle ? `${t.title}  (in ${t.parentTitle})` : t.title);

function scheduleLine(data) {
  const s = data.schedule;
  if (!data.project.planApproved || !s) return 'Plan not approved yet';
  return s.finishVariance > 0 ? `${s.finishVariance} working days late (forecast ${d(s.forecastFinish)})` : s.finishVariance < 0 ? `${-s.finishVariance} days ahead` : SCHED[s.status] || 'On schedule';
}

function head(data, title, period) {
  const p = data.project;
  return {
    title, period,
    projectLine: `${p.name} (${p.code})`,
    meta: [
      ['Project manager', p.manager || '—'], ['Director', p.director || '—'], ['Health', HEALTH[p.health] || '—'],
      ['Progress', `${p.progress}% complete`], ['Schedule', scheduleLine(data)], ['Project dates', `${d(p.plannedStart)} – ${d(p.plannedFinish)}`],
    ],
    health: p.health,
    generatedAt: data.generatedAt,
    cover: {
      people: [['Client', p.customer || 'Internal project'], ['Project manager', p.manager || '—'], ['Director', p.director || '—'], ['Project dates', `${d(p.plannedStart)} – ${d(p.plannedFinish)}`]],
      progress: p.progress, expected: data.schedule?.plannedPct != null ? Math.round(data.schedule.plannedPct) : null,
      schedule: scheduleLine(data), scheduleTone: scheduleTone(data),
    },
    budget: data.budget || null,
    projectProgress: p.progress,
  };
}

export function periodDoc(data) {
  const t = data.totals;
  const kind = data.kind;
  const title = kind === 'week' ? 'Weekly report' : kind === 'month' ? 'Monthly report' : 'Project summary report';
  const period = kind === 'project' ? `Project to date · ${d(data.from)} – ${d(data.to)}` : `${d(data.from)} – ${d(data.to)}`;
  const next = kind === 'week' ? 'next week' : kind === 'month' ? 'next month' : 'the next week';
  const doc = head(data, title, period);
  doc.kind = kind;
  doc.kpis = [
    { label: 'Progress', value: `${data.project.progress}%`, hint: data.schedule ? `${Math.round(data.schedule.plannedPct ?? 0)}% expected by today` : 'Plan not approved', tone: data.schedule && data.project.progress < (data.schedule.plannedPct ?? 0) - 5 ? 'warn' : 'ok' },
    { label: kind === 'project' ? 'Tasks completed' : 'Completed in period', value: String(t.completed), hint: `${t.onTime} on time · ${t.tasksDone} of ${t.tasksTotal} done overall` },
    { label: 'Planned & delivered', value: t.plannedInPeriod ? pct(t.plannedDone, t.plannedInPeriod) : '—', hint: `${t.plannedDone} of ${t.plannedInPeriod} due in the period`, tone: t.plannedInPeriod && t.plannedDone < t.plannedInPeriod ? 'warn' : 'ok' },
    { label: 'Missed deadlines', value: String(t.missed), hint: 'due in the period, not finished', tone: t.missed ? 'bad' : 'ok' },
    { label: 'Hours logged', value: h(t.hours), hint: kind === 'project' ? `${pct(t.loggedTotal, t.estimateTotal)} of ${h(t.estimateTotal)} estimate` : `${h(t.loggedTotal)} on the project in total` },
    { label: 'Overdue now', value: String(t.overdueNow), hint: data.schedule ? `${data.schedule.delayed} late against the approved plan` : 'tasks past their finish date', tone: t.overdueNow || data.schedule?.delayed ? 'bad' : 'ok' },
    { label: 'Open work', value: String(t.tasksTotal - t.tasksDone), hint: `${t.inProgress} in progress · ${t.blocked} blocked`, tone: t.blocked ? 'warn' : 'ok' },
    { label: 'Tickets', value: `${t.ticketsOpened} / ${t.ticketsResolved}`, hint: `opened / resolved · ${t.ticketsOpen} open now` },
  ];
  doc.chart = { labels: data.series.map((x) => (data.bucket === 'day' ? new Date(`${x.label}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: data.series.length <= 7 ? 'short' : undefined, day: 'numeric', month: 'short', timeZone: 'UTC' }) : `w/c ${dShort(x.label)}`)),
    hours: data.series.map((x) => x.hours), completed: data.series.map((x) => x.completed), unit: data.bucket || 'day' };
  doc.status = data.status;
  doc.burnup = data.burnup?.length > 1 ? data.burnup : null;
  doc.phases = data.phases || [];
  doc.team = data.team || [];
  doc.timeSplit = (data.topTasks || []).map((x) => ({ label: `${x.key} · ${x.title}`, hours: x.hours }));
  doc.risks = data.risks || []; doc.issues = data.issues || [];
  doc.milestones = (data.milestones || []).map((m) => ({ ...m, stateLabel: MS[m.state] }));

  // executive summary — plain sentences, worst news first
  const pr = data.project.progress; const sc = data.schedule;
  const bf = budgetFacts(data.budget, pr);
  const effortUsed = t.estimateTotal ? Math.round((t.loggedTotal / t.estimateTotal) * 100) : null;
  const topRisk = doc.risks[0];
  doc.summary = [
    { tone: scheduleTone(data), text: sc && data.project.planApproved
      ? `The project is ${pr}% complete against ${Math.round(sc.plannedPct ?? 0)}% expected by today — ${sc.finishVariance > 0 ? `${sc.finishVariance} working days behind, forecast to finish ${d(sc.forecastFinish)}` : sc.finishVariance < 0 ? `${-sc.finishVariance} days ahead of plan` : 'on schedule'}.`
      : `The project is ${pr}% complete. The plan is not approved yet, so there is no baseline to compare against.` },
    { tone: t.missed ? 'bad' : t.completed ? 'ok' : 'muted', text: `${plural(t.completed, 'task')} completed ${kind === 'project' ? 'so far' : 'in this period'} (${t.onTime} on time)${t.plannedInPeriod ? `; ${t.plannedDone} of ${t.plannedInPeriod} due were delivered` : ''}${t.missed ? ` and ${t.missed} missed ${t.missed === 1 ? 'its' : 'their'} deadline` : ''}.` },
    { tone: t.blocked || t.overdueNow ? 'warn' : 'ok', text: `${t.inProgress} in progress, ${plural(t.blocked, 'blocked task')} and ${t.overdueNow} overdue today. ${t.tasksTotal - t.tasksDone} of ${t.tasksTotal} tasks remain open.` },
    { tone: effortUsed != null && effortUsed - pr > 15 ? 'warn' : 'muted', text: `${h(t.hours)} logged ${kind === 'project' ? 'to date' : 'in this period'}${effortUsed != null ? `; ${h(t.loggedTotal)} of ${h(t.estimateTotal)} estimated used overall (${effortUsed}%), ${h(t.remainingEstimate)} of estimated work still open` : ''}.` },
    ...(topRisk || doc.issues.length ? [{ tone: topRisk?.score >= 15 || doc.issues.some((x) => x.severity >= 4) ? 'bad' : 'warn', text: `${plural(doc.risks.length, 'open risk')}${topRisk ? ` (highest: "${topRisk.title}", score ${topRisk.score})` : ''} and ${plural(doc.issues.length, 'open issue')}.` }] : [{ tone: 'ok', text: 'No open risks or issues.' }]),
    ...(bf.line ? [bf.line] : []),
  ];
  // scorecard
  const deliv = t.plannedInPeriod ? t.plannedDone / t.plannedInPeriod : null;
  doc.rag = [
    { label: 'Schedule', tone: scheduleTone(data), value: scheduleLine(data).replace(/ \(forecast.*\)/, '') },
    { label: 'Delivery', tone: deliv == null ? 'muted' : deliv >= 0.9 ? 'ok' : deliv >= 0.6 ? 'warn' : 'bad', value: deliv == null ? 'Nothing due' : `${Math.round(deliv * 100)}% of due work done` },
    { label: 'Effort', tone: effortUsed == null ? 'muted' : effortUsed - pr > 30 ? 'bad' : effortUsed - pr > 15 ? 'warn' : 'ok', value: effortUsed == null ? 'No estimates' : `${effortUsed}% of estimate used` },
    { label: 'Blockers', tone: t.blocked || t.overdueNow ? (t.overdueNow > 3 ? 'bad' : 'warn') : 'ok', value: t.blocked || t.overdueNow ? `${t.blocked} blocked · ${t.overdueNow} overdue` : 'None' },
    { label: 'Risks & issues', tone: topRisk?.score >= 15 || doc.issues.some((x) => x.severity >= 4) ? 'bad' : doc.risks.length || doc.issues.length ? 'warn' : 'ok', value: `${plural(doc.risks.length, 'risk')} · ${plural(doc.issues.length, 'issue')}` },
    { label: 'Support', tone: t.ticketsOpen > 5 ? 'warn' : 'ok', value: `${t.ticketsOpen} open tickets` },
    ...(bf.rag ? [bf.rag] : []),
  ];
  if (data.budget?.spent != null) doc.kpis.push({ label: 'Budget spent', value: money(data.budget.spent, data.budget.currency), hint: data.budget.amount != null ? `${data.budget.usedPct}% of ${money(data.budget.amount, data.budget.currency)}` : 'no budget amount set', tone: data.budget.remaining < 0 ? 'bad' : 'ok', confidential: true });
  if (data.budget?.amount != null && data.budget.spent != null && !data.budget.period) doc.kpis.push({ label: data.budget.remaining < 0 ? 'Over budget' : 'Budget left', value: money(Math.abs(data.budget.remaining), data.budget.currency), hint: `at ${money2(data.budget.rate, data.budget.currency)} per hour`, tone: data.budget.remaining < 0 ? 'bad' : 'ok', confidential: true });
  if (data.budget?.period?.spent != null) doc.kpis.push({ label: 'Cost this period', value: money(data.budget.period.spent, data.budget.currency), hint: `${data.budget.period.hours} h × ${money2(data.budget.rate, data.budget.currency)}`, confidential: true });
  doc.sections = [
    { id: 'completed', title: kind === 'project' ? 'Completed tasks' : 'Completed in this period', tone: 'ok',
      columns: [...TASK_COLS, { key: 'plannedFinish', label: 'Planned', width: 13 }, { key: 'actualFinish', label: 'Finished', width: 13 }, { key: 'onTime', label: 'On time', width: 10 }],
      rows: data.completed.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', plannedFinish: dShort(x.plannedFinish), actualFinish: dShort(x.actualFinish), onTime: x.onTime ? 'Yes' : 'Late', _tone: x.onTime ? '' : 'warn' })),
      empty: 'No task was completed in this period.' },
    { id: 'missed', title: 'Due in this period but not finished', tone: 'bad',
      columns: [...TASK_COLS, { key: 'plannedFinish', label: 'Was due', width: 13 }, { key: 'status', label: 'Status', width: 14 }],
      rows: data.missed.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', plannedFinish: dShort(x.plannedFinish), status: STATUS[x.status], _tone: 'bad' })),
      empty: 'Every task due in this period was finished.' },
    { id: 'overdue', title: 'All overdue work today', tone: 'bad', hide: kind !== 'project',
      columns: [...TASK_COLS, { key: 'plannedFinish', label: 'Was due', width: 13 }, { key: 'status', label: 'Status', width: 14 }],
      rows: data.overdue.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', plannedFinish: dShort(x.plannedFinish), status: STATUS[x.status], _tone: 'bad' })),
      empty: 'Nothing is overdue.' },
    { id: 'active', title: 'In progress and blocked', columns: [...TASK_COLS, { key: 'plannedFinish', label: 'Due', width: 13 }, { key: 'status', label: 'Status', width: 14 }],
      rows: [...data.blocked, ...data.inProgress].map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', plannedFinish: dShort(x.plannedFinish), status: STATUS[x.status], _tone: x.status === 'BLOCKED' ? 'bad' : '' })),
      empty: 'Nothing is in progress right now.' },
    { id: 'upcoming', title: `Planned for ${next}`, columns: [...TASK_COLS, { key: 'plannedStart', label: 'Starts', width: 13 }, { key: 'plannedFinish', label: 'Due', width: 13 }],
      rows: data.upcoming.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', plannedStart: dShort(x.plannedStart), plannedFinish: dShort(x.plannedFinish) })),
      empty: `Nothing is planned to finish ${next === 'the next week' ? 'in the next week' : next}.` },
    { id: 'milestones', title: 'Milestones', columns: [{ key: 'key', label: 'ID', width: 11 }, { key: 'title', label: 'Milestone', width: 50, grow: true }, { key: 'plannedFinish', label: 'Date', width: 14 }, { key: 'state', label: 'Result', width: 12 }],
      visual: 'milestones', rows: data.milestones.map((x) => ({ ...x, plannedFinish: dShort(x.plannedFinish), state: MS[x.state], _tone: x.state === 'MISSED' ? 'bad' : x.state === 'MET_LATE' ? 'warn' : x.state === 'MET' ? 'ok' : '' })),
      empty: 'No milestone fell in this period.' },
    { id: 'team', title: 'Team', columns: [{ key: 'name', label: 'Person', width: 24, grow: true }, { key: 'title', label: 'Role', width: 22 }, { key: 'hours', label: 'Hours', width: 10, align: 'right' },
      { key: 'completed', label: 'Completed', width: 11, align: 'right' }, { key: 'open', label: 'Open', width: 8, align: 'right' }, { key: 'overdue', label: 'Overdue', width: 10, align: 'right' }],
      visual: 'team', rows: data.team.map((x) => ({ ...x, title: x.title || '—', hours: x.hours, _tone: x.overdue ? 'warn' : '' })),
      empty: 'No time logged and no tasks assigned.' },
    { id: 'time', title: 'Where the time went', columns: [{ key: 'key', label: 'ID', width: 11 }, { key: 'title', label: 'Task', width: 56, grow: true }, { key: 'hours', label: 'Hours', width: 10, align: 'right' }],
      visual: 'time', rows: data.topTasks.map((x) => ({ ...x, title: x.parentTitle ? `${x.title}  (in ${x.parentTitle})` : x.title })), empty: 'No time was logged in this period.' },
    { id: 'phases', title: 'Phases', hide: kind === 'week', columns: [{ key: 'name', label: 'Phase', width: 40, grow: true }, { key: 'progress', label: 'Progress', width: 12, align: 'right' }, { key: 'tasks', label: 'Tasks done', width: 14, align: 'right' }, { key: 'effort', label: 'Hours / estimate', width: 18, align: 'right' }, { key: 'finish', label: 'Finishes', width: 14 }],
      visual: 'phases', rows: data.phases.map((x) => ({ ...x, progress: `${x.progress}%`, tasks: `${x.done} / ${x.tasks}`, effort: `${x.logged} / ${x.estimate} h`, finish: dShort(x.finish) })), empty: 'No phases.' },
    { id: 'risks', title: 'Open risks', columns: [{ key: 'score', label: 'Score', width: 8, align: 'right' }, { key: 'title', label: 'Risk', width: 40, grow: true }, { key: 'owner', label: 'Owner', width: 18 }, { key: 'mitigation', label: 'Mitigation', width: 34 }],
      visual: 'risks', rows: data.risks.map((x) => ({ ...x, owner: x.owner || '—', mitigation: x.mitigation || '—', _tone: x.score >= 15 ? 'bad' : x.score >= 9 ? 'warn' : '' })), empty: 'No open risks.' },
    { id: 'issues', title: 'Open issues', columns: [{ key: 'severity', label: 'Severity', width: 10 }, { key: 'title', label: 'Issue', width: 50, grow: true }, { key: 'owner', label: 'Owner', width: 18 }, { key: 'targetDate', label: 'Target', width: 13 }],
      visual: 'issues', rows: data.issues.map((x) => ({ ...x, severity: `${x.severity} / 5`, owner: x.owner || '—', targetDate: dShort(x.targetDate), _tone: x.severity >= 4 ? 'bad' : x.severity === 3 ? 'warn' : '' })), empty: 'No open issues.' },
  ].filter((s) => !s.hide);
  if (data.budget?.people?.length && data.budget.rate != null) doc.sections.push(budgetSection(data.budget));
  doc.fileBase = `${data.project.code}-${kind === 'project' ? 'summary' : kind}-report-${data.from}${kind === 'project' ? '' : `-to-${data.to}`}`;
  return doc;
}

export function sprintDoc(data) {
  const s = data.sprint; const t = data.totals;
  const doc = head(data, 'Sprint report', `${s.name} · ${d(s.startDate)} – ${d(s.endDate)}`);
  doc.kind = 'sprint';
  doc.meta.splice(3, 0, ['Sprint status', s.status === 'COMPLETED' ? `Completed ${s.completedAt ? d(s.completedAt.slice(0, 10)) : ''}` : s.status === 'ACTIVE' ? 'Running' : 'Not started'], ...(s.goal ? [['Sprint goal', s.goal]] : []));
  doc.kpis = [
    { label: 'Committed', value: String(t.committed), hint: 'tasks planned in the sprint' },
    { label: 'Completed', value: String(t.done), hint: `${t.onTime} on time`, tone: 'ok' },
    { label: 'Completion', value: `${t.completion}%`, hint: 'done ÷ committed', tone: t.completion >= 80 ? 'ok' : t.completion >= 50 ? 'warn' : 'bad' },
    { label: s.status === 'COMPLETED' ? 'Not finished' : 'Still open', value: String(t.open), hint: 'in this sprint', tone: t.open && s.status !== 'PLANNED' ? 'warn' : 'ok' },
    { label: 'Carried over', value: String(t.movedOn), hint: 'moved to a later sprint', tone: t.movedOn ? 'warn' : 'ok' },
    { label: 'Hours logged', value: h(t.hours), hint: 'on these tasks during the sprint' },
    { label: 'Estimated', value: h(t.estimate), hint: t.estimate ? `${Math.round((t.hours / t.estimate) * 100)}% used` : 'no estimates' },
    (() => {
      const wd = (data.burndown || []).length; const today = new Date().toISOString().slice(0, 10);
      const left = (data.burndown || []).filter((p) => p.date > today).length;
      return s.status === 'ACTIVE' ? { label: 'Working days left', value: String(left), hint: `of ${wd} in the sprint`, tone: left <= 2 && t.open ? 'warn' : 'ok' } : { label: 'Length', value: `${wd} days`, hint: 'working days' };
    })(),
  ];
  doc.burndown = data.burndown;
  doc.team = []; doc.phases = []; doc.risks = []; doc.issues = []; doc.milestones = [];
  doc.cover.progress = t.completion; doc.cover.progressLabel = 'sprint done'; doc.cover.expected = null;
  const daysLeft = (data.burndown || []).filter((p) => p.date > new Date().toISOString().slice(0, 10)).length;
  const lastActual = [...(data.burndown || [])].reverse().find((p) => p.remaining != null);
  const pace = lastActual ? lastActual.remaining - lastActual.ideal : 0;
  doc.summary = [
    { tone: t.completion >= 80 ? 'ok' : t.completion >= 50 ? 'warn' : 'bad', text: `${t.done} of ${t.committed} committed tasks are done (${t.completion}%)${s.status === 'ACTIVE' ? ` with ${plural(daysLeft, 'working day')} left` : ''}.` },
    { tone: pace > 1 ? 'warn' : 'ok', text: lastActual ? (pace > 1 ? `The burndown is ${Math.round(pace)} tasks behind the ideal line.` : 'The burndown is on or ahead of the ideal line.') : 'The sprint has not started yet.' },
    { tone: t.movedOn ? 'warn' : 'ok', text: t.movedOn ? `${plural(t.movedOn, 'task')} moved on to a later sprint.` : 'Nothing has been carried over to a later sprint.' },
    { tone: 'muted', text: `${h(t.hours)} logged on sprint work against ${h(t.estimate)} estimated${t.estimate ? ` (${Math.round((t.hours / t.estimate) * 100)}%)` : ''}.${t.cost != null ? ` Cost: ${money(t.cost, t.currency)} (${h(t.hours)} × ${money2(t.rate, t.currency)}).` : ''}` },
  ];
  doc.rag = [
    { label: 'Completion', tone: t.completion >= 80 ? 'ok' : t.completion >= 50 ? 'warn' : 'bad', value: `${t.completion}% done` },
    { label: 'Burndown', tone: !lastActual ? 'muted' : pace > 1 ? 'warn' : 'ok', value: !lastActual ? 'Not started' : pace > 1 ? `${Math.round(pace)} behind ideal` : 'On pace' },
    { label: 'Carry-over', tone: t.movedOn ? 'warn' : 'ok', value: t.movedOn ? `${t.movedOn} moved on` : 'None' },
    { label: 'Effort', tone: t.estimate && t.hours / t.estimate > 1.15 ? 'warn' : 'ok', value: t.estimate ? `${Math.round((t.hours / t.estimate) * 100)}% of estimate` : 'No estimates' },
  ];
  if (t.cost != null) doc.kpis.push({ label: 'Sprint cost', value: money(t.cost, t.currency), hint: `${h(t.hours)} × ${money2(t.rate, t.currency)}`, confidential: true },
    { label: 'Planned cost', value: money(t.estimate * t.rate, t.currency), hint: `${h(t.estimate)} estimated × rate`, confidential: true });
  // the project's budget, as it stands — confidential: only sent to project directors and administrators
  const b = data.budget;
  if (b?.spent != null) {
    doc.kpis.push({ label: 'Project budget spent', value: money(b.spent, b.currency), hint: b.amount != null ? `${b.usedPct}% of ${money(b.amount, b.currency)}` : 'no budget amount set', tone: b.remaining < 0 ? 'bad' : 'ok', confidential: true });
    if (b.amount != null) doc.kpis.push({ label: b.remaining < 0 ? 'Over budget' : 'Budget left', value: money(Math.abs(b.remaining), b.currency), hint: `at ${money2(b.rate, b.currency)} per hour`, tone: b.remaining < 0 ? 'bad' : 'ok', confidential: true });
    const bf = budgetFacts(b, data.project.progress);
    if (bf.line) doc.summary.push(bf.line);
    if (bf.rag) doc.rag.push(bf.rag);
  }
  doc.sections = [
    { id: 'done', title: 'Completed', tone: 'ok', columns: [...TASK_COLS, { key: 'actualFinish', label: 'Finished', width: 13 }, { key: 'estimateHours', label: 'Estimate', width: 10, align: 'right' }, { key: 'loggedHours', label: 'Logged', width: 10, align: 'right' }],
      rows: data.done.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', actualFinish: dShort(x.actualFinish), estimateHours: x.estimateHours ?? '—' })), empty: 'No task is completed yet.' },
    { id: 'open', title: s.status === 'COMPLETED' ? 'Not finished' : 'Still open in this sprint', tone: 'bad', columns: [...TASK_COLS, { key: 'status', label: 'Status', width: 14 }, { key: 'plannedFinish', label: 'Due', width: 13 }, { key: 'loggedHours', label: 'Logged', width: 10, align: 'right' }],
      rows: data.open.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', status: STATUS[x.status], plannedFinish: dShort(x.plannedFinish), _tone: s.status === 'COMPLETED' || (x.plannedFinish && x.plannedFinish < new Date().toISOString().slice(0, 10)) ? 'bad' : x.status === 'BLOCKED' ? 'warn' : '' })), empty: 'Nothing open.' },
    { id: 'moved', title: 'Moved to a later sprint', tone: 'warn', columns: [...TASK_COLS, { key: 'statusWhenMoved', label: 'Was', width: 14 }, { key: 'to', label: 'Moved to', width: 14 }, { key: 'loggedHours', label: 'Logged', width: 10, align: 'right' }],
      rows: data.movedOn.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', statusWhenMoved: STATUS[x.statusWhenMoved] || '—', _tone: 'warn' })), empty: 'Nothing was carried over.' },
    { id: 'team', title: 'Team', columns: [{ key: 'name', label: 'Person', width: 26, grow: true }, { key: 'tasks', label: 'Tasks', width: 9, align: 'right' }, { key: 'done', label: 'Done', width: 9, align: 'right' },
      { key: 'movedOn', label: 'Moved on', width: 11, align: 'right' }, { key: 'estimate', label: 'Estimate h', width: 12, align: 'right' }, { key: 'hours', label: 'Logged h', width: 11, align: 'right' }],
      rows: data.team, empty: 'No tasks in this sprint.' },
    ...(b?.people?.length && b.rate != null ? [budgetSection(b)] : []),
  ];
  doc.fileBase = `${data.project.code}-${s.name.replace(/\s+/g, '-')}-report`;
  return doc;
}

/** Cost by person — confidential (only built when the server sent budget figures). */
function budgetSection(b) {
  return { id: 'budget', title: 'Budget — cost by person (confidential)', visual: 'budget',
    columns: [{ key: 'name', label: 'Person', width: 30, grow: true }, { key: 'hours', label: 'Hours', width: 12, align: 'right' }, { key: 'rate', label: 'Rate', width: 14, align: 'right' }, { key: 'cost', label: 'Cost', width: 16, align: 'right' }],
    rows: [...b.people.map((p) => ({ ...p, rate: money2(b.rate, b.currency), cost: money2(p.cost, b.currency) })),
      { id: 'total', name: 'Total', hours: b.hours, rate: '', cost: money2(b.spent, b.currency), _tone: 'ok' },
      ...(b.amount != null ? [{ id: 'budget', name: 'Budget', hours: '', rate: '', cost: money2(b.amount, b.currency) }, { id: 'left', name: b.remaining < 0 ? 'Over budget' : 'Remaining', hours: '', rate: '', cost: money2(Math.abs(b.remaining), b.currency), _tone: b.remaining < 0 ? 'bad' : '' }] : [])],
    empty: 'No time logged yet.' };
}
