import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, Flag, Pin, PinOff, ChevronDown, CalendarDays, Check, ListTodo, Pencil, CornerDownRight, ListPlus, X, Zap, Play, CheckCheck, Wand2 } from 'lucide-react';
import { get, post, patch, put, del } from '../../api/client.js';
import { useLoad } from '../../lib/hooks.js';
import { useLive, emitLocal } from '../../lib/live.js';
import { fmtDate } from '../../lib/format.js';
import { ConfirmButton, ErrorBox, Loading, Modal, Field, StatusBadge, useToast } from '../../components/ui.jsx';
import { useProject } from './Workspace.jsx';
import { DateCell, movedText } from './DateChange.jsx';

// The simple plan editor. Each row is: what · who · how many working days · what it waits for.
// Dates are calculated by the server: tasks that wait for nothing run in parallel from the project start,
// a task that waits for others starts the working day after the last of them ends, and when a task gets
// longer or moves, everything that waits for it moves too.

const dayMs = 86400000;
const dnum = (iso) => Date.parse(`${iso}T00:00:00Z`) / dayMs;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Put children straight after their parent, keep the server's order otherwise. */
function orderTree(rows) {
  const ids = new Set(rows.map((r) => r.id));
  const kids = new Map();
  for (const r of rows) if (r.parentId && ids.has(r.parentId)) kids.set(r.parentId, [...(kids.get(r.parentId) || []), r]);
  const out = [];
  const walk = (r, depth) => { out.push({ ...r, depth }); for (const k of kids.get(r.id) || []) walk(k, depth + 1); };
  for (const r of rows) if (!r.parentId || !ids.has(r.parentId)) walk(r, 0);
  return out;
}

export function PlanBuilder({ compact = false }) {
  const { project, people, reload: reloadProject } = useProject();
  const toast = useToast();
  const plan = useLoad(() => get(`/projects/${project.id}/plan-items`), [project.id]);
  const sp = useLoad(() => get(`/projects/${project.id}/sprints`).catch(() => ({ data: [], canManage: false })), [project.id]);
  useLive((e) => e.type === 'work.changed' && e.projectId === project.id, () => { plan.reload({ silent: true }); sp.reload({ silent: true }); }, [project.id]);
  const assignable = people.filter((m) => ['MANAGER', 'MEMBER'].includes(m.role));
  const d = plan.data;
  const [subFor, setSubFor] = useState(null); // the task a sub-task is being added to

  const groups = useMemo(() => {
    if (!d) return [];
    const byPhase = new Map(d.phases.map((ph) => [ph.id, []]));
    const loose = [];
    // milestones are kept apart from the task plan (see the Milestones section)
    for (const r of d.rows.filter((x) => x.type !== 'MILESTONE')) (r.phaseId && byPhase.has(r.phaseId) ? byPhase.get(r.phaseId) : loose).push(r);
    const gs = d.phases.map((ph) => ({ id: ph.id, phase: ph, name: ph.name, rows: orderTree(byPhase.get(ph.id)) }));
    if (loose.length || !gs.length) gs.push({ id: null, name: gs.length ? 'Not in a stage' : 'Tasks', rows: orderTree(loose) });
    return gs;
  }, [d]);
  const flat = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const byId = useMemo(() => new Map(flat.map((r) => [r.id, r])), [flat]);

  if (plan.loading && !d) return <Loading rows={6} />;
  if (plan.error) return <ErrorBox error={plan.error} onRetry={plan.reload} />;
  const canEdit = d.canEdit;
  const sprints = sp.data?.data || [];
  const showSprint = sprints.length > 0;
  const canSprint = Boolean(sp.data?.canManage);
  const setSprint = async (rows, sprintId) => {
    try {
      await put(`/projects/${project.id}/sprints/assign`, { itemIds: rows.map((r) => r.id), sprintId: sprintId || null });
      const s = sprints.find((x) => x.id === sprintId);
      toast(rows.length === 1 ? `${rows[0].title} → ${s ? s.name : 'no sprint'}` : `${rows.length} tasks → ${s ? s.name : 'no sprint'}`, 'success');
      plan.reload({ silent: true }); sp.reload({ silent: true });
      emitLocal({ type: 'work.changed', projectId: project.id, self: true });
    } catch (e) { fail(e); sp.reload({ silent: true }); }
  };
  const span = { from: d.calculatedStart || d.projectStart, to: d.calculatedFinish || d.projectFinish };
  const spanDays = Math.max(1, dnum(span.to) - dnum(span.from) + 1);

  const after = (res, what) => {
    const moved = (res?.rescheduled?.moved || []).filter((m) => m.type !== 'MODULE' && m.id !== res?.item?.id && m.id !== res?.item?.parentId);
    const t = movedText(moved, project.code);
    if (t || what) toast([what, t].filter(Boolean).join(' · '), 'success');
    if (res?.rescheduled?.cycle) toast(res.rescheduled.cycle, 'error');
    plan.reload({ silent: true }); reloadProject();
    emitLocal({ type: 'work.changed', projectId: project.id, self: true });
  };
  const fail = (e) => { toast(e.status === 409 ? 'Someone else just changed this — showing the latest plan.' : e.message, 'error'); plan.reload({ silent: true }); };
  const update = async (row, changes, what) => {
    try { after(await patch(`/projects/${project.id}/plan-items/${row.id}`, { ...changes, version: row.version }), what); return true; } catch (e) { fail(e); return false; }
  };
  const remove = async (row) => {
    try { after(await del(`/projects/${project.id}/plan-items/${row.id}`), `Removed ${row.title}`); } catch (e) { fail(e); }
  };
  const add = async (body) => {
    try { const r = await post(`/projects/${project.id}/plan-items`, body); after(r, null); return r.item; } catch (e) { fail(e); return null; }
  };
  const addStage = async (name) => {
    try { await post(`/projects/${project.id}/phases`, { name }); plan.reload({ silent: true }); reloadProject(); return true; } catch (e) { fail(e); return false; }
  };
  const renameStage = async (ph, name) => {
    try { await patch(`/projects/${project.id}/phases/${ph.id}`, { name, version: ph.version }); plan.reload({ silent: true }); reloadProject(); } catch (e) { fail(e); }
  };

  const tasks = d.rows.filter((r) => r.type === 'TASK').length;
  const subtasks = d.rows.filter((r) => r.type === 'SUBTASK').length;
  const milestones = d.rows.filter((r) => r.type === 'MILESTONE');
  return (
    <div className={`pb ${compact ? 'pb-compact' : ''}`}>
      {!compact && d.canEdit && <div className="pb-how">
        <div><span className="n">1</span><b>List the work</b> — task name, who does it, and how many working days it takes.</div>
        <div><span className="n">2</span><b>Say what it waits for</b> — “After previous task”, or pick the tasks. Tasks that wait for nothing run <b>in parallel</b>.</div>
        <div><span className="n">3</span><b>Split a task into sub-tasks</b> — they get their own dates <b>inside the task’s days</b>, one after another or in parallel.</div>
      </div>}
      <div className="pb-summary">
        <div className="pb-sum-item"><span className="lbl">Project starts</span>
          {canEdit && !d.approved ? <ProjectStart project={project} onDone={() => { plan.reload({ silent: true }); reloadProject(); }} /> : <b>{fmtDate(d.projectStart)}</b>}</div>
        <div className="pb-sum-item"><span className="lbl">{d.approved ? 'Work now ends' : 'Plan ends'}</span><b className="big">{d.calculatedFinish ? fmtDate(d.calculatedFinish) : '—'}</b>
          {d.calculatedFinish && <span className="text-muted small">{plural(d.workingDays, 'working day')}</span>}</div>
        {d.approved && <div className="pb-sum-item"><span className="lbl">Original end</span><b>{fmtDate(d.projectFinish)}</b></div>}
        <div className="pb-sum-item"><span className="lbl">In the plan</span><b>{plural(tasks, 'task')}{subtasks > 0 && <> · {plural(subtasks, 'sub-task')}</>}</b></div>
        <div className="pb-sum-item"><span className="lbl">Milestones</span><b>{milestones.length ? plural(milestones.length, 'key date') : 'None yet'}</b></div>
      </div>

      {groups.map((g, gi) => (
        <section className="pb-stage" key={g.id ?? 'none'}>
          <StageHead group={g} index={gi} canEdit={canEdit && Boolean(g.phase)} onRename={(name) => renameStage(g.phase, name)} />
          <div className="table-responsive">
            <table className={`table pb-table align-middle mb-0 ${showSprint ? "with-sprint" : ""}`}>
              <thead><tr><th className="c-num">#</th><th>Task</th><th className="c-owner">Who</th><th className="c-days">Days</th><th className="c-after">Starts after</th><th className="c-date">Start</th><th className="c-date">Finish</th>{showSprint && <th className="c-sprint">Sprint</th>}<th className="c-bar"><span className="visually-hidden">Timeline</span></th><th className="c-act" /></tr></thead>
              <tbody>
                {g.rows.map((r, i) => {
                  // the "add a sub-task" row goes after the last row inside the task
                  const parent = subFor && byId.get(subFor);
                  const inside = (x) => { for (let p = x; p; p = byId.get(p.parentId)) if (p.id === subFor) return true; return false; };
                  const showAdd = parent && inside(r) && !(g.rows[i + 1] && inside(g.rows[i + 1]));
                  return [
                    <Row key={r.id} r={r} flat={flat} byId={byId} people={assignable} canEdit={canEdit} span={span} spanDays={spanDays} code={project.code}
                      sprints={showSprint ? sprints : null} canSprint={canSprint} onSprint={setSprint}
                      onUpdate={update} onRemove={remove} onAddSub={(row) => setSubFor(row.id)} />,
                    showAdd && <AddRow key={`add-${subFor}`} parent={parent} group={g} flat={flat} groups={groups} people={assignable} onAdd={add} onClose={() => setSubFor(null)} sprintCol={showSprint} />,
                  ];
                })}
                {canEdit && <AddRow group={g} flat={flat} groups={groups} people={assignable} onAdd={add} sprintCol={showSprint} />}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      {canEdit && <AddStage onAdd={addStage} />}
      {!compact && sp.data && (canSprint || showSprint) && <PlanSprints sprints={sprints} info={sp.data} canManage={canSprint}
        onChanged={() => { sp.reload({ silent: true }); plan.reload({ silent: true }); emitLocal({ type: 'work.changed', projectId: project.id, self: true }); }} />}
      {!compact && <PlanMilestones rows={milestones} canEdit={canEdit} approved={d.approved} code={project.code} projectStart={d.projectStart} onAdd={add} onUpdate={update} onRemove={remove} />}
    </div>
  );
}

/** Milestones: key dates kept apart from the task plan (they carry no work and nobody waits for them). */
function PlanMilestones({ rows, canEdit, approved, code, projectStart, onAdd, onUpdate, onRemove }) {
  const [f, setF] = useState({ title: '', date: '' });
  const [busy, setBusy] = useState(false);
  const sorted = [...rows].sort((a, b) => (a.start || '9').localeCompare(b.start || '9'));
  const today = new Date().toISOString().slice(0, 10);
  const submit = async (e) => {
    e.preventDefault();
    if (!f.title.trim() || !f.date || busy) return;
    setBusy(true);
    const item = await onAdd({ type: 'MILESTONE', title: f.title.trim(), fixedStart: f.date, durationDays: 1, after: [] });
    setBusy(false);
    if (item) setF({ title: '', date: '' });
  };
  return (
    <section className="pb-ms-card" aria-label="Milestones">
      <div className="pb-ms-head"><Flag size={16} className="text-warning" /><h3>Milestones</h3>
        <span className="text-muted small">Key dates such as sign-off or go-live. They sit outside the task plan and do not move it.</span></div>
      {sorted.length === 0 ? <div className="small text-muted px-1 pb-2">No milestones yet.{canEdit ? ' Add the dates that matter to the client or the director.' : ''}</div> : (
        <ul className="pb-ms-list">{sorted.map((m) => {
          const reached = m.status === 'DONE'; const late = !reached && m.start && m.start < today;
          return (
            <li key={m.id} className={reached ? 'reached' : late ? 'late' : ''}>
              <span className="pb-ms-dia" aria-hidden="true" />
              <span className="mono text-muted small">{code}-{m.number}</span>
              <EditText value={m.title} disabled={!canEdit || reached} label={`Name of milestone ${code}-${m.number}`} className="flex-grow-1" onSave={(title) => onUpdate(m, { title })} />
              {canEdit && !reached ? <DateCell value={m.start} min={projectStart} label={`Date of ${m.title}`} onCommit={(v) => (v ? onUpdate(m, { fixedStart: v }, `${m.title} is now on ${fmtDate(v)}`) : Promise.resolve(false))} />
                : <span className="small fw-semibold">{fmtDate(m.start)}</span>}
              <span className={`pill ${reached ? 'pill-ok' : late ? 'pill-risk' : 'pill-neutral'}`}>{reached ? 'Reached' : late ? 'Overdue' : approved ? 'Upcoming' : 'Planned'}</span>
              {canEdit && !reached && <ConfirmButton className="btn btn-ghost btn-icon btn-sm" title={`Remove “${m.title}”?`} confirmLabel="Remove" onConfirm={() => onRemove(m)}><Trash2 size={13} aria-label={`Remove milestone ${m.title}`} /></ConfirmButton>}
            </li>);
        })}</ul>)}
      {canEdit && <form className="pb-ms-add" onSubmit={submit}>
        <input className="form-control form-control-sm" placeholder="New milestone, e.g. Design signed off" value={f.title} aria-label="New milestone name" onChange={(e) => setF({ ...f, title: e.target.value })} />
        <input type="date" className="form-control form-control-sm" style={{ maxWidth: 170 }} value={f.date} min={projectStart} aria-label="New milestone date" onChange={(e) => setF({ ...f, date: e.target.value })} />
        <button className="btn btn-sm btn-outline-primary" disabled={busy || !f.title.trim() || !f.date}><Plus size={14} /> Add milestone</button>
      </form>}
    </section>
  );
}

function ProjectStart({ project, onDone }) {
  const toast = useToast();
  const commit = async (v) => {
    try { await patch(`/projects/${project.id}`, { plannedStart: v, version: project.version }); toast(`Project start moved to ${fmtDate(v)} — the plan moved with it`, 'success'); onDone(); }
    catch (e) { toast(e.message, 'error'); onDone(); }
  };
  return <DateCell value={project.plannedStart} max={new Date().toISOString().slice(0, 10)} onCommit={commit} label="Project start date (today or earlier)" />;
}

function StageHead({ group: g, index, canEdit, onRename }) {
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState(g.name);
  useEffect(() => setName(g.name), [g.name]);
  const rows = g.rows.filter((r) => r.start);
  const s = rows.map((r) => r.start).sort()[0]; const f = rows.map((r) => r.finish).sort().at(-1);
  const save = () => { setEdit(false); if (name.trim() && name.trim() !== g.name) onRename(name.trim()); else setName(g.name); };
  return (
    <div className="pb-stage-head">
      <span className="pb-stage-n">{g.phase ? index + 1 : '·'}</span>
      {edit ? <input className="form-control form-control-sm pb-stage-input" autoFocus value={name} aria-label="Stage name" onChange={(e) => setName(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') { setName(g.name); setEdit(false); } }} />
        : <h3 className="pb-stage-name">{g.name}{canEdit && <button className="btn btn-ghost btn-icon btn-sm ms-1" title="Rename stage" aria-label={`Rename ${g.name}`} onClick={() => setEdit(true)}><Pencil size={13} /></button>}</h3>}
      <span className="text-muted small ms-auto">{s ? <>{fmtDate(s)} → {fmtDate(f)} · </> : null}{plural(g.rows.length, 'item')}</span>
    </div>
  );
}

/** Inline text that saves on Enter or when you leave the field. */
function EditText({ value, onSave, disabled, label, className = '' }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => { const t = v.trim(); if (!t) { setV(value); return; } if (t !== value) onSave(t); };
  if (disabled) return <span className={className}>{value}</span>;
  return <input className={`form-control form-control-sm pb-input ${className}`} value={v} aria-label={label} onChange={(e) => setV(e.target.value)} onBlur={commit}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setV(value); e.currentTarget.blur(); } }} />;
}

function EditDays({ value, onSave, disabled, label }) {
  const [v, setV] = useState(String(value ?? ''));
  useEffect(() => setV(String(value ?? '')), [value]);
  const commit = () => { const n = Math.round(Number(v)); if (!n || n < 1 || n > 1000) { setV(String(value ?? '')); return; } if (n !== value) onSave(n); };
  if (disabled) return <span>{value ?? '—'}</span>;
  return <input type="number" min="1" max="1000" className="form-control form-control-sm pb-input pb-days" value={v} aria-label={label} onChange={(e) => setV(e.target.value)} onBlur={commit}
    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}

/**
 * "Starts after" picker. Quick choices plus a checklist of the tasks it can wait for.
 * onPick({ mode, ids }) where mode is start | prev | parallel | custom.
 */
function AfterPicker({ ids, mode, prev, options, onPick, disabled, label, code, emptyText = 'Project start' }) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(ids);
  const [q, setQ] = useState('');
  const ref = useRef(null);
  const btn = useRef(null);
  const [pos, setPos] = useState(null);
  useEffect(() => { if (open) { setSel(ids); setQ(''); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return undefined;
    // fixed position, so the table's scroll container cannot clip it; opens upwards near the bottom of the screen
    const place = () => { const r = btn.current.getBoundingClientRect(); const left = Math.max(8, Math.min(r.left, window.innerWidth - 340));
      setPos(window.innerHeight - r.bottom < 400 && r.top > 400 ? { left, bottom: window.innerHeight - r.top + 4 } : { left, top: r.bottom + 4 }); };
    place();
    const off = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    const scroll = (e) => { if (!ref.current?.contains(e.target)) place(); };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc);
    window.addEventListener('scroll', scroll, true); window.addEventListener('resize', place);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); window.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', place); };
  }, [open]);
  const byId = new Map(options.map((o) => [o.id, o]));
  const noun = emptyText === 'With its task' ? 'sub-task' : 'task';
  const text = mode === 'start' || !ids.length ? emptyText
    : mode === 'parallel' ? `With #${prev?.number} (parallel)`
      : ids.length === 1 ? `#${byId.get(ids[0])?.number ?? '?'} ${byId.get(ids[0])?.title ?? ''}` : ids.map((x) => `#${byId.get(x)?.number ?? '?'}`).join(', ');
  const pick = (m, x) => { onPick({ mode: m, ids: x }); setOpen(false); };
  const shown = options.filter((o) => !q || `${o.number} ${o.title}`.toLowerCase().includes(q.toLowerCase()));
  const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  if (disabled) return <span className={`pb-after-text ${ids.length ? '' : 'text-muted'}`}>{text}</span>;
  return (
    <div className="pb-after" ref={ref}>
      <button ref={btn} type="button" className={`pb-after-btn ${ids.length ? '' : 'none'}`} aria-label={label} aria-expanded={open} onClick={() => setOpen((o) => !o)} title={text}>
        <span className="truncate">{text}</span><ChevronDown size={14} />
      </button>
      {open && <div className="pb-pop" style={pos || { visibility: 'hidden' }} role="dialog" aria-label="What does this task wait for?">
        <div className="pb-pop-title">This {noun} can start…</div>
        <button type="button" className={`pb-opt ${!ids.length && mode !== 'parallel' ? 'on' : ''}`} onClick={() => pick('start', [])}>{emptyText === 'With its task' ? <><b>When its task starts</b><span>Waits only for what its task waits for</span></> : <><b>At the project start</b><span>Doesn’t wait for anything</span></>}</button>
        {prev && <button type="button" className={`pb-opt ${mode === 'prev' || (mode !== 'parallel' && same(ids, [prev.id])) ? 'on' : ''}`} onClick={() => pick('prev', [prev.id])}><b>After the previous {noun}</b><span>#{prev.number} {prev.title}</span></button>}
        {prev && <button type="button" className={`pb-opt ${mode === 'parallel' ? 'on' : ''}`} onClick={() => pick('parallel', prev.after || [])}><b>At the same time as the previous {noun}</b><span>In parallel with #{prev.number} {prev.title}</span></button>}
        <div className="pb-pop-title mt-2">{emptyText === 'With its task' ? '…or after these sub-tasks are finished:' : '…or after these tasks are finished:'}</div>
        {options.length > 8 && <input className="form-control form-control-sm mb-1" placeholder="Find a task" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a task" />}
        <div className="pb-checks">
          {shown.map((o) => <label key={o.id} className="pb-check"><input type="checkbox" className="form-check-input" checked={sel.includes(o.id)} onChange={(e) => setSel((s) => (e.target.checked ? [...s, o.id] : s.filter((x) => x !== o.id)))} />
            <span className="mono">{code}-{o.number}</span><span className="truncate">{o.title}</span></label>)}
          {!shown.length && <div className="small text-muted p-1">{emptyText === 'With its task' ? 'No other sub-tasks in this task yet.' : 'No other tasks yet.'}</div>}
        </div>
        <div className="d-flex justify-content-end gap-2 mt-2">
          <button type="button" className="btn btn-sm btn-light" onClick={() => setOpen(false)}>Cancel</button>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => pick(sel.length ? 'custom' : 'start', sel)}><Check size={14} /> Use {sel.length ? plural(sel.length, emptyText === 'With its task' ? 'sub-task' : 'task') : emptyText === 'With its task' ? 'the task start' : 'project start'}</button>
        </div>
      </div>}
    </div>
  );
}

/**
 * What a row may wait for. A sub-task: only the other sub-tasks of the same task (it stays inside its task).
 * A task: other tasks (not sub-tasks, milestones or work packages).
 */
function waitOptions(flat, row, { newChildOf = null } = {}) {
  const parentId = newChildOf ? newChildOf.id : row?.type === 'SUBTASK' ? row.parentId : null;
  if (parentId) return flat.filter((x) => x.parentId === parentId && x.id !== row?.id);
  return flat.filter((x) => x.id !== row?.id && x.type === 'TASK');
}

function Bar({ r, span, spanDays }) {
  if (!r.start || !r.finish) return null;
  const left = ((dnum(r.start) - dnum(span.from)) / spanDays) * 100;
  const width = Math.max(1.2, ((dnum(r.finish) - dnum(r.start) + 1) / spanDays) * 100);
  if (r.type === 'MILESTONE') return <div className="pb-bar-track"><span className="pb-diamond" style={{ left: `calc(${left + ((1 / spanDays) * 100) / 2}% - 5px)` }} /></div>;
  return <div className="pb-bar-track"><span className={`pb-bar ${r.isParent ? 'parent' : ''} ${r.status === 'DONE' ? 'done' : ''}`} style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }} /></div>;
}

function Row({ r, flat, byId, people, canEdit, span, spanDays, code, onUpdate, onRemove, onAddSub, sprints, canSprint, onSprint }) {
  const [fixing, setFixing] = useState(false);
  const ms = r.type === 'MILESTONE';
  const done = r.status === 'DONE';
  const started = ['IN_PROGRESS', 'BLOCKED', 'IN_REVIEW'].includes(r.status);
  // a task with sub-tasks is a box: it keeps its own length and owner, and its sub-tasks are planned inside it
  const box = r.isParent && r.type === 'TASK';
  const editable = canEdit && r.type !== 'MODULE' && !done;
  const idx = flat.findIndex((x) => x.id === r.id);
  const prev = flat.slice(0, idx).reverse().find((x) => x.parentId === r.parentId && (r.type === 'SUBTASK' || x.type === 'TASK')) || null;
  const mode = r.after.length === 0 ? 'start' : prev && r.after.length === 1 && r.after[0] === prev.id ? 'prev' : 'custom';
  const owner = people.find((p) => p.id === r.assigneeId);
  return (
    <tr className={`${r.isParent ? 'pb-parent' : ''} ${ms ? 'pb-ms' : ''}`}>
      <td className="c-num mono">{code}-{r.number}</td>
      <td style={{ paddingLeft: `${0.5 + r.depth * 1.1}rem` }}>
        <div className="d-flex align-items-center gap-1">
          {r.type === 'SUBTASK' && <CornerDownRight size={13} className="text-muted flex-shrink-0" aria-label="Sub-task" />}
          {ms && <Flag size={14} className="text-warning flex-shrink-0" aria-label="Milestone" />}
          {r.isParent && <ListTodo size={14} className="text-muted flex-shrink-0" />}
          <EditText value={r.title} disabled={!canEdit || r.type === 'MODULE'} label={`Name of ${code}-${r.number}`} className={r.isParent ? 'fw-semibold' : ''} onSave={(title) => onUpdate(r, { title })} />
          {(done || started) && <StatusBadge status={r.status} />}
        </div>
      </td>
      <td className="c-owner">{ms || r.type === 'MODULE' ? <span className="text-muted small">—</span> : editable
        ? <select className="form-select form-select-sm pb-input" value={r.assigneeId || ''} aria-label={`Who does ${code}-${r.number}`} onChange={(e) => onUpdate(r, { assigneeId: e.target.value || null })}>
          <option value="">Nobody yet</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        : <span className="small">{owner?.name || '—'}</span>}</td>
      <td className="c-days">{ms ? <span className="pb-ms-tag">Milestone</span> : r.type === 'MODULE' ? <span className="text-muted small" title="From the items inside it">{r.durationDays ?? '—'}</span>
        : <span className="d-inline-flex align-items-center gap-1"><EditDays value={r.durationDays} disabled={!editable} label={`Working days for ${code}-${r.number}`} onSave={(durationDays) => onUpdate(r, { durationDays })} />
          {box && <span className="pb-box-tag" title="Its sub-tasks are planned inside these days">box</span>}</span>}</td>
      <td className="c-after"><AfterPicker ids={r.after} mode={mode} prev={prev} options={waitOptions(flat, r)} disabled={!editable || started || r.type === 'MODULE'} code={code}
        label={box ? `What ${code}-${r.number} and its sub-tasks wait for` : `What ${code}-${r.number} waits for`} emptyText={r.type === 'SUBTASK' ? 'With its task' : 'Project start'}
        onPick={({ ids }) => onUpdate(r, { after: ids })} /></td>
      <td className="c-date">
        {fixing && editable ? <DateCell value={r.start} label={`Fixed start for ${code}-${r.number}`} onCommit={async (v) => { setFixing(false); await onUpdate(r, { fixedStart: v }, `${r.title} will not start before ${fmtDate(v)}`); }} />
          : <span className="d-inline-flex align-items-center gap-1">
            <span className={r.fixedStart ? 'fw-semibold' : ''}>{r.start ? fmtDate(r.start) : '—'}</span>
            {r.fixedStart && !r.isParent && <span className="pb-pin" title={`Fixed: not before ${fmtDate(r.fixedStart)}`}><Pin size={12} /></span>}
            {editable && !started && (r.fixedStart
              ? <button className="btn btn-ghost btn-icon btn-sm pb-hover" title="Let it start automatically" aria-label={`Unfix the start of ${code}-${r.number}`} onClick={() => onUpdate(r, { fixedStart: null }, `${r.title} now starts as soon as it can`)}><PinOff size={13} /></button>
              : <button className="btn btn-ghost btn-icon btn-sm pb-hover" title="Fix a start date (not before)" aria-label={`Fix the start of ${code}-${r.number}`} onClick={() => setFixing(true)}><CalendarDays size={13} /></button>)}
          </span>}
      </td>
      <td className="c-date">{ms ? <span className="text-muted small">—</span> : r.finish ? fmtDate(r.finish) : '—'}</td>
      {sprints && <td className="c-sprint">{ms || r.type === 'MODULE' ? <span className="text-muted small">—</span>
        : <SprintPick value={r.sprintId} sprints={sprints} disabled={!canSprint || done} label={`Sprint for ${code}-${r.number}`} onPick={(v) => onSprint([r], v)} />}</td>}
      <td className="c-bar"><Bar r={r} span={span} spanDays={spanDays} /></td>
      <td className="c-act text-nowrap">
        {canEdit && r.type === 'TASK' && !done && r.status !== 'CANCELLED' && <button className="btn btn-ghost btn-icon btn-sm pb-hover pb-sub" title="Add a sub-task" aria-label={`Add a sub-task to ${code}-${r.number}`} onClick={() => onAddSub(r)}><ListPlus size={14} /></button>}
        {editable && !r.isParent && <>
        <ConfirmButton className="btn btn-ghost btn-icon btn-sm pb-hover" title={`Remove “${r.title}”?`} message="Tasks that waited for it will wait for what it waited for instead." confirmLabel="Remove" onConfirm={() => onRemove(r)}><Trash2 size={13} aria-label={`Remove ${code}-${r.number}`} /></ConfirmButton>
      </>}</td>
    </tr>
  );
}

function AddRow({ group, flat, groups, people, onAdd, parent = null, onClose, sprintCol = false }) {
  // "previous task" = the last task in this stage, or the last task of the stages before it;
  // for a sub-task: the last sub-task of the same task (the first one simply starts with its task)
  const gi = groups.indexOf(group);
  const before = parent ? flat.filter((x) => x.parentId === parent.id)
    : groups.slice(0, gi + 1).flatMap((g) => g.rows).filter((x) => x.type === 'TASK');
  const prev = before.at(-1) || null;
  const [f, setF] = useState({ title: '', type: parent ? 'SUBTASK' : 'TASK', assigneeId: parent?.assigneeId || '', durationDays: parent ? '1' : '5', mode: 'prev', ids: [] });
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  const ms = f.type === 'MILESTONE';
  const ids = f.mode === 'prev' ? (prev ? [prev.id] : []) : f.mode === 'parallel' ? (prev?.after || []) : f.mode === 'start' ? [] : f.ids;
  const mode = f.mode === 'prev' && !prev ? 'start' : f.mode;
  const submit = async (e) => {
    e?.preventDefault();
    if (!f.title.trim() || busy) return;
    setBusy(true);
    const sent = f;
    // clear the row straight away so the next task can be typed while this one is saved
    setF((x) => ({ ...x, title: '', type: parent ? 'SUBTASK' : 'TASK', mode: 'prev', ids: [] }));
    const item = await onAdd({ title: sent.title.trim(), type: sent.type, ...(parent ? { parentId: parent.id } : { phaseId: group.id }), assigneeId: ms ? null : sent.assigneeId || null, durationDays: ms ? 1 : Math.max(1, Math.round(Number(sent.durationDays) || 1)), after: ids });
    setBusy(false);
    if (item) input.current?.focus();
    else setF((x) => (x.title ? x : { ...sent }));
  };
  const onKey = (e) => { if (e.key === 'Enter') submit(e); if (e.key === 'Escape' && parent) onClose?.(); };
  useEffect(() => { if (parent) input.current?.focus(); }, [parent?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <tr className={`pb-add ${parent ? 'pb-add-sub' : ''}`}>
      <td className="c-num">{parent ? <CornerDownRight size={14} className="text-muted" /> : <Plus size={14} className="text-muted" />}</td>
      <td style={parent ? { paddingLeft: `${0.5 + ((parent.depth ?? 0) + 1) * 1.1}rem` } : undefined}>
        <div className="d-flex gap-1">
          <input ref={input} className="form-control form-control-sm" placeholder={parent ? `Sub-task of ${parent.title} (fits in its ${plural(parent.durationDays ?? 1, 'day')})…` : `Add a task to ${group.name}…`} value={f.title}
            aria-label={parent ? `New sub-task of ${parent.title}` : `New task in ${group.name}`} onChange={(e) => setF({ ...f, title: e.target.value })} onKeyDown={onKey} />
        </div>
      </td>
      <td className="c-owner">{ms ? <span className="text-muted small">—</span> : <select className="form-select form-select-sm" value={f.assigneeId} aria-label="Who does the new task" onChange={(e) => setF({ ...f, assigneeId: e.target.value })}>
        <option value="">Who?</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</td>
      <td className="c-days">{ms ? <span className="pb-ms-tag">Milestone</span> : <input type="number" min="1" max="1000" className="form-control form-control-sm pb-days" value={f.durationDays} aria-label="Working days for the new task" onChange={(e) => setF({ ...f, durationDays: e.target.value })} onKeyDown={onKey} />}</td>
      <td className="c-after">{parent && !prev ? <span className="small text-muted" title="The first sub-task starts when its task starts">When its task starts</span>
        : <AfterPicker ids={ids} mode={mode} prev={prev} options={waitOptions(flat, null, { newChildOf: parent })} code="" label={parent ? 'What the new sub-task waits for' : 'What the new task waits for'} emptyText={parent ? 'With its task' : 'Project start'} onPick={({ mode: m, ids: x }) => setF({ ...f, mode: m, ids: x })} />}</td>
      <td className="c-date" colSpan={2}><span className="small text-muted">Calculated</span></td>
      {sprintCol && <td className="c-sprint"><span className="small text-muted">Set after adding</span></td>}
      <td className="c-bar" />
      <td className="c-act text-nowrap"><button className="btn btn-sm btn-primary" disabled={busy || !f.title.trim()} onClick={submit}>{busy ? 'Adding…' : 'Add'}</button>
        {parent && <button className="btn btn-sm btn-ghost btn-icon ms-1" title="Done adding sub-tasks" aria-label="Done adding sub-tasks" onClick={onClose}><X size={14} /></button>}</td>
    </tr>
  );
}

function AddStage({ onAdd }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const save = async (e) => { e.preventDefault(); if (!name.trim()) return; if (await onAdd(name.trim())) { setName(''); setOpen(false); } };
  if (!open) return <button className="btn btn-light btn-sm mt-1" onClick={() => setOpen(true)}><Plus size={14} /> Add a stage</button>;
  return (
    <form className="d-flex gap-2 mt-1" style={{ maxWidth: 420 }} onSubmit={save}>
      <input className="form-control form-control-sm" autoFocus placeholder="Stage name, e.g. Training" value={name} aria-label="New stage name" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)} />
      <button className="btn btn-sm btn-primary" disabled={!name.trim()}>Add stage</button>
      <button type="button" className="btn btn-sm btn-light" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}


const shortDate = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '');
const sprintLabel = (s) => `${s.name} · ${shortDate(s.startDate)}–${shortDate(s.endDate)}`;

/** The sprint a task or sub-task is planned in. */
function SprintPick({ value, sprints, disabled, label, onPick }) {
  const cur = sprints.find((s) => s.id === value);
  return (
    <select className={`form-select form-select-sm pb-sprint ${cur ? `on ${cur.status.toLowerCase()}` : ''}`} value={value || ''} disabled={disabled} aria-label={label} title={cur ? sprintLabel(cur) : 'Not in a sprint'}
      onChange={(e) => onPick(e.target.value || null)}>
      <option value="">No sprint</option>
      {sprints.map((s) => <option key={s.id} value={s.id} disabled={s.status === 'COMPLETED' && s.id !== value}>{sprintLabel(s)}{s.status === 'ACTIVE' ? ' (running)' : s.status === 'COMPLETED' ? ' (done)' : ''}</option>)}
    </select>
  );
}

/**
 * Sprints: two-week (or other) time-boxes the manager plans tasks into. Create them for the whole
 * project in one click, fill them from the task dates, then start and complete them one at a time.
 */
/** Sprints of an approved project, shown on the Plan tab: start, finish and plan them. */
export function ProjectSprints() {
  const { project } = useProject();
  const sp = useLoad(() => get(`/projects/${project.id}/sprints`).catch(() => null), [project.id]);
  useLive((e) => e.type === 'work.changed' && e.projectId === project.id, () => sp.reload({ silent: true }), [project.id]);
  if (!sp.data || (!sp.data.canManage && !sp.data.data.length)) return null;
  return <PlanSprints sprints={sp.data.data} info={sp.data} canManage={sp.data.canManage}
    onChanged={() => { sp.reload({ silent: true }); emitLocal({ type: 'work.changed', projectId: project.id, self: true }); }} />;
}

function PlanSprints({ sprints, info, canManage, onChanged }) {
  const { project } = useProject();
  const toast = useToast();
  const [weeks, setWeeks] = useState(2);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [closing, setClosing] = useState(null);
  const [moveTo, setMoveTo] = useState('');
  const base = `/projects/${project.id}/sprints`;
  const run = async (fn, msg) => { setBusy(true); try { const r = await fn(); toast(typeof msg === 'function' ? msg(r) : msg, 'success'); onChanged(); } catch (e) { toast(e.message, 'error'); onChanged(); } finally { setBusy(false); } };
  const today = new Date().toISOString().slice(0, 10);
  const active = sprints.find((s) => s.status === 'ACTIVE');
  const planned = sprints.filter((s) => s.status === 'PLANNED');
  const lastEnd = sprints.map((s) => s.endDate).sort().at(-1);
  const addOne = () => {
    const d = new Date(`${(lastEnd || project.plannedStart)}T00:00:00Z`);
    if (lastEnd) d.setUTCDate(d.getUTCDate() + 1);
    while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
    const start = d.toISOString().slice(0, 10); d.setUTCDate(d.getUTCDate() + weeks * 7 - 3);
    return run(() => post(base, { startDate: start, endDate: d.toISOString().slice(0, 10) }), (r) => `${r.name} added`);
  };
  return (
    <section className="pb-sp-card" aria-label="Sprints">
      <div className="pb-ms-head"><Zap size={16} className="text-primary" /><h3>Sprints</h3>
        <span className="text-muted small">Plan the work in short time-boxes. Pick a sprint for each task in its Sprint column (plan or task list); sub-tasks move with their task.</span></div>
      {sprints.length === 0 ? (
        <div className="pb-sp-empty">
          <div><b>No sprints yet.</b> Create them for the whole project ({fmtDate(project.plannedStart)} → {fmtDate(project.plannedFinish)}) and the tasks are placed in the sprint their start date falls in. You can move any task afterwards.</div>
          {canManage && <div className="d-flex gap-2 align-items-center flex-wrap mt-2">
            <select className="form-select form-select-sm" style={{ width: 'auto' }} value={weeks} onChange={(e) => setWeeks(Number(e.target.value))} aria-label="Sprint length">{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}-week sprints</option>)}</select>
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => run(() => post(`${base}/generate`, { weeks, assign: true }), (r) => `${r.created} sprints created · ${r.assigned} tasks placed`)}><Zap size={14} /> Create sprints for the project</button>
          </div>}
        </div>
      ) : (
        <>
          <div className="pb-sp-grid">{sprints.map((s) => {
            const pct = s.tasks ? Math.round((s.done / s.tasks) * 100) : 0;
            const now = s.status === 'PLANNED' && s.startDate <= today && today <= s.endDate;
            return (
              <div key={s.id} className={`pb-sp ${s.status.toLowerCase()} ${now ? 'now' : ''}`}>
                <div className="d-flex align-items-center gap-2">
                  <b className="truncate">{s.name}</b>
                  <span className={`pill ${s.status === 'ACTIVE' ? 'pill-ok' : s.status === 'COMPLETED' ? 'pill-neutral' : now ? 'pill-warn' : 'pill-sky'}`}>{s.status === 'ACTIVE' ? 'Running' : s.status === 'COMPLETED' ? 'Done' : now ? 'Due to start' : 'Planned'}</span>
                  {canManage && s.status !== 'COMPLETED' && <button className="btn btn-ghost btn-icon btn-sm ms-auto" title="Edit sprint" aria-label={`Edit ${s.name}`} onClick={() => setEditing({ ...s })}><Pencil size={13} /></button>}
                </div>
                <div className="small text-muted">{shortDate(s.startDate)} – {shortDate(s.endDate)}{s.goal ? ` · ${s.goal}` : ''}</div>
                <div className="pb-sp-bar" title={`${s.done} of ${s.tasks} done`}><span style={{ width: `${pct}%` }} /></div>
                <div className="small d-flex justify-content-between"><span>{s.tasks ? `${s.done}/${s.tasks} done` : 'No tasks yet'}</span>{s.hours > 0 && <span className="text-muted">{Math.round(s.hours)}h estimated</span>}</div>
                {canManage && s.status === 'PLANNED' && !active && <button className="btn btn-sm btn-outline-primary mt-1" disabled={busy || !info.planApproved} title={info.planApproved ? '' : 'Sprints start once the plan is approved'}
                  onClick={() => run(() => post(`${base}/${s.id}/start`), `${s.name} started`)}><Play size={13} /> Start sprint</button>}
                {canManage && s.status === 'ACTIVE' && <button className="btn btn-sm btn-primary mt-1" disabled={busy} onClick={() => { setClosing(s); setMoveTo(planned[0]?.id || 'none'); }}><CheckCheck size={13} /> Complete sprint</button>}
              </div>);
          })}</div>
          {canManage && <div className="d-flex gap-2 align-items-center flex-wrap mt-2">
            <button className="btn btn-sm btn-light" disabled={busy} onClick={addOne}><Plus size={14} /> Add a sprint</button>
            {info.unplanned > 0 && <button className="btn btn-sm btn-light" disabled={busy} onClick={() => run(() => post(`${base}/auto-assign`, {}), (r) => (r.assigned ? `${r.assigned} tasks placed by their dates` : 'No task fits a sprint by its dates'))}>
              <Wand2 size={14} /> Place {info.unplanned} task{info.unplanned === 1 ? '' : 's'} without a sprint by their dates</button>}
            {!info.planApproved && <span className="small text-muted">Sprints can start once the director approves the plan.</span>}
          </div>}
        </>
      )}
      {editing && <Modal open onClose={() => setEditing(null)} title={`Edit ${editing.name}`} footer={<>
        {editing.status === 'PLANNED' && <ConfirmButton className="btn btn-outline-danger me-auto" title={`Delete ${editing.name}?`} message="Its tasks go back to “No sprint”." confirmLabel="Delete" onConfirm={() => run(() => del(`${base}/${editing.id}`), `${editing.name} deleted`).then(() => setEditing(null))}>Delete</ConfirmButton>}
        <button className="btn btn-light" onClick={() => setEditing(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={!editing.name.trim() || editing.endDate < editing.startDate} onClick={() => run(() => patch(`${base}/${editing.id}`, { name: editing.name.trim(), goal: editing.goal || null, startDate: editing.startDate, endDate: editing.endDate, version: editing.version }), 'Sprint saved').then(() => setEditing(null))}>Save</button></>}>
        <Field label="Name">{(id) => <input id={id} className="form-control" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />}</Field>
        <Field label="Goal (optional)" hint="What this sprint should deliver">{(id) => <input id={id} className="form-control" value={editing.goal || ''} onChange={(e) => setEditing({ ...editing, goal: e.target.value })} />}</Field>
        <div className="row"><div className="col-6"><Field label="Starts">{(id) => <input id={id} type="date" className="form-control" value={editing.startDate} onChange={(e) => setEditing({ ...editing, startDate: e.target.value })} />}</Field></div>
          <div className="col-6"><Field label="Ends" error={editing.endDate < editing.startDate ? 'Ends before it starts' : undefined}>{(id) => <input id={id} type="date" className="form-control" value={editing.endDate} onChange={(e) => setEditing({ ...editing, endDate: e.target.value })} />}</Field></div></div>
      </Modal>}
      {closing && <Modal open onClose={() => setClosing(null)} title={`Complete ${closing.name}?`} footer={<><button className="btn btn-light" onClick={() => setClosing(null)}>Cancel</button>
        <button className="btn btn-primary" onClick={() => run(() => post(`${base}/${closing.id}/complete`, { moveTo: moveTo || 'none' }), (r) => `${closing.name} completed${r.moved ? ` · ${r.moved} unfinished moved` : ''}`).then(() => setClosing(null))}>Complete sprint</button></>}>
        <p>{closing.done} of {closing.tasks} tasks are done.{closing.tasks - closing.done > 0 ? ' Where should the unfinished ones go?' : ''}</p>
        {closing.tasks - closing.done > 0 && <Field label="Unfinished work goes to">{(id) => <select id={id} className="form-select" value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
          {planned.map((s) => <option key={s.id} value={s.id}>{sprintLabel(s)}</option>)}<option value="none">No sprint (plan it later)</option></select>}</Field>}
      </Modal>}
    </section>
  );
}
