// Admin dashboard: one call that answers "how is the office doing today?" for admins and managers.
// Tasks, people, equipment and (for those allowed to see them) expenses, plus what needs attention,
// what is coming up and what changed recently. Read-only; every number comes from live data.
import { HttpError, isValidDate } from '../tasks.js';
import { expenseAccess } from '../access.js';
import { buildReport } from './reports.js';

const DAY = 86400000;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const monthOf = (iso) => iso.slice(0, 7);
const prevMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };

export function buildDashboard(db, { user, today, now }) {
  const one = (sql, ...a) => db.prepare(sql).get(...a).n;
  const live = 'deleted_at IS NULL';
  const weekEnd = addDays(today, 7);
  const month = monthOf(today);
  const monthStartMs = Date.parse(`${month}-01T00:00:00Z`);

  const tasks = {
    open: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status != 'done'`),
    todo: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status = 'todo'`),
    inProgress: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status = 'in_progress'`),
    review: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status = 'review'`),
    done: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status = 'done'`),
    overdue: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status != 'done' AND due_date < ?`, today),
    dueToday: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status != 'done' AND due_date = ?`, today),
    dueWeek: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status != 'done' AND due_date > ? AND due_date <= ?`, today, weekEnd),
    unassigned: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status != 'done' AND assignee_id IS NULL`),
    doneThisMonth: one(`SELECT COUNT(*) n FROM tasks WHERE ${live} AND status = 'done' AND completed_at >= ?`, monthStartMs),
    weekly: buildReport(db, { days: 56, today, now }).weekly,
  };

  const empCounts = Object.fromEntries(db.prepare(`SELECT status, COUNT(*) n FROM employees WHERE ${live} GROUP BY status`).all().map((r) => [r.status, r.n]));
  const employees = {
    total: Object.values(empCounts).reduce((a, b) => a + b, 0),
    current: (empCounts.active ?? 0) + (empCounts.probation ?? 0) + (empCounts.on_leave ?? 0),
    probation: empCounts.probation ?? 0,
    onLeave: empCounts.on_leave ?? 0,
    joinedThisMonth: one(`SELECT COUNT(*) n FROM employees WHERE ${live} AND joining_date >= ? AND joining_date <= ?`, `${month}-01`, today),
    byDepartment: db.prepare(`SELECT CASE WHEN department = '' THEN 'No department' ELSE department END AS name, COUNT(*) AS n FROM employees
      WHERE ${live} AND status IN ('active','probation','on_leave') GROUP BY name ORDER BY n DESC, name LIMIT 8`).all(),
  };

  const assetCounts = Object.fromEntries(db.prepare(`SELECT status, COUNT(*) n FROM assets WHERE ${live} GROUP BY status`).all().map((r) => [r.status, r.n]));
  const assets = {
    total: Object.values(assetCounts).reduce((a, b) => a + b, 0),
    assigned: assetCounts.assigned ?? 0,
    available: assetCounts.available ?? 0,
    repair: assetCounts.repair ?? 0,
    damaged: assetCounts.damaged ?? 0,
    warrantyExpiring: one(`SELECT COUNT(*) n FROM assets WHERE ${live} AND status != 'retired' AND warranty_until >= ? AND warranty_until <= ?`, today, addDays(today, 30)),
  };

  // Expenses only for people allowed to see them (same rule as the Expenses page).
  let expenses = null;
  if (expenseAccess(user) !== 'none') {
    const months = [];
    for (let m = month, i = 0; i < 6; i += 1, m = prevMonth(m)) months.unshift(m);
    const rows = db.prepare(`SELECT substr(date, 1, 7) AS month, kind, SUM(amount) AS amount FROM expenses
      WHERE ${live} AND date >= ? AND date <= ? GROUP BY month, kind`).all(`${months[0]}-01`, `${month}-31`);
    const byMonth = months.map((m) => ({ month: m, spent: 0, received: 0 }));
    const idx = Object.fromEntries(byMonth.map((x) => [x.month, x]));
    for (const r of rows) if (idx[r.month]) idx[r.month][r.kind === 'expense' ? 'spent' : 'received'] = r.amount / 100;
    const cur = idx[month];
    const last = idx[prevMonth(month)];
    expenses = {
      month, spent: cur.spent, received: cur.received, lastMonthSpent: last?.spent ?? 0,
      entries: one(`SELECT COUNT(*) n FROM expenses WHERE ${live} AND date >= ? AND date <= ?`, `${month}-01`, `${month}-31`),
      byMonth,
      byCategory: db.prepare(`SELECT category, SUM(amount) AS amount FROM expenses WHERE ${live} AND kind = 'expense' AND date >= ? AND date <= ?
        GROUP BY category ORDER BY amount DESC LIMIT 6`).all(`${month}-01`, `${month}-31`).map((r) => ({ category: r.category, amount: r.amount / 100 })),
    };
  }

  // Needs attention: things someone should act on now.
  const attention = [];
  const add = (key, count, label, link) => { if (count) attention.push({ key, count, label, link }); };
  add('overdue', tasks.overdue, `overdue task${tasks.overdue === 1 ? '' : 's'}`, '/tasks?due=overdue');
  add('unassigned', tasks.unassigned, `open task${tasks.unassigned === 1 ? ' has' : 's have'} no one assigned`, '/tasks?assignee=none');
  const approvals = one("SELECT COUNT(*) n FROM approvals a JOIN tasks t ON t.id = a.task_id WHERE a.status = 'pending' AND t.deleted_at IS NULL AND a.approver_id = ?", user.id);
  add('approvals', approvals, `approval${approvals === 1 ? '' : 's'} waiting for you`, '/home');
  const leaverAssets = one(`SELECT COUNT(*) n FROM assets a JOIN employees e ON e.id = a.employee_id
    WHERE a.${live} AND a.status = 'assigned' AND e.status IN ('resigned','terminated')`);
  add('leaver_assets', leaverAssets, `asset${leaverAssets === 1 ? ' is' : 's are'} still with people who left`, '/assets');
  add('repairs', assets.repair, `asset${assets.repair === 1 ? '' : 's'} under repair`, '/assets');
  add('warranty', assets.warrantyExpiring, `warrant${assets.warrantyExpiring === 1 ? 'y ends' : 'ies end'} within 30 days`, '/assets');
  const offboarding = one(`SELECT COUNT(DISTINCT c.employee_id) n FROM employee_checklist c JOIN employees e ON e.id = c.employee_id
    WHERE e.${live} AND c.kind = 'offboarding' AND c.done_at IS NULL`);
  const urgentRequests = one("SELECT COUNT(*) n FROM office_requests WHERE deleted_at IS NULL AND status IN ('open','in_progress','waiting') AND priority IN ('urgent','high')");
  add('requests', urgentRequests, `urgent or high office request${urgentRequests === 1 ? '' : 's'} open`, '/office');
  const lowStock = one('SELECT COUNT(*) n FROM supplies WHERE deleted_at IS NULL AND quantity <= reorder_level');
  add('low_stock', lowStock, `suppl${lowStock === 1 ? 'y is' : 'ies are'} low on stock`, '/office');
  if (expenseAccess(user) !== 'none') {
    const overdueBills = one("SELECT COUNT(*) n FROM bills WHERE deleted_at IS NULL AND status = 'unpaid' AND due_date < ?", today);
    add('bills_overdue', overdueBills, `bill${overdueBills === 1 ? ' is' : 's are'} past the due date`, '/office');
  }
  add('offboarding', offboarding, `offboarding checklist${offboarding === 1 ? '' : 's'} not finished`, '/employees');

  // Coming up in the next 14 days: task deadlines, warranty ends, people joining.
  const until = addDays(today, 14);
  const upcoming = [
    ...db.prepare(`SELECT t.id, t.title, t.due_date AS date, t.priority, u.name AS who FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
      WHERE t.${live} AND t.status != 'done' AND t.due_date >= ? AND t.due_date <= ? ORDER BY t.due_date, t.id LIMIT 12`).all(today, until)
      .map((t) => ({ kind: 'task', id: t.id, title: t.title, date: t.date, priority: t.priority, who: t.who })),
    ...db.prepare(`SELECT id, asset_tag, name, warranty_until AS date FROM assets WHERE ${live} AND status != 'retired' AND warranty_until >= ? AND warranty_until <= ?
      ORDER BY warranty_until LIMIT 6`).all(today, until)
      .map((a) => ({ kind: 'warranty', id: a.id, title: `Warranty ends: ${a.asset_tag} ${a.name}`, date: a.date })),
    ...db.prepare(`SELECT id, name, joining_date AS date FROM employees WHERE ${live} AND joining_date > ? AND joining_date <= ? ORDER BY joining_date LIMIT 6`).all(today, until)
      .map((e) => ({ kind: 'joining', id: e.id, title: `${e.name} joins`, date: e.date })),
    ...(expenseAccess(user) !== 'none' ? db.prepare(`SELECT id, kind, amount, due_date AS date FROM bills WHERE ${live} AND status = 'unpaid' AND due_date >= ? AND due_date <= ?
      ORDER BY due_date LIMIT 6`).all(today, until).map((b) => ({ kind: 'bill', id: b.id, title: `${b.kind[0].toUpperCase()}${b.kind.slice(1)} bill due: Rs ${(b.amount / 100).toLocaleString('en-US')}`, date: b.date })) : []),
  ].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 15);

  // Recent changes to work, people and equipment (security events stay in the admin audit log).
  const activity = db.prepare(`
    SELECT * FROM (
      SELECT 'task' AS kind, h.task_id AS ref, t.title AS title, h.action, h.created_at, u.name AS who
        FROM task_history h JOIN tasks t ON t.id = h.task_id LEFT JOIN users u ON u.id = h.user_id WHERE t.deleted_at IS NULL
      UNION ALL
      SELECT 'asset', h.asset_id, a.asset_tag || ' ' || a.name, h.action, h.created_at, u.name
        FROM asset_history h JOIN assets a ON a.id = h.asset_id LEFT JOIN users u ON u.id = h.user_id
      UNION ALL
      SELECT 'employee', h.employee_id, e.name, h.action, h.created_at, u.name
        FROM employee_history h JOIN employees e ON e.id = h.employee_id LEFT JOIN users u ON u.id = h.user_id
    ) ORDER BY created_at DESC LIMIT 10`).all();

  const office = {
    openRequests: one("SELECT COUNT(*) n FROM office_requests WHERE deleted_at IS NULL AND status IN ('open','in_progress','waiting')"),
    lowStock,
  };
  // Latest automatic reports (the dashboard card links to them).
  const reports = db.prepare('SELECT id, kind, period_from AS "from", period_to AS "to", created_at FROM report_runs WHERE deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 3').all();
  return { today, tasks, employees, assets, expenses, attention, upcoming, activity, office, reports };
}

export function mountDashboard(app, { db, wrap, requireAuth, requireRole, now }) {
  app.get('/api/dashboard', requireAuth, requireRole('admin', 'manager'), wrap((req, res) => {
    const today = req.query.today ?? new Date(now()).toISOString().slice(0, 10);
    if (!isValidDate(today)) throw new HttpError(400, 'Use a date like 2026-03-01.');
    res.json(buildDashboard(db, { user: req.user, today, now: now() }));
  }));
}
