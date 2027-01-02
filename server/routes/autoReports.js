// Automatic reports: admins choose which of the Daily, Weekly and Monthly reports are made, at what
// local time and for whom. The scheduler (tick) makes each due period once, saves it, and tells the
// recipients with a bell notice, on the dashboard and, when email is set up, by email with the PDF.
// Admins can also make a report now, for the last period or any dates. Reports are never edited;
// hiding one keeps it in the database.
import { HttpError } from '../tasks.js';
import { expenseAccess } from '../access.js';
import {
  REPORT_KINDS, KIND_LABEL, validTimeZone, duePeriod, localNow, addDays, zonedMs, buildAdminReport, viewFor,
  reportPdf, reportXlsx, reportTitle, periodLabel, fileBase,
} from '../adminReport.js';

const DEFAULTS = { daily: { hour: 8 }, weekly: { hour: 8, weekday: 1 }, monthly: { hour: 8, monthday: 1 } };
const MAX_CUSTOM_DAYS = 366;
const SYSTEM_REQ = { ip: null, get: () => 'Opsly scheduler', user: null };

export function mountAutoReports(app, { db, audit, wrap, requireAuth, requireRole, now, notify, mailer, appOrigin }) {
  const staff = [requireAuth, requireRole('admin', 'manager')];
  const admins = [requireAuth, requireRole('admin')];
  const money = (u) => expenseAccess(u) !== 'none';

  const schedule = (kind) => {
    const row = db.prepare('SELECT * FROM report_schedules WHERE kind = ?').get(kind);
    return row ?? { kind, enabled: 0, hour: DEFAULTS[kind].hour, weekday: DEFAULTS[kind].weekday ?? 1, monthday: DEFAULTS[kind].monthday ?? 1, timezone: 'UTC', recipients: 'admins', email: 0, version: 0 };
  };
  const schedules = () => REPORT_KINDS.map(schedule).map((s) => ({ ...s, enabled: !!s.enabled, email: !!s.email }));
  const recipientsOf = (who) => db.prepare(`SELECT id, name, email, role, expense_access FROM users WHERE active = 1 AND role IN (${who === 'admins_managers' ? "'admin','manager'" : "'admin'"})`).all();
  const runRow = (id) => db.prepare('SELECT * FROM report_runs WHERE id = ? AND deleted_at IS NULL').get(Number(id));
  const listItem = (r, u) => {
    const snap = viewFor(JSON.parse(r.snapshot), { money: money(u) });
    return { id: r.id, kind: r.kind, trigger: r.trigger, from: r.period_from, to: r.period_to, timezone: r.timezone, created_at: r.created_at, title: reportTitle(snap), period: periodLabel(snap), headline: snap.headline };
  };

  function tellRecipients(run, snap, who, { email }) {
    const people = recipientsOf(who);
    const h = snap.headline;
    const bits = [`${h.completed} task${h.completed === 1 ? '' : 's'} done`, h.overdue ? `${h.overdue} overdue` : null, h.attention ? `${h.attention} thing${h.attention === 1 ? '' : 's'} need attention` : null].filter(Boolean).join(', ');
    notify(people.map((p) => p.id), { taskId: null, kind: 'report', message: `${reportTitle(snap)} is ready: ${bits}`, actorId: null });
    if (!email || !mailer) return;
    for (const p of people) {
      const view = viewFor(snap, { money: money(p) });
      const link = appOrigin ? `${appOrigin}/#/reports` : '';
      reportPdf(view).then((pdf) => mailer.send({
        to: p.email,
        subject: `Opsly: ${reportTitle(view)}`,
        text: `Hi ${p.name},\n\nYour ${KIND_LABEL[snap.kind].toLowerCase()} report for ${periodLabel(view)} is attached (PDF).\n\n${view.summary.map((s) => `${s.area} · ${s.label}: ${s.value}`).join('\n')}\n\n${link ? `Open Opsly: ${link}\n\n` : ''}Opsly`,
        attachments: [{ filename: `${fileBase(view)}.pdf`, content: pdf, contentType: 'application/pdf' }],
      })).then(() => audit(SYSTEM_REQ, 'report.emailed', `report:${run.id}`, { to: p.id }, null))
        .catch((err) => { console.error('Report email failed:', err.message); audit(SYSTEM_REQ, 'report.email_failed', `report:${run.id}`, { to: p.id, error: String(err.message).slice(0, 200) }, null); });
    }
  }

  function saveRun({ kind, trigger, from, to, timezone, userId }) {
    const t = now();
    const snap = buildAdminReport(db, { kind, from, to, timezone, nowMs: t });
    const r = db.prepare(`INSERT ${trigger === 'schedule' ? 'OR IGNORE ' : ''}INTO report_runs (kind, trigger, period_from, period_to, timezone, snapshot, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(kind, trigger, from, to, timezone, JSON.stringify(snap), userId, t);
    if (!r.changes) return null; // another run already made this scheduled period
    return { run: runRow(r.lastInsertRowid), snap };
  }

  /** Make every report that is due and not made yet. Safe to call as often as you like. */
  function tick(nowMs = now()) {
    const made = [];
    for (const s of schedules()) {
      if (!s.enabled) continue;
      try {
        const p = duePeriod(s, nowMs);
        if (db.prepare("SELECT 1 FROM report_runs WHERE trigger = 'schedule' AND kind = ? AND period_from = ?").get(s.kind, p.from)) continue;
        const out = saveRun({ kind: s.kind, trigger: 'schedule', from: p.from, to: p.to, timezone: s.timezone, userId: null });
        if (!out) continue;
        audit(SYSTEM_REQ, 'report.generated', `report:${out.run.id}`, { kind: s.kind, from: p.from, to: p.to }, null);
        tellRecipients(out.run, out.snap, s.recipients, { email: s.email });
        made.push(out.run.id);
      } catch (err) {
        console.error(`Automatic ${s.kind} report failed:`, err);
        audit(SYSTEM_REQ, 'report.failed', null, { kind: s.kind, error: String(err.message).slice(0, 200) }, null);
      }
    }
    return made;
  }

  app.get('/api/auto-reports', ...staff, wrap((req, res) => {
    const limit = Math.min(Number(req.query.limit) || 60, 200);
    const kind = [...REPORT_KINDS, 'custom'].includes(req.query.kind) ? req.query.kind : null;
    const rows = db.prepare(`SELECT * FROM report_runs WHERE deleted_at IS NULL ${kind ? 'AND kind = ?' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`).all(...(kind ? [kind] : []), limit);
    const sch = schedules();
    res.json({
      schedules: sch.map((s) => ({ ...s, next: s.enabled ? nextDue(s, now()) : null })),
      runs: rows.map((r) => listItem(r, req.user)),
      canEdit: req.user.role === 'admin',
      emailReady: !!mailer,
      moneyHidden: !money(req.user),
    });
  }));

  app.put('/api/auto-reports/schedules/:kind', ...admins, wrap((req, res) => {
    const kind = req.params.kind;
    if (!REPORT_KINDS.includes(kind)) throw new HttpError(404, 'Unknown report.');
    const b = req.body ?? {};
    const cur = schedule(kind);
    if (cur.version && b.version !== cur.version) throw new HttpError(409, 'Someone else changed this schedule. Reload to see their changes.');
    const hour = b.hour === undefined ? cur.hour : Number(b.hour);
    const weekday = b.weekday === undefined ? cur.weekday : Number(b.weekday);
    const monthday = b.monthday === undefined ? cur.monthday : Number(b.monthday);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new HttpError(400, 'Choose an hour between 00 and 23.', { field: 'hour' });
    if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) throw new HttpError(400, 'Choose a day of the week.', { field: 'weekday' });
    if (!Number.isInteger(monthday) || monthday < 1 || monthday > 28) throw new HttpError(400, 'Choose a day between 1 and 28 (every month has it).', { field: 'monthday' });
    const timezone = b.timezone ?? cur.timezone;
    if (!validTimeZone(timezone)) throw new HttpError(400, 'Unknown time zone.', { field: 'timezone' });
    const recipients = b.recipients ?? cur.recipients;
    if (!['admins', 'admins_managers'].includes(recipients)) throw new HttpError(400, 'Choose who gets the report.', { field: 'recipients' });
    const enabled = b.enabled === undefined ? cur.enabled : (b.enabled ? 1 : 0);
    const email = b.email === undefined ? cur.email : (b.email ? 1 : 0);
    db.prepare(`INSERT INTO report_schedules (kind, enabled, hour, weekday, monthday, timezone, recipients, email, version, updated_by, updated_at)
      VALUES (?,?,?,?,?,?,?,?,1,?,?)
      ON CONFLICT(kind) DO UPDATE SET enabled = excluded.enabled, hour = excluded.hour, weekday = excluded.weekday, monthday = excluded.monthday,
        timezone = excluded.timezone, recipients = excluded.recipients, email = excluded.email, version = report_schedules.version + 1,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(kind, enabled ? 1 : 0, hour, weekday, monthday, timezone, recipients, email ? 1 : 0, req.user.id, now());
    audit(req, 'report.schedule_changed', `report_schedule:${kind}`, { enabled: !!enabled, hour, weekday, monthday, timezone, recipients, email: !!email });
    // Turning a report on makes the latest due one straight away, so nobody waits to see it work.
    const made = enabled ? tick() : [];
    res.json({ schedule: { ...schedule(kind), enabled: !!schedule(kind).enabled, email: !!schedule(kind).email, next: enabled ? nextDue(schedule(kind), now()) : null }, made });
  }));

  // Make a report now: the last complete day, week or month, or any dates (kind "custom").
  app.post('/api/auto-reports/run', ...admins, wrap((req, res) => {
    const b = req.body ?? {};
    const kind = b.kind;
    if (![...REPORT_KINDS, 'custom'].includes(kind)) throw new HttpError(400, 'Choose Daily, Weekly, Monthly or your own dates.', { field: 'kind' });
    const timezone = b.timezone ?? (kind === 'custom' ? 'UTC' : schedule(kind).timezone);
    if (!validTimeZone(timezone)) throw new HttpError(400, 'Unknown time zone.', { field: 'timezone' });
    let from; let to;
    if (kind === 'custom') {
      const ok = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
      if (!ok(b.from)) throw new HttpError(400, 'Choose the first day.', { field: 'from' });
      if (!ok(b.to)) throw new HttpError(400, 'Choose the last day.', { field: 'to' });
      ({ from, to } = b);
      if (to < from) throw new HttpError(400, 'The last day is before the first day.', { field: 'to' });
      if ((Date.parse(to) - Date.parse(from)) / 86400000 + 1 > MAX_CUSTOM_DAYS) throw new HttpError(400, 'Choose at most one year.', { field: 'to' });
      if (from > localNow(now(), timezone).date) throw new HttpError(400, 'The first day is in the future.', { field: 'from' });
    } else {
      // The last complete period, whatever the schedule's hour.
      ({ from, to } = duePeriod({ ...schedule(kind), kind, timezone, hour: 0 }, now()));
    }
    const out = saveRun({ kind, trigger: 'manual', from, to, timezone, userId: req.user.id });
    audit(req, 'report.generated', `report:${out.run.id}`, { kind, from, to, manual: true });
    res.status(201).json(listItem(out.run, req.user));
  }));

  app.get('/api/auto-reports/:id(\\d+)', ...staff, wrap((req, res) => {
    const r = runRow(req.params.id);
    if (!r) throw new HttpError(404, 'Report not found.');
    res.json({ ...listItem(r, req.user), snapshot: viewFor(JSON.parse(r.snapshot), { money: money(req.user) }) });
  }));

  app.get('/api/auto-reports/:id(\\d+)/download', ...staff, wrap(async (req, res) => {
    const r = runRow(req.params.id);
    if (!r) throw new HttpError(404, 'Report not found.');
    const format = req.query.format;
    if (!['pdf', 'xlsx'].includes(format)) throw new HttpError(400, 'Choose PDF or Excel.');
    const snap = viewFor(JSON.parse(r.snapshot), { money: money(req.user) });
    audit(req, 'report.downloaded', `report:${r.id}`, { format });
    res.setHeader('Cache-Control', 'no-store');
    if (format === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileBase(snap)}.pdf"`);
      return res.send(await reportPdf(snap));
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileBase(snap)}.xlsx"`);
    res.send(await reportXlsx(snap));
  }));

  // Hide a report from the list (kept in the database; a hidden scheduled period is not made again).
  app.delete('/api/auto-reports/:id(\\d+)', ...admins, wrap((req, res) => {
    const r = runRow(req.params.id);
    if (!r) throw new HttpError(404, 'Report not found.');
    db.prepare('UPDATE report_runs SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(now(), req.user.id, r.id);
    audit(req, 'report.hidden', `report:${r.id}`, { kind: r.kind, from: r.period_from });
    res.json({ ok: true });
  }));

  return { tick };
}

/** When the next report of a schedule will be made (ms), for the settings screen. */
export function nextDue(s, nowMs) {
  const { date: today, hour } = localNow(nowMs, s.timezone);
  const passed = (d) => d < today || (d === today && hour >= s.hour);
  let due;
  if (s.kind === 'daily') due = passed(today) ? addDays(today, 1) : today;
  else if (s.kind === 'weekly') {
    due = today;
    while ((new Date(`${due}T00:00:00Z`).getUTCDay() || 7) !== s.weekday) due = addDays(due, 1);
    if (passed(due)) due = addDays(due, 7);
  } else {
    const day = String(s.monthday).padStart(2, '0');
    due = `${today.slice(0, 7)}-${day}`;
    if (passed(due)) { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); due = `${d.toISOString().slice(0, 7)}-${day}`; }
  }
  return zonedMs(due, s.hour, s.timezone);
}
