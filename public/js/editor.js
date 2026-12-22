// Task editor drawer: details, checklist, comments, full history with restore.
// Data-loss protection: local draft autosave, unsaved-changes guard, conflict detection.
import { h, icon, clear, avatar, localDateStr, addDays, fmtDateTime, timeAgo, debounce, fmtMinutes, fmtTime,
  STATUS_LABEL, PRIORITY_LABEL, CATEGORY_LABEL, RECURRENCE_LABEL, REMINDER_LABEL, ESTIMATES, catLabel } from './dom.js';
import { get, post, patch } from './api.js';
import { state, store, emit, setOptions, optionChoices } from './state.js';
import { toast, toastError, modal, confirmDialog, setFieldError, popupMenu, field } from './ui.js';
import { moveToTrash, restoreTask, duplicateTask } from './actions.js';
import { renderFiles } from './attachments.js';
import { slaText } from './components.js';

const FIELDS = ['title', 'description', 'status', 'priority', 'category', 'start_date', 'due_date', 'due_time', 'assignee_id', 'labels', 'checklist',
  'recurrence', 'reminder', 'estimate_minutes', 'spent_minutes', 'department', 'location', 'blocked_by', 'sla_start_minutes', 'sla_done_minutes'];
// Time limits count real hours from when the task is created (not 8-hour work days).
const SLA_CHOICES = [[60, '1 hour'], [240, '4 hours'], [480, '8 hours'], [1440, '1 day'], [2880, '2 days'], [4320, '3 days'], [10080, '1 week'], [20160, '2 weeks'], [43200, '30 days']];
const slaLabel = (m) => SLA_CHOICES.find(([v]) => v === m)?.[1] ?? (m % 1440 === 0 ? `${m / 1440} days` : m % 60 === 0 ? `${m / 60} hours` : `${m} minutes`);
const EMPTY = {
  title: '', description: '', status: 'todo', priority: 'medium', category: 'general', start_date: null, due_date: null, due_time: null,
  assignee_id: null, labels: [], checklist: [], recurrence: 'none', reminder: 'none', estimate_minutes: null, spent_minutes: 0,
  department: '', location: '', blocked_by: null, sla_start_minutes: null, sla_done_minutes: null,
};

/** "2h 30m", "90m", "1.5h", "1d" (8h), "45" (minutes) -> minutes, or null. */
export function parseDuration(text) {
  const s = String(text ?? '').trim().toLowerCase();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  const hm = /^(\d{1,3}):(\d{2})$/.exec(s);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  let total = 0;
  let found = false;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*(w|d|h|m)[a-z]*/g)) {
    found = true;
    const n = Number(m[1]);
    total += m[2] === 'w' ? n * 2400 : m[2] === 'd' ? n * 480 : m[2] === 'h' ? n * 60 : n;
  }
  return found ? Math.round(total) : null;
}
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

function saveAsTemplate(task) {
  const name = h('input', { class: 'input', name: 'name', value: task.title.slice(0, 80), maxlength: 80, autofocus: true });
  const subject = h('input', { class: 'input', name: 'subjectLabel', maxlength: 60, placeholder: 'e.g. Employee name (leave empty if not needed)' });
  const days = h('input', { class: 'input', name: 'dueInDays', type: 'number', min: 0, max: 365, placeholder: 'e.g. 5' });
  if (task.due_date) {
    const diff = Math.round((new Date(`${task.due_date}T00:00:00`) - new Date(`${(task.start_date || localDateStr(new Date(task.created_at)))}T00:00:00`)) / 86400000);
    if (diff >= 0 && diff <= 365) days.value = String(diff);
  }
  const btn = h('button', {
    class: 'btn btn-primary', type: 'button',
    onclick: async () => {
      [name, subject, days].forEach((i) => setFieldError(i, null));
      btn.disabled = true;
      try {
        const t = await post('/templates', {
          name: name.value, titlePrefix: name.value, subjectLabel: subject.value.trim() || null, dueInDays: days.value === '' ? null : Number(days.value),
          description: task.description, category: task.category, priority: task.priority, recurrence: task.recurrence, reminder: task.reminder,
          labels: task.labels, checklist: task.checklist.map((c) => c.text), estimate_minutes: task.estimate_minutes, department: task.department,
        });
        m.close();
        toast(`Template "${t.name}" saved. Find it under Templates → Your templates.`, { type: 'success' });
      } catch (err) {
        btn.disabled = false;
        const target = { name, subjectLabel: subject, dueInDays: days }[err.data?.field];
        if (target) setFieldError(target, err.message); else toastError(err);
      }
    },
  }, 'Save template');
  const m = modal({
    title: 'Save as template', label: 'save-template',
    body: [
      h('p', { class: 'muted small', style: 'margin:0' }, 'Reuse this task\'s checklist, priority, category and settings with one click later.'),
      field('Template name', name),
      field('Ask for (optional)', subject, h('div', { class: 'field-hint' }, 'When used, the answer is added to the title, e.g. "Onboard: Sara Khan".')),
      field('Due after (days)', days),
    ],
    footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), btn],
  });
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
  let files = [];
  let approvals = [];
  let tab = 'details';
  let saving = false;
  let destroyed = false;
  let focusedTitleOnce = false; // only auto-focus the title when the panel first opens
  const dependencyCache = new Map();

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
        task = data.task; comments = data.comments; history = data.history; files = data.attachments ?? []; approvals = data.approvals ?? [];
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
        tabBtn('details', 'Details'), tabBtn('comments', `Comments (${comments.length})`), tabBtn('files', `Files (${files.length})`), tabBtn('history', `History (${history.length})`));
      body.append(tabs);
      requestAnimationFrame(() => tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    }
    const panel = h('div', { role: 'tabpanel' });
    body.append(panel);
    if (tab === 'details') renderDetails(panel, ro);
    else if (tab === 'comments') renderComments(panel);
    else if (tab === 'files') {
      renderFiles(panel, {
        taskId: id, attachments: files, canAdd: !readOnly(),
        onChange: async (list) => {
          files = list;
          const tabEl = body.querySelector('[role="tab"][aria-selected="true"]');
          if (tabEl) tabEl.textContent = `Files (${files.length})`;
          try { const fresh = await get(`/tasks/${id}`); history = fresh.history; } catch { /* history refreshes on next open */ }
          const histTab = [...body.querySelectorAll('[role="tab"]')].find((b) => b.textContent.startsWith('History'));
          if (histTab) histTab.textContent = `History (${history.length})`;
        },
      });
    } else renderHistory(panel);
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
    const ap = approvalCard();
    if (ap) panel.append(ap);
    const dueInput = h('input', {
      class: 'input', type: 'date', id: 'f-due', name: 'due_date', value: values.due_date ?? '', disabled: ro,
      onchange: (e) => { values.due_date = e.target.value || null; if (!values.due_date) values.due_time = null; changed(); refreshSchedule(); },
    });
    const setDue = (v) => { values.due_date = v; dueInput.value = v ?? ''; if (!v) values.due_time = null; changed(); refreshSchedule(); };
    const nextMonday = addDays(localDateStr(), ((8 - new Date().getDay()) % 7) || 7);
    const activeUsers = state.users.filter((u) => u.active || u.id === values.assignee_id);
    const scheduleHost = h('div', { class: 'form-grid full' });

    function refreshSchedule() {
      const noDue = !values.due_date;
      scheduleHost.replaceChildren(
        h('div', { class: 'field' }, h('label', { for: 'f-due_time' }, 'Due time'),
          h('input', {
            class: 'input', type: 'time', id: 'f-due_time', name: 'due_time', value: values.due_time ?? '', disabled: ro || noDue, step: 300,
            onchange: (e) => { values.due_time = e.target.value || null; changed(); },
          }),
          noDue ? h('div', { class: 'field-hint' }, 'Set a due date first.') : null),
        h('div', { class: 'field' }, h('label', { for: 'f-start' }, 'Start date'),
          h('input', {
            class: 'input', type: 'date', id: 'f-start', name: 'start_date', value: values.start_date ?? '', disabled: ro, max: values.due_date ?? undefined,
            onchange: (e) => { values.start_date = e.target.value || null; setFieldError(e.target, null); changed(); },
          })),
        select('recurrence', 'Repeat', Object.keys(RECURRENCE_LABEL), RECURRENCE_LABEL, ro),
        h('div', { class: 'field' }, h('label', { for: 'f-reminder' }, 'Reminder'),
          h('select', {
            class: 'select', id: 'f-reminder', name: 'reminder', disabled: ro || noDue,
            onchange: (e) => { values.reminder = e.target.value; changed(); },
          }, Object.entries(REMINDER_LABEL).map(([v, l]) => h('option', { value: v, selected: values.reminder === v }, l))),
          h('div', { class: 'field-hint' }, noDue ? 'Reminders need a due date.' : 'Shown in the bell for the assignee.')));
    }
    refreshSchedule();

    panel.append(h('div', { class: 'form-grid' },
      select('status', 'Status', Object.keys(STATUS_LABEL), STATUS_LABEL, ro),
      select('priority', 'Priority', Object.keys(PRIORITY_LABEL), PRIORITY_LABEL, ro),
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
      optionSelect('category', 'Category', ro),
      h('div', { class: 'section-title full form-section' }, h('span', { class: 'label' }, icon('calendar'), 'Schedule')),
      h('div', { class: 'field full' },
        h('label', { for: 'f-due' }, 'Due date'), dueInput,
        ro ? null : h('div', { class: 'quick-dates' },
          h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => setDue(localDateStr()) }, 'Today'),
          h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => setDue(addDays(localDateStr(), 1)) }, 'Tomorrow'),
          h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => setDue(nextMonday) }, 'Next week'),
          h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => setDue(addDays(localDateStr(), 30)) }, 'In a month'),
          values.due_date ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => setDue(null) }, 'Clear') : null)),
      scheduleHost,
      h('div', { class: 'section-title full form-section' }, h('span', { class: 'label' }, icon('building'), 'Where & effort')),
      optionSelect('department', 'Department', ro),
      optionSelect('location', 'Location', ro),
      durationSelect('estimate_minutes', 'Estimate', ro),
      timeSpentField(ro),
      dependencyField(ro),
      h('div', { class: 'section-title full form-section' }, h('span', { class: 'label' }, icon('clock'), 'Time limits')),
      slaSelect('sla_start_minutes', 'Start within', ro),
      slaSelect('sla_done_minutes', 'Finish within', ro),
      slaStatus(),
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

  // Dropdown from an admin-managed list, with "Add new…" for a custom value (saved for everyone to reuse).
  function optionSelect(name, label, ro) {
    const kind = name;
    const wrap = h('div', { class: 'field' });
    const draw = () => {
      const choices = optionChoices(kind, values[name]);
      const known = choices.some((o) => o.value === values[name]);
      const sel = h('select', {
        class: 'select', id: `f-${name}`, name, disabled: ro,
        onchange: (e) => {
          if (e.target.value === '__add__') { addMode(); return; }
          values[name] = e.target.value; changed();
        },
      },
      kind === 'category' ? null : h('option', { value: '', selected: !values[name] }, `No ${label.toLowerCase()}`),
      choices.map((o) => h('option', { value: o.value, selected: values[name] === o.value }, o.label)),
      !known && values[name] ? h('option', { value: values[name], selected: true }, kind === 'category' ? catLabel(values[name]) : values[name]) : null,
      ro ? null : h('option', { value: '__add__' }, `＋ Add new ${label.toLowerCase()}…`));
      wrap.replaceChildren(h('label', { for: `f-${name}` }, label), sel);
    };
    const addMode = () => {
      const input = h('input', { class: 'input', id: `f-${name}`, name: `${name}-new`, maxlength: 40, placeholder: `New ${label.toLowerCase()} name`, autocomplete: 'off' });
      const save = async () => {
        const v = input.value.trim();
        if (!v) { setFieldError(input, 'Type a name first.'); input.focus(); return; }
        try {
          const r = await post('/options', { kind, label: v });
          setOptions(await get('/options'));
          values[name] = kind === 'category' ? r.value : r.label;
          changed(); draw();
          toast(`"${r.label}" added to ${label.toLowerCase()} list`, { type: 'success' });
        } catch (err) { setFieldError(input, err.message); }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); draw(); } });
      wrap.replaceChildren(h('label', { for: `f-${name}` }, `New ${label.toLowerCase()}`),
        h('div', { class: 'inline-add' }, input,
          h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: save }, 'Add'),
          h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: draw }, 'Cancel')));
      setTimeout(() => input.focus(), 0);
    };
    draw();
    return wrap;
  }

  function slaSelect(name, label, ro) {
    const v = values[name];
    const known = v === null || SLA_CHOICES.some(([m]) => m === v);
    return h('div', { class: 'field' },
      h('label', { for: `f-${name}` }, label),
      h('select', {
        class: 'select', id: `f-${name}`, name, disabled: ro,
        onchange: (e) => { values[name] = e.target.value ? Number(e.target.value) : null; setFieldError(e.target, null); changed(); },
      },
      h('option', { value: '', selected: v === null }, 'No limit'),
      SLA_CHOICES.map(([m, l]) => h('option', { value: m, selected: v === m }, l)),
      known ? null : h('option', { value: v, selected: true }, slaLabel(v))),
      h('div', { class: 'field-hint' }, 'Counted from when the task was created.'));
  }

  function slaStatus() {
    if (!task?.sla?.length) return null;
    return h('div', { class: 'full sla-status', 'data-testid': 'sla-status' }, task.sla.map((e) => h('span', {
      class: `chip ${e.state === 'late' ? 'chip-accent chip-strong' : e.state === 'warn' || e.state === 'missed' ? 'chip-accent' : 'chip-brand'}`,
      title: `Limit: ${fmtDateTime(e.by)}`,
    }, icon(e.state === 'met' ? 'check' : 'clock'), slaText(e))));
  }

  // ---------- approvals ----------
  function approvalCard() {
    if (!task || task.deleted_at) return null;
    const latest = approvals[0];
    const pending = latest?.status === 'pending' ? latest : null;
    const me = state.me;
    const canAsk = !pending && task.can?.edit && task.status !== 'done';
    const canDecide = pending && pending.requested_by !== me.id && (pending.approver_id === me.id || me.role === 'admin');
    const canCancel = pending && (pending.requested_by === me.id || me.role !== 'member');
    if (!latest && !canAsk) return null;
    const STATE = { pending: 'Waiting for approval', approved: 'Approved', rejected: 'Rejected', cancelled: 'Request cancelled' };
    const lines = [];
    if (latest) {
      lines.push(h('div', {}, h('b', {}, STATE[latest.status]),
        latest.status === 'pending' ? ` from ${latest.approver_name}` : latest.decided_by_name ? ` by ${latest.decided_by_name}` : '',
        h('span', { class: 'muted small' }, ` · ${timeAgo(latest.decided_at ?? latest.created_at)}`)));
      if (latest.note) lines.push(h('div', { class: 'small' }, h('span', { class: 'muted' }, `${latest.requested_by_name} asked: `), latest.note));
      if (latest.decision_note) lines.push(h('div', { class: 'small' }, h('span', { class: 'muted' }, `${latest.decided_by_name ?? 'Approver'}: `), latest.decision_note));
    }
    const actions = h('div', { class: 'row-gap' },
      canDecide ? h('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-testid': 'approve', onclick: () => decide('approved') }, icon('check'), 'Approve') : null,
      canDecide ? h('button', { class: 'btn btn-sm btn-outline', type: 'button', 'data-testid': 'reject', onclick: () => decide('rejected') }, icon('x'), 'Reject') : null,
      canCancel && !canDecide ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', 'data-testid': 'cancel-approval', onclick: cancelRequest }, 'Cancel request') : null,
      canAsk ? h('button', { class: 'btn btn-sm btn-outline', type: 'button', 'data-testid': 'ask-approval', onclick: askApproval }, icon('shield'), latest ? 'Ask again' : 'Ask for approval') : null);
    const tone = !latest ? '' : latest.status === 'pending' ? ' pending' : latest.status === 'approved' ? ' approved' : latest.status === 'rejected' ? ' rejected' : '';
    return h('div', { class: `approval-card${tone}`, 'data-testid': 'approval-card' },
      h('div', { class: 'approval-icon' }, icon('shield')),
      h('div', { class: 'grow' }, latest ? lines : h('div', { class: 'muted small' }, 'Need a manager to sign off (a purchase, leave, access)? Ask for approval. The task cannot be marked done while it waits.')),
      actions);
  }

  async function askApproval() {
    if (isDirty()) { toast('Save your changes first.', { type: 'error' }); return; }
    let approvers;
    try { approvers = (await get('/approvers')).filter((u) => u.id !== state.me.id); } catch (err) { toastError(err); return; }
    if (!approvers.length) { toast('There is no other manager or admin to approve. An admin can add one on the People page.', { type: 'error' }); return; }
    const who = h('select', { class: 'select', name: 'approver_id' }, approvers.map((u) => h('option', { value: u.id }, `${u.name} (${u.role})`)));
    const note = h('textarea', { class: 'textarea', name: 'note', maxlength: 1000, rows: 3, placeholder: 'What needs approving? e.g. "5 laptops for new joiners, total $4,200"' });
    const go = h('button', { class: 'btn btn-primary', type: 'button', onclick: async () => {
      go.disabled = true;
      try {
        await post(`/tasks/${id}/approvals`, { approver_id: Number(who.value), note: note.value });
        m.close(); toast('Approval requested', { type: 'success' }); emit('tasks-changed'); await reload();
      } catch (err) { go.disabled = false; if (err.data?.field === 'approver_id') setFieldError(who, err.message); else toastError(err); }
    } }, icon('shield'), 'Send request');
    const m = modal({ title: 'Ask for approval', label: 'ask-approval', body: [field('Who should approve?', who), field('Note (optional)', note)],
      footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), go] });
  }

  async function decide(decision) {
    const pending = approvals[0];
    const note = h('textarea', { class: 'textarea', name: 'decision_note', maxlength: 1000, rows: 3,
      placeholder: decision === 'rejected' ? 'Why? e.g. "Over budget: get a second quote"' : 'Optional comment' });
    const go = h('button', { class: `btn ${decision === 'approved' ? 'btn-primary' : 'btn-danger'}`, type: 'button', onclick: async () => {
      setFieldError(note, null);
      if (decision === 'rejected' && !note.value.trim()) { setFieldError(note, 'Please say why, so they know what to change.'); note.focus(); return; }
      go.disabled = true;
      try {
        await post(`/approvals/${pending.id}/decide`, { decision, note: note.value });
        m.close(); toast(decision === 'approved' ? 'Approved' : 'Rejected', { type: 'success' }); emit('tasks-changed'); await reload();
      } catch (err) { go.disabled = false; toastError(err); }
    } }, decision === 'approved' ? 'Approve' : 'Reject');
    const m = modal({ title: decision === 'approved' ? 'Approve this request?' : 'Reject this request?', label: 'decide-approval',
      body: [pending.note ? h('p', { class: 'muted' }, `${pending.requested_by_name}: ${pending.note}`) : null,
        field(decision === 'rejected' ? 'Reason' : 'Comment (optional)', note)],
      footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), go] });
  }

  async function cancelRequest() {
    const ok = await confirmDialog({ title: 'Cancel the approval request?', message: 'The approver will no longer see it. This is recorded in history.', confirmLabel: 'Cancel request' });
    if (!ok) return;
    try { await post(`/approvals/${approvals[0].id}/cancel`); toast('Request cancelled'); emit('tasks-changed'); await reload(); } catch (err) { toastError(err); }
  }

  function durationSelect(name, label, ro) {
    const wrap = h('div', { class: 'field' });
    const draw = () => {
      const v = values[name];
      const inList = v === null || ESTIMATES.includes(v);
      wrap.replaceChildren(h('label', { for: `f-${name}` }, label), h('select', {
        class: 'select', id: `f-${name}`, name, disabled: ro,
        onchange: (e) => {
          if (e.target.value === '__custom__') { customMode(); return; }
          values[name] = e.target.value ? Number(e.target.value) : null; changed();
        },
      },
      h('option', { value: '', selected: v === null }, 'Not set'),
      ESTIMATES.map((m) => h('option', { value: m, selected: v === m }, fmtMinutes(m))),
      !inList ? h('option', { value: v, selected: true }, fmtMinutes(v)) : null,
      ro ? null : h('option', { value: '__custom__' }, 'Custom…')));
    };
    const customMode = () => {
      const input = h('input', { class: 'input', id: `f-${name}`, name: `${name}-custom`, placeholder: 'e.g. 2h 30m, 90m, 1.5h, 3d', autocomplete: 'off' });
      const ok = () => {
        const m = parseDuration(input.value);
        if (m === null || m > 100000) { setFieldError(input, 'Try 2h 30m, 90m or 1.5h.'); input.focus(); return; }
        values[name] = m || null; changed(); draw();
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); draw(); } });
      wrap.replaceChildren(h('label', { for: `f-${name}` }, `${label} (custom)`),
        h('div', { class: 'inline-add' }, input, h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: ok }, 'Set'),
          h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: draw }, 'Cancel')));
      setTimeout(() => input.focus(), 0);
    };
    draw();
    return wrap;
  }

  function timeSpentField(ro) {
    const wrap = h('div', { class: 'field' });
    const draw = () => {
      const est = values.estimate_minutes;
      const spent = values.spent_minutes || 0;
      const add = (m) => { values.spent_minutes = Math.max(0, spent + m); changed(); draw(); };
      wrap.replaceChildren(
        h('label', { for: 'f-spent' }, 'Time spent'),
        h('div', { class: 'inline-add' },
          h('input', {
            class: 'input', id: 'f-spent', name: 'spent_minutes', value: spent ? fmtMinutes(spent) : '', placeholder: '0m', disabled: ro, autocomplete: 'off',
            onchange: (e) => {
              const m = e.target.value.trim() ? parseDuration(e.target.value) : 0;
              if (m === null) { setFieldError(e.target, 'Try 1h 15m or 45m.'); return; }
              setFieldError(e.target, null); values.spent_minutes = m; changed(); draw();
            },
          }),
          ro ? null : h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => add(15), 'aria-label': 'Add 15 minutes' }, '+15m'),
          ro ? null : h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => add(60), 'aria-label': 'Add 1 hour' }, '+1h')),
        est ? h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Time spent compared with estimate', 'aria-valuenow': spent, 'aria-valuemax': est },
          h('span', { class: spent > est ? 'over' : '', style: `width:${Math.min(100, (spent / est) * 100)}%` })) : null,
        est ? h('div', { class: 'field-hint' }, spent > est ? `${fmtMinutes(spent - est)} over the estimate` : `${fmtMinutes(est - spent) || '0m'} left of ${fmtMinutes(est)}`) : null);
    };
    draw();
    return wrap;
  }

  function dependencyField(ro) {
    const wrap = h('div', { class: 'field full' });
    const draw = (open = null) => {
      const cur = values.blocked_by;
      const list = (open ?? []).filter((t) => t.id !== id);
      const curTask = list.find((t) => t.id === cur) ?? (cur ? dependencyCache.get(cur) : null);
      const sel = h('select', {
        class: 'select', id: 'f-blocked_by', name: 'blocked_by', disabled: ro,
        onfocus: open ? null : () => loadOpen(),
        onchange: (e) => { values.blocked_by = e.target.value ? Number(e.target.value) : null; setFieldError(e.target, null); changed(); draw(open); },
      },
      h('option', { value: '', selected: !cur }, 'Not waiting on another task'),
      curTask && !list.some((t) => t.id === cur) ? h('option', { value: cur, selected: true }, `#${cur} ${curTask.title}`) : null,
      list.map((t) => h('option', { value: t.id, selected: t.id === cur }, `#${t.id} ${t.title}${t.status === 'done' ? ' (done)' : ''}`)));
      wrap.replaceChildren(h('label', { for: 'f-blocked_by' }, 'Waiting on (dependency)'), sel,
        curTask && curTask.status !== 'done'
          ? h('div', { class: 'field-hint dep-hint' }, icon('link'), `This task can't be marked done until "${curTask.title}" is done.`)
          : h('div', { class: 'field-hint' }, 'Pick a task that must be finished first.'));
    };
    const loadOpen = async () => {
      try {
        const list = await get('/tasks?sort=due&limit=300');
        list.forEach((t) => dependencyCache.set(t.id, t));
        draw(list);
        wrap.querySelector('select')?.focus();
      } catch (err) { toastError(err); }
    };
    if (values.blocked_by && !dependencyCache.has(values.blocked_by)) {
      get(`/tasks/${values.blocked_by}`).then((d) => { dependencyCache.set(d.task.id, d.task); draw(); }).catch(() => draw());
    }
    draw();
    return wrap;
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
      if (k === 'category') return catLabel(v);
      if (k === 'recurrence') return RECURRENCE_LABEL[v] ?? v;
      if (k === 'reminder') return REMINDER_LABEL[v] ?? v;
      if (k === 'estimate_minutes' || k === 'spent_minutes') return fmtMinutes(v) || '—';
      if (k === 'due_time') return fmtTime(v);
      if (k === 'blocked_by') return `#${v}`;
      if (k === 'assignee_id') return state.usersById[v]?.name ?? `User ${v}`;
      if (k === 'labels') return v.length ? v.map((l) => `#${l}`).join(' ') : '—';
      if (k === 'checklist') return `${v.filter((c) => c.done).length}/${v.length} done`;
      if (k === 'description') return v.length > 60 ? `${v.slice(0, 60)}…` : v;
      return String(v);
    };
    const NAMES = {
      title: 'Title', description: 'Description', status: 'Status', priority: 'Priority', category: 'Category', due_date: 'Due date', assignee_id: 'Assignee',
      labels: 'Labels', checklist: 'Checklist', recurrence: 'Repeat', start_date: 'Start date', due_time: 'Due time', reminder: 'Reminder',
      estimate_minutes: 'Estimate', spent_minutes: 'Time spent', department: 'Department', location: 'Location', blocked_by: 'Waiting on',
    };
    const verbs = { created: 'created this task', updated: 'made changes', reverted: 'restored an earlier version', deleted: 'moved it to trash', restored: 'restored it from trash', recurred: 'created it as the next repeat',
      file_added: 'added a file', file_removed: 'removed a file', file_restored: 'restored a file',
      approval_requested: 'asked for approval', approval_approved: 'approved the request', approval_rejected: 'rejected the request', approval_cancelled: 'cancelled the approval request' };
    const diffs = (hst.action === 'updated' || hst.action === 'reverted')
      ? Object.entries(hst.changes).map(([k, [a, b]]) => h('div', { class: 'diff' }, `${NAMES[k] ?? k}: `, h('del', {}, fmt(k, a)), ' → ', h('ins', {}, fmt(k, b))))
      : hst.changes?.file ? [h('div', { class: 'diff' }, icon('paperclip'), ` ${hst.changes.file}`)]
        : hst.action.startsWith('approval_') ? [hst.changes.approver ? h('div', { class: 'diff' }, `Approver: ${hst.changes.approver}`) : null, hst.changes.note ? h('div', { class: 'diff' }, `“${hst.changes.note}”`) : null]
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
    if (!task.deleted_at) {
      foot.append(h('button', {
        class: 'btn btn-ghost btn-icon', type: 'button', 'aria-label': 'More task actions', 'data-testid': 'task-more',
        onclick: (e) => popupMenu(e.currentTarget, [
          { label: 'Duplicate task', icon: 'copy', onClick: async () => { const t = await duplicateTask(task); if (t) onNavigate(t.id); } },
          { label: 'Save as template', icon: 'template', onClick: () => saveAsTemplate(task) },
        ]),
      }, icon('more')));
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
    task = data.task; comments = data.comments; history = data.history; files = data.attachments ?? []; approvals = data.approvals ?? [];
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
      comments = fresh.comments; history = fresh.history; files = fresh.attachments ?? []; approvals = fresh.approvals ?? [];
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
