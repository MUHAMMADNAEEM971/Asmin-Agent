// Expenses: cash-book reader, categories, import plan and validation (no browser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readCashBook, guessCategory, parseAmount, planImport, suggestFund, toMinor } from '../../server/cashbook.js';
import { validateExpense } from '../../server/routes/expenses.js';
import { writeXlsx, readXlsxSheets } from '../../server/xlsx.js';
import { openDb, SCHEMA_VERSION } from '../../server/db.js';

// Excel serial dates: 46327 = 2026-11-01.
const d = (day) => 46326 + day;
// Two tables side by side on one sheet, like a real petty cash book (title row, header row, rows).
const SIDE_BY_SIDE = [
  ['Office-November', '', '', '', '', '', '', 'Lunch-November'],
  ['Date', 'Details', 'Quantity', 'Expense', 'Cash Received', 'Balance', '', 'Date', 'Details', 'Expense', 'Cash Received', 'Balance'],
  [d(1), 'Received from owner', '', '', 50000, 50000, '', d(1), 'Balance', '', '', 1000],
  [d(2), 'Fibre Network Bill', '', 15000, '', 35000, '', d(2), 'Day team Lunch', 5900, '', -4900],
  [d(2), 'TP-link switch 4 port', 4, 13600, '', 21400, '', d(3), 'Received for lunch', '', 10000, 5100],
  [d(3), 'indrive office to market', '', 450, '', 20950],
  ['', 'plates (planned)', '', 1500, ''],
  ['', '', '', 29050, 50000],
];

test('readCashBook: finds side-by-side tables, titles, openings, skipped rows and checks the balance', () => {
  const { tables } = readCashBook([{ name: 'Nov', rows: SIDE_BY_SIDE }]);
  assert.equal(tables.length, 2);
  const [office, lunch] = tables;
  assert.equal(office.title, 'Office-November');
  assert.equal(lunch.title, 'Lunch-November');
  assert.equal(office.entries.length, 4);
  assert.deepEqual(office.entries.map((e) => e.kind), ['received', 'expense', 'expense', 'expense']);
  assert.equal(office.entries[0].date, '2026-11-01');
  assert.equal(office.entries[2].quantity, '4');
  assert.equal(office.totals.spent, 29050);
  assert.equal(office.totals.received, 50000);
  assert.equal(office.balanceCheck.ok, true);
  assert.equal(office.balanceCheck.finalBalance, 20950);
  // An undated row and the totals row are reported, never silently dropped or counted.
  assert.deepEqual(office.skipped.map((s) => s.reason), ['No date', 'Total row (not imported)']);
  // A "Balance" row carries money forward; it is not money moving.
  assert.deepEqual(lunch.openings, [{ row: 3, date: '2026-11-01', balance: 1000 }]);
  assert.equal(lunch.entries.length, 2);
  assert.equal(lunch.balanceCheck.finalBalance, 5100);
});

test('readCashBook NEGATIVE: a wrong running balance is reported with its row; sheets without the headings give no tables', () => {
  const rows = SIDE_BY_SIDE.map((r) => r.slice(0, 6));
  rows[4] = [d(2), 'TP-link switch 4 port', 4, 13600, '', 99999];
  const { tables } = readCashBook([{ name: 'Nov', rows }]);
  assert.equal(tables[0].balanceCheck.ok, false);
  assert.equal(tables[0].balanceCheck.mismatch.row, 5);
  assert.equal(readCashBook([{ name: 'List', rows: [['Item', 'Qty', 'Price'], ['Milk', 2, 300]] }]).tables.length, 0);
});

test('readCashBook: text dates, amounts with commas and currency, CSV-like rows', () => {
  const { tables } = readCashBook([{ name: 'csv', rows: [['Date', 'Details', 'Expense', 'Cash Received'], ['05/11/2026', 'Milk', 'Rs 1,865', ''], ['2026-11-06', 'Top up', '', '20,000']] }]);
  assert.deepEqual(tables[0].entries.map((e) => [e.date, e.kind, e.amount]), [['2026-11-05', 'expense', 1865], ['2026-11-06', 'received', 20000]]);
  assert.equal(parseAmount('PKR 2,500.50'), 2500.5);
  assert.equal(parseAmount('abc'), null);
});

test('guessCategory: common petty cash lines', () => {
  const cases = {
    'Day team Lunch': 'meals', 'Night team Diner': 'meals', 'Fibre Network Bill': 'internet', 'Admin Mobile Pakge': 'internet',
    'indrive canter to office': 'transport', 'Suger+ Milk': 'kitchen', 'Voice tool subscription': 'software', 'Electrical Switches + wire': 'electrical',
    'Electricain labour': 'electrical', 'Table Cuting Labur': 'labour', 'TP-link switch 4 port': 'equipment', 'Hand wash': 'cleaning',
    'catering Rant': 'bills', 'Team cricket': 'staff', 'Luber of Lights and fan': 'electrical', 'cups': 'kitchen', 'something odd': 'other',
  };
  for (const [text, cat] of Object.entries(cases)) assert.equal(guessCategory(text), cat, text);
  assert.equal(guessCategory('Advance for food order', { fundName: 'Lunch fund' }), 'meals');
  assert.equal(suggestFund('Lunch Expense-December 2026'), 'Lunch fund');
  assert.equal(suggestFund('Expense-December-2026'), 'Office petty cash');
});

test('planImport: adds everything once; a second import of the same file adds nothing', () => {
  const { tables } = readCashBook([{ name: 'Nov', rows: SIDE_BY_SIDE }]);
  const fundFor = (i) => suggestFund(tables[i].title);
  const first = planImport({ tables, fundFor });
  assert.equal(first.addCount, 7); // 6 rows + 1 opening balance adjustment
  assert.equal(first.adjustments.length, 1); // lunch starts with 1,000 that is not in Opsly yet
  assert.equal(first.adjustments[0].entry.kind, 'received');
  assert.equal(first.adjustments[0].entry.amount, 1000);
  const existing = {};
  for (const p of first.perTable) for (const e of p.add) (existing[p.fund.toLowerCase()] ??= []).push(e);
  for (const a of first.adjustments) existing[a.fund.toLowerCase()].push(a.entry);
  const again = planImport({ tables, fundFor, existing });
  assert.equal(again.addCount, 0);
  assert.equal(again.duplicateCount, 6);
});

test('planImport NEGATIVE: repeated identical rows are not merged; a table can be left out', () => {
  const rows = [['Date', 'Details', 'Expense'], [d(5), 'Milk', 500], [d(5), 'Milk', 500]];
  const { tables } = readCashBook([{ name: 'x', rows }]);
  // One "Milk 500" already in Opsly: only the second one is new.
  const p = planImport({ tables, fundFor: () => 'Office', existing: { office: [{ date: '2026-11-05', kind: 'expense', amount: 500, details: 'milk' }] } });
  assert.equal(p.addCount, 1);
  assert.equal(p.duplicateCount, 1);
  assert.equal(planImport({ tables, fundFor: () => '' }).addCount, 0);
});

test('validateExpense: clean values and money in minor units', () => {
  const v = validateExpense({ fund_id: 1, kind: 'expense', date: '2026-12-01', details: '  Toner  ', amount: '1,250.75', category: 'equipment' });
  assert.equal(v.amount, 125075);
  assert.equal(v.details, 'Toner');
  assert.equal(toMinor(0.1 + 0.2), 30);
});

test('validateExpense NEGATIVE: bad amount, date, details, category and method are refused', () => {
  const base = { fund_id: 1, kind: 'expense', date: '2026-12-01', details: 'x', amount: 10 };
  for (const [patch, field] of [[{ amount: 0 }, 'amount'], [{ amount: -5 }, 'amount'], [{ amount: 1.234 }, 'amount'], [{ amount: 2e9 }, 'amount'],
    [{ date: '2026-13-01' }, 'date'], [{ details: '   ' }, 'details'], [{ category: 'cars' }, 'category'], [{ method: 'gold' }, 'method'], [{ kind: 'loan' }, 'kind']]) {
    assert.throws(() => validateExpense({ ...base, ...patch }), (e) => e.status === 400 && !!e.extra.errors[field], JSON.stringify(patch));
  }
});

test('readXlsxSheets: every sheet, by name, in workbook order', async () => {
  const buf = await writeXlsx({ sheetName: 'Expenses', header: ['Date', 'Details', 'Expense'], rows: [['2026-11-02', 'Milk', 500]] });
  const sheets = await readXlsxSheets(buf);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].name, 'Expenses');
  assert.deepEqual(sheets[0].rows[1], ['2026-11-02', 'Milk', 500]);
});

test('schema upgrade (v3 → current): keeps every row, writes one backup, and expense history is append-only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-v4-'));
  const file = path.join(dir, 'x.db');
  let db = openDb(file);
  db.prepare("INSERT INTO users (name, email, password_hash, role, created_at) VALUES ('A', 'a@x.test', 'h', 'admin', 1)").run();
  db.prepare("INSERT INTO tasks (title, created_by, created_at, updated_at) VALUES ('Keep me', 1, 1, 1)").run();
  db.exec('PRAGMA user_version = 3');
  db.close();
  db = openDb(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  assert.equal(db.prepare('SELECT title FROM tasks').get().title, 'Keep me');
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes(`.before-v${SCHEMA_VERSION}-`)).length, 1);
  db.prepare("INSERT INTO cash_funds (name, created_at) VALUES ('Office', 1)").run();
  db.prepare("INSERT INTO expenses (fund_id, kind, date, details, amount, created_at, updated_at) VALUES (1, 'expense', '2026-12-01', 'Milk', 50000, 1, 1)").run();
  db.prepare("INSERT INTO expense_history (expense_id, action, created_at) VALUES (1, 'created', 1)").run();
  assert.throws(() => db.prepare('UPDATE expense_history SET action = ?').run('x'), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM expense_history').run(), /append-only/);
  assert.throws(() => db.prepare("INSERT INTO expenses (fund_id, kind, date, details, amount, created_at, updated_at) VALUES (1, 'expense', '2026-12-01', 'Bad', 0, 1, 1)").run(), /CHECK/);
  db.close();
  // A second start does not write another backup.
  openDb(file).close();
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes(`.before-v${SCHEMA_VERSION}-`)).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(DatabaseSync);
});

test('expensesPdf: summary, categories and entries are in the PDF; no blank pages', async () => {
  const { expensesPdf, fmtRs } = await import('../../server/expensePdf.js');
  const { extractText, getDocumentProxy } = await import('unpdf');
  assert.equal(fmtRs(123456), 'Rs 1,234.56');
  assert.equal(fmtRs(-500000), '−Rs 5,000');
  const rows = [];
  let bal = 0;
  for (let i = 0; i < 60; i += 1) {
    const kind = i % 10 === 0 ? 'received' : 'expense';
    const amount = kind === 'received' ? 2000000 : 150000;
    bal += kind === 'received' ? amount : -amount;
    rows.push({ date: `2026-12-${String((i % 28) + 1).padStart(2, '0')}`, fund_name: 'Office', kind, amount, balance: bal, details: `Row ${i}`, category: 'kitchen', quantity: '', vendor: '' });
  }
  const pdf = await expensesPdf({ title: 'December 2026', fundLabel: 'Office', rows, categoryLabel: () => 'Kitchen & grocery',
    funds: [{ name: 'Office', opening: 0, received: 12000000, spent: 8100000, closing: 3900000 }], categories: [{ label: 'Kitchen & grocery', amount: 8100000 }] });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const doc = await getDocumentProxy(new Uint8Array(pdf));
  const { text } = await extractText(doc, { mergePages: false });
  assert.ok(text.every((t) => t.replace(/Page \d+ of \d+/, '').trim().length > 0), 'every page has content');
  const all = text.join('\n');
  for (const s of ['Expenses · December 2026', 'Rs 39,000', 'Kitchen & grocery', 'Row 0', 'Row 59', `Page ${text.length} of ${text.length}`]) assert.ok(all.includes(s), s);
});
