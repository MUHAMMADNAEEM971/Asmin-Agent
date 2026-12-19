import { h, icon, avatar, prioBadge, STATUS_LABEL } from '../dom.js';
import { get } from '../api.js';
import { state } from '../state.js';
import { metaBits, taskMenu, loading } from '../components.js';
import { setStatus } from '../actions.js';

const DOT = { todo: 'var(--text-3)', in_progress: 'var(--brand)', review: 'var(--accent)', done: 'var(--brand-strong)' };

export default {
  title: 'Board',
  async render(el, ctx) {
    const host = h('div', {});
    el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'Board'), h('div', { class: 'muted small' }, 'Drag cards between columns, or use the ⋯ button to move them.')),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.newTask() }, icon('plus'), 'New task')),
      host);
    host.append(loading());

    let tasks = [];
    async function load() {
      tasks = await get('/tasks?sort=smart');
      draw();
    }

    function draw() {
      const board = h('div', { class: 'board', 'data-testid': 'board' });
      for (const status of Object.keys(STATUS_LABEL)) {
        const items = tasks.filter((t) => t.status === status);
        const col = h('section', { class: 'column', 'data-status': status, 'aria-label': `${STATUS_LABEL[status]} column` },
          h('div', { class: 'column-head' },
            h('span', {}, h('span', { class: 'dot', style: `background:${DOT[status]}` }), STATUS_LABEL[status]),
            h('span', { class: 'chip' }, String(items.length))),
          items.map(card),
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => ctx.newTask({ status }) }, icon('plus'), 'Add task'));
        col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('drop-target'); });
        col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('drop-target'); });
        col.addEventListener('drop', async (e) => {
          e.preventDefault();
          col.classList.remove('drop-target');
          const id = Number(e.dataTransfer.getData('text/plain'));
          const t = tasks.find((x) => x.id === id);
          if (t && t.status !== status) {
            const prev = t.status;
            t.status = status; draw(); // optimistic; setStatus refreshes from the server
            const ok = await setStatus({ ...t, status: prev }, status);
            if (!ok) await load();
          }
        });
        board.append(col);
      }
      host.replaceChildren(board);
    }

    function card(t) {
      const c = h('article', {
        class: 'board-card', draggable: t.can.edit ? 'true' : 'false', tabindex: '0', 'data-task-id': t.id, 'data-testid': 'board-card',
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
      h('div', { class: 'row' }, h('div', { class: 't-meta' }, metaBits(t)), avatar(state.usersById[t.assignee_id])));
      return c;
    }

    ctx.onTasksChanged(load);
    await load();
  },
};
