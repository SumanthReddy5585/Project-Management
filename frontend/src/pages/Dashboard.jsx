import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlarmClock, ArrowRight, ArrowUpRight, CalendarClock, CheckCircle2, ClipboardCheck, FileCheck2, Flag, FolderKanban, GitPullRequestArrow, Hourglass, Inbox, ListTodo, OctagonAlert, Plus, ShieldAlert, Star, Timer, Undo2, Wallet } from 'lucide-react';
import { get } from '../api/client.js';
import { useLoad } from '../lib/hooks.js';
import { useLive } from '../lib/live.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { fmtDate, fmtMoney } from '../lib/format.js';
import { Avatar, ErrorBox, Loading, ProjectChip } from '../components/ui.jsx';
import { BarChart } from '../components/BarChart.jsx';
import { Meter, Ring, Spark, StackBar, LegendRow, TONE, healthTone } from '../components/viz.jsx';

/**
 * The staff dashboard. Managers and directors: a portfolio command centre (health, delivery trend,
 * projects, team load, support, milestones). Team members: their own work, week and deadlines.
 * Budget figures appear only for administrators and project directors (the server leaves them out for everyone else).
 */

const HEALTH = { GREEN: ['On track', 'ok'], AMBER: ['At risk', 'warn'], RED: ['Off track', 'bad'] };
const SCHED = { AHEAD: 'Ahead of plan', ON_TRACK: 'On schedule', AT_RISK: 'At risk', DELAYED: 'Running late', COMPLETED: 'Completed' };
const STATUS = { TODO: 'To do', IN_PROGRESS: 'In progress', IN_REVIEW: 'In review', BLOCKED: 'Blocked' };
const TS = { DRAFT: ['Not sent', 'muted'], SUBMITTED: ['Awaiting approval', 'warn'], APPROVED: ['Approved', 'ok'], REJECTED: ['Sent back', 'bad'] };
const KIND = {
  PLAN: [ClipboardCheck, 'Project plan to approve'], DOCUMENT: [FileCheck2, 'Document to approve'], CHANGE: [GitPullRequestArrow, 'Change request'],
  TIMESHEET: [Hourglass, 'Timesheet to approve'], PLAN_RETURNED: [Undo2, 'Plan sent back to you'],
};
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const short = (s) => (s ? new Date(`${s}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—');
const ago = (t) => { const d = Math.max(0, Math.round((Date.now() - new Date(t)) / 864e5)); return d === 0 ? 'today' : d === 1 ? '1 day' : `${d} days`; };
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const r1 = (n) => Math.round((n || 0) * 10) / 10;

function Card({ title, sub, action, children, flush, className = '' }) {
  return (
    <section className={`dx-card ${className}`}>
      <header><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>{action}</header>
      <div className={flush ? 'dx-flush' : 'dx-body'}>{children}</div>
    </section>
  );
}
const More = ({ to, children }) => <Link to={to} className="dx-more">{children} <ArrowRight size={13} /></Link>;

function Kpi({ to, icon: Icon, tone, label, value, unit, foot, children }) {
  return (
    <Link to={to} className={`dx-kpi t-${tone}`}>
      <div className="dx-kpi-top"><span className="dx-kpi-ic"><Icon size={16} /></span><span className="dx-kpi-l">{label}</span><ArrowUpRight size={14} className="dx-kpi-go" /></div>
      <div className="dx-kpi-v">{value}{unit && <small>{unit}</small>}</div>
      {children}
      {foot && <div className="dx-kpi-f">{foot}</div>}
    </Link>
  );
}

function Hero({ user, line, manager, stats }) {
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return (
    <div className="dx-hero">
      <div className="dx-hero-text">
        <span className="dx-eyebrow">{new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</span>
        <h1>{greet}, {user?.name?.split(' ')[0]}</h1>
        <p>{line}</p>
        <div className="dx-hero-actions">
          <Link to="/my-tasks" className="btn dx-btn-light"><ListTodo size={15} /> My tasks</Link>
          <Link to="/time" className="btn dx-btn-ghost"><Timer size={15} /> Log time</Link>
          {manager && <Link to="/projects?new=1" className="btn dx-btn-ghost"><Plus size={15} /> New project</Link>}
        </div>
      </div>
      <div className="dx-hero-stats">
        {stats.map((s) => (
          <div key={s.label} className="dx-hero-stat">
            <Ring value={s.value} size={68} stroke={7} color={s.color} track="rgba(255,255,255,0.12)" label={s.text ?? `${Math.round(s.value)}%`} />
            <div><b>{s.label}</b><small>{s.sub}</small></div>
          </div>
        ))}
      </div>
    </div>
  );
}

function DeliveryCard({ delivery, title = 'Delivery trend', link = true }) {
  const w = delivery?.weeks || [];
  const done = w.reduce((s, x) => s + x.done, 0); const planned = w.reduce((s, x) => s + x.planned, 0); const onTime = w.reduce((s, x) => s + x.onTime, 0);
  return (
    <Card title={title} sub="Tasks due vs tasks finished, last 8 weeks" action={link && <More to="/reports">Reports</More>}>
      <div className="dx-figs">
        <div><span>Finished</span><b>{done}</b></div>
        <div><span>Were due</span><b>{planned}</b></div>
        <div><span>On time</span><b className={done && onTime / done < 0.8 ? 'text-warning-emphasis' : 'text-success'}>{done ? `${pct(onTime, done)}%` : '—'}</b></div>
        <div><span>Overdue now</span><b className={delivery?.overdue ? 'text-danger' : ''}>{delivery?.overdue ?? 0}</b></div>
      </div>
      <BarChart height={210} label="Tasks due and finished per week"
        labels={w.map((x) => short(x.week))}
        series={[{ name: 'Due', data: w.map((x) => x.planned), color: '#c7d7f5' }, { name: 'Finished', data: w.map((x) => x.done), color: '#2563eb' }]} />
    </Card>
  );
}

function HealthCard({ ps, status }) {
  const running = ps.filter((p) => p.status !== 'DRAFT');
  const n = { GREEN: 0, AMBER: 0, RED: 0 };
  for (const p of running) if (n[p.health] != null) n[p.health] += 1;
  const drafts = ps.filter((p) => p.status === 'DRAFT').length;
  const s = status || {};
  const work = (s.TODO || 0) + (s.IN_PROGRESS || 0) + (s.IN_REVIEW || 0) + (s.BLOCKED || 0) + (s.DONE || 0);
  return (
    <Card title="Portfolio health" sub={`${running.length} running${drafts ? ` · ${drafts} in planning` : ''}`}>
      <div className="dx-health">
        <Ring value={pct(n.GREEN, running.length)} size={112} stroke={11} color={TONE.ok} label={`${pct(n.GREEN, running.length)}%`} sub="on track" />
        <div className="flex-grow-1">
          <LegendRow color={TONE.ok} label="On track" value={n.GREEN} />
          <LegendRow color={TONE.warn} label="At risk" value={n.AMBER} />
          <LegendRow color={TONE.bad} label="Off track" value={n.RED} />
        </div>
      </div>
      <div className="dx-sep" />
      <div className="dx-mini-h"><span>All tasks</span><b>{pct(s.DONE || 0, work)}% done</b></div>
      <StackBar height={10} parts={[
        { label: 'Done', value: s.DONE || 0, color: TONE.ok }, { label: 'In progress', value: (s.IN_PROGRESS || 0) + (s.IN_REVIEW || 0), color: TONE.brand },
        { label: 'Blocked', value: s.BLOCKED || 0, color: TONE.bad }, { label: 'To do', value: s.TODO || 0, color: '#d8e0ea' }]} />
      <div className="dx-legend-inline">
        <span><i style={{ background: TONE.ok }} />Done {s.DONE || 0}</span><span><i style={{ background: TONE.brand }} />In progress {(s.IN_PROGRESS || 0) + (s.IN_REVIEW || 0)}</span>
        <span><i style={{ background: TONE.bad }} />Blocked {s.BLOCKED || 0}</span><span><i style={{ background: '#d8e0ea' }} />To do {s.TODO || 0}</span>
      </div>
    </Card>
  );
}

function ProjectsCard({ ps, hours }) {
  const rank = { RED: 0, AMBER: 1, GREEN: 2 };
  const rows = [...ps].filter((p) => p.status !== 'DRAFT').sort((a, b) => (rank[a.health] ?? 3) - (rank[b.health] ?? 3) || (a.plannedFinish || '').localeCompare(b.plannedFinish || '')).slice(0, 8);
  return (
    <Card title="Projects" sub="Running projects, the ones needing attention first" flush action={<More to="/projects">All projects</More>}>
      {!rows.length ? <div className="dx-empty">No running projects yet.</div> : (
        <table className="dx-table">
          <thead><tr><th>Project</th><th>Health</th><th>Progress</th><th>Effort</th><th>Schedule</th><th className="r">Finish</th></tr></thead>
          <tbody>{rows.map((p) => {
            const [hl, ht] = HEALTH[p.health] || ['—', 'muted'];
            const late = p.schedule?.finishVariance > 0;
            const h = hours.get(p.id);
            const effort = h && h.estimateHours ? pct(h.actualHours, h.estimateHours) : null;
            return (
              <tr key={p.id}>
                <td><Link to={`/projects/${p.id}`} className="dx-proj"><ProjectChip code={p.code} size={30} /><span className="min-w-0"><b className="truncate">{p.name}</b><small className="truncate">{p.customerName || 'Internal'} · {p.managerName || 'No manager'}{p.counts?.overdue ? <em> · {p.counts.overdue} overdue</em> : ''}</small></span></Link></td>
                <td><span className={`dx-pill ${ht}`}>{hl}</span></td>
                <td><div className="dx-prog"><Ring value={p.progress || 0} size={30} stroke={4} color={healthTone(p.health)} label="" /><b>{Math.round(p.progress || 0)}%</b></div></td>
                <td className="dx-effort">{effort == null ? <span className="text-muted small">—</span> : <><Meter value={Math.min(100, effort)} color={effort > 100 ? TONE.bad : TONE.cyan} /><small>{r1(h.actualHours)} / {r1(h.estimateHours)} h</small></>}</td>
                <td className={late ? 'dx-late' : 'dx-sched'}>{p.schedule ? (late ? `${p.schedule.finishVariance} days late` : SCHED[p.schedule.status] || '—') : 'Plan not approved'}</td>
                <td className="r dx-date">{short(p.schedule?.forecastFinish || p.plannedFinish)}</td>
              </tr>);
          })}</tbody>
        </table>)}
    </Card>
  );
}

function AttentionCard({ d, stats, manager }) {
  const [all, setAll] = useState(false);
  const items = [
    ...(d.approvals || []).map((x) => ({ key: `${x.kind}${x.id}`, icon: KIND[x.kind][0], tone: x.kind === 'PLAN_RETURNED' ? 'bad' : 'warn', title: x.title, meta: `${KIND[x.kind][1]}${x.code ? ` · ${x.code}` : ''} · waiting ${ago(x.since)}`, to: x.link, cta: x.kind === 'PLAN_RETURNED' ? 'Open' : 'Review' })),
    ...(d.blocked || []).map((t) => ({ key: `b${t.id}`, icon: OctagonAlert, tone: 'bad', title: t.title, meta: `Blocked · ${t.key}`, to: `/projects/${t.projectId}/tasks?item=${t.id}`, cta: 'Open' })),
    ...(stats?.breached ? [{ key: 'sla', icon: ShieldAlert, tone: 'bad', title: `${stats.breached} ticket${stats.breached === 1 ? '' : 's'} past the SLA`, meta: 'Support desk', to: '/tickets?view=breached', cta: 'Open' }] : []),
    ...(manager && stats?.unassigned ? [{ key: 'un', icon: Inbox, tone: 'warn', title: `${stats.unassigned} unassigned ticket${stats.unassigned === 1 ? '' : 's'}`, meta: 'Support desk', to: '/tickets?view=unassigned', cta: 'Assign' }] : []),
    ...(d.timesheet?.status === 'REJECTED' ? [{ key: 'ts', icon: Timer, tone: 'bad', title: 'Your timesheet was sent back', meta: `Week of ${fmtDate(d.timesheet.weekStart)}`, to: '/time', cta: 'Fix' }] : []),
  ];
  return (
    <Card title={<>Needs your attention{items.length > 0 && <span className="dx-count">{items.length}</span>}</>} sub="Decisions and blockers waiting on you">
      {!items.length ? <div className="dx-clear"><CheckCircle2 size={26} /><div><b>You’re all caught up</b><small>No approvals, blockers or late tickets.</small></div></div> : (
        <ul className="dx-att">{(all ? items : items.slice(0, 6)).map(({ key, icon: Icon, tone, title, meta, to, cta }) => (
          <li key={key}><span className={`dx-att-ic ${tone}`}><Icon size={15} /></span>
            <span className="min-w-0 flex-grow-1"><Link to={to} className="truncate d-block dx-att-t">{title}</Link><small className="truncate d-block">{meta}</small></span>
            <Link to={to} className="btn btn-sm dx-btn-soft">{cta}</Link></li>))}
          {items.length > 6 && <li className="dx-att-more"><button className="btn btn-sm btn-link px-0" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button></li>}</ul>)}
    </Card>
  );
}

function TeamCard({ workload }) {
  const rows = [...(workload || [])].sort((a, b) => b.pct - a.pct).slice(0, 6);
  const cap = workload?.reduce((s, x) => s + x.capacityHours, 0) || 0; const plan = workload?.reduce((s, x) => s + x.plannedHours, 0) || 0;
  return (
    <Card title="Team load" sub={`Next two weeks · ${pct(plan, cap)}% booked`} action={<More to="/planner">Planner</More>}>
      {!rows.length ? <div className="dx-empty sm">No team members on your projects.</div> : (
        <ul className="dx-team">{rows.map((m) => {
          const tone = m.pct > 100 ? TONE.bad : m.pct > 85 ? TONE.warn : m.pct < 40 ? TONE.muted : TONE.ok;
          return (
            <li key={m.userId}><Avatar name={m.name} />
              <div className="min-w-0 flex-grow-1"><div className="d-flex justify-content-between gap-2"><b className="truncate">{m.name}</b><span className="dx-team-p" style={{ color: tone }}>{m.pct}%</span></div>
                <Meter value={Math.min(100, m.pct)} color={tone} marker={85} /><small className="truncate d-block">{r1(m.plannedHours)} of {r1(m.capacityHours)} h planned · {r1(m.loggedHours)} h logged</small></div></li>);
        })}</ul>)}
    </Card>
  );
}

function SupportCard({ stats }) {
  if (!stats) return null;
  const pr = stats.byPriority || {};
  const trend = stats.trend || {};
  return (
    <Card title="Support desk" sub={`${stats.open} open · ${stats.createdToday ?? 0} new today`} action={<More to="/tickets">Queues</More>}>
      <div className="dx-support">
        <Ring value={(stats.slaCompliance ?? 0) * 100} size={88} stroke={9} color={stats.slaCompliance >= 0.9 ? TONE.ok : stats.slaCompliance >= 0.75 ? TONE.warn : TONE.bad} sub="SLA met" />
        <div className="dx-support-figs">
          <div><span>First reply</span><b>{stats.avgFirstResponseHours == null ? '—' : `${r1(stats.avgFirstResponseHours)} h`}</b></div>
          <div><span>Resolution</span><b>{stats.avgResolutionHours == null ? '—' : `${r1(stats.avgResolutionHours)} h`}</b></div>
          <div><span>Satisfaction</span><b>{stats.csat?.average ? <><Star size={13} className="dx-star" /> {r1(stats.csat.average)}</> : '—'}</b></div>
        </div>
      </div>
      <div className="dx-sep" />
      <div className="dx-mini-h"><span>Open by priority</span><b>{stats.breached ? <span className="text-danger">{stats.breached} past SLA</span> : 'All within SLA'}</b></div>
      <StackBar height={10} parts={[{ label: 'Critical', value: pr.CRITICAL || 0, color: '#b91c1c' }, { label: 'High', value: pr.HIGH || 0, color: TONE.warn }, { label: 'Medium', value: pr.MEDIUM || 0, color: TONE.brand }, { label: 'Low', value: pr.LOW || 0, color: '#cbd5e1' }]} />
      <div className="dx-legend-inline"><span><i style={{ background: '#b91c1c' }} />Critical {pr.CRITICAL || 0}</span><span><i style={{ background: TONE.warn }} />High {pr.HIGH || 0}</span><span><i style={{ background: TONE.brand }} />Medium {pr.MEDIUM || 0}</span><span><i style={{ background: '#cbd5e1' }} />Low {pr.LOW || 0}</span></div>
      {trend.created?.length > 1 && <div className="dx-trend"><span>New tickets, 14 days</span><Spark data={trend.created} width={150} height={30} color={TONE.violet} /></div>}
    </Card>
  );
}

function MilestonesCard({ milestones, today }) {
  const rows = (milestones || []).filter((m) => m.date <= addDays(today, 30)).slice(0, 6);
  return (
    <Card title="Milestones" sub="Next 30 days">
      {!rows.length ? <div className="dx-empty sm">No milestones in the next 30 days.</div> : (
        <ol className="dx-ms">{rows.map((m) => {
          const days = Math.round((Date.parse(m.date) - Date.parse(today)) / 864e5);
          return (
            <li key={m.id} className={m.overdue ? 'bad' : days <= 7 ? 'soon' : ''}>
              <span className="dx-ms-date"><b>{new Date(`${m.date}T00:00:00Z`).getUTCDate()}</b><small>{new Date(`${m.date}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' })}</small></span>
              <span className="min-w-0 flex-grow-1"><Link to={`/projects/${m.projectId}/plan`} className="truncate d-block dx-att-t"><Flag size={12} className="me-1" />{m.title}</Link>
                <small>{m.projectCode} · {m.overdue ? 'overdue' : days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`}</small></span></li>);
        })}</ol>)}
    </Card>
  );
}

function BudgetCard({ portfolio }) {
  const rows = (portfolio || []).filter((p) => p.budget?.amount);
  if (!rows.length) return null;
  return (
    <Card title={<><Wallet size={16} className="me-1" />Budgets</>} sub="Confidential · directors and administrators only" action={<More to="/reports">Reports</More>}>
      <ul className="dx-budget">{rows.slice(0, 5).map((p) => {
        const used = p.budget.usedPct ?? pct(p.budget.spent ?? 0, p.budget.amount);
        const tone = used > 100 ? TONE.bad : used > 85 ? TONE.warn : TONE.ok;
        return (
          <li key={p.id}><div className="d-flex justify-content-between gap-2"><Link to={`/projects/${p.id}`} className="truncate dx-att-t">{p.code} · {p.name}</Link><b style={{ color: tone }}>{Math.round(used)}%</b></div>
            <Meter value={Math.min(100, used)} color={tone} marker={p.progress} />
            <small>{fmtMoney(p.budget.spent ?? 0, p.budget.currency)} spent of {fmtMoney(p.budget.amount, p.budget.currency)} · progress {Math.round(p.progress || 0)}%</small></li>);
      })}</ul>
    </Card>
  );
}

function TasksCard({ tasks, today }) {
  const rows = [...tasks].sort((a, b) => Number(b.overdue) - Number(a.overdue) || (a.plannedFinish || '9').localeCompare(b.plannedFinish || '9')).slice(0, 8);
  return (
    <Card title="My tasks" sub={`${tasks.length} open`} flush action={<More to="/my-tasks">Assigned to me</More>}>
      {!rows.length ? <div className="dx-empty"><CheckCircle2 size={18} className="text-success" /> Nothing assigned to you right now.</div> : (
        <ul className="dx-tasks">{rows.map((t) => (
          <li key={t.id}>
            <Link to={`/projects/${t.projectId}/tasks?item=${t.id}`} className="dx-task">
              <span className={`dx-dot s-${t.status}`} title={STATUS[t.status]} />
              <span className="min-w-0 flex-grow-1"><b className="truncate">{t.title}</b><small className="truncate">{t.key}{t.parentTitle ? ` · ${t.parentTitle}` : ''} · {t.projectName}</small></span>
              <span className={`dx-st s-${t.status}`}>{STATUS[t.status]}</span>
              <span className={`dx-due ${t.overdue ? 'bad' : t.plannedFinish && t.plannedFinish <= addDays(today, 2) ? 'warn' : ''}`}><CalendarClock size={12} /> {t.overdue ? `Overdue · ${short(t.plannedFinish)}` : t.plannedFinish ? short(t.plannedFinish) : 'No date'}</span>
            </Link>
          </li>))}</ul>)}
    </Card>
  );
}

const PRI = { CRITICAL: 'bad', HIGH: 'warn', MEDIUM: 'brand', LOW: 'muted' };
function TicketsCard({ tickets }) {
  return (
    <Card title="My tickets" sub={`${tickets.length} open`} flush action={<More to="/tickets">Queues</More>}>
      {!tickets.length ? <div className="dx-empty sm"><CheckCircle2 size={18} className="text-success" /> No open tickets assigned to you.</div> : (
        <ul className="dx-tasks">{tickets.slice(0, 7).map((t) => (
          <li key={t.id}><Link to={`/tickets/${t.id}`} className="dx-task">
            <span className="dx-dot" style={{ background: TONE[PRI[t.priority]] }} title={t.priority} />
            <span className="min-w-0 flex-grow-1"><b className="truncate">{t.subject}</b><small className="truncate">#{t.number} · {t.priority.toLowerCase()} priority</small></span>
            <span className="dx-st">{t.status.replaceAll('_', ' ').toLowerCase()}</span></Link></li>))}</ul>)}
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
  const myOverdue = d.myTasks.filter((t) => t.overdue).length;
  const dueWeek = d.myTasks.filter((t) => !t.overdue && t.plannedFinish && t.plannedFinish <= addDays(today, 7)).length;
  const running = ps.filter((p) => p.status !== 'DRAFT');
  const attention = running.filter((p) => p.health && p.health !== 'GREEN').length;
  const [tsLabel, tsTone] = TS[d.timesheet?.status] || TS.DRAFT;
  const weekHours = r1(d.timesheet?.hours);
  const w = d.delivery?.weeks || [];
  const doneW = w.reduce((s, x) => s + x.done, 0); const onTimeW = w.reduce((s, x) => s + x.onTime, 0);
  const avgProgress = running.length ? running.reduce((s, p) => s + (p.progress || 0), 0) / running.length : 0;
  const cap = d.workload?.reduce((s, x) => s + x.capacityHours, 0) || 0; const plan = d.workload?.reduce((s, x) => s + x.plannedHours, 0) || 0;
  const hours = new Map((d.portfolio || []).map((p) => [p.id, p]));
  const line = myOverdue ? `You have ${myOverdue} overdue task${myOverdue === 1 ? '' : 's'} — start there.`
    : manager ? (attention ? `${attention} of ${running.length} projects need attention today.` : `All ${running.length} running projects are on track.`)
      : dueWeek ? `${dueWeek} of your tasks are due this week.` : 'Nothing urgent — a good day to get ahead.';
  const status = d.delivery?.status || {};
  const totalWork = Object.values(status).reduce((s, n) => s + n, 0);

  const heroStats = manager ? [
    { label: 'Portfolio progress', sub: `${running.length} running projects`, value: avgProgress, color: '#60a5fa' },
    { label: 'On-time delivery', sub: `${doneW} tasks in 8 weeks`, value: doneW ? (onTimeW / doneW) * 100 : 0, text: doneW ? undefined : '—', color: '#34d399' },
    { label: 'Team booked', sub: 'next two weeks', value: Math.min(100, pct(plan, cap)), text: `${pct(plan, cap)}%`, color: pct(plan, cap) > 100 ? '#f87171' : '#fbbf24' },
  ] : [
    { label: 'My week', sub: `${weekHours} of 40 h logged`, value: (weekHours / 40) * 100, text: `${weekHours}h`, color: '#60a5fa' },
    { label: 'On-time delivery', sub: 'my projects, 8 weeks', value: doneW ? (onTimeW / doneW) * 100 : 0, text: doneW ? undefined : '—', color: '#34d399' },
    { label: 'Work complete', sub: `${status.DONE || 0} of ${totalWork} tasks`, value: pct(status.DONE || 0, totalWork), color: '#a78bfa' },
  ];

  return (
    <div className="dx">
      <Hero user={user} line={line} manager={manager} stats={heroStats} />

      <div className="dx-kpis">
        {manager
          ? <Kpi to="/projects" icon={FolderKanban} tone="blue" label="Active projects" value={running.length} foot={attention ? <span className="t-warn">{attention} need attention</span> : <span className="t-ok">All on track</span>}>
            <StackBar height={6} parts={['GREEN', 'AMBER', 'RED'].map((h) => ({ label: HEALTH[h][0], value: running.filter((p) => p.health === h).length, color: healthTone(h) }))} /></Kpi>
          : <Kpi to="/my-tasks" icon={ListTodo} tone="blue" label="My open tasks" value={d.myTasks.length} foot={`${dueWeek} due this week`} />}
        <Kpi to={manager ? '/projects' : '/my-tasks'} icon={AlarmClock} tone={(manager ? d.delivery?.overdue : myOverdue) ? 'red' : 'green'} label={manager ? 'Overdue tasks' : 'Overdue'}
          value={manager ? d.delivery?.overdue ?? 0 : myOverdue} foot={manager ? `${d.blocked?.length || 0} blocked · across your projects` : myOverdue ? 'past their finish date' : 'Nothing late'} />
        <Kpi to="/tickets" icon={Inbox} tone={stats.data?.breached ? 'red' : 'violet'} label={manager ? 'Open tickets' : 'My tickets'} value={manager ? stats.data?.open ?? '—' : d.myTickets.length}
          foot={stats.data ? (stats.data.breached ? <span className="t-bad">{stats.data.breached} past SLA</span> : `${stats.data.unassigned} unassigned`) : ''}>
          {manager && stats.data?.trend?.created && <Spark data={stats.data.trend.created} width={150} height={26} color={TONE.violet} className="dx-kpi-spark" />}</Kpi>
        <Kpi to="/time" icon={Timer} tone="amber" label="My week" value={weekHours} unit=" h" foot={<span className={`dx-pill ${tsTone}`}>{tsLabel}</span>}>
          <Meter value={(weekHours / 40) * 100} color={TONE.warn} /></Kpi>
      </div>

      {manager ? <>
        <div className="dx-grid g-8-4">
          <DeliveryCard delivery={d.delivery} />
          <div className="dx-col"><AttentionCard d={d} stats={stats.data} manager={manager} /><BudgetCard portfolio={d.portfolio} /></div>
        </div>
        <ProjectsCard ps={ps} hours={hours} />
        <div className="dx-grid g-4-4-4">
          <HealthCard ps={ps} status={d.delivery?.status} />
          <TeamCard workload={d.workload} />
          <SupportCard stats={stats.data} />
        </div>
        <div className="dx-grid g-8-4">
          <TasksCard tasks={d.myTasks} today={today} />
          <MilestonesCard milestones={d.milestones || d.delivery?.milestones} today={today} />
        </div>
      </> : <>
        <div className="dx-grid g-8-4">
          <TasksCard tasks={d.myTasks} today={today} />
          <div className="dx-col"><AttentionCard d={d} stats={stats.data} manager={false} /><MilestonesCard milestones={d.delivery?.milestones} today={today} /></div>
        </div>
        <div className="dx-grid g-8-4">
          <DeliveryCard delivery={d.delivery} title="My projects — delivery" link={false} />
          <TicketsCard tickets={d.myTickets} />
        </div>
      </>}
    </div>
  );
}
