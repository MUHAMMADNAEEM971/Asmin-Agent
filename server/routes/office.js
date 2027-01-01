// Office requests (maintenance, IT, internet, utilities, cleaning, furniture, purchases) and vendors.
// Anyone can raise a request and follow their own; admins and managers see and handle all of them;
// the person it is assigned to can update it too. Every change and comment goes to an append-only
// history. Vendors (suppliers, technicians, utility companies) are kept by admins and managers.
import { HttpError, csvCell } from '../tasks.js';
import { REQUEST_KINDS, REQUEST_STATUSES } from '../db.js';
import { has, text, longText, money, fromMinor, date, oneOf, likeArg } from '../fields.js';
import { writeXlsx } from '../xlsx.js';

export const REQUEST_KIND_LABEL = { maintenance: 'Maintenance / repair', it: 'IT / computer', internet: 'Internet / network', utility: 'Electricity, gas, water', cleaning: 'Cleaning', furniture: 'Furniture', purchase: 'Purchase request', other: 'Other' };
export const REQUEST_STATUS_LABEL = { open: 'Open', in_progress: 'In progress', waiting: 'Waiting (parts, vendor or approval)', done: 'Done', rejected: 'Rejected' };
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const OPEN = "('open','in_progress','waiting')";

export function mountOffice(app, { db, audit, wrap, requireAuth, tx, now, notify }) {
  const handler = (u) => u.role === 'admin' || u.role === 'manager';
  const deny = (req, res) => { audit(req, 'access.denied', req.originalUrl, { method: req.method }); res.status(403).json({ error: 'You do not have permission to do this.' }); };
  const handlers = [requireAuth, (req, res, next) => (handler(req.user) ? next() : deny(req, res))];
  const today = () => new Date(now()).toISOString().slice(0, 10);

  // ---------- vendors ----------
  const VENDOR_FIELDS = ['name', 'category', 'contact_name', 'phone', 'email', 'address', 'notes'];
  function validateVendor(b, partial) {
    const v = {};
    if (!partial || has(b, 'name')) { v.name = text(b.name, 100); if (!v.name) throw new HttpError(400, 'Enter the vendor name.', { field: 'name' }); }
    for (const k of ['category', 'contact_name', 'phone']) if (has(b, k)) v[k] = text(b[k], 80);
    if (has(b, 'email')) {
      v.email = text(b.email, 120);
      if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) throw new HttpError(400, 'Enter a valid email address.', { field: 'email' });
    }
    for (const k of ['address', 'notes']) if (has(b, k)) v[k] = longText(b[k], 1000);
    return v;
  }
  const vendorUse = `(SELECT COUNT(*) FROM supplies s WHERE s.vendor_id = v.id AND s.deleted_at IS NULL) AS supplies,
    (SELECT COUNT(*) FROM bills b WHERE b.vendor_id = v.id AND b.deleted_at IS NULL) AS bills,
    (SELECT COUNT(*) FROM office_requests r WHERE r.vendor_id = v.id AND r.deleted_at IS NULL) AS requests`;
  app.get('/api/vendors', ...handlers, wrap((req, res) => {
    const where = [req.query.trash === '1' ? 'v.deleted_at IS NOT NULL' : 'v.deleted_at IS NULL'];
    const args = [];
    if (req.query.q) { where.push("(v.name LIKE ? ESCAPE '\\' OR v.category LIKE ? ESCAPE '\\' OR v.contact_name LIKE ? ESCAPE '\\' OR v.phone LIKE ? ESCAPE '\\')"); const l = likeArg(req.query.q); args.push(l, l, l, l); }
    res.json(db.prepare(`SELECT v.*, ${vendorUse} FROM vendors v WHERE ${where.join(' AND ')} ORDER BY v.name`).all(...args));
  }));
  app.post('/api/vendors', ...handlers, wrap((req, res) => {
    const v = validateVendor(req.body ?? {}, false);
    if (db.prepare('SELECT 1 FROM vendors WHERE name = ? AND deleted_at IS NULL').get(v.name)) throw new HttpError(409, `${v.name} is already in your vendors.`, { field: 'name' });
    const row = { category: '', contact_name: '', phone: '', email: '', address: '', notes: '', ...v };
    const t = now();
    const r = db.prepare(`INSERT INTO vendors (${VENDOR_FIELDS.join(',')}, created_by, created_at, updated_at) VALUES (${VENDOR_FIELDS.map(() => '?').join(',')}, ?, ?, ?)`)
      .run(...VENDOR_FIELDS.map((k) => row[k]), req.user.id, t, t);
    audit(req, 'vendor.created', `vendor:${r.lastInsertRowid}`, { name: v.name });
    res.status(201).json(db.prepare('SELECT * FROM vendors WHERE id = ?').get(Number(r.lastInsertRowid)));
  }));
  app.patch('/api/vendors/:id(\\d+)', ...handlers, wrap((req, res) => {
    const b = req.body ?? {};
    if (!Number.isInteger(b.version)) throw new HttpError(400, 'Missing version.');
    const v = validateVendor(b, true);
    const out = tx(db, () => {
      const cur = db.prepare('SELECT * FROM vendors WHERE id = ?').get(Number(req.params.id));
      if (!cur || cur.deleted_at) throw new HttpError(404, 'Vendor not found.');
      if (cur.version !== b.version) throw new HttpError(409, 'Someone else changed this vendor. Reload to see their changes.');
      if (v.name && db.prepare('SELECT 1 FROM vendors WHERE name = ? AND deleted_at IS NULL AND id <> ?').get(v.name, cur.id)) throw new HttpError(409, `${v.name} is already in your vendors.`, { field: 'name' });
      const keys = Object.keys(v);
      if (keys.length) db.prepare(`UPDATE vendors SET ${keys.map((k) => `${k} = ?`).join(', ')}, version = version + 1, updated_at = ? WHERE id = ?`).run(...keys.map((k) => v[k]), now(), cur.id);
      return cur;
    });
    audit(req, 'vendor.updated', `vendor:${out.id}`, { fields: Object.keys(v) });
    res.json(db.prepare('SELECT * FROM vendors WHERE id = ?').get(out.id));
  }));
  app.delete('/api/vendors/:id(\\d+)', ...handlers, wrap((req, res) => {
    const cur = db.prepare('SELECT * FROM vendors WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
    if (!cur) throw new HttpError(404, 'Vendor not found.');
    db.prepare('UPDATE vendors SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?').run(now(), req.user.id, cur.id);
    audit(req, 'vendor.deleted', `vendor:${cur.id}`, { name: cur.name });
    res.json({ ok: true });
  }));
  app.post('/api/vendors/:id(\\d+)/restore', ...handlers, wrap((req, res) => {
    const cur = db.prepare('SELECT * FROM vendors WHERE id = ? AND deleted_at IS NOT NULL').get(Number(req.params.id));
    if (!cur) throw new HttpError(404, 'Vendor not found.');
    if (db.prepare('SELECT 1 FROM vendors WHERE name = ? AND deleted_at IS NULL').get(cur.name)) throw new HttpError(409, `Another vendor is now called ${cur.name}. Rename it first.`);
    db.prepare('UPDATE vendors SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE id = ?').run(cur.id);
    audit(req, 'vendor.restored', `vendor:${cur.id}`);
    res.json(db.prepare('SELECT * FROM vendors WHERE id = ?').get(cur.id));
  }));

  // ---------- requests ----------
  const history = (id, userId, action, changes = {}) => db.prepare('INSERT INTO office_request_history (request_id, user_id, action, changes, created_at) VALUES (?,?,?,?,?)')
    .run(id, userId, action, JSON.stringify(changes), now());
  const LIST = `SELECT r.*, u.name AS requested_by_name, a.name AS assignee_name, v.name AS vendor_name
    FROM office_requests r JOIN users u ON u.id = r.requested_by LEFT JOIN users a ON a.id = r.assignee_id LEFT JOIN vendors v ON v.id = r.vendor_id`;
  const pub = (r) => r && ({ ...r, est_cost: fromMinor(r.est_cost), actual_cost: fromMinor(r.actual_cost) });
  const canSee = (u, r) => handler(u) || r.requested_by === u.id || r.assignee_id === u.id;
  const canWork = (u, r) => handler(u) || r.assignee_id === u.id;
  function detail(id) {
    const r = db.prepare(`${LIST} WHERE r.id = ?`).get(Number(id));
    if (!r) throw new HttpError(404, 'Request not found.');
    return {
      request: pub(r),
      history: db.prepare('SELECT h.*, u.name AS user_name FROM office_request_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.request_id = ? ORDER BY h.id')
        .all(r.id).map((h) => ({ ...h, changes: JSON.parse(h.changes) })),
    };
  }
  const userOk = (id, field) => {
    if (id === null || id === undefined || id === '') return null;
    const u = db.prepare('SELECT id, active FROM users WHERE id = ?').get(Number(id));
    if (!u || !u.active) throw new HttpError(400, 'Choose an active person.', { field });
    return u.id;
  };
  const vendorOk = (id, field = 'vendor_id') => {
    if (id === null || id === undefined || id === '') return null;
    const v = db.prepare('SELECT id FROM vendors WHERE id = ? AND deleted_at IS NULL').get(Number(id));
    if (!v) throw new HttpError(400, 'Choose a vendor from the list.', { field });
    return v.id;
  };
  function validateRequest(b, partial) {
    const v = {};
    if (!partial || has(b, 'title')) { v.title = text(b.title, 160); if (!v.title) throw new HttpError(400, 'Say in a few words what is wrong or what is needed.', { field: 'title' }); }
    if (!partial || has(b, 'kind')) v.kind = oneOf(b.kind, REQUEST_KINDS, 'kind', 'Choose what kind of request this is.');
    if (has(b, 'priority')) v.priority = oneOf(b.priority, PRIORITIES, 'priority', 'Choose a priority.');
    if (has(b, 'description')) v.description = longText(b.description);
    if (has(b, 'location')) v.location = text(b.location, 100);
    if (has(b, 'due_date')) v.due_date = date(b.due_date, 'due_date');
    if (has(b, 'est_cost')) v.est_cost = money(b.est_cost, 'est_cost');
    return v;
  }

  app.get('/api/office/meta', requireAuth, wrap((req, res) => {
    res.json({
      kinds: REQUEST_KINDS.map((k) => ({ value: k, label: REQUEST_KIND_LABEL[k] })),
      statuses: REQUEST_STATUSES.map((k) => ({ value: k, label: REQUEST_STATUS_LABEL[k] })),
      people: db.prepare('SELECT id, name FROM users WHERE active = 1 ORDER BY name COLLATE NOCASE').all(),
      vendors: handler(req.user) ? db.prepare('SELECT id, name, category FROM vendors WHERE deleted_at IS NULL ORDER BY name').all() : [],
      locations: db.prepare("SELECT DISTINCT location AS l FROM office_requests WHERE location <> '' ORDER BY l COLLATE NOCASE LIMIT 50").all().map((r) => r.l),
      counts: Object.fromEntries(db.prepare(`SELECT status, COUNT(*) AS n FROM office_requests WHERE deleted_at IS NULL ${handler(req.user) ? '' : 'AND (requested_by = ? OR assignee_id = ?)'} GROUP BY status`)
        .all(...(handler(req.user) ? [] : [req.user.id, req.user.id])).map((r) => [r.status, r.n])),
      canHandle: handler(req.user),
    });
  }));

  function listRequests(req) {
    const q = req.query;
    const where = ['r.deleted_at IS NULL'];
    const args = [];
    if (!handler(req.user) || q.mine === '1') { where.push('(r.requested_by = ? OR r.assignee_id = ?)'); args.push(req.user.id, req.user.id); }
    if (q.status === 'active' || !q.status) where.push(`r.status IN ${OPEN}`);
    else if (q.status !== 'all') { oneOf(q.status, REQUEST_STATUSES, 'status', 'Unknown status.'); where.push('r.status = ?'); args.push(q.status); }
    if (q.kind) { oneOf(q.kind, REQUEST_KINDS, 'kind', 'Unknown kind.'); where.push('r.kind = ?'); args.push(q.kind); }
    if (q.q) { where.push("(r.title LIKE ? ESCAPE '\\' OR r.description LIKE ? ESCAPE '\\' OR r.location LIKE ? ESCAPE '\\')"); const l = likeArg(q.q); args.push(l, l, l); }
    return db.prepare(`${LIST} WHERE ${where.join(' AND ')}
      ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'waiting' THEN 2 ELSE 3 END,
        CASE r.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, r.id DESC LIMIT 500`).all(...args).map(pub);
  }
  app.get('/api/office/requests', requireAuth, wrap((req, res) => res.json(listRequests(req))));
  app.get('/api/office/requests/:id(\\d+)', requireAuth, wrap((req, res) => {
    const d = detail(req.params.id);
    if (d.request.deleted_at || !canSee(req.user, d.request)) return deny(req, res);
    res.json(d);
  }));
  app.post('/api/office/requests', requireAuth, wrap((req, res) => {
    const b = req.body ?? {};
    const v = validateRequest(b, false);
    // Only admins and managers assign or pick a vendor when raising.
    const assignee = handler(req.user) ? userOk(b.assignee_id, 'assignee_id') : null;
    const vendor = handler(req.user) ? vendorOk(b.vendor_id) : null;
    const id = tx(db, () => {
      const t = now();
      const r = db.prepare(`INSERT INTO office_requests (kind, title, description, location, priority, requested_by, assignee_id, vendor_id, est_cost, due_date, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.kind, v.title, v.description ?? '', v.location ?? '', v.priority ?? 'medium', req.user.id, assignee, vendor, v.est_cost ?? null, v.due_date ?? null, t, t);
      const newId = Number(r.lastInsertRowid);
      history(newId, req.user.id, 'created', { title: v.title, kind: v.kind, priority: v.priority ?? 'medium' });
      return newId;
    });
    audit(req, 'office_request.created', `office_request:${id}`, { kind: v.kind });
    // Tell admins and managers (and the assignee) that something needs doing.
    const staff = db.prepare("SELECT id FROM users WHERE active = 1 AND role IN ('admin','manager')").all().map((u) => u.id);
    notify([...staff, assignee], { taskId: null, kind: 'office_request', message: `${req.user.name} reported: ${v.title}`, actorId: req.user.id });
    res.status(201).json(detail(id));
  }));
  app.patch('/api/office/requests/:id(\\d+)', requireAuth, wrap((req, res) => {
    const b = req.body ?? {};
    if (!Number.isInteger(b.version)) throw new HttpError(400, 'Missing version.');
    const out = tx(db, () => {
      const cur = db.prepare('SELECT * FROM office_requests WHERE id = ?').get(Number(req.params.id));
      if (!cur || cur.deleted_at) throw new HttpError(404, 'Request not found.');
      const mine = cur.requested_by === req.user.id;
      const work = canWork(req.user, cur);
      if (!work && !mine) throw new HttpError(403, 'You do not have permission to do this.');
      if (cur.version !== b.version) throw new HttpError(409, 'Someone else changed this request. Reload to see their changes.');
      const v = validateRequest(b, true);
      // The person who raised it can fix the wording while it is still open; handling needs rights.
      if (!work) {
        if (cur.status !== 'open') throw new HttpError(409, 'Someone is already working on this. Add a comment instead.');
        for (const k of Object.keys(v)) if (!['title', 'description', 'location', 'kind', 'priority'].includes(k)) delete v[k];
        for (const k of ['status', 'assignee_id', 'vendor_id', 'actual_cost', 'resolution']) if (has(b, k)) throw new HttpError(403, 'Only the people handling requests can change that.');
      }
      if (has(b, 'status')) v.status = oneOf(b.status, REQUEST_STATUSES, 'status', 'Unknown status.');
      if (has(b, 'assignee_id')) { if (!handler(req.user)) throw new HttpError(403, 'Only admins and managers assign requests.'); v.assignee_id = userOk(b.assignee_id, 'assignee_id'); }
      if (has(b, 'vendor_id')) v.vendor_id = vendorOk(b.vendor_id);
      if (has(b, 'actual_cost')) v.actual_cost = money(b.actual_cost, 'actual_cost');
      if (has(b, 'resolution')) v.resolution = longText(b.resolution, 2000);
      if (v.status === 'rejected' && !(v.resolution ?? cur.resolution)) throw new HttpError(400, 'Say why it is rejected, so the person who asked knows.', { field: 'resolution' });
      const changes = {};
      for (const [k, val] of Object.entries(v)) if (cur[k] !== val) changes[k] = { from: cur[k], to: val };
      if (!Object.keys(changes).length) return { cur, changes };
      const closing = changes.status && ['done', 'rejected'].includes(changes.status.to);
      const reopening = changes.status && !['done', 'rejected'].includes(changes.status.to) && ['done', 'rejected'].includes(cur.status);
      const keys = Object.keys(changes);
      db.prepare(`UPDATE office_requests SET ${keys.map((k) => `${k} = ?`).join(', ')}${closing ? ', resolved_at = ?' : reopening ? ', resolved_at = NULL' : ''}, version = version + 1, updated_at = ? WHERE id = ?`)
        .run(...keys.map((k) => changes[k].to), ...(closing ? [now()] : []), now(), cur.id);
      history(cur.id, req.user.id, changes.status ? 'status' : 'updated', changes);
      return { cur, changes };
    });
    const c = out.changes;
    if (Object.keys(c).length) {
      audit(req, 'office_request.updated', `office_request:${out.cur.id}`, { fields: Object.keys(c) });
      if (c.status) notify([out.cur.requested_by], { taskId: null, kind: 'office_request', message: `"${out.cur.title}" is now ${REQUEST_STATUS_LABEL[c.status.to].split(' (')[0].toLowerCase()}`, actorId: req.user.id });
      if (c.assignee_id?.to) notify([c.assignee_id.to], { taskId: null, kind: 'office_request', message: `${req.user.name} gave you a request: ${out.cur.title}`, actorId: req.user.id });
    }
    res.json(detail(out.cur.id));
  }));
  app.post('/api/office/requests/:id(\\d+)/comments', requireAuth, wrap((req, res) => {
    const cur = db.prepare('SELECT * FROM office_requests WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
    if (!cur) throw new HttpError(404, 'Request not found.');
    if (!canSee(req.user, cur)) return deny(req, res);
    const note = longText(req.body?.text, 2000);
    if (!note) throw new HttpError(400, 'Write a comment first.', { field: 'text' });
    history(cur.id, req.user.id, 'comment', { text: note });
    db.prepare('UPDATE office_requests SET updated_at = ? WHERE id = ?').run(now(), cur.id);
    notify([cur.requested_by, cur.assignee_id], { taskId: null, kind: 'office_request', message: `${req.user.name} commented on "${cur.title}"`, actorId: req.user.id });
    res.status(201).json(detail(cur.id));
  }));
  app.delete('/api/office/requests/:id(\\d+)', ...handlers, wrap((req, res) => {
    const cur = db.prepare('SELECT * FROM office_requests WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
    if (!cur) throw new HttpError(404, 'Request not found.');
    db.prepare('UPDATE office_requests SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?').run(now(), req.user.id, cur.id);
    history(cur.id, req.user.id, 'deleted');
    audit(req, 'office_request.deleted', `office_request:${cur.id}`, { title: cur.title });
    res.json({ ok: true });
  }));
  app.post('/api/office/requests/:id(\\d+)/restore', ...handlers, wrap((req, res) => {
    const cur = db.prepare('SELECT * FROM office_requests WHERE id = ? AND deleted_at IS NOT NULL').get(Number(req.params.id));
    if (!cur) throw new HttpError(404, 'Request not found.');
    db.prepare('UPDATE office_requests SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE id = ?').run(cur.id);
    history(cur.id, req.user.id, 'restored');
    audit(req, 'office_request.restored', `office_request:${cur.id}`);
    res.json(detail(cur.id));
  }));
  app.get('/api/office/requests/export', ...handlers, wrap(async (req, res) => {
    const rows = listRequests({ ...req, query: { ...req.query, status: req.query.status || 'all' } });
    const header = ['No.', 'Raised on', 'Type', 'Title', 'Location', 'Priority', 'Status', 'Raised by', 'Assigned to', 'Vendor', 'Estimated (Rs)', 'Actual (Rs)', 'Resolution'];
    const data = rows.map((r) => [r.id, new Date(r.created_at).toISOString().slice(0, 10), REQUEST_KIND_LABEL[r.kind], r.title, r.location, r.priority, REQUEST_STATUS_LABEL[r.status].split(' (')[0], r.requested_by_name, r.assignee_name ?? '', r.vendor_name ?? '', r.est_cost ?? '', r.actual_cost ?? '', r.resolution]);
    const name = `opsly-office-requests-${today()}`;
    audit(req, 'office_request.exported', null, { count: rows.length, format: req.query.format });
    if (req.query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return res.send(`\ufeff${[header, ...data].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`);
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(await writeXlsx({ sheetName: 'Requests', header, rows: data, widths: [6, 12, 20, 36, 16, 10, 14, 18, 18, 18, 12, 12, 36] }));
  }));
}
