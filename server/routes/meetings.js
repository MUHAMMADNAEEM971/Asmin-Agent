// Meetings and office events. Anyone can book a meeting and invite people; admins and managers can
// also post office events for everyone. Invitees answer Yes / Maybe / No. People are told in the
// bell when invited, when a meeting moves or is cancelled, and 30 minutes before it starts (office
// events for everyone: on the morning of the day). A room can't be double-booked without saying so.
// Meetings are cancelled, never deleted; every change is audited.
import { randomUUID } from 'node:crypto';
import { HttpError } from '../tasks.js';
import { has, text, longText, date, oneOf } from '../fields.js';
import { validTimeZone, zonedMs, localNow } from '../adminReport.js';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const RESPONSES = ['yes', 'maybe', 'no'];
const REMIND_MIN = 30;
const MAX_ATTENDEES = 200;
const MAX_REPEAT = 26;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const fmtDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export const whenText = (m) => `${fmtDay(m.date)}${m.all_day ? ' (all day)' : `, ${m.start_time}–${m.end_time}`}`;
/** Start of the meeting in ms (all-day: 08:00 that day, the reminder time). */
export function startMs(m) {
  if (m.all_day) return zonedMs(m.date, 8, m.timezone);
  const [hh, mm] = m.start_time.split(':').map(Number);
  return zonedMs(m.date, hh, m.timezone) + mm * 60000;
}
function endMs(m) {
  if (m.all_day) return zonedMs(addDays(m.date, 1), 0, m.timezone);
  const [hh, mm] = m.end_time.split(':').map(Number);
  return zonedMs(m.date, hh, m.timezone) + mm * 60000;
}
const icsEsc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);
const icsTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export function mountMeetings(app, { db, audit, wrap, requireAuth, tx, now, notify, appOrigin }) {
  const staff = (u) => u.role === 'admin' || u.role === 'manager';
  const canEdit = (u, m) => u.role === 'admin' || m.organizer_id === u.id;
  const attendeeIds = (id) => db.prepare('SELECT user_id FROM meeting_attendees WHERE meeting_id = ?').all(id).map((r) => r.user_id);
  const everyoneIds = () => db.prepare('SELECT id FROM users WHERE active = 1').all().map((u) => u.id);
  const audienceIds = (m) => (m.audience === 'everyone' ? everyoneIds() : [m.organizer_id, ...attendeeIds(m.id)]);
  const canSee = (u, m) => staff(u) || m.audience === 'everyone' || m.organizer_id === u.id
    || !!db.prepare('SELECT 1 FROM meeting_attendees WHERE meeting_id = ? AND user_id = ?').get(m.id, u.id);
  const load = (id) => db.prepare('SELECT * FROM meetings WHERE id = ?').get(Number(id));
  function visible(req, id) {
    const m = load(id);
    if (!m || !canSee(req.user, m)) throw new HttpError(404, 'Meeting not found.');
    return m;
  }

  function view(m, user, withPeople = true) {
    const people = db.prepare(`SELECT a.user_id AS id, u.name, a.response, a.responded_at FROM meeting_attendees a JOIN users u ON u.id = a.user_id
      WHERE a.meeting_id = ? ORDER BY u.name`).all(m.id);
    const mine = people.find((p) => p.id === user.id);
    const counts = { yes: 0, maybe: 0, no: 0, pending: 0 };
    for (const p of people) counts[p.response] += 1;
    const organizer = db.prepare('SELECT name FROM users WHERE id = ?').get(m.organizer_id)?.name ?? '';
    const out = {
      ...m, reminded_key: undefined, organizer_name: organizer, counts, my_response: mine?.response ?? null,
      start_ms: startMs(m), end_ms: endMs(m),
      can: { edit: canEdit(user, m) && m.status === 'scheduled', respond: !!mine && m.status === 'scheduled', minutes: canEdit(user, m) },
    };
    if (withPeople) out.attendees = people;
    else out.attendee_count = people.length;
    return out;
  }

  // Check the fields; `cur` is the meeting being changed (or null for a new one).
  function validate(b, cur, user) {
    const v = {};
    const pick = (k) => (has(b, k) ? b[k] : cur?.[k]);
    if (!cur || has(b, 'title')) { v.title = text(b.title, 120); if (!v.title) throw new HttpError(400, 'Give the meeting a title.', { field: 'title' }); }
    if (!cur || has(b, 'kind')) v.kind = oneOf(b.kind ?? 'meeting', ['meeting', 'event'], 'kind', 'Choose meeting or event.');
    if (!cur || has(b, 'audience')) {
      v.audience = oneOf(b.audience ?? 'invited', ['invited', 'everyone'], 'audience', 'Choose who is invited.');
      if (v.audience === 'everyone' && !staff(user)) throw new HttpError(403, 'Only admins and managers can invite everyone.', { field: 'audience' });
    }
    if (!cur || has(b, 'date')) v.date = date(b.date, 'date', { required: true });
    const allDay = has(b, 'all_day') ? b.all_day === true || b.all_day === 1 || b.all_day === '1' || b.all_day === 'true' : !!cur?.all_day;
    v.all_day = allDay ? 1 : 0;
    if (allDay) { v.start_time = null; v.end_time = null; } else {
      const st = pick('start_time'); const et = pick('end_time');
      if (!TIME.test(st ?? '')) throw new HttpError(400, 'Choose a start time.', { field: 'start_time' });
      if (!TIME.test(et ?? '')) throw new HttpError(400, 'Choose an end time.', { field: 'end_time' });
      if (et <= st) throw new HttpError(400, 'The end time must be after the start time.', { field: 'end_time' });
      v.start_time = st; v.end_time = et;
    }
    if (!cur || has(b, 'timezone')) {
      const tz = b.timezone ?? cur?.timezone ?? 'UTC';
      if (!validTimeZone(tz)) throw new HttpError(400, 'Unknown time zone.', { field: 'timezone' });
      v.timezone = tz;
    }
    if (!cur || has(b, 'location')) v.location = text(b.location, 100);
    if (!cur || has(b, 'link')) {
      v.link = text(b.link, 500);
      if (v.link && !/^https?:\/\/[^\s]+$/i.test(v.link)) throw new HttpError(400, 'The online link must start with https:// or http://', { field: 'link' });
    }
    if (!cur || has(b, 'agenda')) v.agenda = longText(b.agenda, 4000);
    if (!cur || has(b, 'guests')) v.guests = text(b.guests, 300);
    return v;
  }
  function validAttendees(list, organizerId) {
    if (list === undefined) return undefined;
    if (!Array.isArray(list) || list.length > MAX_ATTENDEES || !list.every((x) => Number.isInteger(x) && x > 0)) throw new HttpError(400, 'Choose people from the list.', { field: 'attendee_ids' });
    const ids = [...new Set(list)].filter((x) => x !== organizerId);
    const ok = new Set(db.prepare(`SELECT id FROM users WHERE active = 1 AND id IN (${ids.map(() => '?').join(',') || 'NULL'})`).all(...ids).map((u) => u.id));
    if (ids.some((x) => !ok.has(x))) throw new HttpError(400, 'One of the people is not an active user.', { field: 'attendee_ids' });
    return ids;
  }
  // Another scheduled meeting in the same room that overlaps this one.
  function roomClash(m, ignoreId) {
    if (!m.location) return null;
    const others = db.prepare(`SELECT * FROM meetings WHERE status = 'scheduled' AND date = ? AND location = ? COLLATE NOCASE AND id <> ?`).all(m.date, m.location, ignoreId ?? 0);
    const s = startMs(m); const e = endMs(m);
    return others.find((o) => startMs(o) < e && s < endMs(o)) ?? null;
  }
  const clashError = (c) => new HttpError(409, `${c.location} is already booked for "${c.title}" (${c.all_day ? 'all day' : `${c.start_time}–${c.end_time}`}). Choose another time or room, or book it anyway.`, { field: 'location', clash: { id: c.id, title: c.title } });

  // ---------- list / detail ----------
  app.get('/api/meetings', requireAuth, wrap((req, res) => {
    const u = req.user;
    const from = date(req.query.from, 'from') ?? addDays(localNow(now(), 'UTC').date, -1);
    const to = date(req.query.to, 'to') ?? addDays(from, 60);
    if (to < from) throw new HttpError(400, 'The last day is before the first day.', { field: 'to' });
    if ((Date.parse(to) - Date.parse(from)) / 86400000 > 400) throw new HttpError(400, 'Choose at most 400 days.', { field: 'to' });
    const where = ['m.date BETWEEN ? AND ?'];
    const args = [from, to];
    const mineOnly = req.query.scope === 'mine' || !staff(u);
    if (mineOnly) {
      where.push("(m.audience = 'everyone' OR m.organizer_id = ? OR EXISTS (SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = m.id AND a.user_id = ?))");
      args.push(u.id, u.id);
    }
    if (req.query.cancelled !== '1') where.push("m.status = 'scheduled'");
    const rows = db.prepare(`SELECT m.* FROM meetings m WHERE ${where.join(' AND ')} ORDER BY m.date, m.all_day DESC, m.start_time LIMIT 1000`).all(...args);
    res.json(rows.map((m) => view(m, u, false)));
  }));
  app.get('/api/meetings/rooms', requireAuth, wrap((req, res) => {
    res.json(db.prepare("SELECT location FROM meetings WHERE location <> '' GROUP BY location COLLATE NOCASE ORDER BY MAX(created_at) DESC LIMIT 30").all().map((r) => r.location));
  }));
  app.get('/api/meetings/:id(\\d+)', requireAuth, wrap((req, res) => res.json(view(visible(req, req.params.id), req.user))));

  // ---------- create ----------
  app.post('/api/meetings', requireAuth, wrap((req, res) => {
    const b = req.body ?? {};
    const v = validate(b, null, req.user);
    const ids = validAttendees(b.attendee_ids ?? [], req.user.id);
    const repeat = b.repeat_weeks === undefined || b.repeat_weeks === '' ? 0 : Number(b.repeat_weeks);
    if (!Number.isInteger(repeat) || repeat < 0 || repeat > MAX_REPEAT) throw new HttpError(400, `Repeat for 0 to ${MAX_REPEAT} more weeks.`, { field: 'repeat_weeks' });
    if (v.audience === 'invited' && !ids.length && v.kind === 'meeting') throw new HttpError(400, 'Invite at least one person.', { field: 'attendee_ids' });
    const t = now();
    if (v.date < addDays(localNow(t, v.timezone).date, -1)) throw new HttpError(400, 'The date is in the past.', { field: 'date' });
    const made = tx(db, () => {
      const series = repeat ? randomUUID() : null;
      const out = [];
      for (let i = 0; i <= repeat; i += 1) {
        const row = { ...v, date: addDays(v.date, 7 * i) };
        const c = roomClash(row);
        if (c && b.allow_clash !== true) throw clashError(c);
        const r = db.prepare(`INSERT INTO meetings (title, kind, audience, date, all_day, start_time, end_time, timezone, location, link, agenda, guests, organizer_id, series_id, created_by, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.title, row.kind, row.audience, row.date, row.all_day, row.start_time, row.end_time, row.timezone, row.location, row.link, row.agenda, row.guests, req.user.id, series, req.user.id, t, t);
        const id = Number(r.lastInsertRowid);
        const ins = db.prepare('INSERT INTO meeting_attendees (meeting_id, user_id) VALUES (?,?)');
        for (const uid of ids) ins.run(id, uid);
        out.push(load(id));
      }
      return out;
    });
    const first = made[0];
    audit(req, 'meeting.created', `meeting:${first.id}`, { title: first.title, date: first.date, repeats: repeat, attendees: ids.length, audience: first.audience });
    const more = repeat ? ` (every week, ${repeat + 1} times)` : '';
    notify(audienceIds(first), { taskId: null, kind: 'meeting', message: `${req.user.name} invited you: ${first.title}, ${whenText(first)}${more}${first.location ? ` · ${first.location}` : ''}`, actorId: req.user.id });
    res.status(201).json({ meeting: view(first, req.user), created: made.length });
  }));

  // ---------- change ----------
  app.patch('/api/meetings/:id(\\d+)', requireAuth, wrap((req, res) => {
    const b = req.body ?? {};
    if (!Number.isInteger(b.version)) throw new HttpError(400, 'Missing version.');
    const result = tx(db, () => {
      const cur = visible(req, req.params.id);
      if (!canEdit(req.user, cur)) throw new HttpError(403, 'Only the organiser or an admin can change this meeting.');
      if (cur.status !== 'scheduled') throw new HttpError(409, 'This meeting was cancelled.');
      if (cur.version !== b.version) throw new HttpError(409, 'Someone else changed this meeting. Reload to see their changes.');
      const v = validate(b, cur, req.user);
      const next = { ...cur, ...v };
      const ids = validAttendees(b.attendee_ids, cur.organizer_id);
      const moved = ['date', 'start_time', 'end_time', 'all_day', 'location'].some((k) => String(next[k] ?? '') !== String(cur[k] ?? ''));
      if (moved) { const c = roomClash(next, cur.id); if (c && b.allow_clash !== true) throw clashError(c); }
      const keys = Object.keys(v).filter((k) => String(v[k] ?? '') !== String(cur[k] ?? ''));
      if (keys.length) {
        db.prepare(`UPDATE meetings SET ${keys.map((k) => `${k} = ?`).join(', ')}, version = version + 1, updated_at = ? WHERE id = ?`).run(...keys.map((k) => v[k]), now(), cur.id);
      }
      let added = []; let removed = [];
      if (ids) {
        const before = attendeeIds(cur.id);
        added = ids.filter((x) => !before.includes(x));
        removed = before.filter((x) => !ids.includes(x));
        for (const x of removed) db.prepare('DELETE FROM meeting_attendees WHERE meeting_id = ? AND user_id = ?').run(cur.id, x);
        for (const x of added) db.prepare('INSERT INTO meeting_attendees (meeting_id, user_id) VALUES (?,?)').run(cur.id, x);
        if ((added.length || removed.length) && !keys.length) db.prepare('UPDATE meetings SET version = version + 1, updated_at = ? WHERE id = ?').run(now(), cur.id);
      }
      // A moved meeting asks everyone again.
      if (moved) db.prepare("UPDATE meeting_attendees SET response = 'pending', responded_at = NULL WHERE meeting_id = ?").run(cur.id);
      return { cur, m: load(cur.id), keys, added, removed, moved };
    });
    const { cur, m, keys, added, removed, moved } = result;
    if (!keys.length && !added.length && !removed.length) return res.json(view(m, req.user));
    audit(req, 'meeting.changed', `meeting:${m.id}`, { fields: keys, added, removed });
    const told = audienceIds(m).filter((x) => !added.includes(x));
    if (moved) notify(told, { taskId: null, kind: 'meeting', message: `Moved: ${m.title} is now ${whenText(m)}${m.location ? ` · ${m.location}` : ''} (was ${whenText(cur)}). Please answer again.`, actorId: req.user.id });
    else if (keys.length) notify(told, { taskId: null, kind: 'meeting', message: `Updated: ${m.title}, ${whenText(m)}`, actorId: req.user.id });
    if (added.length) notify(added, { taskId: null, kind: 'meeting', message: `${req.user.name} invited you: ${m.title}, ${whenText(m)}${m.location ? ` · ${m.location}` : ''}`, actorId: req.user.id });
    if (removed.length) notify(removed, { taskId: null, kind: 'meeting', message: `You are no longer invited to ${m.title}, ${whenText(m)}`, actorId: req.user.id });
    res.json(view(m, req.user));
  }));

  // ---------- cancel (one, or this and the later ones in its series) ----------
  app.post('/api/meetings/:id(\\d+)/cancel', requireAuth, wrap((req, res) => {
    const b = req.body ?? {};
    if (!Number.isInteger(b.version)) throw new HttpError(400, 'Missing version.');
    const reason = text(b.reason, 200);
    const list = tx(db, () => {
      const cur = visible(req, req.params.id);
      if (!canEdit(req.user, cur)) throw new HttpError(403, 'Only the organiser or an admin can cancel this meeting.');
      if (cur.status !== 'scheduled') throw new HttpError(409, 'This meeting is already cancelled.');
      if (cur.version !== b.version) throw new HttpError(409, 'Someone else changed this meeting. Reload to see their changes.');
      const rows = b.series === true && cur.series_id
        ? db.prepare("SELECT * FROM meetings WHERE series_id = ? AND date >= ? AND status = 'scheduled'").all(cur.series_id, cur.date)
        : [cur];
      for (const r of rows) db.prepare("UPDATE meetings SET status = 'cancelled', cancel_reason = ?, cancelled_at = ?, cancelled_by = ?, version = version + 1, updated_at = ? WHERE id = ?").run(reason, now(), req.user.id, now(), r.id);
      return rows;
    });
    const first = list[0];
    audit(req, 'meeting.cancelled', `meeting:${first.id}`, { title: first.title, count: list.length, reason });
    notify(audienceIds(first), { taskId: null, kind: 'meeting', message: `Cancelled: ${first.title}, ${whenText(first)}${list.length > 1 ? ` and ${list.length - 1} later` : ''}${reason ? ` (${reason})` : ''}`, actorId: req.user.id });
    res.json({ cancelled: list.length, meeting: view(load(first.id), req.user) });
  }));

  // ---------- answer ----------
  app.post('/api/meetings/:id(\\d+)/respond', requireAuth, wrap((req, res) => {
    const response = oneOf(req.body?.response, RESPONSES, 'response', 'Answer yes, maybe or no.');
    const m = visible(req, req.params.id);
    if (m.status !== 'scheduled') throw new HttpError(409, 'This meeting was cancelled.');
    const a = db.prepare('SELECT * FROM meeting_attendees WHERE meeting_id = ? AND user_id = ?').get(m.id, req.user.id);
    if (!a) throw new HttpError(403, 'You are not on the invite list for this meeting.');
    if (a.response !== response) {
      db.prepare('UPDATE meeting_attendees SET response = ?, responded_at = ? WHERE meeting_id = ? AND user_id = ?').run(response, now(), m.id, req.user.id);
      audit(req, 'meeting.responded', `meeting:${m.id}`, { response });
      notify([m.organizer_id], { taskId: null, kind: 'meeting', message: `${req.user.name} answered ${{ yes: 'Yes', maybe: 'Maybe', no: 'No' }[response]} to ${m.title}, ${whenText(m)}`, actorId: req.user.id });
    }
    res.json(view(load(m.id), req.user));
  }));

  // ---------- minutes (notes and decisions, after or during the meeting) ----------
  app.put('/api/meetings/:id(\\d+)/minutes', requireAuth, wrap((req, res) => {
    const b = req.body ?? {};
    if (!Number.isInteger(b.version)) throw new HttpError(400, 'Missing version.');
    const minutes = longText(b.minutes, 8000);
    const m = tx(db, () => {
      const cur = visible(req, req.params.id);
      if (!canEdit(req.user, cur)) throw new HttpError(403, 'Only the organiser or an admin can write the minutes.');
      if (cur.version !== b.version) throw new HttpError(409, 'Someone else changed this meeting. Reload to see their changes.');
      db.prepare('UPDATE meetings SET minutes = ?, version = version + 1, updated_at = ? WHERE id = ?').run(minutes, now(), cur.id);
      return { before: cur.minutes, m: load(cur.id) };
    });
    audit(req, 'meeting.minutes_saved', `meeting:${m.m.id}`, { length: minutes.length });
    if (!m.before && minutes) notify(audienceIds(m.m), { taskId: null, kind: 'meeting', message: `Minutes are ready for ${m.m.title}, ${whenText(m.m)}`, actorId: req.user.id });
    res.json(view(m.m, req.user));
  }));

  // ---------- calendar file ----------
  app.get('/api/meetings/:id(\\d+)/ics', requireAuth, wrap((req, res) => {
    const m = visible(req, req.params.id);
    const url = appOrigin ? `${appOrigin}/#/meetings` : '';
    const desc = [m.agenda, m.link ? `Join: ${m.link}` : '', url ? `Opsly: ${url}` : ''].filter(Boolean).join('\n\n');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Opsly//Meetings//EN', 'CALSCALE:GREGORIAN', `METHOD:${m.status === 'cancelled' ? 'CANCEL' : 'PUBLISH'}`, 'BEGIN:VEVENT',
      `UID:meeting-${m.id}@opsly`, `DTSTAMP:${icsTime(now())}`, `SEQUENCE:${m.version}`];
    if (m.all_day) lines.push(`DTSTART;VALUE=DATE:${m.date.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${addDays(m.date, 1).replace(/-/g, '')}`);
    else lines.push(`DTSTART:${icsTime(startMs(m))}`, `DTEND:${icsTime(endMs(m))}`);
    lines.push(`SUMMARY:${icsEsc(m.title)}`);
    if (m.location) lines.push(`LOCATION:${icsEsc(m.location)}`);
    if (desc) lines.push(`DESCRIPTION:${icsEsc(desc)}`);
    if (m.link) lines.push(`URL:${icsEsc(m.link)}`);
    lines.push(`STATUS:${m.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`);
    if (!m.all_day) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(m.title)}`, `TRIGGER:-PT${REMIND_MIN}M`, 'END:VALARM');
    lines.push('END:VEVENT', 'END:VCALENDAR');
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="opsly-meeting-${m.id}.ics"`);
    res.send(`${lines.join('\r\n')}\r\n`);
  }));

  /** Reminders: 30 minutes before a meeting starts (all day / office events: 08:00 that day). Once per time. */
  function tick(nowMs = now()) {
    const today = new Date(nowMs).toISOString().slice(0, 10);
    const rows = db.prepare("SELECT * FROM meetings WHERE status = 'scheduled' AND date BETWEEN ? AND ?").all(addDays(today, -1), addDays(today, 1));
    let sent = 0;
    for (const m of rows) {
      const key = `${m.date} ${m.all_day ? 'all' : m.start_time}`;
      if (m.reminded_key === key) continue;
      const s = startMs(m);
      const lead = m.all_day ? 0 : REMIND_MIN * 60000;
      // Due within the lead time and not started yet (after a pause, a meeting that already began is skipped).
      if (nowMs < s - lead || nowMs >= (m.all_day ? endMs(m) - 12 * 3600000 : s)) continue;
      const claimed = db.prepare('UPDATE meetings SET reminded_key = ? WHERE id = ? AND (reminded_key IS NULL OR reminded_key <> ?)').run(key, m.id, key).changes === 1;
      if (!claimed) continue;
      const going = m.audience === 'everyone' ? everyoneIds()
        : [m.organizer_id, ...db.prepare("SELECT user_id FROM meeting_attendees WHERE meeting_id = ? AND response <> 'no'").all(m.id).map((r) => r.user_id)];
      const mins = Math.max(1, Math.round((s - nowMs) / 60000));
      notify(going, { taskId: null, kind: 'meeting', message: m.all_day ? `Today: ${m.title}${m.location ? ` · ${m.location}` : ''}` : `Starts in ${mins} min: ${m.title}, ${m.start_time}${m.location ? ` · ${m.location}` : ''}${m.link ? ' · online' : ''}`, actorId: null });
      sent += 1;
    }
    return sent;
  }

  return { tick };
}
