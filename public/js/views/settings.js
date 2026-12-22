import { h, icon, avatar } from '../dom.js';
import { get, post, patch } from '../api.js';
import { state, isManager, isAdmin, setOptions } from '../state.js';
import { EXPORTS } from './import.js';
import { setupWizard, backupCodesView } from '../twofa.js';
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
        twoFactorSection(),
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

/** Two-step sign-in for this account, plus the organisation policy for admins. */
function twoFactorSection() {
  const sec = h('section', { class: 'card card-pad', style: 'display:grid;gap:12px', 'data-testid': 'twofa-section' }, h('h2', {}, 'Two-step sign-in'), h('div', { class: 'spinner' }));
  async function draw() {
    let st;
    try { st = await get('/auth/2fa'); } catch (err) { sec.replaceChildren(h('h2', {}, 'Two-step sign-in'), h('p', { class: 'field-error' }, err.message)); return; }
    const policy = isAdmin() ? await get('/settings').catch(() => null) : null;
    const status = h('p', { style: 'margin:0', 'data-testid': 'twofa-status' },
      h('span', { class: st.enabled ? 'chip chip-brand' : 'chip chip-accent' }, icon('shield'), st.enabled ? 'On' : 'Off'), ' ',
      st.enabled
        ? `You sign in with your password and a code from your phone. ${st.backupCodesLeft} backup code${st.backupCodesLeft === 1 ? '' : 's'} left.`
        : 'Add a code from your phone to your password, so a stolen password is not enough to get in.');
    const actions = st.enabled
      ? [h('button', { class: 'btn btn-outline', type: 'button', onclick: () => renewCodes(draw) }, icon('restore'), 'New backup codes'),
        st.required ? h('span', { class: 'muted small' }, 'Required for your role by your organisation.')
          : h('button', { class: 'btn btn-ghost danger-text', type: 'button', 'data-testid': 'twofa-off', onclick: () => turnOff(draw) }, 'Turn off')]
      : [h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'twofa-on', onclick: () => turnOn(draw) }, icon('shield'), 'Turn on two-step sign-in')];
    const policyBox = policy ? (() => {
      const sel = h('select', { class: 'select', name: 'require_2fa', 'data-testid': 'require-2fa', 'aria-label': 'Who must use two-step sign-in' },
        [['off', 'Optional for everyone'], ['privileged', 'Required for admins and managers'], ['everyone', 'Required for everyone']]
          .map(([v, l]) => h('option', { value: v, selected: policy.require_2fa === v }, l)));
      sel.addEventListener('change', async () => {
        setFieldError(sel, null);
        try {
          await patch('/settings', { require_2fa: sel.value });
          toast(sel.value === 'off' ? 'Two-step sign-in is optional.' : 'Saved. People who still need to set it up will be asked at their next action.', { type: 'success' });
        } catch (err) { setFieldError(sel, err.message); sel.value = policy.require_2fa; }
      });
      return h('div', { class: 'field', style: 'max-width:420px' }, h('label', { for: sel.id || '' }, 'Organisation rule (admins only)'), sel,
        h('div', { class: 'field-hint' }, 'Admins can reset someone\'s two-step sign-in on the People page if they lose their phone.'));
    })() : null;
    sec.replaceChildren(h('h2', {}, 'Two-step sign-in'), status, h('div', { class: 'row-gap' }, actions), policyBox);
  }
  draw();
  return sec;
}

function turnOn(done) {
  const m = modal({
    title: 'Turn on two-step sign-in', label: 'twofa-setup',
    body: setupWizard({ onDone: () => { m.close(); toast('Two-step sign-in is on. Other devices were signed out.', { type: 'success' }); done(); }, onCancel: () => m.close() }),
    footer: [],
  });
}

function askPassword({ title, label, withCode, confirmLabel, danger, onSubmit }) {
  const pw = h('input', { class: 'input', type: 'password', name: 'password', autocomplete: 'current-password', autofocus: true });
  const code = withCode ? h('input', { class: 'input code-input', name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 9, placeholder: '123456' }) : null;
  const go = h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'button', onclick: async () => {
    setFieldError(pw, null); if (code) setFieldError(code, null);
    if (!pw.value) { setFieldError(pw, 'Enter your password.'); pw.focus(); return; }
    go.disabled = true;
    try { await onSubmit({ password: pw.value, code: code?.value.trim() }, m); } catch (err) {
      go.disabled = false;
      if (err.data?.field === 'code' && code) setFieldError(code, err.message); else setFieldError(pw, err.message);
    }
  } }, confirmLabel);
  const m = modal({ title, label, body: [field('Your password', pw), code ? field('Code from your app (or a backup code)', code) : null],
    footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), go] });
  return m;
}

function turnOff(done) {
  askPassword({
    title: 'Turn off two-step sign-in?', label: 'twofa-disable', withCode: true, confirmLabel: 'Turn off', danger: true,
    onSubmit: async (body, m) => { await post('/auth/2fa/disable', body); m.close(); toast('Two-step sign-in is off.'); done(); },
  });
}

function renewCodes(done) {
  askPassword({
    title: 'Make new backup codes?', label: 'twofa-codes', confirmLabel: 'Make new codes',
    onSubmit: async (body, m) => {
      const r = await post('/auth/2fa/backup-codes', body);
      m.close();
      const v = modal({ title: 'Your new backup codes', label: 'twofa-new-codes', body: backupCodesView(r.backupCodes, { onDone: () => { v.close(); done(); } }), footer: [], dismissible: false });
    },
  });
}
