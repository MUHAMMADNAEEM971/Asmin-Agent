// Meetings and events: booking, invites, answers, moves, cancelling, room clashes, minutes,
// calendar file, reminders and access (positive and negative).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';
import { zonedMs } from '../../server/adminReport.js';

const PW = 'Blue7Harbor99';
const PW2 = 'Green9Valley11';
const TZ = 'Asia/Karachi';
const iso = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
async function setup() {
  const { app, db, meetings } = createApp({ dbPath: ':memory:' });
  const srv = app.listen(0);
  const B = `http://127.0.0.1:${srv.address().port}`;
  const client = () => {
    let cookie = ''; let csrf = '';
    const call = async (method, url, body) => {
      const r = await fetch(B + url, { method, headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
      const type = r.headers.get('content-type') ?? '';
      const out = type.includes('json') ? await r.json() : await r.text();
      if (out?.csrf) csrf = out.csrf;
      return { status: r.status, body: out, type };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), put: (u, b) => call('PUT', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u) };
  };
  const admin = client();
  await admin.post('/api/setup', { name: 'Ann Admin', email: 'boss@x.io', password: PW });
  const mk = async (role, email) => {
    const r = await admin.post('/api/users', { name: `${role} ${email.split('@')[0]}`, email, password: PW2, role });
    assert.equal(r.status, 201);
    const c = client(); await c.post('/api/auth/login', { email, password: PW2 }); c.id = r.body.id; return c;
  };
  const bell = async (c) => (await c.get('/api/notifications')).body.items.filter((n) => n.kind === 'meeting').map((n) => n.message);
  return { db, admin, mk, bell, meetings, close: () => srv.close() };
}
const base = (extra = {}) => ({ title: 'Budget review', date: iso(3), start_time: '10:00', end_time: '11:00', timezone: TZ, location: 'Board room', agenda: 'Numbers for Q1', ...extra });

test('book a meeting: invitees are told, answer, the organiser hears back; calendar file works', async () => {
  const s = await setup();
  try {
    const a = await s.mk('member', 'ali@x.io');
    const b = await s.mk('member', 'sara@x.io');
    const outsider = await s.mk('member', 'omar@x.io');
    const r = await a.post('/api/meetings', base({ attendee_ids: [b.id], link: 'https://meet.example.com/abc' }));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const m = r.body.meeting;
    assert.equal(m.organizer_name, 'member ali');
    assert.deepEqual(m.attendees.map((x) => [x.id, x.response]), [[b.id, 'pending']]);
    assert.match((await s.bell(b))[0], /member ali invited you: Budget review, .*10:00–11:00 · Board room/);
    // Who sees it: organiser, invitee, admins; not other members.
    assert.equal((await b.get(`/api/meetings/${m.id}`)).status, 200);
    assert.equal((await s.admin.get(`/api/meetings/${m.id}`)).status, 200);
    assert.equal((await outsider.get(`/api/meetings/${m.id}`)).status, 404);
    assert.equal((await outsider.get('/api/meetings')).body.length, 0);
    assert.equal((await b.get('/api/meetings')).body.length, 1);
    // Answer.
    const ans = await b.post(`/api/meetings/${m.id}/respond`, { response: 'yes' });
    assert.equal(ans.body.my_response, 'yes');
    assert.deepEqual(ans.body.counts, { yes: 1, maybe: 0, no: 0, pending: 0 });
    assert.match((await s.bell(a))[0], /member sara answered Yes to Budget review/);
    // Calendar file, in UTC with a 30-minute alarm.
    const ics = await b.get(`/api/meetings/${m.id}/ics`);
    assert.match(ics.type, /text\/calendar/);
    const start = new Date(zonedMs(iso(3), 10, TZ)).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    assert.ok(ics.body.includes(`DTSTART:${start}`), ics.body);
    assert.ok(ics.body.includes('LOCATION:Board room'));
    assert.ok(ics.body.includes('TRIGGER:-PT30M'));
    assert.ok(ics.body.includes('Join: https://meet.example.com/abc'));
    assert.equal((await outsider.get(`/api/meetings/${m.id}/ics`)).status, 404);
  } finally { s.close(); }
});

test('moving a meeting tells everyone and asks again; adding and removing people; minutes; cancelling a series', async () => {
  const s = await setup();
  try {
    const a = await s.mk('member', 'ali@x.io');
    const b = await s.mk('member', 'sara@x.io');
    const c = await s.mk('member', 'omar@x.io');
    const m = (await a.post('/api/meetings', base({ attendee_ids: [b.id] }))).body.meeting;
    await b.post(`/api/meetings/${m.id}/respond`, { response: 'yes' });
    const moved = await a.patch(`/api/meetings/${m.id}`, { version: m.version, start_time: '14:00', end_time: '15:00', attendee_ids: [c.id] });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.start_time, '14:00');
    assert.deepEqual(moved.body.attendees.map((x) => [x.id, x.response]), [[c.id, 'pending']]);
    assert.match((await s.bell(b))[0], /no longer invited/);
    assert.match((await s.bell(c))[0], /invited you: Budget review, .*14:00–15:00/);
    // A stale version is refused.
    assert.equal((await a.patch(`/api/meetings/${m.id}`, { version: m.version, title: 'X' })).status, 409);
    // Move again: the invitee's answer resets and they are asked again.
    await c.post(`/api/meetings/${m.id}/respond`, { response: 'maybe' });
    const v2 = moved.body.version;
    const again = await a.patch(`/api/meetings/${m.id}`, { version: v2, date: iso(4) });
    assert.equal(again.body.attendees[0].response, 'pending');
    assert.match((await s.bell(c))[0], /^Moved: Budget review is now .* Please answer again\.$/);
    // Minutes: organiser writes them once; invitees are told.
    const mins = await a.put(`/api/meetings/${m.id}/minutes`, { version: again.body.version, minutes: 'Agreed: cut travel by 10%.' });
    assert.equal(mins.body.minutes, 'Agreed: cut travel by 10%.');
    assert.match((await s.bell(c))[0], /Minutes are ready/);
    // Weekly series: 1 + 3 repeats; cancel from the second one on.
    const series = await a.post('/api/meetings', base({ title: 'Stand-up', location: 'Hall', start_time: '09:00', end_time: '09:15', attendee_ids: [b.id], repeat_weeks: 3 }));
    assert.equal(series.body.created, 4);
    const all = (await a.get(`/api/meetings?from=${iso(0)}&to=${iso(40)}`)).body.filter((x) => x.title === 'Stand-up');
    assert.deepEqual(all.map((x) => x.date), [iso(3), iso(10), iso(17), iso(24)]);
    const second = all[1];
    const can = await a.post(`/api/meetings/${second.id}/cancel`, { version: second.version, series: true, reason: 'Moved to chat' });
    assert.equal(can.body.cancelled, 3);
    const left = (await a.get(`/api/meetings?from=${iso(0)}&to=${iso(40)}`)).body.filter((x) => x.title === 'Stand-up');
    assert.deepEqual(left.map((x) => x.date), [iso(3)]);
    assert.match((await s.bell(b))[0], /^Cancelled: Stand-up, .* and 2 later \(Moved to chat\)$/);
    const withCancelled = (await a.get(`/api/meetings?from=${iso(0)}&to=${iso(40)}&cancelled=1`)).body.filter((x) => x.title === 'Stand-up');
    assert.equal(withCancelled.length, 4);
  } finally { s.close(); }
});

test('room clash is refused unless booked anyway; office events for everyone; reminders 30 minutes before, once', async () => {
  const s = await setup();
  try {
    const mgr = await s.mk('manager', 'mgr@x.io');
    const a = await s.mk('member', 'ali@x.io');
    const b = await s.mk('member', 'sara@x.io');
    const first = (await a.post('/api/meetings', base({ attendee_ids: [b.id] }))).body.meeting;
    const clash = await b.post('/api/meetings', base({ title: 'Other', start_time: '10:30', end_time: '11:30', location: 'board ROOM', attendee_ids: [a.id] }));
    assert.equal(clash.status, 409);
    assert.equal(clash.body.field, 'location');
    assert.match(clash.body.error, /Board room is already booked for "Budget review" \(10:00–11:00\)/);
    // Back to back is fine; a different room is fine; booking anyway works.
    assert.equal((await b.post('/api/meetings', base({ title: 'After', start_time: '11:00', end_time: '12:00', attendee_ids: [a.id] }))).status, 201);
    assert.equal((await b.post('/api/meetings', base({ title: 'Elsewhere', location: 'Room 2', attendee_ids: [a.id] }))).status, 201);
    assert.equal((await b.post('/api/meetings', base({ title: 'Anyway', start_time: '10:30', end_time: '11:30', attendee_ids: [a.id], allow_clash: true }))).status, 201);
    // Office event for everyone, all day.
    const ev = await mgr.post('/api/meetings', { title: 'Eid lunch', kind: 'event', audience: 'everyone', date: iso(5), all_day: true, timezone: TZ, location: 'Roof' });
    assert.equal(ev.status, 201, JSON.stringify(ev.body));
    assert.match((await s.bell(b)).find((x) => x.includes('Eid lunch')), /Eid lunch, .* \(all day\) · Roof/);
    assert.ok((await a.get('/api/meetings')).body.some((x) => x.title === 'Eid lunch'), 'everyone sees it');
    // Reminders: 29 minutes before start → sent once, to people not answering No.
    await b.post(`/api/meetings/${first.id}/respond`, { response: 'no' });
    const startAt = zonedMs(first.date, 10, TZ);
    assert.equal(s.meetings.tick(startAt - 40 * 60000), 0, 'too early');
    const before = (await s.bell(a)).length;
    s.meetings.tick(startAt - 29 * 60000);
    assert.ok((await s.bell(a)).includes('Starts in 29 min: Budget review, 10:00 · Board room'));
    assert.ok(!(await s.bell(b)).some((x) => x.startsWith('Starts in') && x.includes('Budget review')), 'said No: no reminder');
    s.meetings.tick(startAt - 20 * 60000);
    assert.equal((await s.bell(a)).filter((x) => x.startsWith('Starts in') && x.includes('Budget review')).length, 1, 'only once');
    assert.ok((await s.bell(a)).length > before);
    // After the start, a missed reminder is not sent late.
    const late = (await a.post('/api/meetings', base({ title: 'Late one', location: '', start_time: '16:00', end_time: '17:00', attendee_ids: [b.id] }))).body.meeting;
    assert.equal(s.meetings.tick(zonedMs(late.date, 16, TZ) + 60000), 0);
    // All-day event: reminded on the morning of the day.
    assert.ok(s.meetings.tick(zonedMs(iso(5), 8, TZ) + 60000) >= 1);
    assert.ok((await s.bell(a)).includes('Today: Eid lunch · Roof'));
  } finally { s.close(); }
});

test('NEGATIVE: bad input, wrong people, members can\'t invite everyone, only the organiser or an admin changes it, no deletes', async () => {
  const s = await setup();
  try {
    const a = await s.mk('member', 'ali@x.io');
    const b = await s.mk('member', 'sara@x.io');
    const cases = [
      [{ title: '' }, 'title'], [{ date: 'tomorrow' }, 'date'], [{ date: iso(-5) }, 'date'], [{ start_time: '25:00' }, 'start_time'],
      [{ end_time: '09:00' }, 'end_time'], [{ timezone: 'Mars/Base' }, 'timezone'], [{ link: 'javascript:alert(1)' }, 'link'],
      [{ attendee_ids: [] }, 'attendee_ids'], [{ attendee_ids: [99999] }, 'attendee_ids'], [{ attendee_ids: ['x'] }, 'attendee_ids'],
      [{ repeat_weeks: 27 }, 'repeat_weeks'], [{ kind: 'party' }, 'kind'],
    ];
    for (const [bad, field] of cases) {
      const r = await a.post('/api/meetings', base({ attendee_ids: [b.id], ...bad }));
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.body.field, field, JSON.stringify(bad));
    }
    assert.equal((await a.post('/api/meetings', base({ audience: 'everyone' }))).status, 403);
    const m = (await a.post('/api/meetings', base({ attendee_ids: [b.id] }))).body.meeting;
    // An invitee can answer but not change or cancel it.
    assert.equal((await b.patch(`/api/meetings/${m.id}`, { version: m.version, title: 'Mine now' })).status, 403);
    assert.equal((await b.post(`/api/meetings/${m.id}/cancel`, { version: m.version })).status, 403);
    assert.equal((await b.put(`/api/meetings/${m.id}/minutes`, { version: m.version, minutes: 'x' })).status, 403);
    assert.equal((await b.post(`/api/meetings/${m.id}/respond`, { response: 'sure' })).status, 400);
    // The organiser can't answer their own invite; an admin can change it.
    assert.equal((await a.post(`/api/meetings/${m.id}/respond`, { response: 'yes' })).status, 403);
    const renamed = await s.admin.patch(`/api/meetings/${m.id}`, { version: m.version, title: 'Budget review (final)' });
    assert.equal(renamed.status, 200);
    // Missing version; cancelled meetings can't be answered, changed or cancelled again.
    assert.equal((await a.patch(`/api/meetings/${m.id}`, { title: 'x' })).status, 400);
    await a.post(`/api/meetings/${m.id}/cancel`, { version: renamed.body.version });
    assert.equal((await b.post(`/api/meetings/${m.id}/respond`, { response: 'yes' })).status, 409);
    const cur = (await a.get(`/api/meetings/${m.id}`)).body;
    assert.equal(cur.status, 'cancelled');
    assert.equal(cur.can.edit, false);
    assert.equal((await a.post(`/api/meetings/${m.id}/cancel`, { version: cur.version })).status, 409);
    assert.throws(() => s.db.prepare('DELETE FROM meetings').run(), /never deleted/);
    assert.ok(s.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'meeting.%'").get().n >= 3);
    // List range checks.
    assert.equal((await a.get(`/api/meetings?from=${iso(5)}&to=${iso(1)}`)).status, 400);
    assert.equal((await a.get(`/api/meetings?from=${iso(0)}&to=${iso(500)}`)).status, 400);
  } finally { s.close(); }
});
