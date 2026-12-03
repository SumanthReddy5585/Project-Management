import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, FileDown, FileSpreadsheet, Loader2, CalendarDays, CalendarRange, Zap, LayoutList } from 'lucide-react';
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
const STATUS_COLORS = { TODO: '#d4d4d8', IN_PROGRESS: '#0a3df0', IN_REVIEW: '#8b5cf6', BLOCKED: '#e11d48', DONE: '#16a34a' };

/** Sprint, weekly, monthly and summary reports for one project, on screen and as PDF / Excel downloads. */
export function ProjectReports({ projectId, initialKind = 'summary' }) {
  const today = iso(new Date());
  const { me } = useAuth();
  const toast = useToast();
  const [kind, setKind] = useState(initialKind);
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

function ReportView({ doc }) {
  return (
    <article className="rp-doc">
      <header className="rp-head">
        <div className="min-w-0">
          <div className="rp-eyebrow">{doc.title}</div>
          <h2>{doc.projectLine}</h2>
          <div className="rp-sub">{doc.period}</div>
        </div>
        <span className={`rp-health h-${doc.health}`}>{HEALTH[doc.health] || '—'}</span>
      </header>
      <dl className="rp-meta">{doc.meta.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <div className="rp-kpis">{doc.kpis.map((k) => <div key={k.label} className={`rp-kpi t-${k.tone || ''}`}><span>{k.label}</span><b>{k.value}</b><small>{k.hint}</small></div>)}</div>

      {doc.kind === 'sprint' && doc.burndown?.length > 1 && (
        <section className="rp-sec"><h3>Burndown <small>tasks still open at the end of each working day</small></h3>
          <LineChart height={240} label="Sprint burndown" labels={doc.burndown.map((p) => fmt(p.date, { day: 'numeric', month: 'short' }))}
            series={[{ name: 'Actual', data: doc.burndown.map((p) => p.remaining), color: '#0a3df0' }, { name: 'Ideal', data: doc.burndown.map((p) => p.ideal), color: '#a1a1aa' }]} /></section>)}
      {doc.chart && (
        <div className="rp-charts">
          <section className="rp-sec"><h3>Hours logged per {doc.chart.unit}</h3>
            {doc.chart.hours.some((v) => v > 0) ? <BarChart height={220} label="Hours logged" labels={doc.chart.labels} series={[{ name: 'Hours', data: doc.chart.hours, color: '#0a3df0' }]} />
              : <div className="rp-none">No time was logged in this period.</div>}</section>
          <section className="rp-sec"><h3>Work by status <small>all tasks today</small></h3>
            <Donut height={170} label="Tasks by status" centerLabel="tasks" items={Object.entries(doc.status).map(([k, v]) => ({ name: STATUS[k], value: v, color: STATUS_COLORS[k] }))} /></section>
        </div>)}

      {doc.sections.map((s) => (
        <section key={s.id} className={`rp-sec tone-${s.tone || ''}`}>
          <h3>{s.title}<span className="rp-n">{s.rows.length}</span></h3>
          {!s.rows.length ? <div className="rp-none">{s.empty}</div> : (
            <div className="table-wrap"><table className="rp-table">
              <thead><tr>{s.columns.map((c) => <th key={c.key} className={c.align === 'right' ? 'r' : ''}>{c.label}</th>)}</tr></thead>
              <tbody>{s.rows.map((r, i) => <tr key={r.id || i} className={r._tone ? `t-${r._tone}` : ''}>{s.columns.map((c) => <td key={c.key} className={`${c.align === 'right' ? 'r' : ''} ${c.key === 'key' ? 'mono' : ''}`}>{r[c.key] == null || r[c.key] === '' ? '—' : String(r[c.key])}</td>)}</tr>)}</tbody>
            </table></div>)}
        </section>))}
      <footer className="rp-foot">Generated {new Date(doc.generatedAt).toLocaleString()} · figures are live from the project</footer>
    </article>
  );
}
