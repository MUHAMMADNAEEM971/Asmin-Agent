// Bell alerts: warranties ending, supplies running low and bills falling due. A check runs with the
// report scheduler (every 5 minutes) and right after stock or a bill changes. Each stage is sent
// once (alert_log), and alerts of one type found in the same check become one bell message, so
// the first check after switching on never floods anyone.
//   Warranty: 30 days before, 7 days before, and when it has ended (ended in the last 7 days).
//   Low stock: when an item is at or below its reorder level; again only after it was restocked.
//   Bills:     3 days before, on the due date, and once overdue. Only to people with Expenses access.
import { HttpError } from '../tasks.js';
import { expenseAccess } from '../access.js';
import { validTimeZone, localNow } from '../adminReport.js';

const TYPES = ['warranty', 'stock', 'bills'];
const BILL_KIND = { electricity: 'Electricity', gas: 'Gas', water: 'Water', internet: 'Internet', phone: 'Phone', rent: 'Rent', maintenance: 'Building maintenance', other: 'Other' };
const SHOW = 3; // items named in one message
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const rs = (minor) => `Rs ${(minor / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const inDays = (n) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 0 ? `in ${n} days` : n === -1 ? 'yesterday' : `${-n} days ago`);

export function mountAlerts(app, { db, audit, wrap, requireAuth, requireRole, now, notify, tx }) {
  const setting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
  const enabled = (type) => setting(`alerts_${type}`) !== 'off';
  // The office time zone: saved with these settings, else a report schedule's, else UTC.
  const timezone = () => {
    const tz = setting('alerts_timezone') || db.prepare("SELECT timezone FROM report_schedules WHERE timezone <> 'UTC' ORDER BY updated_at DESC LIMIT 1").get()?.timezone;
    return tz && validTimeZone(tz) ? tz : 'UTC';
  };
  const staffIds = () => db.prepare("SELECT id FROM users WHERE active = 1 AND role IN ('admin','manager')").all().map((u) => u.id);
  const moneyIds = () => db.prepare('SELECT id, role, expense_access FROM users WHERE active = 1').all().filter((u) => expenseAccess(u) !== 'none').map((u) => u.id);
  const sent = (key) => !!db.prepare('SELECT 1 FROM alert_log WHERE key = ?').get(key);
  const mark = (key, kind) => db.prepare('INSERT OR IGNORE INTO alert_log (key, kind, created_at) VALUES (?,?,?)').run(key, kind, now()).changes === 1;
  const message = (items, one, many) => (items.length === 1 ? one(items[0]) : `${many(items.length)}: ${items.slice(0, SHOW).map((x) => x.short).join(', ')}${items.length > SHOW ? `, +${items.length - SHOW} more` : ''}`);

  function warrantyItems(today) {
    return db.prepare(`SELECT id, asset_tag, name, warranty_until FROM assets WHERE deleted_at IS NULL AND status <> 'retired' AND warranty_until IS NOT NULL
      AND warranty_until >= date(?, '-7 days') AND warranty_until <= date(?, '+30 days') ORDER BY warranty_until`).all(today, today)
      .map((a) => {
        const d = daysBetween(today, a.warranty_until);
        const stage = d < 0 ? 'ended' : d <= 7 ? '7' : '30';
        const when = d < 0 ? `ended ${inDays(d)}` : d === 0 ? 'ends today' : `ends ${inDays(d)}`;
        return { key: `warranty:${a.id}:${stage}:${a.warranty_until}`, short: `${a.asset_tag} ${when}`, long: `${a.asset_tag} ${a.name}: warranty ${when}` };
      });
  }
  function stockItems() {
    return db.prepare(`SELECT s.id, s.name, s.quantity, s.unit, s.reorder_level,
        (SELECT COALESCE(MAX(m.id), 0) FROM supply_movements m WHERE m.supply_id = s.id AND m.kind = 'in') AS last_in
      FROM supplies s WHERE s.deleted_at IS NULL AND s.quantity <= s.reorder_level ORDER BY s.name`).all()
      .map((s) => ({ key: `stock:${s.id}:after:${s.last_in}`, short: `${s.name} (${s.quantity} ${s.unit})`, long: `${s.name}: ${s.quantity} ${s.unit} left, reorder at ${s.reorder_level}` }));
  }
  function billItems(today) {
    return db.prepare(`SELECT id, kind, amount, due_date FROM bills WHERE deleted_at IS NULL AND status = 'unpaid' AND due_date <= date(?, '+3 days') ORDER BY due_date`).all(today)
      .map((b) => {
        const d = daysBetween(today, b.due_date);
        const stage = d < 0 ? 'overdue' : d === 0 ? 'today' : 'soon';
        const when = d < 0 ? `was due ${inDays(d)}` : `due ${inDays(d)}`;
        return { key: `bill:${b.id}:${stage}:${b.due_date}`, short: `${BILL_KIND[b.kind]} ${rs(b.amount)} ${when}`, long: `${BILL_KIND[b.kind]} bill ${rs(b.amount)} ${when}` };
      });
  }

  /** Send every alert that is due and not sent yet. Returns how many items were announced per type. */
  function check(nowMs = now()) {
    const today = localNow(nowMs, timezone()).date;
    const out = { warranty: 0, stock: 0, bills: 0 };
    const plan = [
      ['warranty', 'warranty', () => warrantyItems(today), staffIds, 'alert_warranty', (x) => `Warranty: ${x.long.replace(': warranty', '')}`, (n) => `${n} warranties need attention`],
      ['stock', 'stock', () => stockItems(), staffIds, 'alert_stock', (x) => `Low stock: ${x.long}`, (n) => `${n} supplies are low`],
      ['bills', 'bill', () => billItems(today), moneyIds, 'alert_bill', (x) => `Bill: ${x.long}`, (n) => `${n} bills need paying`],
    ];
    for (const [type, logKind, find, who, kind, one, many] of plan) {
      if (!enabled(type)) continue;
      try {
        tx(db, () => {
          const fresh = find().filter((x) => !sent(x.key));
          const claimed = fresh.filter((x) => mark(x.key, logKind));
          if (!claimed.length) return;
          notify(who(), { taskId: null, kind, message: message(claimed, one, many), actorId: null });
          out[type] = claimed.length;
        });
      } catch (err) {
        console.error(`Bell alerts (${type}) failed:`, err);
      }
    }
    return out;
  }

  app.get('/api/alerts/settings', requireAuth, requireRole('admin', 'manager'), wrap((req, res) => {
    res.json({ ...Object.fromEntries(TYPES.map((t) => [t, enabled(t)])), timezone: timezone(), canEdit: req.user.role === 'admin' });
  }));
  app.put('/api/alerts/settings', requireAuth, requireRole('admin'), wrap((req, res) => {
    const b = req.body ?? {};
    const save = (k, v) => db.prepare('INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at')
      .run(k, v, req.user.id, now());
    const changes = {};
    for (const t of TYPES) {
      if (b[t] === undefined) continue;
      if (typeof b[t] !== 'boolean') throw new HttpError(400, 'Use on or off.', { field: t });
      save(`alerts_${t}`, b[t] ? 'on' : 'off');
      changes[t] = b[t];
    }
    if (b.timezone !== undefined) {
      if (!validTimeZone(b.timezone)) throw new HttpError(400, 'Unknown time zone.', { field: 'timezone' });
      save('alerts_timezone', b.timezone);
      changes.timezone = b.timezone;
    }
    audit(req, 'alerts.settings_changed', 'settings:alerts', changes);
    const sentNow = check();
    res.json({ ...Object.fromEntries(TYPES.map((t) => [t, enabled(t)])), timezone: timezone(), canEdit: true, sentNow });
  }));

  return { check };
}
