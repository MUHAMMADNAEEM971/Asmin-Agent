// Expenses (petty cash) for managers and admins: cash funds, money in and out, running balance,
// receipts, monthly totals, Excel/CSV import of cash-book sheets and export.
// Data safety: every edit sends the version it started from (409 if someone else saved first),
// deletes are soft (undo / restore), and every change is written to expense_history (append-only)
// and the audit log.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, csvCell, isValidDate } from '../tasks.js';
import { readXlsxSheets, writeXlsx, writeXlsxBook } from '../xlsx.js';
import { expensesPdf } from '../expensePdf.js';
import { parseCsv } from '../importer.js';
import { isOle, readXlsSheets, readOdsSheets, readHtml, decodeText, looksLikeText } from '../importFormats.js';
import { checkUpload, TYPES } from './attachments.js';
import { expenseAccess } from '../access.js';
import {
  EXPENSE_CATEGORIES, CATEGORY_VALUES, PAYMENT_METHODS, MAX_AMOUNT, toMinor, readCashBook, planImport, suggestFund,
} from '../cashbook.js';

const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
const MAX_RECEIPTS = 10;
const FIELDS = ['fund_id', 'kind', 'date', 'details', 'amount', 'category', 'quantity', 'vendor', 'method', 'note'];
const extOf = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '');
const str = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : v === null || v === undefined ? '' : String(v).trim().slice(0, max));

/** Validate an expense body. partial = PATCH (only the given fields). Returns clean values (amount in minor units). */
export function validateExpense(body, { partial = false } = {}) {
  if (!body || typeof body !== 'object') throw new HttpError(400, 'Send the expense as JSON.');
  const out = {}; const errors = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('kind')) {
    if (!['expense', 'received'].includes(body.kind)) errors.kind = 'Choose "Spent" or "Received".'; else out.kind = body.kind;
  }
  if (!partial || has('date')) {
    if (!isValidDate(body.date)) errors.date = 'Pick a valid date.'; else out.date = body.date;
  }
  if (!partial || has('details')) {
    const d = str(body.details, 300);
    if (!d) errors.details = 'Write what the money was for.'; else out.details = d;
  }
  if (!partial || has('amount')) {
    const n = typeof body.amount === 'string' ? Number(body.amount.replace(/,/g, '')) : body.amount;
    if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) errors.amount = 'Enter an amount above 0.';
    else if (n > MAX_AMOUNT) errors.amount = 'That amount is too large.';
    else if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) errors.amount = 'Use at most 2 decimal places.';
    else out.amount = toMinor(n);
  }
  if (!partial || has('fund_id')) {
    const id = Number(body.fund_id);
    if (!Number.isInteger(id) || id < 1) errors.fund_id = 'Choose a fund.'; else out.fund_id = id;
  }
  if (has('category') || !partial) {
    const c = body.category ?? 'other';
    if (!CATEGORY_VALUES.includes(c)) errors.category = 'Choose a category from the list.'; else out.category = c;
  }
  if (has('method') || !partial) {
    const m = body.method ?? '';
    if (m !== '' && !PAYMENT_METHODS.includes(m)) errors.method = 'Choose a payment method from the list.'; else out.method = m;
  }
  for (const [k, max] of [['quantity', 40], ['vendor', 120], ['note', 1000]]) {
    if (has(k) || !partial) out[k] = k === 'note' ? (typeof body[k] === 'string' ? body[k].replace(/\r\n/g, '\n').trim().slice(0, max) : '') : str(body[k], max);
  }
  if (Object.keys(errors).length) throw new HttpError(400, Object.values(errors)[0], { errors });
  return out;
}

export function mountExpenses(app, { db, dir, audit, wrap, awrap, requireAuth, requireRole, tx, now }) {
  // Who may see and change expenses: admins always edit; others follow their per-person setting
  // (users.expense_access), which defaults to edit for managers and no access for members.
  const need = (level) => (req, res, next) => {
    const have = expenseAccess(req.user);
    if (have === 'edit' || (level === 'view' && have === 'view')) return next();
    audit(req, 'access.denied', req.originalUrl, { method: req.method, expenses: have });
    res.status(403).json({ error: have === 'view' ? 'You can view expenses but not change them.' : 'You do not have permission to do this.' });
  };
  const viewers = [requireAuth, need('view')];
  const editors = [requireAuth, need('edit')];
  const receiptDir = path.join(dir, 'receipts');
  fs.mkdirSync(receiptDir, { recursive: true, mode: 0o700 });

  const fundRow = (id) => db.prepare('SELECT * FROM cash_funds WHERE id = ?').get(Number(id));
  const loadExpense = (id) => {
    const e = db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(id));
    if (!e) throw new HttpError(404, 'Entry not found.');
    return e;
  };
  const history = (expenseId, userId, action, changes = {}) => db.prepare(
    'INSERT INTO expense_history (expense_id, user_id, action, changes, created_at) VALUES (?,?,?,?,?)',
  ).run(expenseId, userId, action, JSON.stringify(changes), now());
  const pub = (e) => e && ({ ...e, amount: e.amount / 100 });

  function funds() {
    const rows = db.prepare(`SELECT f.id, f.name, f.archived_at,
        COALESCE(SUM(CASE WHEN e.kind = 'received' THEN e.amount WHEN e.kind = 'expense' THEN -e.amount END), 0) AS bal,
        COUNT(e.id) AS count
      FROM cash_funds f LEFT JOIN expenses e ON e.fund_id = f.id AND e.deleted_at IS NULL
      GROUP BY f.id ORDER BY f.id`).all();
    return rows.map((f) => ({ id: f.id, name: f.name, archived: !!f.archived_at, balance: f.bal / 100, count: f.count }));
  }
  function ensureFund(name, userId) {
    const clean = str(name, 60);
    if (!clean) throw new HttpError(400, 'Give the fund a name.');
    const found = db.prepare('SELECT * FROM cash_funds WHERE name = ? COLLATE NOCASE').get(clean);
    if (found) return found;
    const r = db.prepare('INSERT INTO cash_funds (name, created_by, created_at) VALUES (?,?,?)').run(clean, userId, now());
    return fundRow(r.lastInsertRowid);
  }
  const fundIdsOf = (q) => {
    if (q.fund === undefined || q.fund === '' || q.fund === 'all') return funds().map((f) => f.id);
    const id = Number(q.fund);
    if (!Number.isInteger(id) || !fundRow(id)) throw new HttpError(404, 'Fund not found.');
    return [id];
  };
  const dateOf = (v, name) => {
    if (v === undefined || v === '') return null;
    if (!isValidDate(v)) throw new HttpError(400, `"${name}" must be a date (YYYY-MM-DD).`);
    return v;
  };

  /** All live entries of the funds, oldest first, each with the fund's running balance after it. */
  function ledger(fundIds) {
    if (!fundIds.length) return [];
    const rows = db.prepare(`SELECT e.*, f.name AS fund_name, u.name AS created_by_name,
        (SELECT COUNT(*) FROM expense_receipts r WHERE r.expense_id = e.id AND r.deleted_at IS NULL) AS receipts
      FROM expenses e JOIN cash_funds f ON f.id = e.fund_id LEFT JOIN users u ON u.id = e.created_by
      WHERE e.deleted_at IS NULL AND e.fund_id IN (${fundIds.map(() => '?').join(',')})
      ORDER BY e.date, e.id`).all(...fundIds);
    const bal = {};
    return rows.map((e) => {
      bal[e.fund_id] = (bal[e.fund_id] ?? 0) + (e.kind === 'received' ? e.amount : -e.amount);
      return { ...e, balance: bal[e.fund_id] };
    });
  }

  app.get('/api/expenses/meta', ...viewers, (req, res) => {
    res.json({ funds: funds(), categories: EXPENSE_CATEGORIES, methods: PAYMENT_METHODS });
  });

  app.post('/api/expense-funds', ...editors, wrap((req, res) => {
    const name = str(req.body?.name, 60);
    if (!name) throw new HttpError(400, 'Give the fund a name.');
    if (db.prepare('SELECT 1 FROM cash_funds WHERE name = ? COLLATE NOCASE').get(name)) throw new HttpError(409, 'A fund with this name already exists.');
    const f = ensureFund(name, req.user.id);
    audit(req, 'expense.fund_created', `fund:${f.id}`, { name: f.name });
    res.status(201).json({ fund: funds().find((x) => x.id === f.id) });
  }));

  app.patch('/api/expense-funds/:id(\\d+)', ...editors, wrap((req, res) => {
    const f = fundRow(req.params.id);
    if (!f) throw new HttpError(404, 'Fund not found.');
    const name = str(req.body?.name, 60);
    if (!name) throw new HttpError(400, 'Give the fund a name.');
    const clash = db.prepare('SELECT id FROM cash_funds WHERE name = ? COLLATE NOCASE AND id <> ?').get(name, f.id);
    if (clash) throw new HttpError(409, 'A fund with this name already exists.');
    db.prepare('UPDATE cash_funds SET name = ? WHERE id = ?').run(name, f.id);
    audit(req, 'expense.fund_renamed', `fund:${f.id}`, { from: f.name, to: name });
    res.json({ fund: funds().find((x) => x.id === f.id) });
  }));

  // List with filters. Balances are always worked out over the whole fund, then filtered,
  // so the "balance" column is right whatever filter is on.
  /**
   * Month-by-month statement (amounts in paisa): every month from the first entry to the last, with no
   * gaps, so each month's opening balance is the previous month's closing balance.
   * Only the months inside from..to are returned.
   */
  function monthStatement(all, from, to) {
    if (!all.length) return [];
    const totals = {};
    for (const e of all) {
      const m = e.date.slice(0, 7);
      totals[m] ??= { received: 0, spent: 0, count: 0 };
      totals[m][e.kind === 'expense' ? 'spent' : 'received'] += e.amount;
      totals[m].count += 1;
    }
    const first = all[0].date.slice(0, 7);
    const lastData = all.at(-1).date.slice(0, 7);
    // A chosen period runs on past the last entry (the balance carries over), but never into the future.
    const thisMonth = new Date().toISOString().slice(0, 7);
    const end = to ? (to.slice(0, 7) < thisMonth ? to.slice(0, 7) : thisMonth) : lastData;
    const last = end > lastData ? end : lastData;
    const out = [];
    let balance = 0;
    for (let [y, mo] = first.split('-').map(Number); ; mo += 1) {
      if (mo > 12) { mo = 1; y += 1; }
      const m = `${y}-${String(mo).padStart(2, '0')}`;
      if (m > last) break;
      const t = totals[m] ?? { received: 0, spent: 0, count: 0 };
      const row = { month: m, opening: balance, received: t.received, spent: t.spent, closing: balance + t.received - t.spent, count: t.count };
      balance = row.closing;
      if ((!from || m >= from.slice(0, 7)) && (!to || m <= to.slice(0, 7))) out.push(row);
      if (out.length > 600) break;
    }
    return out;
  }
  const statementOut = (rows) => rows.map((r) => ({ ...r, opening: r.opening / 100, received: r.received / 100, spent: r.spent / 100, closing: r.closing / 100 }));

  app.get('/api/expenses', ...viewers, wrap((req, res) => {
    const q = req.query;
    const fundIds = fundIdsOf(q);
    const from = dateOf(q.from, 'From');
    const to = dateOf(q.to, 'To');
    if (from && to && from > to) throw new HttpError(400, '"From" must be on or before "To".');
    if (q.removed === '1') {
      const rows = db.prepare(`SELECT e.*, f.name AS fund_name FROM expenses e JOIN cash_funds f ON f.id = e.fund_id
        WHERE e.deleted_at IS NOT NULL ORDER BY e.deleted_at DESC LIMIT 500`).all();
      return res.json({ removed: rows.map(pub) });
    }
    const all = ledger(fundIds);
    const search = typeof q.q === 'string' ? q.q.trim().toLowerCase().slice(0, 100) : '';
    const cat = CATEGORY_VALUES.includes(q.category) ? q.category : null;
    const kind = ['expense', 'received'].includes(q.kind) ? q.kind : null;
    const inPeriod = (e) => (!from || e.date >= from) && (!to || e.date <= to);
    const matches = (e) => inPeriod(e) && (!cat || e.category === cat) && (!kind || e.kind === kind)
      && (!search || `${e.details} ${e.vendor} ${e.note} ${e.quantity}`.toLowerCase().includes(search));
    const shown = all.filter(matches);
    const period = all.filter(inPeriod);
    const sum = (list, k) => list.filter((e) => e.kind === k).reduce((a, e) => a + e.amount, 0);
    const byCat = {};
    for (const e of period) if (e.kind === 'expense') byCat[e.category] = (byCat[e.category] ?? 0) + e.amount;
    const months = {};
    for (const e of all) {
      const m = e.date.slice(0, 7);
      months[m] ??= { month: m, spent: 0, received: 0 };
      months[m][e.kind === 'expense' ? 'spent' : 'received'] += e.amount;
    }
    // Yearly summary (every year) and month-by-month totals inside the chosen period (e.g. a whole year).
    const years = {};
    for (const e of all) {
      const y = e.date.slice(0, 4);
      years[y] ??= { year: y, spent: 0, received: 0, count: 0 };
      years[y][e.kind === 'expense' ? 'spent' : 'received'] += e.amount;
      years[y].count += 1;
    }
    const inMonths = {};
    for (const e of period) {
      const m = e.date.slice(0, 7);
      inMonths[m] ??= { month: m, spent: 0, received: 0 };
      inMonths[m][e.kind === 'expense' ? 'spent' : 'received'] += e.amount;
    }
    const before = all.filter((e) => from && e.date < from);
    const openingBalance = before.reduce((a, e) => a + (e.kind === 'received' ? e.amount : -e.amount), 0);
    const closing = all.filter((e) => !to || e.date <= to).reduce((a, e) => a + (e.kind === 'received' ? e.amount : -e.amount), 0);
    res.json({
      entries: shown.slice().reverse().slice(0, 2000).map((e) => ({ ...pub(e), balance: e.balance / 100 })),
      truncated: shown.length > 2000,
      totals: {
        spent: sum(period, 'expense') / 100, received: sum(period, 'received') / 100, count: period.length,
        shownSpent: sum(shown, 'expense') / 100, shownReceived: sum(shown, 'received') / 100, shownCount: shown.length,
        openingBalance: openingBalance / 100, closingBalance: closing / 100,
      },
      byCategory: Object.entries(byCat).map(([category, amount]) => ({ category, amount: amount / 100 })).sort((a, b) => b.amount - a.amount),
      byMonth: Object.values(months).sort((a, b) => a.month.localeCompare(b.month)).slice(-12)
        .map((m) => ({ ...m, spent: m.spent / 100, received: m.received / 100 })),
      byYear: Object.values(years).sort((a, b) => b.year.localeCompare(a.year)).map((y) => ({ ...y, spent: y.spent / 100, received: y.received / 100 })),
      periodMonths: Object.values(inMonths).sort((a, b) => a.month.localeCompare(b.month)).map((m) => ({ ...m, spent: m.spent / 100, received: m.received / 100 })),
      months: [...new Set(all.map((e) => e.date.slice(0, 7)))].sort().reverse(),
      statement: statementOut(monthStatement(all, from, to)),
      funds: funds(),
    });
  }));

  const receiptsOf = (id) => db.prepare(`SELECT r.id, r.expense_id, r.filename, r.mime, r.size, r.created_at, r.deleted_at, u.name AS user_name
    FROM expense_receipts r LEFT JOIN users u ON u.id = r.user_id WHERE r.expense_id = ? ORDER BY r.id`).all(id)
    .map((r) => ({ ...r, image: !!TYPES[extOf(r.filename)]?.image }));

  app.get('/api/expenses/:id(\\d+)', ...viewers, wrap((req, res) => {
    const e = loadExpense(req.params.id);
    const hist = db.prepare(`SELECT h.*, u.name AS user_name FROM expense_history h LEFT JOIN users u ON u.id = h.user_id
      WHERE h.expense_id = ? ORDER BY h.id DESC`).all(e.id).map((h) => ({ ...h, changes: JSON.parse(h.changes) }));
    const all = receiptsOf(e.id);
    res.json({ entry: { ...pub(e), fund_name: fundRow(e.fund_id)?.name }, history: hist, receipts: all.filter((r) => !r.deleted_at), removedReceipts: all.filter((r) => r.deleted_at) });
  }));

  app.post('/api/expenses', ...editors, wrap((req, res) => {
    const v = validateExpense(req.body);
    const f = fundRow(v.fund_id);
    if (!f) throw new HttpError(400, 'Choose a fund.', { errors: { fund_id: 'Choose a fund.' } });
    if (v.kind === 'received') v.category = 'other';
    const t = now();
    const id = tx(db, () => {
      const r = db.prepare(`INSERT INTO expenses (fund_id, kind, date, details, category, quantity, amount, vendor, method, note, source, created_by, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.fund_id, v.kind, v.date, v.details, v.category, v.quantity, v.amount, v.vendor, v.method, v.note, 'manual', req.user.id, t, t);
      const newId = Number(r.lastInsertRowid);
      history(newId, req.user.id, 'created', { ...v, amount: v.amount / 100 });
      return newId;
    });
    audit(req, 'expense.created', `expense:${id}`, { fund: f.name, kind: v.kind, amount: v.amount / 100, date: v.date });
    res.status(201).json({ entry: pub(loadExpense(id)) });
  }));

  app.patch('/api/expenses/:id(\\d+)', ...editors, wrap((req, res) => {
    const version = Number(req.body?.version);
    if (!Number.isInteger(version)) throw new HttpError(400, 'Missing version. Reload and try again.');
    const v = validateExpense(req.body, { partial: true });
    const result = tx(db, () => {
      const e = loadExpense(req.params.id);
      if (e.deleted_at) throw new HttpError(409, 'This entry was removed. Restore it first.');
      if (e.version !== version) throw new HttpError(409, 'Someone else changed this entry. Reload to see their change, then try again.', { current: pub(e) });
      if (v.fund_id !== undefined && !fundRow(v.fund_id)) throw new HttpError(400, 'Choose a fund.');
      if ((v.kind ?? e.kind) === 'received') v.category = 'other';
      const changes = {};
      for (const k of FIELDS) {
        if (v[k] === undefined || v[k] === e[k]) continue;
        changes[k] = k === 'amount' ? [e[k] / 100, v[k] / 100] : [e[k], v[k]];
      }
      if (!Object.keys(changes).length) return { e, changes };
      const sets = Object.keys(changes).map((k) => `${k} = ?`).join(', ');
      db.prepare(`UPDATE expenses SET ${sets}, version = version + 1, updated_at = ? WHERE id = ?`)
        .run(...Object.keys(changes).map((k) => v[k]), now(), e.id);
      history(e.id, req.user.id, 'updated', changes);
      return { e: loadExpense(e.id), changes };
    });
    if (Object.keys(result.changes).length) audit(req, 'expense.updated', `expense:${result.e.id}`, { changes: result.changes });
    res.json({ entry: pub(result.e) });
  }));

  app.delete('/api/expenses/:id(\\d+)', ...editors, wrap((req, res) => {
    const e = loadExpense(req.params.id);
    if (e.deleted_at) throw new HttpError(409, 'This entry was already removed.');
    tx(db, () => {
      db.prepare('UPDATE expenses SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?').run(now(), req.user.id, e.id);
      history(e.id, req.user.id, 'removed');
    });
    audit(req, 'expense.removed', `expense:${e.id}`, { details: e.details, amount: e.amount / 100, date: e.date });
    res.json({ ok: true });
  }));

  app.post('/api/expenses/:id(\\d+)/restore', ...editors, wrap((req, res) => {
    const e = loadExpense(req.params.id);
    if (!e.deleted_at) throw new HttpError(409, 'This entry is not removed.');
    tx(db, () => {
      db.prepare('UPDATE expenses SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE id = ?').run(e.id);
      history(e.id, req.user.id, 'restored');
    });
    audit(req, 'expense.restored', `expense:${e.id}`, { details: e.details });
    res.json({ entry: pub(loadExpense(e.id)) });
  }));

  // ---------- receipts ----------
  app.post('/api/expenses/:id(\\d+)/receipts', ...editors, wrap((req, res) => {
    const e = loadExpense(req.params.id);
    if (e.deleted_at) throw new HttpError(409, 'This entry was removed. Restore it first.');
    const file = checkUpload(req.body ?? {});
    const count = db.prepare('SELECT COUNT(*) AS n FROM expense_receipts WHERE expense_id = ? AND deleted_at IS NULL').get(e.id).n;
    if (count >= MAX_RECEIPTS) throw new HttpError(409, `An entry can have at most ${MAX_RECEIPTS} receipts.`);
    const key = `${crypto.randomUUID()}.${file.ext}`;
    const sha = crypto.createHash('sha256').update(file.bytes).digest('hex');
    const fd = fs.openSync(path.join(receiptDir, key), 'wx', 0o600);
    try { fs.writeSync(fd, file.bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    let id;
    try {
      id = tx(db, () => {
        const r = db.prepare('INSERT INTO expense_receipts (expense_id, user_id, filename, mime, size, storage_key, sha256, created_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(e.id, req.user.id, file.filename, file.mime, file.bytes.length, key, sha, now());
        history(e.id, req.user.id, 'receipt_added', { file: file.filename });
        return Number(r.lastInsertRowid);
      });
    } catch (err) { fs.rmSync(path.join(receiptDir, key), { force: true }); throw err; }
    audit(req, 'expense.receipt_added', `expense:${e.id}`, { id, filename: file.filename, size: file.bytes.length, sha256: sha });
    res.status(201).json({ receipt: receiptsOf(e.id).find((r) => r.id === id) });
  }));

  const loadReceipt = (id) => {
    const r = db.prepare('SELECT * FROM expense_receipts WHERE id = ?').get(Number(id));
    if (!r) throw new HttpError(404, 'Receipt not found.');
    return r;
  };
  app.get('/api/expense-receipts/:id(\\d+)', ...viewers, wrap((req, res) => {
    const r = loadReceipt(req.params.id);
    const p = path.join(receiptDir, r.storage_key);
    if (!fs.existsSync(p)) throw new HttpError(410, 'This file is missing from the server storage.');
    const inline = req.query.inline === '1' && (TYPES[extOf(r.filename)]?.image || r.mime === 'application/pdf');
    const ascii = r.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', r.mime);
    res.setHeader('Content-Length', r.size);
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(r.filename)}`);
    res.setHeader('Content-Security-Policy', inline && r.mime === 'application/pdf'
      ? "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'"
      : "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    fs.createReadStream(p).pipe(res);
  }));
  app.delete('/api/expense-receipts/:id(\\d+)', ...editors, wrap((req, res) => {
    const r = loadReceipt(req.params.id);
    if (r.deleted_at) throw new HttpError(409, 'This receipt was already removed.');
    tx(db, () => {
      db.prepare('UPDATE expense_receipts SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(now(), req.user.id, r.id);
      history(r.expense_id, req.user.id, 'receipt_removed', { file: r.filename });
    });
    audit(req, 'expense.receipt_removed', `expense:${r.expense_id}`, { id: r.id, filename: r.filename });
    res.json({ ok: true });
  }));
  app.post('/api/expense-receipts/:id(\\d+)/restore', ...editors, wrap((req, res) => {
    const r = loadReceipt(req.params.id);
    if (!r.deleted_at) throw new HttpError(409, 'This receipt is not removed.');
    tx(db, () => {
      db.prepare('UPDATE expense_receipts SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(r.id);
      history(r.expense_id, req.user.id, 'receipt_restored', { file: r.filename });
    });
    audit(req, 'expense.receipt_restored', `expense:${r.expense_id}`, { id: r.id, filename: r.filename });
    res.json({ receipt: receiptsOf(r.expense_id).find((x) => x.id === r.id) });
  }));

  // ---------- import ----------
  async function readUpload(body) {
    const filename = str(body?.filename, 200);
    const ext = extOf(filename);
    if (!['xlsx', 'xlsm', 'xls', 'ods', 'csv', 'tsv', 'txt', 'html', 'htm'].includes(ext)) throw new HttpError(400, 'Upload a spreadsheet: Excel (.xlsx or .xls), OpenDocument (.ods), CSV, TSV, a text table or an HTML table.');
    if (typeof body?.data !== 'string' || !body.data) throw new HttpError(400, 'The file is empty.');
    const buf = Buffer.from(body.data, 'base64');
    if (!buf.length) throw new HttpError(400, 'The file is empty.');
    if (buf.length > IMPORT_MAX_BYTES) throw new HttpError(413, 'The file is larger than 10 MB.');
    let sheets;
    try {
      const base = filename.replace(/\.[^.]+$/, '');
      const zipped = buf[0] === 0x50 && buf[1] === 0x4b;
      if (ext === 'xlsx' || ext === 'xlsm' || (ext === 'xls' && zipped)) sheets = await readXlsxSheets(buf);
      else if (ext === 'xls' && isOle(buf)) {
        try { sheets = readXlsSheets(buf); } catch (e) { throw new Error(/^This /.test(e.message) ? e.message : 'This .xls file could not be read. Open it in Excel and save it as .xlsx, then import it.'); }
      } else if (ext === 'ods') sheets = await readOdsSheets(buf);
      else {
        if (!looksLikeText(buf)) throw new Error(`This does not look like a ${ext === 'xls' ? 'readable Excel' : 'text table'} file.`);
        const text = decodeText(buf);
        if (/^\s*</.test(text)) sheets = readHtml(text).tables.map((rows, i) => ({ name: `${base} ${i + 1}`, rows }));
        else sheets = [{ name: base, rows: parseCsv(text, { maxRows: 6000 }) }];
      }
    } catch (err) { throw new HttpError(400, err.message || 'Could not read this file.'); }
    let book;
    try { book = readCashBook(sheets); } catch (err) { throw new HttpError(400, err.message); }
    if (!book.tables.length) {
      throw new HttpError(400, 'No expense table found. The first rows need headings like Date, Details, Expense, Cash Received (and Balance).');
    }
    return { filename, tables: book.tables };
  }
  const mappingOf = (tables, body) => {
    const given = Array.isArray(body?.mapping) ? body.mapping : null;
    return (i) => {
      if (!given) return suggestFund(tables[i].title);
      const m = given.find((x) => Number(x?.table) === i);
      if (!m || m.include === false) return '';
      return str(m.fund, 60);
    };
  };
  const existingFor = (names) => {
    const out = {};
    for (const n of names) {
      const f = db.prepare('SELECT id FROM cash_funds WHERE name = ? COLLATE NOCASE').get(n);
      if (!f) continue;
      out[n.toLowerCase()] = db.prepare('SELECT date, kind, amount, details FROM expenses WHERE fund_id = ? AND deleted_at IS NULL').all(f.id)
        .map((e) => ({ ...e, amount: e.amount / 100 }));
    }
    return out;
  };
  const planFor = (tables, body) => {
    const fundFor = mappingOf(tables, body);
    const names = [...new Set(tables.map((_, i) => fundFor(i)).filter(Boolean))];
    return { plan: planImport({ tables, fundFor, existing: existingFor(names) }), fundFor };
  };

  app.post('/api/expenses/import/preview', ...editors, awrap(async (req, res) => {
    const { filename, tables } = await readUpload(req.body);
    const { plan, fundFor } = planFor(tables, req.body);
    res.json({
      filename,
      funds: funds(),
      tables: tables.map((t, i) => {
        const p = plan.perTable.find((x) => x.index === i);
        return {
          index: i, sheet: t.sheet, title: t.title, firstDate: t.firstDate, lastDate: t.lastDate,
          fund: fundFor(i), suggestedFund: suggestFund(t.title),
          expenses: t.entries.filter((e) => e.kind === 'expense').length, received: t.entries.filter((e) => e.kind === 'received').length,
          totals: t.totals, balanceCheck: t.balanceCheck, skipped: t.skipped,
          newCount: p.add.length, duplicates: p.duplicates,
          sample: t.entries.slice(0, 6),
        };
      }),
      adjustments: plan.adjustments.map((a) => ({ fund: a.fund, ...a.entry })),
      addCount: plan.addCount, duplicateCount: plan.duplicateCount,
    });
  }));

  app.post('/api/expenses/import/commit', ...editors, awrap(async (req, res) => {
    const { filename, tables } = await readUpload(req.body);
    const result = tx(db, () => {
      // Plan inside the transaction so two imports at once cannot both add the same rows.
      const { plan } = planFor(tables, req.body);
      const t = now();
      const ins = db.prepare(`INSERT INTO expenses (fund_id, kind, date, details, category, quantity, amount, vendor, method, note, source, created_by, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const fundIds = {};
      const fundId = (name) => { fundIds[name.toLowerCase()] ??= ensureFund(name, req.user.id).id; return fundIds[name.toLowerCase()]; };
      let added = 0;
      const put = (fund, e, source) => {
        const method = PAYMENT_METHODS.includes(e.method) ? e.method : '';
        const note = [e.note, e.method && !method ? `Paid via: ${e.method}` : ''].filter(Boolean).join('\n');
        const r = ins.run(fundId(fund), e.kind, e.date, e.details, e.kind === 'received' ? 'other' : e.category, e.quantity ?? '', toMinor(e.amount),
          e.vendor ?? '', method, note, source.slice(0, 300), req.user.id, t, t);
        history(Number(r.lastInsertRowid), req.user.id, 'imported', { file: filename, source });
        added += 1;
      };
      for (const p of plan.perTable) {
        if (!p.fund) continue;
        const tb = tables[p.index];
        for (const e of p.add) put(p.fund, e, `${filename} · ${tb.sheet}${tb.title !== tb.sheet ? ` · ${tb.title}` : ''} · row ${e.row}`);
      }
      for (const a of plan.adjustments) put(a.fund, a.entry, `${filename} · opening balance · row ${a.entry.row}`);
      return { added, duplicates: plan.duplicateCount, adjustments: plan.adjustments.length };
    });
    audit(req, 'expense.imported', null, { file: filename, ...result });
    res.json({ ...result, funds: funds() });
  }));

  // ---------- export ----------
  app.get('/api/expenses/export', ...viewers, awrap(async (req, res) => {
    const format = req.query.format;
    if (!['csv', 'xlsx', 'pdf'].includes(format)) throw new HttpError(400, 'Choose CSV, Excel or PDF.');
    const fundIds = fundIdsOf(req.query);
    const from = dateOf(req.query.from, 'From');
    const to = dateOf(req.query.to, 'To');
    if (from && to && from > to) throw new HttpError(400, '"From" must be on or before "To".');
    const all = ledger(fundIds);
    const rows = all.filter((e) => (!from || e.date >= from) && (!to || e.date <= to));
    const label = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c.value, c.label]));
    const header = ['Date', 'Fund', 'Type', 'Details', 'Category', 'Quantity', 'Spent', 'Received', 'Balance', 'Vendor', 'Paid by', 'Note', 'Added by'];
    const data = rows.map((e) => [e.date, e.fund_name, e.kind === 'expense' ? 'Spent' : 'Received', e.details, e.kind === 'expense' ? label[e.category] ?? e.category : '',
      e.quantity, e.kind === 'expense' ? e.amount / 100 : '', e.kind === 'received' ? e.amount / 100 : '', e.balance / 100, e.vendor, e.method, e.note, e.created_by_name ?? '']);
    audit(req, 'export.expenses', null, { format, count: rows.length, from, to });
    const name = `opsly-expenses-${from ?? 'start'}-to-${to ?? new Date().toISOString().slice(0, 10)}`;
    if (format === 'pdf') {
      const fundRows = db.prepare(`SELECT id, name FROM cash_funds WHERE id IN (${fundIds.map(() => '?').join(',') || 'NULL'}) ORDER BY name`).all(...fundIds).map((f) => {
        const mine = all.filter((e) => e.fund_id === f.id);
        const before = mine.filter((e) => from && e.date < from).at(-1);
        const inRange = rows.filter((e) => e.fund_id === f.id);
        const opening = before?.balance ?? 0;
        const received = inRange.filter((e) => e.kind === 'received').reduce((a, e) => a + e.amount, 0);
        const spent = inRange.filter((e) => e.kind === 'expense').reduce((a, e) => a + e.amount, 0);
        return { name: f.name, opening, received, spent, closing: opening + received - spent };
      });
      const byCat = {};
      for (const e of rows) if (e.kind === 'expense') byCat[e.category] = (byCat[e.category] ?? 0) + e.amount;
      const categories = Object.entries(byCat).map(([k, amount]) => ({ label: label[k] ?? k, amount })).sort((a, b) => b.amount - a.amount);
      const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      const wholeMonth = from && to && from.slice(0, 7) === to.slice(0, 7) && from.endsWith('-01');
      const title = wholeMonth ? monthName(from.slice(0, 7)) : (from || to ? `${from ?? 'start'} to ${to ?? 'today'}` : 'All time');
      const pdf = await expensesPdf({ title, fundLabel: fundRows.length === 1 ? fundRows[0].name : 'All funds', rows, funds: fundRows, categories, categoryLabel: (c) => label[c] ?? c });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
      return res.send(pdf);
    }
    if (format === 'csv') {
      const cell = (v) => (typeof v === 'number' ? String(v) : csvCell(v));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return res.send(`\uFEFF${[header, ...data].map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`);
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    // Second sheet: opening and closing balance for every month of the export.
    const monthLabel = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const statement = statementOut(monthStatement(all, from, to)).map((r) => [monthLabel(r.month), r.opening, r.received, r.spent, r.closing, r.count]);
    res.send(await writeXlsxBook({ title: 'Expenses', sheets: [
      { name: 'Expenses', header, rows: data, widths: [12, 18, 10, 44, 22, 10, 12, 12, 12, 18, 12, 30, 16] },
      { name: 'Monthly balances', header: ['Month', 'Opening balance', 'Received', 'Spent', 'Closing balance', 'Entries'], rows: statement, widths: [18, 16, 14, 14, 16, 10] },
    ] }));
  }));
}
