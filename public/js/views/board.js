// Board (Kanban): every card is a task, every column is a stage. Drag a card to another column to change it.
// Group by status, priority, assignee or category; dragging between groups changes that field (with Undo).
import { h, icon, avatar, prioBadge, catLabel, STATUS_LABEL, PRIORITY_LABEL } from '../dom.js';
import { get } from '../api.js';
import { state, store } from '../state.js';
import { metaBits, taskMenu, loading } from '../components.js';
import { setStatus, updateFields } from '../actions.js';

const GROUPS = {
  status: { label: 'Status', field: 'status' },
  priority: { label: 'Priority', field: 'priority' },
  assignee: { label: 'Assignee', field: 'assignee_id' },
  category: { label: 'Category', field: 'category' },
};
const WIP_LIMIT = 8; // a soft warning: too many cards "in progress" means work is stuck

export default {
  title: 'Board',
  async render(el, ctx) {
    const prefs = { group: 'status', mine: false, hideDone: false, ...store.get('boardPrefs', {}) };
    if (!GROUPS[prefs.group]) prefs.group = 'status';
    const save = () => store.set('boardPrefs', prefs);
    const host = h('div', {});

    const explainer = h('details', { class: 'card card-pad explainer', open: !store.get('boardExplained', false), 'data-testid': 'board-explainer' },
      h('summary', {}, icon('info'), h('b', {}, 'What is the Board?')),
      h('div', { class: 'explainer-body' },
        h('p', {}, 'A board (also called Kanban) shows your tasks as cards in columns, so the whole team can see at a glance what is waiting, what is being worked on and what is finished.'),
        h('ol', {},
          h('li', {}, h('b', {}, 'Columns are stages. '), 'To do → In progress → Review → Done. Each card sits in the column that matches its status.'),
          h('li', {}, h('b', {}, 'Drag to update. '), 'Drag a card to another column and the task is saved with the new value. A toast lets you undo it. On phones, use the ⋯ button on a card.'),
          h('li', {}, h('b', {}, 'Group differently. '), 'Use "Group by" to see columns by priority, by person (who is overloaded?) or by category. Dragging then changes that field.'),
          h('li', {}, h('b', {}, 'Watch the limits. '), `A column with more than ${WIP_LIMIT} open cards gets a green line on top: finish work before starting more.`)),
        h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => { explainer.open = false; store.set('boardExplained', true); } }, 'Got it')));
    explainer.addEventListener('toggle', () => { if (!explainer.open) store.set('boardExplained', true); });

    const groupSel = h('select', { class: 'select', 'aria-label': 'Group by', 'data-testid': 'board-group', onchange: (e) => { prefs.group = e.target.value; save(); draw(); } },
      Object.entries(GROUPS).map(([k, g]) => h('option', { value: k, selected: prefs.group === k }, `Group by ${g.label.toLowerCase()}`)));
    const searchInput = h('input', { class: 'input', type: 'search', placeholder: 'Filter cards…', 'aria-label': 'Filter cards', oninput: () => draw() });

    el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'Board'), h('div', { class: 'muted small' }, 'Drag cards between columns, or use the ⋯ button to move them.')),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.newTask() }, icon('plus'), 'New task')),
      explainer,
      h('div', { class: 'cal-filters board-tools' }, groupSel, searchInput,
        h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: prefs.mine, onchange: (e) => { prefs.mine = e.target.checked; save(); draw(); } }), 'Only mine'),
        h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: prefs.hideDone, onchange: (e) => { prefs.hideDone = e.target.checked; save(); draw(); } }), 'Hide done')),
      host);
    host.append(loading());

    let tasks = [];
    async function load() {
      tasks = await get('/tasks?sort=smart&limit=1000');
      draw();
    }

    function columns() {
      switch (prefs.group) {
        case 'priority': return ['urgent', 'high', 'medium', 'low'].map((v) => ({ value: v, label: PRIORITY_LABEL[v], dot: `p-${v}` }));
        case 'assignee': return [{ value: null, label: 'Unassigned', dot: 'p-none' },
          ...state.users.filter((u) => u.active || tasks.some((t) => t.assignee_id === u.id)).map((u) => ({ value: u.id, label: u.name, user: u }))];
        case 'category': {
          const vals = new Set([...state.options.category.filter((c) => !c.archived).map((c) => c.value), ...tasks.map((t) => t.category)]);
          return [...vals].map((v) => ({ value: v, label: catLabel(v), dot: 'p-cat' }));
        }
        default: return Object.keys(STATUS_LABEL).map((v) => ({ value: v, label: STATUS_LABEL[v], dot: `s-${v}` }));
      }
    }

    function draw() {
      const { field } = GROUPS[prefs.group];
      const q = searchInput.value.trim().toLowerCase();
      const list = tasks.filter((t) => (!prefs.mine || t.assignee_id === state.me.id) && (!prefs.hideDone || t.status !== 'done')
        && (!q || t.title.toLowerCase().includes(q) || (t.labels ?? []).some((l) => l.includes(q))));
      const board = h('div', { class: 'board', 'data-testid': 'board', 'data-group': prefs.group });
      for (const colDef of columns()) {
        const items = list.filter((t) => (t[field] ?? null) === colDef.value);
        const open = items.filter((t) => t.status !== 'done').length;
        const over = open > WIP_LIMIT && !(prefs.group === 'status' && colDef.value === 'done');
        const col = h('section', {
          class: `column${over ? ' over-wip' : ''}`, 'data-status': prefs.group === 'status' ? colDef.value : undefined,
          'data-value': String(colDef.value), 'aria-label': `${colDef.label} column, ${items.length} cards`,
        },
        h('div', { class: 'column-head' },
          h('span', { class: 'column-name' }, colDef.user ? avatar(colDef.user) : h('span', { class: `dot ${colDef.dot}` }), colDef.label),
          h('span', { class: `chip${over ? ' chip-accent' : ''}`, title: over ? `More than ${WIP_LIMIT} open cards` : '' }, String(items.length))),
        items.map(card),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => ctx.newTask({ [field]: colDef.value }) }, icon('plus'), 'Add task'));
        col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drop-target'); });
        col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('drop-target'); });
        col.addEventListener('drop', async (e) => {
          e.preventDefault();
          col.classList.remove('drop-target');
          const id = Number(e.dataTransfer.getData('text/plain'));
          const t = tasks.find((x) => x.id === id);
          if (!t || (t[field] ?? null) === colDef.value) return;
          if (field === 'status') {
            const prev = t.status;
            t.status = colDef.value; draw(); // optimistic; setStatus refreshes from the server
            const ok = await setStatus({ ...t, status: prev }, colDef.value);
            if (!ok) await load();
          } else {
            await updateFields(t, { [field]: colDef.value }, `"${t.title.slice(0, 40)}" → ${colDef.label}`);
          }
        });
        board.append(col);
      }
      host.replaceChildren(board);
    }

    function card(t) {
      const c = h('article', {
        class: `board-card${t.waiting ? ' is-waiting' : ''}`, draggable: t.can.edit ? 'true' : 'false', tabindex: '0', 'data-task-id': t.id, 'data-testid': 'board-card',
        'aria-label': t.title,
        onclick: () => ctx.openTask(t.id),
        onkeydown: (e) => { if (e.key === 'Enter' && e.target === c) ctx.openTask(t.id); },
        ondragstart: (e) => { e.dataTransfer.setData('text/plain', String(t.id)); e.dataTransfer.effectAllowed = 'move'; c.classList.add('dragging'); },
        ondragend: () => c.classList.remove('dragging'),
      },
      h('div', { class: 'row' }, prioBadge(t.priority),
        h('button', {
          class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': `Move or edit "${t.title}"`,
          onclick: (e) => { e.stopPropagation(); taskMenu(e.currentTarget, t, (x) => ctx.openTask(x.id)); },
        }, icon('more'))),
      h('div', { class: 't-title' }, t.title),
      prefs.group !== 'status' ? h('span', { class: `chip chip-status s-${t.status}` }, STATUS_LABEL[t.status]) : null,
      h('div', { class: 'row' }, h('div', { class: 't-meta' }, metaBits(t)), avatar(state.usersById[t.assignee_id])));
      return c;
    }

    ctx.onTasksChanged(load);
    await load();
  },
};
