// Employees and IT assets (API level): positive and negative cases for every rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';

const PW = 'Blue7Harbor99';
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
      return { status: r.status, body: out, headers: r.headers };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u) };
  };
  const admin = client();
  await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
  const mk = async (role, email) => {
    assert.equal((await admin.post('/api/users', { name: `${role} person`, email, password: 'Green9Valley11', role })).status, 201);
    const c = client(); await c.post('/api/auth/login', { email, password: 'Green9Valley11' }); return c;
  };
  const manager = await mk('manager', 'mgr@x.io');
  const member = await mk('member', 'mem@x.io');
  return { db, admin, manager, member, close: () => srv.close() };
}

test('employees: create with auto ID and onboarding checklist, edit with version, offboarding on leaving', async () => {
  const s = await setup();
  try {
    let r = await s.admin.post('/api/employees', { name: 'Sara Khan', department: 'Finance', designation: 'Accountant', joining_date: '2026-02-01', email: 'sara@company.test', phone: '+92 300 1234567' });
    assert.equal(r.status, 201);
    const e = r.body.employee;
    assert.equal(e.emp_code, 'EMP-0001');
    assert.equal(r.body.checklist.filter((c) => c.kind === 'onboarding').length, 6);
    r = await s.admin.post('/api/employees', { name: 'Ali Raza' });
    assert.equal(r.body.employee.emp_code, 'EMP-0002');
    // Manager ticks a checklist step; member cannot see the list.
    const step = (await s.admin.get(`/api/employees/${e.id}`)).body.checklist[0];
    r = await s.manager.patch(`/api/employees/${e.id}/checklist/${step.id}`, { done: true });
    assert.equal(r.status, 200);
    assert.ok(r.body.checklist.find((c) => c.id === step.id).done_at);
    // Leaving: status resigned → leaving date set and offboarding checklist added.
    r = await s.admin.patch(`/api/employees/${e.id}`, { version: e.version, status: 'resigned' });
    assert.equal(r.status, 200);
    assert.equal(r.body.employee.status, 'resigned');
    assert.match(r.body.employee.leaving_date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(r.body.checklist.filter((c) => c.kind === 'offboarding').length, 6);
    assert.ok(r.body.history.some((h) => h.action === 'updated' && h.changes.status));
    // Search and filters.
    assert.equal((await s.admin.get('/api/employees?q=accountant')).body.length, 1);
    assert.equal((await s.admin.get('/api/employees?status=current')).body.length, 1);
    assert.equal((await s.admin.get('/api/employees?status=left')).body[0].name, 'Sara Khan');
    // Export.
    r = await s.admin.get('/api/employees/export?format=xlsx');
    assert.equal(r.status, 200); assert.equal(r.body.subarray(0, 2).toString(), 'PK');
    r = await s.admin.get('/api/employees/export?format=pdf');
    assert.equal(r.body.subarray(0, 4).toString(), '%PDF');
  } finally { s.close(); }
});

test('NEGATIVE employees: duplicate ID, bad email/date, stale version, wrong role, linking one login twice', async () => {
  const s = await setup();
  try {
    const e = (await s.admin.post('/api/employees', { name: 'Sara Khan', emp_code: 'emp-100' })).body.employee;
    assert.equal(e.emp_code, 'EMP-100');
    assert.equal((await s.admin.post('/api/employees', { name: 'Twin', emp_code: 'EMP-100' })).status, 409);
    assert.equal((await s.admin.post('/api/employees', { name: '' })).status, 400);
    assert.equal((await s.admin.post('/api/employees', { name: 'X', email: 'nope' })).status, 400);
    assert.equal((await s.admin.post('/api/employees', { name: 'X', joining_date: '2026-13-01' })).status, 400);
    assert.equal((await s.admin.post('/api/employees', { name: 'X', joining_date: '2026-05-01', leaving_date: '2026-04-01' })).status, 400);
    await s.admin.patch(`/api/employees/${e.id}`, { version: e.version, phone: '0300 1111111' });
    assert.equal((await s.admin.patch(`/api/employees/${e.id}`, { version: e.version, phone: '0300 2222222' })).status, 409, 'stale version');
    assert.equal((await s.admin.patch(`/api/employees/${e.id}`, { phone: '1' })).status, 400, 'version required');
    assert.equal((await s.manager.post('/api/employees', { name: 'By manager' })).status, 403);
    assert.equal((await s.member.get('/api/employees')).status, 403);
    assert.equal((await s.member.get(`/api/employees/${e.id}`)).status, 403);
    const users = (await s.admin.get('/api/users')).body;
    const mem = (users.users ?? users).find((u) => u.email === 'mem@x.io');
    assert.equal((await s.admin.post('/api/employees', { name: 'Linked', user_id: mem.id })).status, 201);
    assert.equal((await s.admin.post('/api/employees', { name: 'Linked twice', user_id: mem.id })).status, 409);
    // The member sees only their own profile.
    const mine = (await s.member.get('/api/me/employee')).body;
    assert.equal(mine.employee.name, 'Linked');
    assert.equal((await s.member.get(`/api/employees/${mine.employee.id}`)).status, 200);
  } finally { s.close(); }
});

test('assets: add with category IDs, hand over, transfer, return, repair, history and reports', async () => {
  const s = await setup();
  try {
    const sara = (await s.admin.post('/api/employees', { name: 'Sara Khan', department: 'Finance' })).body.employee;
    const ali = (await s.admin.post('/api/employees', { name: 'Ali Raza', department: 'IT' })).body.employee;
    let r = await s.admin.post('/api/assets', { name: 'Dell Latitude 5440', category: 'laptop', brand: 'Dell', model: 'Latitude 5440', serial_number: 'SN-AAA-1', purchase_date: '2026-01-10', purchase_price: '185,000', warranty_until: '2027-01-10', condition: 'new' });
    assert.equal(r.status, 201);
    const lap = r.body.asset;
    assert.equal(lap.asset_tag, 'LAP-0001');
    assert.equal(lap.purchase_price, 185000);
    assert.equal(lap.status, 'available');
    const mon = (await s.admin.post('/api/assets', { name: 'LG 24" monitor', category: 'monitor', employee_id: sara.id, assigned_on: '2026-02-01' })).body.asset;
    assert.equal(mon.asset_tag, 'MON-0001');
    assert.equal(mon.status, 'assigned');
    // Hand over (manager may do it), then a second asset to the same person.
    r = await s.manager.post(`/api/assets/${lap.id}/assign`, { employee_id: sara.id, assigned_on: '2026-02-01', note: 'With charger' });
    assert.equal(r.status, 200);
    assert.equal(r.body.asset.employee_name, 'Sara Khan');
    const saraDetail = (await s.admin.get(`/api/employees/${sara.id}`)).body;
    assert.equal(saraDetail.assets.length, 2, 'several assets per person');
    // Transfer to Ali.
    r = await s.manager.post(`/api/assets/${lap.id}/transfer`, { employee_id: ali.id, on: '2026-03-01' });
    assert.equal(r.status, 200);
    assert.equal(r.body.asset.employee_name, 'Ali Raza');
    assert.equal(r.body.assignments.length, 2);
    assert.equal(r.body.assignments[1].returned_on, '2026-03-01');
    // Return and send for repair, then close the repair.
    r = await s.manager.post(`/api/assets/${lap.id}/return`, { returned_on: '2026-04-01', condition: 'fair', status: 'repair', repair_note: 'Keyboard broken' });
    assert.equal(r.body.asset.status, 'repair');
    assert.equal(r.body.asset.employee_id, null);
    const job = r.body.maintenance[0];
    assert.equal(job.description, 'Keyboard broken');
    r = await s.manager.post(`/api/asset-maintenance/${job.id}/close`, { closed_on: '2026-04-05', cost: 4500, result: 'Keyboard replaced', condition: 'good' });
    assert.equal(r.body.asset.status, 'available');
    assert.equal(r.body.maintenance[0].cost, 4500);
    const actions = r.body.history.map((h) => h.action);
    for (const a of ['created', 'assigned', 'transferred', 'returned', 'maintenance_opened', 'maintenance_closed']) assert.ok(actions.includes(a), a);
    // Filters, warranty and summary.
    assert.equal((await s.admin.get('/api/assets?status=assigned')).body.length, 1);
    assert.equal((await s.admin.get('/api/assets?q=SN-AAA')).body.length, 1);
    assert.equal((await s.admin.get('/api/assets?warranty=expiring&today=2026-12-20')).body.length, 1);
    assert.equal((await s.admin.get('/api/assets?warranty=expired&today=2027-02-01')).body.length, 1);
    const sum = (await s.admin.get('/api/assets/summary?today=2026-12-20')).body;
    assert.equal(sum.total, 2); assert.equal(sum.byStatus.assigned, 1); assert.equal(sum.warrantyExpiring, 1);
    // Reports and exports.
    assert.equal((await s.admin.get('/api/assets/report?report=assignments')).body.rows[0][1], 'Sara Khan');
    assert.equal((await s.admin.get('/api/assets/report?report=handovers')).body.count, 3);
    for (const [fmt, magic] of [['xlsx', 'PK'], ['pdf', '%PDF'], ['csv', '\ufeff"']]) {
      for (const rep of ['inventory', 'assignments', 'warranty', 'handovers']) {
        const x = await s.admin.get(`/api/assets/export?report=${rep}&format=${fmt}`);
        assert.equal(x.status, 200, `${rep} ${fmt}`);
        assert.equal(x.body.subarray(0, Buffer.byteLength(magic)).toString(), magic, `${rep} ${fmt}`);
      }
    }
    // The person sees their own equipment.
    const users = (await s.admin.get('/api/users')).body;
    const mem = (users.users ?? users).find((u) => u.email === 'mem@x.io');
    await s.admin.patch(`/api/employees/${sara.id}`, { version: saraDetail.employee.version, user_id: mem.id });
    const mine = (await s.member.get('/api/me/employee')).body;
    assert.deepEqual(mine.assets.map((a) => a.asset_tag), ['MON-0001']);
    assert.equal((await s.member.get(`/api/assets/${mon.id}`)).status, 200);
  } finally { s.close(); }
});

test('NEGATIVE assets: duplicate asset ID and serial, wrong states, leavers, dates, roles, delete rules', async () => {
  const s = await setup();
  try {
    const sara = (await s.admin.post('/api/employees', { name: 'Sara Khan' })).body.employee;
    const gone = (await s.admin.post('/api/employees', { name: 'Gone Guy', status: 'terminated' })).body.employee;
    const a = (await s.admin.post('/api/assets', { name: 'HP ProBook', category: 'laptop', asset_tag: 'IT-1', serial_number: 'ABC123' })).body.asset;
    assert.equal((await s.admin.post('/api/assets', { name: 'Copy', category: 'laptop', asset_tag: 'it-1' })).status, 409, 'asset ID is unique (any case)');
    assert.equal((await s.admin.post('/api/assets', { name: 'Copy', category: 'laptop', serial_number: 'abc123' })).status, 409, 'serial is unique');
    assert.equal((await s.admin.post('/api/assets', { name: 'No serial A', category: 'mouse' })).status, 201, 'empty serials may repeat');
    assert.equal((await s.admin.post('/api/assets', { name: 'No serial B', category: 'mouse' })).status, 201);
    assert.equal((await s.admin.post('/api/assets', { name: 'Bad', category: 'spaceship' })).status, 400);
    assert.equal((await s.admin.post('/api/assets', { name: 'Bad', category: 'laptop', purchase_price: '-5' })).status, 400);
    assert.equal((await s.admin.post('/api/assets', { name: 'Bad', category: 'laptop', purchase_date: '2026-05-01', warranty_until: '2026-01-01' })).status, 400);
    assert.equal((await s.manager.post('/api/assets', { name: 'By manager', category: 'laptop' })).status, 403);
    assert.equal((await s.member.get('/api/assets')).status, 403);
    assert.equal((await s.member.post(`/api/assets/${a.id}/assign`, { employee_id: sara.id })).status, 403);
    assert.equal((await s.member.get(`/api/assets/${a.id}`)).status, 403, 'not their equipment');
    // State rules.
    assert.equal((await s.admin.post(`/api/assets/${a.id}/return`, {})).status, 409, 'nothing to return');
    assert.equal((await s.admin.post(`/api/assets/${a.id}/transfer`, { employee_id: sara.id })).status, 409, 'transfer needs a holder');
    assert.equal((await s.admin.post(`/api/assets/${a.id}/assign`, { employee_id: gone.id })).status, 409, 'not to a leaver');
    assert.equal((await s.admin.post(`/api/assets/${a.id}/assign`, { employee_id: sara.id, assigned_on: '2026-03-10' })).status, 200);
    assert.equal((await s.admin.post(`/api/assets/${a.id}/assign`, { employee_id: sara.id })).status, 409, 'already with someone');
    assert.equal((await s.admin.post(`/api/assets/${a.id}/transfer`, { employee_id: sara.id })).status, 400, 'same person');
    assert.equal((await s.admin.post(`/api/assets/${a.id}/return`, { returned_on: '2026-03-01' })).status, 400, 'return before handover');
    assert.equal((await s.admin.post(`/api/assets/${a.id}/maintenance`, { kind: 'repair', description: 'x' })).status, 409, 'return before repair');
    assert.equal((await s.admin.del(`/api/assets/${a.id}`)).status, 409, 'cannot remove while assigned');
    assert.equal((await s.admin.del(`/api/employees/${sara.id}`)).status, 409, 'cannot remove a person holding assets');
    const cur = (await s.admin.get(`/api/assets/${a.id}`)).body.asset;
    assert.equal((await s.admin.patch(`/api/assets/${a.id}`, { version: cur.version, status: 'retired' })).status, 409, 'retire needs the return first');
    // History rows can never be deleted or edited.
    assert.throws(() => s.db.prepare('DELETE FROM asset_history').run(), /append-only/);
    assert.throws(() => s.db.prepare('DELETE FROM asset_assignments').run(), /kept/);
    assert.throws(() => s.db.prepare("UPDATE employee_history SET action = 'x'").run(), /append-only/);
    // The database itself refuses an "assigned" asset without a person.
    assert.throws(() => s.db.prepare("UPDATE assets SET status = 'assigned', employee_id = NULL WHERE id = ?").run(a.id), /CHECK/);
    // Soft delete and restore.
    await s.admin.post(`/api/assets/${a.id}/return`, { returned_on: '2026-03-20' });
    assert.equal((await s.admin.del(`/api/assets/${a.id}`)).status, 200);
    assert.equal((await s.admin.get('/api/assets?trash=1')).body.length, 1);
    assert.equal((await s.admin.post(`/api/assets/${a.id}/restore`)).status, 200);
    assert.equal((await s.admin.get('/api/assets/export?format=docx')).status, 400);
  } finally { s.close(); }
});
