// Calendar: Month, Week and Agenda views. Drag a task to another day to reschedule it (with Undo),
// drag an unscheduled task onto a day to plan it. Workload shading shows busy days at a glance.
import { h, icon, localDateStr, parseLocalDate, addDays, fmtTime, catLabel, PRIORITY_LABEL, STATUS_LABEL, avatar } from '../dom.js';
import { get } from '../api.js';
import { state, store } from '../state.js';
import { taskRow, emptyState, loading } from '../components.js';
import { updateFields } from '../actions.js';
import { openMeeting, meetingForm, meetingTime } from './meetings.js';

const PRIO_ORDER = { urgent: 0, high: 1, medium: 2, low: 3 };
const byTime = (a, b) => (a.due_time ?? '99') .localeCompare(b.due_time ?? '99') || PRIO_ORDER[a.priority] - PRIO_ORDER[b.priority];
const mondayOf = (ds) => { const d = parseLocalDate(ds); return addDays(ds, -((d.getDay() + 6) % 7)); };

export default {
  title: 'Calendar',
  async render(el, ctx) {
    const prefs = { view: 'month', mine: false, showDone: true, category: '', ...store.get('calendarPrefs', {}) };
    let cursor = localDateStr(); // any day inside the visible period
    let selected = localDateStr();
    let tasks = [];
    let unscheduled = [];
    let meetings = [];
    const meetingsOn = (ds) => meetings.filter((m) => m.date === ds);
    const savePrefs = () => store.set('calendarPrefs', prefs);

    const prevBtn = h('button', { class: 'btn btn-outline btn-icon', type: 'button', 'aria-label': 'Previous month', onclick: () => shift(-1) }, icon('chevronLeft'));
    const nextBtn = h('button', { class: 'btn btn-outline btn-icon', type: 'button', 'aria-label': 'Next month', onclick: () => shift(1) }, icon('chevronRight'));
    const titleEl = h('h2', { class: 'cal-title', 'aria-live': 'polite' });
    const body = h('div', { class: 'cal-body' });
    const tray = h('aside', { class: 'cal-tray', 'aria-label': 'Unscheduled tasks' });
    const dayPanel = h('section', { class: 'day-panel' });
    const legend = h('div', { class: 'cal-legend', 'aria-hidden': 'true' },
      h('span', {}, h('i', { class: 'lg urgent' }), 'Urgent'), h('span', {}, h('i', { class: 'lg high' }), 'High'),
      h('span', {}, h('i', { class: 'lg medium' }), 'Medium'), h('span', {}, h('i', { class: 'lg low' }), 'Low'),
      h('span', {}, h('i', { class: 'lg heat' }), 'Busy day'));

    const viewSeg = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Calendar view' },
      [['month', 'Month'], ['week', 'Week'], ['agenda', 'Agenda']].map(([v, l]) => h('button', {
        type: 'button', 'aria-pressed': String(prefs.view === v), 'data-view': v,
        onclick: () => { prefs.view = v; savePrefs(); viewSeg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === v))); load(); },
      }, l)));
    const mineToggle = h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: prefs.mine, onchange: (e) => { prefs.mine = e.target.checked; savePrefs(); draw(); } }), 'Only mine');
    const doneToggle = h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: prefs.showDone, onchange: (e) => { prefs.showDone = e.target.checked; savePrefs(); draw(); } }), 'Show done');
    const catSel = h('select', { class: 'select', 'aria-label': 'Filter by category', onchange: (e) => { prefs.category = e.target.value; savePrefs(); draw(); } },
      h('option', { value: '' }, 'All categories'),
      state.options.category.filter((c) => !c.archived).map((c) => h('option', { value: c.value, selected: prefs.category === c.value }, c.label)));
    const icsLink = h('a', { class: 'btn btn-outline btn-sm', download: '', title: 'Download for Google Calendar, Outlook or Apple Calendar' }, icon('download'), 'Export .ics');

    el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'Calendar')),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.newTask({ due_date: selected }) }, icon('plus'), 'New task')),
      h('div', { class: 'cal-head' },
        h('div', { class: 'cal-nav' },
          prevBtn,
          h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => { cursor = localDateStr(); selected = cursor; load(); } }, 'Today'),
          nextBtn,
          titleEl),
        viewSeg),
      h('div', { class: 'cal-filters' }, mineToggle, doneToggle, catSel, icsLink, legend),
      h('div', { class: 'cal-layout' }, h('div', { class: 'cal-main' }, body, dayPanel), tray));
    body.append(loading());

    function range() {
      if (prefs.view === 'week') { const from = mondayOf(cursor); return { from, to: addDays(from, 6) }; }
      if (prefs.view === 'agenda') return { from: cursor, to: addDays(cursor, 59) };
      const first = localDateStr(new Date(parseLocalDate(cursor).getFullYear(), parseLocalDate(cursor).getMonth(), 1));
      const from = mondayOf(first);
      return { from, to: addDays(from, 41) };
    }
    function shift(n) {
      const d = parseLocalDate(cursor);
      if (prefs.view === 'month') cursor = localDateStr(new Date(d.getFullYear(), d.getMonth() + n, 1));
      else cursor = addDays(cursor, n * (prefs.view === 'week' ? 7 : 30));
      load();
    }

    let seq = 0;
    async function load() {
      const my = ++seq;
      const { from, to } = range();
      const overdueQ = prefs.view === 'agenda' && cursor === localDateStr() ? get(`/tasks?due=overdue&today=${localDateStr()}&sort=due`) : Promise.resolve([]);
      const [inRange, noDate, overdue, mts] = await Promise.all([
        get(`/tasks?from=${from}&to=${to}&sort=due&limit=1000`),
        get('/tasks?due=none&open=1&sort=priority&limit=60'),
        overdueQ,
        get(`/meetings?from=${from}&to=${to}&scope=mine`).catch(() => []),
      ]);
      meetings = mts;
      if (my !== seq) return;
      tasks = [...overdue.filter((t) => !inRange.some((x) => x.id === t.id)), ...inRange];
      unscheduled = noDate;
      icsLink.href = `/api/export?format=ics&from=${from}&to=${to}`;
      draw();
    }

    const visible = (list) => list.filter((t) => (!prefs.mine || t.assignee_id === state.me.id)
      && (prefs.showDone || t.status !== 'done') && (!prefs.category || t.category === prefs.category));

    function draw() {
      const unit = { month: 'month', week: 'week', agenda: '30 days' }[prefs.view];
      prevBtn.setAttribute('aria-label', `Previous ${unit}`);
      nextBtn.setAttribute('aria-label', `Next ${unit}`);
      const list = visible(tasks);
      const d = parseLocalDate(cursor);
      if (prefs.view === 'month') {
        titleEl.textContent = d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
        body.replaceChildren(monthView(list));
      } else if (prefs.view === 'week') {
        const { from, to } = range();
        titleEl.textContent = `${parseLocalDate(from).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${parseLocalDate(to).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
        body.replaceChildren(weekView(list));
      } else {
        titleEl.textContent = `Next 60 days from ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
        body.replaceChildren(agendaView(list));
      }
      dayPanel.hidden = prefs.view === 'agenda';
      if (prefs.view !== 'agenda') drawDay(list);
      drawTray();
    }

    // ----- drag and drop -----
    function dragSource(node, t) {
      if (!t.can.edit) return node;
      node.draggable = true;
      node.addEventListener('dragstart', (e) => { e.stopPropagation(); e.dataTransfer.setData('text/plain', String(t.id)); e.dataTransfer.effectAllowed = 'move'; node.classList.add('dragging'); });
      node.addEventListener('dragend', () => node.classList.remove('dragging'));
      return node;
    }
    function dropTarget(node, ds) {
      node.addEventListener('dragover', (e) => { e.preventDefault(); node.classList.add('drop-target'); });
      node.addEventListener('dragleave', (e) => { if (!node.contains(e.relatedTarget)) node.classList.remove('drop-target'); });
      node.addEventListener('drop', async (e) => {
        e.preventDefault();
        node.classList.remove('drop-target');
        const id = Number(e.dataTransfer.getData('text/plain'));
        const t = tasks.find((x) => x.id === id) ?? unscheduled.find((x) => x.id === id);
        if (!t || t.due_date === ds) return;
        const changes = { due_date: ds };
        if (t.start_date && t.start_date > ds) changes.start_date = null; // keep start on/before due
        const label = parseLocalDate(ds).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        await updateFields(t, changes, `"${t.title.slice(0, 40)}" moved to ${label}`);
      });
      return node;
    }

    function chip(t) {
      return dragSource(h('span', {
        class: `cal-chip ${t.priority}${t.status === 'done' ? ' done' : ''}`, 'data-task-id': t.id, title: `${t.title} · ${PRIORITY_LABEL[t.priority]} · ${STATUS_LABEL[t.status]}`,
        onclick: (e) => { e.stopPropagation(); ctx.openTask(t.id); },
      }, t.due_time ? h('b', {}, fmtTime(t.due_time)) : null, t.title), t);
    }

    function meetingChip(m) {
      return h('span', {
        class: 'cal-chip meeting', 'data-meeting-id': m.id, title: `${m.title} · ${meetingTime(m)}${m.location ? ` · ${m.location}` : ''}`,
        onclick: (e) => { e.stopPropagation(); openMeeting(m.id, load); },
      }, h('b', {}, m.all_day ? 'All day' : m.start_time), m.title);
    }

    function heatClass(n) { return n >= 6 ? 'heat-4' : n >= 4 ? 'heat-3' : n >= 2 ? 'heat-2' : n >= 1 ? 'heat-1' : ''; }

    function monthView(list) {
      const { from } = range();
      const month = parseLocalDate(cursor).getMonth();
      const today = localDateStr();
      const cal = h('div', { class: 'calendar', 'data-testid': 'calendar' },
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => h('div', { class: 'cal-dow', 'aria-hidden': 'true' }, x)));
      for (let i = 0; i < 42; i += 1) {
        const ds = addDays(from, i);
        const dt = parseLocalDate(ds);
        const dayTasks = list.filter((t) => t.due_date === ds).sort(byTime);
        const open = dayTasks.filter((t) => t.status !== 'done').length;
        const overdue = ds < today && open > 0;
        // Up to 3 chips a day: meetings first (at most 2), then tasks.
        const dayMeetings = meetingsOn(ds);
        const mShow = dayMeetings.slice(0, 2);
        const tShow = dayTasks.slice(0, Math.max(1, 3 - mShow.length));
        const more = dayMeetings.length - mShow.length + dayTasks.length - tShow.length;
        const cls = ['cal-day', dt.getMonth() !== month && 'other', [0, 6].includes(dt.getDay()) && 'weekend', ds === today && 'today', ds === selected && 'selected', heatClass(open), overdue && 'has-overdue'].filter(Boolean).join(' ');
        cal.append(dropTarget(h('div', {
          class: cls, role: 'button', tabindex: '0', 'data-date': ds,
          'aria-label': `${dt.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}, ${dayTasks.length} task${dayTasks.length === 1 ? '' : 's'}${overdue ? ', some overdue' : ''}`,
          'aria-pressed': String(ds === selected),
          onclick: () => { selected = ds; draw(); },
          onkeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selected = ds; draw(); }
            const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
            if (move) { e.preventDefault(); selected = addDays(ds, move); draw(); body.querySelector(`[data-date="${selected}"]`)?.focus(); }
          },
          ondblclick: () => ctx.newTask({ due_date: ds }),
        },
        h('span', { class: 'cal-top' }, h('span', { class: 'cal-num' }, String(dt.getDate())), open ? h('span', { class: 'cal-count' }, String(open)) : null),
        mShow.map(meetingChip),
        tShow.map(chip),
        more ? h('span', { class: 'cal-more' }, `+${more} more`) : null,
        dayTasks.length ? h('span', { class: 'cal-dots', 'aria-hidden': 'true' }, dayTasks.slice(0, 4).map((t) => h('span', { class: ['high', 'urgent'].includes(t.priority) ? 'hi' : '' }))) : null), ds));
      }
      return cal;
    }

    function weekView(list) {
      const { from } = range();
      const today = localDateStr();
      return h('div', { class: 'week', 'data-testid': 'week' }, Array.from({ length: 7 }, (_, i) => {
        const ds = addDays(from, i);
        const dt = parseLocalDate(ds);
        const dayTasks = list.filter((t) => t.due_date === ds).sort(byTime);
        return dropTarget(h('section', { class: `week-day${ds === today ? ' today' : ''}${ds === selected ? ' selected' : ''}`, 'data-date': ds, 'aria-label': dt.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) },
          h('button', { class: 'week-head', type: 'button', onclick: () => { selected = ds; draw(); } },
            h('span', { class: 'muted small' }, dt.toLocaleDateString(undefined, { weekday: 'short' })),
            h('span', { class: 'week-num' }, String(dt.getDate())),
            h('span', { class: 'chip' }, String(dayTasks.filter((t) => t.status !== 'done').length))),
          h('div', { class: 'week-list' }, meetingsOn(ds).map((m) => h('button', {
            class: 'week-card meeting', type: 'button', 'data-meeting-id': m.id, onclick: () => openMeeting(m.id, load),
          }, h('span', { class: 'wc-time' }, meetingTime(m)), h('span', { class: 'wc-title' }, m.title), h('span', { class: 'wc-meta' }, m.location || 'Meeting'))),
          dayTasks.length ? dayTasks.map((t) => dragSource(h('button', {
            class: `week-card ${t.priority}${t.status === 'done' ? ' done' : ''}`, type: 'button', 'data-task-id': t.id, onclick: () => ctx.openTask(t.id),
          }, h('span', { class: 'wc-time' }, t.due_time ? fmtTime(t.due_time) : 'All day'), h('span', { class: 'wc-title' }, t.title),
          h('span', { class: 'wc-meta' }, avatar(state.usersById[t.assignee_id]), t.category !== 'general' ? catLabel(t.category) : '')), t))
            : meetingsOn(ds).length ? null : h('span', { class: 'muted small week-empty' }, 'Free')),
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => ctx.newTask({ due_date: ds }), 'aria-label': `Add task on ${dt.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}` }, icon('plus'), 'Add')), ds);
      }));
    }

    function agendaView(list) {
      const today = localDateStr();
      const groups = new Map();
      for (const t of [...list].sort((a, b) => a.due_date.localeCompare(b.due_date) || byTime(a, b))) {
        const key = t.due_date < today && t.status !== 'done' ? 'overdue' : t.due_date;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(t);
      }
      if (!groups.size) return h('div', { class: 'card' }, emptyState({ iconName: 'calendar', title: 'Nothing scheduled', text: 'No tasks are due in the next 60 days with these filters.' }));
      return h('div', { class: 'agenda', 'data-testid': 'agenda' }, [...groups.entries()].map(([key, items]) => h('section', { class: 'agenda-day' },
        h('h3', { class: key === 'overdue' ? 'overdue' : key === today ? 'today' : '' },
          key === 'overdue' ? 'Overdue' : parseLocalDate(key).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
          key === today ? h('span', { class: 'chip chip-brand' }, 'Today') : null),
        h('div', { class: 'card task-list', role: 'list' }, items.map((t) => taskRow(t, { onOpen: (x) => ctx.openTask(x.id) }))))));
    }

    function drawDay(list) {
      const items = list.filter((t) => t.due_date === selected).sort(byTime);
      const label = parseLocalDate(selected).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
      const dayMeetings = meetingsOn(selected);
      dayPanel.replaceChildren(
        h('div', { class: 'section-title' }, h('h2', {}, label),
          h('span', { class: 'row-gap' },
            h('button', { class: 'btn btn-outline btn-sm', type: 'button', 'data-testid': 'cal-new-meeting', onclick: () => meetingForm(null, { date: selected }).then((r) => r && load()) }, icon('users'), 'Meeting'),
            h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => ctx.newTask({ due_date: selected }) }, icon('plus'), 'Add on this day'))),
        dayMeetings.length ? h('div', { class: 'card mt-list', 'data-testid': 'day-meetings' }, dayMeetings.map((m) => h('button', { class: 'mt-row', type: 'button', onclick: () => openMeeting(m.id, load) },
          h('span', { class: 'mt-time' }, meetingTime(m)), h('span', { class: 'mt-main' }, h('b', {}, m.title), h('span', { class: 'muted small' }, [m.location, `by ${m.organizer_name}`].filter(Boolean).join(' · ')))))) : null,
        items.length
          ? h('div', { class: 'card task-list', role: 'list', 'data-testid': 'day-tasks' }, items.map((t) => taskRow(t, { onOpen: (x) => ctx.openTask(x.id) })))
          : dayMeetings.length ? null : h('div', { class: 'card' }, emptyState({ iconName: 'calendar', title: 'Nothing due', text: 'No tasks are due on this day.' })));
    }

    function drawTray() {
      const list = visible(unscheduled);
      tray.replaceChildren(
        h('div', { class: 'section-title' }, h('h3', {}, 'No due date'), h('span', { class: 'chip' }, String(list.length))),
        h('p', { class: 'muted small' }, 'Drag a task onto a day to schedule it.'),
        list.length ? h('div', { class: 'tray-list', 'data-testid': 'cal-tray' }, list.slice(0, 40).map((t) => dragSource(h('button', {
          class: `tray-card ${t.priority}`, type: 'button', 'data-task-id': t.id, onclick: () => ctx.openTask(t.id),
        }, h('span', {}, t.title), h('span', { class: 'muted small' }, PRIORITY_LABEL[t.priority])), t)))
          : h('p', { class: 'muted small' }, 'Everything open has a date. Nice.'));
    }

    ctx.onTasksChanged(load);
    await load();
  },
};
