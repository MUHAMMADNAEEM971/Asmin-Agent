// Admin report for a period (a day, a week, a month or any dates): tasks, money, bills, office
// requests, equipment, stock, people and sign-in security, as one snapshot. The snapshot is saved
// when the report is made, so a report never changes afterwards; PDF and Excel are drawn from it.
// Dates are the office's local dates in the report's time zone.
import { EXPENSE_CATEGORIES } from './cashbook.js';
import { tablePdf } from './tablePdf.js';
import { writeXlsxBook } from './xlsx.js';

export const REPORT_KINDS = ['daily', 'weekly', 'monthly'];
export const KIND_LABEL = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', custom: 'Custom' };
const REQUEST_KIND = { maintenance: 'Maintenance', it: 'IT', internet: 'Internet', utility: 'Utilities', cleaning: 'Cleaning', furniture: 'Furniture', purchase: 'Purchase', other: 'Other' };
const BILL_KIND = { electricity: 'Electricity', gas: 'Gas', water: 'Water', internet: 'Internet', phone: 'Phone', rent: 'Rent', maintenance: 'Building maintenance', other: 'Other' };
const CATEGORY = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c.value, c.label]));
const LIST_CAP = 50;

// ---------- dates and time zones ----------
export function validTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}
const fmtCache = new Map();
function partsIn(ms, tz) {
  if (!fmtCache.has(tz)) fmtCache.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  const p = Object.fromEntries(fmtCache.get(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second) };
}
/** The office's local date (YYYY-MM-DD) and hour at a moment. */
export function localNow(ms, tz) {
  const p = partsIn(ms, tz);
  return { date: `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`, hour: p.h };
}
/** The moment a local date and hour happen in a time zone. */
export function zonedMs(date, hour, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const want = Date.UTC(y, mo - 1, d, hour);
  let guess = want;
  for (let i = 0; i < 3; i += 1) {
    const p = partsIn(guess, tz);
    guess += want - Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  }
  return guess;
}
export const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekdayOf = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() || 7; // Monday 1 … Sunday 7
const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
const prevMonthStart = (iso) => { const d = new Date(`${monthStart(iso)}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 10); };

/**
 * The most recent period whose report is due by `nowMs` for a schedule.
 * Daily: yesterday. Weekly: last complete Monday–Sunday. Monthly: last complete month.
 */
export function duePeriod(s, nowMs) {
  const { date: today, hour } = localNow(nowMs, s.timezone);
  const reached = (d) => d < today || (d === today && hour >= s.hour);
  if (s.kind === 'daily') {
    const due = reached(today) ? today : addDays(today, -1);
    const day = addDays(due, -1);
    return { from: day, to: day, due };
  }
  if (s.kind === 'weekly') {
    let due = today;
    while (weekdayOf(due) !== s.weekday) due = addDays(due, -1);
    if (!reached(due)) due = addDays(due, -7);
    const to = addDays(due, -weekdayOf(due)); // the Sunday before the due day
    return { from: addDays(to, -6), to, due };
  }
  let due = `${today.slice(0, 7)}-${String(s.monthday).padStart(2, '0')}`;
  if (!reached(due)) due = `${prevMonthStart(today).slice(0, 7)}-${String(s.monthday).padStart(2, '0')}`;
  const from = prevMonthStart(due);
  return { from, to: addDays(monthStart(due), -1), due };
}

// ---------- the snapshot ----------
const rs = (minor) => `Rs ${(Number(minor || 0) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const rupees = (minor) => Math.round(Number(minor || 0)) / 100;

export function buildAdminReport(db, { kind, from, to, timezone, nowMs }) {
  const start = zonedMs(from, 0, timezone);
  const end = zonedMs(addDays(to, 1), 0, timezone);
  const today = localNow(nowMs, timezone).date;
  const localDate = (ms) => localNow(ms, timezone).date;
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const count = (sql, ...a) => one(sql, ...a).n;

  // Tasks
  const created = count('SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND created_at >= ? AND created_at < ?', start, end);
  const done = all(`SELECT t.id, t.title, t.due_date, t.completed_at, u.name AS who FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
    WHERE t.deleted_at IS NULL AND t.status = 'done' AND t.completed_at >= ? AND t.completed_at < ?`, start, end);
  const withDue = done.filter((t) => t.due_date);
  const onTime = withDue.filter((t) => localDate(t.completed_at) <= t.due_date).length;
  const openNow = count("SELECT COUNT(*) n FROM tasks WHERE deleted_at IS NULL AND status <> 'done'");
  const overdue = all(`SELECT t.title, t.due_date, t.priority, u.name AS who FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
    WHERE t.deleted_at IS NULL AND t.status <> 'done' AND t.due_date IS NOT NULL AND t.due_date < ? ORDER BY t.due_date, t.id`, today);
  const byPerson = {};
  for (const t of done) byPerson[t.who ?? 'Unassigned'] = (byPerson[t.who ?? 'Unassigned'] ?? 0) + 1;

  // Money: petty cash funds and bills
  const entries = all(`SELECT e.date, e.kind, e.details, e.category, e.amount, f.name AS fund FROM expenses e JOIN cash_funds f ON f.id = e.fund_id
    WHERE e.deleted_at IS NULL AND e.date >= ? AND e.date <= ? ORDER BY e.date, e.id`, from, to);
  const spent = entries.filter((e) => e.kind === 'expense').reduce((s, e) => s + e.amount, 0);
  const received = entries.filter((e) => e.kind !== 'expense').reduce((s, e) => s + e.amount, 0);
  const byCat = {};
  for (const e of entries) if (e.kind === 'expense') byCat[e.category] = (byCat[e.category] ?? 0) + e.amount;
  const balances = all(`SELECT f.name, COALESCE(SUM(CASE WHEN e.kind = 'expense' THEN -e.amount ELSE e.amount END), 0) AS bal
    FROM cash_funds f LEFT JOIN expenses e ON e.fund_id = f.id AND e.deleted_at IS NULL AND e.date <= ? WHERE f.archived_at IS NULL GROUP BY f.id ORDER BY f.name`, to);
  const billsPaid = all(`SELECT b.kind, b.amount, b.paid_on, b.method, v.name AS vendor FROM bills b LEFT JOIN vendors v ON v.id = b.vendor_id
    WHERE b.deleted_at IS NULL AND b.status = 'paid' AND b.paid_on >= ? AND b.paid_on <= ? ORDER BY b.paid_on`, from, to);
  const billsOpen = all(`SELECT b.kind, b.amount, b.due_date, v.name AS vendor FROM bills b LEFT JOIN vendors v ON v.id = b.vendor_id
    WHERE b.deleted_at IS NULL AND b.status = 'unpaid' AND b.due_date <= ? ORDER BY b.due_date`, addDays(today, 14));
  const billsOverdue = billsOpen.filter((b) => b.due_date < today);

  // Office requests
  const raised = count('SELECT COUNT(*) n FROM office_requests WHERE deleted_at IS NULL AND created_at >= ? AND created_at < ?', start, end);
  const closed = all(`SELECT r.id, r.title, r.kind, r.status, r.actual_cost FROM office_requests r
    WHERE r.deleted_at IS NULL AND r.status IN ('done','rejected') AND r.resolved_at >= ? AND r.resolved_at < ? ORDER BY r.resolved_at`, start, end);
  const openRequests = all(`SELECT r.id, r.title, r.kind, r.priority, r.status, a.name AS who FROM office_requests r LEFT JOIN users a ON a.id = r.assignee_id
    WHERE r.deleted_at IS NULL AND r.status IN ('open','in_progress','waiting')
    ORDER BY CASE r.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, r.id`);
  const urgentOpen = openRequests.filter((r) => ['urgent', 'high'].includes(r.priority)).length;

  // Equipment
  const moves = all(`SELECT x.date, x.what, a.asset_tag, a.name, e.name AS person FROM (
      SELECT assigned_on AS date, 'Handed over' AS what, asset_id, employee_id FROM asset_assignments WHERE assigned_on >= ? AND assigned_on <= ?
      UNION ALL SELECT returned_on, 'Returned', asset_id, employee_id FROM asset_assignments WHERE returned_on >= ? AND returned_on <= ?
    ) x JOIN assets a ON a.id = x.asset_id LEFT JOIN employees e ON e.id = x.employee_id ORDER BY x.date`, from, to, from, to);
  const repairs = all(`SELECT m.kind, m.description, m.opened_on, m.closed_on, m.cost, a.asset_tag FROM asset_maintenance m JOIN assets a ON a.id = m.asset_id
    WHERE (m.opened_on >= ? AND m.opened_on <= ?) OR (m.closed_on >= ? AND m.closed_on <= ?) ORDER BY m.opened_on`, from, to, from, to);
  const repairCost = repairs.filter((m) => m.closed_on && m.closed_on >= from && m.closed_on <= to).reduce((s, m) => s + (m.cost ?? 0), 0);
  const warranty = all(`SELECT asset_tag, name, warranty_until FROM assets WHERE deleted_at IS NULL AND status <> 'retired'
    AND warranty_until IS NOT NULL AND warranty_until >= ? AND warranty_until <= ? ORDER BY warranty_until`, today, addDays(today, 30));
  const warrantyExpired = count("SELECT COUNT(*) n FROM assets WHERE deleted_at IS NULL AND status <> 'retired' AND warranty_until IS NOT NULL AND warranty_until < ?", today);
  const inRepair = count("SELECT COUNT(*) n FROM assets WHERE deleted_at IS NULL AND status = 'repair'");

  // Stock
  const lowStock = all('SELECT name, quantity, unit, reorder_level FROM supplies WHERE deleted_at IS NULL AND quantity <= reorder_level ORDER BY name');
  const issued = all(`SELECT s.name, s.unit, SUM(-m.qty) AS qty FROM supply_movements m JOIN supplies s ON s.id = m.supply_id
    WHERE m.kind = 'out' AND m.date >= ? AND m.date <= ? GROUP BY s.id ORDER BY qty DESC`, from, to);

  // People and security
  const joined = all("SELECT name, department, joining_date AS d FROM employees WHERE deleted_at IS NULL AND joining_date >= ? AND joining_date <= ? ORDER BY d", from, to);
  const left = all("SELECT name, department, leaving_date AS d FROM employees WHERE deleted_at IS NULL AND leaving_date >= ? AND leaving_date <= ? ORDER BY d", from, to);
  const headcount = count("SELECT COUNT(*) n FROM employees WHERE deleted_at IS NULL AND status IN ('active','probation','on_leave')");
  const failed = count("SELECT COUNT(*) n FROM audit_log WHERE action IN ('auth.login_failed','auth.2fa_failed','auth.login_blocked') AND created_at >= ? AND created_at < ?", start, end);
  const locked = count('SELECT COUNT(*) n FROM users WHERE active = 1 AND locked_until > ?', nowMs);

  const attention = overdue.length + urgentOpen + lowStock.length + billsOverdue.length + warranty.length + warrantyExpired;
  const summary = [
    ['Tasks', 'Completed', done.length], ['Tasks', 'Created', created],
    ['Tasks', 'Finished on time', withDue.length ? `${Math.round((onTime / withDue.length) * 100)}% (${onTime} of ${withDue.length})` : '—'],
    ['Tasks', 'Open now', openNow], ['Tasks', 'Overdue now', overdue.length],
    ['Money', 'Spent (petty cash)', rs(spent), true], ['Money', 'Received (petty cash)', rs(received), true],
    ['Money', 'Bills paid', `${billsPaid.length} · ${rs(billsPaid.reduce((s, b) => s + b.amount, 0))}`, true],
    ['Money', 'Bills overdue now', `${billsOverdue.length} · ${rs(billsOverdue.reduce((s, b) => s + b.amount, 0))}`, true],
    ['Office', 'Requests raised', raised], ['Office', 'Requests closed', closed.length], ['Office', 'Urgent or high still open', urgentOpen],
    ['Office', 'Supplies low on stock', lowStock.length],
    ['Equipment', 'Handovers and returns', moves.length], ['Equipment', 'Repairs and services', repairs.length],
    ['Equipment', 'In repair now', inRepair], ['Equipment', 'Repair cost (closed)', rs(repairCost), true],
    ['Equipment', 'Warranties ending in 30 days', warranty.length], ['Equipment', 'Warranties expired', warrantyExpired],
    ['People', 'Staff now', headcount], ['People', 'Joined', joined.length], ['People', 'Left', left.length],
    ['Security', 'Failed sign-ins', failed], ['Security', 'Accounts locked now', locked],
  ].map(([area, label, value, money]) => ({ area, label, value, money: !!money }));

  const cap = (rows) => rows.slice(0, LIST_CAP);
  const more = (rows, what) => (rows.length > LIST_CAP ? `Showing ${LIST_CAP} of ${rows.length} ${what}.` : undefined);
  const sections = [
    { key: 'overdue', title: 'Overdue tasks (now)', note: more(overdue, 'tasks'), columns: [['Task', 0.5], ['Assigned to', 0.2], ['Due', 0.15], ['Priority', 0.15]],
      rows: cap(overdue).map((t) => [t.title, t.who ?? 'Unassigned', t.due_date, t.priority]), empty: 'No overdue tasks.' },
    { key: 'done_by_person', title: 'Tasks completed by person', columns: [['Person', 0.7], ['Completed', 0.3, 'right']],
      rows: Object.entries(byPerson).sort((a, b) => b[1] - a[1]).map(([n, c]) => [n, c]), empty: 'No tasks completed in this period.' },
    { key: 'spending', money: true, title: 'Spending by category', columns: [['Category', 0.7], ['Spent', 0.3, 'right']],
      rows: Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => [CATEGORY[c] ?? c, rs(v)]), xlsx: Object.entries(byCat).map(([c, v]) => [CATEGORY[c] ?? c, rupees(v)]), empty: 'No spending in this period.' },
    { key: 'funds', money: true, title: 'Fund balances at the end of the period', columns: [['Fund', 0.7], ['Balance', 0.3, 'right']],
      rows: balances.map((f) => [f.name, rs(f.bal)]), xlsx: balances.map((f) => [f.name, rupees(f.bal)]), empty: 'No funds.' },
    { key: 'entries', money: true, title: 'Petty cash entries', note: entries.length > 200 ? `Showing 200 of ${entries.length} entries; download Expenses for all.` : undefined,
      columns: [['Date', 0.12], ['Fund', 0.18], ['Details', 0.36], ['Category', 0.16], ['Spent', 0.09, 'right'], ['Received', 0.09, 'right']],
      rows: entries.slice(0, 200).map((e) => [e.date, e.fund, e.details, CATEGORY[e.category] ?? e.category, e.kind === 'expense' ? rs(e.amount) : '', e.kind === 'expense' ? '' : rs(e.amount)]),
      xlsx: entries.map((e) => [e.date, e.fund, e.details, CATEGORY[e.category] ?? e.category, e.kind === 'expense' ? rupees(e.amount) : '', e.kind === 'expense' ? '' : rupees(e.amount)]), empty: 'No entries in this period.' },
    { key: 'bills_paid', money: true, title: 'Bills paid', columns: [['Bill', 0.3], ['Company', 0.3], ['Paid on', 0.2], ['Amount', 0.2, 'right']],
      rows: billsPaid.map((b) => [BILL_KIND[b.kind], b.vendor ?? '', b.paid_on, rs(b.amount)]), xlsx: billsPaid.map((b) => [BILL_KIND[b.kind], b.vendor ?? '', b.paid_on, rupees(b.amount)]), empty: 'No bills paid in this period.' },
    { key: 'bills_due', money: true, title: 'Bills overdue or due in the next 14 days (now)', columns: [['Bill', 0.3], ['Company', 0.3], ['Due', 0.2], ['Amount', 0.2, 'right']],
      rows: billsOpen.map((b) => [`${BILL_KIND[b.kind]}${b.due_date < today ? ' (overdue)' : ''}`, b.vendor ?? '', b.due_date, rs(b.amount)]), xlsx: billsOpen.map((b) => [BILL_KIND[b.kind], b.vendor ?? '', b.due_date, rupees(b.amount)]), empty: 'Nothing due.' },
    { key: 'requests_open', title: 'Office requests still open (now)', note: more(openRequests, 'requests'), columns: [['No.', 0.08], ['Request', 0.42], ['Type', 0.14], ['Priority', 0.12], ['Assigned to', 0.24]],
      rows: cap(openRequests).map((r) => [`#${r.id}`, r.title, REQUEST_KIND[r.kind], r.priority, r.who ?? '—']), empty: 'No open requests.' },
    { key: 'requests_closed', title: 'Office requests closed', columns: [['No.', 0.08], ['Request', 0.52], ['Result', 0.2], ['Cost', 0.2, 'right']],
      rows: closed.map((r) => [`#${r.id}`, r.title, r.status === 'done' ? 'Done' : 'Rejected', r.actual_cost === null ? '' : rs(r.actual_cost)]), empty: 'None closed in this period.' },
    { key: 'moves', title: 'Equipment handed over and returned', columns: [['Date', 0.15], ['What', 0.15], ['Asset', 0.4], ['Employee', 0.3]],
      rows: moves.map((m) => [m.date, m.what, `${m.asset_tag} ${m.name}`, m.person ?? '']), empty: 'No handovers or returns.' },
    { key: 'repairs', title: 'Repairs and services', columns: [['Asset', 0.14], ['Work', 0.4], ['Started', 0.14], ['Finished', 0.14], ['Cost', 0.18, 'right']],
      rows: repairs.map((m) => [m.asset_tag, m.description, m.opened_on, m.closed_on ?? 'open', m.cost === null ? '' : rs(m.cost)]), empty: 'No repairs or services.' },
    { key: 'warranty', title: 'Warranties ending in the next 30 days (now)', columns: [['Asset', 0.2], ['Name', 0.5], ['Warranty ends', 0.3]],
      rows: warranty.map((a) => [a.asset_tag, a.name, a.warranty_until]), empty: 'No warranties ending soon.' },
    { key: 'low_stock', title: 'Supplies low on stock (now)', columns: [['Item', 0.5], ['In stock', 0.25, 'right'], ['Reorder at', 0.25, 'right']],
      rows: lowStock.map((s) => [s.name, `${s.quantity} ${s.unit}`, s.reorder_level]), empty: 'Nothing is low.' },
    { key: 'issued', title: 'Supplies issued', columns: [['Item', 0.7], ['Quantity', 0.3, 'right']],
      rows: issued.map((s) => [s.name, `${s.qty} ${s.unit}`]), empty: 'Nothing issued.' },
    { key: 'people', title: 'People who joined or left', columns: [['Date', 0.2], ['Name', 0.35], ['Department', 0.25], ['', 0.2]],
      rows: [...joined.map((p) => [p.d, p.name, p.department, 'Joined']), ...left.map((p) => [p.d, p.name, p.department, 'Left'])].sort((a, b) => a[0].localeCompare(b[0])), empty: 'Nobody joined or left.' },
  ];

  return {
    v: 1, kind, from, to, timezone, today, madeAt: nowMs,
    headline: { completed: done.length, overdue: overdue.length, spent: rupees(spent), urgentRequests: urgentOpen, lowStock: lowStock.length, billsOverdue: billsOverdue.length, warranty: warranty.length, attention },
    summary, sections,
  };
}

/** What a person may see of a report: money parts only with Expenses access. */
export function viewFor(snapshot, { money }) {
  if (money) return snapshot;
  return {
    ...snapshot,
    headline: { ...snapshot.headline, spent: null, billsOverdue: null },
    summary: snapshot.summary.filter((s) => !s.money),
    sections: snapshot.sections.filter((s) => !s.money),
    moneyHidden: true,
  };
}

const fmtDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export function periodLabel(s) {
  if (s.kind === 'monthly') return new Date(`${s.from}T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return s.from === s.to ? fmtDay(s.from) : `${fmtDay(s.from)} – ${fmtDay(s.to)}`;
}
export const reportTitle = (s) => `${KIND_LABEL[s.kind]} report · ${periodLabel(s)}`;
export const fileBase = (s) => `opsly-${s.kind}-report-${s.from}${s.from === s.to ? '' : `-to-${s.to}`}`;

export function reportPdf(snapshot) {
  const made = new Date(snapshot.madeAt);
  return tablePdf({
    title: reportTitle(snapshot),
    subtitle: `${snapshot.timezone}${snapshot.moneyHidden ? ' · money sections hidden for your access' : ''}`,
    madeAt: made,
    sections: [
      { heading: 'Summary', columns: [{ h: 'Area', w: 0.2 }, { h: 'Measure', w: 0.5 }, { h: 'Value', w: 0.3, align: 'right' }], rows: snapshot.summary.map((s) => [s.area, s.label, s.value]) },
      ...snapshot.sections.map((sec) => ({
        heading: sec.note ? `${sec.title} — ${sec.note}` : sec.title,
        columns: sec.columns.map(([h, w, align]) => ({ h, w, align })),
        rows: sec.rows, empty: sec.empty,
      })),
    ],
  });
}

export function reportXlsx(snapshot) {
  return writeXlsxBook({
    title: reportTitle(snapshot),
    sheets: [
      { name: 'Summary', header: ['Area', 'Measure', 'Value'], rows: [['Report', 'Period', periodLabel(snapshot)], ['Report', 'Made', new Date(snapshot.madeAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'], ...snapshot.summary.map((s) => [s.area, s.label, s.value])], widths: [14, 34, 26] },
      ...snapshot.sections.map((sec) => ({ name: sec.title.replace(/ \(now\)$/, ''), header: sec.columns.map(([h]) => h || 'Note'), rows: sec.xlsx ?? sec.rows, widths: sec.columns.map(([, w]) => Math.max(10, Math.round(w * 110))) })),
    ],
  });
}
