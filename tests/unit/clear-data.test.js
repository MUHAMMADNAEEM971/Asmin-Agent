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
