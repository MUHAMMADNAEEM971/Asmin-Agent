// Monthly opening and closing balances on the Expenses page and in the Excel export.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { createApp } from '../../server/app.js';

const PW = 'Blue7Harbor99';
async function withAdmin(fn) {
  const { app } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  let cookie = ''; let csrf = '';
  const call = async (method, url, body, raw = false) => {
    const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    if (raw) return { status: r.status, buf: Buffer.from(await r.arrayBuffer()) };
    const json = await r.json(); if (json?.csrf) csrf = json.csrf;
    return { status: r.status, body: json };
  };
  const api = { get: (u, raw) => call('GET', u, undefined, raw), post: (u, b) => call('POST', u, b), del: (u) => call('DELETE', u, {}) };
  try { await api.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW }); await fn(api); } finally { srv.close(); }
}
const add = (api, fund, kind, date, amount, details = 'x') => api.post('/api/expenses', { fund_id: fund.id, kind, date, details, amount });

test('each month shows opening balance, received, spent and closing balance; a month without entries carries the balance over', async () => {
  await withAdmin(async (api) => {
    const fund = (await api.post('/api/expense-funds', { name: 'Office' })).body.fund;
    await add(api, fund, 'received', '2026-11-01', 5000, 'Cash from accounts');
    await add(api, fund, 'expense', '2026-11-10', 1000, 'Tea');
    // December: nothing. January: more spending and a top-up.
    await add(api, fund, 'expense', '2027-01-05', 4500, 'Chairs');
    await add(api, fund, 'received', '2027-01-20', 2000, 'Top-up');
    const all = (await api.get('/api/expenses')).body.statement;
    assert.deepEqual(all.map((m) => [m.month, m.opening, m.received, m.spent, m.closing]), [
      ['2026-11', 0, 5000, 1000, 4000],
      ['2026-12', 4000, 0, 0, 4000],
      ['2027-01', 4000, 2000, 4500, 1500],
    ]);
    const jan = (await api.get('/api/expenses?from=2027-01-01&to=2027-01-31')).body;
    assert.equal(jan.totals.openingBalance, 4000);
    assert.equal(jan.totals.closingBalance, 1500);
    assert.deepEqual(jan.statement.map((m) => m.month), ['2027-01']);
    const y2026 = (await api.get('/api/expenses?from=2026-01-01&to=2026-12-31')).body.statement;
    assert.deepEqual(y2026.map((m) => m.month), ['2026-11', '2026-12']);
    // The Excel export has a "Monthly balances" sheet.
    const x = await api.get('/api/expenses/export?format=xlsx', true);
    assert.equal(x.status, 200);
    const zip = await JSZip.loadAsync(x.buf);
    assert.match(await zip.file('xl/workbook.xml').async('string'), /name="Monthly balances"/);
    const sheet2 = await zip.file('xl/worksheets/sheet2.xml').async('string');
    assert.match(sheet2, /Opening balance/);
    assert.match(sheet2, /<v>4000<\/v>/);
    assert.match(sheet2, /<v>1500<\/v>/);
  });
});

test('NEGATIVE: balances can go below zero and say so; removed entries and other funds do not count; no entries means no statement', async () => {
  await withAdmin(async (api) => {
    assert.deepEqual((await api.get('/api/expenses')).body.statement ?? [], []);
    const a = (await api.post('/api/expense-funds', { name: 'Office' })).body.fund;
    const b = (await api.post('/api/expense-funds', { name: 'Kitchen' })).body.fund;
    await add(api, a, 'received', '2027-01-02', 1000);
    await add(api, a, 'expense', '2027-01-03', 1500, 'Overspend');
    const gone = (await add(api, a, 'expense', '2027-01-04', 999, 'Mistake')).body.entry;
    assert.equal((await api.del(`/api/expenses/${gone.id}`)).status, 200);
    await add(api, b, 'received', '2027-01-02', 70000);
    const onlyA = (await api.get(`/api/expenses?fund=${a.id}&from=2027-01-01&to=2027-01-31`)).body;
    assert.deepEqual(onlyA.statement.map((m) => [m.opening, m.received, m.spent, m.closing]), [[0, 1000, 1500, -500]]);
    assert.equal(onlyA.totals.closingBalance, -500);
    const bad = await api.get('/api/expenses?from=2027-02-01&to=2027-01-01');
    assert.equal(bad.status, 400);
  });
});

test('a period carries the balance past the last entry but never into future months', async () => {
  await withAdmin(async (api) => {
    const fund = (await api.post('/api/expense-funds', { name: 'Office' })).body.fund;
    await add(api, fund, 'received', '2025-10-01', 700);
    const y = (await api.get('/api/expenses?from=2025-01-01&to=2025-12-31')).body.statement;
    assert.deepEqual(y.map((m) => [m.month, m.closing]), [['2025-10', 700], ['2025-11', 700], ['2025-12', 700]]);
    const future = (await api.get('/api/expenses?from=2099-01-01&to=2099-12-31')).body.statement;
    assert.ok(future.every((m) => m.month <= new Date().toISOString().slice(0, 7)), 'no future months');
  });
});
