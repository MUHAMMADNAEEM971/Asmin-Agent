import { h, icon, debounce, localDateStr, addDays, STATUS_LABEL, PRIORITY_LABEL } from '../dom.js';
import { get } from '../api.js';
import { state, store, optionChoices } from '../state.js';
import { popupMenu, modal, field, toast } from '../ui.js';
import { taskRow, emptyState, loading } from '../components.js';
import { bulkAction } from '../actions.js';
import { defaultsFilters } from './home.js';
import { EXPORTS } from './import.js';

const FILTER_KEYS = ['q', 'status', 'priority', 'category', 'assignee', 'due', 'department', 'location', 'flag', 'ids'];

export default {
  title: 'All tasks',
  async render(el, ctx) {
    let filters = { ...defaultsFilters(), department: '', location: '', flag: '', ...store.get('listFilters', {}), ids: ctx.query?.ids ?? '' };
    let tasks = [];
    const selected = new Map(); // id -> task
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

    const resetBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { filters = { ...defaultsFilters(), department: '', location: '', flag: '', ids: '' }; persist(); el.replaceChildren(); this.render(el, { ...ctx, query: {} }); } }, 'Clear filters');
    const idsChip = filters.ids ? h('span', { class: 'chip chip-brand' }, `Showing ${filters.ids.split(',').length} selected tasks`) : null;

    const queryString = (extra = {}) => {
      const p = new URLSearchParams({ sort: filters.sort, today: localDateStr(), ...extra });
      for (const k of FILTER_KEYS) if (filters[k]) p.set(k, filters[k]);
      return p.toString();
    };

    const exportBtn = h('button', {
      class: 'btn btn-outline', type: 'button', 'data-testid': 'export-menu', 'aria-haspopup': 'menu',
      onclick: (e) => popupMenu(e.currentTarget, EXPORTS.map((x) => ({
        label: `${x.name} (${x.ext})`, icon: x.icon,
        onClick: () => { const a = h('a', { href: `/api/export?format=${x.format}&${queryString()}`, download: '' }); document.body.append(a); a.click(); a.remove(); toast(`Downloading ${x.name} file…`); },
      }))),
    }, icon('download'), 'Export');

    const deptOpts = optionChoices('department', filters.department);
    const locOpts = optionChoices('location', filters.location);
    const moreFilters = h('details', { class: 'more-filters', open: !!(filters.department || filters.location || filters.flag) },
      h('summary', { class: 'btn btn-ghost btn-sm' }, icon('filter'), 'More filters'),
      h('div', { class: 'toolbar' },
        sel('flag', 'Needs attention', [['', 'Any follow-up'], ['late', 'Past a time limit'], ['approval', 'Awaiting approval'], ['blocked', 'Waiting on another task']]),
        deptOpts.length ? sel('department', 'Filter by department', [['', 'Any department'], ...deptOpts.map((o) => [o.value, o.label])]) : null,
        locOpts.length ? sel('location', 'Filter by location', [['', 'Any location'], ...locOpts.map((o) => [o.value, o.label])]) : null,
        null));

    // ----- bulk bar -----
    const bulkCount = h('b', {});
    const selectAll = h('input', { type: 'checkbox', 'aria-label': 'Select all tasks', 'data-testid': 'select-all', onchange: (e) => { if (e.target.checked) tasks.forEach((t) => selected.set(t.id, t)); else selected.clear(); draw(); } });
    const bulkBar = h('div', { class: 'bulk-bar', role: 'region', 'aria-label': 'Bulk actions', 'data-testid': 'bulk-bar', hidden: true },
      h('span', {}, bulkCount, ' selected'),
      h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: (e) => bulkMenu(e.currentTarget) }, icon('layers'), 'Change…'),
      h('button', { class: 'btn btn-sm btn-outline', type: 'button', 'data-testid': 'bulk-done', onclick: () => runBulk({ action: 'update', field: 'status', value: 'done', label: 'Marked done:' }) }, icon('check'), 'Mark done'),
      h('button', { class: 'btn btn-sm btn-outline danger-text', type: 'button', 'data-testid': 'bulk-delete', onclick: () => runBulk({ action: 'delete', label: 'Moved to trash:' }) }, icon('trash'), 'Delete'),
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { selected.clear(); draw(); } }, 'Clear'));

    async function runBulk(opts) {
      const items = [...selected.values()];
      if (!items.length) return;
      for (let i = 0; i < items.length; i += 500) await bulkAction(items.slice(i, i + 500), opts);
      selected.clear();
    }

    function bulkMenu(anchor) {
      const choose = (title, fieldName, entries) => {
        const s = h('select', { class: 'select', name: 'bulk-value' }, entries.map(([v, l]) => h('option', { value: v }, l)));
        const m = modal({
          title, label: title,
          body: [h('p', { class: 'muted small' }, `This changes ${selected.size} ${selected.size === 1 ? 'task' : 'tasks'}. You can undo it.`), field('New value', s)],
          footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'),
            h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'bulk-apply', onclick: () => {
              m.close();
              const v = s.value;
              const value = fieldName === 'assignee_id' ? (v ? Number(v) : null) : fieldName === 'due_date' ? (v || null) : v;
              runBulk({ action: 'update', field: fieldName, value, label: `${title}:` });
            } }, 'Apply')],
        });
      };
      const today = localDateStr();
      popupMenu(anchor, [
        { label: 'Status', icon: 'move', onClick: () => choose('Change status', 'status', Object.entries(STATUS_LABEL)) },
        { label: 'Priority', icon: 'flag', onClick: () => choose('Change priority', 'priority', Object.entries(PRIORITY_LABEL)) },
        { label: 'Assignee', icon: 'user', onClick: () => choose('Assign to', 'assignee_id', [['', 'Unassigned'], ...state.users.filter((u) => u.active).map((u) => [String(u.id), u.name])]) },
        { label: 'Category', icon: 'tag', onClick: () => choose('Change category', 'category', optionChoices('category').map((o) => [o.value, o.label])) },
        { label: 'Due date', icon: 'calendar', onClick: () => choose('Set due date', 'due_date', [[today, 'Today'], [addDays(today, 1), 'Tomorrow'], [addDays(today, 7), 'In a week'], [addDays(today, 30), 'In a month'], ['', 'No due date']]) },
        optionChoices('department').length ? { label: 'Department', icon: 'building', onClick: () => choose('Change department', 'department', [['', 'None'], ...optionChoices('department').map((o) => [o.label, o.label])]) } : null,
        optionChoices('location').length ? { label: 'Location', icon: 'pin', onClick: () => choose('Change location', 'location', [['', 'None'], ...optionChoices('location').map((o) => [o.label, o.label])]) } : null,
      ]);
    }

    el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'All tasks'), countEl),
        h('div', { class: 'row-gap' }, exportBtn, h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.newTask() }, icon('plus'), 'New task'))),
      h('div', { class: 'toolbar' },
        h('div', { class: 'search' }, icon('search'), search),
        sel('status', 'Filter by status', [['', 'Any status'], ...Object.entries(STATUS_LABEL)]),
        sel('priority', 'Filter by priority', [['', 'Any priority'], ...Object.entries(PRIORITY_LABEL)]),
        sel('category', 'Filter by category', [['', 'Any category'], ...optionChoices('category', filters.category).map((o) => [o.value, o.label])]),
        sel('assignee', 'Filter by assignee', [['', 'Anyone'], ['me', 'Assigned to me'], ['none', 'Unassigned'], ...state.users.filter((u) => u.active).map((u) => [String(u.id), u.name])]),
        sel('due', 'Filter by due date', [['', 'Any due date'], ['overdue', 'Overdue'], ['today', 'Due today'], ['week', 'Next 7 days'], ['none', 'No due date']]),
        sel('sort', 'Sort tasks', [['smart', 'Sort: Smart'], ['due', 'Sort: Due date'], ['priority', 'Sort: Priority'], ['updated', 'Sort: Recently updated'], ['created', 'Sort: Newest'], ['title', 'Sort: A–Z']]),
        moreFilters, idsChip, resetBtn),
      h('div', { class: 'list-head' }, h('label', { class: 'toggle' }, selectAll, 'Select all'), bulkBar),
      listHost);

    function persist() { const { ids, ...rest } = filters; store.set('listFilters', rest); }
    const active = () => FILTER_KEYS.some((k) => filters[k]);

    function draw() {
      for (const id of [...selected.keys()]) if (!tasks.some((t) => t.id === id)) selected.delete(id);
      bulkBar.hidden = selected.size === 0;
      bulkCount.textContent = String(selected.size);
      selectAll.checked = tasks.length > 0 && selected.size === tasks.length;
      selectAll.indeterminate = selected.size > 0 && selected.size < tasks.length;
      selectAll.disabled = !tasks.length;
      const onToggle = (t, on) => { if (on) selected.set(t.id, t); else selected.delete(t.id); draw(); };
      listHost.replaceChildren(tasks.length
        ? h('div', { class: 'card task-list', role: 'list' }, tasks.map((t) => taskRow(t, { onOpen: (x) => ctx.openTask(x.id), select: { checked: selected.has(t.id), onToggle } })))
        : h('div', { class: 'card' }, active()
          ? emptyState({ iconName: 'search', title: 'No tasks match', text: 'Try different filters or clear them.', action: { label: 'Clear filters', icon: 'x', onClick: () => resetBtn.click() } })
          : emptyState({ iconName: 'list', title: 'No tasks yet', text: 'Create your first task, start from a template, or import a spreadsheet.', action: { label: 'Create a task', onClick: () => ctx.newTask() } })));
    }

    let seq = 0;
    async function load() {
      const my = ++seq;
      if (!listHost.firstChild) listHost.append(loading());
      const list = await get(`/tasks?${queryString()}`);
      if (my !== seq) return; // a newer request won
      tasks = list;
      for (const t of tasks) if (selected.has(t.id)) selected.set(t.id, t); // keep the newest version for bulk updates
      resetBtn.hidden = !active();
      countEl.textContent = `${tasks.length} task${tasks.length === 1 ? '' : 's'}${active() ? ' match your filters' : ''}`;
      draw();
    }
    ctx.onTasksChanged(load);
    await load();
  },
};
