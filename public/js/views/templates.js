// Template gallery: search, filter by group, preview and tweak the checklist before creating the task.
// "Your templates" are saved from any task (More → Save as template) or built here from scratch.
import { h, icon, localDateStr, addDays, catLabel, fmtMinutes, PRIORITY_LABEL, RECURRENCE_LABEL } from '../dom.js';
import { get, post, del } from '../api.js';
import { state, emit, isManager } from '../state.js';
import { modal, toast, toastError, setFieldError, field, confirmDialog } from '../ui.js';
import { loading, emptyState } from '../components.js';

export default {
  title: 'Templates',
  async render(el, ctx) {
    let data = { groups: [], templates: [] };
    let group = 'All';
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search templates…', 'aria-label': 'Search templates', 'data-testid': 'template-search', oninput: () => draw() });
    const chips = h('div', { class: 'chip-row', role: 'group', 'aria-label': 'Template groups' });
    const host = h('div', {}, loading());
    el.append(
      h('div', { class: 'page-head' },
        h('div', {}, h('h1', {}, 'Templates'), h('div', { class: 'muted small' }, 'Start common admin work in one click: each template creates a task with a ready checklist, due date and reminder.')),
        h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'template-new', onclick: () => buildTemplate(null, load) }, icon('plus'), 'New template')),
      h('div', { class: 'tpl-tools' }, search, chips),
      host);

    async function load() {
      data = await get('/templates');
      draw();
    }

    function draw() {
      const q = search.value.trim().toLowerCase();
      const groups = ['All', ...data.groups.filter((g) => data.templates.some((t) => t.group === g))];
      if (!groups.includes(group)) group = 'All';
      chips.replaceChildren(...groups.map((g) => h('button', {
        type: 'button', class: 'filter-chip', 'aria-pressed': String(g === group), onclick: () => { group = g; draw(); },
      }, g, h('span', { class: 'count' }, String(g === 'All' ? data.templates.length : data.templates.filter((t) => t.group === g).length)))));
      const list = data.templates.filter((t) => (group === 'All' || t.group === group)
        && (!q || `${t.name} ${t.description} ${t.checklist.join(' ')} ${t.group}`.toLowerCase().includes(q)));
      if (!list.length) {
        host.replaceChildren(h('div', { class: 'card' }, emptyState({ iconName: 'template', title: 'No templates match', text: 'Try another word, or make your own template.' })));
        return;
      }
      host.replaceChildren(h('div', { class: 'tpl-grid' }, list.map((t) => h('article', { class: `card tpl-card${t.source === 'custom' ? ' custom' : ''}`, 'data-testid': `template-${t.key}` },
        h('div', { class: 'tpl-head' },
          h('span', { class: 'avatar avatar-lg' }, icon(t.icon || 'template')),
          h('div', {}, h('h3', {}, t.name), h('span', { class: 'muted small' }, t.group))),
        h('p', { class: 'muted tpl-desc' }, t.description),
        h('div', { class: 'tpl-facts' },
          h('span', { class: 'chip' }, catLabel(t.category)),
          h('span', { class: `chip prio-${t.priority}` }, PRIORITY_LABEL[t.priority]),
          h('span', { class: 'chip' }, icon('check'), `${t.checklist.length} steps`),
          t.dueInDays !== null && t.dueInDays !== undefined ? h('span', { class: 'chip' }, icon('calendar'), t.dueInDays === 0 ? 'Due today' : `Due in ${t.dueInDays}d`) : null,
          t.recurrence && t.recurrence !== 'none' ? h('span', { class: 'chip chip-brand' }, icon('repeat'), RECURRENCE_LABEL[t.recurrence]) : null,
          t.estimate_minutes ? h('span', { class: 'chip' }, icon('hourglass'), fmtMinutes(t.estimate_minutes)) : null),
        h('div', { class: 'tpl-actions' },
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => useTemplate(t, ctx) }, 'Use template'),
          t.source === 'custom' && (t.created_by === state.me.id || isManager())
            ? h('button', { class: 'btn btn-ghost btn-icon', type: 'button', 'aria-label': `Delete template ${t.name}`, onclick: () => removeTemplate(t, load) }, icon('trash'))
            : null)))));
    }
    await load();
  },
};

async function removeTemplate(t, reload) {
  const ok = await confirmDialog({ title: 'Delete template?', message: `"${t.name}" will be removed from the gallery. Tasks already created from it are not changed.`, confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  try { await del(`/templates/${t.key}`); toast('Template deleted'); await reload(); } catch (err) { toastError(err); }
}

/** Editable checklist used in the preview and the builder. */
function checklistEditor(items) {
  const list = h('ul', { class: 'tpl-steps', 'data-testid': 'tpl-steps' });
  const row = (text) => {
    const input = h('input', { class: 'input', value: text, maxlength: 200, 'aria-label': 'Checklist step' });
    const li = h('li', {}, h('input', { type: 'checkbox', checked: true, 'aria-label': 'Include this step' }), input,
      h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'Remove step', onclick: () => li.remove() }, icon('x')));
    return li;
  };
  items.forEach((t) => list.append(row(t)));
  const addInput = h('input', { class: 'input', placeholder: 'Add a step and press Enter', maxlength: 200, 'aria-label': 'New checklist step' });
  const add = () => { const v = addInput.value.trim(); if (v) { list.append(row(v)); addInput.value = ''; } addInput.focus(); };
  addInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(); } });
  return {
    el: h('div', { class: 'tpl-steps-wrap' }, list, h('div', { class: 'inline-add' }, addInput, h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: add }, icon('plus'), 'Add'))),
    value: () => [...list.children].filter((li) => li.querySelector('input[type=checkbox]').checked).map((li) => li.querySelector('.input').value.trim()).filter(Boolean),
  };
}

function useTemplate(t, ctx) {
  const subject = t.subjectLabel ? h('input', { class: 'input', name: 'subject', autofocus: true, maxlength: 120, placeholder: t.subjectPlaceholder || '' }) : null;
  const start = h('input', { class: 'input', type: 'date', name: 'startDate', value: localDateStr() });
  const due = h('input', { class: 'input', type: 'date', name: 'dueDate' });
  const syncDue = () => { if (t.dueInDays !== null && t.dueInDays !== undefined && start.value) due.value = addDays(start.value, t.dueInDays); };
  syncDue();
  start.addEventListener('change', syncDue);
  const assignee = h('select', { class: 'select', name: 'assignee_id' },
    h('option', { value: '' }, 'Unassigned'),
    state.users.filter((u) => u.active).map((u) => h('option', { value: u.id, selected: u.id === state.me.id }, u.name)));
  const priority = h('select', { class: 'select', name: 'priority' }, Object.entries(PRIORITY_LABEL).map(([v, l]) => h('option', { value: v, selected: v === t.priority }, l)));
  const steps = checklistEditor(t.checklist);
  const submit = async () => {
    if (subject && !subject.value.trim()) { setFieldError(subject, 'Please fill this in.'); subject.focus(); return; }
    if (due.value && start.value && due.value < start.value) { setFieldError(due, 'Due date must be on or after the start date.'); due.focus(); return; }
    btn.disabled = true;
    try {
      const task = await post(`/templates/${t.key}/apply`, {
        subject: subject ? subject.value.trim() : '', startDate: start.value, dueDate: due.value || null,
        assignee_id: assignee.value ? Number(assignee.value) : null, priority: priority.value, checklist: steps.value(),
      });
      m.close();
      emit('tasks-changed');
      toast(`Created "${task.title}" with ${task.checklist.length} checklist items`, { type: 'success' });
      ctx.openTask(task.id);
    } catch (err) { btn.disabled = false; if (err.data?.field === 'subject' && subject) setFieldError(subject, err.message); else toastError(err); }
  };
  const btn = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'tpl-create', onclick: submit }, 'Create task');
  const m = modal({
    title: t.name,
    label: 'template',
    body: [
      h('p', { class: 'muted small' }, t.description),
      subject ? field(t.subjectLabel, subject) : null,
      h('div', { class: 'form-grid' }, field('Start date', start), field('Due date', due), field('Assign to', assignee), field('Priority', priority)),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Checklist (untick or edit steps)'), steps.el),
    ],
    footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), btn],
  });
  m.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.name === 'subject') { e.preventDefault(); submit(); } });
}

/** Build a custom template from scratch. */
export function buildTemplate(seed, reload) {
  const name = h('input', { class: 'input', name: 'name', maxlength: 80, autofocus: true, placeholder: 'e.g. Vendor onboarding', value: seed?.name ?? '' });
  const description = h('textarea', { class: 'textarea', name: 'description', maxlength: 300, rows: 2, placeholder: 'What is this template for?' }, seed?.description ?? '');
  const subjectLabel = h('input', { class: 'input', name: 'subjectLabel', maxlength: 60, placeholder: 'e.g. Vendor name (leave empty if not needed)' });
  const category = h('select', { class: 'select', name: 'category' }, state.options.category.filter((c) => !c.archived).map((c) => h('option', { value: c.value }, c.label)));
  const priority = h('select', { class: 'select', name: 'priority' }, Object.entries(PRIORITY_LABEL).map(([v, l]) => h('option', { value: v, selected: v === 'medium' }, l)));
  const dueInDays = h('input', { class: 'input', type: 'number', name: 'dueInDays', min: 0, max: 365, placeholder: 'e.g. 7' });
  const recurrence = h('select', { class: 'select', name: 'recurrence' }, Object.entries(RECURRENCE_LABEL).map(([v, l]) => h('option', { value: v }, l)));
  const steps = checklistEditor(seed?.checklist ?? []);
  const submit = async () => {
    if (!name.value.trim()) { setFieldError(name, 'Give the template a name.'); name.focus(); return; }
    const d = dueInDays.value === '' ? null : Number(dueInDays.value);
    if (d !== null && (!Number.isInteger(d) || d < 0 || d > 365)) { setFieldError(dueInDays, 'Use a whole number from 0 to 365.'); dueInDays.focus(); return; }
    btn.disabled = true;
    try {
      await post('/templates', {
        name: name.value.trim(), description: description.value.trim(), subjectLabel: subjectLabel.value.trim() || null,
        category: category.value, priority: priority.value, dueInDays: d, recurrence: recurrence.value, checklist: steps.value(),
      });
      m.close();
      toast('Template saved to "Your templates"', { type: 'success' });
      await reload?.();
    } catch (err) { btn.disabled = false; if (err.data?.field === 'name') setFieldError(name, err.message); else toastError(err); }
  };
  const btn = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'tpl-save', onclick: submit }, 'Save template');
  const m = modal({
    title: 'New template',
    label: 'new template',
    body: [
      field('Template name', name), field('Description', description), field('Ask for (optional)', subjectLabel),
      h('div', { class: 'form-grid' }, field('Category', category), field('Priority', priority), field('Due in days', dueInDays), field('Repeat', recurrence)),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Checklist steps'), steps.el),
    ],
    footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), btn],
  });
}
