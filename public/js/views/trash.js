import { h, icon, timeAgo } from '../dom.js';
import { get, del } from '../api.js';
import { state, isAdmin, emit } from '../state.js';
import { confirmDialog, toast, toastError } from '../ui.js';
import { restoreTask } from '../actions.js';
import { emptyState, loading } from '../components.js';

export default {
  title: 'Trash',
  async render(el, ctx) {
    el.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Trash'),
      h('div', { class: 'muted small' }, 'Deleted tasks stay here until an admin removes them forever. Their history is always kept.'))));
    const host = h('div', {}, loading());
    el.append(host);

    async function load() {
      const tasks = await get('/tasks?deleted=1&sort=deleted');
      host.replaceChildren(tasks.length
        ? h('div', { class: 'card task-list', role: 'list', 'data-testid': 'trash-list' }, tasks.map((t) => h('div', { class: 'task-row', role: 'listitem', style: 'cursor:default', 'data-task-id': t.id },
          h('span', { class: 'avatar' }, icon('trash')),
          h('div', { class: 't-main' },
            h('div', { class: 't-title' }, t.title),
            h('div', { class: 't-meta' }, `Deleted ${timeAgo(t.deleted_at)}${state.usersById[t.deleted_by] ? ` by ${state.usersById[t.deleted_by].name}` : ''}`)),
          h('div', { class: 't-side' },
            h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => ctx.openTask(t.id) }, 'View'),
            t.can.delete ? h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => restoreTask(t) }, icon('restore'), 'Restore') : null,
            isAdmin() ? h('button', {
              class: 'btn btn-sm btn-outline', type: 'button',
              onclick: async () => {
                const ok = await confirmDialog({
                  title: 'Delete forever?', danger: true, confirmLabel: 'Delete forever', requireText: t.title,
                  message: 'This removes the task from the app. A snapshot stays in the audit history, but the task cannot be restored here.',
                });
                if (!ok) return;
                try {
                  await del(`/tasks/${t.id}/permanent`, { confirmTitle: t.title });
                  emit('tasks-changed');
                  toast('Task deleted forever');
                } catch (err) { toastError(err); }
              },
            }, 'Delete forever') : null))))
        : h('div', { class: 'card' }, emptyState({ iconName: 'trash', title: 'Trash is empty', text: 'Deleted tasks will appear here so you can restore them.' })));
    }
    ctx.onTasksChanged(load);
    await load();
  },
};
