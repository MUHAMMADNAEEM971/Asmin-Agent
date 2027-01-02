// "Request access" from the sign-in page, approved or rejected by an admin (API level).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';
import { MAX_PENDING } from '../../server/routes/accessRequests.js';

function server(opts = {}) {
  const sent = [];
  const mailer = opts.noMail ? null : { from: 'x', send: async (m) => { sent.push(m); } };
  const { app, db } = createApp({ dbPath: ':memory:', mailer, requestRateLimit: 1000, ...opts });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = () => {
    let cookie = ''; let csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const text = await r.text();
      let json = null; try { json = JSON.parse(text); } catch { json = text; }
      if (json?.csrf) csrf = json.csrf;
      return { status: r.status, body: json };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b) };
  };
  const tick = () => new Promise((r) => setTimeout(r, 20));
  return { db, sent, client, tick, close: () => srv.close() };
}
const PW = 'Copper4Meadow77';
async function withAdmin(s) {
  const admin = s.client();
  await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: 'Blue7Harbor99' });
  return admin;
}

test('request access → admin sees it, is notified and emailed → approves → the person signs in', async () => {
  const s = server();
  try {
    const admin = await withAdmin(s);
    const anon = s.client();
    assert.deepEqual((await anon.get('/api/auth/request-access/available')).body, { enabled: true });
    const r = await anon.post('/api/auth/request-access', { name: '  Sara   Khan ', email: ' SARA@x.io ', note: 'New in accounts' });
    assert.equal(r.status, 200);
    assert.match(r.body.message, /sent to the admin/);
    await s.tick();
    // The admin gets an in-app notice and an email; nothing else can see the request.
    const notes = (await admin.get('/api/notifications')).body.items;
    assert.ok(notes.some((n) => n.kind === 'access_request' && n.message.includes('sara@x.io')));
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0].to, 'boss@x.io');
    assert.match(s.sent[0].text, /Sara Khan \(sara@x\.io\) asked for access/);
    const list = (await admin.get('/api/access-requests')).body;
    assert.equal(list.pending.length, 1);
    const q = list.pending[0];
    assert.deepEqual([q.name, q.email, q.note], ['Sara Khan', 'sara@x.io', 'New in accounts']);
    // NEGATIVE: before approval she cannot sign in.
    assert.equal((await s.client().post('/api/auth/login', { email: 'sara@x.io', password: PW })).status, 401);

    const made = await admin.post('/api/users', { name: q.name, email: q.email, role: 'member', expense_access: 'view', password: PW, access_request_id: q.id });
    assert.equal(made.status, 201);
    assert.equal(made.body.approvalEmailed, true);
    assert.equal(made.body.expenseAccess, 'view');
    await s.tick();
    const mail = s.sent.find((m) => m.to === 'sara@x.io');
    assert.match(mail.subject, /approved/);
    assert.doesNotMatch(mail.text, new RegExp(PW)); // the password is never emailed
    assert.equal((await admin.get('/api/access-requests')).body.pending.length, 0);
    assert.equal(s.db.prepare('SELECT status FROM access_requests WHERE id = ?').get(q.id).status, 'approved');
    const sara = s.client();
    assert.equal((await sara.post('/api/auth/login', { email: 'sara@x.io', password: PW })).status, 200);
    const audit = s.db.prepare('SELECT action FROM audit_log').all().map((a) => a.action);
    assert.ok(audit.includes('access.requested') && audit.includes('access.approved'));
  } finally { s.close(); }
});

test('NEGATIVE: an approved request cannot be used twice, and the email cannot be swapped', async () => {
  const s = server();
  try {
    const admin = await withAdmin(s);
    await s.client().post('/api/auth/request-access', { name: 'Ali', email: 'ali@x.io' });
    const q = (await admin.get('/api/access-requests')).body.pending[0];
    const swapped = await admin.post('/api/users', { name: 'Ali', email: 'other@x.io', role: 'member', password: PW, access_request_id: q.id });
    assert.equal(swapped.status, 400);
    assert.equal(swapped.body.field, 'email');
    // Nothing was saved: the transaction rolled back.
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'other@x.io'").get().n, 0);
    assert.equal((await admin.post('/api/users', { name: 'Ali', email: 'ali@x.io', role: 'member', password: PW, access_request_id: q.id })).status, 201);
    const again = await admin.post('/api/users', { name: 'Ali Two', email: 'ali2@x.io', role: 'member', password: PW, access_request_id: q.id });
    assert.equal(again.status, 409);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'ali2@x.io'").get().n, 0);
    assert.equal((await admin.post(`/api/access-requests/${q.id}/reject`)).status, 409);
  } finally { s.close(); }
});

test('NEGATIVE: same answer for existing, repeated and bot requests; none create a second request', async () => {
  const s = server();
  try {
    const admin = await withAdmin(s);
    const anon = s.client();
    const first = await anon.post('/api/auth/request-access', { name: 'Zed', email: 'zed@x.io' });
    const repeat = await anon.post('/api/auth/request-access', { name: 'Zed', email: 'zed@x.io' });
    const existing = await anon.post('/api/auth/request-access', { name: 'Fake Boss', email: 'boss@x.io' });
    const bot = await anon.post('/api/auth/request-access', { name: 'Bot', email: 'bot@x.io', website: 'http://spam' });
    for (const r of [repeat, existing, bot]) { assert.equal(r.status, 200); assert.equal(r.body.message, first.body.message); }
    assert.deepEqual((await admin.get('/api/access-requests')).body.pending.map((p) => p.email), ['zed@x.io']);
    // Bad input
    assert.equal((await anon.post('/api/auth/request-access', { name: '', email: 'a@x.io' })).body.field, 'name');
    assert.equal((await anon.post('/api/auth/request-access', { name: 'A', email: 'not-an-email' })).body.field, 'email');
    assert.equal((await anon.post('/api/auth/request-access', { name: 'A', email: 'a@x.io', note: 'x'.repeat(301) })).body.field, 'note');
    // Rejected: cannot ask again within a day, and no account exists.
    const q = (await admin.get('/api/access-requests')).body.pending[0];
    assert.equal((await admin.post(`/api/access-requests/${q.id}/reject`)).status, 200);
    await anon.post('/api/auth/request-access', { name: 'Zed', email: 'zed@x.io' });
    assert.equal((await admin.get('/api/access-requests')).body.pending.length, 0);
    assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'zed@x.io'").get().n, 0);
  } finally { s.close(); }
});

test('NEGATIVE: only admins see and decide requests; switched off means no requests at all', async () => {
  const s = server();
  try {
    const admin = await withAdmin(s);
    await admin.post('/api/users', { name: 'Max Manager', email: 'max@x.io', role: 'manager', password: PW });
    const max = s.client();
    await max.post('/api/auth/login', { email: 'max@x.io', password: PW });
    await s.client().post('/api/auth/request-access', { name: 'Eve', email: 'eve@x.io' });
    assert.equal((await max.get('/api/access-requests')).status, 403);
    assert.equal((await max.post('/api/access-requests/1/reject')).status, 403);
    assert.equal((await max.post('/api/access-requests/settings', { enabled: false })).status, 403);
    assert.equal((await s.client().get('/api/access-requests')).status, 401);

    assert.equal((await admin.post('/api/access-requests/settings', { enabled: 'no' })).status, 400);
    assert.deepEqual((await admin.post('/api/access-requests/settings', { enabled: false })).body, { enabled: false });
    const anon = s.client();
    assert.deepEqual((await anon.get('/api/auth/request-access/available')).body, { enabled: false });
    assert.equal((await anon.post('/api/auth/request-access', { name: 'Late', email: 'late@x.io' })).status, 403);
    assert.equal((await admin.post('/api/access-requests/settings', { enabled: true })).body.enabled, true);
  } finally { s.close(); }
});

test('NEGATIVE: before setup there is no admin, so requests are refused', async () => {
  const s = server();
  try {
    const r = await s.client().post('/api/auth/request-access', { name: 'Early', email: 'early@x.io' });
    assert.equal(r.status, 503);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM access_requests').get().n, 0);
  } finally { s.close(); }
});

test('NEGATIVE: per-IP limit, waiting-list cap, and no email when mail is not set up', async () => {
  const s = server({ requestRateLimit: 2, noMail: true });
  try {
    await withAdmin(s);
    const anon = s.client();
    assert.equal((await anon.post('/api/auth/request-access', { name: 'A', email: 'a1@x.io' })).status, 200);
    assert.equal((await anon.post('/api/auth/request-access', { name: 'A', email: 'a2@x.io' })).status, 200);
    assert.equal((await anon.post('/api/auth/request-access', { name: 'A', email: 'a3@x.io' })).status, 429);
  } finally { s.close(); }
  const c = server({ noMail: true });
  try {
    const admin = await withAdmin(c);
    const ins = c.db.prepare("INSERT INTO access_requests (name, email, status, created_at) VALUES ('P', ?, 'pending', 0)");
    for (let i = 0; i < MAX_PENDING; i += 1) ins.run(`p${i}@x.io`);
    assert.equal((await c.client().post('/api/auth/request-access', { name: 'One more', email: 'more@x.io' })).status, 429);
    const q = (await admin.get('/api/access-requests')).body.pending[0];
    const made = await admin.post('/api/users', { name: 'P', email: q.email, role: 'member', password: PW, access_request_id: q.id });
    assert.equal(made.body.approvalEmailed, false);
    assert.equal(c.sent.length, 0);
  } finally { c.close(); }
});
