// Approvals: someone asks a manager or admin to approve a task (a purchase, leave, access...).
// While a request is pending the task cannot be marked done. Every step is in task history,
// the audit log and the people's notifications. Requests are never deleted, only decided or cancelled.
import { HttpError, canEdit, addHistory } from '../tasks.js';

const NOTE_MAX = 1000;
const cleanNote = (v) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, NOTE_MAX) : '');

export function mountApprovals(app, { db, audit, wrap, requireAuth, tx, now, notify }) {
  const select = `SELECT a.*, r.name AS requested_by_name, ap.name AS approver_name, d.name AS decided_by_name,
      t.title AS task_title, t.status AS task_status, t.deleted_at AS task_deleted_at
    FROM approvals a
    JOIN users r ON r.id = a.requested_by
    JOIN users ap ON ap.id = a.approver_id
    LEFT JOIN users d ON d.id = a.decided_by
    JOIN tasks t ON t.id = a.task_id`;
  const byId = (id) => db.prepare(`${select} WHERE a.id = ?`).get(Number(id));
  const forTask = (taskId) => db.prepare(`${select} WHERE a.task_id = ? ORDER BY a.id DESC`).all(taskId);
  const loadTask = (id) => {
    const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(id));
    if (!t) throw new HttpError(404, 'Task not found.');
    return t;
  };
  const isApprover = (u) => u && u.active && (u.role === 'admin' || u.role === 'manager');

  app.locals.approvalsFor = forTask;
  const pendingStmt = () => db.prepare(`SELECT a.id, a.approver_id, u.name AS approver_name FROM approvals a JOIN users u ON u.id = a.approver_id
    WHERE a.task_id = ? AND a.status = 'pending'`);
  app.locals.pendingApproval = (taskId) => pendingStmt().get(taskId) ?? null;

  // People who can approve: active managers and admins.
  app.get('/api/approvers', requireAuth, (req, res) => {
    res.json(db.prepare("SELECT id, name, role FROM users WHERE active = 1 AND role IN ('admin','manager') ORDER BY name COLLATE NOCASE").all());
  });

  // My approvals inbox. ?view=waiting (default: waiting on me) | sent (I asked) | all (admins).
  app.get('/api/approvals', requireAuth, wrap((req, res) => {
    const view = ['waiting', 'sent', 'decided', 'all'].includes(req.query.view) ? req.query.view : 'waiting';
    let where = "a.approver_id = ? AND a.status = 'pending' AND t.deleted_at IS NULL";
    let args = [req.user.id];
    if (view === 'sent') { where = 'a.requested_by = ?'; }
    if (view === 'decided') { where = "a.decided_by = ? AND a.status IN ('approved','rejected')"; }
    if (view === 'all') {
      if (req.user.role === 'member') throw new HttpError(403, 'Only managers and admins can see all approvals.');
      where = '1 = 1'; args = [];
    }
    const items = db.prepare(`${select} WHERE ${where} ORDER BY a.id DESC LIMIT 200`).all(...args);
    const waitingCount = db.prepare(`SELECT COUNT(*) AS n FROM approvals a JOIN tasks t ON t.id = a.task_id
      WHERE a.approver_id = ? AND a.status = 'pending' AND t.deleted_at IS NULL`).get(req.user.id).n;
    res.json({ items, waitingCount });
  }));

  app.post('/api/tasks/:id/approvals', requireAuth, wrap((req, res) => {
    const approval = tx(db, () => {
      const t = loadTask(req.params.id);
      if (t.deleted_at) throw new HttpError(409, 'This task is in the trash.');
      if (t.status === 'done') throw new HttpError(409, 'This task is already done. Reopen it to ask for approval.');
      if (!canEdit(req.user, t)) throw new HttpError(403, 'Only the task creator, its assignee or a manager can ask for approval.');
      const approverId = Number(req.body?.approver_id);
      const approver = Number.isInteger(approverId) ? db.prepare('SELECT * FROM users WHERE id = ?').get(approverId) : null;
      if (!isApprover(approver)) throw new HttpError(400, 'Choose an active manager or admin to approve.', { field: 'approver_id' });
      if (approver.id === req.user.id) throw new HttpError(400, 'You cannot approve your own request. Choose someone else.', { field: 'approver_id' });
      if (pendingStmt().get(t.id)) throw new HttpError(409, 'This task is already waiting for approval.');
      const note = cleanNote(req.body?.note);
      const r = db.prepare('INSERT INTO approvals (task_id, requested_by, approver_id, note, created_at) VALUES (?,?,?,?,?)')
        .run(t.id, req.user.id, approver.id, note, now());
      addHistory(db, t.id, req.user.id, 'approval_requested', { approver: approver.name, note });
      notify([approver.id], { taskId: t.id, kind: 'approval', message: `${req.user.name} asked you to approve "${t.title}"`, actorId: req.user.id });
      return byId(r.lastInsertRowid);
    });
    audit(req, 'approval.requested', `task:${approval.task_id}`, { id: approval.id, approver_id: approval.approver_id });
    res.status(201).json({ approval });
  }));

  app.post('/api/approvals/:id/decide', requireAuth, wrap((req, res) => {
    const decision = req.body?.decision;
    if (!['approved', 'rejected'].includes(decision)) throw new HttpError(400, 'Choose approve or reject.', { field: 'decision' });
    const note = cleanNote(req.body?.note);
    if (decision === 'rejected' && !note) throw new HttpError(400, 'Please say why, so the requester knows what to change.', { field: 'note' });
    const approval = tx(db, () => {
      const a = byId(req.params.id);
      if (!a) throw new HttpError(404, 'Approval request not found.');
      if (a.status !== 'pending') throw new HttpError(409, `This request was already ${a.status}.`);
      if (a.task_deleted_at) throw new HttpError(409, 'The task is in the trash.');
      // The named approver decides; an admin can step in (e.g. the approver is away).
      if (a.approver_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, `Only ${a.approver_name} or an admin can decide this request.`);
      if (a.requested_by === req.user.id) throw new HttpError(403, 'You cannot decide your own request.');
      db.prepare('UPDATE approvals SET status = ?, decision_note = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = ?')
        .run(decision, note, now(), req.user.id, a.id, 'pending');
      addHistory(db, a.task_id, req.user.id, decision === 'approved' ? 'approval_approved' : 'approval_rejected', { note });
      const t = loadTask(a.task_id);
      notify([a.requested_by, t.assignee_id], {
        taskId: t.id, kind: 'approval',
        message: `${req.user.name} ${decision} "${t.title}"${note ? `: ${note.slice(0, 120)}` : ''}`, actorId: req.user.id,
      });
      return byId(a.id);
    });
    audit(req, `approval.${decision}`, `task:${approval.task_id}`, { id: approval.id });
    res.json({ approval });
  }));

  app.post('/api/approvals/:id/cancel', requireAuth, wrap((req, res) => {
    const approval = tx(db, () => {
      const a = byId(req.params.id);
      if (!a) throw new HttpError(404, 'Approval request not found.');
      if (a.status !== 'pending') throw new HttpError(409, `This request was already ${a.status}.`);
      if (a.requested_by !== req.user.id && req.user.role === 'member') throw new HttpError(403, 'Only the person who asked, or a manager, can cancel this request.');
      db.prepare("UPDATE approvals SET status = 'cancelled', decided_at = ?, decided_by = ? WHERE id = ?").run(now(), req.user.id, a.id);
      addHistory(db, a.task_id, req.user.id, 'approval_cancelled', {});
      return byId(a.id);
    });
    audit(req, 'approval.cancelled', `task:${approval.task_id}`, { id: approval.id });
    res.json({ approval });
  }));
}
