// "Start fresh": the Super Admin clears the company's work data; a backup is saved first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server/app.js';

const PW = 'Blue7Harbor99';
function server(dbPath = ':memory:') {
  const { app, db } = createApp({ dbPath });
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
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b) };
  };
  return { db, client, close: () => new Promise((r) => srv.close(r)) };
}
const count = (db, t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;

async function fill(admin) {
  const t = (await admin.post('/api/tasks', { title: 'Fake task' })).body;
  await admin.post(`/api/tasks/${(t.task ?? t).id}/comments`, { body: 'hello' });
  const fund = (await admin.post('/api/expense-funds', { name: 'Petty' })).body.fund;
  await admin.post('/api/expenses', { fund_id: fund.id, kind: 'received', date: '2026-12-01', details: 'cash', amount: 1000 });
  await admin.post('/api/expenses', { fund_id: fund.id, kind: 'expense', date: '2026-12-02', details: 'tea', amount: 100 });
  const emp = (await admin.post('/api/employees', { name: 'Fake Person' })).body.employee;
  await admin.post('/api/assets', { name: 'Fake PC', category: 'desktop', employee_id: emp.id });
}

test('Super Admin clears tasks, expenses, employees and assets; accounts, settings and the audit log stay; a backup is saved first', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-clear-'));
  const s = server(path.join(dir, 'asmin.db'));
  try {
    const admin = s.client();
    assert.equal((await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW })).status, 201);
    assert.equal((await admin.post('/api/users', { name: 'Mo Member', email: 'mo@x.io', role: 'member', password: 'Green9Valley11' })).status, 201);
    await fill(admin);
    for (const t of ['tasks', 'comments', 'task_history', 'expenses', 'cash_funds', 'employees', 'assets', 'asset_assignments']) assert.ok(count(s.db, t) > 0, t);
    const auditBefore = count(s.db, 'audit_log');

    const r = await admin.post('/api/system/clear-data', { password: PW });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.summary.tasks, 1);
    assert.equal(r.body.summary.expenses, 2);
    assert.equal(r.body.summary.assets, 1);
    for (const t of ['tasks', 'comments', 'task_history', 'expenses', 'expense_history', 'cash_funds', 'employees', 'employee_history', 'assets', 'asset_assignments', 'asset_history', 'notifications']) assert.equal(count(s.db, t), 0, t);
    // Kept: both accounts (and the current sign-in), the audit log plus a record of the clear-out.
    assert.equal(count(s.db, 'users'), 2);
    assert.ok(count(s.db, 'audit_log') > auditBefore);
    assert.ok(s.db.prepare("SELECT 1 FROM audit_log WHERE action = 'system.data_cleared'").get());
    assert.equal((await admin.get('/api/tasks')).status, 200);
    // History tables are append-only again afterwards.
    await admin.post('/api/tasks', { title: 'Real task' });
    assert.throws(() => s.db.prepare('DELETE FROM task_history').run());
    assert.throws(() => s.db.prepare('DELETE FROM audit_log').run());
    // The backup holds the old data.
    const bak = fs.readdirSync(dir).find((f) => f.includes('.before-clear-'));
    assert.ok(bak, 'backup file');
    const { DatabaseSync } = await import('node:sqlite');
    const old = new DatabaseSync(path.join(dir, bak), { readOnly: true });
    assert.equal(old.prepare("SELECT title FROM tasks").get().title, 'Fake task');
    old.close();
    // The member can still sign in.
    const mo = s.client();
    assert.equal((await mo.post('/api/auth/login', { email: 'mo@x.io', password: 'Green9Valley11' })).status, 200);
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('NEGATIVE: a wrong password, a normal admin and a member cannot clear anything', async () => {
  const s = server();
  try {
    const boss = s.client();
    await boss.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    await boss.post('/api/users', { name: 'Ada Admin', email: 'ada@x.io', role: 'admin', password: 'Green9Valley11' });
    await boss.post('/api/users', { name: 'Mo Member', email: 'mo@x.io', role: 'member', password: 'Red4Mountain77' });
    await fill(boss);
    const before = count(s.db, 'tasks');
    const wrong = await boss.post('/api/system/clear-data', { password: 'Wrong1Password' });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.field, 'password');
    assert.equal((await boss.post('/api/system/clear-data', {})).status, 400);
    const ada = s.client();
    await ada.post('/api/auth/login', { email: 'ada@x.io', password: 'Green9Valley11' });
    assert.equal((await ada.post('/api/system/clear-data', { password: 'Green9Valley11' })).status, 403);
    const mo = s.client();
    await mo.post('/api/auth/login', { email: 'mo@x.io', password: 'Red4Mountain77' });
    assert.equal((await mo.post('/api/system/clear-data', { password: 'Red4Mountain77' })).status, 403);
    assert.equal((await s.client().post('/api/system/clear-data', { password: PW })).status, 401);
    assert.equal(count(s.db, 'tasks'), before);
    assert.ok(count(s.db, 'employees') > 0);
  } finally { await s.close(); }
});

test('Remove everything: every account, the data and the audit log go; the setup screen then needs the one-time code', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-reset-'));
  const s = server(path.join(dir, 'asmin.db'));
  try {
    s.db.prepare("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('data_id', 'abc123', NULL, 0)").run();
    const boss = s.client();
    await boss.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    await boss.post('/api/users', { name: 'Mo Member', email: 'mo@x.io', role: 'member', password: 'Green9Valley11' });
    await fill(boss);
    const r = await boss.post('/api/system/clear-data', { password: PW, everything: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.setupCode, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    for (const t of ['users', 'sessions', 'tasks', 'expenses', 'employees', 'assets', 'options', 'access_requests']) assert.equal(count(s.db, t), 0, t);
    // The new audit log starts with the reset itself, by email.
    assert.deepEqual(s.db.prepare('SELECT action, user_email FROM audit_log').all().map((x) => ({ ...x })), [{ action: 'system.factory_reset', user_email: 'boss@x.io' }]);
    assert.equal(s.db.prepare("SELECT value FROM settings WHERE key = 'data_id'").get().value, 'abc123');
    assert.throws(() => s.db.prepare('DELETE FROM audit_log').run(), 'audit log is append-only again');
    assert.ok(fs.readdirSync(dir).some((f) => f.includes('.before-clear-')));
    // Signed out; the site asks for setup with a code.
    assert.equal((await boss.get('/api/tasks')).status, 401);
    assert.deepEqual((await s.client().get('/api/setup/status')).body, { needsSetup: true, needsCode: true });
    const fresh = s.client();
    const ok = await fresh.post('/api/setup', { name: 'Ann Again', email: 'boss@x.io', password: 'Red4Mountain77', setup_code: r.body.setupCode.toUpperCase().replace(/-/g, ' ') });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal((await fresh.get('/api/tasks')).status, 200);
    assert.deepEqual((await s.client().get('/api/setup/status')).body, { needsSetup: false });
  } finally { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('NEGATIVE: after "remove everything", setup without the code or with a wrong one is refused; a plain new install needs no code', async () => {
  const s = server();
  try {
    const boss = s.client();
    await boss.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    assert.equal((await boss.post('/api/system/clear-data', { password: 'Wrong1Password', everything: true })).status, 400);
    assert.equal(count(s.db, 'users'), 1);
    const r = await boss.post('/api/system/clear-data', { password: PW, everything: true });
    assert.equal(r.status, 200);
    const stranger = s.client();
    const none = await stranger.post('/api/setup', { name: 'Eve', email: 'eve@x.io', password: 'Red4Mountain77' });
    assert.equal(none.status, 403);
    assert.equal(none.body.field, 'setup_code');
    assert.equal((await stranger.post('/api/setup', { name: 'Eve', email: 'eve@x.io', password: 'Red4Mountain77', setup_code: 'aaaa-bbbb-cccc' })).status, 403);
    assert.equal(count(s.db, 'users'), 0);
    // The code works once only.
    assert.equal((await s.client().post('/api/setup', { name: 'Ann', email: 'boss@x.io', password: 'Red4Mountain77', setup_code: r.body.setupCode })).status, 201);
    assert.equal((await s.client().post('/api/setup', { name: 'Eve', email: 'eve@x.io', password: 'Red4Mountain77', setup_code: r.body.setupCode })).status, 409);
  } finally { await s.close(); }
  const plain = server();
  try {
    assert.deepEqual((await plain.client().get('/api/setup/status')).body, { needsSetup: true });
    assert.equal((await plain.client().post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW })).status, 201);
  } finally { await plain.close(); }
});
