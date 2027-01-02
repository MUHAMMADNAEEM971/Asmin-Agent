// Employees: the company's people (most have no Opsly login). Profiles with an employee ID,
// department, designation, contacts, joining/leaving dates and status; onboarding and offboarding
// checklists; documents; the equipment they hold (see assets.js).
// Who: admins manage; managers view and tick checklists; everyone sees their own profile
// (an employee linked to their login). Edits send `version`; deletes are soft; every change goes to
// employee_history (append-only) and the audit log.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, isValidDate, csvCell } from '../tasks.js';
import { EMPLOYEE_STATUSES } from '../db.js';
import { checkUpload, TYPES } from './attachments.js';
import { writeXlsx } from '../xlsx.js';
import { tablePdf } from '../tablePdf.js';

export const STATUS_LABEL = { active: 'Active', probation: 'Probation', on_leave: 'On leave', resigned: 'Resigned', terminated: 'Terminated' };
const LEFT = new Set(['resigned', 'terminated']);
export const ONBOARDING = ['Offer letter signed', 'ID and documents collected', 'Email and accounts created', 'Laptop and equipment handed over', 'Access card issued', 'Introduced to the team'];
export const OFFBOARDING = ['Resignation or termination letter filed', 'All company assets returned', 'Email and accounts disabled', 'Access card collected', 'Final settlement done', 'Exit interview'];
const FIELDS = ['emp_code', 'name', 'email', 'phone', 'department', 'designation', 'joining_date', 'leaving_date', 'status', 'user_id', 'emergency_contact', 'address', 'notes'];
const MAX_FILES = 30;

const str = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : v === null || v === undefined ? '' : String(v).trim().slice(0, max));
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const extOf = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '');

export function validateEmployee(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (!partial || has('name')) {
    out.name = str(body.name, 100);
    if (!out.name) throw new HttpError(400, 'Name is required.', { field: 'name' });
  }
  if (has('emp_code')) {
    out.emp_code = str(body.emp_code, 30).toUpperCase();
    if (out.emp_code && !/^[A-Z0-9][A-Z0-9._/-]*$/.test(out.emp_code)) throw new HttpError(400, 'Employee ID can use letters, numbers, dash, dot and slash.', { field: 'emp_code' });
  }
  if (has('email')) {
    out.email = str(body.email, 120).toLowerCase();
    if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new HttpError(400, 'Enter a valid email address, or leave it empty.', { field: 'email' });
  }
  if (has('phone')) {
    out.phone = str(body.phone, 40);
    if (out.phone && !/^[0-9+()\-.\s/]{5,40}$/.test(out.phone)) throw new HttpError(400, 'Phone can use digits, spaces, +, - and brackets.', { field: 'phone' });
  }
  for (const k of ['department', 'designation']) if (has(k)) out[k] = str(body[k], 80);
  for (const k of ['emergency_contact']) if (has(k)) out[k] = str(body[k], 160);
  for (const k of ['address', 'notes']) if (has(k)) out[k] = text(body[k], 2000);
  for (const k of ['joining_date', 'leaving_date']) {
    if (!has(k)) continue;
    if (body[k] === null || body[k] === '') out[k] = null;
    else if (!isValidDate(body[k])) throw new HttpError(400, 'Use a date like 2026-03-01.', { field: k });
    else out[k] = body[k];
  }
  if (out.joining_date && out.leaving_date && out.leaving_date < out.joining_date) throw new HttpError(400, 'The leaving date is before the joining date.', { field: 'leaving_date' });
  if (has('status')) {
    if (!EMPLOYEE_STATUSES.includes(body.status)) throw new HttpError(400, 'Unknown employment status.', { field: 'status' });
    out.status = body.status;
  }
  if (has('user_id')) {
    if (body.user_id === null || body.user_id === '') out.user_id = null;
    else if (!Number.isInteger(Number(body.user_id))) throw new HttpError(400, 'Unknown login.', { field: 'user_id' });
    else out.user_id = Number(body.user_id);
  }
  return out;
}

export function mountEmployees(app, { db, dir, audit, wrap, requireAuth, tx, now }) {
  const isAdmin = (u) => u.role === 'admin';
  const canView = (u) => u.role === 'admin' || u.role === 'manager';
  const admins = [requireAuth, (req, res, next) => (isAdmin(req.user) ? next() : deny(req, res))];
  const viewers = [requireAuth, (req, res, next) => (canView(req.user) ? next() : deny(req, res))];
  function deny(req, res) {
    audit(req, 'access.denied', req.originalUrl, { method: req.method });
    res.status(403).json({ error: 'You do not have permission to do this.' });
  }
  const fileDir = path.join(dir, 'employee-files');
  fs.mkdirSync(fileDir, { recursive: true, mode: 0o700 });

  const history = (id, userId, action, changes = {}) => db.prepare(
    'INSERT INTO employee_history (employee_id, user_id, action, changes, created_at) VALUES (?,?,?,?,?)',
  ).run(id, userId, action, JSON.stringify(changes), now());
  const load = (id) => {
    const e = db.prepare('SELECT * FROM employees WHERE id = ?').get(Number(id));
    if (!e) throw new HttpError(404, 'Employee not found.');
    return e;
  };
  const nextCode = () => {
    const rows = db.prepare("SELECT emp_code FROM employees WHERE emp_code LIKE 'EMP-%'").all();
    const max = rows.reduce((m, r) => Math.max(m, Number(r.emp_code.slice(4)) || 0), 0);
    return `EMP-${String(max + 1).padStart(4, '0')}`;
  };
  const checkUserLink = (userId, selfId = null) => {
    if (userId === null || userId === undefined) return;
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) throw new HttpError(400, 'That login does not exist.', { field: 'user_id' });
    const taken = db.prepare('SELECT id, name FROM employees WHERE user_id = ? AND id IS NOT ? AND deleted_at IS NULL').get(userId, selfId);
    if (taken) throw new HttpError(409, `That login is already linked to ${taken.name}.`, { field: 'user_id' });
  };
  const codeTaken = (code, selfId = null) => db.prepare('SELECT id FROM employees WHERE emp_code = ? AND id IS NOT ?').get(code, selfId);
  const addChecklist = (id, kind, labels) => {
    const ins = db.prepare('INSERT INTO employee_checklist (employee_id, kind, label, position, created_at) VALUES (?,?,?,?,?)');
    labels.forEach((l, i) => ins.run(id, kind, l, i, now()));
  };

  const LIST_SQL = `SELECT e.*, u.name AS user_name, u.email AS user_email,
      (SELECT COUNT(*) FROM assets a WHERE a.employee_id = e.id AND a.deleted_at IS NULL) AS asset_count,
      (SELECT COUNT(*) FROM employee_checklist c WHERE c.employee_id = e.id AND c.done_at IS NULL) AS open_checklist
    FROM employees e LEFT JOIN users u ON u.id = e.user_id`;
  function list(q = {}) {
    const where = ['e.deleted_at IS NULL'];
    const args = [];
    if (q.trash === '1') where[0] = 'e.deleted_at IS NOT NULL';
    if (q.status === 'current') where.push("e.status NOT IN ('resigned','terminated')");
    else if (q.status === 'left') where.push("e.status IN ('resigned','terminated')");
    else if (q.status) { if (!EMPLOYEE_STATUSES.includes(q.status)) throw new HttpError(400, 'Unknown status filter.'); where.push('e.status = ?'); args.push(q.status); }
    if (q.department) { where.push('e.department = ? COLLATE NOCASE'); args.push(String(q.department)); }
    if (q.q) {
      const like = `%${String(q.q).trim().slice(0, 80).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(e.name LIKE ? ESCAPE '\\' OR e.emp_code LIKE ? ESCAPE '\\' OR e.email LIKE ? ESCAPE '\\' OR e.phone LIKE ? ESCAPE '\\' OR e.designation LIKE ? ESCAPE '\\' OR e.department LIKE ? ESCAPE '\\')");
      args.push(like, like, like, like, like, like);
    }
    const order = { name: 'e.name COLLATE NOCASE', code: 'e.emp_code', joined: 'e.joining_date DESC, e.name', department: 'e.department COLLATE NOCASE, e.name' }[q.sort] ?? 'e.name COLLATE NOCASE';
    return db.prepare(`${LIST_SQL} WHERE ${where.join(' AND ')} ORDER BY ${order}`).all(...args);
  }
  function detail(id) {
    const e = db.prepare(`${LIST_SQL} WHERE e.id = ?`).get(Number(id));
    if (!e) throw new HttpError(404, 'Employee not found.');
    return {
      employee: e,
      checklist: db.prepare('SELECT c.*, u.name AS done_by_name FROM employee_checklist c LEFT JOIN users u ON u.id = c.done_by WHERE c.employee_id = ? ORDER BY c.kind, c.position, c.id').all(e.id),
      assets: db.prepare('SELECT a.id, a.asset_tag, a.name, a.category, a.brand, a.model, a.serial_number, a.condition, (SELECT assigned_on FROM asset_assignments g WHERE g.asset_id = a.id AND g.returned_on IS NULL) AS assigned_on FROM assets a WHERE a.employee_id = ? AND a.deleted_at IS NULL ORDER BY a.asset_tag').all(e.id),
      assetHistory: db.prepare(`SELECT g.*, a.asset_tag, a.name AS asset_name FROM asset_assignments g JOIN assets a ON a.id = g.asset_id
        WHERE g.employee_id = ? ORDER BY g.assigned_on DESC, g.id DESC`).all(e.id),
      files: db.prepare('SELECT f.id, f.label, f.filename, f.mime, f.size, f.created_at, u.name AS user_name FROM employee_files f LEFT JOIN users u ON u.id = f.user_id WHERE f.employee_id = ? AND f.deleted_at IS NULL ORDER BY f.id DESC').all(e.id),
      history: db.prepare('SELECT h.*, u.name AS user_name FROM employee_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.employee_id = ? ORDER BY h.id DESC LIMIT 200').all(e.id)
        .map((h) => ({ ...h, changes: JSON.parse(h.changes) })),
    };
  }

  app.get('/api/employees/meta', ...viewers, (req, res) => {
    const departments = db.prepare("SELECT DISTINCT department AS d FROM employees WHERE department <> '' AND deleted_at IS NULL ORDER BY d COLLATE NOCASE").all().map((r) => r.d);
    const fromOptions = db.prepare("SELECT label FROM options WHERE kind = 'department' AND archived = 0 ORDER BY label").all().map((r) => r.label);
    const designations = db.prepare("SELECT DISTINCT designation AS d FROM employees WHERE designation <> '' AND deleted_at IS NULL ORDER BY d COLLATE NOCASE").all().map((r) => r.d);
    const counts = db.prepare('SELECT status, COUNT(*) AS n FROM employees WHERE deleted_at IS NULL GROUP BY status').all();
    res.json({
      statuses: EMPLOYEE_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })),
      departments: [...new Set([...fromOptions, ...departments])].sort((a, b) => a.localeCompare(b)),
      designations,
      counts: Object.fromEntries(counts.map((c) => [c.status, c.n])),
      nextCode: nextCode(),
      logins: db.prepare('SELECT u.id, u.name, u.email FROM users u WHERE u.active = 1 AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id AND e.deleted_at IS NULL) ORDER BY u.name').all(),
    });
  });

  app.get('/api/employees', ...viewers, wrap((req, res) => res.json(list(req.query))));

  app.post('/api/employees', ...admins, wrap((req, res) => {
    const v = validateEmployee(req.body ?? {});
    const created = tx(db, () => {
      const code = v.emp_code || nextCode();
      if (codeTaken(code)) throw new HttpError(409, `Employee ID ${code} is already used.`, { field: 'emp_code' });
      checkUserLink(v.user_id);
      const row = { ...Object.fromEntries(FIELDS.map((f) => [f, v[f] ?? null])), emp_code: code };
      for (const k of ['email', 'phone', 'department', 'designation', 'emergency_contact', 'address', 'notes']) row[k] = row[k] ?? '';
      row.status = row.status ?? 'active';
      const t = now();
      const r = db.prepare(`INSERT INTO employees (${FIELDS.join(',')}, created_by, created_at, updated_at) VALUES (${FIELDS.map(() => '?').join(',')}, ?, ?, ?)`)
        .run(...FIELDS.map((f) => row[f]), req.user.id, t, t);
      const id = Number(r.lastInsertRowid);
      if (req.body?.onboarding !== false) addChecklist(id, 'onboarding', ONBOARDING);
      if (LEFT.has(row.status)) addChecklist(id, 'offboarding', OFFBOARDING);
      history(id, req.user.id, 'created', { emp_code: code, name: row.name });
      return id;
    });
    audit(req, 'employee.created', `employee:${created}`, { name: v.name });
    res.status(201).json(detail(created));
  }));

  app.get('/api/employees/:id(\\d+)', requireAuth, wrap((req, res) => {
    const e = load(req.params.id);
    if (!canView(req.user) && e.user_id !== req.user.id) return deny(req, res);
    if (e.deleted_at && !canView(req.user)) throw new HttpError(404, 'Employee not found.');
    res.json(detail(e.id));
  }));

  /** The signed-in person's own profile and equipment (members see only this). */
  app.get('/api/me/employee', requireAuth, wrap((req, res) => {
    const e = db.prepare('SELECT id FROM employees WHERE user_id = ? AND deleted_at IS NULL').get(req.user.id);
    res.json(e ? detail(e.id) : { employee: null, assets: [] });
  }));

  app.patch('/api/employees/:id(\\d+)', ...admins, wrap((req, res) => {
    const body = req.body ?? {};
    if (!Number.isInteger(body.version)) throw new HttpError(400, 'Missing version.');
    const v = validateEmployee(body, { partial: true });
    const result = tx(db, () => {
      const e = load(req.params.id);
      if (e.deleted_at) throw new HttpError(409, 'This employee was removed. Restore them first.');
      if (e.version !== body.version) throw new HttpError(409, 'Someone else changed this employee. Reload to see their changes.', { current: detail(e.id) });
      if (v.emp_code !== undefined) {
        if (!v.emp_code) delete v.emp_code;
        else if (codeTaken(v.emp_code, e.id)) throw new HttpError(409, `Employee ID ${v.emp_code} is already used.`, { field: 'emp_code' });
      }
      if (v.user_id !== undefined) checkUserLink(v.user_id, e.id);
      const changes = {};
      for (const [k, val] of Object.entries(v)) if (e[k] !== val) changes[k] = { from: e[k], to: val };
      if (!Object.keys(changes).length) return { id: e.id, changes };
      if (changes.status && LEFT.has(changes.status.to) && !changes.leaving_date && !e.leaving_date && v.leaving_date === undefined) {
        v.leaving_date = new Date(now()).toISOString().slice(0, 10);
        changes.leaving_date = { from: null, to: v.leaving_date };
      }
      const keys = Object.keys(changes);
      db.prepare(`UPDATE employees SET ${keys.map((k) => `${k} = ?`).join(', ')}, version = version + 1, updated_at = ? WHERE id = ?`)
        .run(...keys.map((k) => changes[k].to), now(), e.id);
      // Leaving the company: an offboarding checklist (once), starting with the assets they still hold.
      if (changes.status && LEFT.has(changes.status.to) && !db.prepare("SELECT 1 FROM employee_checklist WHERE employee_id = ? AND kind = 'offboarding'").get(e.id)) {
        addChecklist(e.id, 'offboarding', OFFBOARDING);
      }
      history(e.id, req.user.id, 'updated', changes);
      return { id: e.id, changes };
    });
    if (Object.keys(result.changes).length) audit(req, 'employee.updated', `employee:${result.id}`, { fields: Object.keys(result.changes) });
    res.json(detail(result.id));
  }));

  app.delete('/api/employees/:id(\\d+)', ...admins, wrap((req, res) => {
    const e = tx(db, () => {
      const x = load(req.params.id);
      if (x.deleted_at) return x;
      const held = db.prepare('SELECT COUNT(*) AS n FROM assets WHERE employee_id = ? AND deleted_at IS NULL').get(x.id).n;
      if (held) throw new HttpError(409, `${x.name} still holds ${held} asset${held === 1 ? '' : 's'}. Record the return first.`);
      db.prepare('UPDATE employees SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?').run(now(), req.user.id, x.id);
      history(x.id, req.user.id, 'deleted');
      return x;
    });
    audit(req, 'employee.deleted', `employee:${e.id}`, { name: e.name });
    res.json({ ok: true });
  }));

  app.post('/api/employees/:id(\\d+)/restore', ...admins, wrap((req, res) => {
    const e = tx(db, () => {
      const x = load(req.params.id);
      if (!x.deleted_at) return x;
      if (x.user_id && db.prepare('SELECT 1 FROM employees WHERE user_id = ? AND id <> ? AND deleted_at IS NULL').get(x.user_id, x.id)) {
        db.prepare('UPDATE employees SET user_id = NULL WHERE id = ?').run(x.id);
      }
      db.prepare('UPDATE employees SET deleted_at = NULL, deleted_by = NULL, version = version + 1 WHERE id = ?').run(x.id);
      history(x.id, req.user.id, 'restored');
      return x;
    });
    audit(req, 'employee.restored', `employee:${e.id}`, { name: e.name });
    res.json(detail(e.id));
  }));

  // ---------- checklists ----------
  app.post('/api/employees/:id(\\d+)/checklist', ...viewers, wrap((req, res) => {
    const e = load(req.params.id);
    const kind = req.body?.kind;
    const label = str(req.body?.label, 160);
    if (!['onboarding', 'offboarding'].includes(kind)) throw new HttpError(400, 'Choose onboarding or offboarding.');
    if (!label) throw new HttpError(400, 'Write the step.', { field: 'label' });
    tx(db, () => {
      const pos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM employee_checklist WHERE employee_id = ? AND kind = ?').get(e.id, kind).p;
      db.prepare('INSERT INTO employee_checklist (employee_id, kind, label, position, created_at) VALUES (?,?,?,?,?)').run(e.id, kind, label, pos, now());
      history(e.id, req.user.id, 'checklist_added', { kind, label });
    });
    res.status(201).json(detail(e.id));
  }));

  app.patch('/api/employees/:id(\\d+)/checklist/:item(\\d+)', ...viewers, wrap((req, res) => {
    const e = load(req.params.id);
    const item = db.prepare('SELECT * FROM employee_checklist WHERE id = ? AND employee_id = ?').get(Number(req.params.item), e.id);
    if (!item) throw new HttpError(404, 'Step not found.');
    const done = req.body?.done === true;
    if (done !== Boolean(item.done_at)) {
      tx(db, () => {
        db.prepare('UPDATE employee_checklist SET done_at = ?, done_by = ? WHERE id = ?').run(done ? now() : null, done ? req.user.id : null, item.id);
        history(e.id, req.user.id, done ? 'checklist_done' : 'checklist_undone', { kind: item.kind, label: item.label });
      });
    }
    res.json(detail(e.id));
  }));

  // ---------- documents ----------
  app.post('/api/employees/:id(\\d+)/files', ...admins, wrap((req, res) => {
    const e = load(req.params.id);
    if (e.deleted_at) throw new HttpError(409, 'This employee was removed. Restore them first.');
    const file = checkUpload(req.body ?? {});
    const label = str(req.body?.label, 80);
    if (db.prepare('SELECT COUNT(*) AS n FROM employee_files WHERE employee_id = ? AND deleted_at IS NULL').get(e.id).n >= MAX_FILES) throw new HttpError(409, `At most ${MAX_FILES} documents per employee.`);
    const key = `${crypto.randomUUID()}.${file.ext}`;
    const sha = crypto.createHash('sha256').update(file.bytes).digest('hex');
    const fd = fs.openSync(path.join(fileDir, key), 'wx', 0o600);
    try { fs.writeSync(fd, file.bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try {
      tx(db, () => {
        db.prepare('INSERT INTO employee_files (employee_id, user_id, label, filename, mime, size, storage_key, sha256, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(e.id, req.user.id, label, file.filename, file.mime, file.bytes.length, key, sha, now());
        history(e.id, req.user.id, 'file_added', { file: file.filename, label });
      });
    } catch (err) { fs.rmSync(path.join(fileDir, key), { force: true }); throw err; }
    audit(req, 'employee.file_added', `employee:${e.id}`, { filename: file.filename, size: file.bytes.length, sha256: sha });
    res.status(201).json(detail(e.id));
  }));

  const loadFile = (id) => {
    const f = db.prepare('SELECT * FROM employee_files WHERE id = ?').get(Number(id));
    if (!f || f.deleted_at) throw new HttpError(404, 'Document not found.');
    return f;
  };
  app.get('/api/employee-files/:id(\\d+)', requireAuth, wrap((req, res) => {
    const f = loadFile(req.params.id);
    const owner = db.prepare('SELECT user_id FROM employees WHERE id = ?').get(f.employee_id);
    if (!canView(req.user) && owner?.user_id !== req.user.id) return deny(req, res);
    const p = path.join(fileDir, f.storage_key);
    if (!fs.existsSync(p)) throw new HttpError(410, 'This file is missing from the server storage.');
    const inline = req.query.inline === '1' && (TYPES[extOf(f.filename)]?.image || f.mime === 'application/pdf');
    const ascii = f.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Length', f.size);
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    fs.createReadStream(p).pipe(res);
  }));
  app.delete('/api/employee-files/:id(\\d+)', ...admins, wrap((req, res) => {
    const f = loadFile(req.params.id);
    tx(db, () => {
      db.prepare('UPDATE employee_files SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(now(), req.user.id, f.id);
      history(f.employee_id, req.user.id, 'file_removed', { file: f.filename });
    });
    audit(req, 'employee.file_removed', `employee:${f.employee_id}`, { filename: f.filename });
    res.json(detail(f.employee_id));
  }));

  // ---------- export ----------
  app.get('/api/employees/export', ...viewers, wrap(async (req, res) => {
    const rows = list(req.query);
    const format = req.query.format ?? 'xlsx';
    const header = ['Employee ID', 'Name', 'Department', 'Designation', 'Status', 'Joining date', 'Leaving date', 'Email', 'Phone', 'Assets held', 'Opsly login'];
    const data = rows.map((e) => [e.emp_code, e.name, e.department, e.designation, STATUS_LABEL[e.status], e.joining_date ?? '', e.leaving_date ?? '', e.email, e.phone, e.asset_count, e.user_email ?? '']);
    const stamp = new Date(now()).toISOString().slice(0, 10);
    audit(req, 'employee.exported', null, { format, count: rows.length });
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="opsly-employees-${stamp}.csv"`);
      return res.send(`\ufeff${[header, ...data].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`);
    }
    if (format === 'pdf') {
      const pdf = await tablePdf({
        title: 'Employees', subtitle: `${rows.length} ${rows.length === 1 ? 'person' : 'people'}`,
        sections: [{ columns: [
          { h: 'ID', w: 0.09 }, { h: 'Name', w: 0.17 }, { h: 'Department', w: 0.13 }, { h: 'Designation', w: 0.14 }, { h: 'Status', w: 0.09 },
          { h: 'Joined', w: 0.09 }, { h: 'Email', w: 0.16 }, { h: 'Phone', w: 0.08 }, { h: 'Assets', w: 0.05, align: 'right' },
        ], rows: data.map((r) => [r[0], r[1], r[2], r[3], r[4], r[5], r[7], r[8], r[9]]), empty: 'No employees match.' }],
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="opsly-employees-${stamp}.pdf"`);
      return res.send(pdf);
    }
    if (format !== 'xlsx') throw new HttpError(400, 'Unknown export format.');
    const buf = await writeXlsx({ sheetName: 'Employees', header, rows: data, widths: [12, 24, 18, 20, 12, 12, 12, 26, 16, 10, 26] });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="opsly-employees-${stamp}.xlsx"`);
    res.send(buf);
  }));
}
