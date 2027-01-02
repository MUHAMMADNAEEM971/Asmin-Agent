// Invoice files on bills, and the yearly expense summary (positive and negative).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../../server/app.js';

const PW = 'Blue7Harbor99';
const PW2 = 'Green9Valley11';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-bf-'));
  const { app, db } = createApp({ dbPath: path.join(dir, 'a.db') });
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
      return { status: r.status, body: out, type, headers: r.headers };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), del: (u) => call('DELETE', u) };
  };
  const admin = client();
  await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
  const mk = async (role, email, extra = {}) => {
    const r = await admin.post('/api/users', { name: `${role} ${email}`, email, password: PW2, role, ...extra });
    assert.equal(r.status, 201);
    const c = client(); await c.post('/api/auth/login', { email, password: PW2 }); return c;
  };
  return { db, admin, mk, B, close: () => { srv.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('bill invoices: add a PDF and a photo, list, download, count on the bill, remove and restore (never deleted)', async () => {
  const s = await setup();
  try {
    const bill = (await s.admin.post('/api/bills', { kind: 'electricity', amount: 9000, due_date: '2027-02-01' })).body;
    const id = bill.id ?? bill.bill?.id;
    const up1 = await s.admin.post(`/api/bills/${id}/files`, { filename: 'march-bill.pdf', data: PDF.toString('base64') });
    assert.equal(up1.status, 201);
    const up2 = await s.admin.post(`/api/bills/${id}/files`, { filename: 'photo.png', data: PNG.toString('base64') });
    assert.equal(up2.status, 201);
    assert.equal(up2.body.file.image, true);
    const list = await s.admin.get(`/api/bills/${id}/files`);
    assert.deepEqual(list.body.files.map((f) => f.filename), ['march-bill.pdf', 'photo.png']);
    assert.equal((await s.admin.get('/api/bills')).body.bills.find((b) => b.id === id).files, 2);
    const dl = await s.admin.get(`/api/bill-files/${up1.body.file.id}`);
    assert.equal(dl.status, 200);
    assert.equal(dl.body.subarray(0, 4).toString(), '%PDF');
    assert.match(dl.headers.get('content-disposition'), /attachment; filename="march-bill.pdf"/);
    assert.match(dl.headers.get('cache-control'), /no-store/);
    assert.equal((await s.admin.del(`/api/bill-files/${up2.body.file.id}`)).status, 200);
    assert.equal((await s.admin.get('/api/bills')).body.bills.find((b) => b.id === id).files, 1);
    assert.equal(s.db.prepare('SELECT COUNT(*) n FROM bill_files').get().n, 2, 'removed file row is kept');
    assert.equal((await s.admin.post(`/api/bill-files/${up2.body.file.id}/restore`, {})).status, 200);
    assert.equal((await s.admin.get(`/api/bills/${id}/files`)).body.files.length, 2);
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'bill.file_%'").get().n >= 4);
  } finally { s.close(); }
});

test('NEGATIVE bill invoices: wrong type, fake image, removed bill, and people without edit access are refused', async () => {
  const s = await setup();
  try {
    const viewer = await s.mk('member', 'view@x.io', { expense_access: 'view' });
    const member = await s.mk('member', 'none@x.io');
    const bill = (await s.admin.post('/api/bills', { kind: 'gas', amount: 700, due_date: '2027-02-01' })).body;
    const id = bill.id ?? bill.bill?.id;
    assert.equal((await s.admin.post(`/api/bills/${id}/files`, { filename: 'virus.exe', data: 'TVqQ' })).status, 415);
    assert.equal((await s.admin.post(`/api/bills/${id}/files`, { filename: 'fake.png', data: Buffer.from('not an image').toString('base64') })).status >= 400, true);
    assert.equal((await s.admin.post('/api/bills/9999/files', { filename: 'a.pdf', data: PDF.toString('base64') })).status, 404);
    const up = await s.admin.post(`/api/bills/${id}/files`, { filename: 'a.pdf', data: PDF.toString('base64') });
    // View access: can list and download, cannot add or remove.
    assert.equal((await viewer.get(`/api/bills/${id}/files`)).status, 200);
    assert.equal((await viewer.get(`/api/bill-files/${up.body.file.id}`)).status, 200);
    assert.equal((await viewer.post(`/api/bills/${id}/files`, { filename: 'b.pdf', data: PDF.toString('base64') })).status, 403);
    assert.equal((await viewer.del(`/api/bill-files/${up.body.file.id}`)).status, 403);
    // No Expenses access: nothing.
    assert.equal((await member.get(`/api/bills/${id}/files`)).status, 403);
    assert.equal((await member.get(`/api/bill-files/${up.body.file.id}`)).status, 403);
    // Removing twice, restoring a live file, a removed bill.
    assert.equal((await s.admin.del(`/api/bill-files/${up.body.file.id}`)).status, 200);
    assert.equal((await s.admin.del(`/api/bill-files/${up.body.file.id}`)).status, 409);
    await s.admin.post(`/api/bill-files/${up.body.file.id}/restore`, {});
    assert.equal((await s.admin.post(`/api/bill-files/${up.body.file.id}/restore`, {})).status, 409);
    await s.admin.del(`/api/bills/${id}`);
    assert.equal((await s.admin.post(`/api/bills/${id}/files`, { filename: 'c.pdf', data: PDF.toString('base64') })).status, 409);
  } finally { s.close(); }
});

test('yearly expense summary: totals per year, and month-by-month totals for a chosen year', async () => {
  const s = await setup();
  try {
    const fund = (await s.admin.post('/api/expense-funds', { name: 'Office cash' })).body.fund;
    const add = (kind, date, amount, category = 'kitchen') => s.admin.post('/api/expenses', { fund_id: fund.id, kind, date, details: 'x', amount, category });
    await add('received', '2025-12-20', 10000);
    await add('expense', '2025-12-21', 1500);
    await add('expense', '2026-01-05', 700);
    await add('expense', '2026-03-10', 300);
    await add('received', '2026-03-11', 2000);
    const all = (await s.admin.get('/api/expenses')).body;
    assert.deepEqual(all.byYear, [
      { year: '2026', spent: 1000, received: 2000, count: 3 },
      { year: '2025', spent: 1500, received: 10000, count: 2 },
    ]);
    const y = (await s.admin.get('/api/expenses?from=2026-01-01&to=2026-12-31')).body;
    assert.equal(y.totals.spent, 1000);
    assert.equal(y.totals.openingBalance, 8500, 'the year starts with last year\'s balance');
    assert.deepEqual(y.periodMonths.map((m) => [m.month, m.spent, m.received]), [['2026-01', 700, 0], ['2026-03', 300, 2000]]);
    const x = await s.admin.get('/api/expenses/export?format=xlsx&from=2026-01-01&to=2026-12-31');
    assert.equal(x.status, 200);
  } finally { s.close(); }
});

test('NEGATIVE yearly summary: a year that ends before it starts is refused; no Expenses access sees nothing', async () => {
  const s = await setup();
  try {
    const member = await s.mk('member', 'none@x.io');
    assert.equal((await s.admin.get('/api/expenses?from=2026-12-31&to=2026-01-01')).status, 400);
    assert.equal((await member.get('/api/expenses?from=2026-01-01&to=2026-12-31')).status, 403);
  } finally { s.close(); }
});

test('backup with files: a .zip with the database and every uploaded file; only admins', async () => {
  const s = await setup();
  try {
    const JSZip = (await import('jszip')).default;
    const bill = (await s.admin.post('/api/bills', { kind: 'rent', amount: 50000, due_date: '2027-02-01' })).body;
    await s.admin.post(`/api/bills/${bill.id ?? bill.bill?.id}/files`, { filename: 'rent.pdf', data: PDF.toString('base64') });
    const r = await s.admin.get('/api/system/backup-with-files');
    assert.equal(r.status, 200);
    assert.match(r.type, /zip/);
    const zip = await JSZip.loadAsync(r.body);
    const names = Object.keys(zip.files);
    assert.ok(names.includes('opsly.db'));
    const inv = names.find((n) => n.startsWith('attachments/bill-files/') && n.endsWith('.pdf'));
    assert.ok(inv, names.join(','));
    assert.equal((await zip.file(inv).async('nodebuffer')).subarray(0, 4).toString(), '%PDF');
    const dbBytes = await zip.file('opsly.db').async('nodebuffer');
    assert.equal(dbBytes.subarray(0, 15).toString(), 'SQLite format 3');
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'backup.downloaded' AND target = 'database+files'").get().n === 1);
    // NEGATIVE: managers and signed-out visitors are refused.
    const mgr = await s.mk('manager', 'mgr@x.io');
    assert.equal((await mgr.get('/api/system/backup-with-files')).status, 403);
    assert.equal((await fetch(`${s.B}/api/system/backup-with-files`)).status, 401);
  } finally { s.close(); }
});
