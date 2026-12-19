import { h, icon, avatar } from '../dom.js';
import { get, post, patch } from '../api.js';
import { state, isManager, setOptions } from '../state.js';
import { EXPORTS } from './import.js';
import { toast, toastError, setFieldError, field, modal } from '../ui.js';
import { passwordRules } from '../password.js';
import { applyTheme, currentThemePref, showShortcuts, signOut } from '../shell.js';

export default {
  title: 'Settings',
  async render(el) {
    const me = state.me;
    const cur = h('input', { class: 'input', type: 'password', name: 'current', autocomplete: 'current-password' });
    const nxt = h('input', { class: 'input', type: 'password', name: 'next', autocomplete: 'new-password' });
    const nxtRules = passwordRules(nxt, () => me.email);
    const pwBtn = h('button', {
      class: 'btn btn-primary', type: 'button',
      onclick: async () => {
        setFieldError(cur, null); setFieldError(nxt, null);
        pwBtn.disabled = true;
        try {
          await post('/auth/password', { current: cur.value, next: nxt.value });
          cur.value = ''; nxt.value = '';
          toast('Password changed. Other devices have been signed out.', { type: 'success' });
        } catch (err) {
          if (err.data?.field === 'current') setFieldError(cur, err.message);
          else if (err.data?.field === 'next') setFieldError(nxt, err.message);
          else toastError(err);
        } finally { pwBtn.disabled = false; }
      },
    }, 'Change password');

    const themeSeg = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Theme' },
      [['light', 'Light', 'sun'], ['dark', 'Dark', 'moon'], ['system', 'Auto', 'settings']].map(([v, l, i]) => h('button', {
        type: 'button', 'aria-pressed': String(currentThemePref() === v),
        onclick: (e) => { applyTheme(v); themeSeg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === e.currentTarget))); },
      }, icon(i), ` ${l}`)));

    el.append(
      h('div', { class: 'page-head' }, h('h1', {}, 'Settings')),
      h('div', { style: 'display:grid;gap:16px;max-width:720px;grid-template-columns:minmax(0,1fr)' },
        h('section', { class: 'card card-pad', style: 'display:flex;gap:14px;align-items:center;flex-wrap:wrap' }, avatar(me, 'avatar-lg'),
          h('div', { style: 'flex:1;min-width:160px' }, h('h2', {}, me.name), h('div', { class: 'muted', style: 'overflow-wrap:anywhere' }, me.email), h('span', { class: 'chip chip-brand' }, me.role)),
          h('button', { class: 'btn btn-outline', type: 'button', onclick: signOut }, icon('logout'), 'Sign out')),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Appearance'), themeSeg),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Change password'),
          h('div', { class: 'form-grid' },
            field('Current password', cur),
            field('New password', nxt, nxtRules.el)),
          h('div', {}, pwBtn)),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Backup & export'),
          h('p', { class: 'muted', style: 'margin:0' }, 'Download a copy of all tasks at any time, in any format. To bring tasks in, use Import & export.'),
          h('div', { class: 'row-gap' },
            EXPORTS.map((x) => h('a', { class: 'btn btn-outline btn-sm', href: `/api/export?format=${x.format}`, download: '' }, icon('download'), x.name)),
            h('a', { class: 'btn btn-outline btn-sm', href: '/api/export/tasks.json', download: '' }, icon('download'), 'Full backup (incl. trash)')),
          h('a', { class: 'btn btn-ghost btn-sm', href: '#/import' }, icon('upload'), 'Import tasks…')),
        listsSection(),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Keyboard shortcuts'),
          h('div', {}, h('button', { class: 'btn btn-outline', type: 'button', onclick: showShortcuts }, icon('keyboard'), 'Show shortcuts')))));
  },
};

/** Admins and managers can rename or archive the dropdown lists (categories, departments, locations). */
function listsSection() {
  const host = h('div', { class: 'lists-grid' });
  const kinds = [['category', 'Categories'], ['department', 'Departments'], ['location', 'Locations']];
  const draw = () => host.replaceChildren(...kinds.map(([kind, title]) => {
    const items = state.options[kind];
    const addInput = h('input', { class: 'input', maxlength: 40, placeholder: `Add ${title.toLowerCase().slice(0, -1)}`, 'aria-label': `New ${title.toLowerCase().slice(0, -1)}` });
    const add = async () => {
      const label = addInput.value.trim();
      if (!label) { addInput.focus(); return; }
      try { await post('/options', { kind, label }); setOptions(await get('/options')); toast(`Added "${label}"`, { type: 'success' }); draw(); } catch (err) { setFieldError(addInput, err.message); }
    };
    addInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    return h('div', { class: 'list-box', 'data-testid': `list-${kind}` },
      h('h3', {}, title, ' ', h('span', { class: 'chip' }, String(items.filter((o) => !o.archived).length))),
      h('ul', { class: 'option-list' }, items.length ? items.map((o) => h('li', { class: o.archived ? 'archived' : '' },
        h('span', { class: 'opt-label' }, o.label), o.builtin ? h('span', { class: 'muted small' }, 'built-in') : null,
        o.archived ? h('span', { class: 'chip' }, 'hidden') : null,
        !o.builtin && isManager() ? h('span', { class: 'opt-actions' },
          h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': `Rename ${o.label}`, onclick: () => rename(o) }, icon('tag')),
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => update(o, { archived: !o.archived }, o.archived ? `Showing "${o.label}" again` : `Hid "${o.label}" from dropdowns`) }, o.archived ? 'Show' : 'Hide')) : null))
        : h('li', { class: 'muted small' }, 'Nothing yet. Add from here or from a task.')),
      h('div', { class: 'inline-add' }, addInput, h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: add }, icon('plus'), 'Add')));
  }));
  async function update(o, body, msg) {
    try { setOptions(await patch(`/options/${o.id}`, body)); toast(msg, { type: 'success' }); draw(); } catch (err) { toastError(err); }
  }
  function rename(o) {
    const input = h('input', { class: 'input', value: o.label, maxlength: 40, autofocus: true, name: 'label' });
    const save = () => {
      const label = input.value.trim();
      if (!label) { setFieldError(input, 'Please enter a name.'); return; }
      m.close();
      if (label !== o.label) update(o, { label }, `Renamed to "${label}"`);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    const m = modal({ title: `Rename "${o.label}"`, label: 'rename', body: [field('New name', input), h('p', { class: 'muted small' }, 'Tasks using it show the new name.')],
      footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), h('button', { class: 'btn btn-primary', type: 'button', onclick: save }, 'Rename')] });
  }
  draw();
  return h('section', { class: 'card card-pad', style: 'display:grid;gap:12px', 'data-testid': 'lists-section' }, h('h2', {}, 'Dropdown lists'),
    h('p', { class: 'muted', style: 'margin:0' }, isManager()
      ? 'These are the choices in the task form. Hiding one keeps old tasks unchanged but removes it from dropdowns.'
      : 'These are the choices in the task form. Anyone can add; admins and managers can rename or hide.'),
    host);
}
