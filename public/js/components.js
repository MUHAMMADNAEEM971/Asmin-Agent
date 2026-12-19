import { h, icon, avatar, prioBadge, dueInfo, catLabel, fmtTime, fmtMinutes, STATUS_LABEL } from './dom.js';
import { state } from './state.js';
import { setStatus, moveToTrash, duplicateTask } from './actions.js';
import { popupMenu } from './ui.js';

export function dueChip(task) {
  const d = dueInfo(task.due_date, task.status);
  if (!d) return null;
  return h('span', { class: `due${d.overdue ? ' overdue' : ''}${d.today ? ' today' : ''}` }, icon(d.overdue ? 'alert' : 'calendar'), d.text, task.due_time ? ` · ${fmtTime(task.due_time)}` : '');
}

export function checklistMini(task) {
  const total = task.checklist.length;
  if (!total) return null;
  const done = task.checklist.filter((c) => c.done).length;
  return h('span', { class: 'chip', title: `${done} of ${total} checklist items done` }, icon('check'), `${done}/${total}`);
}

export function metaBits(task) {
  return [
    dueChip(task),
    task.waiting ? h('span', { class: 'chip chip-accent', title: `Waiting on task #${task.blocked_by}` }, icon('link'), 'Waiting') : null,
    task.category !== 'general' ? h('span', { class: 'chip' }, catLabel(task.category)) : null,
    task.department ? h('span', { class: 'chip', title: 'Department' }, task.department) : null,
    task.labels.slice(0, 3).map((l) => h('span', { class: 'chip chip-brand' }, `#${l}`)),
    checklistMini(task),
    task.estimate_minutes ? h('span', { class: 'chip', title: `Estimate ${fmtMinutes(task.estimate_minutes)}${task.spent_minutes ? `, spent ${fmtMinutes(task.spent_minutes)}` : ''}` }, icon('hourglass'), fmtMinutes(task.estimate_minutes)) : null,
    task.recurrence !== 'none' ? h('span', { class: 'chip', title: 'Repeats' }, icon('repeat')) : null,
  ];
}

export function taskRow(task, { onOpen, select }) {
  const done = task.status === 'done';
  const row = h('div', {
    class: `task-row${done ? ' done' : ''}${select ? ' selectable' : ''}${select?.checked ? ' selected' : ''}`, role: 'listitem', tabindex: '0', 'data-task-id': task.id, 'data-testid': 'task-row',
    'aria-label': `${task.title}, ${STATUS_LABEL[task.status]}`,
    onclick: () => onOpen(task),
    onkeydown: (e) => { if (e.key === 'Enter' && e.target === row) onOpen(task); },
  },
  select ? h('label', { class: 'row-select', onclick: (e) => e.stopPropagation() },
    h('input', { type: 'checkbox', checked: !!select.checked, 'aria-label': `Select "${task.title}"`, 'data-testid': 'row-select',
      onchange: (e) => { row.classList.toggle('selected', e.target.checked); select.onToggle(task, e.target.checked); } })) : null,
  h('button', {
    class: 'check-btn', type: 'button', role: 'checkbox', 'aria-checked': String(done),
    'aria-label': done ? `Mark "${task.title}" as not done` : `Mark "${task.title}" as done`, disabled: !task.can.edit,
    onclick: (e) => { e.stopPropagation(); setStatus(task, done ? 'todo' : 'done'); },
  }, icon('check')),
  h('div', { class: 't-main' },
    h('div', { class: 't-title' }, task.title),
    h('div', { class: 't-meta' }, metaBits(task))),
  h('div', { class: 't-side' },
    prioBadge(task.priority),
    avatar(state.usersById[task.assignee_id]),
    h('button', {
      class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': `More actions for "${task.title}"`,
      onclick: (e) => { e.stopPropagation(); taskMenu(e.currentTarget, task, onOpen); },
    }, icon('more'))));
  return row;
}

export function taskMenu(anchor, task, onOpen) {
  const statusItems = Object.keys(STATUS_LABEL).filter((s) => s !== task.status && task.can.edit)
    .map((s) => ({ label: `Move to ${STATUS_LABEL[s]}`, icon: 'move', onClick: () => setStatus(task, s) }));
  popupMenu(anchor, [
    { label: 'Open', icon: 'eye', onClick: () => onOpen(task) },
    ...statusItems,
    { label: 'Duplicate', icon: 'copy', onClick: () => duplicateTask(task) },
    task.can.delete ? { label: 'Move to trash', icon: 'trash', onClick: () => moveToTrash(task) } : null,
  ]);
}

export function emptyState({ iconName = 'list', title, text, action }) {
  return h('div', { class: 'empty' },
    h('div', { class: 'art' }, icon(iconName)),
    h('h3', {}, title),
    text ? h('p', { style: 'margin:0' }, text) : null,
    action ? h('button', { class: 'btn btn-primary', type: 'button', onclick: action.onClick }, icon(action.icon || 'plus'), action.label) : null);
}

export function loading() {
  return h('div', { class: 'loading-block' }, h('div', { class: 'spinner', role: 'status', 'aria-label': 'Loading' }));
}
