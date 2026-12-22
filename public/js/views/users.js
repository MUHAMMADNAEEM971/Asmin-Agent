import { h, icon, avatar } from '../dom.js';
import { get, post, patch } from '../api.js';
import { state, setUsers } from '../state.js';
import { modal, confirmDialog, toast, toastError, setFieldError, field, fieldId } from '../ui.js';
import { loading } from '../components.js';
import { passwordRules, generatePassword } from '../password.js';

const ROLE_HELP = {
  admin: 'Full control: people, security, audit log, permanent delete.',
  manager: 'Can edit and delete any task.',
  member: 'Can create tasks and edit the ones they created or are assigned.',
};

export default {
  title: 'People',
  async render(el) {
    const tbody = h('tbody', {});
    el.append(
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'People'), h('div', { class: 'muted small' }, 'Add teammates and control what each person can do.')),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => addUser(load) }, icon('plus'), 'Add person')),
      h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table', 'data-testid': 'users-table' },
        h('thead', {}, h('tr', {}, ['Person', 'Role', 'Status', ''].map((x) => h('th', { scope: 'col' }, x)))), tbody)),
      h('div', { class: 'card card-pad', style: 'margin-top:16px' }, h('h3', {}, 'Roles'),
        h('ul', { class: 'small', style: 'margin:8px 0 0;padding-left:18px' }, Object.entries(ROLE_HELP).map(([r, t]) => h('li', {}, h('b', {}, r[0].toUpperCase() + r.slice(1)), `: ${t}`)))));
    tbody.append(h('tr', {}, h('td', { colspan: 4 }, loading())));

    async function load() {
      const users = await get('/users');
      setUsers(users);
      tbody.replaceChildren(...users.map((u) => {
        const self = u.id === state.me.id;
        return h('tr', { 'data-user-email': u.email },
          h('td', {}, h('div', { style: 'display:flex;gap:10px;align-items:center' }, avatar(u),
            h('div', {}, h('div', {}, h('b', {}, u.name), self ? h('span', { class: 'chip chip-brand', style: 'margin-left:6px' }, 'You') : null), h('div', { class: 'muted small' }, u.email)))),
          h('td', { 'data-label': 'Role' }, h('select', {
            class: 'select', style: 'width:auto', 'aria-label': `Role for ${u.name}`, disabled: self,
            onchange: async (e) => {
              try { await patch(`/users/${u.id}`, { role: e.target.value }); toast(`${u.name} is now ${e.target.value}`, { type: 'success' }); }
              catch (err) { toastError(err); }
              load();
            },
          }, ['admin', 'manager', 'member'].map((r) => h('option', { value: r, selected: u.role === r }, r[0].toUpperCase() + r.slice(1))))),
          h('td', { 'data-label': 'Status' }, h('span', { class: u.active ? 'chip chip-brand' : 'chip chip-accent' }, u.active ? 'Active' : 'Deactivated'), ' ',
            h('span', { class: u.twoFactor ? 'chip chip-brand' : 'chip', title: u.twoFactor ? 'Signs in with a code from their phone' : 'Password only', 'data-testid': 'twofa-chip' }, icon('shield'), u.twoFactor ? '2-step on' : '2-step off')),
          h('td', { style: 'text-align:right' }, self ? null : [
            h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => resetPassword(u) }, 'Reset password'),
            u.twoFactor ? h('button', {
              class: 'btn btn-sm btn-ghost', type: 'button',
              onclick: async () => {
                const ok = await confirmDialog({
                  title: `Reset two-step sign-in for ${u.name}?`,
                  message: 'Use this when they lost their phone and their backup codes. They will be signed out and can sign in with their password, then set up a new phone.',
                  confirmLabel: 'Reset two-step', danger: true,
                });
                if (!ok) return;
                try { await post(`/users/${u.id}/reset-2fa`); toast(`Two-step sign-in reset for ${u.name}`, { type: 'success' }); } catch (err) { toastError(err); }
                load();
              },
            }, 'Reset 2-step') : null,
            h('button', {
              class: 'btn btn-sm btn-outline', type: 'button',
              onclick: async () => {
                if (u.active) {
                  const ok = await confirmDialog({ title: `Deactivate ${u.name}?`, message: 'They will be signed out everywhere and cannot sign in. Their tasks and history are kept.', confirmLabel: 'Deactivate', danger: true });
                  if (!ok) return;
                }
                try { await patch(`/users/${u.id}`, { active: !u.active }); toast(u.active ? `${u.name} deactivated` : `${u.name} reactivated`, { type: 'success' }); }
                catch (err) { toastError(err); }
                load();
              },
            }, u.active ? 'Deactivate' : 'Reactivate'),
          ]));
      }));
    }
    await load();
  },
};

function passwordField(getEmail = () => '') {
  // Filled with a strong password straight away, so "Add person" works first time.
  const input = h('input', { class: 'input', name: 'password', type: 'text', autocomplete: 'off', spellcheck: 'false', minlength: 10, maxlength: 128, value: generatePassword(), 'data-testid': 'temp-password' });
  const rules = passwordRules(input, getEmail);
  const gen = h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: () => { input.value = generatePassword(); rules.update(); setFieldError(input, null); } }, icon('repeat'), 'New');
  const copy = h('button', {
    class: 'btn btn-sm btn-outline', type: 'button',
    onclick: async () => {
      try { await navigator.clipboard.writeText(input.value); toast('Password copied. Share it privately.', { type: 'success' }); }
      catch { input.select(); toast('Select the password and copy it.'); }
    },
  }, icon('copy'), 'Copy');
  return {
    input, rules,
    el: h('div', { class: 'field' }, h('label', { for: fieldId(input) }, 'Temporary password'),
      h('div', { class: 'pw-row' }, input, gen, copy),
      h('div', { class: 'field-hint' }, 'A strong password is filled in for you. You can also type your own. They can change it in Settings after signing in.'),
      rules.el),
  };
}

function addUser(onDone) {
  const name = h('input', { class: 'input', name: 'name', autofocus: true, maxlength: 80, autocomplete: 'off' });
  const email = h('input', { class: 'input', name: 'email', type: 'email', maxlength: 120, autocomplete: 'off' });
  const role = h('select', { class: 'select', name: 'role' }, ['member', 'manager', 'admin'].map((r) => h('option', { value: r }, r[0].toUpperCase() + r.slice(1))));
  const hint = h('div', { class: 'field-hint' }, ROLE_HELP.member);
  role.addEventListener('change', () => { hint.textContent = ROLE_HELP[role.value]; });
  const pw = passwordField(() => email.value);
  email.addEventListener('input', () => pw.rules.update());
  const inputs = { name, email, password: pw.input, role };
  const btn = h('button', {
    class: 'btn btn-primary', type: 'button',
    onclick: async () => {
      Object.values(inputs).forEach((i) => setFieldError(i, null));
      if (!name.value.trim()) { setFieldError(name, 'Enter their full name.'); name.focus(); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { setFieldError(email, 'Enter a valid email address, e.g. sara@company.com'); email.focus(); return; }
      if (!pw.rules.isValid()) { setFieldError(pw.input, 'The password does not meet the rules below yet. Press "New" for a strong one.'); pw.input.focus(); return; }
      btn.disabled = true;
      try {
        await post('/users', { name: name.value, email: email.value, role: role.value, password: pw.input.value });
        m.close();
        toast(`${name.value.trim()} added`, { type: 'success' });
        onDone();
      } catch (err) {
        btn.disabled = false;
        if (err.data?.field && inputs[err.data.field]) { setFieldError(inputs[err.data.field], err.message); inputs[err.data.field].focus(); }
        else toastError(err);
      }
    },
  }, 'Add person');
  const m = modal({
    title: 'Add a person', label: 'add-user',
    body: [
      field('Full name', name),
      field('Work email', email),
      field('Role', role, hint),
      pw.el,
    ],
    footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), btn],
  });
}

function resetPassword(u) {
  const pw = passwordField(() => u.email);
  const btn = h('button', {
    class: 'btn btn-primary', type: 'button',
    onclick: async () => {
      setFieldError(pw.input, null);
      if (!pw.rules.isValid()) { setFieldError(pw.input, 'The password does not meet the rules below yet.'); return; }
      try {
        await post(`/users/${u.id}/reset-password`, { password: pw.input.value });
        m.close();
        toast(`Password reset. ${u.name} has been signed out everywhere.`, { type: 'success' });
      } catch (err) { if (err.data?.field) setFieldError(pw.input, err.message); else toastError(err); }
    },
  }, 'Reset password');
  const m = modal({ title: `Reset password for ${u.name}`, label: 'reset-password', body: pw.el, footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), btn] });
}
