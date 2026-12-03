import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { get, post } from '../api/client.js';
import { useLoad } from '../lib/hooks.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { addDaysISO, fmtHours, fmtRelative, mondayOf, todayISO, labelize } from '../lib/format.js';
import { Card, Empty, ErrorBox, Loading, Notice, PageHeader, Pagination, Pill, Avatar, ProjectChip } from '../components/ui.jsx';
import { Search, Building2, Mail, Phone, Clock, Users } from 'lucide-react';
import { BarChart, PALETTE } from '../components/BarChart.jsx';

export function Workload() {
  const [from, setFrom] = useState(mondayOf(todayISO()));
  const [to, setTo] = useState(addDaysISO(mondayOf(todayISO()), 13));
  const { data, error, loading } = useLoad(() => get('/workload', { from, to }), [from, to]);
  return (
    <>
      <PageHeader title="Workload & capacity" sub={data?.method} />
      <div className="filters"><label className="small fw-semibold" htmlFor="wf">From</label><input id="wf" type="date" className="form-control form-control-sm" value={from} onChange={(e) => setFrom(e.target.value)} />
        <label className="small fw-semibold" htmlFor="wt">To</label><input id="wt" type="date" className="form-control form-control-sm" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></div>
      <ErrorBox error={error} />
      {loading && !data ? <Loading /> : data && <>
        <Card title="Planned vs capacity" className="mb-3">{data.data.length ? <BarChart horizontal height={Math.max(220, data.data.length * 40)} label="Planned hours against capacity per person" axisTitle="Hours" labels={data.data.map((w) => w.name)} series={[{ name: 'Capacity', data: data.data.map((w) => w.capacityHours), color: PALETTE.pale }, { name: 'Planned (remaining estimate)', data: data.data.map((w) => w.plannedHours), colors: data.data.map((w) => (w.state === 'OVER' ? PALETTE.risk : PALETTE.steel)) }, { name: 'Logged', data: data.data.map((w) => w.loggedHours), color: PALETTE.ok }]} /> : <Empty title="No people" />}</Card>
        <div className="card"><table className="table"><thead><tr><th>Person</th><th className="text-end">Capacity</th><th className="text-end">Planned</th><th className="text-end">Utilization</th><th className="text-end">Logged</th><th>Unestimated</th></tr></thead>
          <tbody>{data.data.map((w) => <tr key={w.userId}><td><div className="fw-medium">{w.name}</div><div className="small text-muted">{w.title}</div></td><td className="text-end">{fmtHours(w.capacityHours)}</td><td className="text-end">{fmtHours(w.plannedHours)}</td>
            <td className="text-end"><Pill tone={w.state === 'OVER' ? 'risk' : w.state === 'FULL' ? 'warn' : w.state === 'IDLE' ? 'outline' : 'ok'}>{Number.isFinite(w.pct) ? `${w.pct}%` : 'No capacity'}</Pill></td><td className="text-end">{fmtHours(w.loggedHours)}</td>
            <td className="small">{w.unestimatedTasks ? `${w.unestimatedTasks} task(s) without estimates — not counted` : ''}</td></tr>)}</tbody></table></div>
      </>}
    </>
  );
}

const ROLE = { ADMIN: ['Administrator', 'violet'], MANAGER: ['Manager', 'blue'], EMPLOYEE: ['Team member', 'green'], CUSTOMER: ['Client', 'amber'] };

/** The organisation's people: internal staff as cards, teams, and client contacts by company. */
export function People() {
  const { role, user } = useAuth();
  const [tab, setTab] = useState('people');
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [who, setWho] = useState('');
  const { data, error, loading } = useLoad(async () => {
    // everyone, page by page (200 at a time)
    const first = await get('/org/members', { pageSize: 200, page: 1 });
    const rest = await Promise.all([...Array(Math.max(0, (first.meta?.pages || 1) - 1))].map((_, i) => get('/org/members', { pageSize: 200, page: i + 2 })));
    return { data: [first, ...rest].flatMap((x) => x.data) };
  }, []);
  const teams = useLoad(() => get('/org/teams'), []);
  const all = (data?.data || []).filter((m) => m.status !== 'DISABLED');
  const staff = all.filter((m) => m.role !== 'CUSTOMER');
  const clients = all.filter((m) => m.role === 'CUSTOMER');
  const depts = [...new Set(staff.map((m) => m.department).filter(Boolean))].sort();
  const match = (m) => !q || `${m.name} ${m.email} ${m.title || ''} ${m.department || ''} ${(m.skills || []).join(' ')}`.toLowerCase().includes(q.toLowerCase());
  const people = staff.filter((m) => match(m) && (!dept || m.department === dept) && (!who || m.role === who));
  const companies = [...new Map(clients.filter(match).map((m) => [m.customerCompany?.id || 'none', m.customerCompany?.name || 'No company'])).entries()].sort((x, y) => x[1].localeCompare(y[1]));
  const TABS = [['people', 'People', staff.length], ['teams', 'Teams', teams.data?.data.length ?? 0], ['clients', 'Client contacts', clients.length]];
  return (
    <>
      <div className="page-header">
        <div><h1 className="h-page">Teams</h1><div className="sub">Who is who: designations, departments, skills and what everyone is working on.</div></div>
        {role === 'ADMIN' && <Link to="/settings/users" className="btn btn-primary">Manage users</Link>}
      </div>
      <div className="tm-stats">
        <div><b>{staff.length}</b><span>People</span></div>
        <div><b>{depts.length}</b><span>Departments</span></div>
        <div><b>{teams.data?.data.length ?? '—'}</b><span>Teams</span></div>
        <div><b>{new Set(clients.map((m) => m.customerCompany?.id)).size}</b><span>Client companies</span></div>
      </div>
      <div className="kb">
        <div className="qd-tabs" role="tablist">{TABS.map(([k, label, n]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}<span>{n}</span></button>)}</div>
        {tab !== 'teams' && <div className="qd-filters">
          <div className="search-in"><Search size={15} /><input className="form-control form-control-sm" placeholder={tab === 'clients' ? 'Search contacts or companies' : 'Search name, skill, designation…'} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" /></div>
          {tab === 'people' && <><select className="form-select form-select-sm" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department"><option value="">All departments</option>{depts.map((d) => <option key={d} value={d}>{d}</option>)}</select>
            <select className="form-select form-select-sm" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Access"><option value="">Any access</option>{['ADMIN', 'MANAGER', 'EMPLOYEE'].map((r) => <option key={r} value={r}>{ROLE[r][0]}</option>)}</select></>}
          <span className="ms-auto small text-muted">{tab === 'people' ? `${people.length} of ${staff.length}` : `${clients.filter(match).length} contacts`}</span>
        </div>}
        <ErrorBox error={error || teams.error} />
        {loading && !data ? <div className="p-3"><Loading rows={6} /></div> : tab === 'people' ? (
          people.length === 0 ? <div className="qd-empty"><b>No one matches</b><span>Try another search or department.</span></div> : (
            <div className="tm-grid">{people.map((m) => (
              <article key={m.userId} className="tm-card">
                <div className="tm-top"><Avatar lg name={m.name} /><div className="min-w-0 flex-grow-1"><div className="tm-name truncate">{m.name}{m.userId === user?.id && <span className="tm-you">You</span>}</div><div className="tm-title truncate">{m.title || 'No designation'}</div></div>
                  <span className={`tm-role r-${ROLE[m.role][1]}`}>{m.projectDirector ? 'Director' : ROLE[m.role][0]}</span></div>
                <dl className="tm-facts">
                  <div><dt><Building2 size={13} /></dt><dd className="truncate">{m.department || <span className="text-muted">No department</span>}{m.teams.length > 0 && <span className="text-muted"> · {m.teams.map((t) => t.name).join(', ')}</span>}</dd></div>
                  <div><dt><Mail size={13} /></dt><dd className="truncate"><a href={`mailto:${m.email}`}>{m.email}</a></dd></div>
                  {m.phone && <div><dt><Phone size={13} /></dt><dd>{m.phone}</dd></div>}
                  <div><dt><Clock size={13} /></dt><dd>{m.weeklyCapacityHours} h a week</dd></div>
                </dl>
                {m.skills.length > 0 && <div className="tm-skills">{m.skills.slice(0, 6).map((x) => <span key={x}>{x}</span>)}{m.skills.length > 6 && <span>+{m.skills.length - 6}</span>}</div>}
                <div className="tm-projects"><div className="tm-ph">{m.activeProjects ? `${m.activeProjects} active project${m.activeProjects === 1 ? '' : 's'}` : 'Not on a project'}</div>
                  {(m.projects || []).slice(0, 4).map((p) => <Link key={p.id} to={`/projects/${p.id}`} className="tm-proj" title={p.name}><ProjectChip code={p.code} size={16} /><span className="truncate">{p.name}</span>{p.role !== 'MEMBER' && <small>{p.role === 'MANAGER' ? 'PM' : labelize(p.role)}</small>}</Link>)}
                  {(m.projects || []).length > 4 && <span className="small text-muted">+{m.projects.length - 4} more</span>}</div>
              </article>))}</div>)
        ) : tab === 'teams' ? (
          !teams.data?.data.length ? <div className="qd-empty"><b>No teams yet</b><span>{role === 'ADMIN' ? 'Create teams in Settings › Users & roles.' : 'Your administrator can group people into teams.'}</span></div> : (
            <div className="tm-grid">{teams.data.data.map((t) => (
              <article key={t.id} className="tm-card">
                <div className="tm-top"><span className="tm-team-ic"><Users size={20} /></span><div className="min-w-0"><div className="tm-name">{t.name}</div><div className="tm-title">{t.members.length} member{t.members.length === 1 ? '' : 's'}</div></div></div>
                <ul className="tm-members">{t.members.map((m) => { const p = staff.find((x) => x.userId === m.id); return <li key={m.id}><Avatar sm name={m.name} /><span className="min-w-0"><b className="truncate d-block">{m.name}</b><small className="truncate d-block">{p?.title || ''}</small></span></li>; })}</ul>
              </article>))}</div>)
        ) : (
          companies.length === 0 ? <div className="qd-empty"><b>No client contacts</b></div> : (
            <div className="tm-clients">{companies.map(([id, name]) => (
              <section key={id}><h3><Building2 size={15} /> {name}</h3>
                <ul>{clients.filter((m) => (m.customerCompany?.id || 'none') === id && match(m)).map((m) => <li key={m.userId}><Avatar sm name={m.name} /><span className="min-w-0"><b>{m.name}</b><small>{m.title || 'Client contact'}</small></span><a href={`mailto:${m.email}`} className="small">{m.email}</a></li>)}</ul></section>))}</div>)
        )}
      </div>
    </>
  );
}

export function NotificationsPage() {
  const [page, setPage] = useState(1);
  const [unread, setUnread] = useState(false);
  const nav = useNavigate();
  const { data, error, loading, reload } = useLoad(() => get('/notifications', { page, unread: unread ? 'true' : undefined }), [page, unread]);
  return (
    <>
      <PageHeader title="Notifications" actions={<button className="btn btn-light" onClick={async () => { await post('/notifications/read-all'); reload(); }}>Mark all read</button>} />
      <Notice tone="warn">Email delivery is not configured for this installation. Notifications are stored and shown in the app only.</Notice>
      <div className="form-check my-3"><input className="form-check-input" type="checkbox" id="un" checked={unread} onChange={(e) => { setUnread(e.target.checked); setPage(1); }} /><label className="form-check-label" htmlFor="un">Unread only</label></div>
      <ErrorBox error={error} />
      <div className="card">{loading && !data ? <div className="p-3"><Loading /></div> : data?.data.length === 0 ? <Empty title="No notifications" /> : <ul className="list-plain px-3">{data.data.map((n) => (
        <li key={n.id}><span className={`dot ${n.readAt ? '' : 'dot-GREEN'}`} style={{ background: n.readAt ? 'var(--slate-200)' : 'var(--steel-500)' }} />
          <button className="btn btn-link p-0 text-start flex-grow-1 text-body" onClick={async () => { if (!n.readAt) await post(`/notifications/${n.id}/read`); if (n.link) nav(n.link.replace(/\/work\/([0-9a-f-]{36})$/, '/work?item=$1')); else reload(); }}>
            <div className={n.readAt ? '' : 'fw-semibold'}>{n.title}</div>{n.body && <div className="small text-muted">{n.body}</div>}</button><span className="small text-muted text-nowrap">{fmtRelative(n.createdAt)}</span></li>))}</ul>}
        <Pagination meta={data?.meta} onPage={setPage} /></div>
    </>
  );
}
