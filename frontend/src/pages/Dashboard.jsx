import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlarmClock, ArrowRight, BarChart3, Users, CalendarClock, CheckCircle2, ClipboardCheck, FileCheck2, Flag, FolderKanban, GitPullRequestArrow, Hourglass, Inbox, ListTodo, OctagonAlert, Plus, ShieldAlert, Star, Timer, Undo2, Wallet } from 'lucide-react';
import { get } from '../api/client.js';
import { useLoad } from '../lib/hooks.js';
import { useLive } from '../lib/live.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { fmtDate, fmtMoney } from '../lib/format.js';
import { Avatar, ErrorBox, Loading, ProjectChip } from '../components/ui.jsx';
import { BarChart } from '../components/BarChart.jsx';
import { Meter, Ring, Spark, StackBar, LegendRow, TONE, healthTone } from '../components/viz.jsx';

/**
 * The staff dashboard, one per kind of person:
 *  - administrators and project directors: the portfolio — every project, its status, health, schedule and budget;
 *  - project managers: the projects they run, as tiles, with their team, approvals and milestones;
 *  - team members: their own tasks, week, deadlines, tickets and the projects they are on.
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

/** Compact headline number. */
function Kpi({ to, icon: Icon, tone, label, value, unit, foot, children }) {
  return (
    <Link to={to} className={`dx-kpi t-${tone}`}>
      <span className="dx-kpi-ic"><Icon size={15} /></span>
      <span className="dx-kpi-main">
        <span className="dx-kpi-l">{label}</span>
        <span className="dx-kpi-row"><span className="dx-kpi-v">{value}{unit && <small>{unit}</small>}</span>{foot && <span className="dx-kpi-f">{foot}</span>}</span>
        {children}
      </span>
    </Link>
  );
}

/** Slim page header: greeting, one-line summary, three small dials and the main actions — one row. */
function Head({ user, title, line, stats, actions }) {
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return (
    <div className="dx-head">
      <span className="dx-eyebrow dx-corner">{title} · {new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</span>
      <div className="dx-head-text">
        <h1>{greet}, {user?.name?.split(' ')[0]}</h1>
        <p>{line}</p>
      </div>
      <div className="dx-head-stats">
        {stats.map((x) => (
          <div key={x.label} className="dx-head-stat" title={x.sub}>
            <Ring value={x.value} size={42} stroke={5} color={x.color} track="rgba(255,255,255,0.14)" label={x.text ?? `${Math.round(x.value)}%`} />
            <div><b>{x.label}</b><small>{x.sub}</small></div>
          </div>
        ))}
      </div>
      <div className="dx-head-actions">{actions}</div>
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

const PSTATUS = { ACTIVE: ['Active', 'info'], ON_HOLD: ['On hold', 'warn'], DRAFT: ['Planning', 'muted'], COMPLETED: ['Completed', 'ok'] };
function schedText(p) {
  if (!p.schedule) return p.status === 'DRAFT' ? 'In planning' : 'Plan not approved';
  return p.schedule.finishVariance > 0 ? `${p.schedule.finishVariance} days late` : SCHED[p.schedule.status] || '—';
}

/** Every project in view, the ones needing attention first. Budget column only when the server sent budgets. */
function ProjectsCard({ ps, hours, title = 'Projects', sub = 'Running projects, the ones needing attention first', limit = 10 }) {
  const rank = { RED: 0, AMBER: 1, GREEN: 2 };
  const srank = { ACTIVE: 0, ON_HOLD: 1, DRAFT: 2 };
  const rows = [...ps].sort((a, b) => (srank[a.status] ?? 3) - (srank[b.status] ?? 3) || (rank[a.health] ?? 3) - (rank[b.health] ?? 3) || (a.plannedFinish || '').localeCompare(b.plannedFinish || '')).slice(0, limit);
  const money = rows.some((p) => hours.get(p.id)?.budget);
  return (
    <Card title={title} sub={sub} flush action={<More to="/projects">All projects</More>}>
      {!rows.length ? <div className="dx-empty">No projects yet.</div> : (
        <table className="dx-table">
          <thead><tr><th>Project</th><th>Status</th><th>Health</th><th>Progress</th><th>Effort</th>{money && <th>Budget used</th>}<th>Schedule</th><th className="r">Finish</th></tr></thead>
          <tbody>{rows.map((p) => {
            const [hl, ht] = HEALTH[p.health] || ['—', 'muted'];
            const [sl, st] = PSTATUS[p.status] || [p.status, 'muted'];
            const late = p.schedule?.finishVariance > 0;
            const h = hours.get(p.id);
            const effort = h && h.estimateHours ? pct(h.actualHours, h.estimateHours) : null;
            const b = h?.budget; const used = b ? Math.round(b.usedPct ?? pct(b.spent ?? 0, b.amount)) : null;
            return (
              <tr key={p.id}>
                <td><Link to={`/projects/${p.id}`} className="dx-proj"><ProjectChip code={p.code} size={28} /><span className="min-w-0"><b className="truncate">{p.name}</b><small className="truncate">{p.customerName || 'Internal'} · {p.managerName || 'No manager'}{p.counts?.overdue ? <em> · {p.counts.overdue} overdue</em> : ''}</small></span></Link></td>
                <td><span className={`dx-pill ${st}`}>{sl}</span></td>
                <td>{p.status === 'DRAFT' ? <span className="text-muted small">—</span> : <span className={`dx-pill ${ht}`}>{hl}</span>}</td>
                <td><div className="dx-prog"><Ring value={p.progress || 0} size={26} stroke={4} color={healthTone(p.health)} label="" /><b>{Math.round(p.progress || 0)}%</b></div></td>
                <td className="dx-effort">{effort == null ? <span className="text-muted small">—</span> : <><Meter value={Math.min(100, effort)} color={effort > 100 ? TONE.bad : TONE.cyan} /><small>{r1(h.actualHours)} / {r1(h.estimateHours)} h</small></>}</td>
                {money && <td className="dx-effort">{used == null ? <span className="text-muted small">—</span> : <><Meter value={Math.min(100, used)} color={used > 100 ? TONE.bad : used > 85 ? TONE.warn : TONE.ok} marker={p.progress} /><small>{used}% · {fmtMoney(b.spent ?? 0, b.currency)}</small></>}</td>}
                <td className={late ? 'dx-late' : 'dx-sched'}>{schedText(p)}</td>
                <td className="r dx-date">{short(p.schedule?.forecastFinish || p.plannedFinish)}</td>
              </tr>);
          })}</tbody>
        </table>)}
    </Card>
  );
}

/** Where the portfolio stands: lifecycle status, schedule position and health, as three bars. */
function StatusMixCard({ ps }) {
  const count = (f) => ps.filter(f).length;
  const running = ps.filter((p) => p.status !== 'DRAFT');
  const sched = { ahead: 0, on: 0, risk: 0, late: 0, none: 0 };
  for (const p of running) {
    const s = p.schedule;
    if (!s) sched.none += 1; else if (s.finishVariance > 0 || s.status === 'DELAYED') sched.late += 1; else if (s.status === 'AT_RISK') sched.risk += 1; else if (s.status === 'AHEAD') sched.ahead += 1; else sched.on += 1;
  }
  const rows = [
    ['Lifecycle', [{ label: 'Active', value: count((p) => p.status === 'ACTIVE'), color: TONE.brand }, { label: 'On hold', value: count((p) => p.status === 'ON_HOLD'), color: TONE.warn }, { label: 'Planning', value: count((p) => p.status === 'DRAFT'), color: '#cbd5e1' }]],
    ['Schedule', [{ label: 'Ahead', value: sched.ahead, color: TONE.cyan }, { label: 'On schedule', value: sched.on, color: TONE.ok }, { label: 'At risk', value: sched.risk, color: TONE.warn }, { label: 'Late', value: sched.late, color: TONE.bad }, { label: 'Plan not approved', value: sched.none, color: '#cbd5e1' }]],
    ['Health', ['GREEN', 'AMBER', 'RED'].map((h) => ({ label: HEALTH[h][0], value: running.filter((p) => p.health === h).length, color: healthTone(h) }))],
  ];
  return (
    <Card title="Project status" sub={`${ps.length} projects · ${running.length} running`}>
      <div className="dx-mix">{rows.map(([label, parts]) => (
        <div key={label} className="dx-mix-row">
          <div className="dx-mini-h"><span>{label}</span></div>
          <StackBar height={10} parts={parts} />
          <div className="dx-legend-inline">{parts.filter((x) => x.value).map((x) => <span key={x.label}><i style={{ background: x.color }} />{x.label} {x.value}</span>)}</div>
        </div>))}
      </div>
    </Card>
  );
}

/** Project manager: one tile per project they run. */
function ProjectTiles({ ps, hours, today }) {
  if (!ps.length) return <Card title="Your projects" sub="Projects where you are the project manager"><div className="dx-empty">You are not managing a project yet.</div></Card>;
  return (
    <section className="dx-tiles" aria-label="Your projects">
      {ps.map((p) => {
        const [hl, ht] = HEALTH[p.health] || ['—', 'muted'];
        const [sl, st] = PSTATUS[p.status] || [p.status, 'muted'];
        const late = p.schedule?.finishVariance > 0;
        const h = hours.get(p.id);
        const next = (h?.milestonesNext || [])[0];
        return (
          <Link key={p.id} to={`/projects/${p.id}`} className="dx-tile">
            <div className="dx-tile-top"><ProjectChip code={p.code} size={28} /><span className="min-w-0 flex-grow-1"><b className="truncate d-block">{p.name}</b><small className="truncate d-block">{p.customerName || 'Internal'} · {p.code}</small></span>
              <span className={`dx-pill ${p.status === 'ACTIVE' ? ht : st}`}>{p.status === 'ACTIVE' ? hl : sl}</span></div>
            <div className="dx-tile-mid">
              <Ring value={p.progress || 0} size={54} stroke={6} color={healthTone(p.health)} />
              <div className="dx-tile-facts">
                <div><span>Schedule</span><b className={late ? 'text-danger' : ''}>{schedText(p)}</b></div>
                <div><span>Open tasks</span><b>{p.counts?.open ?? '—'}{p.counts?.overdue ? <em className="text-danger"> · {p.counts.overdue} late</em> : ''}</b></div>
                <div><span>Effort</span><b>{h?.estimateHours ? `${r1(h.actualHours)} / ${r1(h.estimateHours)} h` : '—'}</b></div>
              </div>
            </div>
            <div className="dx-tile-foot"><span><CalendarClock size={12} /> Finish {short(p.schedule?.forecastFinish || p.plannedFinish)}</span>{next && <span className={next.date < today ? 'text-danger' : ''}><Flag size={12} /> {next.title} · {short(next.date)}</span>}</div>
          </Link>);
      })}
    </section>
  );
}

/** Team member: the projects they work on and how much of it is theirs. */
function MyProjectsCard({ ps, tasks }) {
  const mine = new Map(); for (const t of tasks) mine.set(t.projectId, (mine.get(t.projectId) || 0) + 1);
  return (
    <Card title="My projects" sub={`${ps.length} project${ps.length === 1 ? '' : 's'} you are on`} flush action={<More to="/projects">Projects</More>}>
      {!ps.length ? <div className="dx-empty sm">You are not on a running project.</div> : (
        <ul className="dx-tasks">{ps.slice(0, 8).map((p) => (
          <li key={p.id}><Link to={`/projects/${p.id}`} className="dx-task">
            <ProjectChip code={p.code} size={26} />
            <span className="min-w-0 flex-grow-1"><b className="truncate">{p.name}</b><small className="truncate">{p.managerName ? `PM ${p.managerName}` : 'No manager'} · finish {short(p.schedule?.forecastFinish || p.plannedFinish)}</small></span>
            <span className="dx-mine">{mine.get(p.id) || 0} mine</span>
            <span className="dx-prog"><Ring value={p.progress || 0} size={26} stroke={4} color={healthTone(p.health)} label="" /><b>{Math.round(p.progress || 0)}%</b></span>
          </Link></li>))}</ul>)}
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
  const { user } = useAuth();
  const dash = useLoad(() => get('/dashboard'), []);
  const projects = useLoad(() => get('/projects', { status: 'ACTIVE,ON_HOLD,DRAFT', pageSize: 100, sort: 'plannedFinish', dir: 'asc' }).catch(() => ({ data: [] })), []);
  const stats = useLoad(() => get('/tickets/stats').catch(() => null), []);
  useLive((e) => e.type === 'work.changed', () => { dash.reload({ silent: true }); projects.reload({ silent: true }); });
  useLive((e) => e.type.startsWith('ticket'), () => stats.reload({ silent: true }));
  if (dash.error) return <ErrorBox error={dash.error} onRetry={dash.reload} />;
  if (!dash.data || !projects.data) return <Loading rows={8} />;
  const d = dash.data;
  // portfolio = administrators and project directors; manager = project managers; employee = team members
  const scope = d.scope || (d.kind === 'employee' ? 'employee' : 'portfolio');
  const today = iso(new Date());
  const all = projects.data.data || [];
  const info = new Map((d.portfolio || []).map((p) => [p.id, { ...p, milestonesNext: (d.milestones || []).filter((m) => m.projectId === p.id) }]));
  const ps = scope === 'manager' ? all.filter((p) => info.has(p.id)) : scope === 'employee' ? all.filter((p) => p.status !== 'DRAFT') : all;
  const running = ps.filter((p) => p.status !== 'DRAFT');
  const attention = running.filter((p) => p.health && p.health !== 'GREEN').length;
  const myOverdue = d.myTasks.filter((t) => t.overdue).length;
  const dueWeek = d.myTasks.filter((t) => !t.overdue && t.plannedFinish && t.plannedFinish <= addDays(today, 7)).length;
  const [tsLabel, tsTone] = TS[d.timesheet?.status] || TS.DRAFT;
  const weekHours = r1(d.timesheet?.hours);
  const w = d.delivery?.weeks || [];
  const doneW = w.reduce((s, x) => s + x.done, 0); const onTimeW = w.reduce((s, x) => s + x.onTime, 0);
  const onTime = { label: 'On-time delivery', sub: `${doneW} tasks finished in 8 weeks`, value: doneW ? (onTimeW / doneW) * 100 : 0, text: doneW ? undefined : '—', color: '#34d399' };
  const avgProgress = running.length ? running.reduce((s, p) => s + (p.progress || 0), 0) / running.length : 0;
  const cap = d.workload?.reduce((s, x) => s + x.capacityHours, 0) || 0; const plan = d.workload?.reduce((s, x) => s + x.plannedHours, 0) || 0;
  const status = d.delivery?.status || {};
  const totalWork = Object.values(status).reduce((s, n) => s + n, 0);
  const ms30 = (d.milestones || d.delivery?.milestones || []).filter((m) => m.date <= addDays(today, 30));
  const actions = (extra) => <>
    <Link to="/my-tasks" className="btn btn-sm dx-btn-light"><ListTodo size={14} /> My tasks</Link>
    <Link to="/time" className="btn btn-sm dx-btn-ghost"><Timer size={14} /> Log time</Link>{extra}</>;

  if (scope === 'employee') {
    const blocked = d.blocked?.length || 0;
    return (
      <div className="dx">
        <Head user={user} title="My work" stats={[
          { label: 'My week', sub: `${weekHours} of 40 h logged`, value: (weekHours / 40) * 100, text: `${weekHours}h`, color: '#60a5fa' },
          { label: 'Work complete', sub: `${status.DONE || 0} of ${totalWork} tasks on my projects`, value: pct(status.DONE || 0, totalWork), color: '#a78bfa' },
          onTime]}
          line={myOverdue ? `You have ${myOverdue} overdue task${myOverdue === 1 ? '' : 's'} — start there.` : dueWeek ? `${dueWeek} of your tasks are due this week.` : 'Nothing urgent — a good day to get ahead.'}
          actions={actions()} />
        <div className="dx-kpis n6">
          <Kpi to="/my-tasks" icon={ListTodo} tone="blue" label="Open tasks" value={d.myTasks.length} />
          <Kpi to="/my-tasks" icon={CalendarClock} tone="violet" label="Due this week" value={dueWeek} />
          <Kpi to="/my-tasks" icon={AlarmClock} tone={myOverdue ? 'red' : 'green'} label="Overdue" value={myOverdue} foot={myOverdue ? 'past finish date' : 'none late'} />
          <Kpi to="/my-tasks" icon={OctagonAlert} tone={blocked ? 'red' : 'green'} label="Blocked" value={blocked} />
          <Kpi to="/tickets" icon={Inbox} tone="violet" label="My tickets" value={d.myTickets.length} />
          <Kpi to="/time" icon={Timer} tone="amber" label="My week" value={weekHours} unit=" h" foot={<span className={`dx-pill ${tsTone}`}>{tsLabel}</span>} />
        </div>
        <div className="dx-grid g-8-4">
          <TasksCard tasks={d.myTasks} today={today} />
          <div className="dx-col"><AttentionCard d={d} stats={stats.data} manager={false} /><MilestonesCard milestones={d.delivery?.milestones} today={today} /></div>
        </div>
        <div className="dx-grid g-8-4">
          <MyProjectsCard ps={ps} tasks={d.myTasks} />
          <TicketsCard tickets={d.myTickets} />
        </div>
      </div>
    );
  }

  if (scope === 'manager') {
    const approvals = (d.approvals || []).length;
    return (
      <div className="dx">
        <Head user={user} title="My projects" stats={[
          { label: 'Progress', sub: `average of ${running.length} running projects`, value: avgProgress, color: '#60a5fa' },
          onTime,
          { label: 'Team booked', sub: 'next two weeks', value: Math.min(100, pct(plan, cap)), text: `${pct(plan, cap)}%`, color: pct(plan, cap) > 100 ? '#f87171' : '#fbbf24' }]}
          line={attention ? `${attention} of your ${running.length} running projects need attention.` : running.length ? `All ${running.length} of your running projects are on track.` : 'You are not running a project yet.'}
          actions={actions(<Link to="/projects?new=1" className="btn btn-sm dx-btn-ghost"><Plus size={14} /> New project</Link>)} />
        <div className="dx-kpis n6">
          <Kpi to="/projects" icon={FolderKanban} tone="blue" label="My projects" value={ps.length} foot={attention ? <span className="t-warn">{attention} at risk</span> : <span className="t-ok">on track</span>}>
            <StackBar height={4} parts={['GREEN', 'AMBER', 'RED'].map((h) => ({ label: HEALTH[h][0], value: running.filter((p) => p.health === h).length, color: healthTone(h) }))} /></Kpi>
          <Kpi to="/projects" icon={AlarmClock} tone={d.delivery?.overdue ? 'red' : 'green'} label="Overdue tasks" value={d.delivery?.overdue ?? 0} />
          <Kpi to="/projects" icon={OctagonAlert} tone={d.blocked?.length ? 'red' : 'green'} label="Blocked" value={d.blocked?.length || 0} />
          <Kpi to="/time?tab=approvals" icon={ClipboardCheck} tone={approvals ? 'amber' : 'green'} label="Waiting on you" value={approvals} />
          <Kpi to="/projects" icon={Flag} tone="violet" label="Milestones" value={ms30.length} foot="next 30 days" />
          <Kpi to="/time" icon={Timer} tone="amber" label="My week" value={weekHours} unit=" h" foot={<span className={`dx-pill ${tsTone}`}>{tsLabel}</span>} />
        </div>
        <ProjectTiles ps={ps} hours={info} today={today} />
        <div className="dx-grid g-8-4">
          <DeliveryCard delivery={d.delivery} title="Delivery on my projects" />
          <AttentionCard d={d} stats={stats.data} manager />
        </div>
        <div className="dx-grid g-4-4-4">
          <TeamCard workload={d.workload} />
          <MilestonesCard milestones={d.milestones} today={today} />
          <SupportCard stats={stats.data} />
        </div>
        {d.myTasks.length > 0 && <TasksCard tasks={d.myTasks} today={today} />}
      </div>
    );
  }

  // portfolio: administrators and project directors
  const budgets = (d.portfolio || []).filter((p) => p.budget?.amount);
  const cur = budgets[0]?.budget.currency;
  const same = budgets.filter((p) => p.budget.currency === cur);
  const bTotal = same.reduce((s, p) => s + Number(p.budget.amount || 0), 0); const bSpent = same.reduce((s, p) => s + Number(p.budget.spent || 0), 0);
  const n = { GREEN: 0, AMBER: 0, RED: 0 }; for (const p of running) if (n[p.health] != null) n[p.health] += 1;
  return (
    <div className="dx">
      <Head user={user} title="Portfolio overview" stats={[
        { label: 'Portfolio progress', sub: `average of ${running.length} running projects`, value: avgProgress, color: '#60a5fa' },
        onTime,
        budgets.length ? { label: 'Budget used', sub: `${fmtMoney(bSpent, cur)} of ${fmtMoney(bTotal, cur)} · confidential`, value: Math.min(100, pct(bSpent, bTotal)), text: `${pct(bSpent, bTotal)}%`, color: pct(bSpent, bTotal) > 100 ? '#f87171' : '#fbbf24' }
          : { label: 'Team booked', sub: 'next two weeks', value: Math.min(100, pct(plan, cap)), text: `${pct(plan, cap)}%`, color: '#fbbf24' }]}
        line={attention ? `${attention} of ${running.length} running projects need attention.` : running.length ? `All ${running.length} running projects are on track.` : 'No running projects yet.'}
        actions={<><Link to="/projects?new=1" className="btn btn-sm dx-btn-light"><Plus size={14} /> New project</Link><Link to="/reports" className="btn btn-sm dx-btn-ghost"><BarChart3 size={14} /> Reports</Link><Link to="/planner" className="btn btn-sm dx-btn-ghost"><Users size={14} /> Resource planner</Link></>} />
      <div className="dx-kpis n6">
        <Kpi to="/projects" icon={FolderKanban} tone="blue" label="Projects" value={ps.length} foot={`${running.length} running`}>
          <StackBar height={4} parts={['GREEN', 'AMBER', 'RED'].map((h) => ({ label: HEALTH[h][0], value: n[h], color: healthTone(h) }))} /></Kpi>
        <Kpi to="/projects" icon={CheckCircle2} tone="green" label="On track" value={n.GREEN} foot={`of ${running.length}`} />
        <Kpi to="/projects" icon={ShieldAlert} tone={n.AMBER + n.RED ? 'red' : 'green'} label="Need attention" value={n.AMBER + n.RED} foot={n.RED ? <span className="t-bad">{n.RED} off track</span> : n.AMBER ? <span className="t-warn">{n.AMBER} at risk</span> : 'none'} />
        <Kpi to="/projects" icon={AlarmClock} tone={d.delivery?.overdue ? 'red' : 'green'} label="Overdue tasks" value={d.delivery?.overdue ?? 0} foot={`${d.blocked?.length || 0} blocked`} />
        <Kpi to="/projects" icon={Flag} tone="violet" label="Milestones" value={ms30.length} foot="next 30 days" />
        {budgets.length
          ? <Kpi to="/reports" icon={Wallet} tone={pct(bSpent, bTotal) > 100 ? 'red' : 'amber'} label="Budget spent" value={fmtMoney(bSpent, cur)} foot={`${pct(bSpent, bTotal)}% of ${fmtMoney(bTotal, cur)}`} />
          : <Kpi to="/tickets" icon={Inbox} tone={stats.data?.breached ? 'red' : 'violet'} label="Open tickets" value={stats.data?.open ?? '—'} foot={stats.data?.breached ? <span className="t-bad">{stats.data.breached} past SLA</span> : ''} />}
      </div>
      <div className="dx-grid g-4-4-4">
        <HealthCard ps={ps} status={d.delivery?.status} />
        <StatusMixCard ps={ps} />
        {budgets.length ? <BudgetCard portfolio={d.portfolio} /> : <MilestonesCard milestones={d.milestones} today={today} />}
      </div>
      <ProjectsCard ps={ps} hours={info} title="All projects" sub="Every project in the portfolio — running first, the ones needing attention on top" limit={15} />
      <div className="dx-grid g-8-4">
        <DeliveryCard delivery={d.delivery} title="Portfolio delivery" />
        <AttentionCard d={d} stats={stats.data} manager />
      </div>
      <div className="dx-grid g-4-4-4">
        <TeamCard workload={d.workload} />
        <SupportCard stats={stats.data} />
        {budgets.length ? <MilestonesCard milestones={d.milestones} today={today} /> : <TicketsCard tickets={d.myTickets} />}
      </div>
    </div>
  );
}
