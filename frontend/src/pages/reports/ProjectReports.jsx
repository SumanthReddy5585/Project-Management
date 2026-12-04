import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, FileDown, FileSpreadsheet, Loader2, CalendarDays, CalendarRange, Zap, LayoutList, CheckCircle2, AlertTriangle, XCircle, Info, Lock, Flag, CalendarClock, PackageCheck, Timer, OctagonAlert, ShieldAlert, LifeBuoy, Wallet, Gauge, Sparkles, TrendingDown, Repeat2, ListChecks, Clock } from 'lucide-react';
import { Ring } from '../../components/viz.jsx';
import BudgetPanel from '../../components/BudgetPanel.jsx';
import { get } from '../../api/client.js';
import { useLoad } from '../../lib/hooks.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { ErrorBox, Loading, useToast } from '../../components/ui.jsx';
import { BarChart, LineChart, Donut } from '../../components/BarChart.jsx';
import { periodDoc, sprintDoc, STATUS, HEALTH } from './reportDoc.js';
import { downloadPdf, downloadXlsx } from './reportExport.js';

const iso = (x) => x.toISOString().slice(0, 10);
const addDays = (s, n) => { const x = new Date(`${s}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return iso(x); };
const monday = (s) => { const x = new Date(`${s}T00:00:00Z`); const w = x.getUTCDay(); return addDays(s, w === 0 ? -6 : 1 - w); };
const monthStart = (s) => `${s.slice(0, 7)}-01`;
const monthEnd = (s) => { const x = new Date(`${monthStart(s)}T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + 1); x.setUTCDate(0); return iso(x); };
const addMonths = (s, n) => { const x = new Date(`${monthStart(s)}T00:00:00Z`); x.setUTCMonth(x.getUTCMonth() + n); return iso(x); };
const fmt = (s, o) => new Date(`${s}T00:00:00Z`).toLocaleDateString(undefined, { ...o, timeZone: 'UTC' });

const KINDS = [['summary', 'Project summary', LayoutList], ['sprint', 'Sprint report', Zap], ['week', 'Weekly report', CalendarDays], ['month', 'Monthly report', CalendarRange]];
const STATUS_COLORS = { TODO: '#cbd5e1', IN_PROGRESS: '#2563eb', IN_REVIEW: '#8b5cf6', BLOCKED: '#dc2626', DONE: '#16a34a' };

/** Sprint, weekly, monthly and summary reports for one project, on screen and as PDF / Excel downloads. */
export function ProjectReports({ projectId, initialKind = 'summary' }) {
  const today = iso(new Date());
  const { me } = useAuth();
  const toast = useToast();
  const [params] = useSearchParams();
  const [kind, setKind] = useState(['summary', 'sprint', 'week', 'month'].includes(params.get('report')) ? params.get('report') : initialKind);
  const [week, setWeek] = useState(monday(today));
  const [month, setMonth] = useState(monthStart(today));
  const [sprintId, setSprintId] = useState('');
  const [busy, setBusy] = useState('');
  const opts = useLoad(() => get(`/projects/${projectId}/reports/options`), [projectId]);
  const sprints = opts.data?.sprints || [];
  const sid = sprintId || sprints.find((s) => s.status === 'ACTIVE')?.id || [...sprints].reverse().find((s) => s.status === 'COMPLETED')?.id || sprints[0]?.id || '';
  const start = opts.data?.plannedStart && opts.data.plannedStart < today ? opts.data.plannedStart : today;
  const q = kind === 'week' ? { from: week, to: addDays(week, 6), kind: 'week' } : kind === 'month' ? { from: month, to: monthEnd(month), kind: 'month' } : { from: start, to: today, kind: 'project' };
  const rep = useLoad(() => {
    if (!opts.data) return Promise.resolve(null);
    if (kind === 'sprint') return sid ? get(`/projects/${projectId}/reports/sprint/${sid}`) : Promise.resolve(null);
    return get(`/projects/${projectId}/reports/period`, q);
  }, [projectId, kind, week, month, sid, Boolean(opts.data)]);
  const doc = useMemo(() => (!rep.data ? null : rep.data.kind === 'sprint' ? sprintDoc(rep.data) : periodDoc(rep.data)), [rep.data]);
  const save = async (what) => {
    setBusy(what);
    try { await (what === 'pdf' ? downloadPdf(doc, me?.organization?.name) : downloadXlsx(doc)); } catch (e) { toast(`Could not create the file: ${e.message}`, 'error'); } finally { setBusy(''); }
  };
  const stale = rep.loading && rep.data;

  return (
    <div className="rp">
      <div className="rp-bar">
        <div className="rp-kinds" role="tablist" aria-label="Report">{KINDS.map(([k, label, Icon]) => <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}><Icon size={15} />{label}</button>)}</div>
        <div className="rp-period">
          {kind === 'week' && <><button className="btn btn-light btn-icon btn-sm" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}><ChevronLeft size={16} /></button>
            <span className="rp-plabel">{fmt(week, { day: 'numeric', month: 'short' })} – {fmt(addDays(week, 6), { day: 'numeric', month: 'short', year: 'numeric' })}</span>
            <button className="btn btn-light btn-icon btn-sm" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}><ChevronRight size={16} /></button>
            {week !== monday(today) && <button className="btn btn-sm btn-link" onClick={() => setWeek(monday(today))}>This week</button>}</>}
          {kind === 'month' && <><button className="btn btn-light btn-icon btn-sm" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft size={16} /></button>
            <span className="rp-plabel">{fmt(month, { month: 'long', year: 'numeric' })}</span>
            <button className="btn btn-light btn-icon btn-sm" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight size={16} /></button>
            {month !== monthStart(today) && <button className="btn btn-sm btn-link" onClick={() => setMonth(monthStart(today))}>This month</button>}</>}
          {kind === 'sprint' && (sprints.length ? <select className="form-select form-select-sm" style={{ width: 'auto' }} value={sid} onChange={(e) => setSprintId(e.target.value)} aria-label="Sprint">
            {sprints.map((s) => <option key={s.id} value={s.id}>{s.name} · {fmt(s.startDate, { day: 'numeric', month: 'short' })} – {fmt(s.endDate, { day: 'numeric', month: 'short' })}{s.status === 'ACTIVE' ? ' (running)' : s.status === 'COMPLETED' ? ' (completed)' : ''}</option>)}</select> : null)}
          {kind === 'summary' && <span className="rp-plabel">Project to date</span>}
        </div>
        <div className="rp-dl">
          <button className="btn btn-sm btn-light" disabled={!doc || !!busy} onClick={() => save('xlsx')}>{busy === 'xlsx' ? <Loader2 size={15} className="spin" /> : <FileSpreadsheet size={15} />} Excel</button>
          <button className="btn btn-sm btn-primary" disabled={!doc || !!busy} onClick={() => save('pdf')}>{busy === 'pdf' ? <Loader2 size={15} className="spin" /> : <FileDown size={15} />} Download PDF</button>
        </div>
      </div>
      <ErrorBox error={opts.error || rep.error} onRetry={() => { opts.reload(); rep.reload(); }} />
      {kind === 'sprint' && opts.data && !sprints.length ? <div className="rp-empty"><Zap size={22} /><b>This project has no sprints yet.</b><span>Create sprints on the project’s Plan page; their reports appear here.</span></div>
        : !doc ? <Loading rows={8} /> : <div className={stale ? 'rp-stale' : ''}><ReportView doc={doc} /></div>}
    </div>
  );
}

const TONE_C = { ok: '#16a34a', warn: '#d97706', bad: '#dc2626', muted: '#94a3b8' };
const TONE_ICON = { ok: CheckCircle2, warn: AlertTriangle, bad: XCircle, muted: Info };
const fmtD = (s) => (s ? fmt(s, { day: 'numeric', month: 'short' }) : '—');
const initials = (n = '') => n.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase();
const AV = ['#dbeafe:#1e40af', '#dcfce7:#166534', '#fae8ff:#86198f', '#ffedd5:#9a3412', '#e0f2fe:#075985', '#fef9c3:#854d0e', '#ede9fe:#5b21b6'];
const avc = (n = '') => { let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) | 0; return AV[Math.abs(h) % AV.length].split(':'); };
const Av = ({ name, size = 34 }) => { const [bg, fg] = avc(name); return <span className="rx-av" style={{ width: size, height: size, background: bg, color: fg }}>{initials(name)}</span>; };

function Sec({ title, sub, n, children, className = '', right }) {
  return (
    <section className={`rx-sec ${className}`}>
      <header><div><h3>{title}{n != null && <span className="rx-n">{n}</span>}</h3>{sub && <p>{sub}</p>}</div>{right}</header>
      {children}
    </section>
  );
}

function Cover({ doc }) {
  const c = doc.cover;
  return (
    <header className="rx-cover">
      <div className="rx-cover-main">
        <span className="rx-eyebrow">{doc.title}</span>
        <h2>{doc.projectLine}</h2>
        <div className="rx-period"><CalendarRange size={14} /> {doc.period}</div>
        <dl className="rx-people">{c.people.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </div>
      <div className="rx-cover-side">
        <span className={`rx-health h-${doc.health}`}><i />{HEALTH[doc.health] || '—'}</span>
        <div className="rx-cover-ring">
          <Ring value={c.progress} size={112} stroke={10} color="#60a5fa" track="rgba(255,255,255,.14)" label={`${c.progress}%`} sub={c.progressLabel || 'complete'} />
          <div>
            {c.expected != null && <div className="rx-exp"><span>Expected by today</span><b>{c.expected}%</b></div>}
            <div className={`rx-sched t-${c.scheduleTone}`}><span>Schedule</span><b>{c.schedule}</b></div>
          </div>
        </div>
      </div>
    </header>
  );
}

const RAG_ICON = { Schedule: CalendarClock, Delivery: PackageCheck, Effort: Timer, Blockers: OctagonAlert, 'Risks & issues': ShieldAlert, Support: LifeBuoy, Budget: Wallet, Completion: ListChecks, Burndown: TrendingDown, 'Carry-over': Repeat2, 'Carried over': Repeat2, Hours: Clock, 'Hours logged': Clock, Overdue: OctagonAlert, 'Overdue now': OctagonAlert, 'Missed deadlines': CalendarClock, Tasks: ListChecks, 'Tasks done': ListChecks, 'Budget spent': Wallet, 'Project budget spent': Wallet, Cost: Wallet, 'Cost this period': Wallet, 'Sprint cost': Wallet };
const RAG_WORD = { ok: 'Good', warn: 'Watch', bad: 'Action', muted: 'Info' };
/** Puts the figures in a summary line in bold so the eye finds them first. */
const emph = (text) => text.split(/((?:[A-Z]{0,3}\$|₹|€|£)?\d[\d,]*(?:\.\d+)?(?:\s?%|\s?h\b| working days?| days?)?)/g)
  .map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part));

function Summary({ doc }) {
  const count = (list) => ({ bad: list.filter((x) => x.tone === 'bad').length, warn: list.filter((x) => x.tone === 'warn').length, ok: list.filter((x) => x.tone === 'ok').length });
  const s = count(doc.summary); const r = count(doc.rag);
  const verdict = r.bad ? ['bad', `${r.bad} area${r.bad === 1 ? ' needs' : 's need'} action`] : r.warn ? ['warn', `${r.warn} area${r.warn === 1 ? '' : 's'} to watch`] : ['ok', 'Every area is green'];
  const VI = TONE_ICON[verdict[0]];
  return (
    <div className="rx-row rx-2-1 rx-brief">
      <section className="rx-sec rx-exec">
        <header className="rx-exec-h">
          <div><h3><span className="rx-h-ic"><Sparkles size={15} /></span>Executive summary</h3><p>The headlines, worst news first</p></div>
          <div className="rx-tally">
            {s.bad > 0 && <span className="t-bad"><XCircle size={13} />{s.bad} critical</span>}
            {s.warn > 0 && <span className="t-warn"><AlertTriangle size={13} />{s.warn} watch</span>}
            {s.ok > 0 && <span className="t-ok"><CheckCircle2 size={13} />{s.ok} good</span>}
          </div>
        </header>
        <ol className="rx-summary">{doc.summary.map((x, i) => {
          const I = TONE_ICON[x.tone] || Info;
          return <li key={i} className={`t-${x.tone}`}><span className="rx-sum-ic"><I size={15} /></span><span className="rx-sum-t">{emph(x.text)}</span></li>;
        })}</ol>
        <dl className="rx-exec-foot">
          <div><dt>Complete</dt><dd>{doc.cover.progress}%</dd></div>
          {doc.cover.expected != null && <div><dt>Expected by today</dt><dd>{doc.cover.expected}%</dd></div>}
          <div><dt>Schedule</dt><dd className={`t-${doc.cover.scheduleTone}`}>{doc.cover.schedule}</dd></div>
          <div><dt>Health</dt><dd className={`h-${doc.health}`}><i />{HEALTH[doc.health] || '—'}</dd></div>
        </dl>
      </section>
      <section className="rx-sec rx-scorecard">
        <header className="rx-scorecard-h">
          <div><h3><span className="rx-h-ic"><Gauge size={15} /></span>Scorecard</h3><p>Red, amber or green per area</p></div>
        </header>
        <div className={`rx-verdict t-${verdict[0]}`}>
          <VI size={18} />
          <div><b>{verdict[1]}</b><small>{r.bad} red · {r.warn} amber · {r.ok} green</small></div>
        </div>
        <div className="rx-rag-bar" aria-hidden="true">{doc.rag.map((x) => <i key={x.label} style={{ background: TONE_C[x.tone] }} title={x.label} />)}</div>
        <ul className="rx-rag">{doc.rag.map((x) => {
          const I = RAG_ICON[x.label] || Gauge;
          return (
            <li key={x.label} className={`t-${x.tone}`}>
              <span className="rx-rag-ic"><I size={16} /></span>
              <span className="rx-rag-t"><span>{x.label}</span><b>{x.value}</b></span>
              <em>{RAG_WORD[x.tone] || ''}</em>
            </li>);
        })}</ul>
      </section>
    </div>
  );
}

function Kpis({ kpis }) {
  return (
    <div className={`rx-kpis n${kpis.length % 5 === 0 ? 5 : 4}`}>{kpis.map((k) => (
      <div key={k.label} className={`rx-kpi t-${k.tone || ''} ${k.confidential ? 'conf' : ''}`}>
        <span className="rx-kpi-l">{k.label}{k.confidential && <Lock size={11} />}</span>
        <b>{k.value}</b><small>{k.hint}</small>
      </div>))}</div>
  );
}

function Phases({ phases }) {
  const from = new Date().toISOString().slice(0, 10); const to = from;
  if (!phases.length) return null;
  const all = phases.flatMap((p) => [p.start, p.finish]).filter(Boolean).sort();
  const t0 = Date.parse(all[0] || from); const t1 = Date.parse(all.at(-1) || to) + 864e5;
  const x = (dd) => ((Date.parse(dd) - t0) / (t1 - t0)) * 100;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <Sec title="Phases" sub="Where each stage sits in time, and how far along it is" n={phases.length}>
      <div className="rx-phases">
        {phases.map((p) => {
          const left = p.start ? x(p.start) : 0; const right = p.finish ? x(p.finish) + (864e5 / (t1 - t0)) * 100 : 100;
          const late = p.finish && p.finish < today && p.progress < 100;
          return (
            <div key={p.id} className="rx-ph">
              <div className="rx-ph-name"><b>{p.name}</b><small>{p.done}/{p.tasks} tasks · {p.logged}/{p.estimate} h</small></div>
              <div className="rx-ph-track">
                {today >= (all[0] || today) && <i className="rx-today" style={{ left: `${Math.min(100, x(today))}%` }} />}
                <div className={`rx-ph-bar ${late ? 'late' : p.progress >= 100 ? 'done' : ''}`} style={{ left: `${left}%`, width: `${Math.max(2, right - left)}%` }}>
                  <span style={{ width: `${p.progress}%` }} />
                </div>
              </div>
              <div className="rx-ph-pct"><b>{p.progress}%</b><small>{fmtD(p.finish)}</small></div>
            </div>);
        })}
        <div className="rx-ph-axis"><span>{fmtD(all[0])}</span><span>Today</span><span>{fmtD(all.at(-1))}</span></div>
      </div>
    </Sec>
  );
}

function Milestones({ items }) {
  if (!items.length) return null;
  const C = { MET: 'ok', MET_LATE: 'warn', MISSED: 'bad', DUE: 'muted' };
  return (
    <Sec title="Milestones" sub="In this period" n={items.length}>
      <ol className="rx-ms">{items.map((m) => <li key={m.id} className={`t-${C[m.state]}`}><span className="rx-ms-dot"><Flag size={13} /></span><b>{m.title}</b><small>{fmtD(m.plannedFinish)} · {m.stateLabel}</small></li>)}</ol>
    </Sec>
  );
}

function Team({ team }) {
  if (!team.length) return null;
  const max = Math.max(1, ...team.map((t) => t.hours));
  return (
    <Sec title="Team" sub="Hours logged in the period and each person’s work" n={team.length}>
      <div className="rx-team">{team.map((m) => (
        <div key={m.id} className="rx-tm">
          <div className="rx-tm-h"><Av name={m.name} /><div className="min-w-0"><b className="truncate d-block">{m.name}</b><small className="truncate d-block">{m.title || '—'}</small></div><span className="rx-tm-hrs">{m.hours}<small> h</small></span></div>
          <div className="rx-tm-bar"><span style={{ width: `${(m.hours / max) * 100}%` }} /></div>
          <div className="rx-tm-chips"><span className="ok">{m.completed} done</span><span>{m.open} open</span>{m.overdue > 0 && <span className="bad">{m.overdue} overdue</span>}</div>
        </div>))}</div>
    </Sec>
  );
}

function TimeSplit({ rows }) {
  if (!rows.length) return <div className="rx-none">No time was logged in this period.</div>;
  const max = Math.max(1, ...rows.map((r) => r.hours));
  return <ul className="rx-split">{rows.map((r) => <li key={r.label}><span className="truncate">{r.label}</span><div><i style={{ width: `${(r.hours / max) * 100}%` }} /></div><b>{r.hours} h</b></li>)}</ul>;
}

function Risks({ risks, issues }) {
  if (!risks.length && !issues.length) return null;
  const tone = (s) => (s >= 15 ? 'bad' : s >= 9 ? 'warn' : 'ok');
  return (
    <div className="rx-row rx-1-1">
      <Sec title="Open risks" n={risks.length} sub="Score = probability × impact (out of 25)">
        {!risks.length ? <div className="rx-none">No open risks.</div> : <ul className="rx-risks">{risks.map((r) => (
          <li key={r.id}><span className={`rx-score t-${tone(r.score)}`}>{r.score}</span><div className="min-w-0"><b>{r.title}</b><small>{r.owner || 'No owner'}{r.probability ? ` · P${r.probability} × I${r.impact}` : ''}</small>{r.mitigation && <p>{r.mitigation}</p>}</div></li>))}</ul>}
      </Sec>
      <Sec title="Open issues" n={issues.length} sub="Severity out of 5">
        {!issues.length ? <div className="rx-none">No open issues.</div> : <ul className="rx-risks">{issues.map((r) => (
          <li key={r.id}><span className={`rx-score t-${r.severity >= 4 ? 'bad' : r.severity === 3 ? 'warn' : 'ok'}`}>{r.severity}</span><div className="min-w-0"><b>{r.title}</b><small>{r.owner || 'No owner'}{r.targetDate ? ` · target ${fmtD(r.targetDate)}` : ''}</small></div></li>))}</ul>}
      </Sec>
    </div>
  );
}

const STATUS_PILL = { 'To do': 'todo', 'In progress': 'prog', 'In review': 'rev', Blocked: 'bad', Done: 'ok' };
function TaskTable({ s }) {
  return (
    <Sec title={s.title} n={s.rows.length} className={`tone-${s.tone || ''}`}>
      {!s.rows.length ? <div className="rx-none">{s.empty}</div> : (
        <div className="table-wrap"><table className="rx-table">
          <thead><tr>{s.columns.map((c) => <th key={c.key} className={c.align === 'right' ? 'r' : ''}>{c.label}</th>)}</tr></thead>
          <tbody>{s.rows.map((r, i) => <tr key={r.id || i} className={r._tone ? `row-${r._tone}` : ''}>{s.columns.map((c) => {
            const v = r[c.key] == null || r[c.key] === '' ? '—' : String(r[c.key]);
            return <td key={c.key} className={`${c.align === 'right' ? 'r' : ''} ${c.key === 'key' ? 'rx-key' : ''}`}>
              {c.key === 'status' || c.key === 'statusWhenMoved' ? <span className={`rx-st ${STATUS_PILL[v] || ''}`}>{v}</span>
                : c.key === 'assignee' && v !== '—' ? <span className="rx-who"><Av name={v} size={22} />{v}</span>
                  : c.key === 'onTime' ? <span className={`rx-st ${v === 'Yes' ? 'ok' : 'warn'}`}>{v === 'Yes' ? 'On time' : 'Late'}</span> : v}</td>;
          })}</tr>)}</tbody>
        </table></div>)}
    </Sec>
  );
}

function ReportView({ doc }) {
  const visual = (k) => doc.sections.find((s) => s.visual === k);
  const tables = doc.sections.filter((s) => !s.visual);
  return (
    <article className="rx">
      <Cover doc={doc} />
      <Summary doc={doc} />
      <Kpis kpis={doc.kpis} />

      {doc.kind === 'sprint' && doc.burndown?.length > 1 && (
        <Sec title="Burndown" sub="Tasks still open at the end of each working day">
          <LineChart height={260} label="Sprint burndown" labels={doc.burndown.map((p) => fmtD(p.date))}
            series={[{ name: 'Actual', data: doc.burndown.map((p) => p.remaining), color: '#2563eb' }, { name: 'Ideal', data: doc.burndown.map((p) => p.ideal), color: '#94a3b8' }]} /></Sec>)}
      {doc.chart && (
        <div className="rx-row rx-2-1">
          {doc.burnup ? <Sec title="Burn-up" sub="Tasks finished vs tasks planned to be finished, cumulative">
            <LineChart height={250} label="Burn-up" labels={doc.burnup.map((p) => fmtD(p.date))}
              series={[{ name: 'Done', data: doc.burnup.map((p) => p.done), color: '#16a34a' }, { name: 'Planned', data: doc.burnup.map((p) => p.planned), color: '#2563eb' }, { name: 'Total scope', data: doc.burnup.map((p) => p.scope), color: '#cbd5e1' }]} /></Sec>
            : <Sec title={`Hours logged per ${doc.chart.unit}`}>{doc.chart.hours.some((v) => v > 0) ? <BarChart height={250} label="Hours logged" labels={doc.chart.labels} series={[{ name: 'Hours', data: doc.chart.hours, color: '#2563eb' }]} /> : <div className="rx-none">No time was logged in this period.</div>}</Sec>}
          <Sec title="Work by status" sub="All tasks today">
            <Donut height={170} label="Tasks by status" centerLabel="tasks" items={Object.entries(doc.status).map(([k, v]) => ({ name: STATUS[k], value: v, color: STATUS_COLORS[k] }))} /></Sec>
        </div>)}
      {doc.chart && doc.burnup && (
        <div className="rx-row rx-1-1">
          <Sec title={`Hours logged per ${doc.chart.unit}`} sub="With tasks completed">
            {doc.chart.hours.some((v) => v > 0) ? <BarChart height={220} label="Hours logged" labels={doc.chart.labels} series={[{ name: 'Hours', data: doc.chart.hours, color: '#2563eb' }]} /> : <div className="rx-none">No time was logged in this period.</div>}</Sec>
          <Sec title="Where the time went" sub="Tasks with the most hours"><TimeSplit rows={doc.timeSplit} /></Sec>
        </div>)}

      {visual('phases') && <Phases phases={doc.phases} />}
      {doc.budget ? <div className={`rx-row rx-budget ${doc.milestones.length || (visual('team') && doc.team.length) ? 'rx-1-1' : ''}`}><BudgetPanel budget={doc.budget} progress={doc.projectProgress ?? doc.cover.progress} />{doc.milestones.length ? <Milestones items={doc.milestones} /> : visual('team') && doc.team.length > 0 && <Team team={doc.team} />}</div>
        : <Milestones items={doc.milestones} />}
      {visual('team') && (!doc.budget || doc.milestones.length > 0) && <Team team={doc.team} />}
      {tables.filter((s) => s.id !== 'team' || doc.kind === 'sprint').map((s) => <TaskTable key={s.id} s={s} />)}
      <Risks risks={doc.risks} issues={doc.issues} />
      <footer className="rx-foot"><span>Generated {new Date(doc.generatedAt).toLocaleString()} · figures are live from the project</span>{(doc.budget || doc.kpis.some((k) => k.confidential)) && <span className="rx-conf"><Lock size={11} /> Contains confidential budget figures</span>}</footer>
    </article>
  );
}
