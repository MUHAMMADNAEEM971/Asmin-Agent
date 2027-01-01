// Automatic admin reports: periods and time zones, exactly-once scheduling, contents, access,
// PDF/Excel, notifications and email (positive and negative).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';
import { duePeriod, zonedMs, localNow } from '../../server/adminReport.js';
import { nextDue } from '../../server/routes/autoReports.js';
import { readXlsxSheets } from '../../server/xlsx.js';

const PW = 'Blue7Harbor99';
const PW2 = 'Green9Valley11';
async function setup(opts = {}) {
  const { app, db, autoReports } = createApp({ dbPath: ':memory:', ...opts });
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
      return { status: r.status, body: out, type };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u) };
  };
  const admin = client();
  await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
  const mk = async (role, email, extra = {}) => {
    const r = await admin.post('/api/users', { name: `${role} ${email}`, email, password: PW2, role, ...extra });
    assert.equal(r.status, 201);
    const c = client(); await c.post('/api/auth/login', { email, password: PW2 }); c.id = r.body.id; return c;
  };
  return { db, admin, mk, autoReports, close: () => srv.close() };
}
const at = (iso, tz) => zonedMs(iso.slice(0, 10), Number(iso.slice(11, 13)), tz);

test('periods: daily is yesterday, weekly is the last Monday–Sunday, monthly the last month, in the office time zone', () => {
  const tz = 'Asia/Karachi';
  const d = { kind: 'daily', hour: 8, timezone: tz };
  assert.deepEqual(duePeriod(d, at('2026-06-10T09', tz)), { from: '2026-06-09', to: '2026-06-09', due: '2026-06-10' });
  assert.equal(duePeriod(d, at('2026-06-10T07', tz)).from, '2026-06-08', 'before 08:00 the latest due report is the day before');
  // 2026-06-10 is a Wednesday. Weekly on Monday 08:00 → 1–7 June.
  assert.deepEqual(duePeriod({ kind: 'weekly', hour: 8, weekday: 1, timezone: tz }, at('2026-06-10T12', tz)), { from: '2026-06-01', to: '2026-06-07', due: '2026-06-08' });
  assert.equal(duePeriod({ kind: 'weekly', hour: 8, weekday: 1, timezone: tz }, at('2026-06-08T07', tz)).from, '2026-05-25');
  assert.deepEqual(duePeriod({ kind: 'monthly', hour: 8, monthday: 1, timezone: tz }, at('2026-06-10T12', tz)), { from: '2026-05-01', to: '2026-05-31', due: '2026-06-01' });
  assert.equal(duePeriod({ kind: 'monthly', hour: 8, monthday: 5, timezone: tz }, at('2026-03-04T12', tz)).from, '2026-01-01', 'before the 5th: January is the latest');
  // The same moment is a different local day in another zone.
  const moment = Date.UTC(2026, 5, 10, 21, 0);
  assert.equal(localNow(moment, 'Asia/Karachi').date, '2026-06-11');
  assert.equal(localNow(moment, 'America/New_York').date, '2026-06-10');
  // Daylight saving: local 08:00 in London is 07:00 UTC in June and 08:00 UTC in January.
  assert.equal(new Date(zonedMs('2026-06-10', 8, 'Europe/London')).getUTCHours(), 7);
  assert.equal(new Date(zonedMs('2026-01-10', 8, 'Europe/London')).getUTCHours(), 8);
  // Next run: daily at 08:00 after 09:00 → tomorrow 08:00.
  assert.equal(nextDue(d, at('2026-06-10T09', tz)), at('2026-06-11T08', tz));
  assert.equal(nextDue({ kind: 'monthly', hour: 8, monthday: 1, timezone: tz }, at('2026-12-10T09', tz)), at('2027-01-01T08', tz));
});

test('scheduling: turning a report on makes the latest one at once; each period is made once; recipients are told', async () => {
  const sent = [];
  const s = await setup({ mailer: { from: 'x', send: async (m) => { sent.push(m); } } });
  try {
    const mgr = await s.mk('manager', 'mgr@x.io', { expense_access: 'none' });
    let r = await s.admin.put('/api/auto-reports/schedules/daily', { enabled: true, hour: 8, timezone: 'Asia/Karachi', recipients: 'admins_managers', email: true });
    assert.equal(r.status, 200);
    assert.equal(r.body.made.length, 1, 'made straight away');
    assert.ok(r.body.schedule.next > Date.now());
    assert.deepEqual(s.autoReports.tick(), [], 'nothing new on the next check');
    assert.deepEqual(s.autoReports.tick(Date.now() + 60_000), []);
    // A day later the next daily report is made, once.
    const later = Date.now() + 26 * 3600_000;
    assert.equal(s.autoReports.tick(later).length, 1);
    assert.equal(s.autoReports.tick(later).length, 0);
    const list = (await s.admin.get('/api/auto-reports')).body;
    assert.equal(list.runs.length, 2);
    assert.ok(list.runs.every((x) => x.kind === 'daily' && x.trigger === 'schedule'));
    const bell = s.db.prepare("SELECT user_id, message FROM notifications WHERE kind = 'report'").all();
    assert.ok(bell.some((n) => n.user_id === mgr.id), 'managers told when chosen');
    assert.match(bell[0].message, /Daily report · .* is ready/);
    await new Promise((res) => setTimeout(res, 400));
    assert.ok(sent.length >= 2, 'emailed to the admin and the manager');
    const toMgr = sent.find((m) => m.to === 'mgr@x.io');
    assert.equal(toMgr.attachments[0].contentType, 'application/pdf');
    assert.equal(toMgr.attachments[0].content.subarray(0, 4).toString(), '%PDF');
    assert.doesNotMatch(toMgr.text, /Spent/, 'no money figures for a manager without Expenses access');
    assert.match(sent.find((m) => m.to === 'boss@x.io').text, /Spent \(petty cash\)/);
    // Turning it off stops new reports.
    await s.admin.put('/api/auto-reports/schedules/daily', { enabled: false, version: 1 });
    assert.equal(s.autoReports.tick(Date.now() + 80 * 3600_000).length, 0);
  } finally { s.close(); }
});

test('contents: a report counts tasks, money, bills, requests, equipment, stock and people; PDF and Excel download', async () => {
  const s = await setup();
  try {
    const today = new Date().toISOString().slice(0, 10);
    const task = (await s.admin.post('/api/tasks', { title: 'File tax papers', due_date: today })).body;
    await s.admin.patch(`/api/tasks/${task.id}`, { version: task.version, status: 'done' });
    await s.admin.post('/api/tasks', { title: 'Renew lease', due_date: '2020-01-01' });
    const fund = (await s.admin.post('/api/expense-funds', { name: 'Petty cash' })).body.fund;
    await s.admin.post('/api/expenses', { fund_id: fund.id, kind: 'received', date: today, details: 'Top up', amount: 5000 });
    await s.admin.post('/api/expenses', { fund_id: fund.id, kind: 'expense', category: 'kitchen', date: today, details: 'Tea and milk', amount: 1200 });
    const bill = (await s.admin.post('/api/bills', { kind: 'electricity', amount: 9000, due_date: '2020-02-01' })).body;
    await s.admin.post('/api/bills', { kind: 'gas', amount: 700, due_date: '2020-02-01' });
    await s.admin.post(`/api/bills/${bill.id}/pay`, { paid_on: today });
    await s.admin.post('/api/office/requests', { kind: 'internet', title: 'Wifi down', priority: 'urgent' });
    await s.admin.post('/api/supplies', { name: 'Toner', quantity: 1, reorder_level: 2 });
    await s.admin.post('/api/assets', { name: 'Laptop', category: 'laptop', warranty_until: today });
    await s.admin.post('/api/employees', { name: 'New Starter', joining_date: today });

    const r = await s.admin.post('/api/auto-reports/run', { kind: 'custom', from: today, to: today, timezone: 'UTC' });
    assert.equal(r.status, 201);
    const h = r.body.headline;
    assert.equal(h.completed, 1);
    assert.equal(h.overdue, 1);
    assert.equal(h.spent, 1200);
    assert.equal(h.urgentRequests, 1);
    assert.equal(h.lowStock, 1);
    assert.equal(h.billsOverdue, 1);
    assert.equal(h.warranty, 1);
    const full = (await s.admin.get(`/api/auto-reports/${r.body.id}`)).body.snapshot;
    const sec = (k) => full.sections.find((x) => x.key === k);
    assert.deepEqual(sec('overdue').rows.map((x) => x[0]), ['Renew lease']);
    assert.deepEqual(sec('spending').rows, [['Kitchen & grocery', 'Rs 1,200']]);
    assert.deepEqual(sec('funds').rows, [['Petty cash', 'Rs 3,800']]);
    assert.equal(sec('bills_paid').rows.length, 1);
    assert.equal(sec('people').rows[0][3], 'Joined');
    const pdf = await s.admin.get(`/api/auto-reports/${r.body.id}/download?format=pdf`);
    assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
    const x = await s.admin.get(`/api/auto-reports/${r.body.id}/download?format=xlsx`);
    const sheets = await readXlsxSheets(x.body);
    assert.equal(sheets[0].name, 'Summary');
    assert.ok(sheets.some((sh) => sh.name === 'Spending by category'));
    assert.deepEqual(sheets.find((sh) => sh.name === 'Spending by category').rows[1], ['Kitchen & grocery', 1200], 'Excel keeps numbers as numbers');
    // Last week and last month, made now.
    const w = await s.admin.post('/api/auto-reports/run', { kind: 'weekly', timezone: 'Asia/Karachi' });
    assert.equal(w.status, 201);
    assert.equal((Date.parse(w.body.to) - Date.parse(w.body.from)) / 86400000, 6);
    assert.equal(new Date(`${w.body.from}T00:00:00Z`).getUTCDay(), 1, 'starts on a Monday');
    const m = await s.admin.post('/api/auto-reports/run', { kind: 'monthly', timezone: 'UTC' });
    assert.equal(m.body.from.slice(8), '01');
    // The dashboard lists the latest reports.
    const dash = (await s.admin.get('/api/dashboard')).body;
    assert.equal(dash.reports[0].id, m.body.id);
  } finally { s.close(); }
});

test('NEGATIVE: members and managers cannot schedule or make reports; bad input refused; saved reports cannot be changed or deleted', async () => {
  const s = await setup();
  try {
    const mem = await s.mk('member', 'mem@x.io');
    const mgr = await s.mk('manager', 'mgr@x.io', { expense_access: 'none' });
    assert.equal((await mem.get('/api/auto-reports')).status, 403);
    assert.equal((await mgr.put('/api/auto-reports/schedules/daily', { enabled: true })).status, 403);
    assert.equal((await mgr.post('/api/auto-reports/run', { kind: 'daily' })).status, 403);
    assert.equal((await s.admin.put('/api/auto-reports/schedules/hourly', { enabled: true })).status, 404);
    assert.equal((await s.admin.put('/api/auto-reports/schedules/daily', { hour: 24 })).status, 400);
    assert.equal((await s.admin.put('/api/auto-reports/schedules/weekly', { weekday: 0 })).status, 400);
    assert.equal((await s.admin.put('/api/auto-reports/schedules/monthly', { monthday: 31 })).status, 400);
    assert.equal((await s.admin.put('/api/auto-reports/schedules/daily', { timezone: 'Mars/Base' })).status, 400);
    assert.equal((await s.admin.put('/api/auto-reports/schedules/daily', { recipients: 'everyone' })).status, 400);
    const run = (b) => s.admin.post('/api/auto-reports/run', b);
    assert.equal((await run({ kind: 'yearly' })).status, 400);
    assert.equal((await run({ kind: 'custom', from: '2026-02-30', to: '2026-03-01' })).status, 400);
    assert.equal((await run({ kind: 'custom', from: '2026-03-02', to: '2026-03-01' })).status, 400);
    assert.equal((await run({ kind: 'custom', from: '2024-01-01', to: '2025-06-01' })).status, 400, 'more than a year');
    assert.equal((await run({ kind: 'custom', from: '2999-01-01', to: '2999-01-02' })).status, 400, 'future');
    // Stale version on a schedule.
    await s.admin.put('/api/auto-reports/schedules/weekly', { enabled: false });
    assert.equal((await s.admin.put('/api/auto-reports/schedules/weekly', { enabled: true, version: 99 })).status, 409);
    // A manager without Expenses access sees reports but no money, in the list, the report and the files.
    const r = (await run({ kind: 'daily', timezone: 'UTC' })).body;
    const seen = (await mgr.get(`/api/auto-reports/${r.id}`)).body;
    assert.equal(seen.headline.spent, null);
    assert.ok(!seen.snapshot.sections.some((x) => x.money) && !seen.snapshot.summary.some((x) => x.money));
    const sheets = await readXlsxSheets((await mgr.get(`/api/auto-reports/${r.id}/download?format=xlsx`)).body);
    assert.ok(!sheets.some((sh) => /Spending|Petty|Bills|Fund/.test(sh.name)));
    assert.equal((await mgr.get(`/api/auto-reports/${r.id}/download?format=docx`)).status, 400);
    assert.equal((await mgr.del(`/api/auto-reports/${r.id}`)).status, 403);
    assert.throws(() => s.db.prepare("UPDATE report_runs SET snapshot = '{}'").run(), /cannot be changed/);
    assert.throws(() => s.db.prepare('DELETE FROM report_runs').run(), /never deleted/);
    // Hiding a scheduled report keeps it and it is not made again.
    const on = await s.admin.put('/api/auto-reports/schedules/daily', { enabled: true, timezone: 'UTC' });
    const id = on.body.made[0];
    assert.equal((await s.admin.del(`/api/auto-reports/${id}`)).status, 200);
    assert.equal((await s.admin.get(`/api/auto-reports/${id}`)).status, 404);
    assert.deepEqual(s.autoReports.tick(), []);
    assert.equal(s.db.prepare('SELECT COUNT(*) n FROM report_runs WHERE id = ?').get(id).n, 1);
  } finally { s.close(); }
});
