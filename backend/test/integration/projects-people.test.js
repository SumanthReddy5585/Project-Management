// People administration and project-management additions: admin-created users with designation,
// forced first password change, project team roles at creation, duplicate, save-as-template, burn-up.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { resetDb, startServer, makeOrg, login, expectStatus, prisma } from './helpers.js';
import { ApiClient } from '../../scripts/api-client.js';

let srv, base, A, admin, created, pm, dev, project;
// Dates are counted from the next Wednesday (today when it is one), so expectations never land on a weekend
// that the scheduler would move to Monday, whatever day the tests run. The clock is set to that Wednesday
// (a project cannot start in the future, so "today" has to be the base date).
const BASE = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + ((3 - d.getUTCDay() + 7) % 7)); d.setUTCHours(10, 0, 0, 0); return d; })();
vi.useFakeTimers({ toFake: ['Date'], now: BASE });
const plus = (n) => { const d = new Date(BASE); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const today = plus(0);
/** Approve a plan directly; with sprints the team can start work right away (work starts once both exist). */
const approve = async (id, withSprints = true) => {
  const p = await prisma.project.update({ where: { id }, data: { planApprovedAt: new Date() } });
  if (withSprints && !(await prisma.sprint.count({ where: { projectId: id } }))) {
    await prisma.sprint.create({ data: { projectId: id, number: 1, name: 'Sprint 1', startDate: p.plannedStart, endDate: p.plannedFinish ?? p.plannedStart } });
  }
  return p;
};

beforeAll(async () => {
  await resetDb();
  ({ server: srv, base } = await startServer());
  A = await makeOrg('People Org', 'ppl');
  admin = await login(base, A.adminEmail);
});
afterAll(async () => { srv?.close(); await prisma.$disconnect(); });

describe('users with designation', () => {
  it('admin adds a user directly; temporary password is returned once and must be changed', async () => {
    created = await admin.post('/api/org/members', { name: 'Paula PM', email: 'Paula@ppl.test', title: 'Project Manager', department: 'PMO', role: 'MANAGER', employeeId: 'E-7' });
    expect(created.temporaryPassword).toMatch(/^O2-/);
    const list = await admin.get('/api/org/members?q=paula');
    expect(list.data[0]).toMatchObject({ title: 'Project Manager', department: 'PMO', employeeId: 'E-7', mustChangePassword: true });
    pm = new ApiClient(base);
    const me = await pm.login('paula@ppl.test', created.temporaryPassword);
    expect(me.mustChangePassword).toBe(true);
    await expectStatus(pm.post('/api/auth/password/change', { currentPassword: 'wrong', newPassword: 'Brand-new-pass-9' }), 400);
    await pm.post('/api/auth/password/change', { currentPassword: created.temporaryPassword, newPassword: 'Brand-new-pass-9' });
    expect((await pm.get('/api/auth/me')).mustChangePassword).toBe(false);
    await expectStatus(new ApiClient(base).login('paula@ppl.test', created.temporaryPassword), 401);
  });
  it('rejects duplicates, enforces admin-only and supports a fresh temporary password', async () => {
    await expectStatus(admin.post('/api/org/members', { name: 'Again', email: 'paula@ppl.test', role: 'EMPLOYEE' }), 409);
    await expectStatus(pm.post('/api/org/members', { name: 'X', email: 'x@ppl.test', role: 'EMPLOYEE' }), 403);
    const d = await admin.post('/api/org/members', { name: 'Dev Dee', email: 'dee@ppl.test', title: 'Developer', department: 'Engineering', role: 'EMPLOYEE' });
    const r = await admin.post(`/api/org/members/${d.userId}/temp-password`);
    expect(r.temporaryPassword).not.toBe(d.temporaryPassword);
    dev = new ApiClient(base); await dev.login('dee@ppl.test', r.temporaryPassword); dev.userId = d.userId;
    await dev.post('/api/auth/password/change', { currentPassword: r.temporaryPassword, newPassword: 'Dee-password-22' });
    await admin.patch(`/api/org/members/${d.userId}`, { title: 'Senior Developer', department: 'Platform', phone: '+1 555' });
    expect((await admin.get('/api/org/members?q=dee')).data[0]).toMatchObject({ title: 'Senior Developer', department: 'Platform', phone: '+1 555' });
  });
});

describe('projects', () => {
  it('creates a project with a chosen team, roles and allocation', async () => {
    const me = await pm.get('/api/auth/me');
    project = await pm.post('/api/projects', { name: 'Apollo', code: 'APL', managerId: me.user.id, plannedStart: plus(0), plannedFinish: plus(60), status: 'ACTIVE',
      team: [{ userId: dev.userId, role: 'MEMBER', allocationPct: 50 }] });
    const d = await pm.get(`/api/projects/${project.id}`);
    const devRow = d.members.find((m) => m.id === dev.userId);
    expect(devRow).toMatchObject({ role: 'MEMBER', allocationPct: 50, title: 'Senior Developer', department: 'Platform' });
    const list = await pm.get('/api/projects');
    expect(list.data[0]).toMatchObject({ teamSize: 2, counts: expect.objectContaining({ open: expect.any(Number) }) });
  });
  it('duplicates the plan to a new start date and saves it as a template', async () => {
    const t = await pm.post(`/api/projects/${project.id}/work-items`, { type: 'TASK', title: 'Build API', plannedStart: plus(2), plannedFinish: plus(6), assigneeId: dev.userId, estimateHours: 8 });
    await expectStatus(pm.post(`/api/projects/${project.id}/clone`, { name: 'Apollo 2', code: 'APL2', plannedStart: plus(14), includeTeam: true }), 400); // no future start
    const copy = await pm.post(`/api/projects/${project.id}/clone`, { name: 'Apollo 2', code: 'APL2', plannedStart: plus(-14), includeTeam: true });
    const items = await pm.get(`/api/projects/${copy.id}/work-items?all=true`);
    const built = items.data.find((i) => i.title === 'Build API');
    expect(built.plannedStart).toBe(plus(-12));
    expect(built.assigneeId).toBeNull();
    const cd = await pm.get(`/api/projects/${copy.id}`);
    expect(cd.status).toBe('DRAFT');
    expect(cd.members.some((m) => m.id === dev.userId)).toBe(true);
    await expectStatus(pm.post(`/api/projects/${project.id}/clone`, { name: 'Dup', code: 'APL2', plannedStart: today }), 409);
    await expectStatus(dev.post(`/api/projects/${project.id}/clone`, { name: 'Mine', code: 'MINE', plannedStart: today }), 403);
    const tpl = await pm.post(`/api/projects/${project.id}/save-as-template`, { name: 'Apollo plan' });
    const tpls = await pm.get('/api/org/templates');
    expect(tpls.data.find((x) => x.id === tpl.id).phases.length).toBeGreaterThan(0);
    void t;
  });
  it('reports a burn-up series with effort figures for the team', async () => {
    const b = await pm.get(`/api/projects/${project.id}/burnup`);
    expect(b.series.length).toBeGreaterThan(0);
    expect(b.total).toBeGreaterThan(0);
    expect(b.hours).toMatchObject({ estimate: 8, logged: 0 });
  });
});

describe('planning tools', () => {
  it('imports tasks from CSV rows with a dry-run preview, parents, assignees and validation', async () => {
    const rows = [
      { title: 'Payments', type: 'Module' },
      { title: 'Card API', type: 'Task', parent: 'Payments', assignee: 'dee@ppl.test', start: plus(3), due: plus(7), estimate: '16h', priority: 'High', status: 'In progress' },
      { title: 'Card tests', type: 'Subtask', parent: 'Card API', due: plus(7), estimate: '4' },
      { title: 'Go live', type: 'Milestone', due: plus(10) },
      { title: '', type: 'Task' },
      { title: 'Bad dates', start: plus(5), due: plus(2) },
      { title: 'Stranger', assignee: 'nobody@else.test', priority: 'whenever' },
    ];
    const dry = await pm.post(`/api/projects/${project.id}/work-items/import`, { rows, dryRun: true });
    expect(dry.summary).toMatchObject({ total: 7, valid: 5, invalid: 2 });
    expect(dry.rows[6].warnings.length).toBe(2);
    expect(dry.rows[1]).toMatchObject({ assigneeName: 'Dev Dee', estimateHours: 16, priority: 'HIGH', status: 'IN_PROGRESS' });
    const before = (await pm.get(`/api/projects/${project.id}/work-items?all=true`)).data.length;
    expect((await pm.get(`/api/projects/${project.id}/work-items?all=true`)).data.length).toBe(before); // dry run saves nothing
    const done = await pm.post(`/api/projects/${project.id}/work-items/import`, { rows, dryRun: false });
    expect(done.created).toBe(5);
    const items = (await pm.get(`/api/projects/${project.id}/work-items?all=true`)).data;
    const mod = items.find((i) => i.title === 'Payments'); const api = items.find((i) => i.title === 'Card API'); const sub = items.find((i) => i.title === 'Card tests');
    expect(api.parentId).toBe(mod.id); expect(sub.parentId).toBe(api.id); expect(api.assigneeId).toBe(dev.userId);
    expect(items.find((i) => i.title === 'Go live')).toMatchObject({ type: 'MILESTONE', plannedStart: plus(10), plannedFinish: plus(10) });
    await expectStatus(dev.post(`/api/projects/${project.id}/work-items/import`, { rows, dryRun: true }), 403);
  });
  it('returns logged hours per task and a weekly resource plan', async () => {
    const items = (await pm.get(`/api/projects/${project.id}/work-items?all=true`)).data;
    const api = items.find((i) => i.title === 'Card API');
    await expectStatus(dev.post('/api/time/entries', { projectId: project.id, workItemId: api.id, date: today, hours: 3 }), 400); // plan not approved yet
    await approve(project.id);
    await dev.post('/api/time/entries', { projectId: project.id, workItemId: api.id, date: today, hours: 3 });
    const again = (await pm.get(`/api/projects/${project.id}/work-items?all=true`)).data.find((i) => i.id === api.id);
    expect(again.loggedHours).toBe(3);
    const plan = await pm.get(`/api/workload/weeks?weeks=4&projectId=${project.id}`);
    expect(plan.weeks.length).toBe(4);
    const row = plan.data.find((p) => p.userId === dev.userId);
    expect(row.weeks.length).toBe(4);
    expect(row.totals.planned).toBeGreaterThan(0);
    expect(row.tasks.some((t) => t.id === api.id)).toBe(true);
    await expectStatus(dev.get('/api/workload/weeks'), 403);
  });
  it('links tasks and refuses dependency cycles', async () => {
    const items = (await pm.get(`/api/projects/${project.id}/work-items?all=true`)).data;
    const api = items.find((i) => i.title === 'Card API'); const live = items.find((i) => i.title === 'Go live');
    const d = await pm.post(`/api/projects/${project.id}/dependencies`, { predecessorId: api.id, successorId: live.id, type: 'FS' });
    await expectStatus(pm.post(`/api/projects/${project.id}/dependencies`, { predecessorId: live.id, successorId: api.id, type: 'FS' }), 400);
    const deps = await pm.get(`/api/projects/${project.id}/dependencies`);
    expect(deps.data.some((x) => x.id === d.id)).toBe(true);
  });
});

describe('original plan: the manager builds it, the director approves and locks it', () => {
  let P; let dir;
  const dina = (d) => d.userId;
  it('creates a project director who is not the project manager', async () => {
    const d = await admin.post('/api/org/members', { name: 'Dina Director', email: 'dina@ppl.test', title: 'Delivery Director', role: 'MANAGER', projectDirector: true });
    expect((await admin.get('/api/org/members?q=dina')).data[0]).toMatchObject({ projectDirector: true, projectManager: false });
    expect((await admin.get('/api/org/members?q=paula')).data[0]).toMatchObject({ projectDirector: false, projectManager: true });
    dir = new ApiClient(base); await dir.login('dina@ppl.test', d.temporaryPassword); dir.userId = d.userId;
    await dir.post('/api/auth/password/change', { currentPassword: d.temporaryPassword, newPassword: 'Dina-password-33' });
    const me = await pm.get('/api/auth/me');
    await expectStatus(pm.post('/api/projects', { name: 'Same', code: 'SME', managerId: me.user.id, directorId: me.user.id, plannedStart: today, plannedFinish: plus(10) }), 400);
    await expectStatus(pm.post('/api/projects', { name: 'Dev dir', code: 'DVD', managerId: me.user.id, directorId: dev.userId, plannedStart: today, plannedFinish: plus(10) }), 400);
    // only designated directors can direct, and a director is not offered as a project manager
    const notDir = await expectStatus(admin.post('/api/projects', { name: 'PM dir', code: 'PMD', managerId: dina(d), directorId: me.user.id, plannedStart: today, plannedFinish: plus(10) }), 400);
    expect(notDir.error.message).toMatch(/project director/i);
    const e2 = await expectStatus(admin.post('/api/projects', { name: 'PM dir', code: 'PMD', managerId: A.adminId, directorId: me.user.id, plannedStart: today, plannedFinish: plus(10) }), 400);
    expect(e2.error.message).toMatch(/not a project director/i);
    await expectStatus(pm.post('/api/projects', { name: 'Later', code: 'LTR', managerId: me.user.id, directorId: d.userId, plannedStart: plus(1), plannedFinish: plus(10) }), 400); // no future start
  });
  it('refuses an empty or undated plan, goes through submit / send back / approve, and locks it', async () => {
    const me = await pm.get('/api/auth/me');
    P = await pm.post('/api/projects', { name: 'Orion', code: 'ORN', managerId: me.user.id, directorId: dir.userId, plannedStart: today, plannedFinish: plus(40), team: [{ userId: dev.userId, role: 'MEMBER' }] });
    expect(P.directorId).toBe(dir.userId);
    const det = await dir.get(`/api/projects/${P.id}`);
    expect(det.role).toBe('DIRECTOR');
    expect(det.members.find((m) => m.id === dir.userId).role).toBe('DIRECTOR');
    let plan = await pm.get(`/api/projects/${P.id}/plan`);
    expect(plan).toMatchObject({ approved: false, submitted: false, canSubmit: true, canApprove: false, director: { id: dir.userId } });
    expect(plan.readiness.ready).toBe(false);
    await expectStatus(pm.post(`/api/projects/${P.id}/plan/submit`, {}), 400);
    await pm.post(`/api/projects/${P.id}/work-items`, { type: 'TASK', title: 'Design', plannedStart: plus(1), plannedFinish: plus(5), assigneeId: dev.userId, estimateHours: 16 });
    const undated = await pm.post(`/api/projects/${P.id}/work-items`, { type: 'TASK', title: 'Build' });
    await expectStatus(pm.post(`/api/projects/${P.id}/plan/submit`, {}), 400);
    await pm.patch(`/api/projects/${P.id}/work-items/${undated.id}`, { plannedStart: plus(6), plannedFinish: plus(12), estimateHours: 24, version: undated.version });
    // only the manager sends, only the director decides, and nothing is approved before it is sent
    await expectStatus(dev.post(`/api/projects/${P.id}/plan/submit`, {}), 403);
    await expectStatus(dir.post(`/api/projects/${P.id}/plan/submit`, {}), 403);
    await expectStatus(dir.post(`/api/projects/${P.id}/plan/approve`, {}), 409);
    await pm.post(`/api/projects/${P.id}/plan/submit`, { note: 'Ready for sign-off' });
    await expectStatus(pm.post(`/api/projects/${P.id}/plan/submit`, {}), 409);
    await expectStatus(pm.post(`/api/projects/${P.id}/plan/approve`, {}), 403);
    await expectStatus(dev.post(`/api/projects/${P.id}/plan/approve`, {}), 403);
    plan = await dir.get(`/api/projects/${P.id}/plan`);
    expect(plan).toMatchObject({ submitted: true, canApprove: true, submittedBy: { id: me.user.id } });
    expect((await dir.get('/api/dashboard')).approvals.some((x) => x.kind === 'PLAN' && x.projectId === P.id)).toBe(true);
    // sent back with a note
    await expectStatus(dir.post(`/api/projects/${P.id}/plan/return`, {}), 422);
    await dir.post(`/api/projects/${P.id}/plan/return`, { note: 'Add a QA task' });
    plan = await pm.get(`/api/projects/${P.id}/plan`);
    expect(plan).toMatchObject({ submitted: false, canSubmit: true, returnNote: 'Add a QA task' });
    expect((await pm.get('/api/dashboard')).approvals.some((x) => x.kind === 'PLAN_RETURNED' && x.projectId === P.id)).toBe(true);
    await expectStatus(dir.post(`/api/projects/${P.id}/plan/approve`, {}), 409);
    await pm.post(`/api/projects/${P.id}/plan/submit`, {});
    const ok = await dir.post(`/api/projects/${P.id}/plan/approve`, { note: 'Signed off with client' });
    expect(ok.items).toBeGreaterThanOrEqual(2);
    await expectStatus(dir.post(`/api/projects/${P.id}/plan/approve`, {}), 409);
    const d = await pm.get(`/api/projects/${P.id}`);
    expect(d.status).toBe('ACTIVE');
    expect(d.planApprovedAt).toBeTruthy();
    expect(d.schedule).toMatchObject({ status: 'ON_TRACK', finishVariance: 0 });
    expect((await pm.get(`/api/projects/${P.id}/plan`)).approvedBy.id).toBe(dir.userId);
    const bls = await pm.get(`/api/projects/${P.id}/baselines`);
    expect(bls.data[0]).toMatchObject({ kind: 'ORIGINAL', locked: true });
    // database refuses edits to the original plan
    await expect(prisma.baselineItem.updateMany({ where: { baselineId: ok.baselineId }, data: { title: 'hack' } })).rejects.toThrow(/locked/);
    await expect(prisma.baseline.delete({ where: { id: ok.baselineId } })).rejects.toThrow(/locked/);
  });
  it('the director decides change requests and documents; the manager runs the team', async () => {
    // change request: raised by the manager, decided by the director only
    const cr = await pm.post(`/api/projects/${P.id}/registers/change-requests`, { title: 'Add reporting', scope: 'Two extra reports', scheduleImpactDays: 3 });
    expect(cr.reviewerId).toBe(dir.userId);
    await expectStatus(pm.patch(`/api/projects/${P.id}/registers/change-requests/${cr.id}`, { status: 'APPROVED' }), 403);
    await expectStatus(dir.patch(`/api/projects/${P.id}/registers/change-requests/${cr.id}`, { title: 'Renamed' }), 403);
    const dec = await dir.patch(`/api/projects/${P.id}/registers/change-requests/${cr.id}`, { status: 'APPROVED', outcomeNote: 'Go ahead' });
    expect(dec.status).toBe('APPROVED');
    // internal document: uploaded by the manager, approved by the director
    const doc = await pm.post(`/api/projects/${P.id}/deliverables`, { name: 'Design spec' });
    const v = await prisma.deliverableVersion.findFirst({ where: { deliverableId: doc.id } });
    const org = (await prisma.project.findUnique({ where: { id: P.id } })).organizationId;
    await prisma.fileObject.create({ data: { organizationId: org, projectId: P.id, deliverableVersionId: v.id, originalName: 'spec.pdf', storageKey: `test/${v.id}/spec.pdf`, mimeType: 'application/pdf', size: 10, sha256: 'a'.repeat(64), uploadedById: (await pm.get('/api/auth/me')).user.id } });
    await pm.post(`/api/projects/${P.id}/deliverables/${doc.id}/submit`, {});
    await expectStatus(pm.post(`/api/projects/${P.id}/deliverables/${doc.id}/review`, { versionNumber: 1, decision: 'APPROVED' }), 403);
    expect((await dir.get('/api/dashboard')).approvals.some((x) => x.kind === 'DOCUMENT' && x.id === doc.id)).toBe(true);
    const r = await dir.post(`/api/projects/${P.id}/deliverables/${doc.id}/review`, { versionNumber: 1, decision: 'APPROVED' });
    expect(r.status).toBe('APPROVED');
    // team: the director cannot change the team; the manager cannot demote the director
    await expectStatus(dir.put(`/api/projects/${P.id}/members/${dev.userId}`, { role: 'VIEWER' }), 403);
    await expectStatus(pm.put(`/api/projects/${P.id}/members/${dir.userId}`, { role: 'MEMBER' }), 400);
    await expectStatus(pm.del(`/api/projects/${P.id}/members/${dir.userId}`), 400);
  });
  it('compares the working plan with the original', async () => {
    const items = (await pm.get(`/api/projects/${P.id}/work-items?all=true`)).data;
    const build = items.find((i) => i.title === 'Build');
    await pm.patch(`/api/projects/${P.id}/work-items/${build.id}`, { plannedFinish: plus(19), version: build.version });
    await pm.post(`/api/projects/${P.id}/work-items`, { type: 'TASK', title: 'Extra reports', plannedStart: plus(13), plannedFinish: plus(15) });
    const v = await pm.get(`/api/projects/${P.id}/plan`);
    expect(v.approved).toBe(true);
    expect(v.baseline.kind).toBe('ORIGINAL');
    const row = v.items.find((i) => i.title === 'Build');
    expect(row.status).toBe('DELAYED');
    expect(row.finishVariance).toBeGreaterThan(0);
    expect(row.originalFinish).toBe(plus(12));
    expect(v.items.find((i) => i.title === 'Extra reports').status).toBe('ADDED');
    expect(v.summary.finishVariance).toBe(0); // the go-live milestone still holds
    expect(v.summary.status).toBe('AT_RISK'); // but a task slipped past its original date
    const list = await pm.get('/api/projects?q=ORN');
    expect(list.data[0].schedule.status).toBe(v.summary.status);
    // deleting a task shows it as removed scope; the original keeps its title
    const design = items.find((i) => i.title === 'Design');
    await pm.del(`/api/projects/${P.id}/work-items/${design.id}`);
    const v2 = await pm.get(`/api/projects/${P.id}/plan`);
    expect(v2.items.find((i) => i.id === design.id)).toMatchObject({ status: 'REMOVED', title: 'Design' });
  });
});

describe('changing task dates', () => {
  let P; let A; let B; let C;
  const addWD = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); let k = n; while (k > 0) { d.setUTCDate(d.getUTCDate() + 1); if (![0, 6].includes(d.getUTCDay())) k--; } return d.toISOString().slice(0, 10); };
  const monday = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 14); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();
  it('sets up a chain A -> B -> C', async () => {
    const me = await pm.get('/api/auth/me');
    P = await pm.post('/api/projects', { name: 'Dates', code: 'DTS', managerId: me.user.id, plannedStart: today, plannedFinish: plus(90), status: 'ACTIVE' });
    A = await pm.post(`/api/projects/${P.id}/work-items`, { type: 'TASK', title: 'A', plannedStart: monday, plannedFinish: addWD(monday, 4) });
    B = await pm.post(`/api/projects/${P.id}/work-items`, { type: 'TASK', title: 'B', plannedStart: addWD(monday, 5), plannedFinish: addWD(monday, 9) });
    C = await pm.post(`/api/projects/${P.id}/work-items`, { type: 'TASK', title: 'C', plannedStart: addWD(monday, 10), plannedFinish: addWD(monday, 12) });
    await pm.post(`/api/projects/${P.id}/dependencies`, { predecessorId: A.id, successorId: B.id, type: 'FS' });
    await pm.post(`/api/projects/${P.id}/dependencies`, { predecessorId: B.id, successorId: C.id, type: 'FS' });
  });
  it('rejects half-typed and impossible dates', async () => {
    await expectStatus(pm.post(`/api/projects/${P.id}/work-items/${A.id}/dates`, { plannedFinish: '0001-12-04', version: A.version }), 422);
    await expectStatus(pm.patch(`/api/projects/${P.id}/work-items/${A.id}`, { plannedFinish: '2026-02-30', version: A.version }), 422);
    await expectStatus(pm.post(`/api/projects/${P.id}/work-items/${A.id}/dates`, { plannedFinish: new Date(Date.parse(`${monday}T00:00:00Z`) - 3 * 864e5).toISOString().slice(0, 10), version: A.version }), 400);
    const still = await pm.get(`/api/projects/${P.id}/work-items/${A.id}`);
    expect([still.plannedStart, still.plannedFinish]).toEqual([monday, addWD(monday, 4)]);
  });
  it('moving the start keeps the length and moves everything that waits for it, automatically', async () => {
    const newStart = addWD(monday, 2);
    const done = await pm.post(`/api/projects/${P.id}/work-items/${A.id}/dates`, { plannedStart: newStart, version: A.version });
    expect(done).toMatchObject({ applied: true, start: newStart, finish: addWD(monday, 6), heldBy: null });
    expect(done.adjusted).toMatchObject({ finish: addWD(monday, 6), days: 5 });
    expect(done.moved.map((m) => m.title).sort()).toEqual(['B', 'C']);
    const b = await pm.get(`/api/projects/${P.id}/work-items/${B.id}`);
    expect(b.plannedStart).toBe(addWD(monday, 7)); // the working day after A now ends
    expect(b.plannedFinish).toBe(addWD(b.plannedStart, 4)); // B keeps its 5 working days
    const c = await pm.get(`/api/projects/${P.id}/work-items/${C.id}`);
    expect([c.plannedStart, c.plannedFinish]).toEqual([addWD(b.plannedFinish, 1), addWD(b.plannedFinish, 3)]);
    // stale version is refused
    await expectStatus(pm.post(`/api/projects/${P.id}/work-items/${A.id}/dates`, { plannedFinish: addWD(monday, 20), version: A.version }), 409);
  });
  it('a delay pushes the chain; a shorter task pulls it back; a start typed too early is held after its predecessor', async () => {
    let a = await pm.get(`/api/projects/${P.id}/work-items/${A.id}`);
    const longer = await pm.post(`/api/projects/${P.id}/work-items/${A.id}/dates`, { plannedFinish: addWD(a.plannedFinish, 10), version: a.version });
    let b = await pm.get(`/api/projects/${P.id}/work-items/${B.id}`);
    expect(longer.moved.map((m) => m.title).sort()).toEqual(['B', 'C']);
    expect(b.plannedStart).toBe(addWD(a.plannedFinish, 11));
    a = longer.item;
    const shorter = await pm.post(`/api/projects/${P.id}/work-items/${A.id}/dates`, { plannedFinish: a.plannedStart, version: a.version });
    b = await pm.get(`/api/projects/${P.id}/work-items/${B.id}`);
    expect(b.plannedStart).toBe(addWD(monday, 5)); // back to B's own fixed start, not earlier
    const free = await pm.post(`/api/projects/${P.id}/work-items/${B.id}/dates`, { autoStart: true, version: b.version });
    expect(free.start).toBe(addWD(shorter.item.plannedFinish, 1)); // automatic: straight after A
    expect(free.item.fixedStart).toBeNull();
    const early = await pm.post(`/api/projects/${P.id}/work-items/${B.id}/dates`, { plannedStart: monday, version: free.item.version });
    expect(early.start).toBe(addWD(shorter.item.plannedFinish, 1));
    expect(early.heldBy).toMatchObject({ title: 'A' });
    const proj = await pm.get(`/api/projects/${P.id}/plan-items`);
    expect(proj.rows.find((r) => r.title === 'B').after).toEqual([A.id]);
  });
  it('phase dates follow their tasks and the project reports where the work ends', async () => {
    const d = await pm.get(`/api/projects/${P.id}`);
    const all = (await pm.get(`/api/projects/${P.id}/work-items?all=true`)).data.filter((i) => i.type !== 'MODULE');
    expect(d.workFinish).toBe(all.map((i) => i.plannedFinish).filter(Boolean).sort().at(-1));
    for (const ph of d.phases.filter((x) => x.datesFrom === 'tasks')) {
      const own = all.filter((i) => i.phaseId === ph.id);
      expect(ph.plannedStart).toBe(own.map((i) => i.plannedStart || i.plannedFinish).filter(Boolean).sort()[0]);
      expect(ph.plannedFinish).toBe(own.map((i) => i.plannedFinish).filter(Boolean).sort().at(-1));
    }
    await expectStatus(dev.post(`/api/projects/${P.id}/work-items/${A.id}/dates`, { plannedFinish: plus(30), version: 99 }), 404); // not on the team
  });
});


describe('plan builder: durations, "starts after", parallel work and automatic dates', () => {
  let P; let ids = {};
  const isWD = (iso) => ![0, 6].includes(new Date(`${iso}T00:00:00Z`).getUTCDay());
  const addWD = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); let k = n; while (k > 0) { d.setUTCDate(d.getUTCDate() + 1); if (isWD(d.toISOString().slice(0, 10))) k--; } return d.toISOString().slice(0, 10); };
  const start = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 21); while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
  const rows = async () => Object.fromEntries((await pm.get(`/api/projects/${P.id}/plan-items`)).rows.map((r) => [r.title, r]));
  it('a new project with simple stages has no preset milestones', async () => {
    const me = await pm.get('/api/auth/me');
    P = await pm.post('/api/projects', { name: 'Builder', code: 'BLD', managerId: me.user.id, plannedStart: start, plannedFinish: addWD(start, 30), templateId: 'simple' });
    const plan = await pm.get(`/api/projects/${P.id}/plan-items`);
    expect(plan.phases.map((p) => p.name)).toEqual(['Plan', 'Build', 'Test', 'Close']);
    expect(plan.rows).toEqual([]);
    ids.stage = plan.phases[1].id;
  });
  it('calculates dates from length and "starts after"; unlinked tasks run in parallel', async () => {
    const add = async (title, durationDays, after = [], extra = {}) => { const r = await pm.post(`/api/projects/${P.id}/plan-items`, { title, durationDays, after, phaseId: ids.stage, ...extra }); ids[title] = r.item.id; return r.item; };
    const kick = await add('Kick-off', 1);
    expect([kick.plannedStart, kick.plannedFinish, kick.estimateHours]).toEqual([start, start, 8]);
    await add('Design', 5, [ids['Kick-off']]);
    await add('Data model', 3, [ids['Kick-off']]); // in parallel with Design
    await add('Build', 10, [ids.Design, ids['Data model']]);
    await add('Go-live', 1, [ids.Build], { type: 'MILESTONE' });
    const r = await rows();
    expect([r.Design.start, r.Design.finish]).toEqual([addWD(start, 1), addWD(start, 5)]);
    expect([r['Data model'].start, r['Data model'].finish]).toEqual([addWD(start, 1), addWD(start, 3)]);
    expect([r.Build.start, r.Build.finish]).toEqual([addWD(start, 6), addWD(start, 15)]); // waits for the longer branch
    expect([r['Go-live'].start, r['Go-live'].finish, r['Go-live'].durationDays]).toEqual([addWD(start, 15), addWD(start, 15), 0]);
    const proj = await pm.get(`/api/projects/${P.id}`);
    expect(proj.plannedFinish).toBe(addWD(start, 15)); // draft: the project ends when its last task ends
  });
  it('longer work pushes everything after it; the effort estimate follows a default length', async () => {
    const r0 = await rows();
    const res = await pm.patch(`/api/projects/${P.id}/plan-items/${ids.Design}`, { durationDays: 8, version: r0.Design.version });
    expect(res.item.estimateHours).toBe(64);
    expect(res.rescheduled.moved.map((m) => m.title).sort()).toEqual(['Build', 'Go-live']);
    const r = await rows();
    expect(r.Build.start).toBe(addWD(start, 9));
    expect((await pm.get(`/api/projects/${P.id}`)).plannedFinish).toBe(addWD(start, 18));
  });
  it('changes what a task waits for, refuses circles, and fixes or frees a start date', async () => {
    let r = await rows();
    await expectStatus(pm.patch(`/api/projects/${P.id}/plan-items/${ids['Kick-off']}`, { after: [ids.Build], version: r['Kick-off'].version }), 400);
    await pm.patch(`/api/projects/${P.id}/plan-items/${ids.Build}`, { after: [ids['Data model']], version: r.Build.version });
    r = await rows();
    expect(r.Build.start).toBe(addWD(start, 4)); // now parallel with Design
    expect(r['Go-live'].start).toBe(addWD(start, 13));
    const fixed = addWD(start, 7);
    await pm.patch(`/api/projects/${P.id}/plan-items/${ids.Build}`, { fixedStart: fixed, version: r.Build.version });
    r = await rows();
    expect([r.Build.start, r.Build.fixedStart]).toEqual([fixed, fixed]);
    await pm.patch(`/api/projects/${P.id}/plan-items/${ids.Build}`, { fixedStart: null, version: r.Build.version });
    r = await rows();
    expect([r.Build.start, r.Build.fixedStart]).toEqual([addWD(start, 4), null]);
  });
  it('deleting a task keeps the chain: what waited for it now waits for what it waited for', async () => {
    let r = await rows();
    await pm.del(`/api/projects/${P.id}/plan-items/${ids['Data model']}`);
    r = await rows();
    expect(r.Build.after).toEqual([ids['Kick-off']]);
    expect(r.Build.start).toBe(addWD(start, 1));
  });
  it('moving the project start moves the whole plan', async () => {
    const p = await pm.get(`/api/projects/${P.id}`);
    const later = addWD(start, 5);
    await pm.patch(`/api/projects/${P.id}`, { plannedStart: later, version: p.version });
    const r = await rows();
    expect(r['Kick-off'].start).toBe(later);
    expect(r.Design.start).toBe(addWD(later, 1));
  });
  it('editing one project field never resets the others to their defaults', async () => {
    let p = await pm.get(`/api/projects/${P.id}`);
    p = await pm.patch(`/api/projects/${P.id}`, { priority: 'HIGH', health: 'AMBER', customerVisible: true, version: p.version });
    p = await pm.patch(`/api/projects/${P.id}`, { name: 'Builder 2', version: p.version });
    expect(p).toMatchObject({ name: 'Builder 2', priority: 'HIGH', health: 'AMBER', customerVisible: true });
  });
  it('the team cannot edit the plan', async () => {
    await expectStatus(dev.post(`/api/projects/${P.id}/plan-items`, { title: 'X', durationDays: 1 }), 404);
  });
});

describe('dashboard activity feed and time report', () => {
  it('recent activity lists project work the user can see, with the task named', async () => {
    const feed = await pm.get('/api/activity/recent?limit=10');
    expect(feed.data.length).toBeGreaterThan(0);
    expect(feed.data.every((e) => !e.action.startsWith('auth.') && !e.action.startsWith('member.'))).toBe(true);
    const task = feed.data.find((e) => e.target?.type === 'task');
    expect(task.target.link).toMatch(/\/tasks\?item=/);
    expect(task.project).toMatchObject({ code: expect.any(String), name: expect.any(String) });
  });
  it('the time report is for managers and admins only and adds up', async () => {
    await expectStatus(dev.get('/api/reports/time-summary'), 403);
    const t = await admin.get('/api/reports/time-summary?weeks=4');
    expect(t.weeks).toHaveLength(4);
    const sum = t.weeks.reduce((s, w) => s + w.billable + w.nonBillable, 0);
    expect(Math.round(sum * 10) / 10).toBe(t.totals.hours);
    expect(t.byProject.reduce((s, p) => s + p.hours, 0)).toBeCloseTo(t.totals.hours, 1);
  });
  it('scope=active leaves out time on finished projects (dashboard)', async () => {
    const all = await admin.get('/api/reports/time-summary?weeks=4');
    const top = all.byProject[0];
    expect(top?.hours).toBeGreaterThan(0);
    const before = await prisma.project.findUnique({ where: { id: top.id } });
    await prisma.project.update({ where: { id: top.id }, data: { status: 'COMPLETED' } });
    try {
      const act = await admin.get('/api/reports/time-summary?weeks=4&scope=active');
      expect(act.byProject.find((p) => p.id === top.id)).toBeUndefined();
      expect(act.totals.hours).toBeCloseTo(all.totals.hours - top.hours, 1);
    } finally { await prisma.project.update({ where: { id: top.id }, data: { status: before.status } }); }
  });
});

describe('plan builder: sub-tasks', () => {
  it('adds sub-tasks inside a task: they get their own dates within the task, one after another or in parallel', async () => {
    const me = await pm.get('/api/auth/me');
    const Q = await pm.post('/api/projects', { name: 'Subs', code: 'SUB', managerId: me.user.id, plannedStart: plus(0), plannedFinish: plus(60), team: [{ userId: dev.userId, role: 'MEMBER' }] });
    const url = `/api/projects/${Q.id}/plan-items`;
    const a = (await pm.post(url, { title: 'Analysis', durationDays: 3 })).item;
    const t = (await pm.post(url, { title: 'Build', durationDays: 5, after: [a.id], assigneeId: dev.userId })).item;
    const s1 = (await pm.post(url, { type: 'SUBTASK', parentId: t.id, title: 'API', durationDays: 2 })).item;
    const s2 = (await pm.post(url, { type: 'SUBTASK', parentId: t.id, title: 'UI', durationDays: 3, after: [s1.id] })).item;
    const s3 = (await pm.post(url, { type: 'SUBTASK', parentId: t.id, title: 'Docs', durationDays: 1 })).item; // in parallel
    expect(s1.assigneeId).toBe(dev.userId); // takes the task's owner unless one is chosen
    let plan = await pm.get(url);
    const row = (id) => plan.rows.find((r) => r.id === id);
    expect(row(t.id)).toMatchObject({ isParent: true, durationDays: 5 }); // the task keeps its own length
    expect(row(s1.id)).toMatchObject({ type: 'SUBTASK', parentId: t.id, start: row(t.id).start, durationDays: 2 });
    expect(row(t.id).start > row(a.id).finish).toBe(true); // the task waits for Analysis, so its sub-tasks do too
    expect(row(s2.id).start > row(s1.id).finish).toBe(true);
    expect(row(s2.id).finish).toBe(row(t.id).finish); // 2 + 3 days fill the 5-day task exactly
    expect(row(s3.id).start).toBe(row(t.id).start);
    // sub-tasks must fit inside the task
    const over = await expectStatus(pm.post(url, { type: 'SUBTASK', parentId: t.id, title: 'Too long', durationDays: 2, after: [s2.id] }), 400);
    expect(over.error.message).toMatch(/sub-tasks of “Build” would need until/);
    await expectStatus(pm.patch(`${url}/${s2.id}`, { durationDays: 4, version: row(s2.id).version }), 400);
    await expectStatus(pm.patch(`${url}/${t.id}`, { durationDays: 4, version: row(t.id).version }), 400);
    await pm.patch(`${url}/${t.id}`, { durationDays: 6, version: row(t.id).version });
    plan = await pm.get(url);
    await pm.patch(`${url}/${s2.id}`, { durationDays: 4, version: row(s2.id).version });
    plan = await pm.get(url);
    expect(row(s2.id).finish).toBe(row(t.id).finish);
    // a sub-task waits only for other sub-tasks of its task; a task never waits for its own sub-tasks
    await expectStatus(pm.patch(`${url}/${s3.id}`, { after: [a.id], version: row(s3.id).version }), 400);
    await expectStatus(pm.patch(`${url}/${t.id}`, { after: [s1.id], version: row(t.id).version }), 400);
    await expectStatus(pm.post(url, { type: 'SUBTASK', parentId: s1.id, title: 'Too deep' }), 400);
    await expectStatus(pm.post(url, { type: 'SUBTASK', title: 'No task' }), 400);
    await expectStatus(pm.post(url, { type: 'SUBTASK', parentId: t.id, title: 'Loop', after: [t.id] }), 400);
    await expectStatus(dev.post(url, { type: 'SUBTASK', parentId: t.id, title: 'Not mine to plan' }), 403);
  });
});

describe('until the plan is approved, and deleting a project', () => {
  it('keeps work, time and the project start locked until the director approves the plan', async () => {
    const me = await pm.get('/api/auth/me');
    const L = await pm.post('/api/projects', { name: 'Locked', code: 'LCK', managerId: me.user.id, plannedStart: plus(0), plannedFinish: plus(30), team: [{ userId: dev.userId, role: 'MEMBER' }] });
    const t = (await pm.post(`/api/projects/${L.id}/plan-items`, { title: 'Work', durationDays: 2, assigneeId: dev.userId })).item;
    const msg = await expectStatus(dev.patch(`/api/projects/${L.id}/work-items/${t.id}`, { status: 'IN_PROGRESS', version: t.version }), 400);
    expect(msg.error.message).toMatch(/plan is approved/);
    await expectStatus(pm.post(`/api/projects/${L.id}/work-items/bulk`, { ids: [t.id], patch: { status: 'DONE' } }), 400);
    await expectStatus(pm.post(`/api/projects/${L.id}/status`, { status: 'ACTIVE', version: (await pm.get(`/api/projects/${L.id}`)).version }), 400);
    await approve(L.id, false);
    await pm.post(`/api/projects/${L.id}/status`, { status: 'ACTIVE', version: (await pm.get(`/api/projects/${L.id}`)).version });
    let cur = (await pm.get(`/api/projects/${L.id}/work-items?all=true`)).data.find((i) => i.id === t.id);
    // approved, but no sprints yet: work and time stay closed until the project manager creates them
    const m2 = await expectStatus(dev.patch(`/api/projects/${L.id}/work-items/${t.id}`, { status: 'IN_PROGRESS', version: cur.version }), 400);
    expect(m2.error.message).toMatch(/creates the sprints/);
    expect((await expectStatus(dev.put('/api/time/cell', { projectId: L.id, workItemId: t.id, date: today, hours: 1 }), 400)).error.message).toMatch(/sprints/);
    expect((await pm.get(`/api/projects/${L.id}`)).sprintCount).toBe(0);
    await expectStatus(dev.post(`/api/projects/${L.id}/sprints/generate`, { weeks: 2 }), 403); // project manager and above only
    await pm.post(`/api/projects/${L.id}/sprints/generate`, { weeks: 2 });
    expect((await pm.get(`/api/projects/${L.id}`)).sprintCount).toBeGreaterThan(0);
    cur = (await pm.get(`/api/projects/${L.id}/work-items?all=true`)).data.find((i) => i.id === t.id);
    await dev.patch(`/api/projects/${L.id}/work-items/${t.id}`, { status: 'IN_PROGRESS', version: cur.version });
  });
  it('lets only an administrator delete a project, after typing its code, including its locked original plan', async () => {
    const orion = (await admin.get('/api/projects?q=ORN')).data[0];
    expect(orion.planApprovedAt).toBeTruthy();
    await expectStatus(pm.del(`/api/projects/${orion.id}`, { confirmCode: 'ORN' }), 403);
    await expectStatus(admin.del(`/api/projects/${orion.id}`, { confirmCode: 'NOPE' }), 400);
    const r = await admin.del(`/api/projects/${orion.id}`, { confirmCode: 'orn' });
    expect(r).toMatchObject({ deleted: true, code: 'ORN' });
    await expectStatus(admin.get(`/api/projects/${orion.id}`), 404);
    expect(await prisma.baseline.count({ where: { projectId: orion.id } })).toBe(0);
  });
});

describe('sprints and the weekly timesheet grid', () => {
  let S; let t1; let t2; let sub;
  it('creates sprints for the whole project, fills them from task dates, and lets the manager move tasks between sprints', async () => {
    const me = await pm.get('/api/auth/me');
    S = await pm.post('/api/projects', { name: 'Sprinty', code: 'SPR', managerId: me.user.id, plannedStart: plus(0), plannedFinish: plus(40), team: [{ userId: dev.userId, role: 'MEMBER' }] });
    const url = `/api/projects/${S.id}/plan-items`;
    t1 = (await pm.post(url, { title: 'Design', durationDays: 3, assigneeId: dev.userId, estimateHours: 12 })).item;
    t2 = (await pm.post(url, { title: 'Build', durationDays: 10, after: [t1.id], assigneeId: dev.userId })).item;
    sub = (await pm.post(url, { type: 'SUBTASK', parentId: t2.id, title: 'API', durationDays: 2 })).item;
    // sprints are created after the director approves the plan, by the project manager or above
    expect((await expectStatus(pm.post(`/api/projects/${S.id}/sprints/generate`, { weeks: 2 }), 400)).error.message).toMatch(/approves the plan/);
    await approve(S.id, false);
    await expectStatus(dev.post(`/api/projects/${S.id}/sprints/generate`, { weeks: 2 }), 403);
    const g = await pm.post(`/api/projects/${S.id}/sprints/generate`, { weeks: 2 });
    expect(g.created).toBeGreaterThanOrEqual(3);
    expect(g.data[0]).toMatchObject({ name: 'Sprint 1', status: 'PLANNED' });
    expect(new Date(`${g.data[0].startDate}T00:00:00Z`).getUTCDay()).toBe(1); // sprints start on Mondays
    expect(g.data[0].startDate <= plus(0)).toBe(true);
    expect(g.assigned).toBe(3); // every task and sub-task landed in the sprint of its start date
    let rows = (await pm.get(url)).rows;
    const sprintOf = (id) => rows.find((r) => r.id === id).sprintId;
    expect(sprintOf(t1.id)).toBe(g.data[0].id);
    expect(sprintOf(sub.id)).toBe(sprintOf(t2.id)); // a sub-task starts with its task
    // moving a task moves its sub-tasks that were in the same sprint
    await pm.put(`/api/projects/${S.id}/sprints/assign`, { itemIds: [t2.id], sprintId: g.data[2].id });
    rows = (await pm.get(url)).rows;
    expect(sprintOf(t2.id)).toBe(g.data[2].id);
    expect(sprintOf(sub.id)).toBe(g.data[2].id);
    await pm.put(`/api/projects/${S.id}/sprints/assign`, { itemIds: [sub.id], sprintId: null });
    rows = (await pm.get(url)).rows;
    expect(sprintOf(sub.id)).toBeNull();
    // the task list filters by sprint
    const inS1 = await pm.get(`/api/projects/${S.id}/work-items?all=true&sprintId=${g.data[0].id}`);
    expect(inS1.data.map((i) => i.title)).toEqual(['Design']);
    const list = await pm.get(`/api/projects/${S.id}/sprints`);
    expect(list.data[0]).toMatchObject({ tasks: 1, done: 0, hours: 12 });
    expect(list.unplanned).toBe(1);
  });
  it('starts a sprint only on an approved plan, one at a time, and completes it only after unfinished work has moved on', async () => {
    const list = (await pm.get(`/api/projects/${S.id}/sprints`)).data;
    await approve(S.id);
    await prisma.project.update({ where: { id: S.id }, data: { status: 'ACTIVE' } });
    await pm.post(`/api/projects/${S.id}/sprints/${list[0].id}/start`);
    await expectStatus(pm.post(`/api/projects/${S.id}/sprints/${list[1].id}/start`), 400); // one at a time
    await expectStatus(pm.del(`/api/projects/${S.id}/sprints/${list[0].id}`), 400); // running sprints are not deleted
    // the review lists the sprint's tasks; the open one blocks completion
    const rv = await pm.get(`/api/projects/${S.id}/sprints/${list[0].id}/review`);
    expect(rv.pending).toBe(1);
    expect(rv.tasks.map((t) => [t.title, t.done])).toEqual([['Design', false]]);
    expect(rv.nextSprints[0].id).toBe(list[1].id);
    await expectStatus(pm.post(`/api/projects/${S.id}/sprints/${list[0].id}/complete`), 409);
    await expectStatus(dev.post(`/api/projects/${S.id}/sprints/${list[0].id}/carry-over`, { to: list[1].id }), 403); // members cannot
    const co = await pm.post(`/api/projects/${S.id}/sprints/${list[0].id}/carry-over`, { to: list[1].id });
    expect(co).toMatchObject({ moved: 1, to: { id: list[1].id } });
    const rv2 = await pm.get(`/api/projects/${S.id}/sprints/${list[0].id}/review`);
    expect(rv2.pending).toBe(0);
    expect(rv2.carriedOver).toEqual([expect.objectContaining({ id: t1.id, toName: list[1].name })]);
    const c = await pm.post(`/api/projects/${S.id}/sprints/${list[0].id}/complete`);
    expect(c.data[0].status).toBe('COMPLETED');
    expect(c.data[1].tasks).toBe(1);
    // "new" creates the next sprint right after the last one
    await pm.post(`/api/projects/${S.id}/sprints/${list[1].id}/start`);
    const co2 = await pm.post(`/api/projects/${S.id}/sprints/${list[1].id}/carry-over`, { to: 'new' });
    expect(co2.to.number).toBe(Math.max(...list.map((x) => x.number)) + 1);
    expect(new Date(`${co2.to.startDate}T00:00:00Z`).getUTCDay()).toBe(1);
    await pm.del(`/api/projects/${S.id}/sprints/${co2.to.id}`);
  });
  it('sets hours cell by cell in the weekly grid, merges duplicates and locks after submit', async () => {
    const wk = await dev.get(`/api/time/week?weekStart=${plus(0)}`);
    expect(wk.capacityHours).toBe(40);
    const design = wk.workItems.find((w) => w.id === t1.id);
    expect(design).toMatchObject({ title: 'Design', estimateHours: 12, loggedHours: 0, thisWeek: true });
    const cell = (h, extra = {}) => dev.put('/api/time/cell', { projectId: S.id, workItemId: t1.id, date: today, hours: h, ...extra });
    await cell(2);
    await cell(3.5, { note: 'wireframes' });
    let mine = (await dev.get(`/api/time/week?weekStart=${plus(0)}`)).entries.filter((e) => e.workItemId === t1.id);
    expect(mine).toEqual([expect.objectContaining({ hours: 3.5, note: 'wireframes', date: today })]);
    await expectStatus(cell(1.1), 422); // quarter hours only
    await expectStatus(dev.put('/api/time/cell', { projectId: S.id, workItemId: t1.id, date: plus(3), hours: 2 }), 400); // not in the future
    await cell(0);
    mine = (await dev.get(`/api/time/week?weekStart=${plus(0)}`)).entries.filter((e) => e.workItemId === t1.id);
    expect(mine).toEqual([]);
    await cell(4);
    const sheet = (await dev.get(`/api/time/week?weekStart=${plus(0)}`)).timesheet;
    await dev.post(`/api/time/timesheets/${sheet.id}/submit`, { version: sheet.version });
    await expectStatus(cell(5), 409); // locked once submitted
    const ap = await pm.get('/api/time/approvals');
    const row = ap.data.find((x) => x.id === sheet.id);
    expect(row.tasks).toEqual(expect.arrayContaining([expect.objectContaining({ id: t1.id, title: 'Design' })]));
    expect(row.days).toHaveLength(7);
  });
  it('gives a project already under way sprints from this week on, carrying unfinished earlier work into the first one', async () => {
    const me = await pm.get('/api/auth/me');
    const P = await pm.post('/api/projects', { name: 'Running late', code: 'RUN', managerId: me.user.id, plannedStart: plus(-21), plannedFinish: plus(30), team: [{ userId: dev.userId, role: 'MEMBER' }] });
    const old = (await pm.post(`/api/projects/${P.id}/plan-items`, { title: 'Old work', durationDays: 3, assigneeId: dev.userId })).item;
    await approve(P.id, false);
    const g = await pm.post(`/api/projects/${P.id}/sprints/generate`, { weeks: 2 });
    expect(g.data[0].startDate <= plus(0)).toBe(true);
    expect(g.data[0].startDate > plus(-7)).toBe(true); // no sprints in the past
    const rows = (await pm.get(`/api/projects/${P.id}/plan-items`)).rows;
    expect(rows.find((r) => r.id === old.id).sprintId).toBe(g.data[0].id);
  });
});
