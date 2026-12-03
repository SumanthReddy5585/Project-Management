// Support desk features over the real API: queue views, bulk triage, satisfaction ratings,
// canned replies, knowledge-base visibility, live-event scoping and database file storage.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resetDb, startServer, makeOrg, invite, login, expectStatus, prisma } from './helpers.js';
import { visibleTo } from '../../src/services/events.js';
import { DbStorage } from '../../src/storage/dbStorage.js';

let srv, base, A, admin, agent, cust, otherCust, contoso, fabrikam, t1, t2, member;

beforeAll(async () => {
  await resetDb();
  ({ server: srv, base } = await startServer());
  A = await makeOrg('Support Org', 'sup');
  admin = await login(base, A.adminEmail);
  contoso = await admin.post('/api/org/customers', { name: 'Contoso' });
  fabrikam = await admin.post('/api/org/customers', { name: 'Fabrikam' });
  agent = await invite(base, admin, { email: 'agent@sup.test', name: 'Ann Agent', role: 'MANAGER' }); // support lead: triages tickets not yet on a project
  member = await invite(base, admin, { email: 'tm@sup.test', name: 'Tim Member', role: 'EMPLOYEE' });
  cust = await invite(base, admin, { email: 'c@contoso.test', name: 'Cora Client', role: 'CUSTOMER', customerCompanyId: contoso.id });
  otherCust = await invite(base, admin, { email: 'f@fabrikam.test', name: 'Fred Other', role: 'CUSTOMER', customerCompanyId: fabrikam.id });
  t1 = await cust.post('/api/tickets', { subject: 'Login is broken', description: 'Cannot sign in', priority: 'HIGH', type: 'BUG' });
  t2 = await cust.post('/api/tickets', { subject: 'Need a report', description: 'Monthly report please' });
});
afterAll(async () => { srv?.close(); await prisma.$disconnect(); });

async function uploadTo(client, ticketId, name, content = '%PDF-1.4 how we fixed it') {
  const form = new FormData();
  form.append('targetType', 'ticket'); form.append('targetId', ticketId); form.append('visibility', 'INTERNAL');
  form.append('files', new Blob([content]), name);
  return (await client.req('POST', '/api/files', undefined, { form })).data[0].id;
}

describe('queue', () => {
  it('shows tickets project by project: managers triage tickets not on a project, team members see only their projects', async () => {
    const v = await agent.get('/api/tickets/views');
    expect(v).toMatchObject({ unassigned: 2, open: 2, mine: 0, new: 2 });
    const list = await agent.get('/api/tickets?view=unassigned');
    expect(list.data.map((t) => t.number).sort()).toEqual([t1.number, t2.number].sort());
    expect((await member.get('/api/tickets/views')).all).toBe(0);
    await expectStatus(member.get(`/api/tickets/${t1.id}`), 404);
  });
  it('bulk-assigns, tags and re-prioritises; skips illegal status moves', async () => {
    const r = await agent.post('/api/tickets/bulk', { ids: [t1.id, t2.id], assigneeId: agent.userId, addTag: 'triaged', priority: 'MEDIUM' });
    expect(r.updated).toBe(2);
    const mine = await agent.get('/api/tickets?view=mine');
    expect(mine.data).toHaveLength(2);
    expect(mine.data.every((t) => t.tags.includes('triaged') && t.status === 'OPEN')).toBe(true);
    const r2 = await agent.post('/api/tickets/bulk', { ids: [t1.id], status: 'NEW' });
    expect(r2.updated).toBe(0); expect(r2.skipped).toHaveLength(1);
  });
  it('never exposes tags to clients and blocks clients from bulk actions', async () => {
    const t = await cust.get(`/api/tickets/${t1.id}`);
    expect(t.tags).toBeUndefined();
    await expectStatus(cust.post('/api/tickets/bulk', { ids: [t1.id], priority: 'LOW' }), 403);
  });
  it('reports desk statistics to staff only', async () => {
    const s = await admin.get('/api/tickets/stats');
    expect(s.open).toBe(2);
    expect(s.trend.days).toHaveLength(14);
    await expectStatus(cust.get('/api/tickets/stats'), 403);
  });
});

describe('satisfaction ratings', () => {
  it('only the requester can rate, and only once resolved', async () => {
    await expectStatus(cust.post(`/api/tickets/${t1.id}/csat`, { rating: 5 }), 400);
    const cur = await agent.get(`/api/tickets/${t1.id}`);
    // resolving needs a note and the resolution document
    await expectStatus(agent.post(`/api/tickets/${t1.id}/status`, { status: 'RESOLVED', version: cur.version }), 422);
    await expectStatus(agent.post(`/api/tickets/${t1.id}/status`, { status: 'RESOLVED', version: cur.version, resolutionNote: 'Reset the SSO certificate' }), 400);
    const fileId = await uploadTo(agent, t1.id, 'fix.pdf');
    await agent.post(`/api/tickets/${t1.id}/status`, { status: 'RESOLVED', version: cur.version, resolutionNote: 'Reset the SSO certificate', resolutionFileId: fileId });
    await expectStatus(agent.post(`/api/tickets/${t1.id}/csat`, { rating: 1 }), 403);
    await expectStatus(otherCust.post(`/api/tickets/${t1.id}/csat`, { rating: 1 }), 404);
    const r = await cust.post(`/api/tickets/${t1.id}/csat`, { rating: 4, comment: 'Quick fix' });
    expect(r.rating).toBe(4);
    const s = await admin.get('/api/tickets/stats');
    expect(s.csat).toEqual({ average: 4, count: 1 });
  });
});

describe('resolution documents', () => {
  it('publishes the resolution to the knowledge base, blocks bulk resolving and asks again after a reopen', async () => {
    const t = await cust.post('/api/tickets', { subject: 'Invoices show the wrong VAT', description: 'Totals are off', type: 'BUG' });
    await agent.post('/api/tickets/bulk', { ids: [t.id], assigneeId: agent.userId });
    const bulk = await agent.post('/api/tickets/bulk', { ids: [t.id], status: 'RESOLVED' });
    expect(bulk.skipped[0].reason).toMatch(/resolution document/);
    // a file from another ticket does not count
    const other = await cust.post('/api/tickets', { subject: 'Another one', description: 'x' });
    await agent.post('/api/tickets/bulk', { ids: [other.id], assigneeId: agent.userId });
    const foreign = await uploadTo(agent, other.id, 'other.pdf');
    let cur = await agent.get(`/api/tickets/${t.id}`);
    await expectStatus(agent.post(`/api/tickets/${t.id}/status`, { status: 'CLOSED', version: cur.version, resolutionNote: 'Fixed the VAT rounding rule', resolutionFileId: foreign }), 400);
    const doc = await uploadTo(agent, t.id, 'vat-fix.pdf');
    const r = await agent.post(`/api/tickets/${t.id}/status`, { status: 'RESOLVED', version: cur.version, resolutionNote: 'Fixed the VAT rounding rule', resolutionFileId: doc });
    expect(r.articleId).toBeTruthy();
    cur = await agent.get(`/api/tickets/${t.id}`);
    expect(cur.resolution).toMatchObject({ note: 'Fixed the VAT rounding rule', file: { name: 'vat-fix.pdf' }, articleId: r.articleId });
    // the article is internal, lists the document, and the document downloads from the knowledge base
    const kb = await agent.get('/api/kb/articles?kind=resolutions');
    const art = kb.data.find((a) => a.id === r.articleId);
    expect(art).toMatchObject({ category: 'Resolutions', visibility: 'INTERNAL', file: { name: 'vat-fix.pdf' }, ticket: { number: t.number } });
    expect((await member.req('GET', `/api/kb/articles/${art.id}/file`, undefined, { raw: true })).status).toBe(200);
    expect((await cust.req('GET', `/api/kb/articles/${art.id}/file`, undefined, { raw: true })).status).toBe(404);
    // closing a resolved ticket needs nothing more; reopening clears the resolution so it must be given again
    await agent.post(`/api/tickets/${t.id}/status`, { status: 'CLOSED', version: cur.version });
    cur = await agent.get(`/api/tickets/${t.id}`);
    await agent.post(`/api/tickets/${t.id}/status`, { status: 'OPEN', version: cur.version });
    cur = await agent.get(`/api/tickets/${t.id}`);
    expect(cur.resolution).toBeNull();
    await expectStatus(agent.post(`/api/tickets/${t.id}/status`, { status: 'RESOLVED', version: cur.version }), 422);
    // resolving again updates the same article
    const doc2 = await uploadTo(agent, t.id, 'vat-fix-v2.pdf');
    const r2 = await agent.post(`/api/tickets/${t.id}/status`, { status: 'RESOLVED', version: cur.version, resolutionNote: 'Fixed VAT rounding for credit notes too', resolutionFileId: doc2 });
    expect(r2.articleId).toBe(r.articleId);
  });
});

describe('who sees which ticket', () => {
  it('team members see tickets assigned to them and the unassigned tickets of their projects only', async () => {
    const me = await agent.get('/api/auth/me');
    const p = await agent.post('/api/projects', { name: 'Desk project', code: 'DSK', managerId: me.user.id, plannedStart: new Date().toISOString().slice(0, 10), plannedFinish: '2030-01-01', team: [{ userId: member.userId, role: 'MEMBER' }] });
    const open = await agent.post('/api/tickets', { subject: 'Unassigned on my project', description: 'x', projectId: p.id });
    const theirs = await agent.post('/api/tickets', { subject: 'Assigned to someone else', description: 'x', projectId: p.id, assigneeId: agent.userId });
    const mine = await agent.post('/api/tickets', { subject: 'Assigned to the member', description: 'x', projectId: p.id, assigneeId: member.userId });
    const list = (await member.get('/api/tickets?view=all')).data.map((t) => t.id);
    expect(list.sort()).toEqual([open.id, mine.id].sort());
    await expectStatus(member.get(`/api/tickets/${theirs.id}`), 404);
    const v = await member.get('/api/tickets/views?owner=none');
    expect(v.groups.open).toBe(1);
    expect(v.cards).toMatchObject({ mine: 1, unassigned: 1 });
    // picking up the unassigned ticket keeps it visible; it is now theirs
    const t = await member.get(`/api/tickets/${open.id}`);
    await member.patch(`/api/tickets/${open.id}`, { assigneeId: member.userId, version: t.version });
    expect((await member.get('/api/tickets/views')).cards.mine).toBe(2);
  });
});

describe('canned replies', () => {
  it('agents manage their own; only the author or a manager can edit', async () => {
    const c = await agent.post('/api/canned-responses', { title: 'Hello', body: 'Hi {{requester}}' });
    const other = await invite(base, admin, { email: 'agent2@sup.test', name: 'Bo Agent', role: 'EMPLOYEE' });
    await expectStatus(other.patch(`/api/canned-responses/${c.id}`, { title: 'Hijack' }), 403);
    await admin.patch(`/api/canned-responses/${c.id}`, { title: 'Hello there' });
    expect((await other.get('/api/canned-responses')).data[0].title).toBe('Hello there');
    await expectStatus(cust.get('/api/canned-responses'), 403);
  });
});

describe('knowledge base', () => {
  it('shows clients only published public articles; word-order independent search', async () => {
    await agent.post('/api/kb/articles', { title: 'How to reset your password', body: 'Click forgot password', category: 'Accounts', published: true });
    await agent.post('/api/kb/articles', { title: 'Escalation playbook', body: 'internal steps', category: 'Internal', visibility: 'INTERNAL', published: true });
    const draft = await agent.post('/api/kb/articles', { title: 'Draft tips', body: 'not ready', published: false });
    const forClient = await cust.get('/api/kb/articles');
    expect(forClient.data.map((a) => a.title)).toEqual(['How to reset your password']);
    expect(forClient.data[0].helpfulYes).toBeUndefined();
    await expectStatus(cust.get(`/api/kb/articles/${draft.id}`), 404);
    expect((await cust.get('/api/kb/articles?q=password%20reset')).data).toHaveLength(1);
    expect((await agent.get('/api/kb/articles?kind=articles')).data.filter((a) => a.category !== 'Resolutions')).toHaveLength(3);
    await expectStatus(cust.post('/api/kb/articles', { title: 'Mine', body: 'x' }), 403);
    await expectStatus(member.del(`/api/kb/articles/${draft.id}`), 403);
    await admin.del(`/api/kb/articles/${draft.id}`);
  });
  it('filters by project and author, and serves an article’s document to whoever can read the article', async () => {
    const pub = await agent.post('/api/kb/articles', { title: 'Release checklist', body: 'Steps for a release', category: 'Guides', published: true });
    const form = new FormData(); form.append('file', new Blob(['%PDF-1.4 checklist']), 'checklist.pdf');
    const f = await agent.req('POST', `/api/kb/articles/${pub.id}/file`, undefined, { form });
    expect(f.name).toBe('checklist.pdf');
    const docs = await cust.get('/api/kb/articles?kind=documents');
    expect(docs.data.map((a) => a.title)).toContain('Release checklist');
    expect((await cust.req('GET', `/api/kb/articles/${pub.id}/file`, undefined, { raw: true })).status).toBe(200);
    const byAuthor = await admin.get(`/api/kb/articles?authorId=${agent.userId}`);
    expect(byAuthor.data.every((a) => a.authorId === agent.userId)).toBe(true);
    expect(byAuthor.authors.some((a) => a.id === agent.userId)).toBe(true);
    const none = await admin.get('/api/kb/articles?projectId=none');
    expect(none.data.length).toBeGreaterThan(0);
    const bad = new FormData(); bad.append('file', new Blob(['MZ']), 'x.exe');
    await expectStatus(agent.req('POST', `/api/kb/articles/${pub.id}/file`, undefined, { form: bad }), 400);
    await expectStatus(cust.req('POST', `/api/kb/articles/${pub.id}/file`, undefined, { form }), 403);
  });
});

describe('live events', () => {
  const base = { orgId: 'o1', type: 'ticket.updated', customerCompanyId: 'c1', assigneeId: 'u9', requesterId: 'u8' };
  it('scopes ticket events to the right client company and hides internal notes', () => {
    const client = { orgId: 'o1', userId: 'u8', isCustomer: true, customerCompanyId: 'c1' };
    expect(visibleTo(client, base, { canViewAllTickets: false })).toBe(true);
    expect(visibleTo(client, { ...base, internal: true }, { canViewAllTickets: false })).toBe(false);
    expect(visibleTo({ ...client, customerCompanyId: 'c2' }, base, { canViewAllTickets: false })).toBe(false);
    expect(visibleTo({ ...client, orgId: 'o2' }, base, { canViewAllTickets: false })).toBe(false);
    expect(visibleTo(client, { orgId: 'o1', type: 'work.changed', projectId: 'p' }, {})).toBe(false);
  });
  it('targets notifications at their recipients only', () => {
    const n = { orgId: 'o1', type: 'notification', userIds: ['u1'] };
    expect(visibleTo({ orgId: 'o1', userId: 'u1' }, n, {})).toBe(true);
    expect(visibleTo({ orgId: 'o1', userId: 'u2' }, n, {})).toBe(false);
  });
  it('streams events over SSE to a signed-in user', async () => {
    const res = await fetch(`${base_()}/api/events`, { headers: { cookie: agent.cookie } });
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reader = res.body.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toMatch(/retry: 5000|event: hello/);
    await cust.post(`/api/tickets/${t2.id}/messages`, { body: 'any update?' });
    let text = '';
    for (let i = 0; i < 5 && !text.includes('ticket.message'); i++) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain(`"ticketId":"${t2.id}"`);
    expect(text).not.toContain('any update?'); // ids only, never content
    await reader.cancel();
  });
});

describe('database file storage', () => {
  it('stores, streams, lists and removes bytes', async () => {
    const s = new DbStorage();
    const { key, sha256 } = await s.put(Buffer.from('hello world'));
    expect(sha256).toHaveLength(64);
    expect((await s.stat(key)).size).toBe(11);
    const chunks = []; for await (const c of s.open(key)) chunks.push(c);
    expect(Buffer.concat(chunks).toString()).toBe('hello world');
    const keys = []; for await (const f of s.list()) keys.push(f.key);
    expect(keys).toContain(key);
    await s.remove(key);
    expect(await s.stat(key)).toBeNull();
  });
});

function base_() { return base; }
