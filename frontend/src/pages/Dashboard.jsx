import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlarmClock, ArrowRight, CheckCircle2, ClipboardCheck, FileCheck2, Flag, FolderKanban, GitPullRequestArrow, Hourglass, Inbox, ListTodo, OctagonAlert, Timer, Undo2, ShieldAlert } from 'lucide-react';
import { get } from '../api/client.js';
import { useLoad } from '../lib/hooks.js';
import { useLive } from '../lib/live.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { fmtDate } from '../lib/format.js';
import { ErrorBox, Loading, ProjectChip } from '../components/ui.jsx';

/**
 * The staff dashboard: only what someone needs to act on today.
 * Four numbers, the projects (managers) or the person's tasks, what needs their decision, and what is coming.
 */

const HEALTH = { GREEN: ['On track', 'ok'], AMBER: ['At risk', 'warn'], RED: ['Off track', 'bad'] };
const SCHED = { AHEAD: 'Ahead', ON_TRACK: 'On schedule', AT_RISK: 'At risk', DELAYED: 'Running late', COMPLETED: 'Completed' };
const STATUS = { TODO: 'To do', IN_PROGRESS: 'In progress', IN_REVIEW: 'In review', BLOCKED: 'Blocked' };
const TS = { DRAFT: ['Not sent', 'muted'], SUBMITTED: ['Waiting approval', 'warn'], APPROVED: ['Approved', 'ok'], REJECTED: ['Sent back', 'bad'] };
const KIND = {
  PLAN: [ClipboardCheck, 'Project plan to approve'], DOCUMENT: [FileCheck2, 'Document to approve'], CHANGE: [GitPullRequestArrow, 'Change request'],
  TIMESHEET: [Hourglass, 'Timesheet to approve'], PLAN_RETURNED: [Undo2, 'Plan sent back to you'],
};
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const short = (s) => (s ? new Date(`${s}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—');
const ago = (t) => { const d = Math.max(0, Math.round((Date.now() - new Date(t)) / 864e5)); return d === 0 ? 'today' : d === 1 ? '1 day' : `${d} days`; };

function Stat({ to, icon: Icon, tone, label, value, unit, foot }) {
  return (
    <Link to={to} className={`db-stat t-${tone}`}>
      <span className="db-stat-ic"><Icon size={18} /></span>
      <span className="db-stat-l">{label}</span>
      <span className="db-stat-v">{value}{unit && <small>{unit}</small>}</span>
      {foot && <span className="db-stat-f">{foot}</span>}
    </Link>
  );
}

function Card({ title, action, children, flush }) {
  return (
    <section className="db-card">
      <header><h2>{title}</h2>{action}</header>
      <div className={flush ? 'db-flush' : 'db-body'}>{children}</div>
    </section>
  );
}

function ProjectsCard({ ps }) {
  const rank = { RED: 0, AMBER: 1, GREEN: 2 };
  const rows = [...ps].filter((p) => p.status !== 'DRAFT').sort((a, b) => (rank[a.health] ?? 3) - (rank[b.health] ?? 3) || (a.plannedFinish || '').localeCompare(b.plannedFinish || '')).slice(0, 8);
  const drafts = ps.filter((p) => p.status === 'DRAFT').length;
  return (
    <Card title="Projects" flush action={<Link to="/projects" className="db-link">All projects <ArrowRight size={14} /></Link>}>
      {!rows.length ? <div className="db-empty">No running projects{drafts ? ` · ${drafts} in planning` : ''}.</div> : (
        <table className="db-table">
          <thead><tr><th>Project</th><th>Health</th><th>Progress</th><th>Schedule</th><th className="r">Finish</th></tr></thead>
          <tbody>{rows.map((p) => {
            const [hl, ht] = HEALTH[p.health] || ['—', 'muted'];
            const late = p.schedule?.finishVariance > 0;
            return (
              <tr key={p.id}>
                <td><Link to={`/projects/${p.id}`} className="db-proj"><ProjectChip code={p.code} size={28} /><span className="min-w-0"><b className="truncate">{p.name}</b><small className="truncate">{p.managerName || 'No manager'}{p.counts?.overdue ? <span className="text-danger"> · {p.counts.overdue} overdue</span> : ''}</small></span></Link></td>
                <td><span className={`db-pill ${ht}`}>{hl}</span></td>
                <td><div className="db-prog"><span><i style={{ width: `${Math.round(p.progress || 0)}%` }} /></span><b>{Math.round(p.progress || 0)}%</b></div></td>
                <td className={late ? 'text-danger small' : 'small text-muted'}>{p.schedule ? (late ? `${p.schedule.finishVariance} days late` : SCHED[p.schedule.status] || '—') : 'Plan not approved'}</td>
                <td className="r small">{short(p.schedule?.forecastFinish || p.plannedFinish)}</td>
              </tr>);
          })}</tbody>
        </table>)}
    </Card>
  );
}

function TasksCard({ tasks, today }) {
  const rows = [...tasks].sort((a, b) => Number(b.overdue) - Number(a.overdue) || (a.plannedFinish || '9').localeCompare(b.plannedFinish || '9')).slice(0, 7);
  return (
    <Card title="My tasks" flush action={<Link to="/my-tasks" className="db-link">Assigned to me <ArrowRight size={14} /></Link>}>
      {!rows.length ? <div className="db-empty"><CheckCircle2 size={18} className="text-success" /> Nothing assigned to you right now.</div> : (
        <ul className="db-tasks">{rows.map((t) => (
          <li key={t.id}>
            <Link to={`/projects/${t.projectId}/tasks?item=${t.id}`} className="db-task">
              <span className={`db-dot s-${t.status}`} title={STATUS[t.status]} />
              <span className="min-w-0 flex-grow-1"><b className="truncate">{t.title}</b><small className="truncate">{t.key}{t.parentTitle ? ` · ${t.parentTitle}` : ''} · {t.projectName}</small></span>
              <span className="db-st">{STATUS[t.status]}</span>
              <span className={`db-due ${t.overdue ? 'bad' : t.plannedFinish && t.plannedFinish <= addDays(today, 2) ? 'warn' : ''}`}>{t.overdue ? `Overdue · ${short(t.plannedFinish)}` : t.plannedFinish ? `Due ${short(t.plannedFinish)}` : 'No date'}</span>
            </Link>
          </li>))}</ul>)}
    </Card>
  );
}

function AttentionCard({ d, stats, manager }) {
  const [all, setAll] = useState(false);
  const items = [
    ...(d.approvals || []).map((x) => ({ key: `${x.kind}${x.id}`, icon: KIND[x.kind][0], tone: x.kind === 'PLAN_RETURNED' ? 'bad' : 'warn', title: x.title, meta: `${KIND[x.kind][1]}${x.code ? ` · ${x.code}` : ''} · waiting ${ago(x.since)}`, to: x.link, cta: x.kind === 'PLAN_RETURNED' ? 'Open' : 'Review' })),
    ...(d.blocked || []).map((t) => ({ key: `b${t.id}`, icon: OctagonAlert, tone: 'bad', title: t.title, meta: `Blocked task · ${t.key}`, to: `/projects/${t.projectId}/tasks?item=${t.id}`, cta: 'Open' })),
    ...(stats?.breached ? [{ key: 'sla', icon: ShieldAlert, tone: 'bad', title: `${stats.breached} ticket${stats.breached === 1 ? '' : 's'} past the SLA`, meta: 'Support', to: '/tickets?view=breached', cta: 'Open' }] : []),
    ...(manager && stats?.unassigned ? [{ key: 'un', icon: Inbox, tone: 'warn', title: `${stats.unassigned} unassigned ticket${stats.unassigned === 1 ? '' : 's'}`, meta: 'Support', to: '/tickets?view=unassigned', cta: 'Assign' }] : []),
    ...(d.timesheet?.status === 'REJECTED' ? [{ key: 'ts', icon: Timer, tone: 'bad', title: 'Your timesheet was sent back', meta: `Week of ${fmtDate(d.timesheet.weekStart)}`, to: '/time', cta: 'Fix' }] : []),
  ];
  return (
    <Card title={<>Needs your attention{items.length > 0 && <span className="db-count">{items.length}</span>}</>}>
      {!items.length ? <div className="db-clear"><CheckCircle2 size={22} /><div><b>You’re all caught up</b><small>No approvals, blocked tasks or late tickets.</small></div></div> : (
        <ul className="db-att">{(all ? items : items.slice(0, 7)).map(({ key, icon: Icon, tone, title, meta, to, cta }) => (
          <li key={key}><span className={`db-att-ic ${tone}`}><Icon size={15} /></span>
            <span className="min-w-0 flex-grow-1"><Link to={to} className="truncate d-block fw-semibold text-body">{title}</Link><small className="truncate d-block">{meta}</small></span>
            <Link to={to} className="btn btn-sm btn-light">{cta}</Link></li>))}
          {items.length > 7 && <li><button className="btn btn-sm btn-link px-0" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button></li>}</ul>)}
    </Card>
  );
}

function MilestonesCard({ milestones, today }) {
  const rows = (milestones || []).filter((m) => m.date <= addDays(today, 21)).slice(0, 6);
  return (
    <Card title="Upcoming milestones">
      {!rows.length ? <div className="db-empty sm">No milestones in the next three weeks.</div> : (
        <ul className="db-ms">{rows.map((m) => (
          <li key={m.id}><span className={`db-ms-date ${m.overdue ? 'bad' : ''}`}><b>{new Date(`${m.date}T00:00:00Z`).getUTCDate()}</b><small>{new Date(`${m.date}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' })}</small></span>
            <span className="min-w-0"><Link to={`/projects/${m.projectId}/plan`} className="truncate d-block fw-semibold text-body"><Flag size={12} className="me-1 text-warning" />{m.title}</Link>
              <small className={m.overdue ? 'text-danger' : 'text-muted'}>{m.projectCode}{m.overdue ? ' · overdue' : ''}</small></span></li>))}</ul>)}
    </Card>
  );
}

export default function StaffDashboard() {
  const { user, role } = useAuth();
  const manager = ['ADMIN', 'MANAGER'].includes(role);
  const dash = useLoad(() => get('/dashboard'), []);
  const projects = useLoad(() => (manager ? get('/projects', { status: 'ACTIVE,ON_HOLD,DRAFT', pageSize: 50, sort: 'plannedFinish', dir: 'asc' }) : Promise.resolve({ data: [] })), [manager]);
  const stats = useLoad(() => get('/tickets/stats').catch(() => null), []);
  useLive((e) => e.type === 'work.changed', () => { dash.reload({ silent: true }); projects.reload({ silent: true }); });
  useLive((e) => e.type.startsWith('ticket'), () => stats.reload({ silent: true }));
  if (dash.error) return <ErrorBox error={dash.error} onRetry={dash.reload} />;
  if (!dash.data || !projects.data) return <Loading rows={8} />;
  const d = dash.data;
  const ps = projects.data.data || [];
  const today = iso(new Date());
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const myOverdue = d.myTasks.filter((t) => t.overdue).length;
  const dueWeek = d.myTasks.filter((t) => !t.overdue && t.plannedFinish && t.plannedFinish <= addDays(today, 7)).length;
  const running = ps.filter((p) => p.status !== 'DRAFT');
  const attention = running.filter((p) => p.health && p.health !== 'GREEN').length;
  const [tsLabel, tsTone] = TS[d.timesheet?.status] || TS.DRAFT;
  const line = myOverdue ? `You have ${myOverdue} overdue task${myOverdue === 1 ? '' : 's'}.` : manager && attention ? `${attention} of ${running.length} projects need attention.` : 'Here is what matters today.';

  return (
    <div className="db">
      <div className="db-hello">
        <div><h1>{greet}, {user?.name?.split(' ')[0]}</h1><p>{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })} · {line}</p></div>
        <div className="d-flex gap-2"><Link to="/time" className="btn btn-light"><Timer size={15} /> Log time</Link><Link to="/my-tasks" className="btn btn-primary"><ListTodo size={15} /> My tasks</Link></div>
      </div>

      <div className="db-stats">
        {manager
          ? <Stat to="/projects" icon={FolderKanban} tone="blue" label="Active projects" value={running.length} foot={attention ? <span className="text-warning-emphasis">{attention} need attention</span> : 'All on track'} />
          : <Stat to="/my-tasks" icon={ListTodo} tone="blue" label="My open tasks" value={d.myTasks.length} foot={`${dueWeek} due this week`} />}
        {manager
          ? <Stat to="/projects" icon={AlarmClock} tone={d.delivery?.overdue ? 'red' : 'green'} label="Overdue tasks" value={d.delivery?.overdue ?? 0} foot="across your projects" />
          : <Stat to="/my-tasks" icon={AlarmClock} tone={myOverdue ? 'red' : 'green'} label="Overdue" value={myOverdue} foot={myOverdue ? 'past their finish date' : 'Nothing late'} />}
        <Stat to="/tickets" icon={Inbox} tone={stats.data?.breached ? 'red' : 'violet'} label={manager ? 'Open tickets' : 'My tickets'} value={manager ? stats.data?.open ?? '—' : d.myTickets.length}
          foot={stats.data ? (stats.data.breached ? <span className="text-danger">{stats.data.breached} past SLA</span> : `${stats.data.unassigned} unassigned`) : ''} />
        <Stat to="/time" icon={Timer} tone="amber" label="My week" value={Math.round((d.timesheet?.hours || 0) * 10) / 10} unit=" h" foot={<span className={`db-pill ${tsTone}`}>{tsLabel}</span>} />
      </div>

      <div className="db-grid">
        <div className="db-main">
          {manager && <ProjectsCard ps={ps} />}
          <TasksCard tasks={d.myTasks} today={today} />
        </div>
        <div className="db-side">
          <AttentionCard d={d} stats={stats.data} manager={manager} />
          <MilestonesCard milestones={d.delivery?.milestones} today={today} />
        </div>
      </div>
    </div>
  );
}
