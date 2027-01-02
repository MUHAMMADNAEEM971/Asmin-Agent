// Forgot password: a one-time link sent to the email the admin saved for the person.
// - The answer is the same whether or not the email belongs to someone (no account guessing).
// - Tokens are random (256 bits), stored only as a SHA-256 hash, expire after 30 minutes and work once.
// - Asking again cancels older links. At most 3 emails per person per hour, and a per-IP limit.
// - A reset clears lockouts, signs the person out everywhere, and is written to the audit log.
//   Two-step sign-in stays on: the code is still needed at the next sign-in.
import crypto from 'node:crypto';
import { HttpError } from '../tasks.js';
import { hashPassword, passwordProblem, rateLimiter } from '../security.js';
import { resetEmail, changedEmail } from '../mailer.js';

export const RESET_MINUTES = 30;
const MIN = 60_000;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function mountPasswordReset(app, { db, audit, wrap, now, mailer, appOrigin, resetRateLimit = 10 }) {
  const limiter = rateLimiter({ windowMs: 15 * MIN, max: resetRateLimit });
  const origin = (req) => appOrigin || `${req.protocol}://${req.get('host')}`;

  app.get('/api/auth/reset/available', (req, res) => res.json({ email: Boolean(mailer) }));

  app.post('/api/auth/forgot', limiter, wrap((req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email || email.length > 254 || !email.includes('@')) throw new HttpError(400, 'Enter the email you sign in with.', { field: 'email' });
    if (!mailer) throw new HttpError(503, 'Password reset by email is not set up yet. Ask your admin to reset your password.');
    const done = { ok: true, message: `If ${email} belongs to an active account, a reset link is on its way. Check your inbox (and spam) in a minute.` };
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user || !user.active) {
      audit(req, 'auth.reset_requested', user ? `user:${user.id}` : null, { email, sent: false, reason: user ? 'deactivated' : 'unknown_email' }, null);
      return res.json(done);
    }
    const t = now();
    const recent = db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > ?').get(user.id, t - 60 * MIN).n;
    if (recent >= 3) {
      audit(req, 'auth.reset_requested', `user:${user.id}`, { sent: false, reason: 'too_many' }, null);
      return res.json(done);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(t, user.id); // older links stop working
    db.prepare('INSERT INTO password_resets (user_id, token_hash, created_at, expires_at, ip) VALUES (?,?,?,?,?)')
      .run(user.id, sha256(token), t, t + RESET_MINUTES * MIN, String(req.ip ?? '').slice(0, 64));
    audit(req, 'auth.reset_requested', `user:${user.id}`, { sent: true }, null);
    // The token goes after "#", so it never reaches server logs or other sites as a Referer.
    const link = `${origin(req)}/#/reset?token=${token}`;
    // Sent in the background, so the answer takes the same time for known and unknown emails.
    Promise.resolve().then(() => mailer.send({ to: user.email, ...resetEmail({ name: user.name, link, minutes: RESET_MINUTES }) }))
      .catch((err) => console.error(`Password reset email to user ${user.id} failed: ${err.message}`));
    res.json(done);
  }));

  function findToken(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const row = db.prepare(`SELECT r.*, u.email, u.name, u.active FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ?`).get(sha256(token));
    if (!row || row.used_at || row.expires_at < now() || !row.active) return null;
    return row;
  }
  const BAD = 'This reset link has expired or was already used. Ask for a new one on the sign-in page.';

  app.post('/api/auth/reset/check', limiter, wrap((req, res) => {
    const row = findToken(req.body?.token);
    if (!row) throw new HttpError(410, BAD);
    res.json({ email: row.email, name: row.name });
  }));

  app.post('/api/auth/reset', limiter, wrap((req, res) => {
    const row = findToken(req.body?.token);
    if (!row) throw new HttpError(410, BAD);
    const p = passwordProblem(req.body?.password, row.email);
    if (p) throw new HttpError(400, p, { field: 'password' });
    const t = now();
    // Mark used only if still unused, so two tabs racing with one link can't both succeed.
    const claimed = db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ? AND used_at IS NULL').run(t, row.id).changes;
    if (!claimed) throw new HttpError(410, BAD);
    db.prepare('UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = 0 WHERE id = ?').run(hashPassword(req.body.password), row.user_id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
    audit(req, 'user.password_reset_by_email', `user:${row.user_id}`, {}, null);
    Promise.resolve().then(() => mailer?.send({ to: row.email, ...changedEmail({ name: row.name }) }))
      .catch((err) => console.error(`Password changed email to user ${row.user_id} failed: ${err.message}`));
    res.json({ ok: true, email: row.email });
  }));
}
