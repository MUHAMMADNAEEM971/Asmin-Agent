// Reports: a single day (Today / Yesterday) or any custom range of the viewer's dates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';
import { buildReport } from '../../server/routes/reports.js';

const PW = 'Blue7Harbor99';
const PKT = -300; // getTimezoneOffset() in Pakistan (UTC+5)
const at = (iso) => Date.parse(iso);
function seed(db) {
  const uid = Number(db.prepare("INSERT INTO users (email, name, password_hash, role, created_at) VALUES ('a@x.io', 'Ann', 'x', 'admin', 0)").run().lastInsertRowid);
  const ins = db.prepare(`INSERT INTO tasks (title, status, priority, category, created_at, updated_at, completed_at, due_date, created_by) VALUES (?, ?, 'medium', 'general', ?, ?, ?, ?, ${uid})`);
  // Done at 02:00 Karachi time on 5 Jan = 21:00 UTC on 4 Jan: it belongs to the 5th for a viewer in Karachi.
  ins.run('Early bird', 'done', at('2027-01-03T08:00:00Z'), 0, at('2027-01-04T21:00:00Z'), '2027-01-04');
  ins.run('Midday', 'done', at('2027-01-05T06:00:00Z'), 0, at('2027-01-05T07:00:00Z'), null);
  ins.run('Next day', 'done', at('2027-01-06T06:00:00Z'), 0, at('2027-01-06T07:00:00Z'), null);
  ins.run('Still open', 'todo', at('2027-01-05T09:00:00Z'), 0, null, null);
}

test('one day and a custom range count only their own days, in the viewer\'s time zone, with a day-by-day chart and the finished list', () => {
  const { db } = createApp({ dbPath: ':memory:' });
  seed(db);
  const now = at('2027-01-07T10:00:00Z');
  const day = buildReport(db, { from: '2027-01-05', to: '2027-01-05', tz: PKT, today: '2027-01-07', now });
  assert.equal(day.ranged, true);
  assert.equal(day.days, 1);
  assert.equal(day.summary.completed, 2);
  assert.equal(day.summary.created, 2);
  assert.deepEqual(day.doneList.map((t) => t.title), ['Midday', 'Early bird']);
  assert.equal(day.doneList.find((t) => t.title === 'Early bird').late, true, 'finished (local) after its due date');
  assert.deepEqual(day.daily, [{ day: '2027-01-05', created: 2, completed: 2 }]);
  // In UTC the early one falls on the 4th instead.
  assert.equal(buildReport(db, { from: '2027-01-05', to: '2027-01-05', tz: 0, today: '2027-01-07', now }).summary.completed, 1);
  const range = buildReport(db, { from: '2027-01-03', to: '2027-01-06', tz: PKT, today: '2027-01-07', now });
  assert.equal(range.summary.completed, 3);
  assert.deepEqual(range.daily.map((x) => [x.day, x.created, x.completed]), [['2027-01-03', 1, 0], ['2027-01-04', 0, 0], ['2027-01-05', 2, 2], ['2027-01-06', 1, 1]]);
  // Last 30 days: day by day too; last 90 days: weekly only.
  assert.equal(buildReport(db, { days: 30, today: '2027-01-07', now }).daily.length, 30);
  assert.equal(buildReport(db, { days: 90, today: '2027-01-07', now }).daily, null);
});

test('NEGATIVE: bad ranges are refused: missing date, From after To, over a year, odd time zone', async () => {
  const { app } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  try {
    let cookie = ''; let csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const j = await r.json().catch(() => null); if (j?.csrf) csrf = j.csrf;
      return { status: r.status, body: j };
    };
    await call('POST', '/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
    assert.equal((await call('GET', '/api/reports?from=2027-01-01&to=2027-01-05&tz=-300')).status, 200);
    for (const q of ['from=2027-01-01', 'to=2027-01-05', 'from=2027-01-09&to=2027-01-05', 'from=2025-01-01&to=2027-01-05', 'from=2027-01-01&to=2027-01-05&tz=9999', 'from=2027-13-01&to=2027-01-05']) {
      assert.equal((await call('GET', `/api/reports?${q}`)).status, 400, q);
    }
    const csv = await fetch(`${B}/api/reports/export?format=csv&from=2027-01-02&to=2027-01-02&tz=-300`, { headers: { cookie } });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-disposition'), /opsly-report-2027-01-02\.csv/);
    assert.match(await csv.text(), /Done \(2027-01-02\)/);
  } finally { srv.close(); }
});
