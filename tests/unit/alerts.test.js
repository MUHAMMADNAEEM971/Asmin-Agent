// Bell alerts: warranties ending, supplies running low, bills due (positive and negative).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';

const PW = 'Blue7Harbor99';
const PW2 = 'Green9Valley11';
const iso = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
async function setup() {
  const { app, db, alerts } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = () => {
    let cookie = ''; let csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const out = await r.json().catch(() => null);
      if (out?.csrf) csrf = out.csrf;
      return { status: r.status, body: out };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b) };
  };
  const admin = client();
  await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
  await admin.put('/api/alerts/settings', { timezone: 'UTC' });
  const mk = async (role, email, extra = {}) => {
    const r = await admin.post('/api/users', { name: `${role} ${email}`, email, password: PW2, role, ...extra });
    assert.equal(r.status, 201);
    const c = client(); await c.post('/api/auth/login', { email, password: PW2 }); c.id = r.body.id; return c;
  };
  // Alerts have no actor, so the admin gets them too; read the bell through the API.
  const bell = async (c, kind) => (await c.get('/api/notifications')).body.items.filter((n) => !kind || n.kind === kind).map((n) => n.message);
  return { db, admin, mk, alerts, bell, close: () => srv.close() };
}

test('warranty alerts: one per stage (30 days, 7 days, ended), grouped, never repeated', async () => {
  const s = await setup();
  try {
    const mgr = await s.mk('manager', 'mgr@x.io');
    const member = await s.mk('member', 'mem@x.io');
    await s.admin.post('/api/assets', { name: 'Laptop A', category: 'laptop', warranty_until: iso(20) });
    await s.admin.post('/api/assets', { name: 'Laptop B', category: 'laptop', warranty_until: iso(5) });
    await s.admin.post('/api/assets', { name: 'Laptop C', category: 'laptop', warranty_until: iso(-2) });
    await s.admin.post('/api/assets', { name: 'Far away', category: 'laptop', warranty_until: iso(200) });
    const out = s.alerts.check();
    assert.equal(out.warranty, 3);
    const msgs = await s.bell(mgr, 'alert_warranty');
    assert.equal(msgs.length, 1, 'three warranties become one message');
    assert.match(msgs[0], /3 warranties need attention/);
    assert.equal((await s.bell(s.admin, 'alert_warranty')).length, 1);
    assert.equal((await s.bell(member, 'alert_warranty')).length, 0, 'members are not told');
    // Checking again sends nothing.
    assert.deepEqual(s.alerts.check(), { warranty: 0, stock: 0, bills: 0 });
    assert.equal((await s.bell(mgr, 'alert_warranty')).length, 1);
    // Moving a warranty into the next stage sends that stage once.
    const a = s.db.prepare("SELECT id FROM assets WHERE name = 'Laptop A'").get();
    s.db.prepare('UPDATE assets SET warranty_until = ? WHERE id = ?').run(iso(3), a.id);
    assert.equal(s.alerts.check().warranty, 1);
    const latest = (await s.bell(mgr, 'alert_warranty'))[0];
    assert.match(latest, /^Warranty: .* ends in 3 days$/);
    // Retired equipment is never announced.
    await s.admin.post('/api/assets', { name: 'Old', category: 'laptop', warranty_until: iso(10), status: 'retired' });
    s.db.prepare("UPDATE assets SET status = 'retired' WHERE name = 'Old'").run();
    assert.equal(s.alerts.check().warranty, 0);
  } finally { s.close(); }
});

test('low stock alerts: when it runs low, not again until restocked; the check runs right after the change', async () => {
  const s = await setup();
  try {
    const mgr = await s.mk('manager', 'mgr@x.io');
    const sup = (await s.admin.post('/api/supplies', { name: 'Toner', quantity: 5, reorder_level: 2 })).body;
    const id = sup.item.id;
    assert.equal((await s.bell(mgr, 'alert_stock')).length, 0, 'enough stock: no alert');
    await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'out', qty: 3, issued_to: 'Front desk' });
    let msgs = await s.bell(mgr, 'alert_stock');
    assert.equal(msgs.length, 1, 'alert sent straight after the stock change');
    assert.match(msgs[0], /Low stock: Toner: 2 pcs left, reorder at 2/);
    await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'out', qty: 1, issued_to: 'Front desk' });
    assert.equal((await s.bell(mgr, 'alert_stock')).length, 1, 'still low: not repeated');
    await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'in', qty: 10 });
    assert.equal((await s.bell(mgr, 'alert_stock')).length, 1, 'restocked: no alert');
    await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'out', qty: 10, issued_to: 'Front desk' });
    msgs = await s.bell(mgr, 'alert_stock');
    assert.equal(msgs.length, 2, 'low again after a restock: told again');
  } finally { s.close(); }
});

test('bill alerts: 3 days before, on the day, overdue; only to people with Expenses access', async () => {
  const s = await setup();
  try {
    const mgrMoney = await s.mk('manager', 'mgr@x.io');
    const mgrNone = await s.mk('manager', 'mgr2@x.io', { expense_access: 'none' });
    const viewer = await s.mk('member', 'mem@x.io', { expense_access: 'view' });
    const member = await s.mk('member', 'mem2@x.io');
    const b = (await s.admin.post('/api/bills', { kind: 'electricity', amount: 9000, due_date: iso(2) })).body;
    const billId = b.id ?? b.bill?.id;
    await s.admin.post('/api/bills', { kind: 'gas', amount: 700, due_date: iso(30) });
    let msgs = await s.bell(mgrMoney, 'alert_bill');
    assert.equal(msgs.length, 1);
    assert.match(msgs[0], /Bill: Electricity bill Rs 9,000 due in 2 days/);
    assert.equal((await s.bell(viewer, 'alert_bill')).length, 1, 'view access counts');
    assert.equal((await s.bell(mgrNone, 'alert_bill')).length, 0, 'no Expenses access: no bill alerts');
    assert.equal((await s.bell(member, 'alert_bill')).length, 0);
    s.db.prepare('UPDATE bills SET due_date = ? WHERE id = ?').run(iso(0), billId);
    s.alerts.check();
    assert.match((await s.bell(mgrMoney, 'alert_bill'))[0], /due today/);
    s.db.prepare('UPDATE bills SET due_date = ? WHERE id = ?').run(iso(-1), billId);
    s.alerts.check();
    assert.match((await s.bell(mgrMoney, 'alert_bill'))[0], /was due yesterday/);
    assert.equal(s.alerts.check().bills, 0, 'overdue is told once');
    // A bill paid before its alert is never announced.
    const w = (await s.admin.post('/api/bills', { kind: 'water', amount: 500, due_date: iso(10) })).body;
    const wId = w.id ?? w.bill?.id;
    assert.equal((await s.admin.post(`/api/bills/${wId}/pay`, {})).status < 300, true);
    s.db.prepare('UPDATE bills SET due_date = ? WHERE id = ?').run(iso(1), wId);
    assert.equal(s.alerts.check().bills, 0);
    assert.ok(!(await s.bell(mgrMoney, 'alert_bill')).some((m) => m.includes('Water')));
  } finally { s.close(); }
});

test('NEGATIVE: switched-off alerts send nothing; only admins change settings; bad values refused; the log is append-only', async () => {
  const s = await setup();
  try {
    const mgr = await s.mk('manager', 'mgr@x.io');
    const member = await s.mk('member', 'mem@x.io');
    assert.equal((await member.get('/api/alerts/settings')).status, 403);
    const view = await mgr.get('/api/alerts/settings');
    assert.equal(view.status, 200);
    assert.equal(view.body.canEdit, false);
    assert.equal((await mgr.put('/api/alerts/settings', { stock: false })).status, 403);
    for (const bad of [{ stock: 'no' }, { bills: 1 }, { timezone: 'Mars/Base' }]) {
      const r = await s.admin.put('/api/alerts/settings', bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    const off = await s.admin.put('/api/alerts/settings', { warranty: false, stock: false, bills: false });
    assert.equal(off.body.warranty, false);
    await s.admin.post('/api/assets', { name: 'Laptop', category: 'laptop', warranty_until: iso(3) });
    await s.admin.post('/api/supplies', { name: 'Paper', quantity: 0, reorder_level: 5 });
    await s.admin.post('/api/bills', { kind: 'rent', amount: 100000, due_date: iso(1) });
    assert.deepEqual(s.alerts.check(), { warranty: 0, stock: 0, bills: 0 });
    assert.equal((await s.bell(mgr)).filter((m) => /Warranty|Low stock|Bill/.test(m)).length, 0);
    // Switching one back on sends its alerts at once, and only that type.
    const on = await s.admin.put('/api/alerts/settings', { stock: true });
    assert.deepEqual(on.body.sentNow, { warranty: 0, stock: 1, bills: 0 });
    assert.equal((await s.bell(mgr, 'alert_stock')).length, 1);
    assert.equal((await s.bell(mgr, 'alert_warranty')).length, 0);
    assert.throws(() => s.db.prepare("DELETE FROM alert_log").run(), /append-only/);
    assert.throws(() => s.db.prepare("UPDATE alert_log SET kind = 'bill'").run(), /append-only/);
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'alerts.settings_changed'").get().n >= 2);
  } finally { s.close(); }
});
