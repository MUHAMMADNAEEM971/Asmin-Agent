import { h, icon, localDateStr, CATEGORY_LABEL } from '../dom.js';
import { get, post } from '../api.js';
import { state, emit } from '../state.js';
import { modal, toast, toastError, setFieldError, field } from '../ui.js';
import { loading } from '../components.js';

const ICON = { onboarding: 'user', offboarding: 'lock', it_monthly: 'shield', purchase: 'tag' };

export default {
  title: 'Templates',
  async render(el, ctx) {
    el.append(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Templates'),
      h('div', { class: 'muted small' }, 'Start common admin work with a ready-made checklist.'))));
    const host = h('div', {}, loading());
    el.append(host);
    const templates = await get('/templates');
    host.replaceChildren(h('div', { class: 'grid-stats', style: 'grid-template-columns:repeat(auto-fill,minmax(250px,1fr))' },
      templates.map((t) => h('article', { class: 'card card-pad', style: 'display:flex;flex-direction:column;gap:10px', 'data-testid': `template-${t.key}` },
        h('div', { style: 'display:flex;gap:10px;align-items:center' },
          h('span', { class: 'avatar avatar-lg' }, icon(ICON[t.key] || 'template')),
          h('div', {}, h('h3', {}, t.name), h('span', { class: 'chip' }, CATEGORY_LABEL[t.category]))),
        h('p', { class: 'muted', style: 'margin:0' }, t.description),
        h('ul', { class: 'small', style: 'margin:0;padding-left:18px;color:var(--text-2)' },
          t.checklist.slice(0, 4).map((c) => h('li', {}, c)), t.checklist.length > 4 ? h('li', {}, `and ${t.checklist.length - 4} more…`) : null),
        h('button', { class: 'btn btn-primary', type: 'button', style: 'margin-top:auto', onclick: () => useTemplate(t, ctx) }, 'Use template')))));
  },
};

function useTemplate(t, ctx) {
  const needsSubject = t.key !== 'it_monthly';
  const subject = h('input', { class: 'input', name: 'subject', autofocus: true, maxlength: 120, placeholder: t.key === 'purchase' ? 'e.g. 2 laptops for design team' : 'e.g. Sara Khan' });
  const start = h('input', { class: 'input', type: 'date', name: 'startDate', value: localDateStr() });
  const assignee = h('select', { class: 'select', name: 'assignee_id' },
    h('option', { value: '' }, 'Unassigned'),
    state.users.filter((u) => u.active).map((u) => h('option', { value: u.id, selected: u.id === state.me.id }, u.name)));
  const submit = async () => {
    if (needsSubject && !subject.value.trim()) { setFieldError(subject, 'Please fill this in.'); subject.focus(); return; }
    btn.disabled = true;
    try {
      const task = await post(`/templates/${t.key}/apply`, {
        subject: subject.value.trim(), startDate: start.value, assignee_id: assignee.value ? Number(assignee.value) : null,
      });
      m.close();
      emit('tasks-changed');
      toast(`Created "${task.title}" with ${task.checklist.length} checklist items`, { type: 'success' });
      ctx.openTask(task.id);
    } catch (err) { btn.disabled = false; if (err.data?.field === 'subject') setFieldError(subject, err.message); else toastError(err); }
  };
  const btn = h('button', { class: 'btn btn-primary', type: 'button', onclick: submit }, 'Create');
  const m = modal({
    title: t.name,
    label: 'template',
    body: [
      needsSubject ? field(t.key === 'purchase' ? 'What are you buying?' : 'Employee name', subject) : null,
      field('Start date', start),
      field('Assign to', assignee),
    ],
    footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), btn],
  });
  m.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); submit(); } });
}
