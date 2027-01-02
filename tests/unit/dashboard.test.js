// Admin dashboard API: real counts from live data, expenses only for people allowed, members refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';

async function setup() {
  const { app, db } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = () => {
    let cookie = ''; let csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const out = await r.json();
      if (out?.csrf) csrf = out.csrf;
      return { status: r.status, body: out };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b) };
  };
  const admin = client();
  await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: 'Blue7Harbor99' });
  const mk = async (role, email, extra = {}) => {
    const r = await admin.post('/api/users', { name: `${role} person`, email, password: 'Green9Valley11', role, ...extra });
    assert.equal(r.status, 201);
    const c = client(); await c.post('/api/auth/login', { email, password: 'Green9Valley11' }); return c;
  };
  return { db, admin, mk, close: () => srv.close() };
}

test('dashboard counts tasks, people, equipment, expenses, attention, upcoming and activity', async () => {
  const s = await setup();
  try {
    const T = '2026-06-15';
    const t = (title, due, extra = {}) => s.admin.post('/api/tasks', { title, due_date: due, ...extra });
    await t('Late one', '2026-06-10');
    await t('Today one', T);
    await t('Soon one', '2026-06-18');
    const done = (await t('Finished', T)).body;
    await s.admin.patch(`/api/tasks/${done.id}`, { version: done.version, status: 'done' });
    const sara = (await s.admin.post('/api/employees', { name: 'Sara Khan', department: 'Finance', joining_date: '2026-06-02' })).body.employee;
    await s.admin.post('/api/employees', { name: 'New Joiner', joining_date: '2026-06-20' });
    const gone = (await s.admin.post('/api/employees', { name: 'Gone Guy' })).body.employee;
    await s.admin.post('/api/assets', { name: 'Laptop', category: 'laptop', employee_id: gone.id, warranty_until: '2026-06-25' });
    await s.admin.post('/api/assets', { name: 'Mouse', category: 'mouse', employee_id: sara.id });
    await s.admin.patch(`/api/employees/${gone.id}`, { version: gone.version + 0, status: 'resigned' });
    const fund = (await s.admin.post('/api/expense-funds', { name: 'Petty cash' })).body.fund;
    const xp = (b) => s.admin.post('/api/expenses', { fund_id: fund.id, kind: 'expense', category: 'kitchen', details: 'Tea', ...b });
    await xp({ date: '2026-06-03', amount: 1500 });
    await xp({ date: '2026-05-20', amount: 700 });
    await s.admin.post('/api/expenses', { fund_id: fund.id, kind: 'received', date: '2026-06-01', details: 'Top up', amount: 10000 });

    const r = await s.admin.get(`/api/dashboard?today=${T}`);
    assert.equal(r.status, 200);
    const d = r.body;
    assert.equal(d.tasks.open, 3);
    assert.equal(d.tasks.overdue, 1);
    assert.equal(d.tasks.dueToday, 1);
    assert.equal(d.tasks.dueWeek, 1);
    assert.equal(d.tasks.done, 1);
    assert.equal(d.tasks.weekly.length, 8);
    assert.equal(d.employees.current, 2);
    assert.equal(d.employees.joinedThisMonth, 1);
    assert.equal(d.assets.total, 2);
    assert.equal(d.assets.assigned, 2);
    assert.equal(d.assets.warrantyExpiring, 1);
    assert.equal(d.expenses.spent, 1500);
    assert.equal(d.expenses.received, 10000);
    assert.equal(d.expenses.lastMonthSpent, 700);
    assert.equal(d.expenses.byMonth.length, 6);
    assert.deepEqual(d.expenses.byCategory, [{ category: 'kitchen', amount: 1500 }]);
    const keys = d.attention.map((a) => a.key);
    for (const k of ['overdue', 'leaver_assets', 'warranty', 'offboarding']) assert.ok(keys.includes(k), k);
    const kinds = d.upcoming.map((u) => u.kind);
    assert.ok(kinds.includes('task') && kinds.includes('warranty') && kinds.includes('joining'));
    assert.ok(d.upcoming.every((u, i, a) => !i || a[i - 1].date <= u.date), 'sorted by date');
    assert.ok(d.activity.some((a) => a.kind === 'asset') && d.activity.some((a) => a.kind === 'employee') && d.activity.some((a) => a.kind === 'task'));
  } finally { s.close(); }
});

test('NEGATIVE dashboard: members refused, managers without expense access get no money figures, bad date refused', async () => {
  const s = await setup();
  try {
    const member = await s.mk('member', 'mem@x.io');
    assert.equal((await member.get('/api/dashboard')).status, 403);
    const mgr = await s.mk('manager', 'mgr@x.io', { expense_access: 'none' });
    const d = (await mgr.get('/api/dashboard')).body;
    assert.equal(d.expenses, null);
    assert.ok(d.tasks);
    assert.equal((await s.admin.get('/api/dashboard?today=2026-02-31')).status, 400);
    const empty = (await s.admin.get('/api/dashboard?today=2026-06-15')).body;
    assert.equal(empty.tasks.open, 0);
    assert.deepEqual(empty.attention, []);
  } finally { s.close(); }
});
