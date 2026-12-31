// Release detection and storage health.
// - GET /api/version: a build id made from the front-end files. Open pages compare it with the one
//   they loaded and offer a refresh, so a new release shows up without signing in again.
// - GET /api/system/storage (admins): where the database lives and how many restarts it has
//   survived. If the restart count drops back to 1 after an update, the update replaced the data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { listBackups } from '../storage.js';

export function buildId(dir) {
  const hash = crypto.createHash('sha256');
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else { hash.update(path.relative(dir, p)); hash.update(fs.readFileSync(p)); }
    }
  };
  try { walk(dir); } catch { hash.update(String(Date.now())); }
  return hash.digest('hex').slice(0, 12);
}

/** Called once per server start (from server/index.js), never from tests that create many apps. */
export function recordBoot(db, now = Date.now()) {
  const get = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
  const set = (k, v) => db.prepare(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, NULL, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(k, String(v), now);
  const count = Number(get('boot_count') || 0) + 1;
  set('boot_count', count);
  if (!get('first_boot')) set('first_boot', now);
  // A random name for this database, made once. Public (it reveals nothing), so anyone can check
  // from outside that an update kept the same database: the id must not change.
  if (!get('data_id')) set('data_id', crypto.randomBytes(6).toString('hex'));
  set('last_boot', now);
  return count;
}

export function mountSystem(app, { db, wrap, requireAuth, requireRole, publicDir, storageInfo, audit }) {
  const build = buildId(publicDir);
  app.get('/api/version', wrap((req, res) => {
    const get = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
    res.json({
      build,
      data: { id: get('data_id') ?? null, starts: Number(get('boot_count') || 0), safe: storageInfo ? Boolean(storageInfo.persistent) : null },
    });
  }));

  app.get('/api/system/storage', requireAuth, requireRole('admin'), wrap((req, res) => {
    const get = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
    let size = null;
    const file = storageInfo?.dbPath;
    try { if (file && file !== ':memory:') size = fs.statSync(file).size; } catch { size = null; }
    res.json({
      dbPath: file ?? null,
      persistent: storageInfo ? Boolean(storageInfo.persistent) : null,
      sizeBytes: size,
      restarts: Number(get('boot_count') || 0),
      firstStart: Number(get('first_boot') || 0) || null,
      lastStart: Number(get('last_boot') || 0) || null,
      oldestRecord: db.prepare('SELECT MIN(created_at) AS t FROM audit_log').get().t ?? null,
      dataId: get('data_id') ?? null,
      backups: listBackups(file).map(({ name, sizeBytes }) => ({ name, sizeBytes })),
      build,
    });
  }));
  // The whole database as one file (accounts, tasks, expenses, settings, history). Made with
  // VACUUM INTO, so it is a consistent copy even while people are working. Audited.
  app.get('/api/system/backup', requireAuth, requireRole('admin'), wrap((req, res) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-dl-'));
    const file = path.join(dir, 'backup.db');
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    audit?.(req, 'backup.downloaded', 'database', { sizeBytes: fs.statSync(file).size });
    res.setHeader('Cache-Control', 'no-store');
    res.download(file, `opsly-backup-${new Date().toISOString().slice(0, 10)}.db`, () => fs.rmSync(dir, { recursive: true, force: true }));
  }));
  return { build };
}
