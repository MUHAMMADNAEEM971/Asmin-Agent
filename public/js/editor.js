// Task editor drawer: details, checklist, comments, full history with restore.
// Data-loss protection: local draft autosave, unsaved-changes guard, conflict detection.
import { h, icon, clear, avatar, localDateStr, addDays, fmtDateTime, timeAgo, debounce,
  STATUS_LABEL, PRIORITY_LABEL, CATEGORY_LABEL, RECURRENCE_LABEL } from './dom.js';
import { get, post, patch } from './api.js';
import { state, store, emit } from './state.js';
import { toast, toastError, modal, confirmDialog, setFieldError } from './ui.js';
import { moveToTrash, restoreTask } from './actions.js';

const FIELDS = ['title', 'description', 'status', 'priority', 'category', 'due_date', 'assignee_id', 'labels', 'checklist', 'recurrence'];
const EMPTY = { title: '', description: '', status: 'todo', priority: 'medium', category: 'general', due_date: null, assignee_id: null, labels: [], checklist: [], recurrence: 'none' };
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const pick = (t) => Object.fromEntries(FIELDS.map((f) => [f, structuredClone(t[f] ?? EMPTY[f])]));

let current = null; // the open editor instance

export const editorIsDirty = () => !!current?.isDirty();
export const editorIsOpen = () => current !== null;

/** Ask to close; resolves true if closed. */
export async function closeEditor({ force = false } = {}) {
  if (!current) return true;
  if (!force && current.isDirty()) {
    const choice = await unsavedChoice();
    if (choice === 'keep') return false;
    if (choice === 'save') { const ok = await current.save(); if (!ok) return false; }
    if (choice === 'discard') current.discardDraft();
  }
  current?.destroy();
  current = null;
  return true;
}

function unsavedChoice() {
  return new Promise((resolve) => {
    let result = 'keep';
    const m = modal({
      title: 'You have unsaved changes',
      label: 'unsaved',
      body: h('p', { style: 'margin:0' }, 'Do you want to save your changes before closing?'),
      footer: [
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => { result = 'discard'; m.close(); } }, 'Discard changes'),
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => { result = 'keep'; m.close(); } }, 'Keep editing'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { result = 'save'; m.close(); } }, 'Save'),
      ],
      onClose: () => resolve(result),
    });
  });
}

/**
 * Open the editor. id = number | 'new'. onNavigate(id|null) lets the router update the URL.
 */
export async function openEditor(id, { defaults = {}, onNavigate }) {
  if (current && String(current.id) === String(id)) return;
  if (current) { const ok = await closeEditor(); if (!ok) return; }
  current = createEditor(id === 'new' ? null : Number(id), defaults, onNavigate);
  await current.load();
}

function createEditor(id, defaults, onNavigate) {
  const draftKey = `draft:${id ?? 'new'}`;
  const commentKey = `comment:${id}`;
  let baseline = id ? null : pick({ ...EMPTY, ...defaults });
  let values = structuredClone(baseline);
  let task = null;
  let comments = [];
  let history = [];
  let tab = 'details';
  let saving = false;
  let destroyed = false;
  let focusedTitleOnce = false; // only auto-focus the title when the panel first opens

  const overlay = h('div', { class: 'overlay', onclick: () => requestClose() });
  const titleEl = h('div', { class: 'grow muted small' }, id ? `Task #${id}` : 'New task');
  const body = h('div', { class: 'drawer-body' }, h('div', { class: 'spinner', role: 'status', 'aria-label': 'Loading task' }));
  const note = h('span', { class: 'status-note' });
  const foot = h('div', { class: 'drawer-foot' });
  const drawer = h('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': id ? 'Edit task' : 'New task', 'data-testid': 'task-drawer' },
    h('div', { class: 'drawer-head' },
      titleEl,
      h('button', { class: 'btn btn-ghost btn-icon', type: 'button', 'aria-label': 'Close task', 'data-testid': 'close-drawer', onclick: () => requestClose() }, icon('x'))),
    body, foot);
  document.body.append(overlay, drawer);
  document.body.style.overflow = 'hidden';

  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
    if (e.key === 'Escape' && !document.querySelector('.modal')) { e.preventDefault(); requestClose(); }
  };
  document.addEventListener('keydown', onKey);

  function requestClose() { onNavigate(null); }

  const readOnly = () => !!(task && (task.deleted_at || !task.can?.edit));
  const isDirty = () => !!baseline && !readOnly() && FIELDS.some((f) => !same(values[f], baseline[f]));
  const persistDraft = debounce(() => {
    if (destroyed) return;
    if (isDirty()) store.set(draftKey, { values, baseVersion: task?.version ?? 0, savedAt: Date.now() });
    else store.remove(draftKey);
  }, 250);

  function changed() {
    persistDraft();
    renderNote();
  }

  function renderNote() {
    if (readOnly()) { note.className = 'status-note'; note.replaceChildren(icon('lock'), task?.deleted_at ? 'In trash · read only' : 'View only'); return; }
    if (isDirty()) { note.className = 'status-note dirty'; note.replaceChildren(icon('clock'), 'Unsaved changes · draft kept on this device'); }
    else { note.className = 'status-note'; note.replaceChildren(task ? `Saved · ${timeAgo(task.updated_at)}` : ''); }
  }

  async function load() {
    try {
      if (id) {
        const data = await get(`/tasks/${id}`);
        task = data.task; comments = data.comments; history = data.history;
        baseline = pick(task);
        values = structuredClone(baseline);
      }
      render();
      offerDraft();
    } catch (err) {
      toastError(err);
      destroy(); current = null;
      onNavigate(null, { replace: true });
    }
  }

  function offerDraft() {
    const draft = store.get(draftKey);
    if (!draft || readOnly()) return;
    if (FIELDS.every((f) => same(draft.values[f], baseline[f]))) { store.remove(draftKey); return; }
    const stale = task && draft.baseVersion !== task.version;
    const banner = h('div', { class: 'banner banner-accent', 'data-testid': 'draft-banner' },
      icon('history'),
      h('div', { class: 'grow' }, h('b', {}, 'Unsaved changes found'), ` from ${timeAgo(draft.savedAt)}.`,
        stale ? ' The task was updated since then. Check before saving.' : ''),
      h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => { values = { ...values, ...draft.values }; render(); changed(); } }, 'Restore draft'),
      h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { store.remove(draftKey); banner.remove(); } }, 'Discard'));
    body.prepend(banner);
  }

  // ---------- rendering ----------
  function render() {
    clear(body);
    if (task?.deleted_at) {
      body.append(h('div', { class: 'banner banner-accent' }, icon('trash'),
        h('div', { class: 'grow' }, 'This task is in the trash. Restore it to edit.'),
        task.can?.delete ? h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: async () => { if (await restoreTask(task)) await reload(); } }, icon('restore'), 'Restore') : null));
    } else if (task && !task.can?.edit) {
      body.append(h('div', { class: 'banner banner-brand' }, icon('lock'), h('div', { class: 'grow' }, 'You can view this task, but only its creator, assignee or a manager can edit it.')));
    }
    const ro = readOnly();
    const titleInput = h('input', {
      class: 'title-input', name: 'title', value: values.title, placeholder: 'What needs to be done?', maxlength: 200,
      'aria-label': 'Task title', disabled: ro, autocomplete: 'off',
      oninput: (e) => { values.title = e.target.value; setFieldError(e.target, null); changed(); },
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } },
    });
    body.append(h('div', { class: 'field' }, titleInput));
    if (!id && !focusedTitleOnce) {
      focusedTitleOnce = true;
      setTimeout(() => { if (!drawer.contains(document.activeElement) || document.activeElement === drawer) titleInput.focus(); }, 30);
    }

    if (id) {
      const tabs = h('div', { class: 'tabs', role: 'tablist' },
        tabBtn('details', 'Details'), tabBtn('comments', `Comments (${comments.length})`), tabBtn('history', `History (${history.length})`));
      body.append(tabs);
    }
    const panel = h('div', { role: 'tabpanel' });
    body.append(panel);
    if (tab === 'details') renderDetails(panel, ro);
    else if (tab === 'comments') renderComments(panel);
    else renderHistory(panel);
    renderFoot();
    renderNote();
  }

  function tabBtn(key, label) {
    return h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === key), onclick: () => { tab = key; render(); } }, label);
  }

  function select(name, label, options, labels, ro, onChange) {
    const id2 = `f-${name}`;
    return h('div', { class: 'field' },
      h('label', { for: id2 }, label),
      h('select', {
        class: 'select', id: id2, name, disabled: ro,
        onchange: (e) => { const v = e.target.value; values[name] = onChange ? onChange(v) : v; changed(); },
      }, options.map((o) => h('option', { value: o.value ?? o, selected: String(values[name] ?? '') === String(o.value ?? o) }, o.label ?? labels[o]))));
  }

  function renderDetails(panel, ro) {
    const dueInput = h('input', {
      class: 'input', type: 'date', id: 'f-due', name: 'due_date', value: values.due_date ?? '', disabled: ro,
      onchange: (e) => { values.due_date = e.target.value || null; changed(); },
    });
    const setDue = (v) => { values.due_date = v; dueInput.value = v ?? ''; changed(); };
    const nextMonday = addDays(localDateStr(), ((8 - new Date().getDay()) % 7) || 7);
    const activeUsers = state.users.filter((u) => u.active || u.id === values.assignee_id);

    panel.append(h('div', { class: 'form-grid' },
      select('status', 'Status', Object.keys(STATUS_LABEL), STATUS_LABEL, ro),
      select('priority', 'Priority', Object.keys(PRIORITY_LABEL), PRIORITY_LABEL, ro),
      h('div', { class: 'field' },
        h('label', { for: 'f-due' }, 'Due date'), dueInput,
        ro ? null : h('div', { class: 'quick-dates' },
          h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => setDue(localDateStr()) }, 'Today'),
          h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => setDue(addDays(localDateStr(), 1)) }, 'Tomorrow'),
          h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => setDue(nextMonday) }, 'Next week'),
          values.due_date ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => setDue(null) }, 'Clear') : null)),
      h('div', { class: 'field' },
        h('label', { for: 'f-assignee_id' }, 'Assignee'),
        h('select', {
          class: 'select', id: 'f-assignee_id', name: 'assignee_id', disabled: ro,
          onchange: (e) => { values.assignee_id = e.target.value ? Number(e.target.value) : null; changed(); },
        },
        h('option', { value: '', selected: values.assignee_id == null }, 'Unassigned'),
        activeUsers.map((u) => h('option', { value: u.id, selected: values.assignee_id === u.id }, `${u.name}${u.id === state.me.id ? ' (me)' : ''}${u.active ? '' : ' (deactivated)'}`))),
        ro || values.assignee_id === state.me.id ? null
          : h('div', { class: 'quick-dates' }, h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => { values.assignee_id = state.me.id; render(); changed(); } }, 'Assign to me'))),
      select('category', 'Category', Object.keys(CATEGORY_LABEL), CATEGORY_LABEL, ro),
      select('recurrence', 'Repeat', Object.keys(RECURRENCE_LABEL), RECURRENCE_LABEL, ro),
      h('div', { class: 'field full' }, h('label', { for: 'f-labels' }, 'Labels'), labelInput(ro)),
      h('div', { class: 'field full' },
        h('label', { for: 'f-description' }, 'Description'),
        h('textarea', {
          class: 'textarea', id: 'f-description', name: 'description', disabled: ro, maxlength: 5000,
          placeholder: 'Add details, links or instructions…',
          oninput: (e) => { values.description = e.target.value; changed(); },
        }, values.description)),
      h('div', { class: 'field full' }, checklistEditor(ro))));
  }

  function labelInput(ro) {
    const wrap = h('div', { class: 'label-input' });
    const input = h('input', {
      id: 'f-labels', placeholder: values.labels.length ? 'Add label' : 'Type a label and press Enter', disabled: ro, maxlength: 30, autocomplete: 'off',
      onkeydown: (e) => {
        if ((e.key === 'Enter' || e.key === ',') && input.value.trim()) {
          e.preventDefault();
          const v = input.value.trim().toLowerCase().replace(/^#/, '');
          if (!values.labels.includes(v) && values.labels.length < 10) values.labels = [...values.labels, v];
          input.value = '';
          redraw(); changed();
        } else if (e.key === 'Backspace' && !input.value && values.labels.length) {
          values.labels = values.labels.slice(0, -1); redraw(); changed();
        }
      },
    });
    function redraw() {
      wrap.replaceChildren(...values.labels.map((l) => h('span', { class: 'chip chip-brand' }, `#${l}`,
        ro ? null : h('button', { type: 'button', 'aria-label': `Remove label ${l}`, onclick: () => { values.labels = values.labels.filter((x) => x !== l); redraw(); changed(); } }, icon('x')))), input);
      input.focus();
    }
    wrap.replaceChildren(...values.labels.map((l) => h('span', { class: 'chip chip-brand' }, `#${l}`,
      ro ? null : h('button', { type: 'button', 'aria-label': `Remove label ${l}`, onclick: () => { values.labels = values.labels.filter((x) => x !== l); redraw(); changed(); } }, icon('x')))), input);
    return wrap;
  }

  function checklistEditor(ro) {
    const wrap = h('div', { 'data-testid': 'checklist' });
    const draw = () => {
      const done = values.checklist.filter((c) => c.done).length;
      const total = values.checklist.length;
      const addInput = h('input', {
        class: 'input', placeholder: 'Add a checklist item and press Enter', maxlength: 200, 'aria-label': 'New checklist item', autocomplete: 'off',
        onkeydown: (e) => {
          if (e.key === 'Enter' && addInput.value.trim()) {
            e.preventDefault();
            values.checklist = [...values.checklist, { id: crypto.randomUUID(), text: addInput.value.trim(), done: false }];
            draw(); changed();
            wrap.querySelector('input[aria-label="New checklist item"]')?.focus();
          }
        },
      });
      wrap.replaceChildren(
        h('div', { class: 'section-title' }, h('span', { class: 'label' }, 'Checklist'), total ? h('span', { class: 'muted small' }, `${done}/${total} done`) : null),
        total ? h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': done, 'aria-valuemax': total, 'aria-label': 'Checklist progress' }, h('span', { style: `width:${(done / total) * 100}%` })) : null,
        h('div', { class: 'checklist' }, values.checklist.map((c, i) => h('label', { class: `check-item${c.done ? ' done' : ''}` },
          h('input', {
            type: 'checkbox', class: 'checkbox', checked: c.done, disabled: ro,
            onchange: (e) => { values.checklist = values.checklist.map((x, j) => (j === i ? { ...x, done: e.target.checked } : x)); draw(); changed(); },
          }),
          h('span', {}, c.text),
          ro ? null : h('button', {
            class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': `Remove "${c.text}"`,
            onclick: (e) => { e.preventDefault(); values.checklist = values.checklist.filter((_, j) => j !== i); draw(); changed(); },
          }, icon('x'))))),
        ro ? null : addInput);
    };
    draw();
    return wrap;
  }

  function renderComments(panel) {
    const list = h('div', { 'data-testid': 'comments' },
      comments.length ? comments.map((c) => h('div', { class: 'comment' },
        avatar(state.usersById[c.user_id] ?? { name: c.user_name }),
        h('div', {}, h('div', { class: 'small' }, h('b', {}, c.user_name ?? 'Unknown'), h('span', { class: 'muted' }, ` · ${timeAgo(c.created_at)}`)),
          h('div', { class: 'body' }, c.body))))
        : h('p', { class: 'muted' }, 'No comments yet. Use comments to share updates with your team.'));
    panel.append(list);
    if (task.deleted_at) return;
    const ta = h('textarea', {
      class: 'textarea', name: 'comment', placeholder: 'Write a comment…', maxlength: 2000, 'aria-label': 'Write a comment',
      oninput: () => store.set(commentKey, ta.value),
    }, store.get(commentKey, ''));
    const btn = h('button', {
      class: 'btn btn-primary', type: 'button',
      onclick: async () => {
        const text = ta.value.trim();
        if (!text) { setFieldError(ta, 'Comment cannot be empty.'); return; }
        btn.disabled = true;
        try {
          const c = await post(`/tasks/${id}/comments`, { body: text });
          comments.push(c);
          store.remove(commentKey);
          render();
          toast('Comment added', { type: 'success' });
        } catch (err) { toastError(err); btn.disabled = false; }
      },
    }, icon('comment'), 'Post comment');
    panel.append(h('div', { class: 'field', style: 'margin-top:12px' }, ta), h('div', { style: 'margin-top:8px;display:flex;justify-content:flex-end' }, btn));
  }

  function describe(hst) {
    const fmt = (k, v) => {
      if (v === null || v === undefined || v === '') return '—';
      if (k === 'status') return STATUS_LABEL[v];
      if (k === 'priority') return PRIORITY_LABEL[v];
      if (k === 'category') return CATEGORY_LABEL[v];
      if (k === 'recurrence') return RECURRENCE_LABEL[v];
      if (k === 'assignee_id') return state.usersById[v]?.name ?? `User ${v}`;
      if (k === 'labels') return v.length ? v.map((l) => `#${l}`).join(' ') : '—';
      if (k === 'checklist') return `${v.filter((c) => c.done).length}/${v.length} done`;
      if (k === 'description') return v.length > 60 ? `${v.slice(0, 60)}…` : v;
      return String(v);
    };
    const NAMES = { title: 'Title', description: 'Description', status: 'Status', priority: 'Priority', category: 'Category', due_date: 'Due date', assignee_id: 'Assignee', labels: 'Labels', checklist: 'Checklist', recurrence: 'Repeat' };
    const verbs = { created: 'created this task', updated: 'made changes', reverted: 'restored an earlier version', deleted: 'moved it to trash', restored: 'restored it from trash', recurred: 'created it as the next repeat' };
    const diffs = (hst.action === 'updated' || hst.action === 'reverted')
      ? Object.entries(hst.changes).map(([k, [a, b]]) => h('div', { class: 'diff' }, `${NAMES[k] ?? k}: `, h('del', {}, fmt(k, a)), ' → ', h('ins', {}, fmt(k, b))))
      : [];
    return { verb: verbs[hst.action] ?? hst.action, diffs };
  }

  function renderHistory(panel) {
    panel.append(h('p', { class: 'muted small', style: 'margin-top:0' }, 'Every change is recorded and can never be deleted. Use "Restore" to undo a change.'));
    panel.append(h('ul', { class: 'timeline', 'data-testid': 'history' }, history.map((hst) => {
      const { verb, diffs } = describe(hst);
      const canRevert = ['updated', 'reverted'].includes(hst.action) && !readOnly();
      return h('li', {},
        avatar(state.usersById[hst.user_id] ?? { name: hst.user_name ?? '?' }),
        h('div', {},
          h('div', { class: 'what' }, h('b', {}, hst.user_name ?? 'System'), ` ${verb}`, h('span', { class: 'muted small' }, ` · ${fmtDateTime(hst.created_at)}`)),
          diffs,
          canRevert ? h('button', {
            class: 'btn btn-sm btn-outline', type: 'button', style: 'margin-top:6px',
            onclick: async () => {
              if (isDirty()) { toast('Save or discard your current changes first.', { type: 'error' }); return; }
              const ok = await confirmDialog({ title: 'Restore earlier version?', message: 'The fields changed here will go back to their earlier values. This is also recorded in history.', confirmLabel: 'Restore' });
              if (!ok) return;
              try {
                await post(`/tasks/${id}/revert`, { historyId: hst.id });
                toast('Earlier version restored', { type: 'success' });
                emit('tasks-changed');
                await reload();
              } catch (err) { toastError(err); }
            },
          }, icon('restore'), 'Restore this version') : null));
    })));
  }

  function renderFoot() {
    clear(foot);
    foot.append(note);
    if (!id) {
      foot.append(
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => requestClose() }, 'Cancel'),
        h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'save-task', onclick: () => save() }, icon('plus'), 'Create task'));
      return;
    }
    if (task.can?.delete && !task.deleted_at) {
      foot.append(h('button', {
        class: 'btn btn-ghost', type: 'button', 'data-testid': 'delete-task',
        onclick: async () => {
          if (isDirty()) discardDraft();
          if (await moveToTrash(task)) { destroy(); current = null; onNavigate(null); }
        },
      }, icon('trash'), h('span', {}, 'Delete')));
    }
    if (!readOnly()) foot.append(h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'save-task', onclick: () => save() }, icon('check'), 'Save'));
  }

  async function reload() {
    const data = await get(`/tasks/${id}`);
    task = data.task; comments = data.comments; history = data.history;
    baseline = pick(task);
    values = structuredClone(baseline);
    store.remove(draftKey);
    render();
  }

  // ---------- saving ----------
  async function save({ overrideVersion } = {}) {
    if (saving || readOnly()) return false;
    const titleInput = body.querySelector('input[name="title"]');
    if (!values.title.trim()) {
      tab = 'details';
      if (titleInput) setFieldError(titleInput, 'Please enter a title.');
      titleInput?.focus();
      return false;
    }
    if (id && !isDirty()) { toast('No changes to save'); return true; }
    saving = true;
    foot.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      if (!id) {
        const created = await post('/tasks', values);
        store.remove(draftKey);
        emit('tasks-changed');
        toast(`Task created`, { type: 'success' });
        destroy(); current = null;
        onNavigate(created.id, { replace: true });
        return true;
      }
      const changes = Object.fromEntries(FIELDS.filter((f) => !same(values[f], baseline[f])).map((f) => [f, values[f]]));
      const before = Object.fromEntries(Object.keys(changes).map((f) => [f, baseline[f]]));
      const res = await patch(`/tasks/${id}`, { ...changes, version: overrideVersion ?? task.version });
      task = res.task;
      baseline = pick(task);
      values = structuredClone(baseline);
      store.remove(draftKey);
      emit('tasks-changed');
      const fresh = await get(`/tasks/${id}`);
      comments = fresh.comments; history = fresh.history;
      render();
      toast('Changes saved', {
        type: 'success',
        action: {
          label: 'Undo', icon: 'undo',
          fn: async () => {
            try {
              const r = await patch(`/tasks/${id}`, { ...before, version: task.version });
              if (current && !destroyed) { task = r.task; await reload(); }
              emit('tasks-changed');
              toast('Change undone');
            } catch (e) { toastError(e); }
          },
        },
      });
      if (res.spawnedId) toast('Repeating task: the next one has been created.', { type: 'success' });
      return true;
    } catch (err) {
      if (err.status === 409 && err.data?.conflict) return handleConflict(err.data.current);
      if (err.status === 400 && err.data?.field) {
        tab = 'details'; render();
        const input = body.querySelector(`[name="${err.data.field}"]`);
        if (input) { setFieldError(input, err.message); input.focus(); }
        else toastError(err);
      } else toastError(err);
      return false;
    } finally {
      saving = false;
      if (!destroyed) renderFoot();
    }
  }

  function handleConflict(serverTask) {
    return new Promise((resolve) => {
      let choice = null;
      const m = modal({
        title: 'This task was changed by someone else',
        label: 'conflict',
        body: [
          h('p', { style: 'margin:0' }, 'While you were editing, another person saved changes to this task. Your changes are still here and have not been lost.'),
          h('p', { class: 'muted small', style: 'margin:0' }, 'Choose "Keep mine" to save your edits on top of theirs (only the fields you changed), or "Use theirs" to load their version. Your draft stays on this device until you decide.'),
        ],
        footer: [
          h('button', { class: 'btn btn-outline', type: 'button', onclick: () => { choice = 'theirs'; m.close(); } }, 'Use theirs'),
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { choice = 'mine'; m.close(); } }, 'Keep mine'),
        ],
        onClose: async () => {
          if (choice === 'mine') resolve(await save({ overrideVersion: serverTask.version }));
          else if (choice === 'theirs') { await reload(); toast('Loaded the latest version'); resolve(false); }
          else resolve(false);
        },
      });
    });
  }

  function discardDraft() { store.remove(draftKey); if (baseline) values = structuredClone(baseline); }

  function destroy() {
    destroyed = true;
    document.removeEventListener('keydown', onKey);
    overlay.remove(); drawer.remove();
    document.body.style.overflow = '';
  }

  return { id, load, save, isDirty, discardDraft, destroy };
}
