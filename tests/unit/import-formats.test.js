// Import from (almost) every file type: old Office, OpenDocument, PowerPoint, RTF, HTML, XML, email,
// text in any encoding; and the Expenses import from .xls / .ods. Positive and negative.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFile } from '../../server/importer.js';
import { readXlsSheets, decodeText, readRtf, readEml } from '../../server/importFormats.js';
import { createApp } from '../../server/app.js';

const FX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'import');
const load = (f) => parseFile(f, fs.readFileSync(path.join(FX, f)));
const titles = (r) => (r.kind === 'table' ? r.rows.map((x) => x[r.columns.findIndex((c) => /task|title/i.test(c))]) : r.records.map((x) => x.line ?? x.title));
const LIST = ['Renew office internet friday !high', 'Buy printer toner', 'Fix AC in meeting room !urgent'];

test('spreadsheets: old Excel (.xls), OpenDocument (.ods) and Excel 2003 XML give the same table, with real dates', async () => {
  for (const f of ['tasks.xls', 'tasks.ods', 'tasks.xml']) {
    const r = await load(f);
    assert.equal(r.kind, 'table', f);
    assert.deepEqual(r.columns, ['Task', 'Due date', 'Priority', 'Assigned to', 'Notes'], f);
    assert.equal(r.rows.length, 3, f);
    assert.deepEqual(r.rows[0].map(String), ['Renew office internet', '2027-02-10', 'High', 'Sara', 'Call the ISP'], f);
    assert.equal(r.rows[2][3], '', `${f}: empty cell stays empty`);
  }
  const sheets = readXlsSheets(fs.readFileSync(path.join(FX, 'tasks.xls')));
  assert.equal(sheets[0].name, 'tasks');
});

test('documents: old Word (.doc), RTF, OpenDocument text, HTML and PowerPoint lists become tasks; headings are skipped where marked', async () => {
  for (const f of ['list.doc', 'list.rtf']) assert.deepEqual(titles(await load(f)).slice(-3), LIST, f);
  for (const f of ['list.odt', 'list.html']) assert.deepEqual(titles(await load(f)), LIST, `${f}: heading skipped`);
  assert.deepEqual(titles(await load('plan.pptx')), ['Renew office internet', 'Buy printer toner', 'Fix AC in meeting room'], 'slide title skipped');
  // Tables in Word and web pages become table imports.
  for (const f of ['tabledoc.doc', 'table.html']) {
    const r = await load(f);
    assert.equal(r.kind, 'table', f);
    assert.deepEqual(r.columns, ['Task', 'Due', 'Owner'], f);
    assert.deepEqual(r.rows[1], ['Order water bottles', '2027-02-06', 'Sara'], f);
  }
});

test('XML records, email and text in any encoding', async () => {
  const x = await load('tasks-generic.xml');
  assert.deepEqual(x.columns, ['priority', 'title', 'due']);
  assert.deepEqual(x.rows[1], ['low', 'Buy printer toner', '2027-02-12']);
  const e = await load('mail.eml');
  assert.deepEqual(titles(e), ['Renew office internet', 'Buy printer toner – two cartridges'], 'quoted-printable decoded, signature dropped');
  assert.deepEqual(titles(await load('unicode.txt')), ['Renew office internet', 'Buy printer toner'], 'UTF-16 with BOM');
  const tab = await load('excel-unicode.txt');
  assert.equal(tab.kind, 'table', 'Excel "Unicode text" export is a table');
  assert.deepEqual(tab.rows[0], ['Renew office internet', '2027-02-10']);
  assert.deepEqual(titles(await load('latin1.txt')), ['Café supplies order', 'Repair chair'], 'Windows-1252');
  assert.deepEqual(titles(await load('notes.yaml')), ['Renew office internet', 'Buy printer toner'], 'any other text file');
  // Small units.
  assert.equal(decodeText(Buffer.from('caf\u00e9', 'utf8')), 'café');
  assert.equal(readRtf('{\\rtf1\\ansi {\\fonttbl{\\f0 Arial;}}Hello\\par W\\u246?rld\\par}').trim(), 'Hello\nWörld');
  assert.equal(readEml('Subject: Only subject\r\n\r\n').subject, 'Only subject');
  const onlySubject = await parseFile('a.eml', Buffer.from('Subject: Call the landlord\r\nContent-Type: text/plain\r\n\r\n'));
  assert.deepEqual(titles(onlySubject), ['Call the landlord'], 'empty body: the subject is the task');
});

test('NEGATIVE: photos, archives, programs, Apple files, Outlook .msg and damaged old Office files are refused with a helpful message', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  await assert.rejects(parseFile('list.png', png), /Photos and scanned images/);
  await assert.rejects(parseFile('list.jpg', Buffer.from('ffd8ffe0', 'hex')), /Photos/);
  await assert.rejects(parseFile('tasks.zip', Buffer.from('PK\u0003\u0004')), /Unzip it first/);
  await assert.rejects(parseFile('setup.exe', Buffer.from('x')), /cannot hold a task list/);
  await assert.rejects(parseFile('todo.numbers', Buffer.from('PK')), /Numbers: File → Export To/);
  const ole = Buffer.alloc(2048); Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(ole);
  await assert.rejects(parseFile('mail.msg', ole), /Outlook \.msg/);
  await assert.rejects(parseFile('broken.xls', ole), /\.xls file could not be read/);
  await assert.rejects(parseFile('broken.doc', ole), /\.doc file could not be read/);
  await assert.rejects(parseFile('fake.xls', Buffer.from('not really excel')), /\.xls file could not be read/);
  await assert.rejects(parseFile('blob.dat', Buffer.from([0, 1, 2, 3, 0, 255, 0, 7])), /cannot be read/);
  await assert.rejects(parseFile('old.ppt', ole), /\.pptx or PDF/);
  await assert.rejects(parseFile('empty.xml', Buffer.from('<root/>')), /No list of records/);
  // A comma in a plain list never turns it into a table.
  const r = await parseFile('list.txt', Buffer.from('Pay rent, office\nFire drill\n'));
  assert.equal(r.kind, 'records');
});

test('Expenses import reads old Excel (.xls) and OpenDocument (.ods) cash books; other types are refused', async () => {
  const { app } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  let cookie = ''; let csrf = '';
  const call = async (method, url, body) => {
    const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: JSON.stringify(body ?? {}) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const out = await r.json(); if (out?.csrf) csrf = out.csrf;
    return { status: r.status, body: out };
  };
  try {
    await call('POST', '/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: 'Blue7Harbor99' });
    for (const f of ['cashbook.xls', 'cashbook.ods']) {
      const r = await call('POST', '/api/expenses/import/preview', { filename: f, data: fs.readFileSync(path.join(FX, f)).toString('base64') });
      assert.equal(r.status, 200, `${f}: ${JSON.stringify(r.body)}`);
      const t = r.body.tables[0];
      assert.equal(t.expenses, 2, f);
      assert.equal(t.received, 1, f);
      assert.equal(t.firstDate, '2026-03-01', f);
      assert.equal(t.lastDate, '2026-03-04', f);
    }
    const bad = await call('POST', '/api/expenses/import/preview', { filename: 'scan.png', data: Buffer.from('x').toString('base64') });
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /Upload a spreadsheet/);
    const fake = await call('POST', '/api/expenses/import/preview', { filename: 'fake.xls', data: Buffer.from([0, 1, 2, 0, 9]).toString('base64') });
    assert.equal(fake.status, 400);
  } finally { srv.close(); }
});
