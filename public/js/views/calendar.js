import { h, icon, localDateStr, parseLocalDate } from '../dom.js';
import { get } from '../api.js';
import { taskRow, emptyState, loading } from '../components.js';

export default {
  title: 'Calendar',
  async render(el, ctx) {
    const now = new Date();
    let month = new Date(now.getFullYear(), now.getMonth(), 1);
    let selected = localDateStr();
    const titleEl = h('h2', { 'aria-live': 'polite' });
    const grid = h('div', {});
    const dayPanel = h('section', { class: 'day-panel' });

    el.append(
      h('div', { class: 'page-head' },
        h('h1', {}, 'Calendar'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.newTask({ due_date: selected }) }, icon('plus'), 'New task')),
      h('div', { class: 'cal-head' },
        h('button', { class: 'btn btn-outline btn-icon', type: 'button', 'aria-label': 'Previous month', onclick: () => shift(-1) }, icon('chevronLeft')),
        h('button', { class: 'btn btn-outline btn-icon', type: 'button', 'aria-label': 'Next month', onclick: () => shift(1) }, icon('chevronRight')),
        titleEl,
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { month = new Date(now.getFullYear(), now.getMonth(), 1); selected = localDateStr(); load(); } }, 'Today')),
      grid, dayPanel);
    grid.append(loading());

    let tasks = [];
    function shift(n) { month = new Date(month.getFullYear(), month.getMonth() + n, 1); load(); }

    async function load() {
      const start = new Date(month); start.setDate(1 - ((start.getDay() + 6) % 7)); // Monday first
      const end = new Date(start); end.setDate(start.getDate() + 41);
      tasks = await get(`/tasks?from=${localDateStr(start)}&to=${localDateStr(end)}&sort=priority`);
      titleEl.textContent = month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      const cal = h('div', { class: 'calendar', 'data-testid': 'calendar' },
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => h('div', { class: 'cal-dow', 'aria-hidden': 'true' }, d)));
      const today = localDateStr();
      for (let i = 0; i < 42; i += 1) {
        const d = new Date(start); d.setDate(start.getDate() + i);
        const ds = localDateStr(d);
        const dayTasks = tasks.filter((t) => t.due_date === ds);
        const cls = ['cal-day', d.getMonth() !== month.getMonth() && 'other', ds === today && 'today', ds === selected && 'selected'].filter(Boolean).join(' ');
        cal.append(h('button', {
          class: cls, type: 'button', 'data-date': ds,
          'aria-label': `${d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}, ${dayTasks.length} task${dayTasks.length === 1 ? '' : 's'}`,
          'aria-pressed': String(ds === selected),
          onclick: () => { selected = ds; load(); },
          ondblclick: () => ctx.newTask({ due_date: ds }),
        },
        h('span', { class: 'cal-num' }, String(d.getDate())),
        dayTasks.slice(0, 3).map((t) => h('span', { class: `cal-chip ${t.priority}${t.status === 'done' ? ' done' : ''}` }, t.title)),
        dayTasks.length > 3 ? h('span', { class: 'muted small cal-chip', style: 'background:none' }, `+${dayTasks.length - 3} more`) : null,
        dayTasks.length ? h('span', { class: 'cal-dots', 'aria-hidden': 'true' }, dayTasks.slice(0, 4).map((t) => h('span', { class: ['high', 'urgent'].includes(t.priority) ? 'hi' : '' }))) : null));
      }
      grid.replaceChildren(cal);
      drawDay();
    }

    function drawDay() {
      const list = tasks.filter((t) => t.due_date === selected);
      const label = parseLocalDate(selected).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
      dayPanel.replaceChildren(
        h('div', { class: 'section-title' }, h('h2', {}, label),
          h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => ctx.newTask({ due_date: selected }) }, icon('plus'), 'Add on this day')),
        list.length
          ? h('div', { class: 'card task-list', role: 'list', 'data-testid': 'day-tasks' }, list.map((t) => taskRow(t, { onOpen: (x) => ctx.openTask(x.id) })))
          : h('div', { class: 'card' }, emptyState({ iconName: 'calendar', title: 'Nothing due', text: 'No tasks are due on this day.' })));
    }

    ctx.onTasksChanged(load);
    await load();
  },
};
