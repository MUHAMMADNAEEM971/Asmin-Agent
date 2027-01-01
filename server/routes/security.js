// Security: login history, signed-in devices and account unlock.
// Login history is read from the append-only audit log (nothing new is stored, nothing can be edited).
// Everyone sees their own sign-ins and devices; admins see everyone's. Signing out an admin's devices
// or unlocking an admin needs a Super Admin (same rule as the People page).
import { HttpError, csvCell } from '../tasks.js';
import { writeXlsx } from '../xlsx.js';

const LOGIN_ACTIONS = ['setup.completed', 'auth.login', 'auth.login_failed', 'auth.login_blocked', 'auth.locked', 'auth.2fa_failed', 'auth.logout'];
const RESULT = {
  'setup.completed': 'Set up Opsly',
  'auth.login': 'Signed in', 'auth.login_failed': 'Wrong password', 'auth.login_blocked': 'Refused', 'auth.locked': 'Account locked',
  'auth.2fa_failed': 'Wrong code', 'auth.logout': 'Signed out',
};
const RESULT_FILTER = {
  ok: ['auth.login', 'setup.completed'],
  failed: ['auth.login_failed', 'auth.2fa_failed', 'auth.login_blocked', 'auth.locked'],
  locked: ['auth.locked', 'auth.login_blocked'],
  logout: ['auth.logout'],
};

/** "Chrome on Windows" from a user-agent string. Good enough to recognise your own devices. */
export function describeDevice(ua = '') {
  const s = String(ua);
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /SamsungBrowser/.test(s) ? 'Samsung Internet'
    : /Firefox\//.test(s) ? 'Firefox' : /CriOS|Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : /node|curl|undici/i.test(s) ? 'Script' : 'Browser';
  const os = /iPhone|iPod/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows'
    : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

export function mountSecurity(app, { db, audit, wrap, awrap, requireAuth, requireRole, now, sessionAlive }) {
  const isSuper = (u) => Boolean(u?.super_admin) && u.role === 'admin';
  const admin = [requireAuth, requireRole('admin')];

  function logins({ userId, result, q, before, limit = 100 }) {
    const actions = RESULT_FILTER[result] ?? LOGIN_ACTIONS;
    if (result && !RESULT_FILTER[result]) throw new HttpError(400, 'Unknown result filter.');
    const where = [`a.action IN (${actions.map(() => '?').join(',')})`];
    const args = [...actions];
    if (userId) { where.push("(a.user_id = ? OR a.target = ?)"); args.push(userId, `user:${userId}`); }
    if (q) { where.push("(u.name LIKE ? OR a.user_email LIKE ? OR a.details LIKE ? OR a.ip LIKE ?)"); const like = `%${String(q).slice(0, 60)}%`; args.push(like, like, like, like); }
    if (/^\d+$/.test(String(before ?? ''))) { where.push('a.id < ?'); args.push(Number(before)); }
    return db.prepare(`SELECT a.id, a.action, a.user_id, a.user_email, a.target, a.details, a.ip, a.user_agent, a.created_at, u.name AS user_name
      FROM audit_log a LEFT JOIN users u ON u.id = COALESCE(a.user_id, CAST(substr(a.target, 6) AS INTEGER))
      WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ?`).all(...args, Math.min(Number(limit) || 100, 500))
      .map((r) => {
        const d = JSON.parse(r.details);
        return {
          id: r.id, at: r.created_at, action: r.action, result: d.reason === 'unknown_email' ? 'No such account' : d.reason === 'deactivated' ? 'Account switched off' : RESULT[r.action], ok: ['auth.login', 'auth.logout', 'setup.completed'].includes(r.action),
          user: r.user_name ? { id: r.user_id ?? Number(String(r.target).slice(5)), name: r.user_name } : null,
          email: r.user_email ?? d.email ?? null,
          reason: d.reason === 'unknown_email' ? 'no account with this email' : d.reason === 'deactivated' ? 'account switched off' : d.reason === 'locked' ? 'account locked' : d.attempts ? `attempt ${d.attempts}` : d.method === 'backup' ? 'with a backup code' : d.remember ? 'kept signed in' : '',
          ip: r.ip, device: describeDevice(r.user_agent),
        };
      });
  }
  function sessionsOf(userId, currentHash) {
    const t = now();
    return db.prepare('SELECT rowid AS id, token_hash, created_at, last_seen, expires_at, ip, user_agent, remember FROM sessions WHERE user_id = ? ORDER BY last_seen DESC').all(userId)
      .filter((s) => sessionAlive(s, t))
      .map((s) => ({ id: s.id, created_at: s.created_at, last_seen: s.last_seen, expires_at: s.expires_at, ip: s.ip, device: describeDevice(s.user_agent), remember: !!s.remember, current: s.token_hash === currentHash }));
  }
  const target = (id) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
    if (!u) throw new HttpError(404, 'User not found.');
    return u;
  };
  const guardAdminTarget = (req, u, what) => {
    if (u.role === 'admin' && u.id !== req.user.id && !isSuper(req.user)) {
      audit(req, 'access.denied', req.originalUrl, { method: req.method, needs: 'super_admin' });
      throw new HttpError(403, `Only a Super Admin can ${what} an admin.`);
    }
  };

  // ---------- your own ----------
  app.get('/api/me/logins', requireAuth, wrap((req, res) => res.json(logins({ userId: req.user.id, limit: 20 }))));
  app.get('/api/me/sessions', requireAuth, wrap((req, res) => res.json(sessionsOf(req.user.id, req.session.token_hash))));
  app.delete('/api/me/sessions/:id(\\d+)', requireAuth, wrap((req, res) => {
    const s = db.prepare('SELECT rowid AS id, token_hash FROM sessions WHERE rowid = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
    if (!s) throw new HttpError(404, 'That device is already signed out.');
    if (s.token_hash === req.session.token_hash) throw new HttpError(400, 'This is the device you are using. Use Sign out instead.');
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
    audit(req, 'auth.session_revoked', `user:${req.user.id}`, {});
    res.json(sessionsOf(req.user.id, req.session.token_hash));
  }));
  app.post('/api/me/sessions/sign-out-others', requireAuth, wrap((req, res) => {
    const n = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(req.user.id, req.session.token_hash).changes;
    audit(req, 'auth.sessions_revoked', `user:${req.user.id}`, { count: n });
    res.json({ signedOut: n, sessions: sessionsOf(req.user.id, req.session.token_hash) });
  }));

  // ---------- admins ----------
  app.get('/api/security/summary', ...admin, wrap((req, res) => {
    const t = now();
    const one = (sql, ...a) => db.prepare(sql).get(...a).n;
    const live = db.prepare('SELECT user_id, expires_at, last_seen, remember FROM sessions').all().filter((s) => sessionAlive(s, t));
    res.json({
      failed24h: one("SELECT COUNT(*) n FROM audit_log WHERE action IN ('auth.login_failed','auth.2fa_failed') AND created_at >= ?", t - 86400000),
      signins24h: one("SELECT COUNT(*) n FROM audit_log WHERE action = 'auth.login' AND created_at >= ?", t - 86400000),
      locked: db.prepare('SELECT id, name, email, locked_until FROM users WHERE locked_until > ? AND active = 1 ORDER BY name').all(t),
      adminsWithout2fa: db.prepare("SELECT id, name FROM users WHERE role = 'admin' AND active = 1 AND (totp_enabled IS NULL OR totp_enabled = 0) ORDER BY name").all(),
      superAdmins: db.prepare("SELECT id, name FROM users WHERE super_admin = 1 AND role = 'admin' AND active = 1 ORDER BY name").all(),
      activeSessions: live.length,
      signedInPeople: new Set(live.map((s) => s.user_id)).size,
    });
  }));
  app.get('/api/security/logins', ...admin, wrap((req, res) => {
    res.json(logins({ userId: req.query.user ? Number(req.query.user) : null, result: req.query.result || null, q: req.query.q, before: req.query.before }));
  }));
  app.get('/api/security/logins/export', ...admin, awrap(async (req, res) => {
    const rows = logins({ userId: req.query.user ? Number(req.query.user) : null, result: req.query.result || null, q: req.query.q, limit: 500 });
    const header = ['Time (UTC)', 'Person', 'Email', 'Result', 'Detail', 'IP address', 'Device'];
    const data = rows.map((r) => [new Date(r.at).toISOString().replace('T', ' ').slice(0, 19), r.user?.name ?? '', r.email ?? '', r.result, r.reason, r.ip ?? '', r.device]);
    const format = req.query.format ?? 'csv';
    audit(req, 'security.logins_exported', null, { format, count: rows.length });
    const name = `opsly-login-history-${new Date(now()).toISOString().slice(0, 10)}`;
    if (format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
      return res.send(await writeXlsx({ sheetName: 'Login history', header, rows: data, widths: [20, 22, 28, 16, 24, 18, 22] }));
    }
    if (format !== 'csv') throw new HttpError(400, 'Unknown export format.');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
    res.send(`\ufeff${[header, ...data].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`);
  }));
  app.get('/api/users/:id(\\d+)/sessions', ...admin, wrap((req, res) => res.json(sessionsOf(target(req.params.id).id, req.session.token_hash))));
  app.post('/api/users/:id(\\d+)/sign-out', ...admin, wrap((req, res) => {
    const u = target(req.params.id);
    guardAdminTarget(req, u, 'sign out');
    const n = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, req.session.token_hash).changes;
    audit(req, 'user.signed_out', `user:${u.id}`, { count: n });
    res.json({ signedOut: n });
  }));
  app.post('/api/users/:id(\\d+)/unlock', ...admin, wrap((req, res) => {
    const u = target(req.params.id);
    guardAdminTarget(req, u, 'unlock');
    db.prepare('UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE id = ?').run(u.id);
    audit(req, 'user.unlocked', `user:${u.id}`);
    res.json({ ok: true });
  }));
}
