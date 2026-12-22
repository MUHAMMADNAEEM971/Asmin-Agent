// File attachments on tasks. Files arrive as base64 inside JSON (the API is JSON-only for CSRF
// safety), are checked by their real content, and stored on disk next to the database under a
// random name. Removing a file is a soft delete: it can be restored and its history is kept.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HttpError, canEdit, addHistory } from '../tasks.js';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES_PER_TASK = 50;

// Allowed types by extension, with how to recognise the real content.
const PK = (b) => b.length > 3 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
const OLE = (b) => b.length > 7 && b.readUInt32BE(0) === 0xd0cf11e0 && b.readUInt32BE(4) === 0xa1b11ae1;
const starts = (sig) => (b) => b.length >= sig.length && sig.every((x, i) => b[i] === x);
const isText = (b) => {
  if (b.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch { return false; }
};
export const TYPES = {
  png: { mime: 'image/png', check: starts([0x89, 0x50, 0x4e, 0x47]), image: true },
  jpg: { mime: 'image/jpeg', check: starts([0xff, 0xd8, 0xff]), image: true },
  jpeg: { mime: 'image/jpeg', check: starts([0xff, 0xd8, 0xff]), image: true },
  gif: { mime: 'image/gif', check: starts([0x47, 0x49, 0x46, 0x38]), image: true },
  webp: { mime: 'image/webp', check: (b) => b.length > 11 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP', image: true },
  pdf: { mime: 'application/pdf', check: starts([0x25, 0x50, 0x44, 0x46]) },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', check: PK },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', check: PK },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', check: PK },
  odt: { mime: 'application/vnd.oasis.opendocument.text', check: PK },
  ods: { mime: 'application/vnd.oasis.opendocument.spreadsheet', check: PK },
  zip: { mime: 'application/zip', check: PK },
  doc: { mime: 'application/msword', check: OLE },
  xls: { mime: 'application/vnd.ms-excel', check: OLE },
  txt: { mime: 'text/plain; charset=utf-8', check: isText },
  csv: { mime: 'text/csv; charset=utf-8', check: isText },
  md: { mime: 'text/markdown; charset=utf-8', check: isText },
  json: { mime: 'application/json', check: isText },
  log: { mime: 'text/plain; charset=utf-8', check: isText },
  eml: { mime: 'message/rfc822', check: isText },
};
export const ALLOWED_EXTENSIONS = Object.keys(TYPES);

const extOf = (name) => (path.extname(name).slice(1) || '').toLowerCase();

/** A safe display name: no folders, no control characters, at most 150 characters. */
export function cleanFilename(name) {
  const base = String(name ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').replace(/\s+/g, ' ').trim();
  if (!base || base === '.' || base === '..') return '';
  if (base.length <= 150) return base;
  const ext = path.extname(base).slice(0, 12);
  return base.slice(0, 150 - ext.length) + ext;
}

/** Check name, size and content. Returns { filename, ext, mime, bytes } or throws HttpError. */
export function checkUpload({ filename, data }) {
  const name = cleanFilename(filename);
  if (!name) throw new HttpError(400, 'The file needs a name.', { field: 'file' });
  const ext = extOf(name);
  const type = TYPES[ext];
  if (!type) throw new HttpError(415, `Files of type .${ext || '?'} are not allowed. Allowed: images, PDF, Word, Excel, PowerPoint, text, CSV, ZIP.`, { field: 'file' });
  if (typeof data !== 'string' || !data) throw new HttpError(400, 'The file is empty.', { field: 'file' });
  if (data.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4) throw new HttpError(413, 'Files can be at most 10 MB.', { field: 'file' });
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new HttpError(400, 'The file could not be read. Please try again.', { field: 'file' });
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length) throw new HttpError(400, 'The file is empty.', { field: 'file' });
  if (bytes.length > MAX_FILE_BYTES) throw new HttpError(413, 'Files can be at most 10 MB.', { field: 'file' });
  if (!type.check(bytes)) throw new HttpError(415, `This file's content does not look like a .${ext} file, so it was not uploaded.`, { field: 'file' });
  return { filename: name, ext, mime: type.mime, bytes };
}

export function mountAttachments(app, { db, dir, audit, wrap, requireAuth, tx, now, notify }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fileFor = (key) => path.join(dir, key);

  const loadTask = (id) => {
    const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id));
    if (!t) throw new HttpError(404, 'Task not found.');
    return t;
  };
  const loadAttachment = (id) => {
    const a = db.prepare('SELECT * FROM attachments WHERE id = ?').get(Number(id));
    if (!a) throw new HttpError(404, 'File not found.');
    return a;
  };
  const listFor = (taskId) => db.prepare(`SELECT a.id, a.task_id, a.user_id, u.name AS user_name, a.filename, a.mime, a.size, a.created_at, a.deleted_at
    FROM attachments a LEFT JOIN users u ON u.id = a.user_id WHERE a.task_id = ? ORDER BY a.id`).all(taskId)
    .map((a) => ({ ...a, image: !!TYPES[extOf(a.filename)]?.image }));
  const canRemove = (user, a, t) => user.role !== 'member' || a.user_id === user.id || canEdit(user, t);

  // Used by GET /api/tasks/:id.
  app.locals.attachmentsFor = (taskId) => listFor(taskId).filter((a) => !a.deleted_at);

  app.get('/api/tasks/:id/attachments', requireAuth, wrap((req, res) => {
    const t = loadTask(req.params.id);
    const all = listFor(t.id);
    res.json({ attachments: all.filter((a) => !a.deleted_at), removed: all.filter((a) => a.deleted_at), maxBytes: MAX_FILE_BYTES, allowed: ALLOWED_EXTENSIONS });
  }));

  app.post('/api/tasks/:id/attachments', requireAuth, wrap((req, res) => {
    const t = loadTask(req.params.id);
    if (t.deleted_at) throw new HttpError(409, 'This task is in the trash. Restore it first.');
    if (!canEdit(req.user, t)) throw new HttpError(403, 'Only the task creator, its assignee or a manager can add files.');
    const file = checkUpload(req.body ?? {});
    const count = db.prepare('SELECT COUNT(*) AS n FROM attachments WHERE task_id = ? AND deleted_at IS NULL').get(t.id).n;
    if (count >= MAX_FILES_PER_TASK) throw new HttpError(409, `A task can have at most ${MAX_FILES_PER_TASK} files. Remove one first.`);
    const key = `${crypto.randomUUID()}.${file.ext}`;
    const sha = crypto.createHash('sha256').update(file.bytes).digest('hex');
    // Write the bytes first (fsync'd), then the row; if the row fails the file is removed.
    const fd = fs.openSync(fileFor(key), 'wx', 0o600);
    try { fs.writeSync(fd, file.bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    let id;
    try {
      id = tx(db, () => {
        const r = db.prepare('INSERT INTO attachments (task_id, user_id, filename, mime, size, storage_key, sha256, created_at) VALUES (?,?,?,?,?,?,?,?)')
          .run(t.id, req.user.id, file.filename, file.mime, file.bytes.length, key, sha, now());
        addHistory(db, t.id, req.user.id, 'file_added', { file: file.filename, size: file.bytes.length });
        db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now(), t.id);
        return Number(r.lastInsertRowid);
      });
    } catch (err) {
      fs.rmSync(fileFor(key), { force: true });
      throw err;
    }
    notify([t.assignee_id, t.created_by], { taskId: t.id, kind: 'file', message: `${req.user.name} added "${file.filename}" to "${t.title}"`, actorId: req.user.id });
    audit(req, 'attachment.added', `task:${t.id}`, { id, filename: file.filename, size: file.bytes.length, sha256: sha });
    res.status(201).json({ attachment: listFor(t.id).find((a) => a.id === id) });
  }));

  // Download (or show inline for images and PDFs). Deleted files can still be fetched by
  // managers and admins, so nothing is lost.
  app.get('/api/attachments/:id', requireAuth, wrap((req, res) => {
    const a = loadAttachment(req.params.id);
    if (a.deleted_at && req.user.role === 'member') throw new HttpError(404, 'File not found.');
    const p = fileFor(a.storage_key);
    if (!fs.existsSync(p)) throw new HttpError(410, 'This file is missing from the server storage.');
    const type = TYPES[extOf(a.filename)];
    const inline = req.query.inline === '1' && (type?.image || a.mime === 'application/pdf');
    const ascii = a.filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', a.mime);
    res.setHeader('Content-Length', a.size);
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
    // Sandboxed so a file can never run script on this site. Browsers' PDF viewers refuse to work
    // inside a sandbox, so a PDF shown inline gets a strict policy without it (its content was checked).
    res.setHeader('Content-Security-Policy', inline && a.mime === 'application/pdf'
      ? "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'"
      : "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, no-store');
    fs.createReadStream(p).pipe(res);
  }));

  app.delete('/api/attachments/:id', requireAuth, wrap((req, res) => {
    const a = loadAttachment(req.params.id);
    const t = loadTask(a.task_id);
    if (a.deleted_at) throw new HttpError(409, 'This file was already removed.');
    if (!canRemove(req.user, a, t)) throw new HttpError(403, 'Only the person who added the file, the task owner or a manager can remove it.');
    tx(db, () => {
      db.prepare('UPDATE attachments SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(now(), req.user.id, a.id);
      addHistory(db, t.id, req.user.id, 'file_removed', { file: a.filename });
    });
    audit(req, 'attachment.removed', `task:${t.id}`, { id: a.id, filename: a.filename });
    res.json({ ok: true });
  }));

  app.post('/api/attachments/:id/restore', requireAuth, wrap((req, res) => {
    const a = loadAttachment(req.params.id);
    const t = loadTask(a.task_id);
    if (!a.deleted_at) throw new HttpError(409, 'This file is not removed.');
    if (t.deleted_at) throw new HttpError(409, 'Restore the task from the trash first.');
    if (!canRemove(req.user, a, t)) throw new HttpError(403, 'You do not have permission to restore this file.');
    tx(db, () => {
      db.prepare('UPDATE attachments SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(a.id);
      addHistory(db, t.id, req.user.id, 'file_restored', { file: a.filename });
    });
    audit(req, 'attachment.restored', `task:${t.id}`, { id: a.id, filename: a.filename });
    res.json({ attachment: listFor(t.id).find((x) => x.id === a.id) });
  }));
}
