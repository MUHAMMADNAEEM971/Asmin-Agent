// Announcements: admins and managers post notices (office closed Friday, new wifi password policy...);
// everyone sees current ones on Home until they dismiss them or the notice expires.
import { HttpError } from '../tasks.js';
import { has, text, longText, date } from '../fields.js';

export function mountAnnouncements(app, { db, audit, wrap, requireAuth, requireRole, now, notify }) {
  const staff = [requireAuth, requireRole('admin', 'manager')];
  const today = (q) => (q?.today && /^\d{4}-\d{2}-\d{2}$/.test(q.today) ? q.today : new Date(now()).toISOString().slice(0, 10));
  const LIST = `SELECT a.*, u.name AS author FROM announcements a LEFT JOIN users u ON u.id = a.created_by`;
  function validate(b, partial) {
    const v = {};
    if (!partial || has(b, 'title')) { v.title = text(b.title, 120); if (!v.title) throw new HttpError(400, 'Give the announcement a title.', { field: 'title' }); }
    if (has(b, 'body')) v.body = longText(b.body, 4000);
    if (has(b, 'pinned')) v.pinned = b.pinned ? 1 : 0;
    if (has(b, 'expires_on')) v.expires_on = date(b.expires_on, 'expires_on');
    return v;
  }

  // Current notices for me, with whether I have dismissed each one.
  app.get('/api/announcements', requireAuth, wrap((req, res) => {
    const t = today(req.query);
    const all = req.query.all === '1' && ['admin', 'manager'].includes(req.user.role);
    res.json(db.prepare(`${LIST.replace('FROM announcements a', ', r.read_at FROM announcements a LEFT JOIN announcement_reads r ON r.announcement_id = a.id AND r.user_id = ?')}
      WHERE a.deleted_at IS NULL ${all ? '' : 'AND (a.expires_on IS NULL OR a.expires_on >= ?)'} ORDER BY a.pinned DESC, a.id DESC LIMIT 100`)
      .all(req.user.id, ...(all ? [] : [t])).map((a) => ({ ...a, pinned: !!a.pinned, expired: Boolean(a.expires_on && a.expires_on < t) })));
  }));
  app.post('/api/announcements', ...staff, wrap((req, res) => {
    const v = validate(req.body ?? {}, false);
    if (v.expires_on && v.expires_on < today(req.query)) throw new HttpError(400, 'The end date is in the past.', { field: 'expires_on' });
    const t = now();
    const r = db.prepare('INSERT INTO announcements (title, body, pinned, expires_on, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
      .run(v.title, v.body ?? '', v.pinned ?? 0, v.expires_on ?? null, req.user.id, t, t);
    audit(req, 'announcement.created', `announcement:${r.lastInsertRowid}`, { title: v.title });
    const everyone = db.prepare('SELECT id FROM users WHERE active = 1').all().map((u) => u.id);
    notify(everyone, { taskId: null, kind: 'announcement', message: `Announcement: ${v.title}`, actorId: req.user.id });
    res.status(201).json(db.prepare(`${LIST} WHERE a.id = ?`).get(Number(r.lastInsertRowid)));
  }));
  app.patch('/api/announcements/:id(\\d+)', ...staff, wrap((req, res) => {
    const b = req.body ?? {};
    if (!Number.isInteger(b.version)) throw new HttpError(400, 'Missing version.');
    const cur = db.prepare('SELECT * FROM announcements WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
    if (!cur) throw new HttpError(404, 'Announcement not found.');
    if (cur.version !== b.version) throw new HttpError(409, 'Someone else changed this announcement. Reload to see their changes.');
    const v = validate(b, true);
    const keys = Object.keys(v);
    if (keys.length) db.prepare(`UPDATE announcements SET ${keys.map((k) => `${k} = ?`).join(', ')}, version = version + 1, updated_at = ? WHERE id = ?`).run(...keys.map((k) => v[k]), now(), cur.id);
    audit(req, 'announcement.updated', `announcement:${cur.id}`, { fields: keys });
    res.json(db.prepare(`${LIST} WHERE a.id = ?`).get(cur.id));
  }));
  app.delete('/api/announcements/:id(\\d+)', ...staff, wrap((req, res) => {
    const cur = db.prepare('SELECT * FROM announcements WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
    if (!cur) throw new HttpError(404, 'Announcement not found.');
    db.prepare('UPDATE announcements SET deleted_at = ?, deleted_by = ?, version = version + 1 WHERE id = ?').run(now(), req.user.id, cur.id);
    audit(req, 'announcement.deleted', `announcement:${cur.id}`, { title: cur.title });
    res.json({ ok: true });
  }));
  // Dismiss a notice for me only.
  app.post('/api/announcements/:id(\\d+)/read', requireAuth, wrap((req, res) => {
    const cur = db.prepare('SELECT id FROM announcements WHERE id = ? AND deleted_at IS NULL').get(Number(req.params.id));
    if (!cur) throw new HttpError(404, 'Announcement not found.');
    db.prepare('INSERT OR IGNORE INTO announcement_reads (announcement_id, user_id, read_at) VALUES (?,?,?)').run(cur.id, req.user.id, now());
    res.json({ ok: true });
  }));
}
