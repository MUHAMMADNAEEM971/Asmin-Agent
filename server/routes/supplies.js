// Office supplies and stock: items with a quantity and a reorder level. Stock only changes through
// movements (received, issued, counted), which are kept forever, so the history always explains the
// number on the shelf. Admins and managers keep stock; everyone else has no access.
import { HttpError, csvCell } from '../tasks.js';
import { has, text, longText, money, fromMinor, date, oneOf, wholeNumber, likeArg } from '../fields.js';
import { writeXlsx } from '../xlsx.js';

const FIELDS = ['name', 'category', 'unit', 'reorder_level', 'location', 'vendor_id', 'notes'];

export function mountSupplies(app, { db, audit, wrap, requireAuth, tx, now }) {
  const deny = (req, res) => { audit(req, 'access.denied', req.originalUrl, { method: req.method }); res.status(403).json({ error: 'You do not have permission to do this.' }); };
  const handlers = [requireAuth, (req, res, next) => (['admin', 'manager'].includes(req.user.role) ? next() : deny(req, res))];
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const vendorOk = (id) => {
    if (id === null || id === undefined || id === '') return null;
    const v = db.prepare('SELECT id FROM vendors WHERE id = ? AND deleted_at IS NULL').get(Number(id));
    if (!v) throw new HttpError(400, 'Choose a vendor from the list.', { field: 'vendor_id' });
    return v.id;
  };
  function validate(b, partial) {
    const v = {};
    if (!partial || has(b, 'name')) { v.name = text(b.name, 100); if (!v.name) throw new HttpError(400, 'Enter the item name, e.g. "A4 paper".', { field: 'name' }); }
    for (const k of ['category', 'location']) if (has(b, k)) v[k] = text(b[k], 60);
    if (has(b, 'unit')) v.unit = text(b.unit, 20) || 'pcs';
    if (has(b, 'reorder_level')) v.reorder_level = wholeNumber(b.reorder_level === '' ? 0 : b.reorder_level, 'reorder_level');
    if (has(b, 'vendor_id')) v.vendor_id = vendorOk(b.vendor_id);
    if (has(b, 'notes')) v.notes = longText(b.notes, 1000);
    return v;
  }
  const LIST = `SELECT s.*, v.name AS vendor_name,
      (SELECT MAX(m.date) FROM supply_movements m WHERE m.supply_id = s.id AND m.kind = 'in') AS last_received
    FROM supplies s LEFT JOIN vendors v ON v.id = s.vendor_id`;
  function detail(id) {
    const s = db.prepare(`${LIST} WHERE s.id = ?`).get(Number(id));
    if (!s) throw new HttpError(404, 'Item not found.');
    return {
      item: { ...s, low: s.quantity <= s.reorder_level },
      movements: db.prepare(`SELECT m.*, u.name AS user_name, v.name AS vendor_name FROM supply_movements m LEFT JOIN users u ON u.id = m.user_id
        LEFT JOIN vendors v ON v.id = m.vendor_id WHERE m.supply_id = ? ORDER BY m.id DESC LIMIT 200`).all(s.id).map((m) => ({ ...m, unit_cost: fromMinor(m.unit_cost) })),
    };
  }
  function list(q = {}) {
    const where = [q.trash === '1' ? 's.deleted_at IS NOT NULL' : 's.deleted_at IS NULL'];
    const args = [];
    if (q.low === '1') where.push('s.quantity <= s.reorder_level');
    if (q.category) { where.push('s.category = ?'); args.push(q.category); }
    if (q.q) { where.push("(s.name LIKE ? ESCAPE '\\' OR s.category LIKE ? ESCAPE '\\' OR s.location LIKE ? ESCAPE '\\')"); const l = likeArg(q.q); args.push(l, l, l); }
    return db.prepare(`${LIST} WHERE ${where.join(' AND ')} ORDER BY (s.quantity <= s.reorder_level) DESC, s.name`).all(...args).map((s) => ({ ...s, low: s.quantity <= s.reorder_level }));
  }
  const move = (id, userId, m) => db.prepare(`INSERT INTO supply_movements (supply_id, kind, qty, quantity_after, date, unit_cost, vendor_id, issued_to, note, user_id, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, m.kind, m.qty, m.after, m.date, m.unit_cost ?? null, m.vendor_id ?? null, m.issued_to ?? '', m.note ?? '', userId, now());

  app.get('/api/supplies', ...handlers, wrap((req, res) => res.json({
    items: list(req.query),
    categories: db.prepare("SELECT DISTINCT category AS c FROM supplies WHERE category <> '' AND deleted_at IS NULL ORDER BY c COLLATE NOCASE").all().map((r) => r.c),
    low: db.prepare('SELECT COUNT(*) AS n FROM supplies WHERE deleted_at IS NULL AND quantity <= reorder_level').get().n,
  })));
  app.get('/api/supplies/:id(\\d+)', ...handlers, wrap((req, res) => res.json(detail(req.params.id))));
  app.post('/api/supplies', ...handlers, wrap((req, res) => {
    const b = req.body ?? {};
    const v = validate(b, false);
    const opening = wholeNumber(b.quantity === undefined || b.quantity === '' ? 0 : b.quantity, 'quantity');
    const id = tx(db, () => {
      if (db.prepare('SELECT 1 FROM supplies WHERE name = ? AND deleted_at IS NULL').get(v.name)) throw new HttpError(409, `${v.name} is already on the list. Add stock to it instead.`, { field: 'name' });
      const row = { category: '', unit: 'pcs', reorder_level: 0, location: '', vendor_id: null, notes: '', ...v };
      const t = now();
      const r = db.prepare(`INSERT INTO supplies (${FIELDS.join(',')}, quantity, created_by, created_at, updated_at) VALUES (${FIELDS.map(() => '?').join(',')}, ?, ?, ?, ?)`)
        .run(...FIELDS.map((k) => row[k]), opening, req.user.id, t, t);
      const newId = Number(r.lastInsertRowid);
      if (opening) move(newId, req.user.id, { kind: 'adjust', qty: opening, after: opening, date: today(), note: 'Opening stock' });
      return newId;
    });
    audit(req, 'supply.created', `supply:${id}`, { name: v.name, quantity: opening });
    res.status(201).json(detail(id));
  }));
  app.patch('/api/supplies/:id(\\d+)', ...handlers, wrap((req, res) => {
    const b = req.body ?? {};
    if (!Number.isInteger(b.version)) throw new HttpError(400, 'Missing version.');
    if (has(b, 'quantity')) throw new HttpError(400, 'Change stock with Received, Issued or Count, so the history stays right.', { field: 'quantity' });
    const v = validate(b, true);
    const cur = tx(db, () => {
      const c = db.prepare('SELECT * FROM supplies WHERE id = ?').get(Number(req.params.id));
      if (!c || c.deleted_at) throw new HttpError(404, 'Item not found.');
      if (c.version !== b.version) throw new HttpError(409, 'Someone else changed this item. Reload to see their changes.');
      if (v.name && db.prepare('SELECT 1 FROM supplies WHERE name = ? AND deleted_at IS NULL AND id <> ?').get(v.name, c.id)) throw new HttpError(409, `${v.name} is already on the list.`, { field: 'name' });
      const keys = Object.keys(v);
      if (keys.length) db.prepare(`UPDATE supplies SET ${keys.map((k) => `${k} = ?`).join(', ')}, version = version + 1, updated_at = ? WHERE id = ?`).run(...keys.map((k) => v[k]), now(), c.id);
      return c;
    });
    audit(req, 'supply.updated', `supply:${cur.id}`, { fields: Object.keys(v) });
    res.json(detail(cur.id));
  }));
  // Stock in (received/purchased), out (issued to someone), or a count (set the real number).
  app.post('/api/supplies/:id(\\d+)/movements', ...handlers, wrap((req, res) => {
    const b = req.body ?? {};
    const kind = oneOf(b.kind, ['in', 'out', 'adjust'], 'kind', 'Choose Received, Issued or Count.');
    const out = tx(db, () => {
      const s = db.prepare('SELECT * FROM supplies WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
      if (!s) throw new HttpError(404, 'Item not found.');
      const d = date(b.date, 'date') ?? today();
      let qty; let after;
      if (kind === 'adjust') {
        after = wholeNumber(b.count, 'count');
        qty = after - s.quantity;
        if (!qty) throw new HttpError(400, `The count is the same as the stock (${s.quantity}). Nothing to change.`, { field: 'count' });
        if (!text(b.note, 300)) throw new HttpError(400, 'Say why the count is different, e.g. "monthly count" or "damaged".', { field: 'note' });
      } else {
        qty = wholeNumber(b.qty, 'qty', { min: 1 });
        if (kind === 'out' && qty > s.quantity) throw new HttpError(409, `Only ${s.quantity} ${s.unit} in stock.`, { field: 'qty' });
        after = kind === 'in' ? s.quantity + qty : s.quantity - qty;
        if (kind === 'out') qty = -qty;
      }
      if (kind === 'out' && !text(b.issued_to, 100)) throw new HttpError(400, 'Who is it for? A person or department.', { field: 'issued_to' });
      move(s.id, req.user.id, {
        kind, qty, after, date: d, note: text(b.note, 300), issued_to: text(b.issued_to, 100),
        unit_cost: kind === 'in' ? money(b.unit_cost, 'unit_cost') : null, vendor_id: kind === 'in' ? vendorOk(b.vendor_id) : null,
      });
      db.prepare('UPDATE supplies SET quantity = ?, version = version + 1, updated_at = ? WHERE id = ?').run(after, now(), s.id);
      return { s, qty, after };
    });
    audit(req, 'supply.stock_changed', `supply:${out.s.id}`, { kind, qty: out.qty, after: out.after });
    res.status(201).json(detail(out.s.id));
  }));
  app.delete('/api/supplies/:id(\\d+)', ...handlers, wrap((req, res) => {
    const s = db.prepare('SELECT * FROM supplies WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
    if (!s) throw new HttpError(404, 'Item not found.');
    db.prepare('UPDATE supplies SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?').run(now(), req.user.id, s.id);
    audit(req, 'supply.deleted', `supply:${s.id}`, { name: s.name });
    res.json({ ok: true });
  }));
  app.post('/api/supplies/:id(\\d+)/restore', ...handlers, wrap((req, res) => {
    const s = db.prepare('SELECT * FROM supplies WHERE id = ? AND deleted_at IS NOT NULL').get(Number(req.params.id));
    if (!s) throw new HttpError(404, 'Item not found.');
    if (db.prepare('SELECT 1 FROM supplies WHERE name = ? AND deleted_at IS NULL').get(s.name)) throw new HttpError(409, `Another item is now called ${s.name}.`);
    db.prepare('UPDATE supplies SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE id = ?').run(s.id);
    audit(req, 'supply.restored', `supply:${s.id}`);
    res.json(detail(s.id));
  }));
  app.get('/api/supplies/export', ...handlers, wrap(async (req, res) => {
    const rows = list(req.query);
    const header = ['Item', 'Category', 'In stock', 'Unit', 'Reorder at', 'Needs reorder', 'Location', 'Vendor', 'Last received'];
    const data = rows.map((s) => [s.name, s.category, s.quantity, s.unit, s.reorder_level, s.low ? 'yes' : '', s.location, s.vendor_name ?? '', s.last_received ?? '']);
    const name = `opsly-supplies-${today()}`;
    audit(req, 'supply.exported', null, { count: rows.length });
    if (req.query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return res.send(`\ufeff${[header, ...data].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`);
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(await writeXlsx({ sheetName: 'Supplies', header, rows: data, widths: [28, 16, 10, 8, 10, 12, 16, 20, 14] }));
  }));
}
