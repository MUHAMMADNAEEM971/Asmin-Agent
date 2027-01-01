// Invoice and receipt files on utility bills. Same rules as expense receipts: people with Expenses
// access can view and download, "Can edit" adds and removes. Files are checked by type and size,
// stored under a random name, and removing only hides them (restore brings them back).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError } from '../tasks.js';
import { checkUpload, TYPES } from './attachments.js';
import { expenseAccess } from '../access.js';

const MAX_FILES = 10;
const extOf = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '');

export function mountBillFiles(app, { db, dir, audit, wrap, requireAuth, tx, now }) {
  const need = (level) => (req, res, next) => {
    const a = expenseAccess(req.user);
    if (a === 'edit' || (level === 'view' && a === 'view')) return next();
    audit(req, 'access.denied', req.originalUrl, { method: req.method });
    res.status(403).json({ error: a === 'view' ? 'You can view bills but not change them.' : 'You do not have permission to do this.' });
  };
  const viewers = [requireAuth, need('view')];
  const editors = [requireAuth, need('edit')];
  const fileDir = path.join(dir, 'bill-files');
  fs.mkdirSync(fileDir, { recursive: true, mode: 0o700 });

  const loadBill = (id) => {
    const b = db.prepare('SELECT * FROM bills WHERE id = ?').get(Number(id));
    if (!b) throw new HttpError(404, 'Bill not found.');
    return b;
  };
  const loadFile = (id) => {
    const f = db.prepare('SELECT * FROM bill_files WHERE id = ?').get(Number(id));
    if (!f) throw new HttpError(404, 'File not found.');
    return f;
  };
  const filesOf = (billId) => db.prepare(`SELECT f.id, f.bill_id, f.filename, f.mime, f.size, f.created_at, f.deleted_at, u.name AS user_name
    FROM bill_files f LEFT JOIN users u ON u.id = f.user_id WHERE f.bill_id = ? ORDER BY f.id`).all(billId)
    .map((f) => ({ ...f, image: !!TYPES[extOf(f.filename)]?.image }));

  app.get('/api/bills/:id(\\d+)/files', ...viewers, wrap((req, res) => {
    const b = loadBill(req.params.id);
    const all = filesOf(b.id);
    res.json({ files: all.filter((f) => !f.deleted_at), removed: all.filter((f) => f.deleted_at) });
  }));

  app.post('/api/bills/:id(\\d+)/files', ...editors, wrap((req, res) => {
    const b = loadBill(req.params.id);
    if (b.deleted_at) throw new HttpError(409, 'This bill was removed. Restore it first.');
    const file = checkUpload(req.body ?? {});
    const count = db.prepare('SELECT COUNT(*) AS n FROM bill_files WHERE bill_id = ? AND deleted_at IS NULL').get(b.id).n;
    if (count >= MAX_FILES) throw new HttpError(409, `A bill can have at most ${MAX_FILES} files.`);
    const key = `${crypto.randomUUID()}.${file.ext}`;
    const sha = crypto.createHash('sha256').update(file.bytes).digest('hex');
    const fd = fs.openSync(path.join(fileDir, key), 'wx', 0o600);
    try { fs.writeSync(fd, file.bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    let id;
    try {
      id = tx(db, () => Number(db.prepare('INSERT INTO bill_files (bill_id, user_id, filename, mime, size, storage_key, sha256, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(b.id, req.user.id, file.filename, file.mime, file.bytes.length, key, sha, now()).lastInsertRowid));
    } catch (err) { fs.rmSync(path.join(fileDir, key), { force: true }); throw err; }
    audit(req, 'bill.file_added', `bill:${b.id}`, { id, filename: file.filename, size: file.bytes.length, sha256: sha });
    res.status(201).json({ file: filesOf(b.id).find((f) => f.id === id) });
  }));

  app.get('/api/bill-files/:id(\\d+)', ...viewers, wrap((req, res) => {
    const f = loadFile(req.params.id);
    const p = path.join(fileDir, f.storage_key);
    if (!fs.existsSync(p)) throw new HttpError(410, 'This file is missing from the server storage.');
    const inline = req.query.inline === '1' && (TYPES[extOf(f.filename)]?.image || f.mime === 'application/pdf');
    const ascii = f.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Length', f.size);
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
    res.setHeader('Content-Security-Policy', inline && f.mime === 'application/pdf'
      ? "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'"
      : "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    fs.createReadStream(p).pipe(res);
  }));

  app.delete('/api/bill-files/:id(\\d+)', ...editors, wrap((req, res) => {
    const f = loadFile(req.params.id);
    if (f.deleted_at) throw new HttpError(409, 'This file was already removed.');
    db.prepare('UPDATE bill_files SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(now(), req.user.id, f.id);
    audit(req, 'bill.file_removed', `bill:${f.bill_id}`, { id: f.id, filename: f.filename });
    res.json({ ok: true });
  }));

  app.post('/api/bill-files/:id(\\d+)/restore', ...editors, wrap((req, res) => {
    const f = loadFile(req.params.id);
    if (!f.deleted_at) throw new HttpError(409, 'This file is not removed.');
    db.prepare('UPDATE bill_files SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(f.id);
    audit(req, 'bill.file_restored', `bill:${f.bill_id}`, { id: f.id, filename: f.filename });
    res.json({ file: filesOf(f.bill_id).find((x) => x.id === f.id) });
  }));
}
