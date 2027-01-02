// Reports for managers and admins, plus audit log export for admins.
import { HttpError, csvCell, slaInfo } from '../tasks.js';
import { writeXlsx } from '../xlsx.js';
import { tablePdf } from '../tablePdf.js';

const DAY = 86400000;
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
/** Monday (UTC) of the week holding ms, as YYYY-MM-DD. */
const weekStart = (ms) => {
  const d = new Date(ms);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/** Build the report object for the last `days` days, or for the days `from`..`to` (the viewer's
 *  calendar days: `tz` is their getTimezoneOffset() in minutes). Pure over the DB, so unit tests can call it. */
export function buildReport(db, { days = 90, today = new Date().toISOString().slice(0, 10), now = Date.now(), from = null, to = null, tz = 0 } = {}) {
  const ranged = Boolean(from && to);
  const since = ranged ? Date.parse(`${from}T00:00:00Z`) + tz * 60000 : now - days * DAY;
  const until = ranged ? Date.parse(`${to}T00:00:00Z`) + DAY + tz * 60000 : Infinity;
  if (ranged) days = Math.round((until - since) / DAY);
  const inRange = (ms) => ms >= since && ms < until;
  const localDay = (ms) => new Date(ms - tz * 60000).toISOString().slice(0, 10);
  const tasks = db.prepare('SELECT * FROM tasks WHERE deleted_at IS NULL').all();
  const users = Object.fromEntries(db.prepare('SELECT id, name, active FROM users').all().map((u) => [u.id, u]));
  const cats = Object.fromEntries(db.prepare("SELECT value, label FROM options WHERE kind = 'category'").all().map((o) => [o.value, o.label]));
  const catName = (c) => cats[c] ?? ({ general: 'General', it: 'IT', hr: 'HR', finance: 'Finance', office: 'Office', security: 'Security' })[c] ?? c;

  const open = tasks.filter((t) => t.status !== 'done');
  const overdue = open.filter((t) => t.due_date && t.due_date < today);
  const createdIn = tasks.filter((t) => inRange(t.created_at));
  const doneIn = tasks.filter((t) => t.status === 'done' && t.completed_at && inRange(t.completed_at));
  const finishHours = doneIn.map((t) => (t.completed_at - t.created_at) / 3600000).filter((h) => h >= 0);
  const withDue = doneIn.filter((t) => t.due_date);
  const onTime = withDue.filter((t) => new Date(t.completed_at).toISOString().slice(0, 10) <= t.due_date);
  const slaDone = doneIn.map((t) => slaInfo(t, now)).filter(Boolean).flat();
  const late = open.filter((t) => (slaInfo(t, now) ?? []).some((e) => e.state === 'late'));

  // Weekly created vs completed, oldest first; at most 26 weeks.
  const weeks = [];
  const nWeeks = Math.min(26, Math.max(1, Math.ceil(days / 7)));
  let w = Date.parse(`${weekStart(now)}T00:00:00Z`) - (nWeeks - 1) * 7 * DAY;
  for (let i = 0; i < nWeeks; i += 1, w += 7 * DAY) weeks.push({ week: new Date(w).toISOString().slice(0, 10), created: 0, completed: 0 });
  const byWeek = Object.fromEntries(weeks.map((x) => [x.week, x]));
  for (const t of tasks) {
    if (byWeek[weekStart(t.created_at)]) byWeek[weekStart(t.created_at)].created += 1;
    if (t.status === 'done' && t.completed_at && byWeek[weekStart(t.completed_at)]) byWeek[weekStart(t.completed_at)].completed += 1;
  }

  const group = (keyOf, nameOf) => {
    const m = new Map();
    const get = (k) => {
      if (!m.has(k)) m.set(k, { key: k, name: nameOf(k), open: 0, overdue: 0, done: 0, hours: [] });
      return m.get(k);
    };
    for (const t of open) { const g = get(keyOf(t)); g.open += 1; if (t.due_date && t.due_date < today) g.overdue += 1; }
    for (const t of doneIn) { const g = get(keyOf(t)); g.done += 1; if (t.completed_at >= t.created_at) g.hours.push((t.completed_at - t.created_at) / 3600000); }
    return [...m.values()].map(({ hours, ...g }) => ({ ...g, medianHours: round1(median(hours)) }))
      .sort((a, b) => b.overdue - a.overdue || b.open - a.open || String(a.name).localeCompare(String(b.name)));
  };

  // Day by day for ranges up to about two months (a "daily" view); the weekly chart above otherwise.
  let daily = null;
  if (days <= 62) {
    const start = ranged ? from : localDay(since + DAY);
    const end = ranged ? to : today;
    daily = [];
    for (let d = Date.parse(`${start}T00:00:00Z`); d <= Date.parse(`${end}T00:00:00Z`); d += DAY) daily.push({ day: new Date(d).toISOString().slice(0, 10), created: 0, completed: 0 });
    const byDay = Object.fromEntries(daily.map((x) => [x.day, x]));
    for (const t of createdIn) if (byDay[localDay(t.created_at)]) byDay[localDay(t.created_at)].created += 1;
    for (const t of doneIn) if (byDay[localDay(t.completed_at)]) byDay[localDay(t.completed_at)].completed += 1;
  }
  const doneList = [...doneIn].sort((a, b) => b.completed_at - a.completed_at).slice(0, 100)
    .map((t) => ({ id: t.id, title: t.title, assignee: t.assignee_id ? users[t.assignee_id]?.name ?? null : null, completed_at: t.completed_at, due_date: t.due_date, late: Boolean(t.due_date && localDay(t.completed_at) > t.due_date) }));

  const approvals = db.prepare('SELECT status, created_at, decided_at FROM approvals WHERE created_at >= ? AND created_at < ?').all(since, Number.isFinite(until) ? until : 8.64e15);
  const decided = approvals.filter((a) => a.status === 'approved' || a.status === 'rejected');

  return {
    days, today, generated_at: now, from: ranged ? from : localDay(since + DAY), to: ranged ? to : today, ranged,
    summary: {
      created: createdIn.length,
      completed: doneIn.length,
      open: open.length,
      overdue: overdue.length,
      pastTimeLimit: late.length,
      medianHoursToFinish: round1(median(finishHours)),
      avgHoursToFinish: finishHours.length ? round1(finishHours.reduce((a, b) => a + b, 0) / finishHours.length) : null,
      onTimeRate: withDue.length ? Math.round((onTime.length / withDue.length) * 100) : null,
      onTimeOf: withDue.length,
      timeLimitsMetRate: slaDone.length ? Math.round((slaDone.filter((e) => e.state === 'met').length / slaDone.length) * 100) : null,
      approvalsPending: db.prepare("SELECT COUNT(*) AS n FROM approvals a JOIN tasks t ON t.id = a.task_id WHERE a.status = 'pending' AND t.deleted_at IS NULL").get().n,
      approvalsApproved: decided.filter((a) => a.status === 'approved').length,
      approvalsRejected: decided.filter((a) => a.status === 'rejected').length,
      medianHoursToDecide: round1(median(decided.map((a) => (a.decided_at - a.created_at) / 3600000))),
    },
    weekly: weeks,
    daily,
    doneList,
    byPerson: group((t) => t.assignee_id ?? 0, (k) => (k ? users[k]?.name ?? `User ${k}` : 'Unassigned')),
    byCategory: group((t) => t.category, catName),
    byPriority: ['urgent', 'high', 'medium', 'low'].map((p) => ({
      key: p, open: open.filter((t) => t.priority === p).length, overdue: overdue.filter((t) => t.priority === p).length,
      medianHours: round1(median(doneIn.filter((t) => t.priority === p && t.completed_at >= t.created_at).map((t) => (t.completed_at - t.created_at) / 3600000))),
    })),
  };
}

export function mountReports(app, { db, audit, wrap, awrap, requireAuth, requireRole }) {
  const daysOf = (q) => {
    const d = Number(q.days ?? 90);
    if (!Number.isInteger(d) || d < 7 || d > 365) throw new HttpError(400, 'Choose a period between 7 and 365 days.');
    return d;
  };
  const todayOf = (q) => (isDate(q.today) ? q.today : new Date().toISOString().slice(0, 10));
  // A day (from = to) or any range of dates up to a year; otherwise the last `days` days.
  const periodOf = (q) => {
    const base = { today: todayOf(q) };
    if (q.from === undefined && q.to === undefined) return { ...base, days: daysOf(q) };
    if (!isDate(q.from) || !isDate(q.to)) throw new HttpError(400, 'Choose both dates (From and To).');
    if (q.from > q.to) throw new HttpError(400, '"From" must be on or before "To".');
    if ((Date.parse(q.to) - Date.parse(q.from)) / DAY > 366) throw new HttpError(400, 'Choose at most one year.');
    const tz = Number(q.tz ?? 0);
    if (!Number.isInteger(tz) || Math.abs(tz) > 840) throw new HttpError(400, 'Unknown time zone.');
    return { ...base, from: q.from, to: q.to, tz };
  };

  app.get('/api/reports', requireAuth, requireRole('admin', 'manager'), wrap((req, res) => {
    res.json(buildReport(db, periodOf(req.query)));
  }));

  app.get('/api/reports/export', requireAuth, requireRole('admin', 'manager'), awrap(async (req, res) => {
    const format = req.query.format;
    if (!['csv', 'xlsx', 'pdf'].includes(format)) throw new HttpError(400, 'Choose CSV, Excel or PDF.');
    const r = buildReport(db, periodOf(req.query));
    const span = r.ranged ? (r.from === r.to ? r.from : `${r.from} to ${r.to}`) : `last ${r.days} days`;
    const header = ['Section', 'Name', 'Open', 'Overdue', `Done (${span})`, 'Median hours to finish'];
    const rows = [
      ['Summary', 'Created', r.summary.created, '', '', ''],
      ['Summary', 'Completed', r.summary.completed, '', '', ''],
      ['Summary', 'Open now', r.summary.open, r.summary.overdue, '', r.summary.medianHoursToFinish],
      ['Summary', 'On-time rate %', r.summary.onTimeRate, '', '', ''],
      ['Summary', 'Time limits met %', r.summary.timeLimitsMetRate, '', '', ''],
      ...r.byPerson.map((g) => ['Person', g.name, g.open, g.overdue, g.done, g.medianHours]),
      ...r.byCategory.map((g) => ['Category', g.name, g.open, g.overdue, g.done, g.medianHours]),
      ...r.byPriority.map((g) => ['Priority', g.key, g.open, g.overdue, '', g.medianHours]),
      ...(r.daily ? r.daily.map((x) => ['Day', x.day, '', '', x.completed, `created ${x.created}`]) : r.weekly.map((x) => ['Week starting', x.week, '', '', x.completed, `created ${x.created}`])),
      ...r.doneList.map((t) => ['Finished', t.title, '', t.late ? 'late' : '', new Date(t.completed_at).toISOString().slice(0, 10), t.assignee ?? '']),
    ];
    const name = r.ranged ? `opsly-report-${r.from}${r.from === r.to ? '' : `-to-${r.to}`}` : `opsly-report-${r.today}-${r.days}d`;
    audit(req, 'export.report', null, { format, days: r.days, ...(r.ranged ? { from: r.from, to: r.to } : {}) });
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return res.send(`\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`);
    }
    if (format === 'pdf') {
      const cols = header.map((h, i) => ({ h, w: [0.14, 0.3, 0.1, 0.1, 0.16, 0.2][i], align: i >= 2 ? 'right' : 'left' }));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
      return res.send(await tablePdf({ title: `Task report · ${span}`, subtitle: r.ranged ? `made ${r.today}` : `to ${r.today}`, sections: [{ columns: cols, rows }] }));
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(await writeXlsx({ sheetName: 'Report', header, rows, widths: [16, 30, 10, 10, 18, 22] }));
  }));

  // Audit log export (admins). Filters: action prefix, from/to dates (UTC days). Up to 50,000 rows.
  app.get('/api/audit/export', requireAuth, requireRole('admin'), awrap(async (req, res) => {
    const format = req.query.format;
    if (!['csv', 'xlsx'].includes(format)) throw new HttpError(400, 'Choose CSV or Excel.');
    const where = ['1=1'];
    const args = [];
    if (typeof req.query.action === 'string' && req.query.action) {
      if (!/^[a-z_.]{1,40}$/.test(req.query.action)) throw new HttpError(400, 'Unknown activity filter.');
      where.push('action LIKE ?'); args.push(`${req.query.action}%`);
    }
    for (const [k, op, add] of [['from', '>=', 0], ['to', '<', DAY]]) {
      if (req.query[k] === undefined || req.query[k] === '') continue;
      if (!isDate(req.query[k])) throw new HttpError(400, 'Dates must be YYYY-MM-DD.');
      where.push(`created_at ${op} ?`); args.push(Date.parse(`${req.query[k]}T00:00:00Z`) + add);
    }
    if (isDate(req.query.from) && isDate(req.query.to) && req.query.from > req.query.to) throw new HttpError(400, '"From" must be on or before "To".');
    const rows = db.prepare(`SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 50000`).all(...args);
    const header = ['ID', 'When (UTC)', 'Who', 'Action', 'Target', 'Details', 'IP address', 'Device'];
    const data = rows.map((r) => [r.id, new Date(r.created_at).toISOString().replace('T', ' ').slice(0, 19), r.user_email ?? '', r.action, r.target ?? '', r.details === '{}' ? '' : r.details, r.ip ?? '', r.user_agent ?? '']);
    audit(req, 'export.audit', null, { format, count: rows.length, action: req.query.action || null, from: req.query.from || null, to: req.query.to || null });
    const name = `opsly-audit-${new Date().toISOString().slice(0, 10)}`;
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
      return res.send(`\uFEFF${[header, ...data].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`);
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(await writeXlsx({ sheetName: 'Audit log', header, rows: data, widths: [8, 20, 28, 24, 16, 50, 16, 40] }));
  }));
}
