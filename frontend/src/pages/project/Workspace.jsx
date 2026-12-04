import { createContext, useContext, useState } from 'react';
import { useLive } from '../../lib/live.js';
import { ProjectActions } from './Actions.jsx';
import { Link, NavLink, Outlet, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { useEffect, useRef } from 'react';
import { Settings, Globe, Lock, LayoutDashboard, ListChecks, Columns3, Table2, GanttChart, CalendarDays, ClipboardCheck, ChevronDown, FileText, MessagesSquare, ShieldAlert, Users, History, FolderOpen, Rows3, BarChart3 } from 'lucide-react';
import { get } from '../../api/client.js';
import { useLoad } from '../../lib/hooks.js';
import { useAuth, projectCan } from '../../auth/AuthContext.jsx';
import { fmtDate, labelize, projectColor } from '../../lib/format.js';
import { ScheduleChip } from '../../lib/schedule.jsx';
import { ErrorBox, HealthBadge, Loading, Notice, ProjectChip, Avatar, StatusBadge } from '../../components/ui.jsx';
import { WorkItemDrawer } from './WorkItemDrawer.jsx';

const Ctx = createContext(null);
export const useProject = () => useContext(Ctx);

export default function ProjectWorkspace() {
  const { projectId } = useParams();
  const { me, isCustomer } = useAuth();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const { data: p, error, loading, reload } = useLoad(() => get(`/projects/${projectId}`), [projectId]);
  useLive((e) => e.type === 'work.changed' && e.projectId === projectId && !e.self, () => reload({ silent: true }), [projectId]);
  if (loading && !p) return <Loading rows={6} />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  const can = (cap) => projectCan(me, p.role, cap) && (!p.readOnly || ['project.view', 'project.viewInternal', 'register.view', 'export.csv'].includes(cap));
  const people = p.members.filter((m) => m.role !== 'VIEWER');
  const assignable = p.members.filter((m) => ['MANAGER', 'MEMBER'].includes(m.role) && m.active !== false);
  const itemId = params.get('item');
  const openItem = (id) => setParams((prev) => { const n = new URLSearchParams(prev); if (id) n.set('item', id); else n.delete('item'); return n; });
  const base = `/projects/${p.id}`;
  const team = p.members.filter((m) => m.role !== 'CUSTOMER');
  const sc = !isCustomer ? p.schedule : null;
  return (
    <Ctx.Provider value={{ project: p, reload, can, people, assignable, openItem }}>
      <nav className="crumbs no-print" aria-label="Breadcrumb"><Link to="/projects">Projects</Link><span className="sep">/</span><span>{p.name}</span></nav>
      <div className="proj-head no-print" style={{ '--pc': projectColor(p.code) }}>
        <ProjectChip code={p.code} size={32} />
        <h1 className="h-page">{p.name}</h1>
        {p.status !== 'ACTIVE' && <StatusBadge status={p.status} />}
        {sc ? <NavLink to={`${base}/plan`} className="text-decoration-none" title="Automatic: compared with the approved plan"><ScheduleChip status={sc.status} /></NavLink>
          : !isCustomer && p.planApprovedAt === null && p.status !== 'CANCELLED' ? <NavLink to={`${base}/plan`} className="pill pill-neutral text-decoration-none">Plan not approved</NavLink> : isCustomer ? <HealthBadge health={p.health} /> : null}
        <div className="ms-auto d-flex align-items-center gap-2">
          <div className="avatar-stack d-none d-md-inline-flex" aria-label={`${team.length} team members`}>{team.slice(0, 5).map((m) => <Avatar key={m.id} name={m.name} title={`${m.name} (${labelize(m.role)})`} />)}{team.length > 5 && <span className="avatar avatar-empty">+{team.length - 5}</span>}</div>
          {!isCustomer && (can('project.edit') || can('project.financials')) && <NavLink to={`${base}/settings`} className="btn btn-light btn-icon" aria-label="Project settings" title="Project settings"><Settings size={16} /></NavLink>}
          {!isCustomer && <ProjectActions project={p} can={can} reload={reload} />}
        </div>
      </div>
      <div className="proj-head no-print" style={{ marginTop: '-0.35rem' }}>
        <div className="meta">
          <span>{p.customerName || 'Internal project'}</span>
          {sc ? <span>Planned end {fmtDate(sc.originalFinish)}{sc.status !== 'COMPLETED' && sc.finishVariance ? <span className={sc.finishVariance > 0 ? 'text-danger fw-semibold' : 'text-primary fw-semibold'}> · expected {fmtDate(sc.forecastFinish)}</span> : null}</span> : <span>Due {fmtDate(p.plannedFinish)}</span>}
          <span className="d-inline-flex align-items-center gap-2">Progress <span className="meter" style={{ width: 90, display: 'inline-block' }}><span style={{ width: `${p.progress || 0}%` }} /></span><strong>{p.progress == null ? '—' : `${Math.round(p.progress)}%`}</strong></span>
          {!isCustomer && p.customerName && (p.customerVisible ? <span className="d-inline-flex gap-1 align-items-center"><Globe size={13} /> Client can follow</span> : <span className="d-inline-flex gap-1 align-items-center"><Lock size={13} /> Hidden from client</span>)}
        </div>
      </div>
      <ProjectTabs base={base} p={p} can={can} isCustomer={isCustomer} />
      {p.readOnly && <Notice tone="warn">This project is {labelize(p.status).toLowerCase()}. You can look around but not make changes.</Notice>}
      {lockedHere(p, isCustomer, location.pathname.slice(base.length + 1).split('/')[0]) ? <LockedUntilApproved project={p} can={can} /> : <Outlet />}
      <WorkItemDrawer itemId={itemId} onClose={() => openItem(null)} />
    </Ctx.Provider>
  );
}

// Task views live under one "Tasks" tab with a view switcher.
export const TASK_VIEWS = [['list', 'List', Table2], ['timeline', 'Timeline', GanttChart], ['board', 'Board', Columns3], ['calendar', 'Calendar', CalendarDays]];
/** Until the director approves the plan, only the set-up parts of a project are open. */
export const planLocked = (p, isCustomer) => !isCustomer && !p.planApprovedAt && !['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(p.status);
/** After approval the task views stay closed until the project manager creates the sprints. */
export const sprintsLocked = (p, isCustomer) => !isCustomer && Boolean(p.planApprovedAt) && !p.sprintCount && !['COMPLETED', 'CANCELLED', 'ARCHIVED'].includes(p.status);
const LOCKED = new Set(['list', 'timeline', 'board', 'calendar', 'tasks', 'report']);
const SPRINT_LOCKED = new Set(['list', 'timeline', 'board', 'calendar', 'tasks']);
const lockedHere = (p, isCustomer, sub) => (planLocked(p, isCustomer) && LOCKED.has(sub)) || (sprintsLocked(p, isCustomer) && SPRINT_LOCKED.has(sub));

/** Project navigation: the main views as tabs, the rest under "More". */
function ProjectTabs({ base, p, can, isCustomer }) {
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => { setOpen(false); }, [loc.pathname]);
  useEffect(() => {
    if (!open) return undefined;
    const off = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [open]);
  // reports are for project managers, directors and administrators — not for team members (employees)
  const { role } = useAuth();
  const staffReports = ['ADMIN', 'MANAGER'].includes(role);
  const locked = planLocked(p, isCustomer);
  const sLocked = sprintsLocked(p, isCustomer);
  const path = (to) => (to ? `${base}/${to}` : base);
  const sub = loc.pathname.slice(base.length + 1).split('/')[0];
  const inTasks = TASK_VIEWS.some(([k]) => k === sub) || sub === 'tasks';
  const main = isCustomer
    ? [['', 'Summary', LayoutDashboard], ['tasks', 'Tasks', Rows3], ['calendar', 'Calendar', CalendarDays], ['approvals', 'Approvals', ClipboardCheck], ['updates', 'Updates', MessagesSquare], ['files', 'Files', FolderOpen]]
    : [['', 'Summary', LayoutDashboard], ['plan', p.planApprovedAt ? 'Plan vs original' : 'Plan (not approved)', ListChecks], ['list', 'Tasks', Rows3], ['approvals', 'Approvals', ClipboardCheck], ...(staffReports ? [['reports', 'Reports', BarChart3]] : [])];
  const more = isCustomer ? [] : [['files', 'Files', FolderOpen], ['updates', 'Updates', MessagesSquare], ...(can('register.view') ? [['risks', 'Risks & issues', ShieldAlert]] : []),
    ['team', `Team (${p.members.filter((m) => m.role !== 'CUSTOMER').length})`, Users], ['activity', 'Activity', History], ...(staffReports ? [['report', 'One-page status report', FileText]] : [])];
  const inMore = more.find(([to]) => to && loc.pathname.startsWith(path(to)));
  const lockTip = sLocked ? 'Opens once the project manager creates the sprints' : 'Opens once the project director approves the plan';
  const isLockedTab = (to) => (locked && LOCKED.has(to)) || (sLocked && SPRINT_LOCKED.has(to));
  return (
    <>
      <nav className="proj-tabs tabs no-print" aria-label="Project sections">
        {main.map(([to, label, Icon]) => {
          if (isLockedTab(to)) return <span key={to} className="tab-locked" title={lockTip} aria-disabled="true"><Icon size={16} aria-hidden="true" />{label}<Lock size={12} className="ms-1" aria-label={lockTip} /></span>;
          const active = !isCustomer && to === 'list' ? inTasks : undefined;
          return <NavLink key={to} to={path(to)} end={!to} className={active === undefined ? undefined : () => (active ? 'active' : '')}><Icon size={16} aria-hidden="true" />{label}</NavLink>;
        })}
        {more.length > 0 && <span className="more-wrap" ref={ref}>
          <button type="button" className={inMore ? 'active' : ''} aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)} style={inMore ? { color: 'var(--brand)', borderBottomColor: 'var(--brand)' } : undefined}>
            {inMore ? inMore[1] : 'More'}<ChevronDown size={14} /></button>
          {open && <div className="menu-pop" role="menu" style={{ position: 'fixed', marginTop: 4 }}>{more.map(([to, label, Icon]) => (isLockedTab(to)
            ? <span key={to} role="menuitem" aria-disabled="true" className="menu-locked" title={lockTip}><Icon size={16} />{label}<Lock size={12} className="ms-auto" /></span>
            : <Link key={to} role="menuitem" to={path(to)}><Icon size={16} />{label}</Link>))}</div>}
        </span>}
      </nav>
      {!isCustomer && inTasks && !locked && !sLocked && <nav className="task-views no-print" aria-label="Task views">
        {TASK_VIEWS.map(([k, label, Icon]) => <NavLink key={k} to={path(k)} className={({ isActive }) => (isActive || (k === 'list' && sub === 'tasks') ? 'on' : '')}><Icon size={15} aria-hidden="true" />{label}</NavLink>)}
      </nav>}
    </>
  );
}

/** Shown instead of a task view until work can start: the plan must be approved, then the sprints created. */
export function LockedUntilApproved({ project, can }) {
  if (project.planApprovedAt) {
    const manages = can?.('sprint.manage');
    return (
      <div className="locked-panel">
        <div className="ic"><Lock size={22} /></div>
        <h2>Opens once the sprints are created</h2>
        <p>The plan is approved. Task lists, the board, time logging and progress updates start when the project manager creates the sprints for this project.</p>
        {manages ? <Link className="btn btn-primary" to={`/projects/${project.id}/plan#sprints`}>Create the sprints</Link>
          : <p className="small text-muted mb-0">Ask your project manager to create them.</p>}
      </div>
    );
  }
  return (
    <div className="locked-panel">
      <div className="ic"><Lock size={22} /></div>
      <h2>Opens once the plan is approved</h2>
      <p>Task lists, the board, time logging and progress updates start when the project director approves the plan and the project manager creates the sprints.
        {project.planSubmittedAt ? ' The plan has been sent for approval.' : ' Build the plan and send it to the director first.'}</p>
      <Link className="btn btn-primary" to={`/projects/${project.id}/plan`}>Go to the plan</Link>
    </div>
  );
}
