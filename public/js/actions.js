// Shared task actions. Every destructive or quick action offers Undo.
import { patch, del, post } from './api.js';
import { emit } from './state.js';
import { toast, toastError } from './ui.js';
import { STATUS_LABEL } from './dom.js';

function handleConflict(err) {
  if (err.status === 409 && err.data?.conflict) {
    toast('Someone else just changed this task. Showing the latest version.', { type: 'error' });
    emit('tasks-changed');
    return true;
  }
  return false;
}

export async function setStatus(task, status) {
  if (task.status === status) return task;
  try {
    const res = await patch(`/tasks/${task.id}`, { version: task.version, status });
    emit('tasks-changed');
    toast(`"${truncate(task.title)}" moved to ${STATUS_LABEL[status]}`, {
      type: 'success',
      action: {
        label: 'Undo', icon: 'undo',
        fn: async () => {
          try {
            await patch(`/tasks/${task.id}`, { version: res.task.version, status: task.status });
            emit('tasks-changed');
            toast('Change undone');
          } catch (e) { if (!handleConflict(e)) toastError(e); }
        },
      },
    });
    if (res.spawnedId) toast('Repeating task: the next one has been created.', { type: 'success' });
    return res.task;
  } catch (err) {
    if (!handleConflict(err)) toastError(err);
    return null;
  }
}

export async function moveToTrash(task) {
  try {
    await del(`/tasks/${task.id}`);
    emit('tasks-changed');
    toast(`Moved "${truncate(task.title)}" to trash`, {
      action: { label: 'Undo', icon: 'undo', fn: () => restoreTask(task, { quiet: false }) },
    });
    return true;
  } catch (err) { toastError(err); return false; }
}

export async function restoreTask(task, { quiet = false } = {}) {
  try {
    await post(`/tasks/${task.id}/restore`);
    emit('tasks-changed');
    if (!quiet) toast(`Restored "${truncate(task.title)}"`, { type: 'success' });
    return true;
  } catch (err) { toastError(err); return false; }
}

export const truncate = (s, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
