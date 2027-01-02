// Forgot password by email, and per-person Expenses access (API level, no browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';
import { expenseAccess } from '../../server/access.js';
import { resetEmail } from '../../server/mailer.js';

function server(opts = {}) {
  const sent = [];
  const mailer = opts.noMail ? null : { from: 'x', send: async (m) => { sent.push(m); } };
  const { app, db } = createApp({ dbPath: ':memory:', mailer, ...opts });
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
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b) };
  };
  const tick = () => new Promise((r) => setTimeout(r, 20)); // emails are sent in the background
  return { db, sent, client, tick, close: () => srv.close() };
}

async function withAdmin(s) {
  const admin = s.client();
  await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: 'Blue7Harbor99' });
  return admin;
}

test('forgot password: a link goes to the saved email; the new password works and the link works once', async () => {
  const s = server();
  try {
    const admin = await withAdmin(s);
    const mo = (await admin.post('/api/users', { name: 'Mo Member', email: 'mo@x.io', password: 'Green9Valley11', role: 'member' })).body;
    const moOld = s.client();
    assert.equal((await moOld.post('/api/auth/login', { email: 'mo@x.io', password: 'Green9Valley11' })).status, 200);

    const anon = s.client();
    assert.deepEqual((await anon.get('/api/auth/reset/available')).body, { email: true });
    const r = await anon.post('/api/auth/forgot', { email: '  MO@x.io ' });
    assert.equal(r.status, 200);
    await s.tick();
    assert.equal(s.sent.length, 1);
    assert.equal(s.sent[0].to, 'mo@x.io');
    assert.match(s.sent[0].subject, /Reset your Opsly password/);
    const token = s.sent[0].text.match(/#\/reset\?token=([\w-]+)/)[1];
    // Only a hash of the token is stored.
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE token_hash = ?').get(token).n, 0);

    assert.equal((await anon.post('/api/auth/reset/check', { token })).body.email, 'mo@x.io');
    // NEGATIVE: a weak password is refused and the link still works afterwards.
    const weak = await anon.post('/api/auth/reset', { token, password: 'short1' });
    assert.equal(weak.status, 400);
    assert.equal(weak.body.field, 'password');
    assert.equal((await anon.post('/api/auth/reset', { token, password: 'NewPlace42now' })).status, 200);
    await s.tick();
    assert.match(s.sent[1].subject, /was changed/);

    // Signed out everywhere; the old password no longer works; the new one does.
    assert.equal((await moOld.get('/api/auth/me')).status, 401);
    assert.equal((await s.client().post('/api/auth/login', { email: 'mo@x.io', password: 'Green9Valley11' })).status, 401);
    assert.equal((await s.client().post('/api/auth/login', { email: 'mo@x.io', password: 'NewPlace42now' })).status, 200);
    // NEGATIVE: the same link cannot be used twice.
    assert.equal((await anon.post('/api/auth/reset', { token, password: 'Another42pass' })).status, 410);
    assert.equal((await anon.post('/api/auth/reset/check', { token })).status, 410);
    // Audited.
    const actions = s.db.prepare("SELECT action FROM audit_log WHERE target = ?").all(`user:${mo.id}`).map((x) => x.action);
    assert.ok(actions.includes('auth.reset_requested') && actions.includes('user.password_reset_by_email'));
  } finally { s.close(); }
});

test('forgot password NEGATIVE: same answer for unknown emails, no email for deactivated people, older links cancelled, expiry, limits, a locked account is unlocked', async () => {
  const s = server({ resetRateLimit: 1000 });
  try {
    const admin = await withAdmin(s);
    const mo = (await admin.post('/api/users', { name: 'Mo Member', email: 'mo@x.io', password: 'Green9Valley11', role: 'member' })).body;
    const zed = (await admin.post('/api/users', { name: 'Zed Gone', email: 'zed@x.io', password: 'Green9Valley11', role: 'member' })).body;
    await admin.patch(`/api/users/${zed.id}`, { active: false });
    const anon = s.client();
    const known = await anon.post('/api/auth/forgot', { email: 'mo@x.io' });
    const unknown = await anon.post('/api/auth/forgot', { email: 'nobody@x.io' });
    const gone = await anon.post('/api/auth/forgot', { email: 'zed@x.io' });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.body.message.replace('nobody@x.io', ''), known.body.message.replace('mo@x.io', ''));
    assert.equal(gone.status, 200);
    await s.tick();
    assert.deepEqual(s.sent.map((m) => m.to), ['mo@x.io']);
    const first = s.sent[0].text.match(/token=([\w-]+)/)[1];

    // Asking again cancels the older link.
    await anon.post('/api/auth/forgot', { email: 'mo@x.io' });
    await s.tick();
    const second = s.sent[1].text.match(/token=([\w-]+)/)[1];
    assert.equal((await anon.post('/api/auth/reset/check', { token: first })).status, 410);
    assert.equal((await anon.post('/api/auth/reset/check', { token: second })).status, 200);

    // At most 3 emails per person per hour.
    await anon.post('/api/auth/forgot', { email: 'mo@x.io' });
    await anon.post('/api/auth/forgot', { email: 'mo@x.io' });
    await s.tick();
    assert.equal(s.sent.length, 3);

    // An expired link is refused.
    const third = s.sent[2].text.match(/token=([\w-]+)/)[1];
    s.db.prepare('UPDATE password_resets SET expires_at = 1 WHERE used_at IS NULL').run();
    assert.equal((await anon.post('/api/auth/reset', { token: third, password: 'NewPlace42now' })).status, 410);

    // Bad input.
    assert.equal((await anon.post('/api/auth/forgot', { email: 'not-an-email' })).status, 400);
    assert.equal((await anon.post('/api/auth/reset', { token: 'x', password: 'NewPlace42now' })).status, 410);

    // A successful reset also clears a lockout.
    s.db.prepare('UPDATE users SET locked_until = ? WHERE id = ?').run(Date.now() + 3_600_000, mo.id);
    s.db.prepare('DELETE FROM password_resets').run();
    await anon.post('/api/auth/forgot', { email: 'mo@x.io' });
    await s.tick();
    const fresh = s.sent.at(-1).text.match(/token=([\w-]+)/)[1];
    assert.equal((await anon.post('/api/auth/reset', { token: fresh, password: 'NewPlace42now' })).status, 200);
    assert.equal((await s.client().post('/api/auth/login', { email: 'mo@x.io', password: 'NewPlace42now' })).status, 200);
  } finally { s.close(); }
});

test('forgot password NEGATIVE: without email settings the page says to ask the admin; the email text escapes names', async () => {
  const s = server({ noMail: true });
  try {
    await withAdmin(s);
    const anon = s.client();
    assert.deepEqual((await anon.get('/api/auth/reset/available')).body, { email: false });
    const r = await anon.post('/api/auth/forgot', { email: 'boss@x.io' });
    assert.equal(r.status, 503);
    assert.match(r.body.error, /Ask your admin/);
  } finally { s.close(); }
  const mail = resetEmail({ name: '<b>Eve</b>', link: 'https://x/#/reset?token=abc"><script>', minutes: 30 });
  assert.ok(!mail.html.includes('<b>Eve</b>') && !mail.html.includes('"><script>'));
});

test('forgot password NEGATIVE: one address can only ask so many times in 15 minutes', async () => {
  const s = server({ resetRateLimit: 3 });
  try {
    await withAdmin(s);
    const anon = s.client();
    for (let i = 0; i < 3; i += 1) assert.equal((await anon.post('/api/auth/forgot', { email: 'boss@x.io' })).status, 200);
    assert.equal((await anon.post('/api/auth/forgot', { email: 'boss@x.io' })).status, 429);
    assert.equal((await anon.post('/api/auth/reset', { token: 'x'.repeat(43), password: 'NewPlace42now' })).status, 429);
  } finally { s.close(); }
});

test('expenseAccess: admin always edits; managers edit and members have none unless changed', () => {
  assert.equal(expenseAccess({ role: 'admin', expense_access: 'none' }), 'edit');
  assert.equal(expenseAccess({ role: 'manager' }), 'edit');
  assert.equal(expenseAccess({ role: 'manager', expense_access: 'view' }), 'view');
  assert.equal(expenseAccess({ role: 'member' }), 'none');
  assert.equal(expenseAccess({ role: 'member', expense_access: 'view' }), 'view');
  assert.equal(expenseAccess({ role: 'member', expense_access: 'bogus' }), 'none');
  assert.equal(expenseAccess(null), 'none');
});

test('expenses access: a person with "Can view" sees and exports the sheet but every change is refused', async () => {
  const s = server();
  try {
    const admin = await withAdmin(s);
    const fund = (await admin.post('/api/expense-funds', { name: 'Office' })).body.fund;
    const entry = (await admin.post('/api/expenses', { fund_id: fund.id, kind: 'expense', date: '2026-12-01', details: 'Milk', amount: 500 })).body.entry;
    const mo = (await admin.post('/api/users', { name: 'Mo Member', email: 'mo@x.io', password: 'Green9Valley11', role: 'member' })).body;
    assert.equal(mo.expenseAccess, 'none');
    const m = s.client();
    await m.post('/api/auth/login', { email: 'mo@x.io', password: 'Green9Valley11' });
    // NEGATIVE: default for a member is no access.
    assert.equal((await m.get('/api/expenses')).status, 403);

    const set = await admin.patch(`/api/users/${mo.id}`, { expense_access: 'view' });
    assert.equal(set.body.expenseAccess, 'view');
    // The change applies at once, without signing in again.
    assert.equal((await m.get('/api/auth/me')).body.user.expenseAccess, 'view');
    const list = await m.get('/api/expenses');
    assert.equal(list.status, 200);
    assert.equal(list.body.totals.count, 1);
    assert.equal((await m.get(`/api/expenses/${entry.id}`)).status, 200);
    assert.equal((await m.get('/api/expenses/export?format=csv')).status, 200);
    assert.equal((await m.get('/api/expenses/export?format=pdf')).status, 200);
    // NEGATIVE: every change is refused, with a clear message.
    const tries = [
      await m.post('/api/expenses', { fund_id: fund.id, kind: 'expense', date: '2026-12-02', details: 'x', amount: 1 }),
      await m.patch(`/api/expenses/${entry.id}`, { version: entry.version, amount: 1 }),
      await m.post(`/api/expenses/${entry.id}/restore`),
      await m.post('/api/expense-funds', { name: 'Sneaky' }),
      await m.post('/api/expenses/import/preview', { filename: 'a.csv', data: '' }),
      await m.post(`/api/expenses/${entry.id}/receipts`, { filename: 'a.png', data: '' }),
    ];
    for (const t of tries) { assert.equal(t.status, 403); assert.match(t.body.error, /view expenses but not change/); }
    assert.equal((await admin.get(`/api/expenses/${entry.id}`)).body.entry.amount, 500);

    // Edit access lets them add; taking access away blocks reading again.
    await admin.patch(`/api/users/${mo.id}`, { expense_access: 'edit' });
    assert.equal((await m.post('/api/expenses', { fund_id: fund.id, kind: 'expense', date: '2026-12-02', details: 'Tea', amount: 100 })).status, 201);
    await admin.patch(`/api/users/${mo.id}`, { expense_access: 'none' });
    assert.equal((await m.get('/api/expenses')).status, 403);
    // NEGATIVE: unknown value; only admins may change it; admins can't be limited.
    assert.equal((await admin.patch(`/api/users/${mo.id}`, { expense_access: 'owner' })).status, 400);
    assert.equal((await m.patch(`/api/users/${mo.id}`, { expense_access: 'edit' })).status, 403);
    const me = (await admin.get('/api/auth/me')).body.user;
    assert.equal((await admin.patch(`/api/users/${me.id}`, { expense_access: 'none' })).body.expenseAccess, 'edit');
    // "default" goes back to the role's default.
    assert.equal((await admin.patch(`/api/users/${mo.id}`, { expense_access: 'default' })).body.expenseAccessSet, null);
  } finally { s.close(); }
});

test('expenses access: a manager set to "Can view" can no longer change expenses', async () => {
  const s = server();
  try {
    const admin = await withAdmin(s);
    const fund = (await admin.post('/api/expense-funds', { name: 'Office' })).body.fund;
    const sara = (await admin.post('/api/users', { name: 'Sara Manager', email: 'sara@x.io', password: 'Green9Valley11', role: 'manager', expense_access: 'view' })).body;
    assert.equal(sara.expenseAccess, 'view');
    const m = s.client();
    await m.post('/api/auth/login', { email: 'sara@x.io', password: 'Green9Valley11' });
    assert.equal((await m.get('/api/expenses')).status, 200);
    assert.equal((await m.post('/api/expenses', { fund_id: fund.id, kind: 'expense', date: '2026-12-02', details: 'x', amount: 1 })).status, 403);
    // NEGATIVE: a bad value when adding a person is refused.
    assert.equal((await admin.post('/api/users', { name: 'Bad Value', email: 'bad@x.io', password: 'Green9Valley11', role: 'member', expense_access: 'all' })).status, 400);
  } finally { s.close(); }
});
