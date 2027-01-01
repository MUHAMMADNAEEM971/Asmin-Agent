import { h, icon, avatar } from '../dom.js';
import { get, post, patch } from '../api.js';
import { state, setUsers } from '../state.js';
import { modal, confirmDialog, toast, toastError, setFieldError, field, fieldId, popupMenu } from '../ui.js';
import { loading } from '../components.js';
import { passwordRules, generatePassword } from '../password.js';

export const ROLE_LABEL = { admin: 'Admin', manager: 'Manager', member: 'Employee', viewer: 'CEO (view only)' };
const ROLE_HELP = {
  super: 'The owner: everything an admin can do, plus adding, changing and switching off admins. There is always at least one.',
  admin: 'Full control: people, security, audit log, permanent delete. Only a Super Admin can add or change admins.',
  manager: 'Can edit and delete any task.',
  member: 'Can create tasks and edit the ones they created or are assigned.',
  viewer: 'Sees everything a manager sees (tasks, reports, dashboard, employees, assets, expenses, office) but cannot change anything. For a CEO or owner who wants to check without asking for reports.',
};

const ACCESS_LABEL = { none: 'No access', view: 'Can view', edit: 'Can edit' };
const ACCESS_HELP = 'Expenses: "Can view" sees the expense sheet, charts and receipts and can download them, but cannot add, edit or delete anything.';
const defaultAccess = (role) => (role === 'member' ? 'none' : role === 'viewer' ? 'view' : 'edit');

function accessSelect(value, attrs = {}) {
  return h('select', { class: 'select', ...attrs }, Object.entries(ACCESS_LABEL).map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
}

export default {
  title: 'People',
  async render(el) {
    const tbody = h('tbody', {});
    const requests = h('div', {});
    el.append(
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'People'), h('div', { class: 'muted small' }, 'Add teammates and control what each person can do.')),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => addUser(load) }, icon('plus'), 'Add person')),
      requests,
      h('div', { class: 'card table-wrap cards' }, h('table', { class: 'table', 'data-testid': 'users-table' },
        h('thead', {}, h('tr', {}, ['Person', 'Role', 'Expenses', 'Status', ''].map((x) => h('th', { scope: 'col' }, x)))), tbody)),
      h('div', { class: 'card card-pad', style: 'margin-top:16px' }, h('h3', {}, 'Roles'),
        h('ul', { class: 'small', style: 'margin:8px 0 0;padding-left:18px' }, Object.entries(ROLE_HELP).map(([r, t]) => h('li', {}, h('b', {}, r === 'super' ? 'Super Admin' : ROLE_LABEL[r]), `: ${t}`))),
        h('p', { class: 'small muted', style: 'margin:10px 0 0' }, ACCESS_HELP, ' Admins can always edit. New managers start with "Can edit", new members with "No access".')));
    tbody.append(h('tr', {}, h('td', { colspan: 5 }, loading())));

    async function loadRequests() {
      const r = await get('/access-requests');
      const toggle = h('input', {
        type: 'checkbox', id: 'req-enabled', checked: r.enabled, 'data-testid': 'requests-enabled',
        onchange: async (e) => {
          try { await post('/access-requests/settings', { enabled: e.target.checked }); toast(e.target.checked ? 'People can request access from the sign-in page' : 'Request access is switched off', { type: 'success' }); }
          catch (err) { toastError(err); }
          loadRequests();
        },
      });
      const head = h('div', { class: 'req-head' },
        h('h3', {}, r.pending.length ? `Waiting for approval (${r.pending.length})` : 'Access requests'),
        h('label', { class: 'switch-row small', for: 'req-enabled' }, toggle, 'Show "Request access" on the sign-in page'));
      const rows = r.pending.map((q) => h('div', { class: 'req-row', 'data-testid': 'access-request', 'data-request-email': q.email },
        avatar({ name: q.name }),
        h('div', { class: 'req-who' }, h('b', {}, q.name), h('div', { class: 'muted small' }, q.email, ' · asked ', new Date(q.created_at).toLocaleDateString()),
          q.note ? h('div', { class: 'small' }, `"${q.note}"`) : null),
        h('div', { class: 'req-actions' },
          h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => addUser(() => { load(); loadRequests(); }, { request: q }) }, icon('check'), 'Approve'),
          h('button', {
            class: 'btn btn-sm btn-outline', type: 'button',
            onclick: async () => {
              const ok = await confirmDialog({ title: `Reject ${q.name}?`, message: `${q.email} will not get an account. They are not told, and can ask again after a day.`, confirmLabel: 'Reject', danger: true });
              if (!ok) return;
              try { await post(`/access-requests/${q.id}/reject`); toast(`Request from ${q.name} rejected`, { type: 'success' }); } catch (err) { toastError(err); }
              loadRequests();
            },
          }, 'Reject'))));
      requests.replaceChildren(h('section', { class: `card card-pad ${r.pending.length ? 'req-card' : ''}`, style: 'margin-bottom:16px', 'data-testid': 'access-requests' }, head,
        rows.length ? h('div', { style: 'margin-top:8px' }, rows)
          : h('p', { class: 'muted small', style: 'margin:8px 0 0' }, r.enabled ? 'No requests waiting. People without an account can press "Request access" on the sign-in page; you approve them here.' : 'Switched off: only you can add people.')));
    }

    async function load() {
      const users = await get('/users');
      setUsers(users);
      const meSuper = Boolean(state.me.superAdmin);
      tbody.replaceChildren(...users.map((u) => {
        const self = u.id === state.me.id;
        // Plain admins manage managers and employees; admins are managed by a Super Admin.
        const canManage = !self && (u.role !== 'admin' || meSuper);
        return h('tr', { 'data-user-email': u.email },
          h('td', {}, h('div', { style: 'display:flex;gap:10px;align-items:center' }, avatar(u),
            h('div', {}, h('div', {}, h('b', {}, u.name), self ? h('span', { class: 'chip chip-brand', style: 'margin-left:6px' }, 'You') : null,
              u.superAdmin ? h('span', { class: 'chip chip-strong', style: 'margin-left:6px', 'data-testid': 'super-chip' }, 'Super Admin') : null), h('div', { class: 'muted small' }, u.email)))),
          h('td', { 'data-label': 'Role' }, h('select', {
            class: 'select', style: 'width:auto', 'aria-label': `Role for ${u.name}`, disabled: !canManage,
            title: !self && !canManage ? 'Only a Super Admin can change an admin' : undefined,
            onchange: async (e) => {
              try { await patch(`/users/${u.id}`, { role: e.target.value }); toast(`${u.name} is now ${ROLE_LABEL[e.target.value]}`, { type: 'success' }); }
              catch (err) { toastError(err); }
              load();
            },
          }, ['admin', 'manager', 'member', 'viewer'].map((r) => h('option', { value: r, selected: u.role === r, disabled: r === 'admin' && !meSuper && u.role !== 'admin' }, ROLE_LABEL[r])))),
          h('td', { 'data-label': 'Expenses' }, accessSelect(u.expenseAccess, {
            style: 'width:auto', 'aria-label': `Expenses access for ${u.name}`, 'data-testid': 'expense-access',
            disabled: u.role === 'admin', title: u.role === 'admin' ? 'Admins can always edit expenses' : ACCESS_HELP,
            onchange: async (e) => {
              try { await patch(`/users/${u.id}`, { expense_access: e.target.value }); toast(`${u.name}: Expenses ${ACCESS_LABEL[e.target.value].toLowerCase()}`, { type: 'success' }); }
              catch (err) { toastError(err); }
              load();
            },
          })),
          h('td', { 'data-label': 'Status' }, h('span', { class: u.active ? 'chip chip-brand' : 'chip chip-accent' }, u.active ? 'Active' : 'Deactivated'), ' ',
            u.locked ? [h('span', { class: 'chip chip-accent', 'data-testid': 'locked-chip' }, icon('lock'), 'Locked'), ' '] : null,
            h('span', { class: u.twoFactor ? 'chip chip-brand' : 'chip', title: u.twoFactor ? 'Signs in with a code from their phone' : 'Password only', 'data-testid': 'twofa-chip' }, icon('shield'), u.twoFactor ? '2-step on' : '2-step off')),
          h('td', { style: 'text-align:right' }, !canManage ? null : [
            u.locked ? h('button', {
              class: 'btn btn-sm btn-primary', type: 'button', 'data-testid': 'unlock-user',
              onclick: async () => { try { await post(`/users/${u.id}/unlock`); toast(`${u.name} can sign in again`, { type: 'success' }); } catch (err) { toastError(err); } load(); },
            }, icon('lock'), 'Unlock') : null,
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
            h('button', {
              class: 'btn btn-sm btn-ghost btn-icon', type: 'button', 'aria-label': `More for ${u.name}`, 'data-testid': 'user-more',
              onclick: (e) => popupMenu(e.currentTarget, [
                { label: 'Sign out all their devices', icon: 'logout', onClick: () => signOutUser(u) },
                meSuper && u.role === 'admin' && u.active && !u.superAdmin ? { label: 'Make Super Admin', icon: 'shield', onClick: () => setSuper(u, true) } : null,
                meSuper && u.superAdmin ? { label: 'Remove Super Admin', icon: 'shield', onClick: () => setSuper(u, false) } : null,
              ]),
            }, icon('more')),
          ]));
      }));
    }
    async function signOutUser(u) {
      const ok = await confirmDialog({ title: `Sign out ${u.name} everywhere?`, message: 'Every phone and computer they are signed in on will need their password again. Use this if a device was lost or shared.', confirmLabel: 'Sign out everywhere' });
      if (!ok) return;
      try { const r = await post(`/users/${u.id}/sign-out`); toast(r.signedOut ? `${u.name} signed out of ${r.signedOut} device${r.signedOut === 1 ? '' : 's'}` : `${u.name} was not signed in anywhere`, { type: 'success' }); } catch (err) { toastError(err); }
    }
    async function setSuper(u, grant) {
      const ok = await confirmDialog({
        title: grant ? `Make ${u.name} a Super Admin?` : `Remove Super Admin from ${u.name}?`,
        message: grant ? 'They will be able to add, change and switch off admins, including you.' : 'They stay an admin but can no longer add or change admins.',
        confirmLabel: grant ? 'Make Super Admin' : 'Remove', danger: !grant,
      });
      if (!ok) return;
      try { await post(`/users/${u.id}/super-admin`, { grant }); toast(grant ? `${u.name} is now a Super Admin` : `${u.name} is no longer a Super Admin`, { type: 'success' }); } catch (err) { toastError(err); }
      load();
    }
    await Promise.all([load(), loadRequests()]);
  },
};

/** After adding someone (or resetting a password): everything they need to sign in, ready to send. */
export function shareSignIn({ name, email, password, role }) {
  const link = `${location.origin}/`;
  const text = [`Hi ${name.split(' ')[0]}, your Opsly account is ready${role === 'viewer' ? ' (view only)' : ''}.`, '',
    `Open: ${link}`, `Email: ${email}`, `Temporary password: ${password}`, '',
    'Type the password exactly as written (small letters, numbers and dashes). You can change it in Settings after you sign in.'].join('\n');
  const box = h('pre', { class: 'share-box', 'data-testid': 'share-signin-text' }, text);
  const copy = h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'share-signin-copy', onclick: async () => {
    try { await navigator.clipboard.writeText(text); toast('Copied. Paste it in WhatsApp, SMS or email.', { type: 'success' }); }
    catch { const r = document.createRange(); r.selectNodeContents(box); getSelection().removeAllRanges(); getSelection().addRange(r); toast('Select the text and copy it.'); }
  } }, icon('copy'), 'Copy message');
  const share = navigator.share ? h('button', { class: 'btn btn-outline', type: 'button', onclick: () => navigator.share({ text }).catch(() => {}) }, icon('upload'), 'Share…') : null;
  const m = modal({
    title: `Send ${name.split(' ')[0]} their sign-in details`, label: 'share-signin',
    body: [h('p', { class: 'muted small' }, 'Send this privately. They open the link, type the email and password, and they are in.'), box],
    footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Done'), share, copy],
  });
}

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
      h('div', { class: 'field-hint' }, 'A strong password is filled in for you. You can also type your own. They can change it in Settings, or use "Forgot password?" on the sign-in page.'),
      rules.el),
  };
}

function addUser(onDone, { request = null } = {}) {
  const name = h('input', { class: 'input', name: 'name', autofocus: true, maxlength: 80, autocomplete: 'off', value: request?.name ?? '' });
  // From a request the email is fixed: it is the address the person asked with.
  const email = h('input', { class: 'input', name: 'email', type: 'email', maxlength: 120, autocomplete: 'off', value: request?.email ?? '', readonly: Boolean(request) });
  const role = h('select', { class: 'select', name: 'role' }, ['member', 'manager', 'viewer', ...(state.me.superAdmin ? ['admin'] : [])].map((r) => h('option', { value: r }, ROLE_LABEL[r])));
  const hint = h('div', { class: 'field-hint' }, ROLE_HELP.member);
  const access = accessSelect('none', { name: 'expense_access', 'data-testid': 'new-expense-access' });
  let accessTouched = false;
  access.addEventListener('change', () => { accessTouched = true; });
  const accessWrap = field('Expenses access', access, h('div', { class: 'field-hint' }, ACCESS_HELP));
  role.addEventListener('change', () => {
    hint.textContent = ROLE_HELP[role.value];
    accessWrap.hidden = role.value === 'admin';
    if (!accessTouched) access.value = defaultAccess(role.value);
  });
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
        const res = await post('/users', { name: name.value, email: email.value, role: role.value, password: pw.input.value, ...(role.value === 'admin' ? {} : { expense_access: access.value }), ...(request ? { access_request_id: request.id } : {}) });
        m.close();
        shareSignIn({ name: name.value.trim(), email: email.value.trim().toLowerCase(), password: pw.input.value, role: role.value });
        toast(request ? (res.approvalEmailed ? `${name.value.trim()} approved. They got an email and can sign in.` : `${name.value.trim()} approved. Share the temporary password with them privately.`) : `${name.value.trim()} added`, { type: 'success' });
        onDone();
      } catch (err) {
        btn.disabled = false;
        if (err.data?.field && inputs[err.data.field]) { setFieldError(inputs[err.data.field], err.message); inputs[err.data.field].focus(); }
        else toastError(err);
      }
    },
  }, request ? 'Approve and add' : 'Add person');
  const m = modal({
    title: request ? `Approve ${request.name}` : 'Add a person', label: 'add-user',
    body: [
      request ? h('div', { class: 'banner banner-brand' }, icon('users'), h('span', {}, `Asked to join on ${new Date(request.created_at).toLocaleDateString()}. Choose what they can do.`, request.note ? ` Their note: "${request.note}"` : '')) : null,
      field('Full name', name),
      field('Work email', email),
      field('Role', role, hint),
      accessWrap,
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
        shareSignIn({ name: u.name, email: u.email, password: pw.input.value, role: u.role });
        toast(`Password reset. ${u.name} has been signed out everywhere.`, { type: 'success' });
      } catch (err) { if (err.data?.field) setFieldError(pw.input, err.message); else toastError(err); }
    },
  }, 'Reset password');
  const m = modal({ title: `Reset password for ${u.name}`, label: 'reset-password', body: pw.el, footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), btn] });
}
