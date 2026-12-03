import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Link2, Trash2, Plus, Lock, Globe, AlertTriangle, Pencil, Check } from 'lucide-react';
import { get, patch, post, put, del } from '../../api/client.js';
import { emitLocal } from '../../lib/live.js';
import { useLoad } from '../../lib/hooks.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { fmtDate, fmtHours, labelize } from '../../lib/format.js';
import { IssueDialog, StatusSelect, ErrorBox, Loading, StatusBadge, Select, useToast, ConfirmButton, CheckButton, DueChip, Avatar, ProjectChip, TypeIcon, PriorityIcon, priorityLabel } from '../../components/ui.jsx';
import { CommentThread, FileList } from '../../components/collab.jsx';
import { useProject } from './Workspace.jsx';
import { useDateChange, movedText } from './DateChange.jsx';

const STATUSES = ['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED', 'DONE', 'CANCELLED'];

/** A value that turns into an input when clicked (only when editable). Saves on blur / Enter. */
function InlineField({ value, display, type = 'text', canEdit, onSave, label, ...rest }) {
  const [editing, setEditing] = useState(false);
  if (!canEdit) return <span>{display ?? (value || '—')}</span>;
  if (!editing) return <button type="button" className="btn btn-ghost btn-sm px-2 py-1 text-start" onClick={() => setEditing(true)} aria-label={`Change ${label}`}>{display ?? (value || <span className="text-muted">Add</span>)}</button>;
  // A half-typed date reads as "" in the browser: cancel instead of clearing the date.
  const commit = (el) => { setEditing(false); if (type === 'date' && el.validity?.badInput) return; if (el.value !== (value ?? '')) onSave(el.value); };
  return <input autoFocus type={type} aria-label={label} className="form-control form-control-sm" style={{ maxWidth: 220 }} defaultValue={value ?? ''} {...rest}
    onBlur={(e) => commit(e.target)} onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget); if (e.key === 'Escape') setEditing(false); }} />;
}

function TextBlock({ title, value, canEdit, onSave, placeholder }) {
  const [draft, setDraft] = useState(null);
  if (draft !== null) return (
    <div className="mb-2"><h3>{title}</h3>
      <textarea className="form-control mb-2" rows={4} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={title} />
      <div className="d-flex gap-2"><button className="btn btn-sm btn-primary" onClick={async () => { if (await onSave(draft || null)) setDraft(null); }}>Save</button><button className="btn btn-sm btn-light" onClick={() => setDraft(null)}>Cancel</button></div></div>);
  if (!value && !canEdit) return null;
  return (
    <div className="mb-2"><h3 className="d-flex align-items-center gap-2">{title}{canEdit && value && <button className="btn btn-ghost btn-icon p-1" aria-label={`Edit ${title}`} onClick={() => setDraft(value)}><Pencil size={13} /></button>}</h3>
      {value ? <p className="mb-0 tk-text">{value}</p> : <button className="tk-placeholder" onClick={() => setDraft('')}><Plus size={14} /> {placeholder}</button>}</div>);
}

export function WorkItemDrawer({ itemId, onClose }) {
  const { project, can, people, assignable, openItem, reload: reloadProject } = useProject();
  const { isCustomer } = useAuth();
  const toast = useToast();
  const { data: it, error, loading, reload, setData } = useLoad(() => (itemId ? get(`/projects/${project.id}/work-items/${itemId}`) : Promise.resolve(null)), [itemId]);
  const [depFor, setDepFor] = useState('');
  const [sub, setSub] = useState('');
  const [titleDraft, setTitleDraft] = useState(null);
  const all = useLoad(() => (itemId && !isCustomer ? get(`/projects/${project.id}/work-items`, { all: 'true' }) : Promise.resolve(null)), [itemId]);
  const sprintList = useLoad(() => (itemId && !isCustomer ? get(`/projects/${project.id}/sprints`).catch(() => null) : Promise.resolve(null)), [itemId]);
  useEffect(() => { setTitleDraft(null); setSub(''); }, [itemId]);
  const dates = useDateChange({ project, onChanged: (item) => { if (item) setData((d) => ({ ...d, ...item })); reload(); reloadProject(); } });
  if (!itemId) return null;
  const save = async (changes) => {
    const version = it.version;
    setData((d) => ({ ...d, ...changes })); // show the change immediately; the server response replaces it
    try {
      const r = await patch(`/projects/${project.id}/work-items/${it.id}`, { ...changes, version });
      setData((d) => ({ ...d, ...r }));
      const mv = movedText((r.rescheduled?.moved || []).filter((m) => m.id !== it.id && m.type !== 'MODULE'), project.code);
      toast(mv ? `Saved · ${mv}` : 'Saved', 'success');
      reload(); reloadProject();
      return true;
    } catch (e) { toast(e.status === 409 ? 'Someone else just changed this — showing the latest version.' : e.message, 'error'); reload(); return false; }
  };
  const canEdit = it?.canEdit && !project.readOnly;
  const manager = can('work.editAny');
  const edit = manager && canEdit;
  const leaf = it && it.type !== 'MODULE' && it.children.length === 0;
  const done = it?.status === 'DONE';
  const assignee = it && people.find((m) => m.id === it.assigneeId);
  const sprints = sprintList.data?.data || [];
  const sprint = it && sprints.find((x) => x.id === it.sprintId);
  const kids = it?.children || [];
  const kidsDone = kids.filter((c) => c.status === 'DONE').length;
  const canAddKids = it && canEdit && can('work.create') && ['TASK', 'MODULE'].includes(it.type);
  const setSprint = async (v) => { try { await put(`/projects/${project.id}/sprints/assign`, { itemIds: [it.id], sprintId: v || null }); toast('Sprint updated', 'success'); reload(); emitLocal({ type: 'work.changed', projectId: project.id, self: false }); } catch (e) { toast(e.message, 'error'); } };
  const toggleKid = async (c) => { try { const cur = await get(`/projects/${project.id}/work-items/${c.id}`); await patch(`/projects/${project.id}/work-items/${c.id}`, { status: c.status === 'DONE' ? 'TODO' : 'DONE', version: cur.version }); reload(); reloadProject(); } catch (e) { toast(e.message, 'error'); } };
  const addKid = async (e) => { e.preventDefault(); if (!sub.trim()) return; try { await post(`/projects/${project.id}/work-items`, { type: it.type === 'TASK' ? 'SUBTASK' : 'TASK', title: sub.trim(), parentId: it.id }); setSub(''); reload(); reloadProject(); } catch (x) { toast(x.message, 'error'); } };
  const parent = it?.ancestors?.at(-1);

  const crumbs = <>
    <Link to={`/projects/${project.id}`} className="d-inline-flex align-items-center gap-1"><ProjectChip code={project.code} size={16} />{project.name}</Link>
    {it && <><span className="sep">/</span><span className="d-inline-flex align-items-center gap-1"><TypeIcon type={it.type} /><span className="fw-semibold" style={{ color: 'var(--ink-soft)' }}>{it.key}</span></span></>}
  </>;

  return (
    <IssueDialog onClose={onClose} crumbs={crumbs} label={it ? `${it.key} ${it.title}` : 'Task'}>
      {!it && <div className="p-4"><ErrorBox error={error} />{loading && <Loading rows={5} />}</div>}
      {it && <div className="tk">
        <div className="tk-main">
          <div className="tk-title">
            {leaf && it.type !== 'MILESTONE' && <CheckButton done={done} label={it.title} disabled={!canEdit} onToggle={() => save({ status: done ? 'TODO' : 'DONE' })} />}
            {titleDraft !== null ? <input autoFocus className="form-control" aria-label="Title" value={titleDraft} onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={async () => { if (titleDraft.trim() && titleDraft !== it.title) await save({ title: titleDraft.trim() }); setTitleDraft(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setTitleDraft(null); }} />
              : <h2 className={`${edit ? 'editable' : ''} ${done ? 'is-done' : ''}`} onClick={() => edit && setTitleDraft(it.title)} title={edit ? 'Click to rename' : undefined}>{it.title}</h2>}
          </div>
          <div className="tk-sub">
            <span>{labelize(it.type)}</span>
            {it.phase?.name && <span>{it.phase.name} stage</span>}
            {parent && <span>in <button className="btn btn-link p-0 align-baseline" onClick={() => openItem(parent.id)}>{parent.title}</button></span>}
          </div>

          <section className="tk-sec">
            <TextBlock title="Description" value={it.description} canEdit={canEdit} placeholder="Add a description" onSave={(v) => save({ description: v })} />
            {!it.description && !canEdit && <p className="text-muted small mb-0">No description.</p>}
          </section>

          {(kids.length > 0 || canAddKids) && <section className="tk-sec">
            <h3>{it.type === 'MODULE' ? 'Tasks' : 'Sub-tasks'}{kids.length > 0 && <span className="tk-count">{kidsDone}/{kids.length} done</span>}</h3>
            {kids.length > 0 && <div className="tk-bar"><span style={{ width: `${Math.round((kidsDone / kids.length) * 100)}%` }} /></div>}
            <ul className="tk-kids">{kids.map((c) => <li key={c.id} className={c.status === 'DONE' ? 'done' : ''}>
              <CheckButton done={c.status === 'DONE'} label={c.title} disabled={!canEdit || isCustomer} onToggle={() => toggleKid(c)} />
              <button className="tk-kid" onClick={() => openItem(c.id)}><span className="mono">{c.key}</span>{c.title}</button><StatusBadge status={c.status} /></li>)}</ul>
            {canAddKids && <form className="tk-add" onSubmit={addKid}><Plus size={15} /><input placeholder={it.type === 'TASK' ? 'Add a sub-task and press Enter' : 'Add a task and press Enter'} aria-label="New sub-task" value={sub} onChange={(e) => setSub(e.target.value)} /></form>}
          </section>}

          {!isCustomer && it.checklist?.length > 0 && <section className="tk-sec"><Checklist it={it} canEdit={canEdit} reload={reload} projectId={project.id} /></section>}

          <section className="tk-sec"><h3>Attachments</h3><FileList targetType="workItem" targetId={it.id} compact /></section>

          {it.tickets?.length > 0 && <section className="tk-sec"><h3>Linked tickets</h3><ul className="list-plain">{it.tickets.map((t) => <li key={t.id}><Link to={`/tickets/${t.id}`} className="flex-grow-1">#{t.number} {t.subject}</Link><StatusBadge status={t.status} /></li>)}</ul></section>}

          {!isCustomer && manager && (it.dependencies || it.acceptanceCriteria != null) && <details className="tk-more">
            <summary>More options <span>dependencies, definition of done, labels</span></summary>
            <div className="tk-more-body">
              {it.dependencies && <div className="mb-3"><h4>Waits for / blocks</h4>
                <ul className="list-plain">{it.dependencies.map((d) => <li key={d.id}><span className="small text-muted" style={{ width: 70 }}>{d.direction === 'predecessor' ? 'waits for' : 'blocks'}</span>
                  <button className="btn btn-link p-0 text-start flex-grow-1 truncate" onClick={() => openItem(d.item.id)}>{d.item.title}</button><StatusBadge status={d.item.status} />
                  {it.canSchedule && <ConfirmButton className="btn btn-sm btn-ghost btn-icon" title="Remove this link?" confirmLabel="Remove" onConfirm={async () => { await del(`/projects/${project.id}/dependencies/${d.id}`); reload(); }}><Trash2 size={14} aria-label="Remove link" /></ConfirmButton>}</li>)}
                  {it.dependencies.length === 0 && <li className="text-muted small">Doesn’t wait for anything.</li>}</ul>
                {it.canSchedule && !project.readOnly && it.type !== 'MODULE' && <form className="d-flex gap-2 mt-2" onSubmit={async (e) => { e.preventDefault(); if (!depFor) return; try { const r = await post(`/projects/${project.id}/dependencies`, { predecessorId: depFor, successorId: it.id }); toast(r.rescheduled?.cycle || 'Linked', r.rescheduled?.cycle ? 'error' : 'success'); setDepFor(''); reload(); reloadProject(); } catch (x) { toast(x.message, 'error'); } }}>
                  <Select aria-label="Task this waits for" value={depFor} onChange={(v) => setDepFor(v || '')} placeholder="This waits for…" options={(all.data?.data || []).filter((x) => x.id !== it.id && x.type !== 'MODULE' && !it.dependencies.some((d) => d.item.id === x.id)).map((x) => ({ value: x.id, label: `${x.key} ${x.title}` }))} />
                  <button className="btn btn-sm btn-light" disabled={!depFor}><Link2 size={14} /> Link</button></form>}
                {it.scheduleConflicts?.length > 0 && <div className="small text-warning-emphasis mt-2"><AlertTriangle size={13} /> Starts before a task it waits for is finished (earliest sensible start {fmtDate(it.scheduleConflicts[0].earliestStart)}).</div>}
              </div>}
              <TextBlock title="Definition of done" value={it.acceptanceCriteria} canEdit={edit} placeholder="Add what ‘done’ means" onSave={(v) => save({ acceptanceCriteria: v })} />
              <div className="tk-mrow"><span>Labels</span><InlineField label="labels (comma-separated)" canEdit={edit} value={(it.labels || []).join(', ')} display={it.labels?.length ? <span className="d-inline-flex gap-1 flex-wrap">{it.labels.map((l) => <span key={l} className="tag">{l}</span>)}</span> : undefined} onSave={(v) => save({ labels: v.split(',').map((x) => x.trim()).filter(Boolean) })} /></div>
              {it.checklist && it.checklist.length === 0 && canEdit && <Checklist it={it} canEdit={canEdit} reload={reload} projectId={project.id} />}
            </div>
          </details>}

          <section className="tk-sec"><h3>Discussion</h3><CommentThread targetType="workItem" targetId={it.id} people={people} /></section>
        </div>

        <aside className="tk-side">
          <div className="tk-status">
            {leaf && canEdit ? <StatusSelect value={it.status} options={STATUSES} onChange={(s2) => save({ status: s2 })} /> : <StatusSelect value={it.status} options={[]} disabled onChange={() => {}} />}
            {leaf && canEdit && !done && it.type !== 'MILESTONE' && <button className="btn btn-sm btn-success" onClick={() => save({ status: 'DONE' })}><Check size={14} /> Mark done</button>}
          </div>
          {kids.length > 0 && <div className="small text-muted mb-2">Status follows its {it.type === 'MODULE' ? 'tasks' : 'sub-tasks'}.</div>}
          <dl className="tk-props">
            {!isCustomer && it.type !== 'MILESTONE' && <><dt>Assignee</dt><dd>{edit
              ? <Select aria-label="Assigned to" value={it.assigneeId} onChange={(v) => save({ assigneeId: v || null })} placeholder="Unassigned" options={assignable.map((m) => ({ value: m.id, label: m.name }))} />
              : assignee ? <span className="d-inline-flex align-items-center gap-2"><Avatar name={assignee.name} sm />{assignee.name}</span> : <span className="text-muted">Unassigned</span>}</dd></>}
            {it.type !== 'MILESTONE' && <><dt>Start</dt><dd><InlineField label="start date" type="date" canEdit={edit} value={it.plannedStart} display={it.plannedStart ? fmtDate(it.plannedStart) : undefined} onSave={(v) => dates.change(it, { plannedStart: v || null })} /></dd></>}
            <dt>{it.type === 'MILESTONE' ? 'Date' : 'Due'}</dt><dd><InlineField label="due date" type="date" canEdit={edit} value={it.plannedFinish} min={it.plannedStart || undefined} display={it.plannedFinish ? <DueChip date={it.plannedFinish} done={done} /> : undefined} onSave={(v) => dates.change(it, { plannedFinish: v || null })} /></dd>
            {!isCustomer && it.type !== 'MILESTONE' && <><dt>Priority</dt><dd>{edit
              ? <Select aria-label="Priority" value={it.priority} onChange={(v) => v && save({ priority: v })} options={['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((v) => ({ value: v, label: priorityLabel(v) }))} />
              : <span className="d-inline-flex align-items-center gap-1"><PriorityIcon priority={it.priority} />{priorityLabel(it.priority)}</span>}</dd></>}
            {!isCustomer && ['TASK', 'SUBTASK'].includes(it.type) && sprints.length > 0 && <><dt>Sprint</dt><dd>{sprintList.data.canManage && canEdit
              ? <Select aria-label="Sprint" value={it.sprintId || ''} placeholder="No sprint" onChange={setSprint}
                options={sprints.map((x) => ({ value: x.id, label: `${x.name}${x.status === 'ACTIVE' ? ' (running)' : x.status === 'COMPLETED' ? ' (done)' : ''}`, disabled: x.status === 'COMPLETED' && x.id !== it.sprintId }))} />
              : sprint?.name || <span className="text-muted">No sprint</span>}</dd></>}
            {!isCustomer && leaf && it.type !== 'MILESTONE' && <><dt>Estimate</dt><dd><InlineField label="estimate in hours" type="number" min="0" step="0.5" canEdit={edit} value={it.estimateHours ?? ''} display={it.estimateHours != null ? fmtHours(it.estimateHours) : undefined} onSave={(v) => save({ estimateHours: v === '' ? null : Number(v) })} /></dd></>}
            {!isCustomer && project.customerVisible && <><dt>Client</dt><dd>{edit
              ? <div className="form-check form-switch m-0"><input className="form-check-input" type="checkbox" role="switch" id="dcv" checked={!!it.customerVisible} onChange={(e) => save({ customerVisible: e.target.checked })} /><label className="form-check-label small" htmlFor="dcv">{it.customerVisible ? <><Globe size={13} /> Shared</> : <><Lock size={13} /> Team only</>}</label></div>
              : it.customerVisible ? 'Shared' : 'Team only'}</dd></>}
          </dl>
          {it.type !== 'MILESTONE' && <div className="tk-card">
            <div className="tk-card-h"><span>Progress</span><b>{done ? 100 : leaf ? it.percentComplete : it.progress ?? 0}%</b></div>
            <div className="tk-bar"><span style={{ width: `${done ? 100 : leaf ? it.percentComplete : it.progress ?? 0}%` }} /></div>
            {leaf && canEdit && !done && <div className="tk-steps" role="group" aria-label="Percent complete">{[0, 25, 50, 75].map((n) => <button key={n} className={Math.round(it.percentComplete / 25) * 25 === n ? 'on' : ''} onClick={() => save({ percentComplete: n })}>{n}%</button>)}</div>}
          </div>}
          {!isCustomer && leaf && it.type !== 'MILESTONE' && <div className="tk-card">
            <div className="tk-card-h"><span>Time</span><b>{fmtHours(it.actualHours) || '0h'}{it.estimateHours ? <small> of {fmtHours(it.estimateHours)}</small> : ''}</b></div>
            <div className="tk-bar"><span className={it.estimateHours && it.actualHours > it.estimateHours ? 'over' : ''} style={{ width: `${it.estimateHours ? Math.min(100, (it.actualHours / it.estimateHours) * 100) : 0}%` }} /></div>
            <div className="small text-muted mt-1">{it.estimateHours ? (it.actualHours > it.estimateHours ? `${fmtHours(it.actualHours - it.estimateHours)} over the estimate` : `${fmtHours(it.estimateHours - it.actualHours)} left`) : 'No estimate set'}</div>
            {!project.readOnly && <div className="mt-2"><LogTime it={it} projectId={project.id} onLogged={() => { reload(); reloadProject(); }} /></div>}
          </div>}
          {!isCustomer && <div className="tk-stamp">Created {fmtDate(it.createdAt)} · updated {fmtDate(it.updatedAt)}</div>}
          {can('work.delete') && !project.readOnly && <ConfirmButton className="btn btn-sm btn-link text-danger p-0 mt-2" title={`Delete "${it.title}"?`} message="This removes it and anything inside it. Items with logged time can't be deleted — set them to Cancelled instead." confirmLabel="Delete" onConfirm={async () => { await del(`/projects/${project.id}/work-items/${it.id}`); toast('Deleted', 'success'); onClose(); reloadProject(); }}><Trash2 size={13} /> Delete this {labelize(it.type).toLowerCase()}</ConfirmButton>}
        </aside>
      </div>}
      {dates.dialog}
    </IssueDialog>
  );
}

function Checklist({ it, canEdit, reload, projectId }) {
  const [text, setText] = useState('');
  const base = `/projects/${projectId}/work-items/${it.id}/checklist`;
  const done = it.checklist.filter((c) => c.done).length;
  if (!canEdit && it.checklist.length === 0) return null;
  return (
    <div className="mb-2"><h3>Checklist {it.checklist.length > 0 && <span className="text-muted fw-normal">{done}/{it.checklist.length}</span>}</h3>
      <ul className="list-plain">{it.checklist.map((c) => <li key={c.id}><input type="checkbox" className="form-check-input m-0" id={`ck-${c.id}`} checked={c.done} disabled={!canEdit} onChange={async () => { await patch(`${base}/${c.id}`, { done: !c.done }); reload(); }} />
        <label htmlFor={`ck-${c.id}`} className={`flex-grow-1 ${c.done ? 'text-decoration-line-through text-muted' : ''}`}>{c.text}</label>
        {canEdit && <button className="btn btn-sm btn-ghost btn-icon" aria-label="Remove checklist item" onClick={async () => { await del(`${base}/${c.id}`); reload(); }}><Trash2 size={13} /></button>}</li>)}</ul>
      {canEdit && <form className="d-flex gap-2 mt-1" onSubmit={async (e) => { e.preventDefault(); if (!text.trim()) return; await post(base, { text }); setText(''); reload(); }}>
        <input className="form-control form-control-sm" placeholder="Add a checklist item" value={text} onChange={(e) => setText(e.target.value)} aria-label="New checklist item" /><button className="btn btn-sm btn-light" disabled={!text.trim()}><Plus size={14} /> Add</button></form>}
    </div>
  );
}

function LogTime({ it, projectId, onLogged }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ date: new Date().toISOString().slice(0, 10), hours: '', note: '', billable: true });
  const [busy, setBusy] = useState(false);
  const log = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await post('/time/entries', { projectId, workItemId: it.id, date: f.date, hours: Number(f.hours), note: f.note || undefined, billable: f.billable }); toast(`${f.hours}h logged`, 'success'); setF({ ...f, hours: '', note: '' }); setOpen(false); onLogged(); }
    catch (x) { toast(x.message, 'error'); } finally { setBusy(false); }
  };
  if (!open) return <button className="btn btn-light btn-sm" onClick={() => setOpen(true)}>Log time</button>;
  return (
    <form className="d-flex flex-column gap-2" onSubmit={log}>
      <div className="d-flex gap-2">
        <input type="date" className="form-control form-control-sm" value={f.date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setF({ ...f, date: e.target.value })} aria-label="Date" />
        <input type="number" min="0.25" max="24" step="0.25" className="form-control form-control-sm" style={{ width: 90 }} placeholder="Hours" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} aria-label="Hours" autoFocus />
      </div>
      <input className="form-control form-control-sm" placeholder="What did you do? (optional)" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} aria-label="Note" />
      <div className="d-flex align-items-center gap-2">
        <label className="small d-inline-flex align-items-center gap-1 me-auto"><input type="checkbox" className="form-check-input m-0" checked={f.billable} onChange={(e) => setF({ ...f, billable: e.target.checked })} /> Billable</label>
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
        <button className="btn btn-sm btn-primary" disabled={busy || !(Number(f.hours) > 0)}>Log</button>
      </div>
    </form>
  );
}
