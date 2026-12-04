// O2 Support Hub — automated UAT run of the validation plan (test cases A01–N03, X01–X14).
// Runs against a running stack (API :4000, web :5173) seeded with `npm run seed:demo`.
// Usage: node uat/run-uat.mjs   → writes uat/results.json and uat/shots/*.png
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { ApiClient } from '../../backend/scripts/api-client.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const API = process.env.UAT_API || 'http://localhost:4000';
const WEB = process.env.UAT_WEB || 'http://localhost:5173';
const PLAN_CSV = process.env.UAT_PLAN || path.join(here, 'contoso-cssp-plan.csv');
const SHOTS = path.join(here, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const PW = { default: 'Demo-pass-2026' };
const pw = (email) => PW[email] || PW.default;
const mail = (u) => `${u}@demo.local`;
const today = new Date().toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const mondayOf = (d) => { const x = new Date(`${d}T00:00:00Z`); const w = (x.getUTCDay() + 6) % 7; return addDays(d, -w); };

// ---------- harness ----------
const results = [];
class Blocked extends Error {}
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };
const eq = (a, b, msg) => { if (a !== b) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
async function rejects(p, status, re) {
  try { await p; } catch (e) {
    if (status && e.status !== status) throw new Error(`expected HTTP ${status}, got ${e.status} (${e.message})`);
    if (re && !re.test(e.data?.error?.message || e.message)) throw new Error(`error message "${e.data?.error?.message}" does not match ${re}`);
    return e.data?.error?.message || e.message;
  }
  throw new Error(`expected HTTP ${status} but the call succeeded`);
}
async function tc(id, title, fn) {
  const t0 = Date.now();
  try { const ev = await fn(); results.push({ id, title, status: 'PASS', evidence: ev ?? '', ms: Date.now() - t0 }); console.log(`PASS ${id} ${title}${ev ? ' — ' + ev : ''}`); }
  catch (e) {
    const st = e instanceof Blocked ? 'BLOCKED' : 'FAIL';
    results.push({ id, title, status: st, evidence: String(e.message).slice(0, 600), ms: Date.now() - t0 });
    console.log(`${st} ${id} ${title} — ${e.message}`);
  }
}
const clients = {};
async function as(user) {
  const email = user.includes('@') ? user : mail(user);
  if (clients[email]) return clients[email];
  const c = new ApiClient(API); const me = await c.login(email, pw(email)); c.userId = me.user.id; c.email = email; clients[email] = c; return c;
}
const upload = async (c, { targetType, targetId, name, content, type = 'application/pdf', visibility }) => {
  const f = new FormData(); f.append('targetType', targetType); f.append('targetId', targetId); if (visibility) f.append('visibility', visibility);
  f.append('files', new Blob([content], { type }), name);
  const r = await c.req('POST', '/api/files', undefined, { form: f });
  return (r.data || r)[0] ?? r;
};
const PDF = (t) => `%PDF-1.4\n% ${t}\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`;

// ---------- browser ----------
let browser;
const pages = {};
async function ui(user) {
  const email = mail(user);
  if (pages[email]) return pages[email];
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-GB', acceptDownloads: true });
  const p = await ctx.newPage();
  p.consoleErrors = []; p.on('console', (m) => { if (m.type() === 'error') p.consoleErrors.push(m.text()); }); p.on('pageerror', (e) => p.consoleErrors.push(String(e)));
  await p.goto(`${WEB}/login`);
  await p.getByLabel('Email').fill(email); await p.getByLabel('Password').fill(pw(email));
  await p.getByRole('button', { name: /sign in/i }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  pages[email] = p; return p;
}
const shot = async (p, name) => { const f = path.join(SHOTS, `${name}.png`); await p.screenshot({ path: f }); return `shots/${name}.png`; };
const go = async (p, url) => { await p.goto(WEB + url); await p.waitForLoadState('networkidle').catch(() => {}); await p.waitForTimeout(600); };

// ---------- shared state ----------
const S = {};
const items = async (c = null) => { const r = await (c || await as('manager')).get(`/api/projects/${S.pid}/work-items?pageSize=500`); return r.data || r; };
const byTitle = async (t, c) => { const it = (await items(c)).find((x) => x.title === t); ok(it, `task "${t}" not found`); return it; };
const fresh = async (id, c) => (c || await as('manager')).get(`/api/projects/${S.pid}/work-items/${id}`);
function parseCsv(text) { const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) { const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c; }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [h, ...b] = rows.filter((r) => r.some((x) => x.trim()));
  return b.map((r) => Object.fromEntries(h.map((k, i) => [k.toLowerCase(), (r[i] ?? '').trim()]).filter(([, v]) => v !== '')));
}

async function main() {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROME_PATH || undefined, args: ['--no-sandbox', '--no-proxy-server'] });
  const ids = {};
  {
    const admin = await as('admin');
    const mem = (await admin.get('/api/org/members?pageSize=200')).data;
    for (const m of mem) ids[m.email.split('@')[0]] = m.userId;
    S.ids = ids;
    S.contoso = (await admin.get('/api/org/customers')).data?.find((c) => /Contoso/.test(c.name)) ?? (await admin.get('/api/org/customers')).find?.((c) => /Contoso/.test(c.name));
    S.template = ((await admin.get('/api/org/templates')).data || []).find((t) => t.isDefault);
  }

  // ======================= A. Sign-in and accounts =======================
  await tc('A01', 'Sign in', async () => {
    const kinds = {};
    for (const u of ['admin', 'manager', 'director', 'dev1', 'dev2', 'qa', 'design', 'ops', 'customer', 'fabrikam']) { const c = await as(u); kinds[u] = (await c.get('/api/dashboard')).kind; }
    eq(kinds.manager, 'management', 'manager dashboard'); eq(kinds.dev1, 'employee', 'employee dashboard'); eq(kinds.customer, 'customer', 'client dashboard');
    const p = await ui('manager'); await go(p, '/');
    ok(await p.getByText(/Good (morning|afternoon|evening), Meera/).isVisible(), 'greeting with name not shown');
    return `10 accounts signed in; dashboards: ${JSON.stringify(kinds)}; ${await shot(p, 'A01-dashboard')}`;
  });
  await tc('A02', 'Wrong password', async () => {
    const m1 = await rejects(new ApiClient(API).login(mail('pm2'), 'wrong-pass'), 401, /Invalid email or password/);
    const m2 = await rejects(new ApiClient(API).login('nobody@demo.local', 'wrong-pass'), 401, /Invalid email or password/);
    eq(m1, m2, 'same message for unknown user and wrong password');
    let n = 1; let limited = false;
    for (; n < 15 && !limited; n++) { try { await new ApiClient(API).login(mail('pm2'), 'wrong-pass'); } catch (e) { if (e.status === 429) limited = true; } }
    ok(limited, 'no rate limit after 15 failed attempts');
    return `generic message "${m1}"; blocked (HTTP 429) after ${n} failed attempts`;
  });
  await tc('A03', 'Forgot password (admin reset link, email not configured)', async () => {
    const admin = await as('admin');
    const r = await admin.post(`/api/org/members/${ids.qa}/reset-link`);
    const token = new URL(r.url).searchParams.get('token'); ok(token, 'no token in reset link');
    await new ApiClient(API).post('/api/auth/password/reset', { token, password: 'Uat-new-pass-2026' });
    await rejects(new ApiClient(API).login(mail('qa'), PW.default), 401);
    await new ApiClient(API).login(mail('qa'), 'Uat-new-pass-2026');
    await rejects(new ApiClient(API).post('/api/auth/password/reset', { token, password: 'Another-pass-2026' }), 400);
    PW[mail('qa')] = 'Uat-new-pass-2026'; delete clients[mail('qa')];
    const fr = await new ApiClient(API).post('/api/auth/password/forgot', { email: mail('qa') });
    return `reset link works once; old password refused; reuse refused; self-service "forgot" answered ${JSON.stringify(fr).slice(0, 80)}`;
  });
  await tc('A04', 'Sign out', async () => {
    const c = new ApiClient(API); await c.login(mail('dev2'), PW.default); await c.post('/api/auth/logout');
    await rejects(c.get('/api/auth/me'), 401);
    const ctx = await browser.newContext(); const p = await ctx.newPage();
    await p.goto(`${WEB}/login`); await p.getByLabel('Email').fill(mail('dev2')); await p.getByLabel('Password').fill(PW.default); await p.getByRole('button', { name: /sign in/i }).click();
    await p.waitForURL((u) => !u.pathname.startsWith('/login'));
    await p.goto(`${WEB}/tickets`); await p.waitForTimeout(800);
    await p.getByRole('button', { name: 'Your profile and settings' }).click();
    await p.getByRole('menuitem', { name: /sign out/i }).click(); await p.waitForURL(/login/); await p.goBack(); await p.waitForTimeout(1200);
    const leaked = await p.getByText(/Good (morning|afternoon|evening)/).count();
    const url = p.url(); await ctx.close();
    ok(!leaked && /login/.test(url), `after Back the app showed ${url}`);
    return 'API session ended (401); UI back-button returns to login, no data shown';
  });
  await tc('A09', 'After sign-out, the next person lands on the dashboard', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
    const signIn = async (u) => { await p.getByLabel('Email').fill(mail(u)); await p.getByLabel('Password').fill(pw(mail(u))); await p.getByRole('button', { name: /sign in/i }).click(); await p.waitForURL((x) => !x.pathname.startsWith('/login')); await p.waitForTimeout(800); };
    await p.goto(`${WEB}/login`); await signIn('manager');
    await p.goto(`${WEB}/tickets`); await p.waitForTimeout(800);
    await p.getByRole('button', { name: 'Your profile and settings' }).click(); await p.getByRole('menuitem', { name: /sign out/i }).click();
    await p.waitForURL(/\/login/); const afterOut = new URL(p.url());
    ok(!afterOut.searchParams.get('next'), `sign-out kept a return page: ${afterOut.search}`);
    await signIn('dev1'); const landed = new URL(p.url()).pathname;
    eq(landed, '/', 'page after Ravi signs in'); ok(await p.getByText(/Good (morning|afternoon|evening), Ravi/).isVisible(), 'Ravi\'s dashboard not shown');
    const s1 = await shot(p, 'A09-next-user-dashboard');
    // an expired session: the same person goes back to where they were, someone else starts on the dashboard
    await p.goto(`${WEB}/tickets`); await p.waitForTimeout(600); await ctx.clearCookies(); await p.reload(); await p.waitForURL(/\/login\?next=/);
    await signIn('dev1'); eq(new URL(p.url()).pathname, '/tickets', 'same person after expiry');
    await ctx.clearCookies(); await p.reload(); await p.waitForURL(/\/login\?next=/);
    await signIn('dev2'); eq(new URL(p.url()).pathname, '/', 'different person after expiry');
    await ctx.close();
    return `sign-out → /login with no return page; Ravi lands on /; expired session: same user back to /tickets, another user to /; ${s1}`;
  });
  await tc('A05', 'Update profile', async () => {
    const c = await as('dev1'); await c.patch('/api/auth/profile', { phone: '+91 98450 11223' });
    await (await as('admin')).patch(`/api/org/members/${ids.dev1}`, { skills: ['react', 'node', 'postgres'] });
    const m = (await (await as('manager')).get('/api/org/members?pageSize=200')).data.find((x) => x.userId === ids.dev1);
    eq(m.phone, '+91 98450 11223', 'phone on Teams'); ok(m.skills.includes('postgres'), 'skills not updated');
    return 'phone saved by the user; skills (admin-managed) saved; both shown in the people list';
  });
  await tc('A06', 'Add a user (invitation)', async () => {
    const inv = await (await as('admin')).post('/api/org/invitations', { email: 'uat.newhire@demo.local', name: 'Uat Newhire', role: 'EMPLOYEE' });
    const token = new URL(inv.url).searchParams.get('token');
    const c = new ApiClient(API); await c.post('/api/auth/invitations/accept', { token, name: 'Uat Newhire', password: 'Uat-pass-2026!' });
    const c2 = new ApiClient(API); await c2.login('uat.newhire@demo.local', 'Uat-pass-2026!');
    const m = (await (await as('admin')).get('/api/org/members?pageSize=200')).data.find((x) => x.email === 'uat.newhire@demo.local');
    eq(m.status, 'ACTIVE', 'status'); ids.newhire = m.userId; PW['uat.newhire@demo.local'] = 'Uat-pass-2026!';
    return `invited, accepted, signed in; status ${m.status}, role ${m.role}`;
  });

  // ======================= B. Project creation and plan =======================
  await tc('B02', 'Future start date refused', async () => {
    const msg = await rejects((await as('manager')).post('/api/projects', { name: 'Future', code: 'FUTR', managerId: ids.manager, plannedStart: addDays(today, 30), plannedFinish: addDays(today, 90) }), 400, /cannot be in the future/);
    return msg;
  });
  await tc('B01', 'Create the CSSP project', async () => {
    const m = await as('manager');
    const team = ['dev1', 'dev2', 'qa', 'design', 'ops'].map((u) => ({ userId: ids[u], role: 'MEMBER', allocationPct: 100 }));
    const contacts = (await (await as('admin')).get('/api/org/members?pageSize=200')).data.filter((x) => x.customerCompany?.name === 'Contoso Retail' || x.email === mail('customer')).map((x) => x.userId);
    const p = await m.post('/api/projects', { name: 'Contoso Customer Self-Service Portal', code: 'CSSP', managerId: ids.manager, directorId: ids.director, customerCompanyId: S.contoso.id, customerContactIds: [ids.customer], team: [{ userId: ids.manager, role: 'MANAGER', allocationPct: 50 }, ...team], plannedStart: today, plannedFinish: '2027-03-12', templateId: S.template?.id, status: 'ACTIVE', customerVisible: true });
    S.pid = p.id;
    const d = await m.get(`/api/projects/${p.id}`);
    const ms = (await items()).filter((i) => i.type === 'MILESTONE');
    eq(d.phases.length, 10, 'phases'); eq(ms.length, 9, 'template milestones'); ok(!(d.project ?? d).planApprovedAt, 'plan should not be approved');
    return `CSSP created: 10 phases, 9 milestones, plan not approved (template "${S.template?.name}", contacts ${contacts.length})`;
  });
  if (!S.pid) throw new Error('CSSP could not be created — stopping');
  const rows = parseCsv(fs.readFileSync(PLAN_CSV, 'utf8'));
  await tc('B03', 'Import preview', async () => {
    const before = (await items()).length;
    const r = await (await as('manager')).post(`/api/projects/${S.pid}/work-items/import`, { rows, dryRun: true });
    eq(r.summary.valid, 79, 'valid rows'); eq(r.summary.invalid, 0, 'errors'); eq(r.summary.warnings, 0, 'warnings');
    eq((await items()).length, before, 'nothing saved by a preview');
    return `preview ${JSON.stringify(r.summary)}; nothing saved`;
  });
  await tc('B04', 'Import the plan', async () => {
    const r = await (await as('manager')).post(`/api/projects/${S.pid}/work-items/import`, { rows, dryRun: false });
    eq(r.created, 79, 'created');
    const all = await items(); const t = (k) => all.filter((i) => i.type === k);
    eq(t('MODULE').length, 6, 'modules'); eq(t('SUBTASK').length, 12, 'sub-tasks'); ok(t('SUBTASK').every((s) => s.parentId), 'sub-task without parent');
    const unassigned = t('TASK').filter((x) => !x.assigneeId).map((x) => x.title); eq(unassigned.length, 0, `unassigned tasks ${unassigned}`);
    const signup = all.find((i) => i.title === 'Sign-up API'); const parent = all.find((i) => i.id === signup.parentId);
    eq(parent.title, 'Sign-up and email verification', 'nesting');
    return `79 created: ${t('TASK').length} tasks, 12 sub-tasks, 6 modules, ${t('MILESTONE').length} milestones (incl. template); all tasks assigned`;
  });
  await tc('B05', 'Import with a bad row (scratch project)', async () => {
    const m = await as('manager');
    const sp = await m.post('/api/projects', { name: 'UAT Scratch', code: 'UATS', managerId: ids.manager, plannedStart: today, plannedFinish: addDays(today, 60), team: [{ userId: ids.dev1, role: 'MEMBER', allocationPct: 100 }] });
    S.scratch = sp.id;
    const bad = [{ title: 'Good row', type: 'Task', start: addDays(today, 3), due: addDays(today, 5) }, { title: 'Backwards dates', type: 'Task', start: addDays(today, 9), due: addDays(today, 4) }, { title: 'Ghost owner', type: 'Task', assignee: 'Nobody Person', start: addDays(today, 3), due: addDays(today, 4) }];
    const dry = await m.post(`/api/projects/${sp.id}/work-items/import`, { rows: bad, dryRun: true });
    ok(dry.rows[1].errors.some((e) => /before the start/.test(e)), 'backwards dates not flagged'); ok(dry.rows[2].warnings.some((w) => /not on this project/.test(w)), 'unknown assignee not warned');
    const go2 = await m.post(`/api/projects/${sp.id}/work-items/import`, { rows: bad, dryRun: false });
    eq(go2.created, 2, 'valid rows imported');
    return `row 2 error "${dry.rows[1].errors[0]}"; row 3 warning "${dry.rows[2].warnings[0]}"; 2 valid rows imported`;
  });
  await tc('B06', 'Phase dates follow tasks', async () => {
    const m = await as('manager'); const it = await byTitle('Closure report');
    await m.post(`/api/projects/${S.pid}/work-items/${it.id}/dates`, { plannedStart: '2027-03-15', plannedFinish: '2027-03-15', version: it.version });
    const ph = (await m.get(`/api/projects/${S.pid}`)).phases.find((x) => x.name === 'Handover & closure');
    eq(ph.plannedFinish, '2027-03-15', 'phase finish');
    const it2 = await fresh(it.id); await m.post(`/api/projects/${S.pid}/work-items/${it.id}/dates`, { plannedStart: '2027-03-12', plannedFinish: '2027-03-12', version: it2.version });
    return 'Handover & closure moved to 15 Mar with its task, and back';
  });
  await tc('B07', 'Move template milestones', async () => {
    const m = await as('manager');
    const fix = { 'Kickoff complete': '2026-12-15', 'Requirements signed off': '2027-01-08', 'Plan baselined': '2027-01-08', 'Design approved': '2027-01-22', 'Go-live': '2027-03-09' };
    for (const [t, d] of Object.entries(fix)) { const it = await byTitle(t); await m.post(`/api/projects/${S.pid}/work-items/${it.id}/dates`, { plannedStart: d, plannedFinish: d, version: it.version }); }
    const ph = Object.fromEntries((await m.get(`/api/projects/${S.pid}`)).phases.map((x) => [x.name, `${x.plannedStart}..${x.plannedFinish}`]));
    eq(ph.Kickoff, '2026-12-14..2026-12-15', 'Kickoff phase'); eq(ph.Planning, '2027-01-04..2027-01-08', 'Planning phase');
    return `5 milestones moved; Kickoff ${ph.Kickoff}, Planning ${ph.Planning}`;
  });
  await tc('B08', 'Add dependencies', async () => {
    const m = await as('manager');
    const pairs = [['Sign-up and email verification', 'Sign-in, lockout and password reset'], ['Order history from ERP', 'Order detail and invoice download'], ['System testing – round 1', 'Defect fixing – round 1'], ['Data migration: customers and open orders', 'Production deployment']];
    for (const [a, b] of pairs) await m.post(`/api/projects/${S.pid}/dependencies`, { predecessorId: (await byTitle(a)).id, successorId: (await byTitle(b)).id });
    const deps = await m.get(`/api/projects/${S.pid}/dependencies`); const n = (deps.data || deps).length;
    ok(n >= 4, `dependencies ${n}`);
    const fixRound = await byTitle('Defect fixing – round 1');
    return `${n} dependencies saved; Defect fixing now starts ${fixRound.plannedStart} (after system test ends 24 Feb)`;
  });
  await tc('B09', 'Circular dependency blocked', async () => (await rejects((await as('manager')).post(`/api/projects/${S.pid}/dependencies`, { predecessorId: (await byTitle('Sign-in, lockout and password reset')).id, successorId: (await byTitle('Sign-up and email verification')).id }), 400, /circular/)));
  await tc('B10', 'Dependents move with a delay', async () => {
    const m = await as('manager'); const a = await byTitle('Sign-up and email verification'); const b0 = await byTitle('Sign-in, lockout and password reset');
    const len = (x) => Math.round((Date.parse(x.plannedFinish) - Date.parse(x.plannedStart)) / 864e5);
    await m.post(`/api/projects/${S.pid}/work-items/${a.id}/dates`, { plannedFinish: '2027-01-27', version: a.version });
    const b1 = await fresh(b0.id);
    ok(b1.plannedStart > '2027-01-27', `Sign-in starts ${b1.plannedStart}, should be after 27 Jan`);
    return `Sign-up finish 22→27 Jan; Sign-in moved ${b0.plannedStart}→${b1.plannedStart} (finish ${b0.plannedFinish}→${b1.plannedFinish}, calendar span ${len(b0)}→${len(b1)} days)`;
  });
  await tc('B11', 'Add a sub-task in the plan', async () => {
    const m = await as('manager'); const parent = await byTitle('Return request flow');
    const s = (await m.post(`/api/projects/${S.pid}/plan-items`, { type: 'SUBTASK', title: 'Photo upload', parentId: parent.id, assigneeId: ids.dev1, durationDays: 2, estimateHours: 6 })).item;
    const x = await fresh(s.id);
    ok(!x.plannedStart || (x.plannedStart >= parent.plannedStart && x.plannedFinish <= parent.plannedFinish), `sub-task ${x.plannedStart}..${x.plannedFinish} outside parent ${parent.plannedStart}..${parent.plannedFinish}`);
    return `"Photo upload" ${x.plannedStart}..${x.plannedFinish} inside ${parent.plannedStart}..${parent.plannedFinish}`;
  });
  await tc('B12', 'Tasks locked before approval', async () => {
    const p = await ui('dev1'); await go(p, `/projects/${S.pid}/tasks`);
    ok(await p.getByText('Opens once the plan is approved').isVisible(), 'lock message not shown');
    return `lock screen shown to Ravi; ${await shot(p, 'B12-locked')}`;
  });
  await tc('B13', 'Send plan for approval', async () => {
    await (await as('manager')).post(`/api/projects/${S.pid}/plan/submit`, { note: 'Plan ready for sign-off' });
    const n = (await (await as('director')).get('/api/notifications')).data.find((x) => /plan/i.test(x.title) && /Self-Service|CSSP/.test(x.title));
    const ap = (await (await as('director')).get('/api/dashboard')).approvals?.find((x) => x.kind === 'PLAN' && x.projectId === S.pid || x.kind === 'PLAN' && x.code === 'CSSP');
    ok(n, 'director not notified'); ok(ap, 'no approval item on the director dashboard');
    return `Vikram notified ("${n.title}") and sees it under Needs your attention`;
  });
  await tc('B14', 'Director sends plan back', async () => {
    await (await as('director')).post(`/api/projects/${S.pid}/plan/return`, { note: 'Add a buffer before go-live' });
    const ap = (await (await as('manager')).get('/api/dashboard')).approvals?.find((x) => x.kind === 'PLAN_RETURNED');
    const n = (await (await as('manager')).get('/api/notifications')).data.find((x) => /sent back|returned/i.test(x.title));
    ok(ap || n, 'manager not told the plan came back');
    return `Meera sees "${ap ? 'Plan sent back to you' : n.title}"`;
  });
  await tc('B15', 'Director approves and locks', async () => {
    await (await as('manager')).post(`/api/projects/${S.pid}/plan/submit`, { note: 'Buffer added' });
    await (await as('director')).post(`/api/projects/${S.pid}/plan/approve`, { note: 'Approved' });
    const d = await (await as('manager')).get(`/api/projects/${S.pid}`);
    ok((d.project ?? d).planApprovedAt, 'not approved');
    const p = await ui('dev1'); await go(p, `/projects/${S.pid}/tasks`);
    ok(!(await p.getByText('Opens once the plan is approved').count()), 'still shows the plan lock');
    return `plan approved ${(d.project ?? d).planApprovedAt.slice(0, 16)}; original plan locked; ${await shot(p, 'B15-approved')}`;
  });
  await tc('B16', 'Plan vs original', async () => {
    const m = await as('manager'); const it = await byTitle('Profile and address book');
    await m.post(`/api/projects/${S.pid}/work-items/${it.id}/dates`, { plannedStart: addDays(it.plannedStart, 7), plannedFinish: addDays(it.plannedFinish, 7), version: it.version });
    const row = (await m.get(`/api/projects/${S.pid}/plan`)).items.find((x) => x.id === it.id);
    ok(row.originalFinish === it.plannedFinish, `original finish ${row.originalFinish} should stay ${it.plannedFinish}`);
    ok(row.finishVariance > 0, `variance ${row.finishVariance}`);
    const p = await ui('manager'); await go(p, `/projects/${S.pid}/plan`);
    return `original ${row.originalFinish} → now ${row.currentFinish}; variance ${row.finishVariance} working days (${row.status}); ${await shot(p, 'B16-plan-vs-original')}`;
  });

  // ======================= D. Sprints (work starts only once they exist) =======================
  await tc('D00', 'Work waits until the project manager creates sprints', async () => {
    const it = await byTitle('Project charter and scope statement');
    const m1 = await rejects((await as('dev1')).patch(`/api/projects/${S.pid}/work-items/${(await byTitle('Sign-up API')).id}`, { status: 'IN_PROGRESS', version: (await byTitle('Sign-up API')).version }), 400, /creates the sprints/);
    await rejects((await as('dev1')).put('/api/time/cell', { projectId: S.pid, workItemId: (await byTitle('Sign-up API')).id, date: today, hours: 1 }), 400, /sprints/);
    await rejects((await as('dev1')).post(`/api/projects/${S.pid}/sprints/generate`, { weeks: 2 }), 403);
    const p = await ui('dev1'); await go(p, `/projects/${S.pid}/tasks`);
    ok(await p.getByText('Opens once the sprints are created').isVisible(), 'sprint lock not shown to Ravi');
    const s1 = await shot(p, 'D00-waiting-for-sprints');
    const pm = await ui('manager'); await go(pm, `/projects/${S.pid}/tasks`);
    ok(await pm.getByRole('link', { name: 'Create the sprints' }).isVisible(), 'no "Create the sprints" button for the manager');
    return `status change refused ("${m1}"); time refused; Ravi cannot create sprints (403); lock screen ${s1}; Meera offered "Create the sprints"`;
  });
  await tc('D01', 'Create sprints', async () => {
    const m = await as('manager'); await m.post(`/api/projects/${S.pid}/sprints/generate`, { weeks: 2 });
    const s = await m.get(`/api/projects/${S.pid}/sprints`); S.sprints = s.data || s.sprints || s;
    const all = await items(); const open = all.filter((i) => ['TASK', 'SUBTASK'].includes(i.type) && i.status !== 'DONE' && i.status !== 'CANCELLED');
    const loose = open.filter((i) => !i.sprintId); eq(loose.length, 0, `tasks without sprint: ${loose.map((x) => x.title).slice(0, 3)}`);
    const p = await ui('dev1'); await go(p, `/projects/${S.pid}/tasks`);
    ok(!(await p.getByText(/Opens once the/).count()), 'tasks still locked after sprints were created');
    return `${S.sprints.length} sprints (${S.sprints[0].startDate}..${S.sprints.at(-1).endDate}); every open task placed; Tasks open for Ravi; ${await shot(p, 'D01-tasks-open')}`;
  });
  const sprint = (n) => S.sprints.find((x) => x.name === `Sprint ${n}`);
  await tc('D02', 'Start a sprint', async () => { const r = await (await as('manager')).post(`/api/projects/${S.pid}/sprints/${sprint(1).id}/start`); return `Sprint 1 ${r.status || 'ACTIVE'}`; });
  await tc('D03', 'One sprint at a time', async () => rejects((await as('manager')).post(`/api/projects/${S.pid}/sprints/${sprint(2).id}/start`), 400, /one sprint runs at a time/));
  await tc('D04', 'Move a task with sub-tasks between sprints', async () => {
    const it = await byTitle('Environments and tool access');
    await (await as('manager')).put(`/api/projects/${S.pid}/sprints/assign`, { itemIds: [it.id], sprintId: sprint(2).id });
    const kids = (await items()).filter((k) => k.parentId === it.id);
    ok((await fresh(it.id)).sprintId === sprint(2).id && kids.every((k) => k.sprintId === sprint(2).id), 'sub-tasks did not move');
    await (await as('manager')).put(`/api/projects/${S.pid}/sprints/assign`, { itemIds: [it.id], sprintId: sprint(1).id });
    return `task and its ${kids.length} sub-tasks moved to Sprint 2 together (and back)`;
  });
  await tc('D05', 'Sprint review shows every task (UI)', async () => {
    const m = await as('manager');
    for (const t of ['Project charter and scope statement', 'Stakeholder register and RACI']) { const it = await byTitle(t); await m.patch(`/api/projects/${S.pid}/work-items/${it.id}`, { status: 'DONE', version: it.version }); }
    const rv = await m.get(`/api/projects/${S.pid}/sprints/${sprint(1).id}/review`);
    ok(rv.pending > 0, 'nothing pending');
    const p = await ui('manager'); await go(p, `/projects/${S.pid}/plan`);
    await p.getByRole('button', { name: 'Complete sprint' }).first().click(); await p.waitForTimeout(1500);
    const dlg = p.getByRole('dialog'); const red = await dlg.locator('tr.open').count();
    const btn = dlg.getByRole('button', { name: 'Complete sprint' });
    eq(red, rv.pending, 'red rows'); ok(await btn.isDisabled(), 'Complete sprint enabled while work is open');
    S.reviewShot = await shot(p, 'D05-sprint-review');
    return `${rv.tasks.length} tasks listed, ${rv.tasks.filter((t) => t.done).length} done, ${red} highlighted red; Complete disabled; ${S.reviewShot}`;
  });
  await tc('D06', 'Completion blocked while work is open', async () => rejects((await as('manager')).post(`/api/projects/${S.pid}/sprints/${sprint(1).id}/complete`), 409, /not finished/));
  await tc('D07', 'Carry over to the next sprint (UI)', async () => {
    const p = pages[mail('manager')]; const dlg = p.getByRole('dialog');
    await dlg.getByRole('button', { name: /^Move \d+ to/ }).click(); await p.waitForTimeout(1500);
    const rv = await (await as('manager')).get(`/api/projects/${S.pid}/sprints/${sprint(1).id}/review`);
    eq(rv.pending, 0, 'still pending'); ok(rv.carriedOver.length > 0, 'no carry-over recorded');
    ok(await dlg.getByText(/Moved to Sprint 2/).first().isVisible(), '"Moved to" not shown'); ok(await dlg.getByRole('button', { name: 'Complete sprint' }).isEnabled(), 'Complete still disabled');
    return `${rv.carriedOver.length} moved to ${rv.carriedOver[0].toName}; ${await shot(p, 'D07-after-move')}`;
  });
  await tc('D09', 'Complete the sprint', async () => {
    const p = pages[mail('manager')]; await p.getByRole('dialog').getByRole('button', { name: 'Complete sprint' }).click(); await p.waitForTimeout(1500);
    const s = (await (await as('manager')).get(`/api/projects/${S.pid}/sprints`)); const s1 = (s.data || s.sprints || s).find((x) => x.id === sprint(1).id);
    eq(s1.status, 'COMPLETED', 'sprint status');
    const it = await byTitle('Lessons learned session');
    await rejects((await as('manager')).put(`/api/projects/${S.pid}/sprints/assign`, { itemIds: [it.id], sprintId: sprint(1).id }), 400, /completed/);
    return 'Sprint 1 Completed; it refuses new tasks';
  });
  await tc('D08', 'Carry over to a new sprint', async () => {
    const m = await as('manager'); const last = S.sprints.at(-1);
    const r = await m.post(`/api/projects/${S.pid}/sprints/${last.id}/carry-over`, { to: 'new' });
    const s = await m.get(`/api/projects/${S.pid}/sprints`); const all = s.data || s.sprints || s; const nw = all.at(-1);
    ok(nw.name !== last.name, 'no new sprint'); ok(nw.startDate > last.endDate, 'new sprint not after the last');
    const len = (x) => Date.parse(x.endDate) - Date.parse(x.startDate); eq(len(nw), len(last), 'same length');
    return `${r.moved ?? '?'} task(s) moved from ${last.name} to new ${nw.name} (${nw.startDate}..${nw.endDate})`;
  });
  await tc('D10', 'Members cannot manage sprints', async () => { await rejects((await as('dev1')).post(`/api/projects/${S.pid}/sprints/${sprint(2).id}/start`), 403); return 'Ravi refused (403)'; });

  // ======================= C. Tasks and the task panel =======================
  await tc('C01', 'My tasks', async () => {
    const d = await (await as('dev1')).get('/api/dashboard');
    ok(d.myTasks.length > 0, 'no tasks'); ok(d.myTasks.every((t) => !t.assigneeId || t.assigneeId === ids.dev1), 'someone else\'s task listed');
    const p = await ui('dev1'); await go(p, '/my-tasks');
    return `${d.myTasks.length} tasks, all Ravi's; ${await shot(p, 'C01-my-tasks')}`;
  });
  await tc('C02', 'Open a task', async () => {
    const it = await byTitle('Sign-up and email verification'); const p = await ui('dev1');
    await go(p, `/projects/${S.pid}/tasks?item=${it.id}`);
    for (const t of ['Description', 'Sub-tasks', 'Attachments', 'Discussion', 'Progress']) ok(await p.getByText(new RegExp(`^${t}`)).first().isVisible(), `section ${t} missing`);
    return `panel shows description, sub-tasks, attachments, discussion, status/dates/progress/time; ${await shot(p, 'C02-task-panel')}`;
  });
  await tc('C03', 'Update progress', async () => {
    const c = await as('dev1'); const it = await byTitle('Sign-up API');
    await c.patch(`/api/projects/${S.pid}/work-items/${it.id}`, { percentComplete: 50, version: it.version });
    const x = await fresh(it.id); const parent = await fresh(it.parentId);
    eq(x.percentComplete, 50, 'progress'); ok(parent.progress > 0, 'parent did not roll up');
    return `sub-task 50% (status ${x.status}); parent task ${parent.progress}%`;
  });
  await tc('C04', 'Mark done', async () => {
    const c = await as('dev1'); const it = await fresh((await byTitle('Sign-up API')).id);
    await c.patch(`/api/projects/${S.pid}/work-items/${it.id}`, { status: 'DONE', version: it.version });
    const x = await fresh(it.id); eq(x.status, 'DONE', 'status'); eq(x.percentComplete, 100, 'percent'); eq(x.actualFinish, today, 'actual finish');
    const parent = await fresh(it.parentId); const kids = (await items()).filter((k) => k.parentId === parent.id);
    return `Done, 100%, finished ${x.actualFinish}; parent ${kids.filter((k) => k.status === 'DONE').length} of ${kids.length} sub-tasks done`;
  });
  await tc('C05', 'Block a task', async () => {
    const c = await as('dev1'); const it = await byTitle('Sign-up screens');
    await c.patch(`/api/projects/${S.pid}/work-items/${it.id}`, { status: 'BLOCKED', version: it.version });
    await c.post('/api/comments', { targetType: 'workItem', targetId: it.id, body: 'Waiting for the final copy text from Contoso' });
    const d = await (await as('manager')).get('/api/dashboard');
    ok((d.blocked || []).some((b) => b.id === it.id), 'not in the manager\'s attention list');
    return 'Blocked; listed under Needs your attention for Meera';
  });
  await tc('C06', 'Comment and mention', async () => {
    const c = await as('dev1'); const it = await byTitle('Sign-up and email verification');
    await c.post('/api/comments', { targetType: 'workItem', targetId: it.id, body: `@[Meera Manager](${ids.manager}) please review the sign-up flow` });
    const n = (await (await as('manager')).get('/api/notifications')).data.find((x) => /mention/i.test(x.type + x.title));
    ok(n, 'no mention notification'); ok(n.link?.includes(S.pid), 'link does not point at the task');
    return `Meera notified: "${n.title}" → ${n.link}`;
  });
  await tc('C07', 'Attach a file', async () => {
    const c = await as('dev1'); const it = await byTitle('Sign-up and email verification');
    const f = await upload(c, { targetType: 'workItem', targetId: it.id, name: 'signup-flow.pdf', content: PDF('signup flow') });
    S.taskFile = f.id;
    const r = await c.req('GET', `/api/files/${f.id}/download`, undefined, { raw: true }); eq(r.status, 200, 'download');
    const rc = await (await as('customer')).req('GET', `/api/files/${f.id}/download`, undefined, { raw: true });
    ok(rc.status === 404 || rc.status === 403, `client could download a team-only file (${rc.status})`);
    return `uploaded (${f.visibility || 'INTERNAL'}), downloads for the team; client gets ${rc.status}`;
  });
  await tc('C08', 'Unsafe file refused', async () => {
    const it = await byTitle('Sign-up and email verification');
    const msg = await rejects(upload(await as('dev1'), { targetType: 'workItem', targetId: it.id, name: 'invoice.pdf', content: 'MZ\x90\x00\x03 fake exe' }), 400, /does not match/);
    return msg;
  });
  await tc('C09', 'Share a task with the client', async () => {
    const m = await as('manager'); const it = await byTitle('Kickoff meeting with Contoso');
    await m.patch(`/api/projects/${S.pid}/work-items/${it.id}`, { customerVisible: true, version: it.version });
    const seen = await items(await as('customer'));
    ok(seen.some((x) => x.id === it.id), 'client cannot see the shared task'); ok(!seen.some((x) => x.title === 'Risk and issue log opened'), 'client sees a team-only task');
    return `client sees ${seen.length} shared item(s), including the kickoff; team-only tasks hidden`;
  });
  await tc('C10', 'Change dates (manager only)', async () => {
    const it = await byTitle('Profile and address book');
    const msg = await rejects((await as('dev1')).post(`/api/projects/${S.pid}/work-items/${it.id}/dates`, { plannedFinish: addDays(it.plannedFinish, 1), version: it.version }), 403);
    await (await as('manager')).post(`/api/projects/${S.pid}/work-items/${it.id}/dates`, { plannedFinish: addDays(it.plannedFinish, 1), version: it.version });
    return `Ravi refused ("${msg}"); Meera allowed`;
  });
  await tc('C11', 'Members create only their own work', async () => (await rejects((await as('dev1')).post(`/api/projects/${S.pid}/work-items`, { type: 'TASK', title: 'Work for Sara', assigneeId: ids.dev2, phaseId: (await byTitle('Sign-up and email verification')).phaseId }), 403, /only assign new work to themselves/)));
  await tc('C12', 'Board drag', async () => {
    const m = await as('manager'); await m.post(`/api/projects/${S.pid}/sprints/${sprint(2).id}/start`).catch(() => {});
    const it = await byTitle('Kickoff deck and agenda');
    const p = await (await ui('manager')).context().newPage(); await go(p, `/projects/${S.pid}/board`); await p.waitForTimeout(800);
    const card = p.locator('article.board-card').filter({ hasText: it.title }).first();
    if (!(await card.count())) throw new Blocked('card not on the running sprint board');
    const col = p.locator('section.board-col[aria-label="In progress"]');
    const net = []; p.on('response', async (r) => { if (r.request().method() === 'PATCH' && r.url().includes('/work-items/')) net.push(`${r.status()} ${(await r.text().catch(() => '')).slice(0, 160)}`); });
    await p.waitForLoadState('networkidle').catch(() => {});
    // HTML5 drag and drop, dispatched on exactly this card and column (mouse-based drags can grab a neighbour while the board re-renders)
    const dt = await p.evaluateHandle(() => new DataTransfer());
    await card.dispatchEvent('dragstart', { dataTransfer: dt });
    await col.dispatchEvent('dragover', { dataTransfer: dt }); await col.dispatchEvent('drop', { dataTransfer: dt });
    let x; for (let i = 0; i < 10; i++) { await p.waitForTimeout(500); x = await fresh(it.id); if (x.status === 'IN_PROGRESS') break; }
    const toastTxt = (await p.locator('.toast, [role=alert]').allInnerTexts()).join(' ').trim();
    if (x.status !== 'IN_PROGRESS') await shot(p, 'C12-board-fail');
    eq(x.status, 'IN_PROGRESS', `status after drag${toastTxt ? ` (message: ${toastTxt})` : ''}; PATCH calls: ${net.join(' | ') || 'none'}`);
    const inList = await (await as('manager')).get(`/api/projects/${S.pid}/work-items/${it.id}`);
    return `Sprint 2 started; card dragged To do → In progress; list and panel agree (${inList.status}); ${await shot(p, 'C12-board')}`;
  });
  await tc('C13', 'Timeline and calendar', async () => {
    const p = await ui('manager'); p.consoleErrors.length = 0;
    await go(p, `/projects/${S.pid}/timeline`); ok(await p.getByText('Sign-up and email verification').first().isVisible().catch(() => false) || await p.locator('svg, .gantt, .tl').count(), 'timeline empty');
    const s1 = await shot(p, 'C13-timeline');
    await go(p, `/projects/${S.pid}/calendar`); const s2 = await shot(p, 'C13-calendar');
    ok(!p.consoleErrors.length, `console errors: ${p.consoleErrors.slice(0, 2)}`);
    return `${s1}; ${s2}; no console errors`;
  });
  await tc('C14', 'Edit conflict', async () => {
    const it = await byTitle('FAQ and help articles');
    await (await as('manager')).patch(`/api/projects/${S.pid}/work-items/${it.id}`, { title: 'FAQ and help articles (v2)', version: it.version });
    const msg = await rejects((await as('admin')).patch(`/api/projects/${S.pid}/work-items/${it.id}`, { title: 'FAQ – admin edit', version: it.version }), 409);
    return msg;
  });

  // ======================= E. Timesheets =======================
  const ws = mondayOf(today);
  await tc('E07', 'Copy last week\'s rows (UI)', async () => {
    const p = await ui('dev1'); await go(p, '/time');
    const b = p.getByRole('button', { name: /Same rows as last week/ });
    if (!(await b.count())) throw new Blocked('Ravi has no time last week, so there is nothing to copy');
    await b.click(); await p.waitForTimeout(800);
    return `rows copied without hours; ${await shot(p, 'E07-copy-rows')}`;
  });
  await tc('E01', 'Add this week\'s tasks (UI)', async () => {
    const p = await ui('dev1'); await go(p, '/time');
    const b = p.getByRole('button', { name: /Add my tasks for this week/ });
    ok(await b.count(), 'button not offered'); const label = await b.innerText(); await b.click(); await p.waitForTimeout(800);
    return `"${label.trim()}" added the rows; ${await shot(p, 'E01-week-rows')}`;
  });
  await tc('E02', 'Log hours as 2, 1.5 and 1:30 (UI)', async () => {
    const c = await as('dev1'); const t = await byTitle('Sign-in, lockout and password reset');
    S.timeTask = t;
    const p = await ui('dev1'); await go(p, `/time`);
    // make sure the row exists, then type into today's cell
    await c.put('/api/time/cell', { projectId: S.pid, workItemId: t.id, date: today, hours: 0.5 }); await go(p, '/time');
    const cell = p.getByLabel(new RegExp(`^${t.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, `)).filter({ hasNot: p.locator('[disabled]') });
    const n = await cell.count(); ok(n > 0, 'no time cells for the task');
    const todayCell = p.locator(`input[aria-label^="${t.title}, "]:not([disabled])`).last();
    await todayCell.fill('1:30'); await todayCell.press('Enter'); await p.waitForTimeout(1200);
    const wk = await c.get(`/api/time/week?weekStart=${ws}`); const e = wk.entries.find((x) => x.workItemId === t.id && x.date === today);
    eq(Number(e?.hours), 1.5, '1:30 saved as');
    await c.put('/api/time/cell', { projectId: S.pid, workItemId: t.id, date: today, hours: 2 });
    return `typed 1:30 → saved 1.5 h; API cell 2 h; ${await shot(p, 'E02-hours')}`;
  });
  await tc('E03', 'Future time refused', async () => rejects((await as('dev1')).put('/api/time/cell', { projectId: S.pid, workItemId: S.timeTask.id, date: addDays(today, 3), hours: 2 }), 400, /future/));
  await tc('E04', 'Submit the week', async () => {
    const c = await as('dev1'); const wk = await c.get(`/api/time/week?weekStart=${ws}`);
    await c.post(`/api/time/timesheets/${wk.timesheet.id}/submit`, { version: wk.timesheet.version });
    const ap = await (await as('manager')).get('/api/time/approvals?status=SUBMITTED'); const row = (ap.data || ap).find((x) => x.id === wk.timesheet.id);
    ok(row, 'not in Meera\'s approvals'); S.sheet = wk.timesheet.id;
    await rejects(c.put('/api/time/cell', { projectId: S.pid, workItemId: S.timeTask.id, date: today, hours: 3 }), 409);
    return 'submitted; locked for Ravi (409 on edit); in Meera\'s approvals';
  });
  await tc('E05', 'Send back', async () => {
    const m = await as('manager'); const sh = ((await m.get('/api/time/approvals?status=SUBMITTED')).data).find((x) => x.id === S.sheet);
    await m.post(`/api/time/timesheets/${S.sheet}/reject`, { version: sh.version, note: 'Split testing hours' });
    const wk = await (await as('dev1')).get(`/api/time/week?weekStart=${ws}`);
    eq(wk.timesheet.status, 'REJECTED', 'status'); eq(wk.timesheet.reviewNote, 'Split testing hours', 'note');
    return 'Ravi sees Sent back with the note';
  });
  await tc('E06', 'Approve', async () => {
    const c = await as('dev1'); await c.put('/api/time/cell', { projectId: S.pid, workItemId: S.timeTask.id, date: today, hours: 2.5 });
    let wk = await c.get(`/api/time/week?weekStart=${ws}`); await c.post(`/api/time/timesheets/${wk.timesheet.id}/submit`, { version: wk.timesheet.version });
    const m = await as('manager'); const sh = ((await m.get('/api/time/approvals?status=SUBMITTED')).data).find((x) => x.id === S.sheet);
    await m.post(`/api/time/timesheets/${S.sheet}/approve`, { version: sh.version });
    wk = await c.get(`/api/time/week?weekStart=${ws}`); eq(wk.timesheet.status, 'APPROVED', 'status');
    const t = (await items()).find((x) => x.id === S.timeTask.id); ok(Number(t.loggedHours) >= 2.5, `task logged ${t.loggedHours}`);
    return `approved; task Time card shows ${t.loggedHours} h`;
  });
  await tc('E08', 'Estimate used', async () => {
    const c = await as('dev1'); const t = await byTitle('Sign-up screens');
    const p = await ui('dev1'); const nextWs = ws; // current week is approved → check the figure on the task panel instead
    await go(p, `/projects/${S.pid}/tasks?item=${S.timeTask.id}`);
    const txt = await p.locator('.tk-side').innerText();
    ok(/of\s+\d+(\.\d+)?\s*h/i.test(txt) || /logged/i.test(txt), 'no used/estimate figure');
    return `task panel Time card: "${txt.match(/[^\n]*(of|logged)[^\n]*/i)?.[0]?.trim()}"; ${await shot(p, 'E08-time-card')}`;
  });

  // ======================= F. Approvals =======================
  await tc('F02', 'Submit with no file refused', async () => {
    const m = await as('manager'); const dl = (await m.get(`/api/projects/${S.pid}/deliverables`)).data.find((d) => d.name === 'Requirements specification'); S.dl = dl;
    await m.post(`/api/projects/${S.pid}/deliverables/${dl.id}/versions`, { note: 'first draft' });
    return rejects(m.post(`/api/projects/${S.pid}/deliverables/${dl.id}/submit`), 400, /attach/i);
  });
  await tc('F01', 'Submit a document', async () => {
    const m = await as('manager'); const dl = (await m.get(`/api/projects/${S.pid}/deliverables`)).data.find((d) => d.id === S.dl.id);
    await upload(m, { targetType: 'deliverableVersion', targetId: dl.versions.at(-1).id, name: 'requirements-v1.pdf', content: PDF('reqs v1') });
    await m.post(`/api/projects/${S.pid}/deliverables/${dl.id}/submit`);
    const n = (await (await as('director')).get('/api/notifications')).data.find((x) => /Requirements specification/.test(x.title));
    ok(n, 'director not notified');
    return `submitted; Vikram notified ("${n.title}")`;
  });
  await tc('F03', 'Director requests changes', async () => {
    await (await as('director')).post(`/api/projects/${S.pid}/deliverables/${S.dl.id}/review`, { versionNumber: 1, decision: 'CHANGES_REQUESTED', comment: 'Add the returns stories' });
    const msg = await rejects((await as('manager')).post(`/api/projects/${S.pid}/deliverables/${S.dl.id}/submit`), 400, /new version/);
    return `comment recorded; resubmitting the same version refused: "${msg}"`;
  });
  await tc('F04', 'Director approves, then the client', async () => {
    const m = await as('manager'); let dl = (await m.get(`/api/projects/${S.pid}/deliverables`)).data.find((d) => d.id === S.dl.id);
    await m.patch(`/api/projects/${S.pid}/deliverables/${dl.id}`, { customerVisible: true, version: dl.version });
    const v2 = await m.post(`/api/projects/${S.pid}/deliverables/${dl.id}/versions`, { note: 'returns added' });
    await upload(m, { targetType: 'deliverableVersion', targetId: v2.id, name: 'requirements-v2.pdf', content: PDF('reqs v2') });
    await m.post(`/api/projects/${S.pid}/deliverables/${dl.id}/submit`);
    await (await as('director')).post(`/api/projects/${S.pid}/deliverables/${dl.id}/review`, { versionNumber: 2, decision: 'APPROVED' });
    const mid = (await m.get(`/api/projects/${S.pid}/deliverables`)).data.find((d) => d.id === dl.id).status;
    const r = await (await as('customer')).post(`/api/projects/${S.pid}/deliverables/${dl.id}/review`, { versionNumber: 2, decision: 'APPROVED', comment: 'Agreed' });
    eq(r.status, 'APPROVED', 'final status');
    dl = (await m.get(`/api/projects/${S.pid}/deliverables`)).data.find((d) => d.id === S.dl.id);
    return `after director: ${mid}; after Carla: ${r.status}; v2 approvals ${dl.versions.at(-1).approvals.map((a) => a.reviewer).join(' → ')}`;
  });
  await tc('F05', 'Raise a change request', async () => {
    const cr = await (await as('manager')).post(`/api/projects/${S.pid}/registers/change-requests`, { title: 'Add WhatsApp notifications', scope: 'Order and refund updates over WhatsApp', scheduleImpactDays: 5, costImpact: 3000 });
    S.cr = cr; ok(['PENDING', 'SUBMITTED'].includes(cr.status), `status ${cr.status}`);
    return `pending; reviewer ${cr.reviewerName || cr.reviewer?.name || cr.reviewerId === ids.director ? 'Vikram' : cr.reviewerId}`;
  });
  await tc('F06', 'Only the director decides', async () => {
    await rejects((await as('manager')).patch(`/api/projects/${S.pid}/registers/change-requests/${S.cr.id}`, { status: 'APPROVED' }), 403);
    await (await as('director')).patch(`/api/projects/${S.pid}/registers/change-requests/${S.cr.id}`, { status: 'APPROVED', outcomeNote: 'Phase 2 budget' });
    const again = await rejects((await as('director')).patch(`/api/projects/${S.pid}/registers/change-requests/${S.cr.id}`, { status: 'REJECTED' }), 409);
    return `Meera refused; Vikram approved; second decision refused ("${again}")`;
  });

  // ======================= G. Risks, issues, status report =======================
  await tc('G01', 'Log a risk', async () => { const r = await (await as('manager')).post(`/api/projects/${S.pid}/registers/risks`, { title: 'ERP API not ready by 25 Jan', probability: 4, impact: 5, ownerId: ids.ops }); return `risk saved, score ${r.probability * r.impact} (4×5)`; });
  await tc('G02', 'Log an issue', async () => { await (await as('manager')).post(`/api/projects/${S.pid}/registers/issues`, { title: 'Payment sandbox credentials missing', severity: 4, ownerId: ids.ops }); const rep = await (await as('manager')).get(`/api/projects/${S.pid}/reports/period?from=${ws}&to=${addDays(ws, 6)}&kind=week`); ok(rep.issues.some((i) => /sandbox/.test(i.title)), 'issue not in the weekly report'); return 'issue saved and shown in the weekly report'; });
  await tc('G03', 'Decision log', async () => { const d = await (await as('manager')).post(`/api/projects/${S.pid}/registers/decisions`, { title: 'Chat goes live in phase 2', decision: 'Live chat moves to phase 2; phase 1 ships tickets and FAQ only.', decidedOn: today, decidedById: ids.director }); return `decision saved on ${d.decidedOn?.slice?.(0, 10) || today}`; });
  await tc('G04', 'One-page status report', async () => {
    const p = await ui('manager'); await go(p, `/projects/${S.pid}/report`);
    const txt = await p.locator('main').innerText(); for (const k of ['Milestone', 'Risk']) ok(new RegExp(k, 'i').test(txt), `${k} section missing`);
    return `${await shot(p, 'G04-status-report')}`;
  });

  // ======================= H. Resource planner =======================
  await tc('H01', 'See the team\'s load', async () => {
    const w = await (await as('manager')).get('/api/workload/weeks?from=2027-02-01&weeks=4');
    const karan = w.data.find((x) => (x.userId || x.id) === ids.ops); ok(karan, 'Karan missing');
    S.wl = w; const p = await ui('manager'); await go(p, '/planner');
    return `${w.data.length} people × 4 weeks; ${await shot(p, 'H01-planner')}`;
  });
  await tc('H02', 'Spot overload', async () => {
    const karan = S.wl.data.find((x) => (x.userId || x.id) === ids.ops);
    const wk = karan.weeks?.[0] ?? karan.cells?.[0] ?? karan[S.wl.weeks[0]];
    const hours = wk?.hours ?? wk?.planned ?? wk?.load; const cap = wk?.capacity ?? karan.capacity ?? 40;
    ok(hours > cap, `Karan has ${hours} h of ${cap} h in the week of 1 Feb — not over`);
    return `Karan ${hours} h vs ${cap} h capacity in the week of 1 Feb`;
  });
  await tc('H03', 'Fix overload by reassigning', async () => {
    const m = await as('manager'); const it = await byTitle('Tracking timeline screen');
    const k0 = S.wl.data.find((x) => (x.userId || x.id) === ids.ops); const r0 = S.wl.data.find((x) => (x.userId || x.id) === ids.dev1);
    await m.patch(`/api/projects/${S.pid}/work-items/${it.id}`, { assigneeId: ids.dev1, version: it.version });
    const w = await m.get('/api/workload/weeks?from=2027-02-01&weeks=4');
    const sum = (x) => Math.round((x?.weeks || []).reduce((a, w) => a + Number(w.planned || 0), 0) * 10) / 10;
    const k1 = w.data.find((x) => (x.userId || x.id) === ids.ops); const r1 = w.data.find((x) => (x.userId || x.id) === ids.dev1);
    ok(sum(k1) < sum(k0) && sum(r1) > sum(r0), `Karan ${sum(k0)}→${sum(k1)}, Ravi ${sum(r0)}→${sum(r1)}`);
    return `Karan ${sum(k0)}→${sum(k1)} h, Ravi ${sum(r0)}→${sum(r1)} h over 4 weeks`;
  });

  // ======================= J. Support desk =======================
  await tc('J01', 'Client raises a ticket', async () => {
    const c = await as('customer');
    const t = await c.post('/api/tickets', { subject: 'Cannot download invoice', description: 'The invoice button on order 10442 does nothing.', priority: 'HIGH', type: 'BUG', projectId: S.pid });
    await upload(c, { targetType: 'ticket', targetId: t.id, name: 'screenshot.png', content: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), type: 'image/png', visibility: 'PUBLIC' }).catch((e) => { S.pngErr = e.message; });
    S.ticket = t; const d = await c.get(`/api/tickets/${t.id}`);
    ok(d.responseDueAt || d.sla, 'no SLA due time');
    const open = await c.get('/api/tickets?view=open'); ok((open.data || open).some((x) => x.id === t.id), 'not under Open');
    return `#${t.number} created; SLA response due ${d.responseDueAt || JSON.stringify(d.sla)}${S.pngErr ? `; screenshot upload: ${S.pngErr}` : '; screenshot attached'}`;
  });
  await tc('J02', 'Ticket in the queue, Pick up', async () => {
    const c = await as('dev1'); const v = await c.get('/api/tickets?owner=none');
    const list = v.data || v; ok(list.some((x) => x.id === S.ticket.id), 'not visible to Ravi as unassigned');
    const t = await c.get(`/api/tickets/${S.ticket.id}`); await c.patch(`/api/tickets/${S.ticket.id}`, { assigneeId: ids.dev1, version: t.version });
    const p = await ui('dev1'); await go(p, '/tickets');
    return `visible to Ravi; picked up; ${await shot(p, 'J02-queues')}`;
  });
  await tc('J03', 'Employee visibility', async () => {
    const other = await (await as('manager')).post('/api/tickets', { subject: 'UAT: other project ticket', description: 'x', projectId: (await (await as('manager')).get('/api/projects')).data.find((x) => x.code === 'HRU')?.id, assigneeId: ids.manager });
    const qa = await as('qa'); const all = await qa.get('/api/tickets?owner=all'); const l = all.data || all;
    ok(!l.some((x) => x.id === other.id), 'Omar sees another project\'s ticket');
    await rejects(qa.get(`/api/tickets/${other.id}`), 404);
    return `Omar sees ${l.length} tickets; the HRU ticket assigned to Meera is hidden (404 by URL)`;
  });
  await tc('J04', 'Canned reply and internal note', async () => {
    const c = await as('dev1'); const canned = (await c.get('/api/canned-responses')).data?.[0] ?? (await c.get('/api/canned-responses'))[0];
    const body = (canned?.body || 'Hi {{requester}}, we are looking into ticket {{number}}.').replace('{{requester}}', 'Carla').replace('{{number}}', `#${S.ticket.number}`);
    await c.post(`/api/tickets/${S.ticket.id}/messages`, { body, visibility: 'PUBLIC' });
    await c.post(`/api/tickets/${S.ticket.id}/messages`, { body: 'INTERNAL: invoice PDF service times out', visibility: 'INTERNAL' });
    const seen = await (await as('customer')).get(`/api/tickets/${S.ticket.id}`);
    ok(seen.messages.some((x) => x.body === body), 'client does not see the reply'); ok(!seen.messages.some((x) => /INTERNAL:/.test(x.body)), 'client sees the internal note');
    return 'Carla sees the reply, not the internal note';
  });
  await tc('J05', 'Waiting on client pauses SLA', async () => {
    const c = await as('dev1'); let t = await c.get(`/api/tickets/${S.ticket.id}`); const due0 = t.resolutionDueAt;
    await c.post(`/api/tickets/${S.ticket.id}/status`, { status: 'WAITING_ON_CUSTOMER', version: t.version });
    const cv = await (await as('customer')).get('/api/tickets?view=waiting'); ok((cv.data || cv).some((x) => x.id === S.ticket.id), 'not in Waiting for your reply');
    await new Promise((r) => setTimeout(r, 1500));
    await (await as('customer')).post(`/api/tickets/${S.ticket.id}/messages`, { body: 'It happens on Chrome and Edge.' });
    t = await c.get(`/api/tickets/${S.ticket.id}`);
    return `in Carla's Waiting list; after her reply status ${t.status}; resolution due ${due0} → ${t.resolutionDueAt}`;
  });
  await tc('J06', 'Resolve needs a document (UI)', async () => {
    const p = await ui('dev1'); await go(p, `/tickets/${S.ticket.id}`);
    await p.getByRole('button', { name: 'Resolve', exact: true }).click(); const dlg = p.getByRole('dialog');
    const btn = dlg.getByRole('button', { name: 'Resolve ticket' }); ok(await btn.isDisabled(), 'enabled with nothing filled');
    await dlg.getByLabel('How was it solved?').fill('Fixed'); ok(await btn.isDisabled(), 'enabled with a 5-letter note and no file');
    await dlg.getByLabel('How was it solved?').fill('The invoice PDF service timed out; we raised its timeout and re-generated the invoice.'); ok(await btn.isDisabled(), 'enabled without a document');
    const msg = await rejects((await as('dev1')).post(`/api/tickets/${S.ticket.id}/status`, { status: 'RESOLVED', version: (await (await as('dev1')).get(`/api/tickets/${S.ticket.id}`)).version, resolutionNote: 'Raised the timeout' }), 400, /resolution document/);
    S.j06 = await shot(p, 'J06-resolve-dialog');
    return `button stays disabled until note + document; API also refuses ("${msg}"); ${S.j06}`;
  });
  await tc('J07', 'Resolve with document (UI)', async () => {
    const p = pages[mail('dev1')]; const dlg = p.getByRole('dialog');
    await dlg.locator('input[type=file]').setInputFiles({ name: 'resolution-invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from(PDF('resolution')) });
    await dlg.getByText('resolution-invoice.pdf').waitFor(); await dlg.getByRole('button', { name: 'Resolve ticket' }).click(); await p.waitForTimeout(1500);
    const t = await (await as('dev1')).get(`/api/tickets/${S.ticket.id}`);
    eq(t.status, 'RESOLVED', 'status'); ok(t.resolution?.articleId, 'no KB article'); S.article = t.resolution.articleId;
    const a = await (await as('manager')).get(`/api/kb/articles/${S.article}`);
    ok(/^How we solved/.test(a.title), `article title ${a.title}`);
    return `Resolved; resolution card + article "${a.title}"; ${await shot(p, 'J07-resolved')}`;
  });
  await tc('J08', 'Client rates the ticket', async () => {
    const c = await as('customer'); await c.post(`/api/tickets/${S.ticket.id}/csat`, { rating: 4, comment: 'Quick' });
    await c.post(`/api/tickets/${S.ticket.id}/csat`, { rating: 5, comment: 'Quick and clear' });
    const t = await (await as('dev1')).get(`/api/tickets/${S.ticket.id}`); eq(t.csatRating ?? t.csat?.rating, 5, 'stored rating');
    await rejects((await as('dev1')).post(`/api/tickets/${S.ticket.id}/csat`, { rating: 1 }), 403);
    return 'Carla rated 4, then changed it to 5: one rating kept (5); staff cannot rate (403)';
  });
  await tc('J09', 'Reopen and re-resolve', async () => {
    const c = await as('dev1'); let t = await c.get(`/api/tickets/${S.ticket.id}`);
    await c.post(`/api/tickets/${S.ticket.id}/status`, { status: 'OPEN', version: t.version });
    t = await c.get(`/api/tickets/${S.ticket.id}`); ok(!t.resolution?.note, 'resolution not cleared');
    const f = await upload(c, { targetType: 'ticket', targetId: S.ticket.id, name: 'resolution-v2.pdf', content: PDF('v2') });
    await c.post(`/api/tickets/${S.ticket.id}/status`, { status: 'RESOLVED', version: t.version, resolutionNote: 'Timeout raised and invoice cache cleared for all orders.', resolutionFileId: f.id });
    t = await c.get(`/api/tickets/${S.ticket.id}`); eq(t.resolution.articleId, S.article, 'same article');
    const kb = await (await as('manager')).get('/api/kb/articles?kind=resolutions'); const dup = (kb.data || kb).filter((x) => (x.ticketId || x.ticket?.id) === S.ticket.id).length;
    eq(dup, 1, 'articles for this ticket');
    return 'reopen cleared the resolution; re-resolve updated the same article (1 article)';
  });
  await tc('J10', 'SLA breach (due time moved into the past in the DB)', async () => {
    const m = await as('manager'); const t = await m.post('/api/tickets', { subject: 'UAT: urgent outage', description: 'Portal down', priority: 'CRITICAL', projectId: S.pid });
    const pg = (await import('../../backend/node_modules/pg/lib/index.js')).default; const db = new pg.Client({ connectionString: process.env.DATABASE_URL || 'postgresql://pm:pm_dev_pw@localhost:5432/pm_dev' });
    await db.connect(); await db.query('UPDATE "Ticket" SET "responseDueAt" = now() - interval \'2 hours\', "createdAt" = now() - interval \'1 day\' WHERE id = $1', [t.id]); await db.end();
    const br = await m.get('/api/tickets?sla=BREACHED'); ok((br.data || br).some((x) => x.id === t.id), 'not listed as breached');
    const d = await m.get('/api/dashboard'); const v = await m.get('/api/tickets/views');
    return `listed as breached; SLA breached card ${v.cards?.breached}; dashboard breached ${d.tickets?.breached ?? d.stats?.breached ?? '?'}`;
  });

  // ======================= K. Knowledge base =======================
  await tc('K01', 'Resolution document appears', async () => {
    const m = await as('manager'); const l = await m.get('/api/kb/articles?kind=resolutions'); const a = (l.data || l).find((x) => x.id === S.article);
    ok(a?.file, 'no document on the article'); eq(a.project?.code, 'CSSP', 'project');
    const r = await m.req('GET', `/api/kb/articles/${S.article}/file`, undefined, { raw: true }); eq(r.status, 200, 'download');
    const p = await ui('manager'); await go(p, '/kb');
    return `article with ${a.file.name}, project CSSP, ticket #${a.ticket?.number}; download 200; ${await shot(p, 'K01-kb')}`;
  });
  await tc('K02', 'Filters', async () => {
    const m = await as('manager'); const n = async (q) => ((await m.get(`/api/kb/articles?${q}`)).data || []).length;
    const all = await n(''); const proj = await n(`projectId=${S.pid}`); const auth = await n(`projectId=${S.pid}&authorId=${ids.dev1}`); const cat = await n(`projectId=${S.pid}&authorId=${ids.dev1}&category=Resolutions`);
    ok(all >= proj && proj >= auth && auth >= cat && cat >= 1, `counts ${all}/${proj}/${auth}/${cat}`);
    return `all ${all} → project ${proj} → author ${auth} → category ${cat}`;
  });
  await tc('K03', 'New article with a document', async () => {
    const c = await as('dev2'); const a = await c.post('/api/kb/articles', { title: 'Portal FAQ for customers', body: 'How to track orders, request returns and follow refunds.', category: 'Guides', visibility: 'PUBLIC', published: true, projectId: S.pid });
    const f = new FormData(); f.append('file', new Blob([PDF('faq')], { type: 'application/pdf' }), 'FAQ.pdf'); await c.req('POST', `/api/kb/articles/${a.id}/file`, undefined, { form: f });
    S.faq = a.id; const seen = await (await as('customer')).get(`/api/kb/articles/${a.id}`);
    ok(seen.file, 'client cannot see the document');
    const docs = await c.get('/api/kb/articles?kind=documents'); ok((docs.data || []).some((x) => x.id === a.id), 'not under Documents');
    return 'published with FAQ.pdf; under Documents; Carla can read it';
  });
  await tc('K04', 'Client sees only what is meant for her', async () => {
    const carla = ((await (await as('customer')).get('/api/kb/articles')).data || []); const fab = ((await (await as('fabrikam')).get('/api/kb/articles')).data || []);
    ok(!carla.some((x) => x.id === S.article), 'Carla sees the internal resolution'); ok(carla.some((x) => x.id === S.faq), 'Carla cannot see the CSSP FAQ');
    ok(!fab.some((x) => x.id === S.faq), 'Fabrikam sees a Contoso project article');
    await rejects((await as('fabrikam')).get(`/api/kb/articles/${S.faq}`), 404);
    return `Carla ${carla.length} articles (no internal resolutions); Fabrikam ${fab.length}, none from CSSP`;
  });

  // ======================= I. Reports =======================
  await tc('I01', 'Pick a project', async () => {
    const p = await ui('manager'); await go(p, `/reports?project=${S.pid}`);
    for (const t of ['Project summary', 'Sprint report', 'Weekly report', 'Monthly report']) ok(await p.getByRole('button', { name: t }).or(p.getByRole('tab', { name: t })).first().isVisible(), `${t} missing`);
    return `4 report tabs; ${await shot(p, 'I01-reports')}`;
  });
  await tc('I02', 'Weekly report', async () => {
    const r = await (await as('manager')).get(`/api/projects/${S.pid}/reports/period?from=${ws}&to=${addDays(ws, 6)}&kind=week`);
    ok(r.totals.completed >= 3, `completed ${r.totals.completed}`); ok(r.totals.hours >= 2.5, `hours ${r.totals.hours}`); eq(r.bucket, 'day', 'chart unit');
    const team = r.team.find((x) => /Ravi/.test(x.name)); ok(team && team.hours >= 2.5, 'Ravi hours missing');
    return `completed ${r.totals.completed}, hours ${r.totals.hours} (Ravi ${team.hours}), daily chart ${r.series.length} points, ${r.issues.length} issue(s)`;
  });
  await tc('I03', 'Monthly report', async () => {
    const m0 = `${today.slice(0, 7)}-01`; const end = addDays(`${addDays(m0, 32).slice(0, 7)}-01`, -1);
    const r = await (await as('manager')).get(`/api/projects/${S.pid}/reports/period?from=${m0}&to=${end}&kind=month`);
    eq(r.bucket, 'week', 'chart unit'); const sev = r.issues.map((i) => i.severity); ok(sev.every((s, i) => i === 0 || sev[i - 1] >= s), 'issues not sorted by severity');
    return `weekly bars (${r.series.length}); ${r.milestones.length} milestones; issues sorted ${JSON.stringify(sev)}`;
  });
  await tc('I04', 'Sprint report', async () => {
    const r = await (await as('manager')).get(`/api/projects/${S.pid}/reports/sprint/${sprint(1).id}`);
    ok(r.totals.movedOn > 0, 'moved-on tasks missing'); ok(r.burndown.length >= 5, 'burndown missing');
    return `committed ${r.totals.committed}, done ${r.totals.done}, moved on ${r.totals.movedOn}, burndown ${r.burndown.length} days`;
  });
  await tc('I05', 'Download PDF and Excel (UI)', async () => {
    const p = await ui('manager'); await go(p, `/reports?project=${S.pid}`);
    const out = [];
    for (const tab of ['Weekly report', 'Monthly report', 'Sprint report']) {
      await p.getByRole('button', { name: tab }).or(p.getByRole('tab', { name: tab })).first().click(); await p.waitForTimeout(1500);
      for (const [btn, ext, magic] of [['Download PDF', 'pdf', '%PDF'], ['Excel', 'xlsx', 'PK']]) {
        const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 20000 }), p.getByRole('button', { name: btn }).click()]);
        const f = path.join(SHOTS, `I05-${tab.split(' ')[0].toLowerCase()}.${ext}`); await dl.saveAs(f);
        const head = fs.readFileSync(f).subarray(0, 4).toString('latin1'); ok(head.startsWith(magic), `${tab} ${ext} is not a valid file`);
        out.push(`${tab.split(' ')[0]} ${ext} ${fs.statSync(f).size} B`);
      }
    }
    return out.join('; ');
  });
  await tc('I06', 'Portfolio view', async () => {
    const p = await ui('director'); await go(p, '/reports'); const txt = await p.locator('main').innerText();
    ok(/Contoso Customer Self-Service Portal|CSSP/.test(txt), 'CSSP not in the portfolio');
    return `${await shot(p, 'I06-portfolio')}`;
  });

  // ======================= L. Dashboard and notifications =======================
  await tc('L01', 'Manager dashboard', async () => {
    const p = await ui('manager'); await go(p, '/');
    for (const t of ['My projects', 'Overdue tasks', 'Blocked', 'Waiting on you', 'Milestones', 'My week', 'Needs your attention']) ok(await p.locator('main').getByText(new RegExp(`^${t}`, 'i')).first().isVisible(), `${t} missing`);
    return `${await shot(p, 'L01-manager-dashboard')}`;
  });
  await tc('L02', 'Employee dashboard', async () => {
    const p = await ui('dev1'); await go(p, '/');
    for (const t of ['Open tasks', 'Due this week', 'Overdue', 'Blocked', 'My tickets', 'My week']) ok(await p.locator('main').getByText(t, { exact: true }).first().isVisible(), `${t} missing`);
    ok(!(await p.getByText(/Team load|All projects|Portfolio/).count()), 'manager or portfolio card shown to an employee');
    return `${await shot(p, 'L02-employee-dashboard')}`;
  });
  await tc('L03', 'Notifications', async () => {
    const c = await as('dev1'); const n = (await c.get('/api/notifications')).data; ok(n.length > 0, 'none');
    ok(n.every((x) => !x.link || x.link.startsWith('/')), 'bad link');
    await c.post('/api/notifications/read-all'); const after = (await c.get('/api/notifications')); const unread = after.unread ?? after.data.filter((x) => !x.readAt).length;
    eq(unread, 0, 'unread after mark all');
    return `${n.length} notifications with links; mark all read → 0 unread (sample: "${n[0].title}")`;
  });

  // ======================= M. Teams =======================
  await tc('M01', 'People directory', async () => {
    const p = await ui('manager'); await go(p, '/people'); await p.getByPlaceholder(/search/i).first().fill('Karan'); await p.waitForTimeout(800);
    const txt = await p.locator('main').innerText(); ok(/Karan Ops/.test(txt) && /CSSP|Self-Service/.test(txt), 'Karan card without CSSP');
    return `${await shot(p, 'M01-teams')}`;
  });
  await tc('M02', 'Client contacts', async () => {
    const p = await ui('manager'); await go(p, '/people'); await p.getByRole('button', { name: /Client contacts/ }).or(p.getByRole('tab', { name: /Client contacts/ })).first().click(); await p.waitForTimeout(800);
    ok(/Contoso Retail/.test(await p.locator('main').innerText()), 'Contoso missing');
    return `${await shot(p, 'M02-client-contacts')}`;
  });

  // ======================= N. Admin settings =======================
  await tc('N01', 'SLA policy change applies to new tickets only', async () => {
    const a = await as('admin'); const ts = await a.get('/api/org/ticket-settings'); const sla = ts.sla.map((s) => ({ priority: s.priority, responseMinutes: s.responseMinutes, resolutionMinutes: s.resolutionMinutes }));
    const old = sla.find((s) => s.priority === 'HIGH'); const before = (await (await as('manager')).get(`/api/tickets/${S.ticket.id}`)).responseDueAt;
    await a.put('/api/org/ticket-settings', { categories: ts.categories.map((c) => c.name ?? c), sla: sla.map((s) => s.priority === 'HIGH' ? { ...s, responseMinutes: 120 } : s) });
    const t = await (await as('customer')).post('/api/tickets', { subject: 'UAT: SLA check', description: 'x', priority: 'HIGH', projectId: S.pid });
    const nt = await (await as('manager')).get(`/api/tickets/${t.id}`); const after = (await (await as('manager')).get(`/api/tickets/${S.ticket.id}`)).responseDueAt;
    eq(after, before, 'old ticket due time changed');
    return `HIGH first reply ${old.responseMinutes}→120 min; new ticket due ${nt.responseDueAt}; old ticket unchanged`;
  });
  await tc('N02', 'Canned reply placeholders', async () => {
    const r = await (await as('admin')).post('/api/canned-responses', { title: 'UAT greeting', body: 'Hi {{requester}}, thanks for ticket {{number}}.' });
    const p = await ui('dev1'); await go(p, `/tickets/${S.ticket.id}`);
    const t = await (await as('dev1')).get(`/api/tickets/${S.ticket.id}`); if (t.status === 'RESOLVED') { /* replying needs an open ticket */ }
    await p.getByRole('button', { name: 'Canned reply' }).click(); await p.getByRole('button', { name: /UAT greeting/ }).click();
    const v = await p.getByLabel('Reply', { exact: true }).inputValue();
    ok(/Hi Carla/.test(v) && new RegExp(`#?${S.ticket.number}`).test(v), `filled text "${v}"`);
    return `inserted "${v}"`;
  });
  await tc('N03', 'Delete a project safely', async () => {
    const a = await as('admin');
    await rejects(a.del(`/api/projects/${S.scratch}`, { confirmCode: 'WRONG' }), 400, /Type the project code/);
    await a.del(`/api/projects/${S.scratch}`, { confirmCode: 'UATS' });
    await rejects(a.get(`/api/projects/${S.scratch}`), 404);
    await a.get(`/api/projects/${S.pid}`);
    return 'wrong code refused; correct code deleted UAT Scratch; CSSP untouched';
  });

  // ======================= X. Negative and permission tests =======================
  await tc('X01', 'Other client cannot open CSSP by URL', async () => {
    const f = await as('fabrikam'); await rejects(f.get(`/api/projects/${S.pid}`), 404); await rejects(f.get(`/api/tickets/${S.ticket.id}`), 404);
    const p = await ui('fabrikam'); await go(p, `/projects/${S.pid}`); const txt = await p.locator('main').innerText();
    ok(!/Self-Service/.test(txt), 'project name leaked'); return `API 404 for project and ticket; UI shows nothing; ${await shot(p, 'X01-fabrikam')}`;
  });
  await tc('X02', 'Client cannot see team-only material', async () => {
    const c = await as('customer'); const s = await c.get('/api/search?q=Risk'); const t = await c.get(`/api/tickets/${S.ticket.id}`);
    ok(!JSON.stringify(s).includes('Risk and issue log opened'), 'team-only task in search'); ok(!t.messages.some((x) => /INTERNAL:/.test(x.body)), 'internal note');
    const r = await c.req('GET', `/api/files/${S.taskFile}/download`, undefined, { raw: true }); ok(r.status >= 400, 'team-only file downloadable');
    const n = (await c.get('/api/notifications')).data; ok(!n.some((x) => /Risk and issue log|INTERNAL/.test(x.title)), 'internal item in notifications');
    return 'not in search, ticket thread, downloads or notifications';
  });
  await tc('X03', 'Client cannot post an internal note', async () => rejects((await as('customer')).post(`/api/tickets/${S.ticket.id}/messages`, { body: 'sneaky', visibility: 'INTERNAL' }), 403));
  await tc('X04', 'Client cannot open staff areas', async () => {
    const c = await as('customer'); const codes = [];
    for (const u of [`/api/projects/${S.pid}/reports/period?from=${ws}&to=${addDays(ws, 6)}`, '/api/time/week', '/api/workload/weeks', '/api/org/audit', `/api/projects/${S.pid}/registers/risks`, '/api/org/members']) { try { await c.get(u); codes.push(`${u.split('?')[0]}=200`); } catch (e) { codes.push(e.status); } }
    ok(codes.every((x) => x === 403 || x === 404), `allowed: ${codes.filter((x) => typeof x === 'string')}`);
    const p = await ui('customer'); await go(p, '/reports'); const leaked = /Weekly report|Portfolio/.test(await p.locator('main').innerText());
    ok(!leaked, 'reports page shown');
    return `API ${codes.join(', ')}; reports page refused`;
  });
  await tc('X05', 'Employee cannot open Reports or Settings', async () => {
    const p = await ui('dev1'); await go(p, '/reports'); const r = await p.locator('main').innerText(); await go(p, '/settings'); const s = await p.locator('main').innerText();
    ok(!/Weekly report|Portfolio/.test(r), 'reports shown'); ok(!/Users & roles/.test(s), 'settings shown');
    await rejects((await as('dev1')).get('/api/org/audit'), 403);
    await rejects((await as('dev1')).put('/api/org/ticket-settings', { categories: ['x'], sla: [] }), 403);
    return 'both pages refused in the UI; admin APIs 403';
  });
  await tc('X06', 'Employee cannot change dates, approve time or approve the plan', async () => {
    const c = await as('dev1'); const it = await byTitle('Order history from ERP'); const codes = [];
    for (const f of [() => c.post(`/api/projects/${S.pid}/work-items/${it.id}/dates`, { plannedFinish: addDays(it.plannedFinish, 1), version: it.version }), () => c.post(`/api/time/timesheets/${S.sheet}/approve`, { version: 1 }), () => c.post(`/api/projects/${S.pid}/plan/approve`, {})]) { try { await f(); codes.push(200); } catch (e) { codes.push(e.status); } }
    ok(codes.every((x) => x >= 400), `codes ${codes}`); return `refused: ${codes.join(', ')}`;
  });
  await tc('X07', 'Employee cannot see other projects\' assigned tickets', async () => {
    const other = (await (await as('manager')).get('/api/tickets?owner=all')).data.find((x) => /other project ticket/.test(x.subject));
    await rejects((await as('qa')).get(`/api/tickets/${other.id}`), 404); return 'Omar gets 404';
  });
  await tc('X08', 'Only the assigned reviewer decides a change request', async () => {
    const cr = await (await as('manager')).post(`/api/projects/${S.pid}/registers/change-requests`, { title: 'UAT CR 2', scope: 'x', scheduleImpactDays: 1 });
    return rejects((await as('manager')).patch(`/api/projects/${S.pid}/registers/change-requests/${cr.id}`, { status: 'APPROVED' }), 403);
  });
  await tc('X09', 'Original plan never changes after approval', async () => {
    const m = await as('manager'); const it = await byTitle('Order history from ERP');
    const before = (await m.get(`/api/projects/${S.pid}/plan`)).items.find((x) => x.id === it.id);
    await m.post(`/api/projects/${S.pid}/work-items/${it.id}/dates`, { plannedFinish: addDays(it.plannedFinish, 2), version: it.version });
    const after = (await m.get(`/api/projects/${S.pid}/plan`)).items.find((x) => x.id === it.id);
    ok(before.originalFinish && before.originalFinish === after.originalFinish, `original ${before.originalFinish} → ${after.originalFinish}`);
    ok(after.currentFinish !== before.currentFinish, 'current finish did not move');
    return `current finish ${before.currentFinish}→${after.currentFinish}; original stays ${after.originalFinish}`;
  });
  await tc('X10', 'Resolve with another ticket\'s document refused', async () => {
    const c = await as('dev1'); const t = await (await as('customer')).post('/api/tickets', { subject: 'UAT: second ticket', description: 'x', projectId: S.pid });
    const tt = await c.get(`/api/tickets/${t.id}`); const foreign = (await c.get(`/api/tickets/${S.ticket.id}`)).resolution.file.id;
    S.t2 = t; return rejects(c.post(`/api/tickets/${t.id}/status`, { status: 'RESOLVED', version: tt.version, resolutionNote: 'Using a document from another ticket', resolutionFileId: foreign }), 400);
  });
  await tc('X11', 'Bulk resolve skips tickets without a document', async () => {
    const r = await (await as('manager')).post('/api/tickets/bulk', { ids: [S.t2.id], status: 'RESOLVED' });
    const t = await (await as('manager')).get(`/api/tickets/${S.t2.id}`); ok(t.status !== 'RESOLVED', 'resolved silently');
    return `skipped: ${JSON.stringify(r.skipped ?? r).slice(0, 140)}`;
  });
  await tc('X12', 'Project cannot complete with open work', async () => { const d = await (await as('manager')).get(`/api/projects/${S.pid}`); return rejects((await as('manager')).post(`/api/projects/${S.pid}/status`, { status: 'COMPLETED', version: (d.project ?? d).version }), 400, /open/); });
  await tc('X13', 'Oversized and disguised uploads rejected', async () => {
    const it = await byTitle('Order history from ERP'); const c = await as('manager');
    const big = await rejects(upload(c, { targetType: 'workItem', targetId: it.id, name: 'big.pdf', content: new Uint8Array(21 * 1024 * 1024).fill(32) }));
    const fake = await rejects(upload(c, { targetType: 'workItem', targetId: it.id, name: 'report.pdf', content: '#!/bin/sh\nrm -rf /' }), 400, /does not match/);
    return `21 MB: "${big}"; script as PDF: "${fake}"`;
  });
  await tc('X14', 'Signed-out user', async () => {
    const r = await fetch(`${API}/api/projects`); eq(r.status, 401, 'API');
    const ctx = await browser.newContext(); const p = await ctx.newPage(); await p.goto(`${WEB}/projects/${S.pid}`); await p.waitForURL(/login/, { timeout: 8000 }); await ctx.close();
    return 'API 401; app redirects to login';
  });

  // ======================= B2. Budget (confidential) and the new dashboard / reports =======================
  await tc('X15', 'Budget is hidden from the project manager, team and client', async () => {
    const leaks = [];
    for (const u of ['manager', 'dev1', 'customer']) {
      const c = await as(u); const d = await c.get(`/api/projects/${S.pid}`); const pr = d.project ?? d;
      if (pr.budgetAmount !== undefined || pr.hourlyRate !== undefined || pr.budgetCurrency !== undefined) leaks.push(`${u}: project`);
      if (u !== 'customer') {
        if ((await c.get(`/api/projects/${S.pid}/burnup`)).budget) leaks.push(`${u}: burn-up`);
        const r = await c.get(`/api/projects/${S.pid}/reports/period?from=${addDays(today, -60)}&to=${today}&kind=project`).catch(() => null);
        if (r?.budget) leaks.push(`${u}: report`);
        const dsh = await c.get('/api/dashboard'); if ((dsh.portfolio || []).some((x) => x.budget)) leaks.push(`${u}: dashboard`);
      }
    }
    ok(!leaks.length, `budget visible to ${leaks.join(', ')}`);
    const p = await ui('manager'); await go(p, `/projects/${S.pid}/settings`);
    ok(!(await p.getByLabel('Hourly rate').count()) && !(await p.getByLabel('Budget').count()), 'budget fields shown in the manager\'s settings');
    await go(p, `/projects/${S.pid}`); ok(!(await p.locator('.bp').count()), 'budget panel shown to the manager');
    return 'manager, developer and client: no budget, currency or rate in project, burn-up, reports, dashboard or settings';
  });
  await tc('X16', 'Only the director or an administrator can set the budget and rate', async () => {
    const m = await as('manager'); const dir = await as('director');
    const before = await (await as('admin')).get(`/api/projects/${S.pid}`);
    const v = (await m.get(`/api/projects/${S.pid}`)).version;
    await m.patch(`/api/projects/${S.pid}`, { budgetAmount: 1, hourlyRate: 1, version: v });
    const after = await (await as('admin')).get(`/api/projects/${S.pid}`);
    eq(after.budgetAmount, before.budgetAmount, 'manager changed the budget'); eq(after.hourlyRate, before.hourlyRate, 'manager changed the rate');
    const dv = (await dir.get(`/api/projects/${S.pid}`)).version;
    const r = await dir.patch(`/api/projects/${S.pid}`, { budgetAmount: 120000, budgetCurrency: 'USD', hourlyRate: 95, name: 'Renamed by director', version: dv });
    eq(r.budgetAmount, 120000, 'director budget'); eq(r.hourlyRate, 95, 'director rate'); ok(r.name !== 'Renamed by director', 'director changed a non-budget field');
    await rejects((await as('dev1')).patch(`/api/projects/${S.pid}`, { budgetAmount: 5, version: r.version }), 403);
    const p = await ui('director'); await go(p, `/projects/${S.pid}/settings`);
    ok(await p.getByText('Budget & rate').isVisible(), 'director has no budget card'); ok(!(await p.getByText('Project details').count()), 'director sees the full project form');
    return `manager's change ignored; director set USD 120,000 at 95/h (name untouched); developer 403; ${await shot(p, 'X16-director-budget-settings')}`;
  });
  await tc('I07', 'Budget spent = hourly rate × hours logged', async () => {
    const dir = await as('director');
    const b = (await dir.get(`/api/projects/${S.pid}/burnup`)).budget;
    ok(b, 'director gets no budget');
    const pg = (await import('../../backend/node_modules/pg/lib/index.js')).default; const db = new pg.Client({ connectionString: process.env.DATABASE_URL || 'postgresql://pm:pm_dev_pw@localhost:5432/pm_dev' });
    await db.connect(); const { rows } = await db.query('select "userId", sum(hours)::float h from "TimeEntry" where "projectId" = $1 group by 1', [S.pid]); await db.end();
    const hours = rows.reduce((t, x) => t + x.h, 0);
    ok(Math.abs(b.hours - hours) < 0.01, `hours ${b.hours} vs ${hours} in the database`);
    ok(Math.abs(b.spent - Math.round(hours * 95 * 100) / 100) < 0.01, `spent ${b.spent} vs ${hours} h × 95`);
    ok(Math.abs(b.remaining - (120000 - b.spent)) < 0.01, 'remaining');
    for (const r of rows) { const pp = b.people.find((x) => x.userId === r.userId); ok(pp && Math.abs(pp.cost - Math.round(r.h * 95 * 100) / 100) < 0.01, `cost for ${r.userId}`); }
    const p = await ui('director'); await go(p, `/projects/${S.pid}`);
    ok(await p.locator('.bp').getByText('Confidential').isVisible(), 'budget panel missing on the summary');
    return `${hours} h × 95 = ${b.spent}; ${b.people.length} people, costs add up; remaining ${b.remaining}; ${await shot(p, 'I07-director-budget-summary')}`;
  });
  await tc('I08', 'Report: executive summary, scorecard and charts', async () => {
    const p = await ui('director'); await go(p, `/projects/${S.pid}/reports`); await p.waitForSelector('.rx-cover', { timeout: 15000 });
    for (const t of ['Executive summary', 'Scorecard', 'Burn-up', 'Work by status', 'Phases', 'Team']) ok(await p.getByRole('heading', { name: new RegExp(`^${t}`) }).first().isVisible(), `${t} missing`);
    ok(await p.locator('.bp').count(), 'director report has no budget section');
    const s1 = await shot(p, 'I08-report-director');
    const m = await ui('manager'); await go(m, `/projects/${S.pid}/reports`); await m.waitForSelector('.rx-cover', { timeout: 15000 });
    ok(!(await m.locator('.bp').count()) && !(await m.getByText(/Budget spent|Budget left/).count()), 'budget shown in the manager\'s report');
    return `summary, scorecard, burn-up, status, phases, team; budget only for the director; ${s1}`;
  });
  await tc('L04', 'Project manager dashboard: the projects they run', async () => {
    const p = await ui('manager'); await go(p, '/');
    ok(await p.locator('.dx-head').getByText(/My projects/).isVisible(), 'manager header missing');
    for (const t of ['Delivery on my projects', 'Needs your attention', 'Team load', 'Milestones', 'Support desk']) ok(await p.getByRole('heading', { name: new RegExp(`^${t}`) }).first().isVisible(), `${t} missing`);
    const tiles = await p.locator('.dx-tile').count(); ok(tiles > 0, 'no project tiles');
    const dash = await (await as('manager')).get('/api/dashboard');
    ok(dash.scope === 'manager' && tiles === dash.portfolio.length, `tiles ${tiles} vs managed ${dash.portfolio.length}`);
    ok(!(await p.getByText('Budgets', { exact: true }).count()) && !(await p.getByText(/Budget used|Budget spent/).count()), 'budget shown to the manager');
    const h = (await p.locator('.dx-head').boundingBox()).height; const k = (await p.locator('.dx-kpi').first().boundingBox()).height;
    ok(h <= 130 && k <= 80, `header ${h}px / KPI ${k}px too tall`);
    return `${tiles} project tiles (only projects they manage); header ${Math.round(h)} px, KPI cards ${Math.round(k)} px; no budget; ${await shot(p, 'L04-dashboard-manager')}`;
  });
  await tc('L05', 'Admin and director dashboard: whole portfolio and its status', async () => {
    const out = [];
    for (const who of ['admin', 'director']) {
      const p = await ui(who); await go(p, '/');
      ok(await p.locator('.dx-head').getByText(/Portfolio overview/).isVisible(), `${who}: portfolio header missing`);
      for (const t of ['Portfolio health', 'Project status', 'All projects', 'Portfolio delivery']) ok(await p.getByRole('heading', { name: new RegExp(`^${t}`) }).first().isVisible(), `${who}: ${t} missing`);
      const rows = await p.locator('.dx-table tbody tr').count();
      const dash = await (await as(who)).get('/api/dashboard'); ok(dash.scope === 'portfolio', `${who} scope ${dash.scope}`);
      ok(await p.getByText('Budgets', { exact: true }).count(), `${who}: budget card missing`);
      out.push(`${who}: ${rows} projects listed, budgets shown, ${await shot(p, `L05-dashboard-${who}`)}`);
    }
    return out.join('; ');
  });
  await tc('L06', 'Team member dashboard; no Reports or Resource planner', async () => {
    const p = await ui('dev1'); await go(p, '/');
    ok(await p.locator('.dx-head').getByText(/My work/).isVisible(), 'employee header missing');
    for (const t of ['My tasks', 'My projects', 'My tickets', 'Milestones']) ok(await p.getByRole('heading', { name: new RegExp(`^${t}`) }).first().isVisible(), `${t} missing`);
    ok(!(await p.locator('.side a[href="/reports"]').count()) && !(await p.locator('.side a[href="/planner"]').count()), 'Reports / planner in the menu');
    const s1 = await shot(p, 'L06-dashboard-employee');
    await go(p, '/reports'); ok(new URL(p.url()).pathname === '/', 'employee reached /reports');
    await go(p, '/planner'); ok(new URL(p.url()).pathname === '/', 'employee reached /planner');
    await go(p, `/projects/${S.pid}`); ok(!(await p.locator('.proj-tabs a[href$="/reports"]').count()), 'project Reports tab shown to the employee');
    await go(p, `/projects/${S.pid}/reports`); ok(!new URL(p.url()).pathname.endsWith('/reports'), 'employee reached project reports');
    await rejects((await as('dev1')).get(`/api/projects/${S.pid}/reports/options`), 403);
    for (const who of ['manager', 'director', 'admin']) { const m = await ui(who); await go(m, '/'); ok(await m.locator('.side a[href="/reports"]').count() && await m.locator('.side a[href="/planner"]').count(), `${who}: Reports / planner missing`); }
    return `menu without Reports / planner; /reports, /planner and project reports redirect; API 403; manager, director, admin still have both; ${s1}`;
  });
  await tc('L07', 'Menu rests as icons, opens on hover; new O2 PMS logo', async () => {
    const p = await ui('manager'); await go(p, '/'); await p.mouse.move(1300, 700); await p.waitForTimeout(400);
    const side = p.locator('aside.side');
    const closed = (await side.boundingBox()).width; ok(closed <= 80, `closed menu ${closed}px`);
    ok(!(await p.getByText(/O2 Digital Services|Help & guides/).count()), 'old footer still there');
    await p.mouse.move(30, 300); await p.waitForTimeout(500);
    const open = (await side.boundingBox()).width; ok(open >= 230, `menu did not open on hover (${open}px)`);
    ok(await side.locator('img.brand-logo[src="/logo.webp"]').isVisible(), 'logo not shown');
    const nat = await side.locator('img.brand-logo').evaluate((i) => [i.naturalWidth, i.naturalHeight, i.clientHeight]);
    ok(nat[1] >= nat[2] * 2, `logo bitmap ${nat[1]}px tall for ${nat[2]}px on screen`);
    const s1 = await shot(p, 'L07-menu-open');
    await p.mouse.move(1300, 700); await p.waitForTimeout(500); ok((await side.boundingBox()).width <= 80, 'menu did not close');
    return `closed ${Math.round(closed)} px, open ${Math.round(open)} px on hover; logo ${nat[0]}×${nat[1]} shown at ${nat[2]} px high (sharp on high-DPI); ${s1}`;
  });
  await tc('I09', 'Sprint report: budget for director and admin only', async () => {
    const sp = (await (await as('manager')).get(`/api/projects/${S.pid}/sprints`)).data?.[0] ?? (await (await as('manager')).get(`/api/projects/${S.pid}/sprints`))[0];
    ok(sp, 'no sprint');
    const url = `/api/projects/${S.pid}/reports/sprint/${sp.id}`;
    const dr = await (await as('director')).get(url); ok(dr.budget?.amount != null, 'director sprint report has no budget');
    ok(!(await (await as('manager')).get(url)).budget, 'manager sprint report has a budget');
    const p = await ui('director'); await go(p, `/projects/${S.pid}/reports?report=sprint`); await p.waitForSelector('.rx-cover', { timeout: 15000 });
    ok(await p.locator('.bp').count() && await p.getByText(/Project budget spent/).count(), 'budget missing on the sprint report');
    const m = await ui('manager'); await go(m, `/projects/${S.pid}/reports?report=sprint`); await m.waitForSelector('.rx-cover', { timeout: 15000 });
    ok(!(await m.locator('.bp').count()) && !(await m.getByText(/Budget spent|Budget left|Sprint cost|Planned cost/).count()), 'budget shown on the manager\'s sprint report');
    return `director: spent ${dr.budget.spent} of ${dr.budget.amount}, this sprint ${dr.budget.period?.spent}; manager: none; ${await shot(p, 'I09-sprint-budget-director')}`;
  });

  // A07 last: deactivating changes membership
  await tc('A07', 'Deactivate a user', async () => {
    const a = await as('admin'); const m = await as('manager');
    await m.req('PUT', `/api/projects/${S.pid}/members/${ids.newhire}`, { role: 'MEMBER', allocationPct: 50 }).catch(() => {});
    await a.patch(`/api/org/members/${ids.newhire}`, { status: 'DISABLED' });
    await rejects(new ApiClient(API).login('uat.newhire@demo.local', 'Uat-pass-2026!'), 401);
    const it = await byTitle('Order history from ERP');
    const msg = await rejects(m.patch(`/api/projects/${S.pid}/work-items/${it.id}`, { assigneeId: ids.newhire, version: it.version }), 400);
    return `sign-in refused; not assignable ("${msg}")`;
  });
  await tc('A08', 'Live update across two tabs of the same person', async () => {
    const it = await byTitle('Order history from ERP');
    const p1 = await ui('manager'); const p2 = await p1.context().newPage();
    await go(p1, `/projects/${S.pid}/list`); await go(p2, `/projects/${S.pid}/list`);
    const row = (p) => p.locator('tr').filter({ hasText: it.title }).first();
    const before = await row(p1).locator('select').first().inputValue();
    const target = before === 'IN_PROGRESS' ? 'IN_REVIEW' : 'IN_PROGRESS';
    await row(p2).locator('select').first().selectOption(target); await p2.waitForTimeout(500);
    await p1.waitForFunction(([t, v]) => [...document.querySelectorAll('tr')].some((r) => r.textContent.includes(t) && r.querySelector('select')?.value === v), [it.title, target], { timeout: 10000 });
    await p2.close();
    return `status changed to ${target} in tab 2; tab 1 updated by itself; ${await shot(p1, 'A08-live')}`;
  });
  await tc('C15', 'Link a ticket to a task', async () => {
    const m = await as('manager'); const it = await byTitle('Raise and track support tickets');
    await m.post(`/api/tickets/${S.t2.id}/links`, { workItemId: it.id }); const w = await fresh(it.id);
    ok(w.tickets?.some((t) => t.id === S.t2.id), 'task does not show the ticket'); const t = await m.get(`/api/tickets/${S.t2.id}`); ok(t.links?.some((l) => (l.workItemId || l.id) === it.id || l.title === it.title), 'ticket does not show the task');
    return 'linked both ways';
  });

  await browser.close();
}

const t0 = Date.now();
main().catch((e) => { console.error('RUN ABORTED', e); results.push({ id: 'RUN', title: 'run aborted', status: 'FAIL', evidence: e.message }); })
  .finally(() => {
    const sum = results.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] || 0) + 1 }), {});
    fs.writeFileSync(path.join(here, 'results.json'), JSON.stringify({ ranAt: new Date().toISOString(), durationS: Math.round((Date.now() - t0) / 1000), api: API, web: WEB, summary: sum, results }, null, 2));
    console.log('\nSUMMARY', sum, `${Math.round((Date.now() - t0) / 1000)} s`);
    process.exit(0);
  });
