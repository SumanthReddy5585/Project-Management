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
    { label: 'Hours logged', value: h(t.hours), hint: `${h(t.billableHours)} billable${t.billableValue != null ? ` · ${t.currency || ''} ${t.billableValue.toLocaleString()}` : ''}` },
    { label: 'Overdue now', value: String(t.overdueNow), hint: data.schedule ? `${data.schedule.delayed} late against the approved plan` : 'tasks past their finish date', tone: t.overdueNow || data.schedule?.delayed ? 'bad' : 'ok' },
    { label: 'Open work', value: String(t.tasksTotal - t.tasksDone), hint: `${t.inProgress} in progress · ${t.blocked} blocked`, tone: t.blocked ? 'warn' : 'ok' },
    { label: 'Tickets', value: `${t.ticketsOpened} / ${t.ticketsResolved}`, hint: `opened / resolved · ${t.ticketsOpen} open now` },
  ];
  doc.chart = { labels: data.series.map((x) => (data.bucket === 'day' ? new Date(`${x.label}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: data.series.length <= 7 ? 'short' : undefined, day: 'numeric', month: 'short', timeZone: 'UTC' }) : `w/c ${dShort(x.label)}`)),
    hours: data.series.map((x) => x.hours), completed: data.series.map((x) => x.completed), unit: data.bucket || 'day' };
  doc.status = data.status;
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
      rows: data.milestones.map((x) => ({ ...x, plannedFinish: dShort(x.plannedFinish), state: MS[x.state], _tone: x.state === 'MISSED' ? 'bad' : x.state === 'MET_LATE' ? 'warn' : x.state === 'MET' ? 'ok' : '' })),
      empty: 'No milestone fell in this period.' },
    { id: 'team', title: 'Team', columns: [{ key: 'name', label: 'Person', width: 24, grow: true }, { key: 'title', label: 'Role', width: 22 }, { key: 'hours', label: 'Hours', width: 10, align: 'right' }, { key: 'billable', label: 'Billable', width: 10, align: 'right' },
      { key: 'completed', label: 'Completed', width: 11, align: 'right' }, { key: 'open', label: 'Open', width: 8, align: 'right' }, { key: 'overdue', label: 'Overdue', width: 10, align: 'right' }],
      rows: data.team.map((x) => ({ ...x, title: x.title || '—', hours: x.hours, billable: x.billable, _tone: x.overdue ? 'warn' : '' })),
      empty: 'No time logged and no tasks assigned.' },
    { id: 'time', title: 'Where the time went', columns: [{ key: 'key', label: 'ID', width: 11 }, { key: 'title', label: 'Task', width: 56, grow: true }, { key: 'hours', label: 'Hours', width: 10, align: 'right' }],
      rows: data.topTasks.map((x) => ({ ...x, title: x.parentTitle ? `${x.title}  (in ${x.parentTitle})` : x.title })), empty: 'No time was logged in this period.' },
    { id: 'phases', title: 'Phases', hide: kind === 'week', columns: [{ key: 'name', label: 'Phase', width: 40, grow: true }, { key: 'progress', label: 'Progress', width: 12, align: 'right' }, { key: 'tasks', label: 'Tasks done', width: 14, align: 'right' }, { key: 'finish', label: 'Finishes', width: 14 }],
      rows: data.phases.map((x) => ({ ...x, progress: `${x.progress}%`, tasks: `${x.done} / ${x.tasks}`, finish: dShort(x.finish) })), empty: 'No phases.' },
    { id: 'risks', title: 'Open risks', columns: [{ key: 'score', label: 'Score', width: 8, align: 'right' }, { key: 'title', label: 'Risk', width: 40, grow: true }, { key: 'owner', label: 'Owner', width: 18 }, { key: 'mitigation', label: 'Mitigation', width: 34 }],
      rows: data.risks.map((x) => ({ ...x, owner: x.owner || '—', mitigation: x.mitigation || '—', _tone: x.score >= 15 ? 'bad' : x.score >= 9 ? 'warn' : '' })), empty: 'No open risks.' },
    { id: 'issues', title: 'Open issues', columns: [{ key: 'severity', label: 'Severity', width: 10 }, { key: 'title', label: 'Issue', width: 50, grow: true }, { key: 'owner', label: 'Owner', width: 18 }, { key: 'targetDate', label: 'Target', width: 13 }],
      rows: data.issues.map((x) => ({ ...x, severity: `${x.severity} / 5`, owner: x.owner || '—', targetDate: dShort(x.targetDate), _tone: x.severity >= 4 ? 'bad' : x.severity === 3 ? 'warn' : '' })), empty: 'No open issues.' },
  ].filter((s) => !s.hide);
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
    { label: 'Moved to a later sprint', value: String(t.movedOn), hint: 'carried over', tone: t.movedOn ? 'warn' : 'ok' },
    { label: 'Hours logged', value: h(t.hours), hint: 'on these tasks during the sprint' },
    { label: 'Estimated', value: h(t.estimate), hint: t.estimate ? `${Math.round((t.hours / t.estimate) * 100)}% used` : 'no estimates' },
    (() => {
      const wd = (data.burndown || []).length; const today = new Date().toISOString().slice(0, 10);
      const left = (data.burndown || []).filter((p) => p.date > today).length;
      return s.status === 'ACTIVE' ? { label: 'Working days left', value: String(left), hint: `of ${wd} in the sprint`, tone: left <= 2 && t.open ? 'warn' : 'ok' } : { label: 'Length', value: `${wd} days`, hint: 'working days' };
    })(),
  ];
  doc.burndown = data.burndown;
  doc.sections = [
    { id: 'done', title: 'Completed', tone: 'ok', columns: [...TASK_COLS, { key: 'actualFinish', label: 'Finished', width: 13 }, { key: 'estimateHours', label: 'Estimate', width: 10, align: 'right' }, { key: 'loggedHours', label: 'Logged', width: 10, align: 'right' }],
      rows: data.done.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', actualFinish: dShort(x.actualFinish), estimateHours: x.estimateHours ?? '—' })), empty: 'No task is completed yet.' },
    { id: 'open', title: s.status === 'COMPLETED' ? 'Not finished' : 'Still open in this sprint', tone: 'bad', columns: [...TASK_COLS, { key: 'status', label: 'Status', width: 14 }, { key: 'plannedFinish', label: 'Due', width: 13 }, { key: 'loggedHours', label: 'Logged', width: 10, align: 'right' }],
      rows: data.open.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', status: STATUS[x.status], plannedFinish: dShort(x.plannedFinish), _tone: 'bad' })), empty: 'Nothing open.' },
    { id: 'moved', title: 'Moved to a later sprint', tone: 'warn', columns: [...TASK_COLS, { key: 'statusWhenMoved', label: 'Was', width: 14 }, { key: 'to', label: 'Moved to', width: 14 }, { key: 'loggedHours', label: 'Logged', width: 10, align: 'right' }],
      rows: data.movedOn.map((x) => ({ ...x, title: taskTitle(x), assignee: x.assignee || '—', statusWhenMoved: STATUS[x.statusWhenMoved] || '—', _tone: 'warn' })), empty: 'Nothing was carried over.' },
    { id: 'team', title: 'Team', columns: [{ key: 'name', label: 'Person', width: 26, grow: true }, { key: 'tasks', label: 'Tasks', width: 9, align: 'right' }, { key: 'done', label: 'Done', width: 9, align: 'right' },
      { key: 'movedOn', label: 'Moved on', width: 11, align: 'right' }, { key: 'estimate', label: 'Estimate h', width: 12, align: 'right' }, { key: 'hours', label: 'Logged h', width: 11, align: 'right' }],
      rows: data.team, empty: 'No tasks in this sprint.' },
  ];
  doc.fileBase = `${data.project.code}-${s.name.replace(/\s+/g, '-')}-report`;
  return doc;
}
