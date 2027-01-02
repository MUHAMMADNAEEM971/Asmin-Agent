// Utility and office bills (electricity, gas, water, internet, phone, rent...): amount, due date and
// whether it is paid. Bills are money, so they follow the Expenses access rule: "Can view" sees them,
// "Can edit" adds and pays them. Overdue and due-soon bills show on the dashboard.
import { HttpError, csvCell } from '../tasks.js';
import { BILL_KINDS } from '../db.js';
import { expenseAccess } from '../access.js';
import { has, text, longText, money, fromMinor, date, oneOf } from '../fields.js';
import { writeXlsx } from '../xlsx.js';

export const BILL_KIND_LABEL = { electricity: 'Electricity', gas: 'Gas', water: 'Water', internet: 'Internet', phone: 'Phone', rent: 'Rent', maintenance: 'Building maintenance', other: 'Other' };
const FIELDS = ['kind', 'vendor_id', 'account_no', 'period', 'amount', 'due_date', 'notes'];

export function mountBills(app, { db, audit, wrap, requireAuth, tx, now }) {
  const need = (level) => (req, res, next) => {
    const a = expenseAccess(req.user);
    if (a === 'edit' || (level === 'view' && a === 'view')) return next();
    audit(req, 'access.denied', req.originalUrl, { method: req.method });
    res.status(403).json({ error: a === 'view' ? 'You can view bills but not change them.' : 'You do not have permission to do this.' });
  };
  const viewers = [requireAuth, need('view')];
  const editors = [requireAuth, need('edit')];
  const today = (q) => (q?.today && /^\d{4}-\d{2}-\d{2}$/.test(q.today) ? q.today : new Date(now()).toISOString().slice(0, 10));
  const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const vendorOk = (id) => {
    if (id === null || id === undefined || id === '') return null;
    const v = db.prepare('SELECT id FROM vendors WHERE id = ? AND deleted_at IS NULL').get(Number(id));
    if (!v) throw new HttpError(400, 'Choose a vendor from the list.', { field: 'vendor_id' });
    return v.id;
  };
  function validate(b, partial) {
    const v = {};
    if (!partial || has(b, 'kind')) v.kind = oneOf(b.kind, BILL_KINDS, 'kind', 'Choose the type of bill.');
    if (!partial || has(b, 'amount')) v.amount = money(b.amount, 'amount', { required: true, positive: true });
    if (!partial || has(b, 'due_date')) v.due_date = date(b.due_date, 'due_date', { required: true });
    if (has(b, 'vendor_id')) v.vendor_id = vendorOk(b.vendor_id);
    if (has(b, 'account_no')) v.account_no = text(b.account_no, 60);
    if (has(b, 'period')) {
      v.period = text(b.period, 7);
      if (v.period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(v.period)) throw new HttpError(400, 'Choose the month the bill is for.', { field: 'period' });
    }
    if (has(b, 'notes')) v.notes = longText(b.notes, 1000);
    return v;
  }
  const LIST = `SELECT b.*, v.name AS vendor_name, (SELECT COUNT(*) FROM bill_files f WHERE f.bill_id = b.id AND f.deleted_at IS NULL) AS files
    FROM bills b LEFT JOIN vendors v ON v.id = b.vendor_id`;
  const pub = (b, t) => b && ({ ...b, amount: fromMinor(b.amount), overdue: b.status === 'unpaid' && b.due_date < t });
  const one = (id, t) => {
    const b = db.prepare(`${LIST} WHERE b.id = ?`).get(Number(id));
    if (!b) throw new HttpError(404, 'Bill not found.');
    return pub(b, t);
  };
  function list(q) {
    const t = today(q);
    const where = [q.trash === '1' ? 'b.deleted_at IS NOT NULL' : 'b.deleted_at IS NULL'];
    const args = [];
    if (q.status === 'unpaid' || q.status === 'paid') { where.push('b.status = ?'); args.push(q.status); }
    else if (q.status === 'overdue') { where.push("b.status = 'unpaid' AND b.due_date < ?"); args.push(t); }
    else if (q.status === 'due_soon') { where.push("b.status = 'unpaid' AND b.due_date >= ? AND b.due_date <= ?"); args.push(t, addDays(t, 7)); }
    else if (q.status) throw new HttpError(400, 'Unknown status filter.');
    if (q.kind) { oneOf(q.kind, BILL_KINDS, 'kind', 'Unknown bill type.'); where.push('b.kind = ?'); args.push(q.kind); }
    if (q.year && /^\d{4}$/.test(q.year)) { where.push('b.due_date LIKE ?'); args.push(`${q.year}-%`); }
    return db.prepare(`${LIST} WHERE ${where.join(' AND ')} ORDER BY (b.status = 'paid'), CASE WHEN b.status = 'paid' THEN b.paid_on END DESC, b.due_date, b.id`).all(...args).map((b) => pub(b, t));
  }

  app.get('/api/bills', ...viewers, wrap((req, res) => {
    const t = today(req.query);
    const sum = (sql, ...a) => (db.prepare(sql).get(...a).v ?? 0) / 100;
    const month = t.slice(0, 7);
    res.json({
      bills: list(req.query),
      totals: {
        unpaid: sum("SELECT SUM(amount) v FROM bills WHERE deleted_at IS NULL AND status = 'unpaid'"),
        overdue: sum("SELECT SUM(amount) v FROM bills WHERE deleted_at IS NULL AND status = 'unpaid' AND due_date < ?", t),
        overdueCount: db.prepare("SELECT COUNT(*) n FROM bills WHERE deleted_at IS NULL AND status = 'unpaid' AND due_date < ?").get(t).n,
        dueSoonCount: db.prepare("SELECT COUNT(*) n FROM bills WHERE deleted_at IS NULL AND status = 'unpaid' AND due_date >= ? AND due_date <= ?").get(t, addDays(t, 7)).n,
        paidThisMonth: sum("SELECT SUM(amount) v FROM bills WHERE deleted_at IS NULL AND status = 'paid' AND paid_on LIKE ?", `${month}-%`),
      },
      canEdit: expenseAccess(req.user) === 'edit',
    });
  }));
  app.post('/api/bills', ...editors, wrap((req, res) => {
    const v = validate(req.body ?? {}, false);
    const row = { vendor_id: null, account_no: '', period: '', notes: '', ...v };
    const t = now();
    const r = db.prepare(`INSERT INTO bills (${FIELDS.join(',')}, created_by, created_at, updated_at) VALUES (${FIELDS.map(() => '?').join(',')}, ?, ?, ?)`)
      .run(...FIELDS.map((k) => row[k]), req.user.id, t, t);
    audit(req, 'bill.created', `bill:${r.lastInsertRowid}`, { kind: v.kind, amount: v.amount / 100, due: v.due_date });
    res.status(201).json(one(r.lastInsertRowid, today(req.query)));
  }));
  app.patch('/api/bills/:id(\\d+)', ...editors, wrap((req, res) => {
    const b = req.body ?? {};
    if (!Number.isInteger(b.version)) throw new HttpError(400, 'Missing version.');
    const v = validate(b, true);
    const cur = tx(db, () => {
      const c = db.prepare('SELECT * FROM bills WHERE id = ?').get(Number(req.params.id));
      if (!c || c.deleted_at) throw new HttpError(404, 'Bill not found.');
      if (c.version !== b.version) throw new HttpError(409, 'Someone else changed this bill. Reload to see their changes.');
      const keys = Object.keys(v);
      if (keys.length) db.prepare(`UPDATE bills SET ${keys.map((k) => `${k} = ?`).join(', ')}, version = version + 1, updated_at = ? WHERE id = ?`).run(...keys.map((k) => v[k]), now(), c.id);
      return c;
    });
    audit(req, 'bill.updated', `bill:${cur.id}`, { fields: Object.keys(v) });
    res.json(one(cur.id, today(req.query)));
  }));
  app.post('/api/bills/:id(\\d+)/pay', ...editors, wrap((req, res) => {
    const b = req.body ?? {};
    const cur = tx(db, () => {
      const c = db.prepare('SELECT * FROM bills WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
      if (!c) throw new HttpError(404, 'Bill not found.');
      if (c.status === 'paid') throw new HttpError(409, `Already marked paid on ${c.paid_on}.`);
      const on = date(b.paid_on, 'paid_on') ?? today(req.query);
      db.prepare("UPDATE bills SET status = 'paid', paid_on = ?, method = ?, reference = ?, version = version + 1, updated_at = ? WHERE id = ?")
        .run(on, text(b.method, 40), text(b.reference, 60), now(), c.id);
      return c;
    });
    audit(req, 'bill.paid', `bill:${cur.id}`, { amount: cur.amount / 100 });
    res.json(one(cur.id, today(req.query)));
  }));
  app.post('/api/bills/:id(\\d+)/unpay', ...editors, wrap((req, res) => {
    const c = db.prepare("SELECT * FROM bills WHERE id = ? AND deleted_at IS NULL AND status = 'paid'").get(Number(req.params.id));
    if (!c) throw new HttpError(409, 'This bill is not marked paid.');
    db.prepare("UPDATE bills SET status = 'unpaid', paid_on = NULL, version = version + 1, updated_at = ? WHERE id = ?").run(now(), c.id);
    audit(req, 'bill.unpaid', `bill:${c.id}`, { was_paid_on: c.paid_on });
    res.json(one(c.id, today(req.query)));
  }));
  app.delete('/api/bills/:id(\\d+)', ...editors, wrap((req, res) => {
    const c = db.prepare('SELECT * FROM bills WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
    if (!c) throw new HttpError(404, 'Bill not found.');
    db.prepare('UPDATE bills SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?').run(now(), req.user.id, c.id);
    audit(req, 'bill.deleted', `bill:${c.id}`, { kind: c.kind, amount: c.amount / 100 });
    res.json({ ok: true });
  }));
  app.post('/api/bills/:id(\\d+)/restore', ...editors, wrap((req, res) => {
    const c = db.prepare('SELECT * FROM bills WHERE id = ? AND deleted_at IS NOT NULL').get(Number(req.params.id));
    if (!c) throw new HttpError(404, 'Bill not found.');
    db.prepare('UPDATE bills SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE id = ?').run(c.id);
    audit(req, 'bill.restored', `bill:${c.id}`);
    res.json(one(c.id, today(req.query)));
  }));
  app.get('/api/bills/export', ...viewers, wrap(async (req, res) => {
    const rows = list(req.query);
    const header = ['Type', 'Vendor', 'Account no.', 'Month', 'Amount (Rs)', 'Due', 'Status', 'Paid on', 'Method', 'Reference', 'Notes'];
    const data = rows.map((b) => [BILL_KIND_LABEL[b.kind], b.vendor_name ?? '', b.account_no, b.period, b.amount, b.due_date, b.status === 'paid' ? 'Paid' : b.overdue ? 'Overdue' : 'Unpaid', b.paid_on ?? '', b.method, b.reference, b.notes]);
    const name = `opsly-bills-${today(req.query)}`;
    audit(req, 'bill.exported', null, { count: rows.length });
    if (req.query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return res.send(`\ufeff${[header, ...data].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`);
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(await writeXlsx({ sheetName: 'Bills', header, rows: data, widths: [16, 22, 16, 10, 12, 12, 10, 12, 14, 16, 30] }));
  }));
}
