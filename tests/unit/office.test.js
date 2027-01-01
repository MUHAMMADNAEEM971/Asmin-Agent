// Office tools API: requests, vendors, supplies, bills and announcements (positive and negative).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';

const PW = 'Blue7Harbor99';
const PW2 = 'Green9Valley11';
async function setup() {
  const { app, db } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = () => {
    let cookie = ''; let csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const type = r.headers.get('content-type') ?? '';
      const out = type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
      if (out?.csrf) csrf = out.csrf;
      return { status: r.status, body: out };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u) };
  };
  const admin = client();
  await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
  const mk = async (role, email, extra = {}) => {
    const r = await admin.post('/api/users', { name: `${role} ${email}`, email, password: PW2, role, ...extra });
    assert.equal(r.status, 201);
    const c = client(); await c.post('/api/auth/login', { email, password: PW2 }); c.id = r.body.id; return c;
  };
  return { db, admin, mk, close: () => srv.close() };
}

test('requests: anyone raises one; staff assign, work and close it; the reporter is told; comments and history', async () => {
  const s = await setup();
  try {
    const mem = await s.mk('member', 'mem@x.io');
    const mgr = await s.mk('manager', 'mgr@x.io');
    const vendor = (await s.admin.post('/api/vendors', { name: 'City Electric', category: 'Electrician', phone: '0300 1111111' })).body;
    let r = await mem.post('/api/office/requests', { kind: 'utility', title: 'No power in meeting room', location: 'Room 2', priority: 'urgent' });
    assert.equal(r.status, 201);
    const req = r.body.request;
    assert.equal(req.status, 'open');
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'office_request' AND user_id = ?").get(mgr.id).n >= 1, 'managers notified');
    r = await mgr.patch(`/api/office/requests/${req.id}`, { version: req.version, status: 'in_progress', assignee_id: mgr.id, vendor_id: vendor.id, est_cost: '3,500' });
    assert.equal(r.status, 200);
    assert.equal(r.body.request.est_cost, 3500);
    await mem.post(`/api/office/requests/${req.id}/comments`, { text: 'Still dark here' });
    r = await mgr.patch(`/api/office/requests/${req.id}`, { version: r.body.request.version, status: 'done', actual_cost: 3000, resolution: 'Breaker replaced' });
    assert.equal(r.body.request.status, 'done');
    assert.ok(r.body.request.resolved_at);
    const actions = r.body.history.map((h) => h.action);
    assert.deepEqual(actions, ['created', 'status', 'comment', 'status']);
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'office_request' AND user_id = ? AND message LIKE '%is now done%'").get(mem.id).n === 1);
    assert.equal((await mem.get('/api/office/requests?status=all')).body.length, 1, 'reporter sees their own');
    assert.equal((await s.admin.get('/api/office/requests?status=done')).body.length, 1);
    const x = await s.admin.get('/api/office/requests/export?format=xlsx');
    assert.equal(x.body.subarray(0, 2).toString(), 'PK');
  } finally { s.close(); }
});

test('NEGATIVE requests: others\' requests are private, reporters cannot handle, rejection needs a reason, stale version refused', async () => {
  const s = await setup();
  try {
    const a = await s.mk('member', 'a@x.io');
    const b = await s.mk('member', 'b@x.io');
    assert.equal((await a.post('/api/office/requests', { kind: 'spaceship', title: 'x' })).status, 400);
    assert.equal((await a.post('/api/office/requests', { kind: 'it', title: '' })).status, 400);
    const req = (await a.post('/api/office/requests', { kind: 'it', title: 'Printer jam', assignee_id: b.id })).body.request;
    assert.equal(req.assignee_id, null, 'members cannot assign when raising');
    assert.equal((await b.get(`/api/office/requests/${req.id}`)).status, 403);
    assert.equal((await b.post(`/api/office/requests/${req.id}/comments`, { text: 'hi' })).status, 403);
    assert.equal((await a.patch(`/api/office/requests/${req.id}`, { version: req.version, status: 'done' })).status, 403);
    assert.equal((await a.del(`/api/office/requests/${req.id}`)).status, 403);
    const fixed = await a.patch(`/api/office/requests/${req.id}`, { version: req.version, title: 'Printer jam, 2nd floor' });
    assert.equal(fixed.status, 200, 'reporter may fix the wording while open');
    assert.equal((await s.admin.patch(`/api/office/requests/${req.id}`, { version: req.version, status: 'waiting' })).status, 409, 'stale version');
    assert.equal((await s.admin.patch(`/api/office/requests/${req.id}`, { version: fixed.body.request.version, status: 'rejected' })).status, 400, 'reason needed');
    assert.throws(() => s.db.prepare('DELETE FROM office_request_history').run(), /append-only/);
    assert.equal((await a.get('/api/vendors')).status, 403);
  } finally { s.close(); }
});

test('supplies: opening stock, received, issued and counted; low-stock flag; history explains the number', async () => {
  const s = await setup();
  try {
    const v = (await s.admin.post('/api/vendors', { name: 'Paper House' })).body;
    let r = await s.admin.post('/api/supplies', { name: 'A4 paper', unit: 'ream', quantity: 10, reorder_level: 5, vendor_id: v.id });
    assert.equal(r.status, 201);
    const id = r.body.item.id;
    r = await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'in', qty: 20, unit_cost: 1200, vendor_id: v.id });
    assert.equal(r.body.item.quantity, 30);
    r = await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'out', qty: 26, issued_to: 'Accounts' });
    assert.equal(r.body.item.quantity, 4);
    assert.equal(r.body.item.low, true);
    r = await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'adjust', count: 3, note: 'Monthly count' });
    assert.equal(r.body.item.quantity, 3);
    const m = r.body.movements;
    assert.deepEqual(m.map((x) => [x.kind, x.qty, x.quantity_after]), [['adjust', -1, 3], ['out', -26, 4], ['in', 20, 30], ['adjust', 10, 10]]);
    assert.equal(m[2].unit_cost, 1200);
    assert.equal((await s.admin.get('/api/supplies?low=1')).body.items.length, 1);
    const d = (await s.admin.get('/api/dashboard')).body;
    assert.ok(d.attention.some((a) => a.key === 'low_stock'));
  } finally { s.close(); }
});

test('NEGATIVE supplies: no more out than in stock, no duplicate names, stock cannot be typed over, members refused', async () => {
  const s = await setup();
  try {
    const id = (await s.admin.post('/api/supplies', { name: 'Toner', quantity: 2 })).body.item.id;
    assert.equal((await s.admin.post('/api/supplies', { name: 'toner' })).status, 409);
    assert.equal((await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'out', qty: 3, issued_to: 'IT' })).status, 409);
    assert.equal((await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'out', qty: 1 })).status, 400, 'who it is for');
    assert.equal((await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'in', qty: 0 })).status, 400);
    assert.equal((await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'adjust', count: 5 })).status, 400, 'reason needed');
    assert.equal((await s.admin.post(`/api/supplies/${id}/movements`, { kind: 'adjust', count: 2, note: 'x' })).status, 400, 'same count');
    const cur = (await s.admin.get(`/api/supplies/${id}`)).body.item;
    assert.equal((await s.admin.patch(`/api/supplies/${id}`, { version: cur.version, quantity: 99 })).status, 400);
    assert.throws(() => s.db.prepare('UPDATE supply_movements SET qty = 1').run(), /append-only/);
    assert.throws(() => s.db.prepare('UPDATE supplies SET quantity = -1').run(), /CHECK/);
    const mem = await s.mk('member', 'mem@x.io');
    assert.equal((await mem.get('/api/supplies')).status, 403);
  } finally { s.close(); }
});

test('bills: add, overdue and due soon, pay and undo; follows Expenses access', async () => {
  const s = await setup();
  try {
    const T = '2026-06-15';
    const b1 = (await s.admin.post(`/api/bills?today=${T}`, { kind: 'electricity', amount: '18,500', due_date: '2026-06-10', period: '2026-05', account_no: 'REF-1' })).body;
    assert.equal(b1.overdue, true);
    await s.admin.post('/api/bills', { kind: 'internet', amount: 4000, due_date: '2026-06-18' });
    let r = (await s.admin.get(`/api/bills?today=${T}`)).body;
    assert.equal(r.totals.overdueCount, 1);
    assert.equal(r.totals.dueSoonCount, 1);
    assert.equal(r.totals.unpaid, 22500);
    const paid = (await s.admin.post(`/api/bills/${b1.id}/pay`, { paid_on: '2026-06-16', method: 'Bank transfer' })).body;
    assert.equal(paid.status, 'paid');
    assert.equal(paid.overdue, false);
    assert.equal((await s.admin.get(`/api/bills?today=${T}&status=paid`)).body.bills.length, 1);
    assert.equal((await s.admin.post(`/api/bills/${b1.id}/unpay`)).body.status, 'unpaid');
    const viewer = await s.mk('member', 'v@x.io', { expense_access: 'view' });
    r = await viewer.get('/api/bills');
    assert.equal(r.status, 200);
    assert.equal(r.body.canEdit, false);
    const dash = (await s.admin.get(`/api/dashboard?today=${T}`)).body;
    assert.ok(dash.attention.some((a) => a.key === 'bills_overdue'));
    assert.ok(dash.upcoming.some((u) => u.kind === 'bill'));
  } finally { s.close(); }
});

test('NEGATIVE bills: bad amount/date/month refused, double payment refused, view-only cannot change, no access refused', async () => {
  const s = await setup();
  try {
    assert.equal((await s.admin.post('/api/bills', { kind: 'gas', amount: 0, due_date: '2026-06-10' })).status, 400);
    assert.equal((await s.admin.post('/api/bills', { kind: 'gas', amount: 100, due_date: '' })).status, 400);
    assert.equal((await s.admin.post('/api/bills', { kind: 'gas', amount: 100, due_date: '2026-06-10', period: '2026-13' })).status, 400);
    assert.equal((await s.admin.post('/api/bills', { kind: 'pizza', amount: 100, due_date: '2026-06-10' })).status, 400);
    const b = (await s.admin.post('/api/bills', { kind: 'gas', amount: 100, due_date: '2026-06-10' })).body;
    await s.admin.post(`/api/bills/${b.id}/pay`, {});
    assert.equal((await s.admin.post(`/api/bills/${b.id}/pay`, {})).status, 409);
    assert.throws(() => s.db.prepare("UPDATE bills SET status = 'paid', paid_on = NULL").run(), /CHECK/);
    const viewer = await s.mk('member', 'v@x.io', { expense_access: 'view' });
    assert.equal((await viewer.post('/api/bills', { kind: 'gas', amount: 100, due_date: '2026-06-10' })).status, 403);
    assert.equal((await viewer.post(`/api/bills/${b.id}/unpay`)).status, 403);
    const none = await s.mk('member', 'n@x.io');
    assert.equal((await none.get('/api/bills')).status, 403);
    const mgr = await s.mk('manager', 'm@x.io', { expense_access: 'none' });
    const dash = (await mgr.get('/api/dashboard')).body;
    assert.ok(!dash.upcoming.some((u) => u.kind === 'bill'), 'no bills for people without money access');
  } finally { s.close(); }
});

test('announcements: staff post, everyone sees and can dismiss; expired ones drop off', async () => {
  const s = await setup();
  try {
    const mem = await s.mk('member', 'mem@x.io');
    const r = await s.admin.post('/api/announcements?today=2026-06-01', { title: 'Office closed Friday', body: 'Public holiday.', pinned: true, expires_on: '2026-06-06' });
    assert.equal(r.status, 201);
    let list = (await mem.get('/api/announcements?today=2026-06-03')).body;
    assert.equal(list.length, 1);
    assert.equal(list[0].read_at, null);
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM notifications WHERE kind = 'announcement' AND user_id = ?").get(mem.id).n === 1);
    await mem.post(`/api/announcements/${r.body.id}/read`);
    list = (await mem.get('/api/announcements?today=2026-06-03')).body;
    assert.ok(list[0].read_at);
    assert.equal((await mem.get('/api/announcements?today=2026-06-07')).body.length, 0, 'expired');
    assert.equal((await s.admin.get('/api/announcements?today=2026-06-07&all=1')).body[0].expired, true);
  } finally { s.close(); }
});

test('NEGATIVE announcements and vendors: members cannot post; past end date refused; duplicate vendor refused', async () => {
  const s = await setup();
  try {
    const mem = await s.mk('member', 'mem@x.io');
    assert.equal((await mem.post('/api/announcements', { title: 'Hi' })).status, 403);
    assert.equal((await s.admin.post('/api/announcements?today=2026-06-10', { title: 'Old', expires_on: '2026-06-01' })).status, 400);
    assert.equal((await s.admin.post('/api/announcements', { title: '' })).status, 400);
    await s.admin.post('/api/vendors', { name: 'Net Co' });
    assert.equal((await s.admin.post('/api/vendors', { name: 'net co' })).status, 409);
    assert.equal((await s.admin.post('/api/vendors', { name: 'Bad Mail', email: 'nope' })).status, 400);
    assert.equal((await s.admin.post('/api/supplies', { name: 'Pens', vendor_id: 999 })).status, 400);
  } finally { s.close(); }
});
