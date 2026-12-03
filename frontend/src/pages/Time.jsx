import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus, Send, Lock, Check, X, Copy, Sparkles, MessageSquare, Trash2, CornerDownRight, Download, Clock3, AlertTriangle, CheckCircle2, CircleDot } from 'lucide-react';
import { get, post, put, download } from '../api/client.js';
import { useLoad } from '../lib/hooks.js';
import { addDaysISO, fmtDate, mondayOf, todayISO, fmtRelative } from '../lib/format.js';
import { Avatar, Empty, ErrorBox, Field, Loading, Modal, Notice, ProjectChip, Segmented, useToast, ConfirmButton } from '../components/ui.jsx';

const dayName = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
const dayNum = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
const isWeekend = (d) => [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
const h = (n) => (n ? `${Math.round(n * 100) / 100}h` : '');
const fmtHours = (n) => `${Math.round((n || 0) * 100) / 100}h`;
const rowKey = (projectId, workItemId) => `${projectId}:${workItemId || ''}`;

/** "2", "1.5", "1,5", "1:30", "90m", "1h30" → hours, rounded to the quarter hour. */
export function parseHours(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(',', '.');
  if (!t) return 0;
  let m;
  let v = null;
  if ((m = t.match(/^(\d+):(\d{1,2})$/))) v = Number(m[1]) + Number(m[2]) / 60;
  else if ((m = t.match(/^(\d+(?:\.\d+)?)\s*h(?:\s*(\d+)\s*m?)?$/))) v = Number(m[1]) + (m[2] ? Number(m[2]) / 60 : 0);
  else if ((m = t.match(/^(\d+)\s*m(in)?$/))) v = Number(m[1]) / 60;
  else if (/^\d*\.?\d+$/.test(t)) v = Number(t);
  if (v == null || Number.isNaN(v)) return null;
  return Math.round(v * 4) / 4;
}

/** Your week as a grid: one row per task, one column per day. Type the hours; they save as you go. */
export function Timesheet() {
  const [params, setParams] = useSearchParams();
  const week = mondayOf(params.get('week') || todayISO());
  const toast = useToast();
  const { data, error, loading, reload, setData } = useLoad(() => get('/time/week', { weekStart: week }), [week]);
  // rows added but without hours yet — kept for this browser session so a reload does not lose them
  const store = `o2.ts.rows.${week}`;
  const [extraRows, setExtraRowsRaw] = useState([]);
  const setExtraRows = (fn) => setExtraRowsRaw((x) => { const n = typeof fn === 'function' ? fn(x) : fn; try { sessionStorage.setItem(store, JSON.stringify(n)); } catch { /* storage off */ } return n; });
  const [adding, setAdding] = useState(false);
  const [noteFor, setNoteFor] = useState(null);
  useEffect(() => { let v = []; try { v = JSON.parse(sessionStorage.getItem(store) || '[]'); } catch { /* storage off */ } setExtraRowsRaw(Array.isArray(v) ? v : []); }, [store]);

  const go = (n) => setParams({ week: addDaysISO(week, n * 7) });
  const status = data?.timesheet.status || 'DRAFT';
  const locked = ['SUBMITTED', 'APPROVED'].includes(status);
  const today = data?.today || todayISO();
  const projects = useMemo(() => new Map((data?.projects || []).map((p) => [p.id, p])), [data]);
  const tasks = useMemo(() => new Map((data?.workItems || []).map((w) => [w.id, w])), [data]);

  // rows: everything with hours this week, plus rows the person added
  const rows = useMemo(() => {
    if (!data) return [];
    const seen = new Map();
    for (const e of data.entries) if (!seen.has(rowKey(e.projectId, e.workItemId))) seen.set(rowKey(e.projectId, e.workItemId), { projectId: e.projectId, workItemId: e.workItemId });
    for (const r of extraRows) if (!seen.has(rowKey(r.projectId, r.workItemId))) seen.set(rowKey(r.projectId, r.workItemId), r);
    return [...seen.values()];
  }, [data, extraRows]);
  const byProject = useMemo(() => {
    const m = new Map();
    for (const r of rows) m.set(r.projectId, [...(m.get(r.projectId) || []), r]);
    return [...m.entries()].map(([pid, rs]) => ({ project: projects.get(pid) || { id: pid, code: '?', name: 'Project' }, rows: rs.sort((a, b) => (a.workItemId ? tasks.get(a.workItemId)?.number ?? 0 : -1) - (b.workItemId ? tasks.get(b.workItemId)?.number ?? 0 : -1)) }));
  }, [rows, projects, tasks]);

  const cellEntries = (r, d) => (data?.entries || []).filter((e) => e.projectId === r.projectId && (e.workItemId || null) === (r.workItemId || null) && e.date === d);
  const cellHours = (r, d) => cellEntries(r, d).reduce((a, e) => a + e.hours, 0);
  const rowTotal = (r) => (data?.days || []).reduce((a, d) => a + cellHours(r, d), 0);
  const dayTotal = (d) => (data?.entries || []).filter((e) => e.date === d).reduce((a, e) => a + e.hours, 0);
  const total = (data?.entries || []).reduce((a, e) => a + e.hours, 0);
  const capacity = data?.capacityHours || 40;

  const rowBillable = (r) => (data?.entries || []).some((e) => e.projectId === r.projectId && (e.workItemId || null) === (r.workItemId || null) && e.billable);
  const setCell = async (r, d, hours, extra = {}) => {
    const before = data;
    if (extra.billable === undefined && projects.get(r.projectId)?.billingEnabled && !cellEntries(r, d).length) extra = { ...extra, billable: rowBillable(r) || !!r.billable };
    const others = data.entries.filter((e) => !(e.projectId === r.projectId && (e.workItemId || null) === (r.workItemId || null) && e.date === d));
    const prev = cellEntries(r, d)[0];
    setData({ ...data, entries: hours > 0 ? [...others, { id: prev?.id || `tmp-${r.projectId}-${r.workItemId}-${d}`, projectId: r.projectId, workItemId: r.workItemId || null, date: d, hours, billable: extra.billable ?? prev?.billable ?? false, note: extra.note !== undefined ? extra.note : prev?.note ?? null }] : others });
    try {
      await put('/time/cell', { projectId: r.projectId, workItemId: r.workItemId || null, date: d, hours, ...extra });
      reload({ silent: true });
      return true;
    } catch (e) { toast(e.message, 'error'); setData(before); reload({ silent: true }); return false; }
  };
  const addRow = (projectId, workItemId) => {
    if (rows.some((r) => rowKey(r.projectId, r.workItemId) === rowKey(projectId, workItemId))) return;
    setExtraRows((x) => [...x, { projectId, workItemId: workItemId || null }]);
  };
  const addMany = (list) => { let n = 0; for (const r of list) if (!rows.some((x) => rowKey(x.projectId, x.workItemId) === rowKey(r.projectId, r.workItemId))) { n += 1; } setExtraRows((x) => [...x, ...list]); return n; };
  const setRowBillable = async (r, on) => {
    const days = data.days.filter((d) => cellHours(r, d) > 0);
    setExtraRows((x) => [...x.filter((y) => rowKey(y.projectId, y.workItemId) !== rowKey(r.projectId, r.workItemId)), { projectId: r.projectId, workItemId: r.workItemId || null, billable: on }]);
    for (const d of days) await setCell(r, d, cellHours(r, d), { billable: on }); // eslint-disable-line no-await-in-loop
  };
  const removeRow = async (r) => {
    const days = data.days.filter((d) => cellHours(r, d) > 0);
    for (const d of days) await setCell(r, d, 0); // eslint-disable-line no-await-in-loop
    setExtraRows((x) => x.filter((y) => rowKey(y.projectId, y.workItemId) !== rowKey(r.projectId, r.workItemId)));
  };
  const submit = async () => { try { await post(`/time/timesheets/${data.timesheet.id}/submit`, { version: data.timesheet.version }); toast('Week sent to your project manager for approval', 'success'); reload(); } catch (e) { toast(e.message, 'error'); } };

  const suggested = (data?.workItems || []).filter((w) => w.thisWeek && projects.get(w.projectId)?.canLog && !rows.some((r) => r.workItemId === w.id));
  const lastWeek = (data?.lastWeekRows || []).filter((x) => projects.get(x.projectId)?.canLog && !rows.some((r) => rowKey(r.projectId, r.workItemId) === rowKey(x.projectId, x.workItemId)));
  const canLogAny = (data?.projects || []).some((p) => p.canLog);
  const step = status === 'APPROVED' ? 3 : status === 'SUBMITTED' ? 2 : 1;
  const pct = Math.min(100, Math.round((total / capacity) * 100));

  return (
    <>
      <div className="ts-top">
        <div className="ts-weeknav">
          <button className="btn btn-light btn-icon" onClick={() => go(-1)} aria-label="Previous week"><ChevronLeft size={16} /></button>
          <div className="ts-weeklabel"><b>{fmtDate(week)} – {fmtDate(addDaysISO(week, 6))}</b><span>{week === mondayOf(todayISO()) ? 'This week' : week < mondayOf(todayISO()) ? `${Math.round((new Date(mondayOf(todayISO())) - new Date(week)) / 604800000)} week(s) ago` : 'Next week'}</span></div>
          <button className="btn btn-light btn-icon" onClick={() => go(1)} aria-label="Next week"><ChevronRight size={16} /></button>
          {week !== mondayOf(todayISO()) && <button className="btn btn-sm btn-link" onClick={() => setParams({})}>Back to this week</button>}
        </div>
        <ol className="ts-steps" aria-label="Timesheet status">
          <li className={step > 1 ? 'done' : status === 'REJECTED' ? 'bad' : 'now'}><span className="b">{step > 1 ? <Check size={12} strokeWidth={3} /> : 1}</span>{status === 'REJECTED' ? 'Fix and resend' : 'Fill in your hours'}</li>
          <li className={step > 2 ? 'done' : step === 2 ? 'now' : ''}><span className="b">{step > 2 ? <Check size={12} strokeWidth={3} /> : 2}</span>Sent for approval</li>
          <li className={step === 3 ? 'done' : ''}><span className="b">{step === 3 ? <Check size={12} strokeWidth={3} /> : 3}</span>Approved</li>
        </ol>
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data ? <Loading rows={6} /> : data && (
        <>
          <div className="ts-summary">
            <div className="ts-sum-main">
              <div className="lbl">Logged this week</div>
              <div className="val">{fmtHours(total)} <small>of {capacity}h</small></div>
              <div className="ts-meter"><span style={{ width: `${pct}%`, background: total > capacity ? '#f59e0b' : '#0a3df0' }} /></div>
            </div>
            <div className="ts-days">{data.days.map((d) => {
              const t = dayTotal(d); const fut = d > today;
              return <div key={d} className={`ts-day ${isWeekend(d) ? 'we' : ''} ${d === today ? 'today' : ''} ${fut ? 'future' : ''}`} title={`${dayName(d)} ${dayNum(d)}: ${h(t) || 'nothing logged'}`}>
                <span className="n">{dayName(d)}</span><span className="bar"><span style={{ height: `${Math.min(100, (t / 8) * 100)}%`, background: t > 8 ? '#f59e0b' : '#0a3df0' }} /></span><span className="v">{t ? h(t) : fut ? '' : '—'}</span></div>;
            })}</div>
            <div className="ts-sum-act">
              {!locked && <ConfirmButton className="btn btn-primary" tone="primary" disabled={!data.entries.length} title="Send this week for approval?"
                message={`You logged ${fmtHours(total)}. Your project manager approves the week; until then it is locked.`} confirmLabel="Send for approval" onConfirm={submit}><Send size={15} /> Send week for approval</ConfirmButton>}
              {status === 'SUBMITTED' && <span className="ts-state wait"><Clock3 size={15} /> Waiting for approval · sent {fmtRelative(data.timesheet.submittedAt)}</span>}
              {status === 'APPROVED' && <span className="ts-state ok"><CheckCircle2 size={15} /> Approved by {data.timesheet.reviewerName}</span>}
              <button className="btn btn-sm btn-link" onClick={() => download(`/reports/time.csv?from=${week}&to=${addDaysISO(week, 6)}`, `time-${week}.csv`)}><Download size={13} /> Export</button>
            </div>
          </div>
          {status === 'REJECTED' && <Notice tone="warn" icon={AlertTriangle}><b>{data.timesheet.reviewerName} sent this week back:</b> {data.timesheet.reviewNote} Change the hours below, then send the week again.</Notice>}
          {locked && <Notice icon={Lock}>{status === 'APPROVED' ? 'This week is approved and locked.' : 'This week is waiting for approval, so it is locked. If something is wrong, ask your project manager to send it back.'}</Notice>}

          {!data.projects.length ? <div className="card"><Empty icon={Clock3} title="No projects to log time on yet">You can log time on projects you are on once their plan is approved.</Empty></div> : (
            <div className="card ts-card">
              {!locked && <div className="ts-toolbar">
                <button className="btn btn-sm btn-primary" onClick={() => setAdding(true)} disabled={!canLogAny}><Plus size={14} /> Add a task</button>
                {suggested.length > 0 && <button className="btn btn-sm btn-light" onClick={() => { addMany(suggested.map((w) => ({ projectId: w.projectId, workItemId: w.id }))); toast(`${suggested.length} task(s) planned this week added`, 'success'); }}>
                  <Sparkles size={14} /> Add my tasks for this week ({suggested.length})</button>}
                {lastWeek.length > 0 && <button className="btn btn-sm btn-light" onClick={() => { addMany(lastWeek.map((x) => ({ projectId: x.projectId, workItemId: x.workItemId || null }))); toast(`${lastWeek.length} row(s) from last week added`, 'success'); }}>
                  <Copy size={14} /> Same rows as last week</button>}
                <span className="ms-auto small text-muted">Type hours like <b>2</b>, <b>1.5</b> or <b>1:30</b>. Changes save automatically.</span>
              </div>}
              {rows.length === 0 ? (
                <div className="ts-empty">
                  <Clock3 size={28} />
                  <div><b>Nothing logged this week yet.</b></div>
                  <div className="small text-muted">{locked ? 'No hours on this week.' : suggested.length ? 'Start with the tasks planned for you this week, or add any task.' : 'Add a task, then type the hours under each day.'}</div>
                  {!locked && <div className="d-flex gap-2 justify-content-center mt-2 flex-wrap">
                    {suggested.length > 0 && <button className="btn btn-primary" onClick={() => addMany(suggested.map((w) => ({ projectId: w.projectId, workItemId: w.id })))}><Sparkles size={15} /> Add my {suggested.length} task(s) for this week</button>}
                    <button className="btn btn-outline-primary" onClick={() => setAdding(true)} disabled={!canLogAny}><Plus size={15} /> Add a task</button>
                  </div>}
                </div>
              ) : (
                <div className="table-wrap"><table className="ts-grid">
                  <thead><tr><th className="t">Task</th>{data.days.map((d) => <th key={d} className={`${isWeekend(d) ? 'we' : ''} ${d === today ? 'today' : ''}`}><span>{dayName(d)}</span><small>{dayNum(d)}</small></th>)}<th className="tot">Total</th><th className="x" /></tr></thead>
                  {byProject.map(({ project: p, rows: rs }) => (
                    <tbody key={p.id}>
                      <tr className="ts-proj"><td colSpan={data.days.length + 3}><span className="d-inline-flex align-items-center gap-2"><ProjectChip code={p.code} size={20} /><b>{p.name}</b><span className="mono small text-muted">{p.code}</span>
                        {!p.canLog && <span className="pill pill-neutral"><Lock size={10} /> closed for time</span>}</span>
                        <span className="float-end small fw-semibold">{h(rs.reduce((a, r) => a + rowTotal(r), 0))}</span></td></tr>
                      {rs.map((r) => {
                        const t = r.workItemId ? tasks.get(r.workItemId) : null;
                        const canRow = !locked && p.canLog;
                        const left = t?.estimateHours != null ? t.estimateHours - t.loggedHours : null;
                        return (
                          <tr key={rowKey(r.projectId, r.workItemId)} className="ts-row">
                            <td className="t">
                              <div className="ts-task">{t ? <>{t.parentTitle && <span className="small text-muted d-flex align-items-center gap-1"><CornerDownRight size={11} />{t.parentTitle}</span>}<span className="fw-semibold truncate" title={t.title}><span className="mono text-muted small me-1">{p.code}-{t.number}</span>{t.title}</span></>
                                : <span className="fw-semibold">General time <span className="text-muted fw-normal small">(meetings, admin)</span></span>}</div>
                              {t && <div className="small text-muted">{t.estimateHours != null ? <>{fmtHours(t.loggedHours)} of {fmtHours(t.estimateHours)} used{left < 0 ? <span className="text-danger"> · {fmtHours(-left)} over</span> : ''}</> : `${fmtHours(t.loggedHours)} logged so far`}{t.status === 'DONE' ? ' · done' : ''}</div>}
                              {p.billingEnabled && <label className="ts-bill"><input type="checkbox" className="form-check-input" disabled={!canRow} checked={rowBillable(r) || (!rowTotal(r) && !!r.billable)} onChange={(e) => setRowBillable(r, e.target.checked)} /> Billable</label>}
                            </td>
                            {data.days.map((d) => <Cell key={d} r={r} d={d} hours={cellHours(r, d)} note={cellEntries(r, d).find((e) => e.note)?.note} disabled={!canRow || d > today}
                              future={d > today} weekend={isWeekend(d)} today={d === today} label={`${t ? t.title : `General time on ${p.code}`}, ${dayName(d)} ${dayNum(d)}`}
                              onSet={(v) => setCell(r, d, v)} onNote={() => setNoteFor({ r, d, text: cellEntries(r, d).find((e) => e.note)?.note || '', hours: cellHours(r, d), label: `${t ? t.title : 'General time'} · ${dayName(d)} ${dayNum(d)}` })} />)}
                            <td className="tot">{h(rowTotal(r)) || <span className="text-muted">0h</span>}</td>
                            <td className="x">{canRow && <ConfirmButton className="btn btn-ghost btn-icon btn-sm" title="Remove this row?" message={rowTotal(r) ? `This clears the ${h(rowTotal(r))} logged on it this week.` : 'It has no hours yet.'} confirmLabel="Remove" onConfirm={() => removeRow(r)}><Trash2 size={13} aria-label="Remove row" /></ConfirmButton>}</td>
                          </tr>);
                      })}
                    </tbody>))}
                  <tfoot><tr><td className="t">Day total</td>{data.days.map((d) => { const v = dayTotal(d); return <td key={d} className={`${isWeekend(d) ? 'we' : ''} ${v > 10 ? 'warn' : ''}`}>{h(v) || <span className="text-muted">—</span>}</td>; })}<td className="tot">{fmtHours(total)}</td><td /></tr></tfoot>
                </table></div>
              )}
            </div>)}
          {adding && <AddTaskModal data={data} rows={rows} onClose={() => setAdding(false)} onAdd={(pid, wid) => { addRow(pid, wid); setAdding(false); }} />}
          {noteFor && <Modal open onClose={() => setNoteFor(null)} title="Note" footer={<><button className="btn btn-light" onClick={() => setNoteFor(null)}>Cancel</button>
            <button className="btn btn-primary" onClick={async () => { if (await setCell(noteFor.r, noteFor.d, noteFor.hours, { note: noteFor.text.trim() || null })) setNoteFor(null); }}>Save note</button></>}>
            <div className="small text-muted mb-2">{noteFor.label} · {h(noteFor.hours)}</div>
            <Field label="What did you work on? (optional)">{(id) => <textarea id={id} className="form-control" rows={3} autoFocus value={noteFor.text} onChange={(e) => setNoteFor({ ...noteFor, text: e.target.value })} />}</Field>
          </Modal>}
        </>
      )}
    </>
  );
}

/** One day of one task: type the hours, Enter or Tab saves. */
function Cell({ hours, note, disabled, future, weekend, today, label, onSet, onNote }) {
  const [v, setV] = useState(hours ? String(hours) : '');
  const [bad, setBad] = useState(false);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setV(hours ? String(hours) : ''); }, [hours]);
  const commit = () => {
    focused.current = false;
    const n = parseHours(v);
    if (n == null || n > 24) { setBad(true); setV(hours ? String(hours) : ''); setTimeout(() => setBad(false), 1600); return; }
    setV(n ? String(n) : '');
    if (n !== hours) onSet(n);
  };
  return (
    <td className={`c ${weekend ? 'we' : ''} ${today ? 'today' : ''} ${hours ? 'has' : ''}`}>
      <div className="ts-cell">
        <input className={`ts-in ${bad ? 'bad' : ''}`} inputMode="decimal" value={v} disabled={disabled} placeholder={future ? '' : disabled ? '' : '–'} aria-label={label} title={bad ? 'Use hours like 2, 1.5 or 1:30 (up to 24)' : future ? 'You can log time up to today' : note || ''}
          onFocus={(e) => { focused.current = true; e.target.select(); }} onChange={(e) => setV(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setV(hours ? String(hours) : ''); focused.current = false; e.currentTarget.blur(); } }} />
        {hours > 0 && !disabled && <button type="button" className={`ts-note ${note ? 'on' : ''}`} onClick={onNote} aria-label={`${note ? 'Edit' : 'Add'} note`} title={note || 'Add a note'}><MessageSquare size={11} /></button>}
        {hours > 0 && disabled && note && <span className="ts-note on" title={note}><MessageSquare size={11} /></span>}
      </div>
    </td>
  );
}

function AddTaskModal({ data, rows, onClose, onAdd }) {
  const [q, setQ] = useState('');
  const has = (pid, wid) => rows.some((r) => rowKey(r.projectId, r.workItemId) === rowKey(pid, wid));
  const open = data.projects.filter((p) => p.canLog);
  const match = (w) => !q || `${w.title} ${w.parentTitle || ''} ${w.number}`.toLowerCase().includes(q.toLowerCase());
  return (
    <Modal open onClose={onClose} title="Add a task to your week">
      <input className="form-control mb-3" placeholder="Search your tasks" autoFocus value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search your tasks" />
      <div className="ts-pick">{open.map((p) => {
        const list = data.workItems.filter((w) => w.projectId === p.id && match(w)).sort((a, b) => Number(b.thisWeek) - Number(a.thisWeek) || (a.status === 'DONE') - (b.status === 'DONE') || a.number - b.number);
        return (
          <div key={p.id} className="mb-3">
            <div className="d-flex align-items-center gap-2 mb-1"><ProjectChip code={p.code} size={18} /><b className="small">{p.name}</b></div>
            {list.map((w) => <button key={w.id} type="button" className="ts-pick-row" disabled={has(p.id, w.id)} onClick={() => onAdd(p.id, w.id)}>
              <span className="mono small text-muted">{p.code}-{w.number}</span><span className="flex-grow-1 text-start truncate">{w.parentTitle && <span className="text-muted">{w.parentTitle} › </span>}{w.title}</span>
              {w.thisWeek && <span className="pill pill-sky">this week</span>}{w.status === 'DONE' && <span className="pill pill-neutral">done</span>}{has(p.id, w.id) && <span className="small text-muted">added</span>}</button>)}
            {!q && <button type="button" className="ts-pick-row" disabled={has(p.id, null)} onClick={() => onAdd(p.id, null)}><CircleDot size={13} className="text-muted" /><span className="flex-grow-1 text-start">General time on {p.code} <span className="text-muted">(meetings, admin)</span></span></button>}
            {q && !list.length && <div className="small text-muted ps-1">No matching tasks</div>}
          </div>);
      })}
      {!open.length && <Empty title="No projects open for time">Time can be logged once a project’s plan is approved.</Empty>}</div>
      <div className="form-text">Only tasks assigned to you (or that you help with) are listed.</div>
    </Modal>
  );
}

/** Weeks your team sent for approval: see each week as a grid, then approve or send it back. */
export function Approvals() {
  const [status, setStatus] = useState('SUBMITTED');
  const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => get('/time/approvals', { status }), [status]);
  const [rejecting, setRejecting] = useState(null);
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(() => new Set());
  const act = async (s, action, body = {}) => { try { await post(`/time/timesheets/${s.id}/${action}`, { version: s.version, ...body }); toast(action === 'approve' ? `${s.userName}'s week approved` : `${s.userName}'s week sent back`, 'success'); setRejecting(null); setNote(''); reload(); } catch (e) { toast(e.message, 'error'); reload(); } };
  const list = data?.data || [];
  const toggle = (id) => setOpen((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return (
    <>
      <div className="filters">
        <Segmented label="Show" value={status} onChange={setStatus} options={[['SUBMITTED', 'Waiting for you'], ['APPROVED', 'Approved'], ['REJECTED', 'Sent back']]} />
        {status === 'SUBMITTED' && list.length > 0 && <span className="small text-muted ms-2">{list.length} week{list.length === 1 ? '' : 's'} to review · {fmtHours(list.reduce((a, s) => a + s.totalHours, 0))} in total</span>}
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data ? <Loading /> : list.length === 0 ? <div className="card"><Empty icon={Check} title={status === 'SUBMITTED' ? 'Nothing waiting for you' : 'Nothing here'}>{status === 'SUBMITTED' ? 'When your team sends their weeks, they appear here.' : ''}</Empty></div> : (
        <div className="d-flex flex-column gap-2">{list.map((s) => {
          const isOpen = open.has(s.id) || (status === 'SUBMITTED' && list.length <= 3);
          const rowsOf = [...new Map(s.entries.map((e) => [rowKey(e.projectId, e.workItemId), { projectId: e.projectId, workItemId: e.workItemId }])).values()];
          const cell = (r, d) => s.entries.filter((e) => e.projectId === r.projectId && (e.workItemId || null) === (r.workItemId || null) && e.date === d).reduce((a, e) => a + e.hours, 0);
          const task = (id) => s.tasks?.find((t) => t.id === id);
          const proj = (id) => s.projects.find((p) => p.id === id);
          return (
            <article key={s.id} className="ts-ap">
              <div className="ts-ap-head">
                <Avatar name={s.userName} />
                <div className="min-w-0"><div className="fw-semibold">{s.userName}</div><div className="small text-muted">Week of {fmtDate(s.weekStart)}{s.submittedAt ? ` · sent ${fmtRelative(s.submittedAt)}` : ''}</div></div>
                <div className="ts-ap-tot"><b>{fmtHours(s.totalHours)}</b>{s.billableHours > 0 && <span className="small text-muted">{fmtHours(s.billableHours)} billable</span>}</div>
                <div className="d-flex gap-1 flex-wrap">{s.projects.map((p) => <span key={p.id} className="ts-proj-chip"><ProjectChip code={p.code} size={14} />{p.code}</span>)}</div>
                <div className="ms-auto d-flex gap-2 align-items-center">
                  <button className="btn btn-sm btn-ghost" onClick={() => toggle(s.id)} aria-expanded={isOpen}>{isOpen ? 'Hide hours' : 'See hours'}</button>
                  {s.canReview && <><button className="btn btn-sm btn-success" onClick={() => act(s, 'approve')}><Check size={14} /> Approve</button><button className="btn btn-sm btn-outline-warning" onClick={() => setRejecting(s)}><X size={14} /> Send back</button></>}
                  {status === 'SUBMITTED' && !s.canReview && <span className="small text-muted" title="It includes projects you do not manage">Another manager reviews this</span>}
                </div>
              </div>
              {s.reviewNote && status === 'REJECTED' && <div className="ap-note mx-3"><AlertTriangle size={14} /><div>{s.reviewNote}</div></div>}
              {isOpen && <div className="table-wrap px-2 pb-2"><table className="ts-grid ro">
                <thead><tr><th className="t">Task</th>{(s.days || []).map((d) => <th key={d} className={isWeekend(d) ? 'we' : ''}><span>{dayName(d)}</span><small>{dayNum(d)}</small></th>)}<th className="tot">Total</th></tr></thead>
                <tbody>{rowsOf.map((r) => {
                  const t = task(r.workItemId);
                  const tot = (s.days || []).reduce((a, d) => a + cell(r, d), 0);
                  const notes = s.entries.filter((e) => e.projectId === r.projectId && (e.workItemId || null) === (r.workItemId || null) && e.note).map((e) => `${dayName(e.date)}: ${e.note}`);
                  return <tr key={rowKey(r.projectId, r.workItemId)}><td className="t"><span className="mono small text-muted me-1">{proj(r.projectId)?.code}{t ? `-${t.number}` : ''}</span>{t ? t.title : 'General time'}{notes.length > 0 && <div className="small text-muted">{notes.join(' · ')}</div>}</td>
                    {(s.days || []).map((d) => <td key={d} className={`c ${isWeekend(d) ? 'we' : ''}`}>{h(cell(r, d)) || <span className="text-muted">·</span>}</td>)}<td className="tot">{h(tot)}</td></tr>;
                })}</tbody>
                <tfoot><tr><td className="t">Day total</td>{(s.days || []).map((d) => { const v = s.entries.filter((e) => e.date === d).reduce((a, e) => a + e.hours, 0); return <td key={d} className={isWeekend(d) ? 'we' : ''}>{h(v) || '—'}</td>; })}<td className="tot">{fmtHours(s.totalHours)}</td></tr></tfoot>
              </table></div>}
            </article>);
        })}</div>)}
      {rejecting && <Modal open onClose={() => setRejecting(null)} title={`Send ${rejecting.userName}'s week back`} footer={<><button className="btn btn-light" onClick={() => setRejecting(null)}>Cancel</button><button className="btn btn-warning" disabled={!note.trim()} onClick={() => act(rejecting, 'reject', { note })}>Send back</button></>}>
        <p className="small text-muted">They will see your note, change the hours and send the week again.</p>
        <Field label="What needs to change?">{(id) => <textarea id={id} className="form-control" rows={3} autoFocus value={note} placeholder="e.g. Tuesday's 10h on Build looks too high — please split it" onChange={(e) => setNote(e.target.value)} />}</Field>
      </Modal>}
    </>
  );
}
