import { useState } from 'react';
import { CheckCircle2, AlertTriangle, ArrowRight, CircleSlash, CornerDownRight, CheckCheck, Loader2 } from 'lucide-react';
import { get, post } from '../../api/client.js';
import { useLoad } from '../../lib/hooks.js';
import { ErrorBox, Loading, Modal, useToast } from '../../components/ui.jsx';

const STATUS = { TODO: 'To do', IN_PROGRESS: 'In progress', IN_REVIEW: 'In review', BLOCKED: 'Blocked', DONE: 'Done', CANCELLED: 'Cancelled' };
const sd = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');
const hrs = (n) => `${Math.round((n || 0) * 10) / 10}h`;

/**
 * Close a sprint: see every task in it, done ones in green and unfinished ones in red.
 * Unfinished tasks must move to another sprint before the sprint can be completed.
 */
export function SprintReview({ projectId, code, sprintId, onClose, onChanged }) {
  const base = `/projects/${projectId}/sprints/${sprintId}`;
  const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => get(`${base}/review`), [sprintId]);
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const s = data?.sprint;
  const target = to || data?.nextSprints[0]?.id || 'new';
  const nextNumber = data ? Math.max(s.number, ...data.nextSprints.map((x) => x.number)) + 1 : 0;
  const act = async (fn, ok) => {
    setBusy(true);
    try { const r = await fn(); toast(ok(r), 'success'); onChanged?.(); return r; } catch (e) { toast(e.message, 'error'); return null; } finally { setBusy(false); reload({ silent: true }); }
  };
  const moveAll = () => act(() => post(`${base}/carry-over`, { to: target }), (r) => `${r.moved} unfinished task${r.moved === 1 ? '' : 's'} moved to ${r.to.name}`);
  const complete = async () => { if (await act(() => post(`${base}/complete`), () => `${s.name} completed`)) onClose(); };
  const active = s?.status === 'ACTIVE';
  const done = data ? data.tasks.filter((t) => t.done) : [];
  const open = data ? data.tasks.filter((t) => !t.done && !t.cancelled) : [];
  const pct = s && s.tasks ? Math.round((s.done / s.tasks) * 100) : 0;

  return (
    <Modal open size="xl" onClose={onClose} title={s ? (active ? `Complete ${s.name}` : `${s.name} review`) : 'Sprint review'} footer={data && <>
      <span className="me-auto small text-muted">{active && (data.pending ? 'Move the unfinished tasks first — then the sprint can be completed.' : 'Every task is finished or moved. The sprint can be completed.')}</span>
      <button className="btn btn-light" onClick={onClose}>{active ? 'Cancel' : 'Close'}</button>
      {active && data.canManage && <button className="btn btn-primary" disabled={busy || data.pending > 0} title={data.pending ? `${data.pending} unfinished task(s) still in this sprint` : ''} onClick={complete}>
        {busy ? <Loader2 size={15} className="spin" /> : <CheckCheck size={15} />} Complete sprint</button>}</>}>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data ? <Loading rows={6} /> : data && (
        <div className="sr">
          <div className="sr-head">
            <div className="min-w-0">
              <div className="sr-dates">{sd(s.startDate)} – {sd(s.endDate)}{s.goal && <> · <span className="text-body">{s.goal}</span></>}</div>
              <div className="sr-bar" aria-label={`${pct}% done`}><span style={{ width: `${pct}%` }} /></div>
            </div>
            <div className="sr-stats">
              <div className="ok"><b>{done.length}</b><span>Done</span></div>
              <div className={open.length ? 'bad' : 'muted'}><b>{open.length}</b><span>Not finished</span></div>
              <div className="moved"><b>{data.carriedOver.length}</b><span>Moved on</span></div>
            </div>
          </div>

          {active && data.pending > 0 && data.canManage && (
            <div className="sr-action">
              <AlertTriangle size={18} />
              <div className="flex-grow-1"><b>{data.pending} task{data.pending === 1 ? ' is' : 's are'} not finished.</b> Move {data.pending === 1 ? 'it' : 'them'} to the next sprint to complete {s.name}.</div>
              <select className="form-select form-select-sm" style={{ width: 'auto' }} value={target} onChange={(e) => setTo(e.target.value)} aria-label="Move unfinished tasks to">
                {data.nextSprints.map((x) => <option key={x.id} value={x.id}>{x.name} · {sd(x.startDate)} – {sd(x.endDate)}</option>)}
                <option value="new">New sprint (Sprint {nextNumber})</option>
              </select>
              <button className="btn btn-sm btn-danger" disabled={busy} onClick={moveAll}><ArrowRight size={14} /> Move {data.pending} to {target === 'new' ? `Sprint ${nextNumber}` : data.nextSprints.find((x) => x.id === target)?.name}</button>
            </div>
          )}
          {active && data.pending === 0 && <div className="sr-ready"><CheckCircle2 size={18} /> All tasks in {s.name} are done{data.carriedOver.length ? ' or moved to a later sprint' : ''}.</div>}

          {data.tasks.length === 0 && !data.carriedOver.length ? <div className="text-muted text-center py-4">No tasks were planned in this sprint.</div> : (
            <div className="table-wrap"><table className="sr-table">
              <thead><tr><th style={{ width: 34 }} /><th>Task</th><th>Assignee</th><th className="num">Estimate</th><th className="num">Logged</th><th>Status</th></tr></thead>
              <tbody>
                {[...open, ...done, ...data.tasks.filter((t) => t.cancelled)].map((t) => (
                  <tr key={t.id} className={t.done ? 'done' : t.cancelled ? 'cancelled' : 'open'}>
                    <td>{t.done ? <CheckCircle2 size={16} className="ic-ok" /> : t.cancelled ? <CircleSlash size={16} className="text-muted" /> : <AlertTriangle size={16} className="ic-bad" />}</td>
                    <td className="min-w-0"><div className="sr-title">{t.parentTitle && <span className="small text-muted d-flex align-items-center gap-1"><CornerDownRight size={11} />{t.parentTitle}</span>}
                      <span><span className="mono small text-muted me-1">{code}-{t.number}</span>{t.title}</span></div></td>
                    <td className="small">{t.assignee?.name || <span className="text-muted">Unassigned</span>}</td>
                    <td className="num small">{t.estimateHours != null ? hrs(t.estimateHours) : '—'}</td>
                    <td className="num small">{hrs(t.loggedHours)}</td>
                    <td><span className={`sr-st ${t.done ? 'ok' : t.cancelled ? 'muted' : 'bad'}`}>{t.done ? 'Completed' : t.cancelled ? 'Cancelled' : `Not finished · ${STATUS[t.status]}`}</span></td>
                  </tr>))}
                {data.carriedOver.map((c) => (
                  <tr key={`c-${c.id}`} className="moved">
                    <td><ArrowRight size={16} className="text-primary" /></td>
                    <td><span className="mono small text-muted me-1">{code}-{c.number}</span>{c.title}</td>
                    <td className="small text-muted" colSpan={3}>was {STATUS[c.status]?.toLowerCase()} when moved</td>
                    <td><span className="sr-st moved">Moved to {c.toName}</span></td>
                  </tr>))}
              </tbody>
            </table></div>)}
        </div>)}
    </Modal>
  );
}
