import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, tx } from './db.js';
import {
  hashPassword, verifyPassword, DUMMY_HASH, newToken, sha256, passwordProblem,
  parseCookies, securityHeaders, rateLimiter,
} from './security.js';
import {
  HttpError, validateTask, rowToTask, canEdit, canDelete, addHistory, insertTask, applyUpdate,
  isValidDate, csvCell, STATUSES, PRIORITIES, CATEGORIES, RECURRENCES,
} from './tasks.js';
import { TEMPLATES } from './templates.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIN = 60 * 1000;

export function createApp({
  dbPath = path.join(__dirname, '..', 'data', 'asmin.db'),
  idleTimeoutMs = 2 * 60 * MIN,
  absoluteTimeoutMs = 12 * 60 * MIN,
  maxFailedLogins = 5,
  lockMs = 15 * MIN,
  loginRateLimit = 20,
  secureCookies = false,
} = {}) {
  const db = openDb(dbPath);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
  app.use(securityHeaders);
  app.use(express.json({ limit: '100kb' }));

  // ---------- helpers ----------
  // Same-origin check by host name and port. The scheme is not compared, because
  // behind an HTTPS proxy (Hostinger, Render, nginx) the app itself sees plain http.
  function sameOrigin(origin, req) {
    let host;
    try { host = new URL(origin).host.toLowerCase(); } catch { return false; }
    const allowed = [req.get('host')];
    if (app.get('trust proxy')) allowed.push(req.get('x-forwarded-host'));
    if (process.env.APP_ORIGIN) {
      try { allowed.push(new URL(process.env.APP_ORIGIN).host); } catch { /* ignore bad value */ }
    }
    return allowed.some((a) => a && a.split(',')[0].trim().toLowerCase() === host);
  }

  const now = () => Date.now();
  const publicUser = (u) => u && { id: u.id, name: u.name, email: u.email, role: u.role, active: !!u.active };

  function audit(req, action, target = null, details = {}, user = req.user) {
    db.prepare(`INSERT INTO audit_log (user_id, user_email, action, target, details, ip, user_agent, created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      user?.id ?? null, user?.email ?? null, action, target, JSON.stringify(details),
      req.ip ?? null, String(req.get('user-agent') ?? '').slice(0, 300), now(),
    );
  }

  function startSession(req, res, user) {
    const token = newToken();
    const csrf = newToken();
    const t = now();
    db.prepare(`INSERT INTO sessions (token_hash, user_id, csrf, created_at, last_seen, expires_at, ip, user_agent)
      VALUES (?,?,?,?,?,?,?,?)`).run(sha256(token), user.id, csrf, t, t, t + absoluteTimeoutMs,
      req.ip ?? null, String(req.get('user-agent') ?? '').slice(0, 300));
    const secure = secureCookies || req.secure ? '; Secure' : '';
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(absoluteTimeoutMs / 1000)}${secure}`);
    return csrf;
  }
  const clearCookie = (res) => res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');

  const wrap = (fn) => (req, res, next) => { try { fn(req, res, next); } catch (e) { next(e); } };

  // ---------- session + CSRF middleware (API only) ----------
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = parseCookies(req.headers.cookie).sid;
    if (token) {
      const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(token));
      const t = now();
      if (s && s.expires_at > t && s.last_seen + idleTimeoutMs > t) {
        const u = db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
        if (u && u.active) {
          req.user = u;
          req.session = s;
          if (t - s.last_seen > MIN) db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').run(t, s.token_hash);
        }
      } else if (s) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
      }
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      // JSON-only bodies block classic cross-site form posts.
      if (!req.is('application/json')) return res.status(415).json({ error: 'Requests must be JSON.' });
      const origin = req.get('origin');
      if (origin && !sameOrigin(origin, req)) {
        return res.status(403).json({ error: 'Cross-origin request blocked.' });
      }
      // Sign-in/setup start a new session, so they need no token from an old one
      // (still protected by the JSON-only + same-origin checks above).
      const startsSession = req.path === '/auth/login' || req.path === '/setup';
      if (req.session && !startsSession && req.get('x-csrf-token') !== req.session.csrf) {
        return res.status(403).json({ error: 'Security token missing or expired. Please reload the page.' });
      }
    }
    next();
  });

  const requireAuth = (req, res, next) => (req.user ? next()
    : res.status(401).json({ error: 'Your session has ended. Please sign in again.' }));
  const requireRole = (...roles) => (req, res, next) => {
    if (roles.includes(req.user.role)) return next();
    audit(req, 'access.denied', req.originalUrl, { method: req.method });
    res.status(403).json({ error: 'You do not have permission to do this.' });
  };

  // ---------- setup & auth ----------
  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.get('/api/meta', (req, res) => res.json({ statuses: STATUSES, priorities: PRIORITIES, categories: CATEGORIES, recurrences: RECURRENCES }));

  app.get('/api/setup/status', wrap((req, res) => {
    const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    res.json({ needsSetup: n === 0 });
  }));

  function validateUserInput({ name, email, password, role }, { requirePassword = true } = {}) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!cleanName || cleanName.length > 80) throw new HttpError(400, 'Name is required (max 80 characters).', { field: 'name' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 120) throw new HttpError(400, 'Enter a valid email address.', { field: 'email' });
    if (requirePassword) {
      const p = passwordProblem(password, cleanEmail);
      if (p) throw new HttpError(400, p, { field: 'password' });
    }
    if (role !== undefined && !['admin', 'manager', 'member'].includes(role)) throw new HttpError(400, 'Invalid role.', { field: 'role' });
    return { name: cleanName, email: cleanEmail };
  }

  app.post('/api/setup', wrap((req, res) => {
    const { name, email } = validateUserInput(req.body ?? {});
    const user = tx(db, () => {
      if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) throw new HttpError(409, 'Setup is already complete. Please sign in.');
      const r = db.prepare('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?,?,?,?,?)')
        .run(email, name, hashPassword(req.body.password), 'admin', now());
      return db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
    });
    const csrf = startSession(req, res, user);
    audit(req, 'setup.completed', `user:${user.id}`, {}, user);
    res.status(201).json({ user: publicUser(user), csrf });
  }));

  app.post('/api/auth/login', rateLimiter({ windowMs: MIN, max: loginRateLimit }), wrap((req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) throw new HttpError(400, 'Enter your email and password.');
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    const generic = 'Email or password is incorrect.';
    if (!user) {
      verifyPassword(password, DUMMY_HASH);
      audit(req, 'auth.login_failed', null, { email, reason: 'unknown_email' }, null);
      throw new HttpError(401, generic);
    }
    const t = now();
    if (user.locked_until > t) {
      const mins = Math.ceil((user.locked_until - t) / MIN);
      audit(req, 'auth.login_blocked', `user:${user.id}`, { reason: 'locked' }, user);
      throw new HttpError(423, `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`);
    }
    if (!verifyPassword(password, user.password_hash)) {
      const attempts = user.failed_attempts + 1;
      if (attempts >= maxFailedLogins) {
        db.prepare('UPDATE users SET failed_attempts = 0, locked_until = ? WHERE id = ?').run(t + lockMs, user.id);
        audit(req, 'auth.locked', `user:${user.id}`, { attempts }, user);
      } else {
        db.prepare('UPDATE users SET failed_attempts = ? WHERE id = ?').run(attempts, user.id);
        audit(req, 'auth.login_failed', `user:${user.id}`, { attempts }, user);
      }
      throw new HttpError(401, generic);
    }
    if (!user.active) {
      audit(req, 'auth.login_blocked', `user:${user.id}`, { reason: 'deactivated' }, user);
      throw new HttpError(403, 'This account is deactivated. Contact your admin.');
    }
    db.prepare('UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE id = ?').run(user.id);
    const csrf = startSession(req, res, user);
    audit(req, 'auth.login', `user:${user.id}`, {}, user);
    res.json({ user: publicUser(user), csrf });
  }));

  app.post('/api/auth/logout', wrap((req, res) => {
    if (req.session) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.session.token_hash);
      audit(req, 'auth.logout', `user:${req.user.id}`);
    }
    clearCookie(res);
    res.json({ ok: true });
  }));

  app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user), csrf: req.session.csrf }));

  app.post('/api/auth/password', requireAuth, wrap((req, res) => {
    const { current, next } = req.body ?? {};
    if (typeof current !== 'string' || !verifyPassword(current, req.user.password_hash)) {
      throw new HttpError(400, 'Current password is incorrect.', { field: 'current' });
    }
    const p = passwordProblem(next, req.user.email);
    if (p) throw new HttpError(400, p, { field: 'next' });
    if (current === next) throw new HttpError(400, 'New password must be different.', { field: 'next' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), req.user.id);
    // Sign out every other device.
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(req.user.id, req.session.token_hash);
    audit(req, 'auth.password_changed', `user:${req.user.id}`);
    res.json({ ok: true });
  }));

  // ---------- users ----------
  app.get('/api/users', requireAuth, (req, res) => {
    res.json(db.prepare('SELECT * FROM users ORDER BY active DESC, name COLLATE NOCASE').all().map(publicUser));
  });

  app.post('/api/users', requireAuth, requireRole('admin'), wrap((req, res) => {
    const role = req.body?.role ?? 'member';
    const { name, email } = validateUserInput({ ...req.body, role });
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      throw new HttpError(409, 'A user with this email already exists.', { field: 'email' });
    }
    const r = db.prepare('INSERT INTO users (email, name, password_hash, role, created_at) VALUES (?,?,?,?,?)')
      .run(email, name, hashPassword(req.body.password), role, now());
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
    audit(req, 'user.created', `user:${u.id}`, { email, role });
    res.status(201).json(publicUser(u));
  }));

  app.patch('/api/users/:id', requireAuth, requireRole('admin'), wrap((req, res) => {
    const id = Number(req.params.id);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!target) throw new HttpError(404, 'User not found.');
    const body = req.body ?? {};
    const patch = {};
    if (body.name !== undefined) patch.name = validateUserInput({ name: body.name, email: target.email }, { requirePassword: false }).name;
    if (body.role !== undefined) {
      if (!['admin', 'manager', 'member'].includes(body.role)) throw new HttpError(400, 'Invalid role.');
      patch.role = body.role;
    }
    if (body.active !== undefined) patch.active = body.active ? 1 : 0;
    if (id === req.user.id && (patch.role && patch.role !== 'admin' || patch.active === 0)) {
      throw new HttpError(400, 'You cannot remove your own admin access or deactivate yourself.');
    }
    tx(db, () => {
      const losesAdmin = target.role === 'admin' && target.active && ((patch.role && patch.role !== 'admin') || patch.active === 0);
      if (losesAdmin && db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n <= 1) {
        throw new HttpError(400, 'There must always be at least one active admin.');
      }
      const keys = Object.keys(patch);
      if (keys.length) db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k]), id);
      if (patch.active === 0 || (patch.role && patch.role !== target.role)) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id); // force re-login with new rights
      }
    });
    audit(req, patch.active === 0 ? 'user.deactivated' : 'user.updated', `user:${id}`, patch);
    res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)));
  }));

  app.post('/api/users/:id/reset-password', requireAuth, requireRole('admin'), wrap((req, res) => {
    const id = Number(req.params.id);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!target) throw new HttpError(404, 'User not found.');
    const p = passwordProblem(req.body?.password, target.email);
    if (p) throw new HttpError(400, p, { field: 'password' });
    db.prepare('UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = 0 WHERE id = ?').run(hashPassword(req.body.password), id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(req, 'user.password_reset', `user:${id}`);
    res.json({ ok: true });
  }));

  // ---------- tasks ----------
  const getTaskRow = (id) => rowToTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id)));
  const withCan = (user, t) => t && ({ ...t, can: { edit: canEdit(user, t), delete: canDelete(user, t) } });
  function loadTask(req) {
    const t = getTaskRow(req.params.id);
    if (!t) throw new HttpError(404, 'Task not found. It may have been permanently deleted.');
    return t;
  }
  function deny(req, what) {
    // Audited in the error handler, after the transaction has rolled back.
    const e = new HttpError(403, `You do not have permission to ${what} this task.`);
    e.denied = { target: `task:${req.params.id}`, what };
    throw e;
  }

  app.get('/api/tasks', requireAuth, wrap((req, res) => {
    const q = req.query;
    const where = [];
    const args = [];
    where.push(q.deleted === '1' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL');
    if (q.status && STATUSES.includes(q.status)) { where.push('status = ?'); args.push(q.status); }
    if (q.open === '1') where.push("status != 'done'");
    if (q.priority && PRIORITIES.includes(q.priority)) { where.push('priority = ?'); args.push(q.priority); }
    if (q.category && CATEGORIES.includes(q.category)) { where.push('category = ?'); args.push(q.category); }
    if (q.assignee === 'me') { where.push('assignee_id = ?'); args.push(req.user.id); }
    else if (q.assignee === 'none') where.push('assignee_id IS NULL');
    else if (q.assignee && /^\d+$/.test(q.assignee)) { where.push('assignee_id = ?'); args.push(Number(q.assignee)); }
    const today = isValidDate(q.today) ? q.today : new Date().toISOString().slice(0, 10);
    if (q.due === 'overdue') { where.push("due_date < ? AND status != 'done'"); args.push(today); }
    else if (q.due === 'today') { where.push('due_date = ?'); args.push(today); }
    else if (q.due === 'none') where.push('due_date IS NULL');
    if (isValidDate(q.from)) { where.push('due_date >= ?'); args.push(q.from); }
    if (isValidDate(q.to)) { where.push('due_date <= ?'); args.push(q.to); }
    if (typeof q.q === 'string' && q.q.trim()) {
      const like = `%${q.q.trim().slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR labels LIKE ? ESCAPE '\\')");
      args.push(like, like, like);
    }
    const sorts = {
      smart: "CASE WHEN status = 'done' THEN 1 ELSE 0 END, due_date IS NULL, due_date, CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, id DESC",
      due: 'due_date IS NULL, due_date, id DESC',
      priority: "CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, due_date IS NULL, due_date",
      updated: 'updated_at DESC',
      created: 'created_at DESC',
      title: 'title COLLATE NOCASE',
      deleted: 'deleted_at DESC',
    };
    const order = sorts[q.sort] ?? sorts.smart;
    const limit = Math.min(Math.max(Number(q.limit) || 500, 1), 1000);
    const rows = db.prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ${limit}`).all(...args);
    res.json(rows.map((r) => withCan(req.user, rowToTask(r))));
  }));

  app.get('/api/tasks/:id', requireAuth, wrap((req, res) => {
    const t = loadTask(req);
    const comments = db.prepare(`SELECT c.*, u.name AS user_name FROM comments c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.task_id = ? ORDER BY c.id`).all(t.id);
    const history = db.prepare(`SELECT h.*, u.name AS user_name FROM task_history h LEFT JOIN users u ON u.id = h.user_id
      WHERE h.task_id = ? ORDER BY h.id DESC`).all(t.id).map((h) => ({ ...h, changes: JSON.parse(h.changes) }));
    res.json({ task: withCan(req.user, t), comments, history });
  }));

  app.post('/api/tasks', requireAuth, wrap((req, res) => {
    const data = validateTask(req.body, { db });
    const task = tx(db, () => getTaskRow(insertTask(db, data, req.user.id)));
    audit(req, 'task.created', `task:${task.id}`, { title: task.title });
    res.status(201).json(withCan(req.user, task));
  }));

  app.patch('/api/tasks/:id', requireAuth, wrap((req, res) => {
    const patch = validateTask(req.body, { partial: true, db });
    const version = Number(req.body?.version);
    if (!Number.isInteger(version)) throw new HttpError(400, 'Missing task version.');
    const result = tx(db, () => {
      const current = loadTask(req);
      if (current.deleted_at) throw new HttpError(409, 'This task is in the trash. Restore it before editing.');
      if (!canEdit(req.user, current)) deny(req, 'edit');
      if (current.version !== version) {
        // Optimistic locking: never silently overwrite someone else's change.
        throw new HttpError(409, 'Someone else changed this task while you were editing.', { conflict: true, current: withCan(req.user, current) });
      }
      return applyUpdate(db, current, patch, req.user.id);
    });
    if (Object.keys(result.changes).length) audit(req, 'task.updated', `task:${result.task.id}`, { fields: Object.keys(result.changes) });
    res.json({ task: withCan(req.user, result.task), changes: result.changes, spawnedId: result.spawnedId });
  }));

  app.delete('/api/tasks/:id', requireAuth, wrap((req, res) => {
    const task = tx(db, () => {
      const t = loadTask(req);
      if (!canDelete(req.user, t)) deny(req, 'delete');
      if (t.deleted_at) return t;
      db.prepare('UPDATE tasks SET deleted_at = ?, deleted_by = ?, version = version + 1, updated_at = ? WHERE id = ?').run(now(), req.user.id, now(), t.id);
      addHistory(db, t.id, req.user.id, 'deleted');
      return getTaskRow(t.id);
    });
    audit(req, 'task.deleted', `task:${task.id}`, { title: task.title });
    res.json(withCan(req.user, task));
  }));

  app.post('/api/tasks/:id/restore', requireAuth, wrap((req, res) => {
    const task = tx(db, () => {
      const t = loadTask(req);
      if (!canDelete(req.user, t)) deny(req, 'restore');
      if (!t.deleted_at) return t;
      db.prepare('UPDATE tasks SET deleted_at = NULL, deleted_by = NULL, version = version + 1, updated_at = ? WHERE id = ?').run(now(), t.id);
      addHistory(db, t.id, req.user.id, 'restored');
      return getTaskRow(t.id);
    });
    audit(req, 'task.restored', `task:${task.id}`, { title: task.title });
    res.json(withCan(req.user, task));
  }));

  app.delete('/api/tasks/:id/permanent', requireAuth, requireRole('admin'), wrap((req, res) => {
    const t = tx(db, () => {
      const t = loadTask(req);
      if (!t.deleted_at) throw new HttpError(400, 'Move the task to the trash before deleting it permanently.');
      if (req.body?.confirmTitle !== t.title) throw new HttpError(400, 'Type the exact task title to confirm.', { field: 'confirmTitle' });
      const comments = db.prepare('SELECT * FROM comments WHERE task_id = ?').all(t.id);
      // Keep a full snapshot in the append-only history so nothing is truly lost.
      addHistory(db, t.id, req.user.id, 'purged', { snapshot: t, comments });
      db.prepare('DELETE FROM comments WHERE task_id = ?').run(t.id);
      db.prepare('DELETE FROM tasks WHERE id = ?').run(t.id);
      return t;
    });
    audit(req, 'task.purged', `task:${t.id}`, { title: t.title });
    res.json({ ok: true });
  }));

  app.post('/api/tasks/:id/revert', requireAuth, wrap((req, res) => {
    const historyId = Number(req.body?.historyId);
    const result = tx(db, () => {
      const current = loadTask(req);
      if (current.deleted_at) throw new HttpError(409, 'Restore the task from the trash first.');
      if (!canEdit(req.user, current)) deny(req, 'edit');
      const h = db.prepare('SELECT * FROM task_history WHERE id = ? AND task_id = ?').get(historyId, current.id);
      if (!h || !['updated', 'reverted'].includes(h.action)) throw new HttpError(400, 'This change cannot be reverted.');
      const changes = JSON.parse(h.changes);
      const patch = Object.fromEntries(Object.entries(changes).map(([k, [before]]) => [k, before]));
      if ('assignee_id' in patch && patch.assignee_id !== null
        && !db.prepare('SELECT id FROM users WHERE id = ? AND active = 1').get(patch.assignee_id)) {
        patch.assignee_id = null; // previous assignee was deactivated
      }
      return applyUpdate(db, current, validateTask(patch, { partial: true, db }), req.user.id, 'reverted');
    });
    audit(req, 'task.reverted', `task:${result.task.id}`, { historyId });
    res.json({ task: withCan(req.user, result.task), changes: result.changes });
  }));

  app.post('/api/tasks/:id/comments', requireAuth, wrap((req, res) => {
    const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
    if (!body) throw new HttpError(400, 'Comment cannot be empty.', { field: 'body' });
    if (body.length > 2000) throw new HttpError(400, 'Comment must be 2000 characters or fewer.', { field: 'body' });
    const t = loadTask(req);
    if (t.deleted_at) throw new HttpError(409, 'This task is in the trash.');
    const r = db.prepare('INSERT INTO comments (task_id, user_id, body, created_at) VALUES (?,?,?,?)').run(t.id, req.user.id, body, now());
    audit(req, 'comment.created', `task:${t.id}`);
    res.status(201).json({ id: Number(r.lastInsertRowid), task_id: t.id, user_id: req.user.id, user_name: req.user.name, body, created_at: now() });
  }));

  // ---------- templates ----------
  app.get('/api/templates', requireAuth, (req, res) => res.json(Object.values(TEMPLATES)));
  app.post('/api/templates/:key/apply', requireAuth, wrap((req, res) => {
    const tpl = TEMPLATES[req.params.key];
    if (!tpl) throw new HttpError(404, 'Template not found.');
    const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
    if (tpl.key !== 'it_monthly' && !subject) throw new HttpError(400, 'Please enter who or what this is for.', { field: 'subject' });
    const start = isValidDate(req.body?.startDate) ? req.body.startDate : new Date().toISOString().slice(0, 10);
    const due = new Date(`${start}T00:00:00Z`);
    due.setUTCDate(due.getUTCDate() + tpl.dueInDays);
    const data = validateTask({
      title: subject ? `${tpl.titlePrefix}: ${subject}` : tpl.titlePrefix,
      description: tpl.description,
      category: tpl.category,
      priority: tpl.priority,
      recurrence: tpl.recurrence ?? 'none',
      due_date: due.toISOString().slice(0, 10),
      assignee_id: req.body?.assignee_id ?? null,
      labels: [tpl.key.replace('_', '-')],
      checklist: tpl.checklist.map((text) => ({ text, done: false })),
    }, { db });
    const task = tx(db, () => getTaskRow(insertTask(db, data, req.user.id)));
    audit(req, 'template.applied', `task:${task.id}`, { template: tpl.key });
    res.status(201).json(withCan(req.user, task));
  }));

  // ---------- dashboard ----------
  app.get('/api/stats', requireAuth, wrap((req, res) => {
    const today = isValidDate(req.query.today) ? req.query.today : new Date().toISOString().slice(0, 10);
    const me = req.user.id;
    const one = (sql, ...a) => db.prepare(sql).get(...a).n;
    const weekAgo = now() - 7 * 24 * 60 * MIN;
    res.json({
      myOpen: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status != 'done' AND assignee_id = ?", me),
      myOverdue: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status != 'done' AND assignee_id = ? AND due_date < ?", me, today),
      myToday: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status != 'done' AND assignee_id = ? AND due_date = ?", me, today),
      teamOpen: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status != 'done'"),
      teamOverdue: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status != 'done' AND due_date < ?", today),
      doneThisWeek: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status = 'done' AND completed_at >= ?", weekAgo),
      byStatus: Object.fromEntries(STATUSES.map((s) => [s, one('SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status = ?', s)])),
      trash: one('SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NOT NULL'),
    });
  }));

  // ---------- audit log ----------
  app.get('/api/audit', requireAuth, requireRole('admin'), wrap((req, res) => {
    const where = ['1=1'];
    const args = [];
    if (typeof req.query.action === 'string' && /^[a-z_.]{1,40}$/.test(req.query.action)) { where.push('action LIKE ?'); args.push(`${req.query.action}%`); }
    if (/^\d+$/.test(String(req.query.before ?? ''))) { where.push('id < ?'); args.push(Number(req.query.before)); }
    const rows = db.prepare(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 100`).all(...args);
    res.json(rows.map((r) => ({ ...r, details: JSON.parse(r.details) })));
  }));

  // ---------- export (backup) ----------
  app.get('/api/export/tasks.csv', requireAuth, wrap((req, res) => {
    const users = Object.fromEntries(db.prepare('SELECT id, name FROM users').all().map((u) => [u.id, u.name]));
    const rows = db.prepare('SELECT * FROM tasks WHERE deleted_at IS NULL ORDER BY id').all().map(rowToTask);
    const head = ['id', 'title', 'status', 'priority', 'category', 'due_date', 'assignee', 'labels', 'checklist_done', 'description'];
    const lines = [head.map(csvCell).join(',')];
    for (const t of rows) {
      lines.push([t.id, t.title, t.status, t.priority, t.category, t.due_date, users[t.assignee_id] ?? '',
        t.labels.join(' '), `${t.checklist.filter((c) => c.done).length}/${t.checklist.length}`, t.description].map(csvCell).join(','));
    }
    audit(req, 'export.tasks', null, { format: 'csv', count: rows.length });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="asmin-tasks-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(`\ufeff${lines.join('\r\n')}`);
  }));

  app.get('/api/export/tasks.json', requireAuth, wrap((req, res) => {
    const rows = db.prepare('SELECT * FROM tasks ORDER BY id').all().map(rowToTask);
    audit(req, 'export.tasks', null, { format: 'json', count: rows.length });
    res.setHeader('Content-Disposition', `attachment; filename="asmin-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json({ exported_at: new Date().toISOString(), tasks: rows });
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // ---------- static front end ----------
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    index: 'index.html',
    setHeaders: (res, file) => {
      if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }));

  // ---------- errors ----------
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.denied) audit(req, 'access.denied', err.denied.target, { what: err.denied.what });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our side. Your data is safe; please try again.' });
  });

  return { app, db };
}
