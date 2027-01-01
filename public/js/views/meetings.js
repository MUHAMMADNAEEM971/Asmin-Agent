// Meetings and office events: book a meeting, invite people, answer Yes / Maybe / No, move or cancel
// it, write the minutes, add it to your phone's calendar. Shown on the Calendar page too.
import { h, icon, localDateStr, addDays, parseLocalDate, avatar } from '../dom.js';
import { get, post, patch, put } from '../api.js';
import { state, store, isManager } from '../state.js';
import { loading, emptyState } from '../components.js';
import { toast, toastError, confirmDialog } from '../ui.js';
import { pageModal, select, input, labelled, formDialog, datalistInput } from '../records.js';

const ANSWER = { yes: 'Yes', maybe: 'Maybe', no: 'No', pending: 'Not answered' };
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const dayLabel = (iso) => parseLocalDate(iso).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
export const meetingTime = (m) => (m.all_day ? 'All day' : `${m.start_time}–${m.end_time}`);
const answerChip = (r) => (r ? h('span', { class: `chip ans-${r}` }, r === 'pending' ? 'Please answer' : `You: ${ANSWER[r]}`) : null);
const countsText = (c) => [c.yes && `${c.yes} yes`, c.maybe && `${c.maybe} maybe`, c.no && `${c.no} no`, c.pending && `${c.pending} not answered`].filter(Boolean).join(' · ');

export default {
  title: 'Meetings',
  async render(el) {
    const prefs = { when: 'upcoming', mine: false, ...store.get('meetingPrefs', {}) };
    const list = h('div', {});
    const seg = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Which meetings' },
      [['upcoming', 'Upcoming'], ['past', 'Past 60 days']].map(([k, l]) => h('button', {
        type: 'button', 'aria-pressed': String(prefs.when === k), 'data-when': k,
        onclick: () => { prefs.when = k; store.set('meetingPrefs', prefs); seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.when === k))); load(); },
      }, l)));
    const mine = isManager() ? h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: prefs.mine, onchange: (e) => { prefs.mine = e.target.checked; store.set('meetingPrefs', prefs); load(); } }), 'Only mine') : null;
    const cancelled = h('label', { class: 'toggle' }, h('input', { type: 'checkbox', 'data-testid': 'show-cancelled', onchange: () => load() }), 'Show cancelled');
    el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'Meetings'), h('div', { class: 'muted small' }, 'Book a room, invite people and keep the minutes in one place.')),
        h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'new-meeting', onclick: () => meetingForm().then((r) => r && load()) }, icon('plus'), 'New meeting')),
      h('div', { class: 'toolbar' }, seg, mine, cancelled),
      list);

    async function load() {
      list.replaceChildren(loading());
      const today = localDateStr();
      const [from, to] = prefs.when === 'past' ? [addDays(today, -60), addDays(today, -1)] : [today, addDays(today, 120)];
      try {
        const rows = await get(`/meetings?from=${from}&to=${to}${prefs.mine ? '&scope=mine' : ''}${cancelled.querySelector('input').checked ? '&cancelled=1' : ''}`);
        if (prefs.when === 'past') rows.reverse();
        draw(rows);
      } catch (err) { list.replaceChildren(h('p', { class: 'field-error' }, err.message)); }
    }
    function draw(rows) {
      if (!rows.length) {
        list.replaceChildren(h('div', { class: 'card' }, emptyState({ iconName: 'calendar', title: prefs.when === 'past' ? 'No past meetings' : 'No meetings coming up', text: prefs.when === 'past' ? 'Meetings from the last 60 days show here.' : 'Book one with New meeting. Invited people are told in the bell.' })));
        return;
      }
      const groups = new Map();
      for (const m of rows) { if (!groups.has(m.date)) groups.set(m.date, []); groups.get(m.date).push(m); }
      const today = localDateStr();
      list.replaceChildren(h('div', { class: 'agenda', 'data-testid': 'meeting-list' }, [...groups].map(([d, items]) => h('section', { class: 'agenda-day' },
        h('h3', { class: d === today ? 'today' : '' }, dayLabel(d), d === today ? h('span', { class: 'chip chip-brand' }, 'Today') : null),
        h('div', { class: 'card mt-list' }, items.map((m) => h('button', {
          class: `mt-row${m.status === 'cancelled' ? ' cancelled' : ''}`, type: 'button', 'data-testid': 'meeting-row', 'data-id': m.id,
          onclick: () => openMeeting(m.id, load),
        },
        h('span', { class: 'mt-time' }, meetingTime(m)),
        h('span', { class: 'mt-main' },
          h('b', {}, m.title, m.kind === 'event' ? h('span', { class: 'chip chip-accent' }, m.audience === 'everyone' ? 'Office event' : 'Event') : null,
            m.status === 'cancelled' ? h('span', { class: 'chip' }, 'Cancelled') : null),
          h('span', { class: 'muted small' }, [m.location, m.link ? 'Online' : '', `by ${m.organizer_name}`, m.audience === 'everyone' ? 'Everyone' : `${m.attendee_count} invited`].filter(Boolean).join(' · '))),
        m.status === 'scheduled' ? answerChip(m.my_response) : null)))))));
    }
    await load();
  },
};

/** The meeting window: details, answers, minutes and actions. `onChange` reloads the caller's list. */
export async function openMeeting(id, onChange = () => {}) {
  let m;
  try { m = await get(`/meetings/${id}`); } catch (err) { toastError(err); return; }
  const body = h('div', { class: 'rec-detail', 'data-testid': 'meeting-detail' });
  const modal = pageModal({ title: m.title, label: 'meeting', body });
  const refresh = async (next) => { m = next ?? await get(`/meetings/${id}`); draw(); onChange(); };

  function answerBar() {
    if (!m.can.respond) return null;
    return h('div', { class: 'rsvp', role: 'group', 'aria-label': 'Your answer' }, h('span', { class: 'muted small' }, 'Going?'),
      ['yes', 'maybe', 'no'].map((r) => h('button', {
        type: 'button', class: `btn btn-sm ${m.my_response === r ? 'btn-primary' : 'btn-outline'}`, 'aria-pressed': String(m.my_response === r), 'data-testid': `rsvp-${r}`,
        onclick: async () => { try { await refresh(await post(`/meetings/${id}/respond`, { response: r })); toast(`Answered ${ANSWER[r]}`, { type: 'success' }); } catch (err) { toastError(err); } },
      }, ANSWER[r])));
  }
  function minutesBlock() {
    if (m.can.minutes) {
      const area = h('textarea', { class: 'textarea', rows: 5, 'aria-label': 'Minutes', 'data-testid': 'minutes', placeholder: 'Decisions, who does what, by when…' });
      area.value = m.minutes;
      return [h('h3', { class: 'rec-sub' }, 'Minutes'), area,
        h('div', { class: 'row-gap' }, h('button', {
          class: 'btn btn-outline btn-sm', type: 'button', 'data-testid': 'minutes-save',
          onclick: async () => { try { await refresh(await put(`/meetings/${id}/minutes`, { version: m.version, minutes: area.value })); toast('Minutes saved', { type: 'success' }); } catch (err) { toastError(err); } },
        }, icon('check'), 'Save minutes'), h('span', { class: 'muted small' }, 'Invited people are told when the minutes are first saved.'))];
    }
    return m.minutes ? [h('h3', { class: 'rec-sub' }, 'Minutes'), h('p', { class: 'pre-wrap' }, m.minutes)] : null;
  }
  function draw() {
    const people = m.audience === 'everyone' ? h('p', { class: 'muted' }, 'Everyone in the office is invited.')
      : h('ul', { class: 'mt-people', 'data-testid': 'meeting-people' },
        h('li', {}, avatar(state.usersById[m.organizer_id]), h('span', { class: 'grow' }, m.organizer_name), h('span', { class: 'chip chip-brand' }, 'Organiser')),
        m.attendees.map((p) => h('li', {}, avatar(state.usersById[p.id]), h('span', { class: 'grow' }, p.name), h('span', { class: `chip ans-${p.response}` }, ANSWER[p.response]))));
    body.replaceChildren(...[
      m.status === 'cancelled' ? h('p', { class: 'banner banner-accent' }, icon('alert'), `Cancelled${m.cancel_reason ? `: ${m.cancel_reason}` : ''}.`) : null,
      h('dl', { class: 'kv rec-kv' },
        h('dt', {}, 'When'), h('dd', {}, `${dayLabel(m.date)}, ${meetingTime(m).toLowerCase() === 'all day' ? 'all day' : meetingTime(m)}`, m.timezone !== zone() ? h('span', { class: 'muted small' }, ` (${m.timezone})`) : null),
        h('dt', {}, 'Where'), h('dd', {}, m.location || '—'),
        m.link ? [h('dt', {}, 'Online'), h('dd', {}, h('a', { href: m.link, target: '_blank', rel: 'noopener noreferrer', 'data-testid': 'meeting-link' }, 'Join the call'))] : null,
        m.guests ? [h('dt', {}, 'Guests'), h('dd', {}, m.guests)] : null,
        m.audience !== 'everyone' ? [h('dt', {}, 'Answers'), h('dd', {}, countsText(m.counts) || '—')] : null),
      answerBar(),
      m.agenda ? [h('h3', { class: 'rec-sub' }, 'Agenda'), h('p', { class: 'pre-wrap' }, m.agenda)] : null,
      h('h3', { class: 'rec-sub' }, 'People'), people,
      minutesBlock(),
      h('div', { class: 'rec-actions' },
        h('a', { class: 'btn btn-outline btn-sm', href: `/api/meetings/${id}/ics`, download: '', 'data-testid': 'meeting-ics' }, icon('download'), 'Add to my calendar'),
        m.can.edit ? h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-testid': 'meeting-edit', onclick: async () => { const r = await meetingForm(m); if (r) await refresh(r); } }, 'Edit') : null,
        m.can.edit ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-testid': 'meeting-cancel', onclick: cancel }, 'Cancel meeting') : null),
    ].flat(2).filter(Boolean));
  }
  async function cancel() {
    const reason = input('reason', '', { placeholder: 'Reason (optional)', 'aria-label': 'Reason', maxlength: 200 });
    const series = m.series_id ? h('label', { class: 'toggle' }, h('input', { type: 'checkbox', 'data-testid': 'cancel-series' }), 'Also cancel the later ones in this weekly series') : null;
    const ok = await new Promise((resolve) => {
      let done = false;
      const c = pageModal({
        title: 'Cancel this meeting?', label: 'cancel-meeting', onClose: () => resolve(done),
        body: h('div', { class: 'stack' }, h('p', {}, 'Everyone invited is told in the bell. The meeting stays in the list as cancelled.'), reason, series,
          h('div', { class: 'form-actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => c.close() }, 'Keep it'),
            h('button', { class: 'btn btn-danger', type: 'button', 'data-testid': 'cancel-confirm', onclick: () => { done = true; c.close(); } }, 'Cancel meeting'))),
      });
    });
    if (!ok) return;
    try {
      const r = await post(`/meetings/${id}/cancel`, { version: m.version, reason: reason.value, series: !!series?.querySelector('input').checked });
      toast(r.cancelled > 1 ? `${r.cancelled} meetings cancelled` : 'Meeting cancelled', { type: 'success' });
      await refresh(r.meeting);
    } catch (err) { toastError(err); }
  }
  draw();
  return modal;
}

/** New or edit form. Resolves with the saved meeting, or null. */
export async function meetingForm(m = null, preset = {}) {
  const rooms = await get('/meetings/rooms').catch(() => []);
  const staff = isManager();
  const nextHour = new Date(); nextHour.setMinutes(0, 0, 0); nextHour.setHours(nextHour.getHours() + 1);
  const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const v = m ?? { title: '', kind: 'meeting', audience: 'invited', date: preset.date ?? localDateStr(), all_day: 0, start_time: hhmm(nextHour), end_time: hhmm(new Date(nextHour.getTime() + 3600000)), location: '', link: '', agenda: '', guests: '', attendees: [] };
  const chosen = new Set((v.attendees ?? []).map((p) => p.id));
  const people = state.users.filter((u) => u.active && u.id !== (m?.organizer_id ?? state.me.id));
  const search = input('people_q', '', { type: 'search', placeholder: 'Find a person', 'aria-label': 'Find a person' });
  const box = h('div', { class: 'people-pick', role: 'group', 'aria-label': 'People to invite', 'data-testid': 'people-pick' });
  const count = h('span', { class: 'muted small' });
  const drawPeople = () => {
    const q = search.value.trim().toLowerCase();
    count.textContent = `${chosen.size} invited`;
    box.replaceChildren(...people.filter((u) => !q || u.name.toLowerCase().includes(q)).map((u) => h('label', { class: 'toggle' },
      h('input', { type: 'checkbox', checked: chosen.has(u.id), 'data-user': u.id, onchange: (e) => { if (e.target.checked) chosen.add(u.id); else chosen.delete(u.id); count.textContent = `${chosen.size} invited`; } }), u.name)));
  };
  search.addEventListener('input', drawPeople);
  drawPeople();
  const allDay = h('input', { type: 'checkbox', name: 'all_day', checked: !!v.all_day, 'data-testid': 'all-day' });
  const times = h('div', { class: 'form-grid full' },
    labelled('Starts', input('start_time', v.start_time ?? '09:00', { type: 'time', step: 300 })),
    labelled('Ends', input('end_time', v.end_time ?? '10:00', { type: 'time', step: 300 })));
  const syncAllDay = () => { times.hidden = allDay.checked; times.querySelectorAll('input').forEach((x) => { x.disabled = allDay.checked; }); };
  allDay.addEventListener('change', syncAllDay);
  syncAllDay();
  const audience = staff ? select('audience', [{ value: 'invited', label: 'People I choose' }, { value: 'everyone', label: 'Everyone' }], v.audience) : null;
  const pickWrap = h('div', { class: 'field full' }, h('div', { class: 'section-title' }, h('label', {}, 'Invite people'), count), search, box);
  if (audience) { const sync = () => { pickWrap.hidden = audience.value === 'everyone'; }; audience.addEventListener('change', sync); sync(); }
  const fields = [
    h('div', { class: 'full' }, labelled('Title', input('title', v.title, { maxlength: 120, placeholder: 'e.g. Weekly team meeting', required: true }))),
    labelled('Date', input('date', v.date, { type: 'date', required: true })),
    h('div', { class: 'field field-check' }, h('label', { class: 'toggle' }, allDay, 'All day')),
    times,
    labelled('Room or place', datalistInput('location', v.location, rooms, { maxlength: 100, placeholder: 'e.g. Board room' }), 'Opsly warns you if the room is already booked.'),
    labelled('Online link', input('link', v.link, { type: 'url', maxlength: 500, placeholder: 'https://…' })),
    staff ? labelled('Type', select('kind', [{ value: 'meeting', label: 'Meeting' }, { value: 'event', label: 'Event (training, celebration, visit…)' }], v.kind)) : null,
    audience ? labelled('Who is invited', audience) : null,
    pickWrap,
    h('div', { class: 'full' }, labelled('Guests from outside (optional)', input('guests', v.guests, { maxlength: 300, placeholder: 'e.g. Bilal from the auditors' }))),
    h('div', { class: 'full' }, labelled('Agenda', h('textarea', { class: 'textarea', name: 'agenda', rows: 4, maxlength: 4000, placeholder: 'What will you discuss?' }, v.agenda))),
    m ? null : labelled('Repeat', select('repeat_weeks', [{ value: 0, label: 'Does not repeat' }, ...[1, 3, 7, 11, 25].map((n) => ({ value: n, label: `Every week, ${n + 1} times` }))], 0)),
  ];
  const send = (vals, allow) => {
    const payload = { ...vals, timezone: m?.timezone ?? zone(), all_day: !!vals.all_day, attendee_ids: [...chosen], allow_clash: allow || undefined };
    delete payload.people_q;
    if (payload.repeat_weeks !== undefined) payload.repeat_weeks = Number(payload.repeat_weeks);
    if (payload.all_day) { delete payload.start_time; delete payload.end_time; }
    return m ? patch(`/meetings/${m.id}`, { ...payload, version: m.version }) : post('/meetings', payload).then((r) => r);
  };
  const saved = await formDialog({
    title: m ? 'Edit meeting' : 'New meeting', label: 'meeting-form', submitLabel: m ? 'Save' : 'Book meeting',
    fields,
    submit: async (vals) => {
      try { return await send(vals, false); } catch (err) {
        if (err.status === 409 && err.data?.clash && await confirmDialog({ title: 'Room already booked', message: err.message, confirmLabel: 'Book anyway' })) return send(vals, true);
        throw err;
      }
    },
  });
  if (!saved) return null;
  if (m) { toast('Meeting updated. Invited people were told.', { type: 'success' }); return saved; }
  toast(saved.created > 1 ? `${saved.created} meetings booked` : 'Meeting booked. Invited people were told.', { type: 'success' });
  return saved.meeting;
}
