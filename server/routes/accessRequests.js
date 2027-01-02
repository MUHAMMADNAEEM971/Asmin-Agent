// "Request access": someone without an account asks to join; an admin approves or rejects.
// - Nothing is created and nothing is visible until an admin approves: approving goes through the
//   normal "Add person" checks (role, Expenses access, password policy) and is one transaction.
// - The public answer is the same for new, already-requested and existing emails (no account guessing).
// - Per-IP limit, one open request per email, a cap on how many can wait, and a hidden field for bots.
// - Admins can switch requests off; every request and decision is in the audit log.
import { HttpError } from '../tasks.js';
import { rateLimiter } from '../security.js';
import { requestEmail, approvedEmail } from '../mailer.js';

const MIN = 60_000;
export const MAX_PENDING = 100;
const DONE = 'Thanks! Your request was sent to the admin. You will get an email when it is approved. If you already have an account, go back and sign in, or use "Forgot password?".';

export function mountAccessRequests(app, { db, audit, wrap, now, mailer, appOrigin, requireAuth, requireRole, requestRateLimit = 5 }) {
  const limiter = rateLimiter({ windowMs: 60 * MIN, max: requestRateLimit });
  const origin = (req) => appOrigin || `${req.protocol}://${req.get('host')}`;
  const enabled = () => (db.prepare("SELECT value FROM settings WHERE key = 'access_requests'").get()?.value ?? 'on') !== 'off';
  const pendingCount = () => db.prepare("SELECT COUNT(*) AS n FROM access_requests WHERE status = 'pending'").get().n;
  const admins = () => db.prepare("SELECT id, name, email FROM users WHERE role = 'admin' AND active = 1").all();

  app.get('/api/auth/request-access/available', (req, res) => res.json({ enabled: enabled() }));

  app.post('/api/auth/request-access', limiter, wrap((req, res) => {
    if (!enabled()) throw new HttpError(403, 'Requests are switched off. Ask your admin to add you.');
    if (!admins().length) throw new HttpError(503, 'Opsly is not set up yet, so there is no admin to approve requests.');
    const b = req.body ?? {};
    const name = typeof b.name === 'string' ? b.name.trim().replace(/\s+/g, ' ') : '';
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    const note = typeof b.note === 'string' ? b.note.trim() : '';
    if (!name || name.length > 80) throw new HttpError(400, 'Enter your full name (max 80 characters).', { field: 'name' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) throw new HttpError(400, 'Enter a valid email address.', { field: 'email' });
    if (note.length > 300) throw new HttpError(400, 'Keep the note under 300 characters.', { field: 'note' });
    const ip = String(req.ip ?? '').slice(0, 64);
    // Hidden "website" field: people never see it, simple bots fill it in. Answer as if it worked.
    if (typeof b.website === 'string' && b.website) { audit(req, 'access.request_ignored', null, { email, reason: 'bot_field' }, null); return res.json({ ok: true, message: DONE }); }
    // The person always sees the same answer (so nobody can test which emails have accounts), but the
    // admins always hear about it, at most once an hour per email.
    const tellAdmins = (message) => {
      const recent = db.prepare("SELECT 1 FROM notifications WHERE kind = 'access_request' AND message = ? AND created_at > ?").get(message.slice(0, 300), now() - 60 * MIN);
      if (recent) return;
      const stmt = db.prepare('INSERT INTO notifications (user_id, task_id, kind, message, actor_id, created_at) VALUES (?,?,?,?,?,?)');
      for (const a of admins()) stmt.run(a.id, null, 'access_request', message.slice(0, 300), null, now());
    };
    const existing = db.prepare('SELECT id, active FROM users WHERE email = ?').get(email);
    if (existing) {
      audit(req, 'access.request_ignored', null, { email, reason: 'has_account' }, null);
      tellAdmins(existing.active
        ? `${name} (${email}) asked for access but already has an account. If they cannot sign in, open People and use Reset password.`
        : `${name} (${email}) asked for access. Their account is switched off: open People to switch it back on.`);
      return res.json({ ok: true, message: DONE });
    }
    const prior = db.prepare("SELECT status FROM access_requests WHERE email = ? AND (status = 'pending' OR (status = 'rejected' AND decided_at > ?)) ORDER BY id DESC").get(email, now() - 24 * 60 * MIN);
    if (prior) {
      audit(req, 'access.request_ignored', null, { email, reason: 'already_requested' }, null);
      tellAdmins(prior.status === 'pending'
        ? `${name} (${email}) asked again for access. Their request is waiting in People.`
        : `${name} (${email}) asked again for access after it was rejected today. Open People to add them if that was a mistake.`);
      return res.json({ ok: true, message: DONE });
    }
    if (pendingCount() >= MAX_PENDING) throw new HttpError(429, 'Too many requests are waiting. Please ask your admin directly.');
    const r = db.prepare('INSERT INTO access_requests (name, email, note, status, created_at, ip) VALUES (?,?,?,?,?,?)').run(name, email, note, 'pending', now(), ip);
    const id = Number(r.lastInsertRowid);
    audit(req, 'access.requested', `access_request:${id}`, { email }, null);
    const list = admins();
    const stmt = db.prepare('INSERT INTO notifications (user_id, task_id, kind, message, actor_id, created_at) VALUES (?,?,?,?,?,?)');
    for (const a of list) stmt.run(a.id, null, 'access_request', `${name} (${email}) asked for access. Open People to approve or reject.`.slice(0, 300), null, now());
    if (mailer) {
      for (const a of list) {
        Promise.resolve().then(() => mailer.send({ to: a.email, ...requestEmail({ adminName: a.name, name, email, note, link: `${origin(req)}/#/users` }) }))
          .catch((err) => console.error(`Access request email to admin ${a.id} failed: ${err.message}`));
      }
    }
    res.json({ ok: true, message: DONE });
  }));

  app.get('/api/access-requests', requireAuth, requireRole('admin'), (req, res) => {
    const pending = db.prepare("SELECT id, name, email, note, created_at FROM access_requests WHERE status = 'pending' ORDER BY id").all();
    res.json({ enabled: enabled(), pending });
  });

  app.post('/api/access-requests/settings', requireAuth, requireRole('admin'), wrap((req, res) => {
    if (typeof req.body?.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false.');
    const value = req.body.enabled ? 'on' : 'off';
    db.prepare(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('access_requests', ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(value, req.user.id, now());
    audit(req, 'settings.updated', 'settings:access_requests', { access_requests: value });
    res.json({ enabled: enabled() });
  }));

  app.post('/api/access-requests/:id/reject', requireAuth, requireRole('admin'), wrap((req, res) => {
    const id = Number(req.params.id);
    const changed = db.prepare("UPDATE access_requests SET status = 'rejected', decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'").run(now(), req.user.id, id).changes;
    if (!changed) throw new HttpError(409, 'This request was already handled. Refresh the page.');
    audit(req, 'access.rejected', `access_request:${id}`, {});
    res.json({ ok: true });
  }));

  /**
   * Called by POST /api/users inside its transaction when the new person came from a request.
   * Returns the request, or throws if it is not pending or the email was changed.
   */
  function approveInTx(req, requestId, email, userId) {
    const row = db.prepare('SELECT * FROM access_requests WHERE id = ?').get(Number(requestId));
    if (!row || row.status !== 'pending') throw new HttpError(409, 'This request was already handled. Refresh the page.');
    if (row.email !== email) throw new HttpError(400, 'The email must match the request. Reject it and add the person yourself to use another email.', { field: 'email' });
    db.prepare("UPDATE access_requests SET status = 'approved', decided_at = ?, decided_by = ?, user_id = ? WHERE id = ?").run(now(), req.user.id, userId, row.id);
    return row;
  }
  function afterApproved(req, row, user) {
    audit(req, 'access.approved', `access_request:${row.id}`, { user: user.id, role: user.role });
    if (!mailer) return false;
    Promise.resolve().then(() => mailer.send({ to: user.email, ...approvedEmail({ name: user.name, email: user.email, link: `${origin(req)}/` }) }))
      .catch((err) => console.error(`Access approved email to user ${user.id} failed: ${err.message}`));
    return true;
  }
  return { approveInTx, afterApproved };
}
