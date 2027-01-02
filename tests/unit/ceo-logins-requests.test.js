// CEO (view only) role, pasted-password sign-in, and bell notices for every access request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';

const PW = 'Blue7Harbor99';
function server() {
  const { app, db } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = () => {
    let cookie = ''; let csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { json = text; }
      if (json?.csrf) csrf = json.csrf;
      return { status: r.status, body: json };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), del: (u, b) => call('DELETE', u, b) };
  };
  return { db, client, close: () => srv.close() };
}
async function withAdmin(fn) {
  const s = server();
  try {
    const admin = s.client();
    assert.equal((await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW })).status, 201);
    await fn(s, admin);
  } finally { s.close(); }
}

test('CEO (view only) sees tasks, dashboard, reports, assets, employees and expenses', async () => {
  await withAdmin(async (s, admin) => {
    await admin.post('/api/tasks', { title: 'Pay rent' });
    const r = await admin.post('/api/users', { name: 'Cara Ceo', email: 'ceo@x.io', role: 'viewer', password: 'Green9Valley11' });
    assert.equal(r.status, 201);
    assert.equal(r.body.role, 'viewer');
    assert.equal(r.body.readOnly, true);
    assert.equal(r.body.expenseAccess, 'view');
    const ceo = s.client();
    assert.equal((await ceo.post('/api/auth/login', { email: 'ceo@x.io', password: 'Green9Valley11' })).status, 200);
    const tasks = await ceo.get('/api/tasks');
    assert.equal(tasks.status, 200);
    assert.ok(tasks.body.some((t) => t.title === 'Pay rent'), 'sees tasks made by others');
    for (const u of ['/api/dashboard', '/api/stats', '/api/assets', '/api/employees', '/api/expenses', '/api/supplies', '/api/users']) {
      const x = await ceo.get(u);
      assert.ok([200, 404].includes(x.status), `${u}: ${x.status}`);
      assert.notEqual(x.status, 403, u);
    }
    // Their own account still works: notifications, password, sign out.
    assert.equal((await ceo.post('/api/notifications/read', { ids: [] })).status, 200);
    assert.equal((await ceo.post('/api/auth/password', { current: 'Green9Valley11', next: 'Green9Valley22' })).status, 200);
  });
});

test('NEGATIVE: CEO (view only) cannot change anything, even by calling the API directly', async () => {
  await withAdmin(async (s, admin) => {
    const t = (await admin.post('/api/tasks', { title: 'Keep me' })).body;
    await admin.post('/api/users', { name: 'Cara Ceo', email: 'ceo@x.io', role: 'viewer', password: 'Green9Valley11' });
    const ceo = s.client();
    await ceo.post('/api/auth/login', { email: 'ceo@x.io', password: 'Green9Valley11' });
    const tries = [
      await ceo.post('/api/tasks', { title: 'Sneaky' }),
      await ceo.patch(`/api/tasks/${t.id}`, { title: 'Changed', version: t.version }),
      await ceo.del(`/api/tasks/${t.id}`),
      await ceo.post('/api/assets', { name: 'Laptop', category: 'laptop' }),
      await ceo.post('/api/expenses', { date: '2027-01-01', details: 'Tea', amount: 100, kind: 'expense', category: 'meals' }),
      await ceo.post('/api/users', { name: 'X Y', email: 'xy@x.io', role: 'admin', password: 'Green9Valley11' }),
    ];
    for (const r of tries) { assert.equal(r.status, 403); assert.match(r.body.error, /view-only/); }
    const after = (await admin.get(`/api/tasks/${t.id}`)).body; assert.equal((after.task ?? after).title, 'Keep me');
    assert.equal((await ceo.get('/api/audit')).status, 403, 'admin pages stay admin-only');
    assert.equal((await admin.post('/api/users', { name: 'Bad Role', email: 'br@x.io', role: 'ceo', password: 'Green9Valley11' })).status, 400);
    const denied = s.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'access.denied' AND details LIKE '%view_only%'").get().n;
    assert.ok(denied >= 6, 'refusals are in the audit log');
  });
});

test('an admin can turn a CEO into a manager (and back); the change signs them out', async () => {
  await withAdmin(async (s, admin) => {
    const u = (await admin.post('/api/users', { name: 'Cara Ceo', email: 'ceo@x.io', role: 'viewer', password: 'Green9Valley11' })).body;
    const ceo = s.client();
    await ceo.post('/api/auth/login', { email: 'ceo@x.io', password: 'Green9Valley11' });
    const m = await admin.patch(`/api/users/${u.id}`, { role: 'manager' });
    assert.equal(m.body.role, 'manager');
    assert.equal(m.body.readOnly, false);
    assert.equal((await ceo.get('/api/tasks')).status, 401, 'signed out after the change');
    await ceo.post('/api/auth/login', { email: 'ceo@x.io', password: 'Green9Valley11' });
    assert.equal((await ceo.post('/api/tasks', { title: 'Now I can' })).status, 201);
    assert.equal((await admin.patch(`/api/users/${u.id}`, { role: 'viewer' })).body.role, 'viewer');
  });
});

test('sign-in accepts a password pasted from a chat app (space, invisible character, smart dash)', async () => {
  await withAdmin(async (s, admin) => {
    await admin.post('/api/users', { name: 'Sam New', email: 'sam@x.io', role: 'member', password: 'kf7m-29xq-pt4h' });
    for (const pasted of ['kf7m-29xq-pt4h ', '\nkf7m-29xq-pt4h\n', 'kf7m\u201129xq\u2013pt4h', '\u200Bkf7m-29xq-pt4h\u00A0']) {
      const c = s.client();
      assert.equal((await c.post('/api/auth/login', { email: ' Sam@X.io ', password: pasted })).status, 200, JSON.stringify(pasted));
    }
  });
});

test('NEGATIVE: a wrong password is still refused and counted, cleaned or not', async () => {
  await withAdmin(async (s, admin) => {
    await admin.post('/api/users', { name: 'Sam New', email: 'sam@x.io', role: 'member', password: 'kf7m-29xq-pt4h' });
    const c = s.client();
    for (const bad of ['KF7M-29XQ-PT4H', 'kf7m-29xq-pt4', 'kf7m 29xq pt4h', ' ']) {
      assert.equal((await c.post('/api/auth/login', { email: 'sam@x.io', password: bad })).status, 401, JSON.stringify(bad));
    }
    assert.equal(s.db.prepare("SELECT failed_attempts FROM users WHERE email = 'sam@x.io'").get().failed_attempts, 4);
  });
});

test('every access request reaches the admins’ bell: new, repeated, and from someone who already has an account', async () => {
  await withAdmin(async (s, admin) => {
    const anon = s.client();
    await admin.post('/api/users', { name: 'Sam New', email: 'sam@x.io', role: 'member', password: 'kf7m-29xq-pt4h' });
    const bell = async () => (await admin.get('/api/notifications')).body.items.filter((n) => n.kind === 'access_request').map((n) => n.message);
    assert.equal((await anon.post('/api/auth/request-access', { name: 'Rita Req', email: 'rita@x.io' })).status, 200);
    assert.equal((await bell()).length, 1);
    await anon.post('/api/auth/request-access', { name: 'Rita Req', email: 'rita@x.io' });
    assert.match((await bell()).join('|'), /Rita Req \(rita@x\.io\) asked again/);
    await anon.post('/api/auth/request-access', { name: 'Sam New', email: 'sam@x.io' });
    const msgs = await bell();
    assert.match(msgs.join('|'), /sam@x\.io\) asked for access but already has an account.*Reset password/);
    // The person sees the same answer either way.
    const a = await anon.post('/api/auth/request-access', { name: 'Zed New', email: 'zed@x.io' });
    const b = await anon.post('/api/auth/request-access', { name: 'Sam New', email: 'sam@x.io' });
    assert.equal(a.body.message, b.body.message);
  });
});

test('NEGATIVE: repeats within an hour and bot sign-ups do not flood the bell', async () => {
  await withAdmin(async (s, admin) => {
    const anon = s.client();
    await anon.post('/api/auth/request-access', { name: 'Rita Req', email: 'rita@x.io' });
    for (let i = 0; i < 3; i++) await anon.post('/api/auth/request-access', { name: 'Rita Req', email: 'rita@x.io' });
    await anon.post('/api/auth/request-access', { name: 'Bot', email: 'bot@x.io', website: 'http://spam' });
    const items = (await admin.get('/api/notifications')).body.items.filter((n) => n.kind === 'access_request');
    assert.equal(items.length, 2, 'the request, then one "asked again"');
    assert.ok(!items.some((n) => /bot@x/.test(n.message)));
  });
});
