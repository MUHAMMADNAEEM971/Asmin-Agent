// IT assets and equipment: laptops, desktops, monitors, keyboards, mice, printers, phones,
// accessories, furniture... Each has a unique asset ID (and serial number when it has one), purchase
// and warranty details, condition and status. Handover, return and transfer between employees are
// recorded in asset_assignments (kept forever); repairs and services in asset_maintenance; every
// change in asset_history (append-only) and the audit log.
// Who: admins add/edit/remove; admins and managers hand over, take back, transfer and log repairs;
// everyone sees the equipment they hold (GET /api/me/employee).
import { HttpError, isValidDate, csvCell } from '../tasks.js';
import { ASSET_STATUSES, ASSET_CONDITIONS } from '../db.js';
import { writeXlsx } from '../xlsx.js';
import { tablePdf } from '../tablePdf.js';
import { fmtRs } from '../expensePdf.js';

export const ASSET_CATEGORIES = [
  { value: 'laptop', label: 'Laptop', prefix: 'LAP' },
  { value: 'desktop', label: 'Desktop PC', prefix: 'DSK' },
  { value: 'monitor', label: 'Monitor', prefix: 'MON' },
  { value: 'keyboard', label: 'Keyboard', prefix: 'KBD' },
  { value: 'mouse', label: 'Mouse', prefix: 'MOU' },
  { value: 'printer', label: 'Printer / scanner', prefix: 'PRN' },
  { value: 'phone', label: 'Mobile phone', prefix: 'PHN' },
  { value: 'tablet', label: 'Tablet', prefix: 'TAB' },
  { value: 'network', label: 'Network equipment', prefix: 'NET' },
  { value: 'accessory', label: 'Accessory (headset, dock, cable…)', prefix: 'ACC' },
  { value: 'furniture', label: 'Furniture', prefix: 'FUR' },
  { value: 'other', label: 'Other equipment', prefix: 'OTH' },
];
const CAT = Object.fromEntries(ASSET_CATEGORIES.map((c) => [c.value, c]));
export const STATUS_LABEL = { available: 'Available', assigned: 'Assigned', repair: 'Under repair', damaged: 'Damaged', retired: 'Retired' };
export const CONDITION_LABEL = { new: 'New', good: 'Good', fair: 'Fair', poor: 'Poor', damaged: 'Damaged' };
const MAINT_KINDS = ['repair', 'service', 'upgrade', 'inspection'];
const FIELDS = ['asset_tag', 'name', 'category', 'brand', 'model', 'serial_number', 'purchase_date', 'purchase_price', 'vendor', 'invoice_no', 'warranty_until', 'condition', 'location', 'notes'];
const MAX_PRICE = 1e10; // Rs 100 million in paisa

const str = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : v === null || v === undefined ? '' : String(v).trim().slice(0, max));
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const money = (v, field) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[, ]/g, ''));
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, 'Enter an amount like 85000.', { field });
  const minor = Math.round(n * 100);
  if (minor > MAX_PRICE) throw new HttpError(400, 'That amount is too large.', { field });
  return minor;
};
const dateOrNull = (v, field) => {
  if (v === null || v === undefined || v === '') return null;
  if (!isValidDate(v)) throw new HttpError(400, 'Use a date like 2026-03-01.', { field });
  return v;
};

export function validateAsset(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) {
    out.name = str(body.name, 120);
    if (!out.name) throw new HttpError(400, 'Give the asset a name, e.g. "Dell Latitude 5440".', { field: 'name' });
  }
  if (!partial || has('category')) {
    if (!CAT[body.category]) throw new HttpError(400, 'Choose a category.', { field: 'category' });
    out.category = body.category;
  }
  if (has('asset_tag')) {
    out.asset_tag = str(body.asset_tag, 40).toUpperCase();
    if (out.asset_tag && !/^[A-Z0-9][A-Z0-9._/-]*$/.test(out.asset_tag)) throw new HttpError(400, 'Asset ID can use letters, numbers, dash, dot and slash.', { field: 'asset_tag' });
  }
  if (has('serial_number')) out.serial_number = str(body.serial_number, 80);
  for (const k of ['brand', 'model', 'vendor', 'location']) if (has(k)) out[k] = str(body[k], 80);
  if (has('invoice_no')) out.invoice_no = str(body.invoice_no, 60);
  if (has('notes')) out.notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 2000) : '';
  for (const k of ['purchase_date', 'warranty_until']) if (has(k)) out[k] = dateOrNull(body[k], k);
  if (out.purchase_date && out.warranty_until && out.warranty_until < out.purchase_date) throw new HttpError(400, 'The warranty ends before the purchase date.', { field: 'warranty_until' });
  if (has('purchase_price')) out.purchase_price = money(body.purchase_price, 'purchase_price');
  if (has('condition')) {
    if (!ASSET_CONDITIONS.includes(body.condition)) throw new HttpError(400, 'Unknown condition.', { field: 'condition' });
    out.condition = body.condition;
  }
  return out;
}

export function mountAssets(app, { db, audit, wrap, requireAuth, tx, now }) {
  const isAdmin = (u) => u.role === 'admin';
  const canHandle = (u) => u.role === 'admin' || u.role === 'manager';
  const deny = (req, res) => {
    audit(req, 'access.denied', req.originalUrl, { method: req.method });
    res.status(403).json({ error: 'You do not have permission to do this.' });
  };
  const admins = [requireAuth, (req, res, next) => (isAdmin(req.user) ? next() : deny(req, res))];
  const handlers = [requireAuth, (req, res, next) => (canHandle(req.user) ? next() : deny(req, res))];
  const today = (q) => (isValidDate(q?.today) ? q.today : new Date(now()).toISOString().slice(0, 10));

  const history = (id, userId, action, changes = {}) => db.prepare(
    'INSERT INTO asset_history (asset_id, user_id, action, changes, created_at) VALUES (?,?,?,?,?)',
  ).run(id, userId, action, JSON.stringify(changes), now());
  const load = (id) => {
    const a = db.prepare('SELECT * FROM assets WHERE id = ?').get(Number(id));
    if (!a) throw new HttpError(404, 'Asset not found.');
    return a;
  };
  const live = (id) => {
    const a = load(id);
    if (a.deleted_at) throw new HttpError(409, 'This asset was removed. Restore it first.');
    return a;
  };
  const employee = (id) => {
    const e = db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(id));
    if (!e || e.deleted_at) throw new HttpError(400, 'Choose an employee.', { field: 'employee_id' });
    if (['resigned', 'terminated'].includes(e.status)) throw new HttpError(409, `${e.name} has left the company. Assets cannot be handed to them.`, { field: 'employee_id' });
    return e;
  };
  const nextTag = (category) => {
    const prefix = CAT[category]?.prefix ?? 'AST';
    const rows = db.prepare('SELECT asset_tag FROM assets WHERE asset_tag LIKE ?').all(`${prefix}-%`);
    const max = rows.reduce((m, r) => Math.max(m, Number(r.asset_tag.slice(prefix.length + 1)) || 0), 0);
    return `${prefix}-${String(max + 1).padStart(4, '0')}`;
  };
  const tagTaken = (tag, selfId = null) => db.prepare('SELECT id FROM assets WHERE asset_tag = ? AND id IS NOT ?').get(tag, selfId);
  const serialTaken = (serial, selfId = null) => serial && db.prepare('SELECT id, asset_tag FROM assets WHERE serial_number = ? COLLATE NOCASE AND deleted_at IS NULL AND id IS NOT ?').get(serial, selfId);
  const pub = (a) => a && ({ ...a, purchase_price: a.purchase_price === null ? null : a.purchase_price / 100 });
  const dayOf = (v, field) => {
    if (v === undefined || v === null || v === '') return new Date(now()).toISOString().slice(0, 10);
    if (!isValidDate(v)) throw new HttpError(400, 'Use a date like 2026-03-01.', { field });
    return v;
  };
  const condOf = (v) => {
    if (v === undefined || v === null || v === '') return null;
    if (!ASSET_CONDITIONS.includes(v)) throw new HttpError(400, 'Unknown condition.', { field: 'condition' });
    return v;
  };

  const LIST_SQL = `SELECT a.*, e.name AS employee_name, e.emp_code, e.department AS employee_department,
      (SELECT g.assigned_on FROM asset_assignments g WHERE g.asset_id = a.id AND g.returned_on IS NULL) AS assigned_on,
      (SELECT COUNT(*) FROM asset_maintenance m WHERE m.asset_id = a.id AND m.closed_on IS NULL) AS open_repairs
    FROM assets a LEFT JOIN employees e ON e.id = a.employee_id`;
  function list(q = {}) {
    const where = ['a.deleted_at IS NULL'];
    const args = [];
    if (q.trash === '1') where[0] = 'a.deleted_at IS NOT NULL';
    if (q.status === 'in_use') where.push("a.status <> 'retired'");
    else if (q.status) { if (!ASSET_STATUSES.includes(q.status)) throw new HttpError(400, 'Unknown status filter.'); where.push('a.status = ?'); args.push(q.status); }
    if (q.category) { if (!CAT[q.category]) throw new HttpError(400, 'Unknown category.'); where.push('a.category = ?'); args.push(q.category); }
    if (q.employee) { where.push('a.employee_id = ?'); args.push(Number(q.employee)); }
    if (q.condition) { if (!ASSET_CONDITIONS.includes(q.condition)) throw new HttpError(400, 'Unknown condition.'); where.push('a.condition = ?'); args.push(q.condition); }
    const t = today(q);
    if (q.warranty === 'expiring') { where.push("a.warranty_until >= ? AND a.warranty_until <= ? AND a.status <> 'retired'"); args.push(t, addDays(t, Number(q.days) > 0 ? Math.min(Number(q.days), 365) : 30)); }
    else if (q.warranty === 'expired') { where.push("a.warranty_until < ? AND a.status <> 'retired'"); args.push(t); }
    else if (q.warranty === 'none') where.push('a.warranty_until IS NULL');
    if (q.q) {
      const like = `%${String(q.q).trim().slice(0, 80).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(a.asset_tag LIKE ? ESCAPE '\\' OR a.name LIKE ? ESCAPE '\\' OR a.brand LIKE ? ESCAPE '\\' OR a.model LIKE ? ESCAPE '\\' OR a.serial_number LIKE ? ESCAPE '\\' OR e.name LIKE ? ESCAPE '\\' OR a.location LIKE ? ESCAPE '\\')");
      args.push(like, like, like, like, like, like, like);
    }
    const order = { tag: 'a.asset_tag', name: 'a.name COLLATE NOCASE', warranty: 'a.warranty_until IS NULL, a.warranty_until', purchased: 'a.purchase_date DESC', employee: 'e.name IS NULL, e.name COLLATE NOCASE, a.asset_tag' }[q.sort] ?? 'a.asset_tag';
    return db.prepare(`${LIST_SQL} WHERE ${where.join(' AND ')} ORDER BY ${order}`).all(...args).map(pub);
  }
  function detail(id) {
    const a = db.prepare(`${LIST_SQL} WHERE a.id = ?`).get(Number(id));
    if (!a) throw new HttpError(404, 'Asset not found.');
    return {
      asset: pub(a),
      assignments: db.prepare(`SELECT g.*, e.name AS employee_name, e.emp_code, ub.name AS assigned_by_name, ur.name AS returned_by_name
        FROM asset_assignments g JOIN employees e ON e.id = g.employee_id
        LEFT JOIN users ub ON ub.id = g.assigned_by LEFT JOIN users ur ON ur.id = g.returned_by
        WHERE g.asset_id = ? ORDER BY g.assigned_on DESC, g.id DESC`).all(a.id),
      maintenance: db.prepare(`SELECT m.*, u.name AS created_by_name FROM asset_maintenance m LEFT JOIN users u ON u.id = m.created_by
        WHERE m.asset_id = ? ORDER BY m.opened_on DESC, m.id DESC`).all(a.id).map((m) => ({ ...m, cost: m.cost === null ? null : m.cost / 100 })),
      history: db.prepare('SELECT h.*, u.name AS user_name FROM asset_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.asset_id = ? ORDER BY h.id DESC LIMIT 200').all(a.id)
        .map((h) => ({ ...h, changes: JSON.parse(h.changes) })),
    };
  }
  function summary(q = {}) {
    const t = today(q);
    const one = (sql, ...a) => db.prepare(sql).get(...a);
    const byStatus = Object.fromEntries(ASSET_STATUSES.map((s) => [s, 0]));
    for (const r of db.prepare('SELECT status, COUNT(*) AS n FROM assets WHERE deleted_at IS NULL GROUP BY status').all()) byStatus[r.status] = r.n;
    return {
      total: Object.values(byStatus).reduce((x, y) => x + y, 0),
      byStatus,
      byCategory: db.prepare("SELECT category, COUNT(*) AS n, SUM(status = 'assigned') AS assigned FROM assets WHERE deleted_at IS NULL GROUP BY category ORDER BY n DESC").all()
        .map((r) => ({ ...r, label: CAT[r.category]?.label ?? r.category })),
      warrantyExpiring: one("SELECT COUNT(*) AS n FROM assets WHERE deleted_at IS NULL AND status <> 'retired' AND warranty_until >= ? AND warranty_until <= ?", t, addDays(t, 30)).n,
      warrantyExpired: one("SELECT COUNT(*) AS n FROM assets WHERE deleted_at IS NULL AND status <> 'retired' AND warranty_until < ?", t).n,
      openRepairs: one('SELECT COUNT(*) AS n FROM asset_maintenance m JOIN assets a ON a.id = m.asset_id WHERE m.closed_on IS NULL AND a.deleted_at IS NULL').n,
      value: (one("SELECT COALESCE(SUM(purchase_price), 0) AS v FROM assets WHERE deleted_at IS NULL AND status <> 'retired'").v) / 100,
      holders: one("SELECT COUNT(DISTINCT employee_id) AS n FROM assets WHERE deleted_at IS NULL AND status = 'assigned'").n,
    };
  }

  app.get('/api/assets/meta', ...handlers, wrap((req, res) => {
    res.json({
      categories: ASSET_CATEGORIES.map(({ value, label }) => ({ value, label, next: nextTag(value) })),
      statuses: ASSET_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })),
      conditions: ASSET_CONDITIONS.map((s) => ({ value: s, label: CONDITION_LABEL[s] })),
      maintenanceKinds: MAINT_KINDS,
      employees: db.prepare("SELECT id, emp_code, name, department FROM employees WHERE deleted_at IS NULL AND status NOT IN ('resigned','terminated') ORDER BY name COLLATE NOCASE").all(),
      brands: db.prepare("SELECT DISTINCT brand AS b FROM assets WHERE brand <> '' ORDER BY b COLLATE NOCASE").all().map((r) => r.b),
      vendors: db.prepare("SELECT DISTINCT vendor AS v FROM assets WHERE vendor <> '' ORDER BY v COLLATE NOCASE").all().map((r) => r.v),
      locations: db.prepare("SELECT DISTINCT location AS l FROM assets WHERE location <> '' ORDER BY l COLLATE NOCASE").all().map((r) => r.l),
    });
  }));
  app.get('/api/assets/summary', ...handlers, wrap((req, res) => res.json(summary(req.query))));
  app.get('/api/assets', ...handlers, wrap((req, res) => res.json(list(req.query))));
  app.get('/api/assets/:id(\\d+)', requireAuth, wrap((req, res) => {
    const a = load(req.params.id);
    if (!canHandle(req.user)) {
      const mine = a.employee_id && db.prepare('SELECT 1 FROM employees WHERE id = ? AND user_id = ?').get(a.employee_id, req.user.id);
      if (!mine) return deny(req, res);
    }
    res.json(detail(a.id));
  }));

  app.post('/api/assets', ...admins, wrap((req, res) => {
    const v = validateAsset(req.body ?? {});
    const id = tx(db, () => {
      const tag = v.asset_tag || nextTag(v.category);
      if (tagTaken(tag)) throw new HttpError(409, `Asset ID ${tag} is already used.`, { field: 'asset_tag' });
      const dup = serialTaken(v.serial_number);
      if (dup) throw new HttpError(409, `Serial number ${v.serial_number} is already recorded on ${dup.asset_tag}.`, { field: 'serial_number' });
      const row = { brand: '', model: '', serial_number: '', vendor: '', invoice_no: '', location: '', notes: '', condition: 'good', purchase_date: null, purchase_price: null, warranty_until: null, ...v, asset_tag: tag };
      const t = now();
      const r = db.prepare(`INSERT INTO assets (${FIELDS.join(',')}, status, created_by, created_at, updated_at) VALUES (${FIELDS.map(() => '?').join(',')}, 'available', ?, ?, ?)`)
        .run(...FIELDS.map((f) => row[f]), req.user.id, t, t);
      const newId = Number(r.lastInsertRowid);
      history(newId, req.user.id, 'created', { asset_tag: tag, name: row.name });
      // Optional: hand it over straight away.
      if (req.body?.employee_id) {
        const e = employee(req.body.employee_id);
        const on = dayOf(req.body.assigned_on, 'assigned_on');
        db.prepare('INSERT INTO asset_assignments (asset_id, employee_id, assigned_on, condition_out, assigned_by, created_at) VALUES (?,?,?,?,?,?)').run(newId, e.id, on, row.condition, req.user.id, now());
        db.prepare("UPDATE assets SET status = 'assigned', employee_id = ? WHERE id = ?").run(e.id, newId);
        history(newId, req.user.id, 'assigned', { employee: e.name, emp_code: e.emp_code, on });
      }
      return newId;
    });
    audit(req, 'asset.created', `asset:${id}`, { name: v.name });
    res.status(201).json(detail(id));
  }));

  app.patch('/api/assets/:id(\\d+)', ...admins, wrap((req, res) => {
    const body = req.body ?? {};
    if (!Number.isInteger(body.version)) throw new HttpError(400, 'Missing version.');
    const v = validateAsset(body, { partial: true });
    const result = tx(db, () => {
      const a = live(req.params.id);
      if (a.version !== body.version) throw new HttpError(409, 'Someone else changed this asset. Reload to see their changes.', { current: detail(a.id) });
      if (v.asset_tag !== undefined) {
        if (!v.asset_tag) delete v.asset_tag;
        else if (tagTaken(v.asset_tag, a.id)) throw new HttpError(409, `Asset ID ${v.asset_tag} is already used.`, { field: 'asset_tag' });
      }
      if (v.serial_number) {
        const dup = serialTaken(v.serial_number, a.id);
        if (dup) throw new HttpError(409, `Serial number ${v.serial_number} is already recorded on ${dup.asset_tag}.`, { field: 'serial_number' });
      }
      const changes = {};
      for (const [k, val] of Object.entries(v)) if (a[k] !== val) changes[k] = { from: a[k], to: val };
      // Status changes that do not involve a person or a repair (retire, mark damaged, back to stock).
      if (body.status !== undefined && body.status !== a.status) {
        if (!['available', 'damaged', 'retired'].includes(body.status)) throw new HttpError(400, 'Use Hand over / Repair to change to that status.', { field: 'status' });
        if (a.status === 'assigned') throw new HttpError(409, 'Record the return first.', { field: 'status' });
        if (a.status === 'repair') throw new HttpError(409, 'Close the repair first.', { field: 'status' });
        changes.status = { from: a.status, to: body.status };
      }
      if (!Object.keys(changes).length) return { id: a.id, changes };
      const keys = Object.keys(changes);
      db.prepare(`UPDATE assets SET ${keys.map((k) => `${k} = ?`).join(', ')}, version = version + 1, updated_at = ? WHERE id = ?`)
        .run(...keys.map((k) => changes[k].to), now(), a.id);
      history(a.id, req.user.id, changes.status?.to === 'retired' ? 'retired' : 'updated', changes);
      return { id: a.id, changes };
    });
    if (Object.keys(result.changes).length) audit(req, 'asset.updated', `asset:${result.id}`, { fields: Object.keys(result.changes) });
    res.json(detail(result.id));
  }));

  app.delete('/api/assets/:id(\\d+)', ...admins, wrap((req, res) => {
    const a = tx(db, () => {
      const x = load(req.params.id);
      if (x.deleted_at) return x;
      if (x.status === 'assigned') throw new HttpError(409, 'This asset is with someone. Record the return first.');
      db.prepare('UPDATE assets SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?').run(now(), req.user.id, x.id);
      history(x.id, req.user.id, 'deleted');
      return x;
    });
    audit(req, 'asset.deleted', `asset:${a.id}`, { asset_tag: a.asset_tag });
    res.json({ ok: true });
  }));
  app.post('/api/assets/:id(\\d+)/restore', ...admins, wrap((req, res) => {
    const a = tx(db, () => {
      const x = load(req.params.id);
      if (!x.deleted_at) return x;
      const dup = serialTaken(x.serial_number, x.id);
      if (dup) throw new HttpError(409, `Serial number ${x.serial_number} is now recorded on ${dup.asset_tag}.`);
      db.prepare('UPDATE assets SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE id = ?').run(x.id);
      history(x.id, req.user.id, 'restored');
      return x;
    });
    audit(req, 'asset.restored', `asset:${a.id}`, { asset_tag: a.asset_tag });
    res.json(detail(a.id));
  }));

  // ---------- handover, return, transfer ----------
  app.post('/api/assets/:id(\\d+)/assign', ...handlers, wrap((req, res) => {
    const out = tx(db, () => {
      const a = live(req.params.id);
      if (a.status !== 'available') throw new HttpError(409, { assigned: 'This asset is already with someone. Use "Give to someone else".', repair: 'This asset is under repair.', damaged: 'This asset is marked damaged.', retired: 'This asset is retired.' }[a.status]);
      const e = employee(req.body?.employee_id);
      const on = dayOf(req.body?.assigned_on, 'assigned_on');
      const cond = condOf(req.body?.condition) ?? a.condition;
      db.prepare('INSERT INTO asset_assignments (asset_id, employee_id, assigned_on, condition_out, note_out, assigned_by, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(a.id, e.id, on, cond, str(req.body?.note, 300), req.user.id, now());
      db.prepare("UPDATE assets SET status = 'assigned', employee_id = ?, condition = ?, version = version + 1, updated_at = ? WHERE id = ?").run(e.id, cond, now(), a.id);
      history(a.id, req.user.id, 'assigned', { employee: e.name, emp_code: e.emp_code, on });
      return { a, e };
    });
    audit(req, 'asset.assigned', `asset:${out.a.id}`, { employee: out.e.id });
    res.json(detail(out.a.id));
  }));

  function closeAssignment(a, req, { on, status = 'available' }) {
    const open = db.prepare('SELECT * FROM asset_assignments WHERE asset_id = ? AND returned_on IS NULL').get(a.id);
    if (!open) throw new HttpError(409, 'This asset is not with anyone.');
    if (on < open.assigned_on) throw new HttpError(400, `The return date is before the handover (${open.assigned_on}).`, { field: 'returned_on' });
    const cond = condOf(req.body?.condition) ?? a.condition;
    db.prepare('UPDATE asset_assignments SET returned_on = ?, condition_in = ?, note_in = ?, returned_by = ? WHERE id = ?')
      .run(on, cond, str(req.body?.note, 300), req.user.id, open.id);
    return { open, cond, status };
  }

  app.post('/api/assets/:id(\\d+)/return', ...handlers, wrap((req, res) => {
    const out = tx(db, () => {
      const a = live(req.params.id);
      if (a.status !== 'assigned') throw new HttpError(409, 'This asset is not with anyone.');
      const on = dayOf(req.body?.returned_on, 'returned_on');
      const status = req.body?.status ?? 'available';
      if (!['available', 'damaged', 'repair'].includes(status)) throw new HttpError(400, 'After the return it is available, damaged, or goes for repair.', { field: 'status' });
      const { open, cond } = closeAssignment(a, req, { on });
      const e = db.prepare('SELECT name, emp_code FROM employees WHERE id = ?').get(open.employee_id);
      db.prepare('UPDATE assets SET status = ?, employee_id = NULL, condition = ?, version = version + 1, updated_at = ? WHERE id = ?').run(status === 'repair' ? 'available' : status, cond, now(), a.id);
      history(a.id, req.user.id, 'returned', { employee: e?.name, emp_code: e?.emp_code, on, condition: cond });
      if (status === 'repair') openRepair(a.id, req, { description: str(req.body?.repair_note, 500) || 'Sent for repair on return', on, statusBefore: 'available' });
      return { a, employeeId: open.employee_id };
    });
    audit(req, 'asset.returned', `asset:${out.a.id}`, { employee: out.employeeId });
    res.json(detail(out.a.id));
  }));

  app.post('/api/assets/:id(\\d+)/transfer', ...handlers, wrap((req, res) => {
    const out = tx(db, () => {
      const a = live(req.params.id);
      if (a.status !== 'assigned') throw new HttpError(409, 'Only an asset that is with someone can be transferred. Use Hand over.');
      const to = employee(req.body?.employee_id);
      if (to.id === a.employee_id) throw new HttpError(400, 'It is already with this person.', { field: 'employee_id' });
      const on = dayOf(req.body?.on, 'on');
      const { open, cond } = closeAssignment(a, req, { on });
      const from = db.prepare('SELECT name, emp_code FROM employees WHERE id = ?').get(open.employee_id);
      db.prepare('INSERT INTO asset_assignments (asset_id, employee_id, assigned_on, condition_out, note_out, assigned_by, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(a.id, to.id, on, cond, str(req.body?.note, 300), req.user.id, now());
      db.prepare('UPDATE assets SET employee_id = ?, condition = ?, version = version + 1, updated_at = ? WHERE id = ?').run(to.id, cond, now(), a.id);
      history(a.id, req.user.id, 'transferred', { from: from?.name, to: to.name, on });
      return { a, from: open.employee_id, to: to.id };
    });
    audit(req, 'asset.transferred', `asset:${out.a.id}`, { from: out.from, to: out.to });
    res.json(detail(out.a.id));
  }));

  // ---------- repairs and services ----------
  function openRepair(assetId, req, { description, on, statusBefore, kind = 'repair', vendor = '', cost = null }) {
    db.prepare('INSERT INTO asset_maintenance (asset_id, kind, description, vendor, cost, opened_on, status_before, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(assetId, kind, description, vendor, cost, on, statusBefore, req.user.id, now());
    if (kind === 'repair') db.prepare("UPDATE assets SET status = 'repair', version = version + 1, updated_at = ? WHERE id = ?").run(now(), assetId);
    history(assetId, req.user.id, 'maintenance_opened', { kind, description, on });
  }
  app.post('/api/assets/:id(\\d+)/maintenance', ...handlers, wrap((req, res) => {
    const a = tx(db, () => {
      const x = live(req.params.id);
      const kind = req.body?.kind ?? 'repair';
      if (!MAINT_KINDS.includes(kind)) throw new HttpError(400, 'Unknown type of work.', { field: 'kind' });
      const description = str(req.body?.description, 500);
      if (!description) throw new HttpError(400, 'Describe the problem or the work.', { field: 'description' });
      // A repair takes the asset out of use; services and upgrades can be logged on any asset.
      if (kind === 'repair') {
        if (x.status === 'assigned') throw new HttpError(409, 'This asset is with someone. Record the return (choose "Goes for repair") first.');
        if (x.status === 'repair') throw new HttpError(409, 'This asset is already under repair.');
        if (x.status === 'retired') throw new HttpError(409, 'This asset is retired.');
      }
      openRepair(x.id, req, { description, on: dayOf(req.body?.opened_on, 'opened_on'), statusBefore: x.status, kind, vendor: str(req.body?.vendor, 80), cost: money(req.body?.cost, 'cost') });
      return x;
    });
    audit(req, 'asset.maintenance_opened', `asset:${a.id}`, {});
    res.status(201).json(detail(a.id));
  }));
  app.post('/api/asset-maintenance/:id(\\d+)/close', ...handlers, wrap((req, res) => {
    const out = tx(db, () => {
      const m = db.prepare('SELECT * FROM asset_maintenance WHERE id = ?').get(Number(req.params.id));
      if (!m) throw new HttpError(404, 'Record not found.');
      if (m.closed_on) throw new HttpError(409, 'This work is already closed.');
      const a = live(m.asset_id);
      const on = dayOf(req.body?.closed_on, 'closed_on');
      if (on < m.opened_on) throw new HttpError(400, `The end date is before the start (${m.opened_on}).`, { field: 'closed_on' });
      const cost = req.body?.cost === undefined ? m.cost : money(req.body.cost, 'cost');
      db.prepare('UPDATE asset_maintenance SET closed_on = ?, result = ?, cost = ?, closed_by = ? WHERE id = ?').run(on, str(req.body?.result, 500), cost, req.user.id, m.id);
      let status = a.status;
      if (m.kind === 'repair' && a.status === 'repair') {
        status = req.body?.status ?? 'available';
        if (!['available', 'damaged', 'retired'].includes(status)) throw new HttpError(400, 'After the repair it is available, damaged or retired.', { field: 'status' });
        const cond = condOf(req.body?.condition) ?? a.condition;
        db.prepare('UPDATE assets SET status = ?, condition = ?, version = version + 1, updated_at = ? WHERE id = ?').run(status, cond, now(), a.id);
      }
      history(a.id, req.user.id, 'maintenance_closed', { kind: m.kind, on, status });
      return a;
    });
    audit(req, 'asset.maintenance_closed', `asset:${out.id}`, {});
    res.json(detail(out.id));
  }));

  // ---------- reports and export ----------
  function report(kind, q) {
    const t = today(q);
    const tagCols = (a) => [a.asset_tag, a.name, CAT[a.category]?.label ?? a.category];
    if (kind === 'assignments') {
      const rows = list({ ...q, status: 'assigned', sort: 'employee' });
      return {
        title: 'Assets by employee', count: rows.length,
        header: ['Employee ID', 'Employee', 'Department', 'Asset ID', 'Asset', 'Category', 'Serial number', 'Handed over'],
        widths: [12, 22, 16, 12, 26, 16, 20, 12],
        pdf: [0.09, 0.15, 0.12, 0.09, 0.2, 0.12, 0.14, 0.09],
        rows: rows.map((a) => [a.emp_code, a.employee_name, a.employee_department, ...tagCols(a), a.serial_number, a.assigned_on ?? '']),
      };
    }
    if (kind === 'warranty') {
      const rows = list({ ...q, sort: 'warranty' }).filter((a) => a.warranty_until && a.status !== 'retired');
      const days = (d) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${t}T00:00:00Z`)) / 86400000);
      return {
        title: 'Warranty', count: rows.length,
        header: ['Asset ID', 'Asset', 'Category', 'Brand / model', 'Serial number', 'Warranty until', 'Days left', 'With'],
        widths: [12, 26, 16, 22, 20, 14, 10, 22],
        pdf: [0.09, 0.19, 0.12, 0.15, 0.13, 0.1, 0.08, 0.14],
        rows: rows.map((a) => [...tagCols(a), [a.brand, a.model].filter(Boolean).join(' '), a.serial_number, a.warranty_until, days(a.warranty_until) < 0 ? `expired ${-days(a.warranty_until)}d ago` : days(a.warranty_until), a.employee_name ?? STATUS_LABEL[a.status]]),
      };
    }
    if (kind === 'handovers') {
      const where = ['1 = 1']; const args = [];
      if (isValidDate(q.from)) { where.push('(g.assigned_on >= ? OR g.returned_on >= ?)'); args.push(q.from, q.from); }
      if (isValidDate(q.to)) { where.push('g.assigned_on <= ?'); args.push(q.to); }
      if (q.employee) { where.push('g.employee_id = ?'); args.push(Number(q.employee)); }
      const rows = db.prepare(`SELECT g.*, a.asset_tag, a.name AS asset_name, a.category, e.emp_code, e.name AS employee_name
        FROM asset_assignments g JOIN assets a ON a.id = g.asset_id JOIN employees e ON e.id = g.employee_id
        WHERE ${where.join(' AND ')} ORDER BY g.assigned_on DESC, g.id DESC`).all(...args);
      return {
        title: 'Handover and return log', count: rows.length,
        header: ['Asset ID', 'Asset', 'Employee ID', 'Employee', 'Handed over', 'Condition out', 'Returned', 'Condition in'],
        widths: [12, 26, 12, 22, 12, 12, 12, 12],
        pdf: [0.1, 0.22, 0.1, 0.18, 0.1, 0.1, 0.1, 0.1],
        rows: rows.map((g) => [g.asset_tag, g.asset_name, g.emp_code, g.employee_name, g.assigned_on, CONDITION_LABEL[g.condition_out] ?? '', g.returned_on ?? 'still with them', CONDITION_LABEL[g.condition_in] ?? '']),
      };
    }
    if (kind !== 'inventory') throw new HttpError(400, 'Unknown report.');
    const rows = list(q);
    return {
      title: 'Asset inventory', count: rows.length,
      header: ['Asset ID', 'Asset', 'Category', 'Brand', 'Model', 'Serial number', 'Status', 'Condition', 'With', 'Location', 'Purchased', 'Price (Rs)', 'Warranty until', 'Vendor'],
      widths: [12, 24, 16, 12, 16, 18, 12, 10, 20, 14, 12, 12, 14, 16],
      pdf: [0.08, 0.15, 0.1, 0.08, 0.09, 0.11, 0.07, 0.06, 0.1, 0.0, 0.0, 0.08, 0.08, 0.0],
      rows: rows.map((a) => [...tagCols(a), a.brand, a.model, a.serial_number, STATUS_LABEL[a.status], CONDITION_LABEL[a.condition], a.employee_name ?? '', a.location, a.purchase_date ?? '', a.purchase_price ?? '', a.warranty_until ?? '', a.vendor]),
      total: rows.reduce((s, a) => s + (a.purchase_price ?? 0), 0),
    };
  }

  app.get('/api/assets/report', ...handlers, wrap((req, res) => {
    const r = report(req.query.report ?? 'inventory', req.query);
    res.json({ title: r.title, header: r.header, rows: r.rows, count: r.count });
  }));

  app.get('/api/assets/export', ...handlers, wrap(async (req, res) => {
    const kind = req.query.report ?? 'inventory';
    const format = req.query.format ?? 'xlsx';
    const r = report(kind, req.query);
    const stamp = new Date(now()).toISOString().slice(0, 10);
    const name = `opsly-assets-${kind}-${stamp}`;
    audit(req, 'asset.exported', null, { report: kind, format, count: r.count });
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return res.send(`\ufeff${[r.header, ...r.rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`);
    }
    if (format === 'pdf') {
      // Leave out the columns with no width in the PDF layout (too wide for one page).
      const keep = r.pdf.map((w, i) => (w > 0 ? i : -1)).filter((i) => i >= 0);
      const sum = keep.reduce((s, i) => s + r.pdf[i], 0);
      const columns = keep.map((i) => ({ h: r.header[i], w: r.pdf[i] / sum, align: r.header[i].startsWith('Price') || r.header[i] === 'Days left' ? 'right' : 'left' }));
      const rows = r.rows.map((row) => keep.map((i) => (r.header[i].startsWith('Price') && row[i] !== '' ? fmtRs(Math.round(Number(row[i]) * 100)) : row[i])));
      const pdf = await tablePdf({ title: r.title, subtitle: `${r.count} ${r.count === 1 ? 'row' : 'rows'}${r.total ? ` · purchase value ${fmtRs(Math.round(r.total * 100))}` : ''}`, sections: [{ columns, rows, empty: 'Nothing matches these filters.' }] });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
      return res.send(pdf);
    }
    if (format !== 'xlsx') throw new HttpError(400, 'Unknown export format.');
    const buf = await writeXlsx({ sheetName: r.title.slice(0, 30), header: r.header, rows: r.rows, widths: r.widths });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(buf);
  }));
}
