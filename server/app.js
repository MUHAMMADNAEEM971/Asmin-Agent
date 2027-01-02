import express from 'express';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, tx } from './db.js';
import {
  hashPassword, verifyPassword, DUMMY_HASH, newToken, sha256, passwordProblem,
  parseCookies, securityHeaders, rateLimiter,
} from './security.js';
import {
  HttpError, validateTask, rowToTask, canEdit, canDelete, addHistory, slaInfo, insertTask, applyUpdate, checkTaskRules,
  isValidDate, STATUSES, PRIORITIES, CATEGORIES, RECURRENCES, REMINDERS, EDITABLE, TASK_DEFAULTS, categoryExists,
} from './tasks.js';
import { TEMPLATES, TEMPLATE_GROUPS } from './templates.js';
import { parseFile, guessMapping, normalizeRow, rowsFromParsed, FIELDS as IMPORT_FIELDS, slug, MAX_FILE_BYTES } from './importer.js';
import { exportTasks, FORMATS } from './exporter.js';
import { writeXlsx } from './xlsx.js';
import { mountTwoFactor, twoFactorHelpers } from './routes/twofa.js';
import { mountAttachments } from './routes/attachments.js';
import { mountApprovals } from './routes/approvals.js';
import { mountReports } from './routes/reports.js';
import { expenseAccess, EXPENSE_ACCESS } from './access.js';
import { mountPasswordReset } from './routes/passwordReset.js';
import { mountAccessRequests } from './routes/accessRequests.js';
import { mountSystem } from './routes/system.js';
import { mountClearData, hashSetupCode } from './routes/clearData.js';
import { mountEmployees } from './routes/employees.js';
import { mountAssets } from './routes/assets.js';
import { mountDashboard } from './routes/dashboard.js';
import { mountSecurity } from './routes/security.js';
import { mountOffice } from './routes/office.js';
import { mountSupplies } from './routes/supplies.js';
import { mountBills } from './routes/bills.js';
import { mountAnnouncements } from './routes/announcements.js';
import { mountAutoReports } from './routes/autoReports.js';
import { mountAlerts } from './routes/alerts.js';
import { mountBillFiles } from './routes/billFiles.js';
import { mountExpenses } from './routes/expenses.js';
import os from 'node:os';

const BUILTIN_CATEGORY_LABELS = { general: 'General', it: 'IT', hr: 'HR', finance: 'Finance', office: 'Office', security: 'Security' };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIN = 60 * 1000;

// Default database file. Installs from before the rename keep using their old file.
function defaultDbPath() {
  const legacy = path.join(__dirname, '..', 'data', 'asmin.db');
  return fs.existsSync(legacy) ? legacy : path.join(__dirname, '..', 'data', 'opsly.db');
}

export function createApp({
  dbPath = defaultDbPath(),
  idleTimeoutMs = 2 * 60 * MIN,
  absoluteTimeoutMs = 12 * 60 * MIN,
  // "Keep me signed in on this device": stays signed in across updates and restarts for weeks.
  rememberIdleMs = 7 * 24 * 60 * MIN,
  rememberAbsoluteMs = 30 * 24 * 60 * MIN,
  // Recorded by server/index.js: where the data lives, for the admin "Data storage" card.
  storageInfo = null,
  maxFailedLogins = 5,
  lockMs = 15 * MIN,
  loginRateLimit = 20,
  secureCookies = false,
  // Set by server/index.js when the database sits where a redeploy could replace it; admins see a warning.
  storageAtRisk = false,
  // { send({to, subject, text, html}) } for password-reset email; null = not set up (see server/mailer.js).
  mailer = null,
  resetRateLimit = 10, // forgot/reset requests per IP per 15 minutes
  requestRateLimit = 5, // "Request access" sign-ups per IP per hour
  // Origin used in emailed links (APP_ORIGIN); defaults to the request's own origin.
  appOrigin = process.env.APP_ORIGIN?.replace(/\/+$/, '') || '',
  // Uploaded files live next to the database (e.g. ~/asmin-data/attachments), outside the app folder,
  // so a redeploy never removes them.
  attachmentsDir = dbPath === ':memory:'
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'opsly-files-'))
    : path.join(path.dirname(path.resolve(dbPath)), 'attachments'),
} = {}) {
  const db = openDb(dbPath);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
  app.use(securityHeaders);
  // File uploads for import arrive as base64 inside JSON; only that route accepts large bodies.
  app.use('/api/import/parse', express.json({ limit: '15mb' }));
  app.use('/api/tasks/:id/attachments', express.json({ limit: '15mb' }));
  app.use(['/api/expenses/import/preview', '/api/expenses/import/commit', '/api/expenses/:id/receipts', '/api/bills/:id/files'], express.json({ limit: '15mb' }));
  app.use(express.json({ limit: '100kb' }));
  // After a stock or bill change succeeds, check bell alerts at once (low stock, bills due).
  let alertCheck = null;
  app.use(['/api/supplies', '/api/bills'], (req, res, next) => {
    if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 300 && alertCheck) { try { alertCheck(); } catch (err) { console.error('Bell alerts:', err); } } });
    next();
  });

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
  const publicUser = (u) => u && { id: u.id, name: u.name, email: u.email, role: u.read_only ? 'viewer' : u.role, readOnly: !!u.read_only, active: !!u.active, superAdmin: !!u.super_admin && u.role === 'admin', locked: u.locked_until > now(), twoFactor: !!u.totp_enabled,
    expenseAccess: expenseAccess(u), expenseAccessSet: u.expense_access ?? null };

  // Roles as the API shows them. "viewer" (CEO, view only) is stored as a manager with read_only = 1,
  // so it sees what a manager sees and the guard below stops every change.
  const ROLES = ['admin', 'manager', 'member', 'viewer'];
  const storedRole = (role) => (role === 'viewer' ? { role: 'manager', read_only: 1 } : { role, read_only: 0 });
  const cleanPastedPassword = (p) => p.replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '').replace(/\u00A0/g, ' ')
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-').trim();
  const READ_ONLY_ALLOWED = [/^\/auth\//, /^\/me\/sessions/, /^\/notifications\/read$/, /^\/announcements\/\d+\/read$/];
  const sessionAlive = (s, t) => s.expires_at > t && s.last_seen + (s.remember ? rememberIdleMs : idleTimeoutMs) > t;

  function audit(req, action, target = null, details = {}, user = req.user) {
    db.prepare(`INSERT INTO audit_log (user_id, user_email, action, target, details, ip, user_agent, created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      user?.id ?? null, user?.email ?? null, action, target, JSON.stringify(details),
      req.ip ?? null, String(req.get('user-agent') ?? '').slice(0, 300), now(),
    );
  }

  function startSession(req, res, user, { remember = false } = {}) {
    const token = newToken();
    const csrf = newToken();
    const t = now();
    const life = remember ? rememberAbsoluteMs : absoluteTimeoutMs;
    db.prepare(`INSERT INTO sessions (token_hash, user_id, csrf, created_at, last_seen, expires_at, ip, user_agent, remember)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(sha256(token), user.id, csrf, t, t, t + life,
      req.ip ?? null, String(req.get('user-agent') ?? '').slice(0, 300), remember ? 1 : 0);
    const secure = secureCookies || req.secure ? '; Secure' : '';
    // Not remembered: a browser-session cookie, so closing the browser signs out (the server still ends it
    // after 2 hours idle or 12 hours). Remembered: kept for 30 days.
    const maxAge = remember ? `; Max-Age=${Math.floor(life / 1000)}` : '';
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/${maxAge}${secure}`);
    return csrf;
  }
  const clearCookie = (res) => res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');

  const wrap = (fn) => (req, res, next) => { try { fn(req, res, next); } catch (e) { next(e); } };
  const awrap = (fn) => (req, res, next) => { Promise.resolve().then(() => fn(req, res, next)).catch(next); };

  // ---------- session + CSRF middleware (API only) ----------
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = parseCookies(req.headers.cookie).sid;
    if (token) {
      const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(token));
      const t = now();
      if (s && sessionAlive(s, t)) {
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
      // Sign-in steps and the password-reset routes don't act for a session, so they need no CSRF token.
      const startsSession = ['/auth/login', '/auth/2fa', '/setup', '/auth/forgot', '/auth/reset', '/auth/reset/check', '/auth/request-access'].includes(req.path);
      if (req.session && !startsSession && req.get('x-csrf-token') !== req.session.csrf) {
        return res.status(403).json({ error: 'Security token missing or expired. Please reload the page.' });
      }
      // View-only accounts (CEO) can look at everything but change nothing. Only their own sign-in,
      // password, two-step sign-in, devices and "mark as read" are allowed.
      if (req.user?.read_only && !READ_ONLY_ALLOWED.some((re) => re.test(req.path))) {
        audit(req, 'access.denied', req.originalUrl, { method: req.method, reason: 'view_only' });
        return res.status(403).json({ error: 'Your account is view-only. You can see everything but not change it.' });
      }
    }
    next();
  });

  const twoFa = twoFactorHelpers(db);
  // Until someone who must use two-step sign-in has set it up, only the setup routes work.
  const SETUP_2FA_PATHS = new Set(['/api/auth/me', '/api/auth/2fa', '/api/auth/2fa/setup', '/api/auth/2fa/enable', '/api/auth/password']);
  const requireAuth = (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Your session has ended. Please sign in again.' });
    if (twoFa.mustSetup(req.user) && !SETUP_2FA_PATHS.has(req.originalUrl.split('?')[0])) {
      return res.status(403).json({ error: 'Your organisation requires two-step sign-in. Please set it up to continue.', setup2fa: true });
    }
    next();
  };
  const requireRole = (...roles) => (req, res, next) => {
    if (roles.includes(req.user.role)) return next();
    audit(req, 'access.denied', req.originalUrl, { method: req.method });
    res.status(403).json({ error: 'You do not have permission to do this.' });
  };

  // ---------- setup & auth ----------
  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.get('/api/meta', (req, res) => res.json({ statuses: STATUSES, priorities: PRIORITIES, categories: CATEGORIES, recurrences: RECURRENCES, reminders: REMINDERS }));

  app.get('/api/setup/status', wrap((req, res) => {
    const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const needsCode = n === 0 && Boolean(db.prepare("SELECT 1 FROM settings WHERE key = 'setup_code_hash'").get());
    res.json({ needsSetup: n === 0, ...(needsCode ? { needsCode } : {}) });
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
    if (role !== undefined && !ROLES.includes(role)) throw new HttpError(400, 'Invalid role.', { field: 'role' });
    return { name: cleanName, email: cleanEmail };
  }

  app.post('/api/setup', wrap((req, res) => {
    const { name, email } = validateUserInput(req.body ?? {});
    const user = tx(db, () => {
      if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) throw new HttpError(409, 'Setup is already complete. Please sign in.');
      // After a factory reset the first account needs the one-time code shown to whoever reset it.
      const want = db.prepare("SELECT value FROM settings WHERE key = 'setup_code_hash'").get()?.value;
      if (want) {
        const got = hashSetupCode(req.body?.setup_code ?? '');
        if (!crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) throw new HttpError(403, 'That setup code is not right. It was shown when the data was reset.', { field: 'setup_code' });
        db.prepare("DELETE FROM settings WHERE key = 'setup_code_hash'").run();
      }
      const r = db.prepare('INSERT INTO users (email, name, password_hash, role, created_at, super_admin) VALUES (?,?,?,?,?,1)')
        .run(email, name, hashPassword(req.body.password), 'admin', now());
      return db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
    });
    const csrf = startSession(req, res, user, { remember: true });
    audit(req, 'setup.completed', `user:${user.id}`, {}, user);
    res.status(201).json({ user: publicUser(user), csrf });
  }));

  const authCtx = { db, audit, startSession, wrap, requireAuth, requireRole, publicUser, now, maxFailedLogins, lockMs, loginRateLimit, tx };
  mountTwoFactor(app, authCtx);
  mountPasswordReset(app, { db, audit, wrap, now, mailer, appOrigin, resetRateLimit });
  const { build } = mountSystem(app, { db, audit, wrap, requireAuth, requireRole, publicDir: path.join(__dirname, '..', 'public'), filesDir: attachmentsDir, storageInfo: storageInfo && { ...storageInfo, dbPath: dbPath === ':memory:' ? dbPath : path.resolve(dbPath) } });
  mountClearData(app, { db, audit, wrap, requireAuth, dbPath, filesDir: attachmentsDir, now });
  const accessRequests = mountAccessRequests(app, { db, audit, wrap, now, mailer, appOrigin, requireAuth, requireRole, requestRateLimit });

  app.post('/api/auth/login', rateLimiter({ windowMs: MIN, max: loginRateLimit }), wrap((req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) throw new HttpError(400, 'Enter your email and password.');
    const remember = req.body?.remember === true;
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
    // A password copied from a chat app often brings a space, an invisible character or a "smart" dash
    // with it. If the exact password fails, try it once cleaned up.
    const cleaned = cleanPastedPassword(password);
    const ok = verifyPassword(password, user.password_hash) || (cleaned !== password && cleaned.length > 0 && verifyPassword(cleaned, user.password_hash));
    if (!ok) {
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
    if (user.totp_enabled) {
      // Password is right; the session starts only after the 6-digit code (POST /api/auth/2fa).
      audit(req, 'auth.2fa_challenge', `user:${user.id}`, {}, user);
      return res.json({ twoFactor: true, ticket: authCtx.issueTicket(user, { remember }) });
    }
    db.prepare('UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE id = ?').run(user.id);
    const csrf = startSession(req, res, user, { remember });
    audit(req, 'auth.login', `user:${user.id}`, remember ? { remember: true } : {}, user);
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

  app.get('/api/auth/me', requireAuth, (req, res) => res.json({
    user: { ...publicUser(req.user), mustSetup2fa: twoFa.mustSetup(req.user), ...(storageAtRisk && req.user.role === 'admin' ? { storageAtRisk: true } : {}) }, csrf: req.session.csrf,
  }));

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
  // "default" or null = follow the role (manager: edit, member: none); admins always have edit.
  function expenseAccessInput(v) {
    if (v === undefined || v === null || v === '' || v === 'default') return undefined;
    if (!EXPENSE_ACCESS.includes(v)) throw new HttpError(400, 'Expenses access must be No access, Can view or Can edit.', { field: 'expense_access' });
    return v;
  }

  // Super Admin (the owner): only they may add, promote, demote, switch off or reset the password of an
  // admin, and there is always at least one active Super Admin. Admins manage managers and employees.
  const isSuper = (u) => Boolean(u?.super_admin) && u.role === 'admin';
  const superCount = () => db.prepare("SELECT COUNT(*) AS n FROM users WHERE super_admin = 1 AND role = 'admin' AND active = 1").get().n;
  function requireSuperFor(req, what) {
    if (isSuper(req.user)) return;
    audit(req, 'access.denied', req.originalUrl, { method: req.method, needs: 'super_admin' });
    throw new HttpError(403, `Only a Super Admin can ${what}.`);
  }

  app.get('/api/users', requireAuth, (req, res) => {
    res.json(db.prepare('SELECT * FROM users ORDER BY active DESC, name COLLATE NOCASE').all().map(publicUser));
  });

  app.post('/api/users', requireAuth, requireRole('admin'), wrap((req, res) => {
    const role = req.body?.role ?? 'member';
    const { name, email } = validateUserInput({ ...req.body, role });
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      throw new HttpError(409, 'A user with this email already exists.', { field: 'email' });
    }
    if (role === 'admin') requireSuperFor(req, 'add an admin');
    const access = expenseAccessInput(req.body?.expense_access);
    const requestId = req.body?.access_request_id;
    const { u, request } = tx(db, () => {
      const st = storedRole(role);
      const r = db.prepare('INSERT INTO users (email, name, password_hash, role, created_at, expense_access, read_only) VALUES (?,?,?,?,?,?,?)')
        .run(email, name, hashPassword(req.body.password), st.role, now(), access ?? null, st.read_only);
      const created = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid));
      // From "Request access": the request must still be pending and the email must match, or nothing is saved.
      return { u: created, request: requestId == null ? null : accessRequests.approveInTx(req, requestId, email, created.id) };
    });
    audit(req, 'user.created', `user:${u.id}`, { email, role, ...(access ? { expense_access: access } : {}), ...(request ? { access_request: request.id } : {}) });
    const emailed = request ? accessRequests.afterApproved(req, request, u) : false;
    res.status(201).json({ ...publicUser(u), ...(request ? { approvalEmailed: emailed } : {}) });
  }));

  app.patch('/api/users/:id', requireAuth, requireRole('admin'), wrap((req, res) => {
    const id = Number(req.params.id);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!target) throw new HttpError(404, 'User not found.');
    const body = req.body ?? {};
    const patch = {};
    if (body.name !== undefined) patch.name = validateUserInput({ name: body.name, email: target.email }, { requirePassword: false }).name;
    if (body.role !== undefined) {
      if (!ROLES.includes(body.role)) throw new HttpError(400, 'Invalid role.');
      Object.assign(patch, storedRole(body.role));
      if (patch.role === target.role) delete patch.role;
      if (patch.read_only === (target.read_only ? 1 : 0)) delete patch.read_only;
    }
    if (body.active !== undefined) patch.active = body.active ? 1 : 0;
    if (body.expense_access !== undefined) patch.expense_access = expenseAccessInput(body.expense_access) ?? null;
    if (id === req.user.id && (patch.role && patch.role !== 'admin' || patch.read_only || patch.active === 0)) {
      throw new HttpError(400, 'You cannot remove your own admin access or deactivate yourself.');
    }
    const touchesAdmin = (target.role === 'admin' && (patch.role !== undefined && patch.role !== 'admin' || patch.active !== undefined))
      || (patch.role === 'admin' && target.role !== 'admin');
    if (touchesAdmin) requireSuperFor(req, 'change or switch off an admin');
    if (isSuper(target) && id !== req.user.id && (patch.name !== undefined)) requireSuperFor(req, 'rename a Super Admin');
    tx(db, () => {
      const losesSuper = isSuper(target) && target.active && ((patch.role && patch.role !== 'admin') || patch.active === 0);
      if (losesSuper && superCount() <= 1) throw new HttpError(400, 'There must always be at least one active Super Admin. Make someone else Super Admin first.');
      if (patch.role && patch.role !== 'admin' && target.super_admin) patch.super_admin = 0;
      const losesAdmin = target.role === 'admin' && target.active && ((patch.role && patch.role !== 'admin') || patch.active === 0);
      if (losesAdmin && db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n <= 1) {
        throw new HttpError(400, 'There must always be at least one active admin.');
      }
      const keys = Object.keys(patch);
      if (keys.length) db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k]), id);
      if (patch.active === 0 || (patch.role && patch.role !== target.role) || patch.read_only !== undefined) {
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
    if (target.role === 'admin' && target.id !== req.user.id) requireSuperFor(req, "reset an admin's password");
    const p = passwordProblem(req.body?.password, target.email);
    if (p) throw new HttpError(400, p, { field: 'password' });
    db.prepare('UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = 0 WHERE id = ?').run(hashPassword(req.body.password), id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(req, 'user.password_reset', `user:${id}`);
    res.json({ ok: true });
  }));

  // Give or take away Super Admin. Only Super Admins; the person must be an active admin; never the last one.
  app.post('/api/users/:id/super-admin', requireAuth, requireRole('admin'), wrap((req, res) => {
    requireSuperFor(req, 'give or remove Super Admin');
    const id = Number(req.params.id);
    const grant = req.body?.grant === true;
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    if (!target) throw new HttpError(404, 'User not found.');
    tx(db, () => {
      if (grant) {
        if (target.role !== 'admin' || !target.active) throw new HttpError(400, 'Only an active admin can be made Super Admin. Change their role to Admin first.');
      } else if (target.super_admin && superCount() <= 1) {
        throw new HttpError(400, 'There must always be at least one active Super Admin. Make someone else Super Admin first.');
      }
      db.prepare('UPDATE users SET super_admin = ? WHERE id = ?').run(grant ? 1 : 0, id);
    });
    audit(req, grant ? 'user.super_admin_granted' : 'user.super_admin_removed', `user:${id}`);
    res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)));
  }));

  // ---------- dropdown options (custom categories, departments, locations) ----------
  const OPTION_KINDS = ['category', 'department', 'location'];
  function listOptions() {
    const rows = db.prepare('SELECT id, kind, value, label, archived FROM options ORDER BY kind, label COLLATE NOCASE').all();
    const out = { category: CATEGORIES.map((c) => ({ value: c, label: BUILTIN_CATEGORY_LABELS[c], builtin: true })), department: [], location: [] };
    for (const r of rows) out[r.kind].push({ id: r.id, value: r.value, label: r.label, archived: !!r.archived });
    return out;
  }
  const categoryLabel = (v) => BUILTIN_CATEGORY_LABELS[v]
    ?? db.prepare("SELECT label FROM options WHERE kind = 'category' AND value = ?").get(v)?.label ?? v;
  /** Create (or un-archive) an option. Returns { value, label, created }. */
  function ensureOption(kind, label, userId) {
    const clean = String(label ?? '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length > 40) throw new HttpError(400, 'Name must be 1-40 characters.', { field: 'label' });
    const value = kind === 'category' ? slug(clean) : clean;
    if (kind === 'category' && CATEGORIES.includes(value)) return { value, label: BUILTIN_CATEGORY_LABELS[value], created: false };
    const existing = db.prepare('SELECT * FROM options WHERE kind = ? AND (value = ? OR label = ? COLLATE NOCASE)').get(kind, value, clean);
    if (existing) {
      if (existing.archived) db.prepare('UPDATE options SET archived = 0 WHERE id = ?').run(existing.id);
      return { value: existing.value, label: existing.label, created: false };
    }
    db.prepare('INSERT INTO options (kind, value, label, created_by, created_at) VALUES (?,?,?,?,?)').run(kind, value, clean, userId, now());
    return { value, label: clean, created: true };
  }

  app.get('/api/options', requireAuth, (req, res) => res.json(listOptions()));
  app.post('/api/options', requireAuth, wrap((req, res) => {
    const kind = req.body?.kind;
    if (!OPTION_KINDS.includes(kind)) throw new HttpError(400, 'Unknown list.');
    const r = tx(db, () => ensureOption(kind, req.body?.label, req.user.id));
    if (r.created) audit(req, 'option.created', `${kind}:${r.value}`, { label: r.label });
    res.status(r.created ? 201 : 200).json(r);
  }));
  app.patch('/api/options/:id', requireAuth, requireRole('admin', 'manager'), wrap((req, res) => {
    const opt = db.prepare('SELECT * FROM options WHERE id = ?').get(Number(req.params.id));
    if (!opt) throw new HttpError(404, 'Not found.');
    const patch = {};
    if (req.body?.label !== undefined) {
      const l = String(req.body.label).replace(/\s+/g, ' ').trim();
      if (!l || l.length > 40) throw new HttpError(400, 'Name must be 1-40 characters.', { field: 'label' });
      patch.label = l;
    }
    if (req.body?.archived !== undefined) patch.archived = req.body.archived ? 1 : 0;
    const keys = Object.keys(patch);
    if (keys.length) db.prepare(`UPDATE options SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => patch[k]), opt.id);
    audit(req, 'option.updated', `${opt.kind}:${opt.value}`, patch);
    res.json(listOptions());
  }));

  // ---------- notifications ----------
  function notify(userIds, { taskId, kind, message, actorId }) {
    const stmt = db.prepare('INSERT INTO notifications (user_id, task_id, kind, message, actor_id, created_at) VALUES (?,?,?,?,?,?)');
    for (const uid of new Set(userIds)) {
      if (!uid || uid === actorId) continue;
      const u = db.prepare('SELECT active FROM users WHERE id = ?').get(uid);
      if (u?.active) stmt.run(uid, taskId, kind, message.slice(0, 300), actorId, now());
    }
  }
  app.get('/api/notifications', requireAuth, wrap((req, res) => {
    const items = db.prepare(`SELECT n.*, u.name AS actor_name FROM notifications n LEFT JOIN users u ON u.id = n.actor_id
      WHERE n.user_id = ? ORDER BY n.id DESC LIMIT 50`).all(req.user.id);
    const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(req.user.id).n;
    // Due-soon and reminder candidates; the browser decides with its local clock which are due now.
    const upcoming = db.prepare(`SELECT id, title, due_date, due_time, reminder, status, priority FROM tasks
      WHERE deleted_at IS NULL AND status != 'done' AND assignee_id = ? AND due_date IS NOT NULL AND due_date <= ?
      ORDER BY due_date, due_time LIMIT 50`).all(req.user.id, new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10));
    res.json({ items, unread, upcoming });
  }));
  app.post('/api/notifications/read', requireAuth, wrap((req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : null;
    if (ids) for (const id of ids) db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL').run(now(), id, req.user.id);
    else db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(now(), req.user.id);
    res.json({ ok: true });
  }));

  mountAttachments(app, { db, dir: attachmentsDir, audit, wrap, requireAuth, tx, now, notify });
  mountApprovals(app, { db, audit, wrap, requireAuth, tx, now, notify });

  // ---------- tasks ----------
  const getTaskRow = (id) => rowToTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id)));
  const waitingStmt = () => db.prepare("SELECT 1 FROM tasks WHERE id = ? AND status != 'done' AND deleted_at IS NULL");
  const withCan = (user, t) => t && ({
    ...t, can: { edit: canEdit(user, t), delete: canDelete(user, t) },
    waiting: !!(t.blocked_by && t.status !== 'done' && waitingStmt().get(t.blocked_by)),
    approval_pending: app.locals.pendingApproval(t.id),
    sla: slaInfo(t),
  });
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

  /** Build the WHERE/ORDER for a task list from query parameters (shared by the list and exports). */
  function taskQuery(q, user) {
    const where = [];
    const args = [];
    where.push(q.deleted === '1' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL');
    if (q.status && STATUSES.includes(q.status)) { where.push('status = ?'); args.push(q.status); }
    if (q.open === '1') where.push("status != 'done'");
    if (q.priority && PRIORITIES.includes(q.priority)) { where.push('priority = ?'); args.push(q.priority); }
    if (typeof q.category === 'string' && q.category && categoryExists(db, q.category)) { where.push('category = ?'); args.push(q.category); }
    for (const k of ['department', 'location']) {
      if (typeof q[k] === 'string' && q[k] && q[k].length <= 60) { where.push(`${k} = ? COLLATE NOCASE`); args.push(q[k]); }
    }
    if (typeof q.label === 'string' && /^[\p{L}\p{N}_-]{1,30}$/u.test(q.label)) { where.push('labels LIKE ?'); args.push(`%"${q.label.toLowerCase()}"%`); }
    if (q.assignee === 'me') { where.push('assignee_id = ?'); args.push(user.id); }
    else if (q.assignee === 'none') where.push('assignee_id IS NULL');
    else if (q.assignee && /^\d+$/.test(q.assignee)) { where.push('assignee_id = ?'); args.push(Number(q.assignee)); }
    // "Created by me": tasks I handed to someone else (or left unassigned) and am waiting on.
    if (q.creator === 'me') { where.push('created_by = ? AND (assignee_id IS NULL OR assignee_id != ?)'); args.push(user.id, user.id); }
    if (q.ids && /^\d+(,\d+)*$/.test(q.ids)) { const ids = q.ids.split(',').slice(0, 1000).map(Number); where.push(`id IN (${ids.map(() => '?').join(',')})`); args.push(...ids); }
    const today = isValidDate(q.today) ? q.today : new Date().toISOString().slice(0, 10);
    if (q.due === 'overdue') { where.push("due_date < ? AND status != 'done'"); args.push(today); }
    else if (q.due === 'today') { where.push('due_date = ?'); args.push(today); }
    else if (q.due === 'week') { where.push('due_date >= ? AND due_date <= ?'); args.push(today, new Date(Date.parse(`${today}T00:00:00Z`) + 6 * 86400000).toISOString().slice(0, 10)); }
    else if (q.due === 'none') where.push('due_date IS NULL');
    else if (q.due === 'scheduled') where.push('due_date IS NOT NULL');
    if (isValidDate(q.from)) { where.push('due_date >= ?'); args.push(q.from); }
    if (isValidDate(q.to)) { where.push('due_date <= ?'); args.push(q.to); }
    if (q.sla === 'late' || q.flag === 'late') {
      // Past a time limit and still open: not started in time, or not finished in time.
      where.push(`((sla_done_minutes IS NOT NULL AND status != 'done' AND created_at + sla_done_minutes * 60000 < ?)
        OR (sla_start_minutes IS NOT NULL AND status = 'todo' AND started_at IS NULL AND created_at + sla_start_minutes * 60000 < ?))`);
      args.push(now(), now());
    }
    if (q.approval === 'pending' || q.flag === 'approval') where.push("EXISTS (SELECT 1 FROM approvals a WHERE a.task_id = tasks.id AND a.status = 'pending')");
    if (q.blocked === '1' || q.flag === 'blocked') where.push("blocked_by IS NOT NULL AND EXISTS (SELECT 1 FROM tasks b WHERE b.id = tasks.blocked_by AND b.status != 'done' AND b.deleted_at IS NULL)");
    if (typeof q.q === 'string' && q.q.trim()) {
      const like = `%${q.q.trim().slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR labels LIKE ? ESCAPE '\\' OR department LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\')");
      args.push(like, like, like, like, like);
    }
    const sorts = {
      smart: "CASE WHEN status = 'done' THEN 1 ELSE 0 END, due_date IS NULL, due_date, due_time IS NULL, due_time, CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, id DESC",
      due: 'due_date IS NULL, due_date, due_time IS NULL, due_time, id DESC',
      priority: "CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, due_date IS NULL, due_date",
      updated: 'updated_at DESC',
      created: 'created_at DESC',
      title: 'title COLLATE NOCASE',
      deleted: 'deleted_at DESC',
      id: 'id',
    };
    return { where: where.join(' AND '), args, order: sorts[q.sort] ?? sorts.smart };
  }

  app.get('/api/tasks', requireAuth, wrap((req, res) => {
    const { where, args, order } = taskQuery(req.query, req.user);
    const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 1000);
    const rows = db.prepare(`SELECT * FROM tasks WHERE ${where} ORDER BY ${order} LIMIT ${limit}`).all(...args);
    res.json(rows.map((r) => withCan(req.user, rowToTask(r))));
  }));

  app.get('/api/tasks/:id', requireAuth, wrap((req, res) => {
    const t = loadTask(req);
    const comments = db.prepare(`SELECT c.*, u.name AS user_name FROM comments c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.task_id = ? ORDER BY c.id`).all(t.id);
    const history = db.prepare(`SELECT h.*, u.name AS user_name FROM task_history h LEFT JOIN users u ON u.id = h.user_id
      WHERE h.task_id = ? ORDER BY h.id DESC`).all(t.id).map((h) => ({ ...h, changes: JSON.parse(h.changes) }));
    res.json({ task: withCan(req.user, t), comments, history, attachments: app.locals.attachmentsFor(t.id), approvals: app.locals.approvalsFor(t.id) });
  }));

  app.post('/api/tasks', requireAuth, wrap((req, res) => {
    const data = validateTask(req.body, { db });
    checkTaskRules(db, { ...TASK_DEFAULTS, ...data });
    const task = tx(db, () => {
      const t = getTaskRow(insertTask(db, data, req.user.id));
      if (t.assignee_id) notify([t.assignee_id], { taskId: t.id, kind: 'assigned', message: `${req.user.name} assigned you "${t.title}"`, actorId: req.user.id });
      return t;
    });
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
      checkTaskRules(db, { ...current, ...patch }, current.id);
      const r = applyUpdate(db, current, patch, req.user.id);
      if (r.changes.assignee_id && r.task.assignee_id) {
        notify([r.task.assignee_id], { taskId: r.task.id, kind: 'assigned', message: `${req.user.name} assigned you "${r.task.title}"`, actorId: req.user.id });
      }
      if (r.changes.status?.[1] === 'done') {
        // Tell people whose tasks were waiting on this one.
        const waiting = db.prepare('SELECT id, title, assignee_id FROM tasks WHERE blocked_by = ? AND deleted_at IS NULL AND status != ?').all(r.task.id, 'done');
        for (const w of waiting) notify([w.assignee_id], { taskId: w.id, kind: 'unblocked', message: `"${r.task.title}" is done, so you can start "${w.title}"`, actorId: req.user.id });
      }
      return r;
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
      const clean = validateTask(patch, { partial: true, db });
      checkTaskRules(db, { ...current, ...clean }, current.id);
      return applyUpdate(db, current, clean, req.user.id, 'reverted');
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
    // Notify the assignee and creator, plus anyone @mentioned by first name or email name.
    const mentioned = [...body.matchAll(/@([\p{L}\p{N}._-]{2,40})/gu)].map((m) => m[1].toLowerCase());
    const mentionIds = mentioned.length ? db.prepare('SELECT id, name, email FROM users WHERE active = 1').all()
      .filter((u) => mentioned.includes(u.name.toLowerCase().split(/\s+/)[0]) || mentioned.includes(u.email.toLowerCase().split('@')[0])).map((u) => u.id) : [];
    notify(mentionIds, { taskId: t.id, kind: 'mention', message: `${req.user.name} mentioned you on "${t.title}"`, actorId: req.user.id });
    notify([t.assignee_id, t.created_by].filter((x) => !mentionIds.includes(x)), { taskId: t.id, kind: 'comment', message: `${req.user.name} commented on "${t.title}"`, actorId: req.user.id });
    audit(req, 'comment.created', `task:${t.id}`);
    res.status(201).json({ id: Number(r.lastInsertRowid), task_id: t.id, user_id: req.user.id, user_name: req.user.name, body, created_at: now() });
  }));

  app.post('/api/tasks/:id/duplicate', requireAuth, wrap((req, res) => {
    const task = tx(db, () => {
      const t = loadTask(req);
      if (t.deleted_at) throw new HttpError(409, 'Restore the task from the trash first.');
      const copy = Object.fromEntries(EDITABLE.map((k) => [k, t[k]]));
      const data = validateTask({
        ...copy, title: `Copy of ${t.title}`.slice(0, 200), status: 'todo', spent_minutes: 0,
        checklist: t.checklist.map((c) => ({ text: c.text, done: false })),
        category: categoryExists(db, t.category) ? t.category : 'general',
        assignee_id: t.assignee_id && db.prepare('SELECT id FROM users WHERE id = ? AND active = 1').get(t.assignee_id) ? t.assignee_id : null,
        blocked_by: t.blocked_by && db.prepare('SELECT id FROM tasks WHERE id = ? AND deleted_at IS NULL').get(t.blocked_by) ? t.blocked_by : null,
      }, { db });
      return getTaskRow(insertTask(db, data, req.user.id, { duplicated_from: t.id }));
    });
    audit(req, 'task.duplicated', `task:${task.id}`, { from: Number(req.params.id) });
    res.status(201).json(withCan(req.user, task));
  }));

  // Bulk changes: every item carries its version, so a task someone else just changed is skipped, never overwritten.
  const BULK_FIELDS = ['status', 'priority', 'category', 'assignee_id', 'due_date', 'department', 'location'];
  app.post('/api/tasks/bulk', requireAuth, wrap((req, res) => {
    const { items, action, field, value } = req.body ?? {};
    if (!Array.isArray(items) || !items.length || items.length > 500) throw new HttpError(400, 'Choose between 1 and 500 tasks.');
    if (!['update', 'delete', 'restore'].includes(action)) throw new HttpError(400, 'Unknown bulk action.');
    let patch = null;
    if (action === 'update') {
      if (!BULK_FIELDS.includes(field)) throw new HttpError(400, 'This field cannot be changed in bulk.');
      patch = validateTask({ [field]: value }, { partial: true, db });
    }
    const done = [];
    const skipped = [];
    tx(db, () => {
      for (const it of items) {
        const id = Number(it?.id);
        const t = getTaskRow(id);
        const skip = (reason) => skipped.push({ id, title: t?.title ?? null, reason });
        if (!t) { skip('not found'); continue; }
        if (action === 'update') {
          if (t.deleted_at) { skip('in trash'); continue; }
          if (!canEdit(req.user, t)) { skip('no permission'); continue; }
          if (Number(it.version) !== t.version) { skip('changed by someone else'); continue; }
          try { checkTaskRules(db, { ...t, ...patch }, t.id); } catch (e) { skip(e.message); continue; }
          const r = applyUpdate(db, t, patch, req.user.id);
          if (r.changes.assignee_id && r.task.assignee_id) notify([r.task.assignee_id], { taskId: t.id, kind: 'assigned', message: `${req.user.name} assigned you "${t.title}"`, actorId: req.user.id });
          done.push({ id, before: { [field]: t[field] }, version: r.task.version });
        } else {
          if (!canDelete(req.user, t)) { skip('no permission'); continue; }
          if (action === 'delete' && !t.deleted_at) {
            db.prepare('UPDATE tasks SET deleted_at = ?, deleted_by = ?, version = version + 1, updated_at = ? WHERE id = ?').run(now(), req.user.id, now(), t.id);
            addHistory(db, t.id, req.user.id, 'deleted');
          } else if (action === 'restore' && t.deleted_at) {
            db.prepare('UPDATE tasks SET deleted_at = NULL, deleted_by = NULL, version = version + 1, updated_at = ? WHERE id = ?').run(now(), t.id);
            addHistory(db, t.id, req.user.id, 'restored');
          } else { skip(action === 'delete' ? 'already in trash' : 'not in trash'); continue; }
          done.push({ id });
        }
      }
    });
    audit(req, `task.bulk_${action}`, null, { field: field ?? null, count: done.length, skipped: skipped.length });
    res.json({ done, skipped });
  }));

  // ---------- templates ----------
  const customToTemplate = (row) => ({ ...JSON.parse(row.data), key: `c${row.id}`, source: 'custom', id: row.id, created_by: row.created_by });
  function allTemplates() {
    const custom = db.prepare('SELECT * FROM custom_templates WHERE deleted_at IS NULL ORDER BY id DESC').all().map(customToTemplate);
    return [...custom, ...Object.values(TEMPLATES)];
  }
  function findTemplate(key) {
    if (TEMPLATES[key]) return TEMPLATES[key];
    const m = /^c(\d+)$/.exec(key);
    const row = m && db.prepare('SELECT * FROM custom_templates WHERE id = ? AND deleted_at IS NULL').get(Number(m[1]));
    return row ? customToTemplate(row) : null;
  }
  function cleanTemplate(body) {
    const fail = (field, msg) => { throw new HttpError(400, msg, { field }); };
    const name = String(body?.name ?? '').trim();
    if (!name || name.length > 80) fail('name', 'Template name is required (max 80 characters).');
    const base = validateTask({
      title: name, description: body.description ?? '', priority: body.priority ?? 'medium', category: body.category ?? 'general',
      recurrence: body.recurrence ?? 'none', reminder: body.reminder ?? 'none', labels: body.labels ?? [], checklist: (body.checklist ?? []).map((c) => (typeof c === 'string' ? { text: c } : c)),
      estimate_minutes: body.estimate_minutes ?? null, department: body.department ?? '',
    }, { db });
    const dueInDays = body.dueInDays === null || body.dueInDays === '' || body.dueInDays === undefined ? null : Number(body.dueInDays);
    if (dueInDays !== null && (!Number.isInteger(dueInDays) || dueInDays < 0 || dueInDays > 365)) fail('dueInDays', 'Due in days must be 0-365.');
    const subjectLabel = body.subjectLabel ? String(body.subjectLabel).trim().slice(0, 60) : null;
    return {
      name, group: 'Your templates', icon: 'template', description: base.description.slice(0, 300), category: base.category, priority: base.priority,
      recurrence: base.recurrence, reminder: base.reminder, labels: base.labels, department: base.department, estimate_minutes: base.estimate_minutes,
      titlePrefix: String(body.titlePrefix ?? name).trim().slice(0, 120) || name, subjectLabel, subjectPlaceholder: subjectLabel ? String(body.subjectPlaceholder ?? '').slice(0, 80) : null,
      dueInDays, checklist: base.checklist.map((c) => c.text),
    };
  }
  app.get('/api/templates', requireAuth, (req, res) => res.json({ groups: [...TEMPLATE_GROUPS, 'Your templates'], templates: allTemplates() }));
  app.post('/api/templates', requireAuth, wrap((req, res) => {
    const data = cleanTemplate(req.body);
    const r = db.prepare('INSERT INTO custom_templates (data, created_by, created_at, updated_at) VALUES (?,?,?,?)').run(JSON.stringify(data), req.user.id, now(), now());
    const tpl = findTemplate(`c${Number(r.lastInsertRowid)}`);
    audit(req, 'template.created', tpl.key, { name: tpl.name });
    res.status(201).json(tpl);
  }));
  app.delete('/api/templates/:key', requireAuth, wrap((req, res) => {
    const tpl = findTemplate(req.params.key);
    if (!tpl || tpl.source !== 'custom') throw new HttpError(404, 'Template not found. Built-in templates cannot be deleted.');
    if (tpl.created_by !== req.user.id && !['admin', 'manager'].includes(req.user.role)) throw new HttpError(403, 'Only the person who made this template or a manager can delete it.');
    db.prepare('UPDATE custom_templates SET deleted_at = ? WHERE id = ?').run(now(), tpl.id);
    audit(req, 'template.deleted', tpl.key, { name: tpl.name });
    res.json({ ok: true });
  }));
  app.post('/api/templates/:key/apply', requireAuth, wrap((req, res) => {
    const tpl = findTemplate(req.params.key);
    if (!tpl) throw new HttpError(404, 'Template not found.');
    const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
    if (tpl.subjectLabel && !subject) throw new HttpError(400, `Please fill in "${tpl.subjectLabel}".`, { field: 'subject' });
    if (subject.length > 120) throw new HttpError(400, 'Keep this under 120 characters.', { field: 'subject' });
    const start = isValidDate(req.body?.startDate) ? req.body.startDate : new Date().toISOString().slice(0, 10);
    let due = null;
    if (isValidDate(req.body?.dueDate)) due = req.body.dueDate;
    else if (tpl.dueInDays !== null && tpl.dueInDays !== undefined) {
      const d = new Date(`${start}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + tpl.dueInDays);
      due = d.toISOString().slice(0, 10);
    }
    const checklist = Array.isArray(req.body?.checklist) ? req.body.checklist : tpl.checklist;
    const data = validateTask({
      title: subject ? `${tpl.titlePrefix}: ${subject}` : tpl.titlePrefix,
      description: tpl.description,
      category: categoryExists(db, tpl.category) ? tpl.category : 'general',
      priority: PRIORITIES.includes(req.body?.priority) ? req.body.priority : tpl.priority,
      recurrence: tpl.recurrence ?? 'none',
      reminder: tpl.reminder ?? 'none',
      start_date: start,
      due_date: due,
      assignee_id: req.body?.assignee_id ?? null,
      labels: tpl.labels ?? [],
      department: tpl.department ?? '',
      estimate_minutes: tpl.estimate_minutes ?? null,
      checklist: checklist.map((c) => ({ text: typeof c === 'string' ? c : c?.text, done: false })),
    }, { db });
    checkTaskRules(db, { ...TASK_DEFAULTS, ...data });
    const task = tx(db, () => {
      const t = getTaskRow(insertTask(db, data, req.user.id, { template: tpl.key }));
      if (t.assignee_id) notify([t.assignee_id], { taskId: t.id, kind: 'assigned', message: `${req.user.name} assigned you "${t.title}"`, actorId: req.user.id });
      return t;
    });
    audit(req, 'template.applied', `task:${task.id}`, { template: tpl.key });
    res.status(201).json(withCan(req.user, task));
  }));

  // ---------- dashboard ----------
  const addDaysIso = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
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
      myWeek: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status != 'done' AND assignee_id = ? AND due_date > ? AND due_date <= ?", me, today, addDaysIso(today, 7)),
      myDoneThisWeek: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status = 'done' AND assignee_id = ? AND completed_at >= ?", me, weekAgo),
      delegatedOpen: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status != 'done' AND created_by = ? AND (assignee_id IS NULL OR assignee_id != ?)", me, me),
      delegatedOverdue: one("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status != 'done' AND created_by = ? AND (assignee_id IS NULL OR assignee_id != ?) AND due_date < ?", me, me, today),
      teamTotal: one('SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL'),
      byStatus: Object.fromEntries(STATUSES.map((s) => [s, one('SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status = ?', s)])),
      trash: one('SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NOT NULL'),
    });
  }));

  mountReports(app, { db, audit, wrap, awrap, requireAuth, requireRole });
  mountExpenses(app, { db, dir: attachmentsDir, audit, wrap, awrap, requireAuth, requireRole, tx, now });
  mountEmployees(app, { db, dir: attachmentsDir, audit, wrap: awrap, requireAuth, tx, now });
  mountAssets(app, { db, audit, wrap: awrap, requireAuth, tx, now });
  mountDashboard(app, { db, wrap, requireAuth, requireRole, now });
  mountSecurity(app, { db, audit, wrap, awrap, requireAuth, requireRole, now, sessionAlive });
  mountOffice(app, { db, audit, wrap: awrap, requireAuth, tx, now, notify });
  mountSupplies(app, { db, audit, wrap: awrap, requireAuth, tx, now });
  mountBills(app, { db, audit, wrap: awrap, requireAuth, tx, now });
  mountBillFiles(app, { db, dir: attachmentsDir, audit, wrap: awrap, requireAuth, tx, now });
  mountAnnouncements(app, { db, audit, wrap: awrap, requireAuth, requireRole, now, notify });
  const autoReports = mountAutoReports(app, { db, audit, wrap: awrap, requireAuth, requireRole, now, notify, mailer, appOrigin });
  const alerts = mountAlerts(app, { db, audit, wrap: awrap, requireAuth, requireRole, now, notify, tx });
  alertCheck = () => alerts.check();

  // ---------- audit log ----------
  app.get('/api/audit', requireAuth, requireRole('admin'), wrap((req, res) => {
    const where = ['1=1'];
    const args = [];
    if (typeof req.query.action === 'string' && /^[a-z_.]{1,40}$/.test(req.query.action)) { where.push('action LIKE ?'); args.push(`${req.query.action}%`); }
    if (/^\d+$/.test(String(req.query.before ?? ''))) { where.push('id < ?'); args.push(Number(req.query.before)); }
    const rows = db.prepare(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 100`).all(...args);
    res.json(rows.map((r) => ({ ...r, details: JSON.parse(r.details) })));
  }));

  // ---------- export ----------
  const userMap = () => Object.fromEntries(db.prepare('SELECT id, name, email FROM users').all().map((u) => [u.id, u]));
  async function sendExport(req, res, format, { all = false } = {}) {
    if (!FORMATS[format]) throw new HttpError(400, 'Unknown export format.');
    const q = all ? { sort: 'id', deleted: req.query.deleted } : { ...req.query, sort: req.query.sort || 'id' };
    const { where, args, order } = taskQuery(q, req.user);
    const tasks = db.prepare(`SELECT * FROM tasks WHERE ${where} ORDER BY ${order} LIMIT 10000`).all(...args).map(rowToTask);
    const filters = ['status', 'priority', 'category', 'assignee', 'due', 'q', 'department', 'location', 'label'].filter((k) => !all && req.query[k]);
    const buf = await exportTasks(format, tasks, {
      users: userMap(), categoryLabel, title: req.query.deleted === '1' ? 'Trash' : 'Tasks',
      filterSummary: filters.length ? `filtered by ${filters.join(', ')}` : '',
    });
    audit(req, 'export.tasks', null, { format, count: tasks.length, filtered: filters.length > 0 });
    res.setHeader('Content-Type', FORMATS[format].mime);
    res.setHeader('Content-Disposition', `attachment; filename="opsly-tasks-${new Date().toISOString().slice(0, 10)}.${FORMATS[format].ext}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  }
  app.get('/api/export', requireAuth, awrap((req, res) => sendExport(req, res, String(req.query.format || 'csv'))));
  // Older links keep working.
  app.get('/api/export/tasks.csv', requireAuth, awrap((req, res) => sendExport(req, res, 'csv', { all: true })));
  app.get('/api/export/tasks.json', requireAuth, awrap(async (req, res) => {
    const rows = db.prepare('SELECT * FROM tasks ORDER BY id').all().map(rowToTask);
    audit(req, 'export.tasks', null, { format: 'json-backup', count: rows.length });
    res.setHeader('Content-Disposition', `attachment; filename="opsly-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json({ app: 'Opsly', exported_at: new Date().toISOString(), tasks: rows });
  }));

  // ---------- import ----------
  // Parsed files wait here (per user, 30 minutes) between upload, mapping/preview and the final import.
  const pending = new Map();
  const IMPORT_TTL = 30 * MIN;
  function getPending(req) {
    const p = pending.get(String(req.body?.token ?? ''));
    if (!p || p.userId !== req.user.id || p.expires < now()) throw new HttpError(410, 'This upload has expired. Please choose the file again.');
    return p;
  }
  app.post('/api/import/parse', requireAuth, awrap(async (req, res) => {
    for (const [k, v] of pending) if (v.expires < now()) pending.delete(k);
    const filename = String(req.body?.filename ?? '').slice(0, 200);
    const b64 = typeof req.body?.data === 'string' ? req.body.data : '';
    if (!filename || !b64) throw new HttpError(400, 'Choose a file to import.');
    const buffer = Buffer.from(b64, 'base64');
    if (buffer.length > MAX_FILE_BYTES) throw new HttpError(413, 'The file is larger than 10 MB.');
    let parsed;
    try { parsed = await parseFile(filename, buffer); } catch (e) { throw new HttpError(400, e.message || 'This file could not be read.'); }
    const mine = [...pending.entries()].filter(([, v]) => v.userId === req.user.id);
    if (mine.length >= 5) pending.delete(mine[0][0]);
    const token = crypto.randomBytes(16).toString('hex');
    pending.set(token, { userId: req.user.id, filename, parsed, expires: now() + IMPORT_TTL });
    res.json({
      token, filename, kind: parsed.kind, format: parsed.format ?? parsed.ext,
      columns: parsed.columns ?? null,
      sample: parsed.kind === 'table' ? parsed.rows.slice(0, 5) : parsed.records.slice(0, 5),
      rowCount: parsed.kind === 'table' ? parsed.rows.length : parsed.records.length,
      mapping: parsed.kind === 'table' ? guessMapping(parsed.columns) : null,
      fields: IMPORT_FIELDS,
    });
  }));

  function buildImport(req, p) {
    const mapping = req.body?.mapping && typeof req.body.mapping === 'object' ? req.body.mapping : {};
    const dateFormat = ['auto', 'dmy', 'mdy'].includes(req.body?.dateFormat) ? req.body.dateFormat : 'auto';
    const d = req.body?.defaults ?? {};
    const options = listOptions();
    const defaults = {
      status: STATUSES.includes(d.status) ? d.status : 'todo',
      priority: PRIORITIES.includes(d.priority) ? d.priority : 'medium',
      category: options.category.some((c) => c.value === d.category && !c.archived) ? d.category : 'general',
      assignee_id: d.assignee_id && db.prepare('SELECT id FROM users WHERE id = ? AND active = 1').get(Number(d.assignee_id)) ? Number(d.assignee_id) : null,
    };
    const headers = {};
    if (p.parsed.kind === 'table') for (const [i, f] of Object.entries(mapping)) headers[f] = p.parsed.columns[Number(i)];
    if (p.parsed.kind === 'table' && !Object.values(mapping).includes('title')) throw new HttpError(400, 'Choose which column holds the task title.', { field: 'mapping' });
    const ctx = {
      users: db.prepare('SELECT id, name, email, active FROM users').all().map((u) => ({ ...u, active: !!u.active })),
      categories: options.category.filter((c) => !c.archived), dateFormat, defaults, headers,
    };
    const existing = new Set(db.prepare('SELECT title, due_date FROM tasks WHERE deleted_at IS NULL').all().map((t) => `${t.title.toLowerCase()}|${t.due_date ?? ''}`));
    const seen = new Set();
    return rowsFromParsed(p.parsed, mapping).map((row, index) => {
      const r = normalizeRow(row, ctx);
      const key = `${r.task.title.toLowerCase()}|${r.task.due_date ?? ''}`;
      const duplicate = existing.has(key) ? 'existing' : seen.has(key) ? 'file' : null;
      seen.add(key);
      return { index, ...r, duplicate };
    });
  }

  app.post('/api/import/preview', requireAuth, wrap((req, res) => {
    const rows = buildImport(req, getPending(req));
    const newOptions = [...new Map(rows.flatMap((r) => r.newOptions).map((o) => [`${o.kind}:${o.value}`, o])).values()];
    res.json({
      rows: rows.map(({ index, task, errors, warnings, duplicate }) => ({ index, task, errors, warnings, duplicate })),
      summary: {
        total: rows.length, valid: rows.filter((r) => !r.errors.length).length, invalid: rows.filter((r) => r.errors.length).length,
        duplicates: rows.filter((r) => r.duplicate && !r.errors.length).length, warnings: rows.filter((r) => r.warnings.length).length, newOptions,
      },
    });
  }));

  app.post('/api/import/commit', requireAuth, wrap((req, res) => {
    const p = getPending(req);
    const skipDuplicates = req.body?.skipDuplicates !== false;
    const rows = buildImport(req, p);
    const toImport = rows.filter((r) => !r.errors.length && !(skipDuplicates && r.duplicate));
    if (!toImport.length) throw new HttpError(400, 'There is nothing to import: every row has a problem or is a duplicate.');
    // All or nothing: one transaction, every task validated by the same rules as the editor.
    const ids = tx(db, () => {
      for (const o of new Map(toImport.flatMap((r) => r.newOptions).map((o) => [`${o.kind}:${o.value}`, o])).values()) {
        const made = ensureOption(o.kind, o.label, req.user.id);
        for (const r of toImport) if (r.task.category === o.value) r.task.category = made.value;
      }
      return toImport.map((r) => {
        const data = validateTask(r.task, { db });
        checkTaskRules(db, { ...TASK_DEFAULTS, ...data });
        const id = insertTask(db, data, req.user.id, { imported_from: p.filename });
        if (data.assignee_id) notify([data.assignee_id], { taskId: id, kind: 'assigned', message: `${req.user.name} assigned you "${data.title}" (import)`, actorId: req.user.id });
        return id;
      });
    });
    pending.delete(String(req.body.token));
    audit(req, 'import.tasks', null, { filename: p.filename, created: ids.length, skipped: rows.length - ids.length });
    res.status(201).json({ created: ids.length, ids, skipped: rows.length - ids.length });
  }));

  // Sample files people can fill in.
  const SAMPLE = {
    header: ['Title', 'Status', 'Priority', 'Category', 'Department', 'Location', 'Start date', 'Due date', 'Due time', 'Assignee email', 'Labels', 'Checklist', 'Repeat', 'Reminder', 'Estimate', 'Description'],
    rows: [
      ['Renew office internet contract', 'To do', 'High', 'Finance', 'Admin', 'Head office', '', '2026-01-15', '10:00', '', 'contracts, vendors', '[ ] Compare offers; [ ] Get approval; [ ] Sign', 'Yearly', '1 week before', '2h', 'Current contract ends on 31 January.'],
      ['Monthly fire alarm test', 'To do', 'Medium', 'Office', 'Facilities', 'All floors', '', '2026-01-05', '', '', 'safety', '', 'Monthly', '1 day before', '30m', ''],
      ['Onboard new accountant', 'In progress', 'Urgent', 'HR', 'HR', '', '2026-01-02', '2026-01-06', '', '', 'onboarding', '[x] Contract signed; [ ] Laptop ready; [ ] Accounts created', '', '', '4h', 'Starts Monday.'],
    ],
  };
  app.get('/api/import/sample.csv', requireAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="opsly-import-template.csv"');
    res.send(`\ufeff${[SAMPLE.header, ...SAMPLE.rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n')}`);
  });
  app.get('/api/import/sample.xlsx', requireAuth, awrap(async (req, res) => {
    res.setHeader('Content-Type', FORMATS.xlsx.mime);
    res.setHeader('Content-Disposition', 'attachment; filename="opsly-import-template.xlsx"');
    res.send(await writeXlsx({ sheetName: 'Tasks', header: SAMPLE.header, rows: SAMPLE.rows, widths: [34, 12, 10, 12, 14, 14, 12, 12, 9, 24, 20, 44, 10, 16, 9, 40] }));
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // ---------- static front end ----------
  // Some hosts (Hostinger) serve .js/.css straight from disk with "keep for 7 days", ignoring our
  // headers, so a release kept running old code until people cleared their cache. The page itself
  // always comes from here (no-cache) and points at /b/<build>/..., a new address each release. Those
  // URLs never change content, so they may be cached for good. Relative imports keep the prefix.
  const publicDir = path.join(__dirname, '..', 'public');
  const rawIndex = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  const builtIndex = rawIndex.replace(/(href|src)="\/(css|js)\//g, `$1="/b/${build}/$2/`);
  const sendIndex = (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(builtIndex);
  };
  app.get(['/', '/index.html'], sendIndex);
  const forever = express.static(publicDir, { index: false, immutable: true, maxAge: '365d' });
  // A page opened before an update may still ask for a file under its old build: serve the current
  // copy, but do not let it be cached under the old address.
  const fresh = express.static(publicDir, { index: false, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') });
  app.use('/b/:build', (req, res, next) => (req.params.build === build ? forever : fresh)(req, res, next));
  app.use(express.static(publicDir, {
    index: 'index.html',
    setHeaders: (res, file) => {
      // The app has no build step, so file names never change between releases. "no-cache" makes
      // browsers and hosting caches check for a new copy every time (a cheap 304 when nothing changed),
      // so a new release (for example new theme colours) shows up without a hard refresh.
      if (/\.(html|css|js|mjs|webmanifest|svg)$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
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

  return { app, db, autoReports, alerts };
}
