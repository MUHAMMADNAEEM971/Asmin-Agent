import { h, icon, debounce, localDateStr, STATUS_LABEL, PRIORITY_LABEL, CATEGORY_LABEL } from '../dom.js';
import { get } from '../api.js';
import { state, store } from '../state.js';
import { taskRow, emptyState, loading } from '../components.js';
import { defaultsFilters } from './home.js';

export default {
  title: 'All tasks',
  async render(el, ctx) {
    let filters = { ...defaultsFilters(), ...store.get('listFilters', {}) };
    const listHost = h('div', { 'data-testid': 'task-list' });
    const countEl = h('span', { class: 'muted small', 'aria-live': 'polite' });

    const sel = (key, label, options) => h('select', {
      class: 'select', 'aria-label': label, name: `filter-${key}`,
      onchange: (e) => { filters[key] = e.target.value; persist(); load(); },
    }, options.map(([v, l]) => h('option', { value: v, selected: filters[key] === v }, l)));

    const search = h('input', {
      class: 'input', type: 'search', placeholder: 'Search tasks, labels, notes…', value: filters.q, 'aria-label': 'Search tasks', id: 'task-search',
      oninput: debounce((e) => { filters.q = e.target.value; persist(); load(); }, 250),
    });

    const resetBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { filters = defaultsFilters(); persist(); el.replaceChildren(); this.render(el, ctx); } }, 'Clear filters');

    el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'All tasks'), countEl),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.newTask() }, icon('plus'), 'New task')),
      h('div', { class: 'toolbar' },
        h('div', { class: 'search' }, icon('search'), search),
        sel('status', 'Filter by status', [['', 'Any status'], ...Object.entries(STATUS_LABEL)]),
        sel('priority', 'Filter by priority', [['', 'Any priority'], ...Object.entries(PRIORITY_LABEL)]),
        sel('category', 'Filter by category', [['', 'Any category'], ...Object.entries(CATEGORY_LABEL)]),
        sel('assignee', 'Filter by assignee', [['', 'Anyone'], ['me', 'Assigned to me'], ['none', 'Unassigned'], ...state.users.filter((u) => u.active).map((u) => [String(u.id), u.name])]),
        sel('due', 'Filter by due date', [['', 'Any due date'], ['overdue', 'Overdue'], ['today', 'Due today'], ['none', 'No due date']]),
        sel('sort', 'Sort tasks', [['smart', 'Sort: Smart'], ['due', 'Sort: Due date'], ['priority', 'Sort: Priority'], ['updated', 'Sort: Recently updated'], ['created', 'Sort: Newest'], ['title', 'Sort: A–Z']]),
        resetBtn),
      listHost);

    function persist() { store.set('listFilters', filters); }
    const active = () => ['q', 'status', 'priority', 'category', 'assignee', 'due'].some((k) => filters[k]);

    let seq = 0;
    async function load() {
      const my = ++seq;
      if (!listHost.firstChild) listHost.append(loading());
      const p = new URLSearchParams({ sort: filters.sort, today: localDateStr() });
      for (const k of ['q', 'status', 'priority', 'category', 'assignee', 'due']) if (filters[k]) p.set(k, filters[k]);
      const tasks = await get(`/tasks?${p}`);
      if (my !== seq) return; // a newer request won
      resetBtn.hidden = !active();
      countEl.textContent = `${tasks.length} task${tasks.length === 1 ? '' : 's'}${active() ? ' match your filters' : ''}`;
      listHost.replaceChildren(tasks.length
        ? h('div', { class: 'card task-list', role: 'list' }, tasks.map((t) => taskRow(t, { onOpen: (x) => ctx.openTask(x.id) })))
        : h('div', { class: 'card' }, active()
          ? emptyState({ iconName: 'search', title: 'No tasks match', text: 'Try different filters or clear them.', action: { label: 'Clear filters', icon: 'x', onClick: () => resetBtn.click() } })
          : emptyState({ iconName: 'list', title: 'No tasks yet', text: 'Create your first task or start from a template.', action: { label: 'Create a task', onClick: () => ctx.newTask() } })));
    }
    ctx.onTasksChanged(load);
    await load();
  },
};
