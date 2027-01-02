// Two-step sign-in: authenticator-app codes (TOTP) with one-time backup codes.
// Flow: password OK -> short-lived "ticket" -> 6-digit code -> session.
import { HttpError } from '../tasks.js';
import { verifyPassword, newToken, sha256, rateLimiter } from '../security.js';
import {
  newSecret, verifyTotp, newBackupCodes, hashBackupCode, otpauthUrl, qrDataUrl,
} from '../totp.js';

export const REQUIRE_2FA = ['off', 'privileged', 'everyone'];
const TICKET_MS = 5 * 60 * 1000;
const MIN = 60 * 1000;

export function twoFactorHelpers(db) {
  const setting = (key, fallback) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? fallback;
  const required2fa = () => { const v = setting('require_2fa', 'off'); return REQUIRE_2FA.includes(v) ? v : 'off'; };
  /** Is two-step sign-in required for this person by the organisation's setting? */
  const isRequiredFor = (user) => {
    const r = required2fa();
    return r === 'everyone' || (r === 'privileged' && ['admin', 'manager'].includes(user.role));
  };
  const mustSetup = (user) => !user.totp_enabled && isRequiredFor(user);
  return { setting, required2fa, isRequiredFor, mustSetup };
}

/**
 * Check a 6-digit code or a backup code for a user. On success the code is used up
 * (TOTP step remembered, backup code removed) and the method is returned; otherwise null.
 */
export function useSecondFactor(db, user, code) {
  if (!user.totp_enabled || !user.totp_secret) return null;
  const step = verifyTotp(user.totp_secret, code, { lastStep: user.totp_last_step });
  if (step !== null) {
    db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, user.id);
    return 'totp';
  }
  const hashes = JSON.parse(user.backup_codes || '[]');
  const h = hashBackupCode(code);
  if (String(code ?? '').replace(/[^a-z0-9]/gi, '').length === 8 && hashes.includes(h)) {
    db.prepare('UPDATE users SET backup_codes = ? WHERE id = ?').run(JSON.stringify(hashes.filter((x) => x !== h)), user.id);
    return 'backup_code';
  }
  return null;
}

export function mountTwoFactor(app, ctx) {
  const { db, audit, startSession, wrap, requireAuth, requireRole, publicUser, now, maxFailedLogins, lockMs, loginRateLimit, tx } = ctx;
  const { required2fa, isRequiredFor } = twoFactorHelpers(db);
  const tickets = new Map(); // sha256(ticket) -> { userId, expires, attempts }

  /** Called by the login route once the password is right. */
  ctx.issueTicket = (user, { remember = false } = {}) => {
    for (const [k, v] of tickets) if (v.expires < now()) tickets.delete(k);
    const ticket = newToken();
    tickets.set(sha256(ticket), { userId: user.id, expires: now() + TICKET_MS, attempts: 0, remember });
    return ticket;
  };

  const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const codesLeft = (u) => JSON.parse(u.backup_codes || '[]').length;
  const requirePassword = (req) => {
    if (typeof req.body?.password !== 'string' || !verifyPassword(req.body.password, req.user.password_hash)) {
      throw new HttpError(400, 'Password is incorrect.', { field: 'password' });
    }
  };

  // Step 2 of sign-in.
  app.post('/api/auth/2fa', rateLimiter({ windowMs: MIN, max: loginRateLimit }), wrap((req, res) => {
    const key = sha256(String(req.body?.ticket ?? ''));
    const t = tickets.get(key);
    if (!t || t.expires < now()) {
      tickets.delete(key);
      throw new HttpError(401, 'Sign-in timed out. Please enter your email and password again.', { restart: true });
    }
    const user = getUser(t.userId);
    if (!user || !user.active) { tickets.delete(key); throw new HttpError(401, 'Please sign in again.', { restart: true }); }
    if (user.locked_until > now()) {
      tickets.delete(key);
      const mins = Math.ceil((user.locked_until - now()) / MIN);
      throw new HttpError(423, `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, { restart: true });
    }
    const method = useSecondFactor(db, user, req.body?.code);
    if (!method) {
      t.attempts += 1;
      const attempts = user.failed_attempts + 1;
      if (attempts >= maxFailedLogins) {
        db.prepare('UPDATE users SET failed_attempts = 0, locked_until = ? WHERE id = ?').run(now() + lockMs, user.id);
        tickets.delete(key);
        audit(req, 'auth.locked', `user:${user.id}`, { attempts, step: '2fa' }, user);
        throw new HttpError(423, 'Too many wrong codes. The account is locked for 15 minutes.', { restart: true });
      }
      db.prepare('UPDATE users SET failed_attempts = ? WHERE id = ?').run(attempts, user.id);
      audit(req, 'auth.2fa_failed', `user:${user.id}`, { attempts }, user);
      throw new HttpError(401, 'That code is not right. Check the time on your phone and try the newest code.', { field: 'code' });
    }
    tickets.delete(key);
    db.prepare('UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE id = ?').run(user.id);
    const fresh = getUser(user.id);
    const csrf = startSession(req, res, fresh, { remember: Boolean(t.remember) });
    audit(req, 'auth.login', `user:${user.id}`, { method }, fresh);
    res.json({ user: publicUser(fresh), csrf, backupCodesLeft: codesLeft(fresh), usedBackupCode: method === 'backup_code' });
  }));

  app.get('/api/auth/2fa', requireAuth, (req, res) => {
    res.json({ enabled: !!req.user.totp_enabled, backupCodesLeft: codesLeft(req.user), required: isRequiredFor(req.user), policy: required2fa() });
  });

  // Start setting up: a new secret is kept (not yet active) until a code proves the phone has it.
  app.post('/api/auth/2fa/setup', requireAuth, wrap((req, res) => {
    if (req.user.totp_enabled) throw new HttpError(409, 'Two-step sign-in is already on.');
    requirePassword(req);
    const secret = newSecret();
    db.prepare('UPDATE users SET totp_secret = ?, totp_last_step = 0 WHERE id = ?').run(secret, req.user.id);
    const url = otpauthUrl({ secret, email: req.user.email });
    res.json({ secret, otpauth: url, qr: qrDataUrl(url) });
  }));

  app.post('/api/auth/2fa/enable', requireAuth, wrap((req, res) => {
    const u = getUser(req.user.id);
    if (u.totp_enabled) throw new HttpError(409, 'Two-step sign-in is already on.');
    if (!u.totp_secret) throw new HttpError(400, 'Start the setup first.');
    // Setting up: allow a phone clock up to a minute off (sign-in itself stays at ±30 seconds).
    const step = verifyTotp(u.totp_secret, req.body?.code, { window: 2 });
    if (step === null) throw new HttpError(400, 'That code is not right. Type the 6 digits your app shows now.', { field: 'code' });
    const codes = newBackupCodes();
    tx(db, () => {
      db.prepare('UPDATE users SET totp_enabled = 1, totp_last_step = ?, backup_codes = ? WHERE id = ?')
        .run(step, JSON.stringify(codes.map(hashBackupCode)), u.id);
      // Any other signed-in device must now sign in with a code too.
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(u.id, req.session.token_hash);
    });
    audit(req, 'auth.2fa_enabled', `user:${u.id}`);
    res.json({ ok: true, backupCodes: codes });
  }));

  app.post('/api/auth/2fa/disable', requireAuth, wrap((req, res) => {
    if (!req.user.totp_enabled) throw new HttpError(409, 'Two-step sign-in is already off.');
    if (isRequiredFor(req.user)) throw new HttpError(403, 'Your organisation requires two-step sign-in for your role, so it cannot be turned off.');
    requirePassword(req);
    if (!useSecondFactor(db, req.user, req.body?.code)) throw new HttpError(400, 'That code is not right.', { field: 'code' });
    db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = 0, backup_codes = '[]' WHERE id = ?").run(req.user.id);
    audit(req, 'auth.2fa_disabled', `user:${req.user.id}`);
    res.json({ ok: true });
  }));

  app.post('/api/auth/2fa/backup-codes', requireAuth, wrap((req, res) => {
    if (!req.user.totp_enabled) throw new HttpError(409, 'Turn on two-step sign-in first.');
    requirePassword(req);
    const codes = newBackupCodes();
    db.prepare('UPDATE users SET backup_codes = ? WHERE id = ?').run(JSON.stringify(codes.map(hashBackupCode)), req.user.id);
    audit(req, 'auth.2fa_backup_codes_renewed', `user:${req.user.id}`);
    res.json({ backupCodes: codes });
  }));

  // An admin helps someone who lost their phone and their backup codes.
  app.post('/api/users/:id/reset-2fa', requireAuth, requireRole('admin'), wrap((req, res) => {
    const u = getUser(Number(req.params.id));
    if (!u) throw new HttpError(404, 'User not found.');
    if (u.id === req.user.id) throw new HttpError(400, 'Use Settings to change your own two-step sign-in.');
    tx(db, () => {
      db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = 0, backup_codes = '[]' WHERE id = ?").run(u.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    });
    audit(req, 'user.2fa_reset', `user:${u.id}`, { email: u.email });
    res.json({ ok: true });
  }));

  // Organisation setting: who must use two-step sign-in.
  app.get('/api/settings', requireAuth, requireRole('admin'), (req, res) => res.json({ require_2fa: required2fa() }));
  app.patch('/api/settings', requireAuth, requireRole('admin'), wrap((req, res) => {
    const v = req.body?.require_2fa;
    if (!REQUIRE_2FA.includes(v)) throw new HttpError(400, 'Choose off, admins and managers, or everyone.', { field: 'require_2fa' });
    if (v !== 'off' && !req.user.totp_enabled) {
      throw new HttpError(400, 'Turn on two-step sign-in for your own account first, so you are not locked out.', { field: 'require_2fa' });
    }
    const before = required2fa();
    db.prepare('INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run('require_2fa', v, req.user.id, now());
    audit(req, 'settings.updated', 'require_2fa', { from: before, to: v });
    res.json({ require_2fa: v });
  }));
}
