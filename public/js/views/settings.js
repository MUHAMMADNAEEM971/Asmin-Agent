import { h, icon, avatar, timeAgo, fmtDateTime } from '../dom.js';
import { get, post, patch, put, del } from '../api.js';
import { state, isManager, canManage, isAdmin, setOptions, roleName } from '../state.js';
import { EXPORTS } from './import.js';
import { setupWizard, backupCodesView } from '../twofa.js';
import { toast, toastError, setFieldError, field, modal } from '../ui.js';
import { passwordRules } from '../password.js';
import { applyTheme, currentThemePref, showShortcuts, signOut } from '../shell.js';
import { isStandalone, isIOS, canPrompt, promptInstall, onInstallChange } from '../install.js';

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
          h('div', { style: 'flex:1;min-width:160px' }, h('h2', {}, me.name), h('div', { class: 'muted', style: 'overflow-wrap:anywhere' }, me.email), h('span', { class: 'chip chip-brand' }, roleName(me))),
          h('button', { class: 'btn btn-outline', type: 'button', onclick: signOut }, icon('logout'), 'Sign out')),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Appearance'), themeSeg),
        installSection(),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Change password'),
          h('div', { class: 'form-grid' },
            field('Current password', cur),
            field('New password', nxt, nxtRules.el)),
          h('div', {}, pwBtn)),
        twoFactorSection(),
        devicesSection(),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Backup & export'),
          h('p', { class: 'muted', style: 'margin:0' }, 'Download a copy of all tasks at any time, in any format. To bring tasks in, use Import & export.'),
          h('div', { class: 'row-gap' },
            EXPORTS.map((x) => h('a', { class: 'btn btn-outline btn-sm', href: `/api/export?format=${x.format}`, download: '' }, icon('download'), x.name)),
            h('a', { class: 'btn btn-outline btn-sm', href: '/api/export/tasks.json', download: '' }, icon('download'), 'Full backup (incl. trash)')),
          h('a', { class: 'btn btn-ghost btn-sm', href: '#/import' }, icon('upload'), 'Import tasks…')),
        listsSection(),
        canManage() ? alertsSection() : null,
        isAdmin() ? storageSection() : null,
        state.me.superAdmin ? startFreshSection() : null,
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Keyboard shortcuts'),
          h('div', {}, h('button', { class: 'btn btn-outline', type: 'button', onclick: showShortcuts }, icon('keyboard'), 'Show shortcuts')))));
  },
};

/** Your signed-in devices (sign out one or all others) and your last sign-ins, so you can spot anything odd. */
function devicesSection() {
  const sec = h('section', { class: 'card card-pad', style: 'display:grid;gap:12px', 'data-testid': 'devices-section' }, h('h2', {}, 'Where you are signed in'), h('div', { class: 'spinner' }));
  const draw = async () => {
    let sessions; let logins;
    try { [sessions, logins] = await Promise.all([get('/me/sessions'), get('/me/logins')]); } catch (err) { sec.replaceChildren(h('h2', {}, 'Where you are signed in'), h('p', { class: 'field-error' }, err.message)); return; }
    const others = sessions.filter((s) => !s.current).length;
    const list = h('ul', { class: 'rec-list', 'data-testid': 'my-devices' }, sessions.map((s) => h('li', { 'data-current': String(s.current) },
      h('span', {}, h('b', {}, s.device), s.current ? h('span', { class: 'chip chip-brand', style: 'margin-left:6px' }, 'This device') : null,
        h('div', { class: 'muted small' }, `${s.ip ?? 'unknown address'} · active ${timeAgo(s.last_seen)}${s.remember ? ' · kept signed in' : ''}`)),
      s.current ? null : h('button', {
        class: 'btn btn-sm btn-outline', type: 'button', 'aria-label': `Sign out ${s.device}`,
        onclick: async () => { try { await del(`/me/sessions/${s.id}`); toast(`${s.device} signed out`, { type: 'success' }); } catch (err) { toastError(err); } draw(); },
      }, 'Sign out'))));
    const signOutOthers = others ? h('button', {
      class: 'btn btn-outline', type: 'button', 'data-testid': 'sign-out-others',
      onclick: async () => { try { const r = await post('/me/sessions/sign-out-others'); toast(`Signed out of ${r.signedOut} other device${r.signedOut === 1 ? '' : 's'}`, { type: 'success' }); } catch (err) { toastError(err); } draw(); },
    }, icon('logout'), 'Sign out all other devices') : null;
    const recent = logins.slice(0, 8);
    sec.replaceChildren(h('h2', {}, 'Where you are signed in'), list, signOutOthers,
      h('details', { 'data-testid': 'my-logins' }, h('summary', {}, 'Recent sign-ins'),
        recent.length ? h('ul', { class: 'rec-list' }, recent.map((r) => h('li', {},
          h('span', {}, h('b', { class: r.ok ? '' : 'warn-text' }, r.result), ` · ${r.device}`, r.reason ? h('span', { class: 'muted' }, ` · ${r.reason}`) : null),
          h('span', { class: 'muted small' }, `${fmtDateTime(r.at)} · ${r.ip ?? ''}`)))) : h('p', { class: 'muted small' }, 'No sign-ins recorded yet.'),
        h('p', { class: 'muted small' }, 'Something you do not recognise? Change your password above: that signs out every other device.')));
  };
  draw();
  return sec;
}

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
        !o.builtin && canManage() ? h('span', { class: 'opt-actions' },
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
  m.el.classList.add('modal-twofa'); // room for the big QR code next to the steps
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

/** Install Opsly as an app (own icon, full screen, no browser bar). */
export function installSection() {
  const sec = h('section', { class: 'card card-pad', style: 'display:grid;gap:12px', 'data-testid': 'install-section' });
  const draw = () => {
    const body = isStandalone()
      ? [h('p', { class: 'muted', style: 'margin:0' }, icon('check'), ' Opsly is installed on this device.')]
      : canPrompt()
        ? [h('p', { class: 'muted', style: 'margin:0' }, 'Open Opsly from its own icon, full screen, like any other app. Updates arrive by themselves.'),
          h('div', {}, h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'install-btn', onclick: async () => { if (await promptInstall()) toast('Opsly is being installed.', { type: 'success' }); draw(); } }, icon('download'), 'Install app'))]
        : isIOS()
          ? [h('ol', { class: 'small', style: 'margin:0;padding-left:18px;display:grid;gap:4px' },
            h('li', {}, 'Open this page in Safari.'), h('li', {}, 'Tap the Share button.'), h('li', {}, 'Tap "Add to Home Screen", then "Add".'))]
          : [h('p', { class: 'muted small', style: 'margin:0' }, 'In Chrome or Edge, open the browser menu and choose "Install Opsly" (or "Add to Home screen" on Android).')];
    sec.replaceChildren(h('h2', {}, 'Install the app'), ...body);
  };
  draw();
  onInstallChange(draw);
  return sec;
}

/** Admins: where the data is kept, and whether it survived restarts and updates. */
const ALERT_TYPES = [
  ['warranty', 'Warranties ending', '30 days and 7 days before, and when it has ended. To admins and managers.'],
  ['stock', 'Supplies running low', 'When an item reaches its reorder level; again after it is restocked and runs low. To admins and managers.'],
  ['bills', 'Bills due', '3 days before, on the due date, and when overdue. To people with Expenses access.'],
];
function alertsSection() {
  const sec = h('section', { class: 'card card-pad', style: 'display:grid;gap:10px', 'data-testid': 'alerts-section' }, h('h2', {}, 'Bell alerts'), h('div', { class: 'spinner' }));
  const zone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();
  const draw = (cfg) => sec.replaceChildren(h('h2', {}, 'Bell alerts'),
    h('p', { class: 'muted small' }, 'Opsly checks every few minutes and tells people in the bell once per stage, so nothing is repeated.'),
    ...ALERT_TYPES.map(([k, label, hint]) => h('label', { class: 'switch-row' },
      h('input', {
        type: 'checkbox', checked: cfg[k], disabled: !cfg.canEdit, 'data-testid': `alert-${k}`,
        onchange: async (e) => {
          try {
            const r = await put('/alerts/settings', { [k]: e.target.checked, timezone: zone });
            const n = Object.values(r.sentNow).reduce((a, b) => a + b, 0);
            toast(e.target.checked ? (n ? `${label}: on. ${n} alert${n === 1 ? '' : 's'} sent now.` : `${label}: on`) : `${label}: off`, { type: 'success' });
            draw(r);
          } catch (err) { toastError(err); e.target.checked = !e.target.checked; }
        },
      }),
      h('span', {}, h('b', {}, label), h('span', { class: 'muted small', style: 'display:block' }, hint)))),
    h('p', { class: 'muted small' }, cfg.canEdit ? `Dates use ${cfg.timezone}.` : 'Only an admin can change these.'));
  get('/alerts/settings').then(draw).catch((err) => sec.replaceChildren(h('h2', {}, 'Bell alerts'), h('p', { class: 'field-error' }, err.message)));
  return sec;
}

/** Super Admin: clear the company's work data (after trying Opsly with made-up data). Backup first. */
function startFreshSection() {
  const open = () => {
    const pw = h('input', { class: 'input', type: 'password', name: 'password', autocomplete: 'current-password', 'data-testid': 'clear-password' });
    const go = h('button', { class: 'btn btn-danger', type: 'button', 'data-testid': 'clear-confirm', onclick: async () => {
      setFieldError(pw, null);
      if (!pw.value) { setFieldError(pw, 'Enter your password.'); pw.focus(); return; }
      go.disabled = true;
      try {
        const r = await post('/system/clear-data', { password: pw.value, everything: all.checked });
        if (r.everything) {
          state.factoryReset = true;
          // Everyone is signed out now. Show the one-time code for the new first account.
          m.el.querySelector('.modal-body')?.replaceChildren(
            h('p', {}, h('b', {}, 'Everything was removed.'), ` A backup was saved on the server first (${r.backup ?? 'backup'}).`),
            h('p', {}, 'Write down this setup code. You need it to create the first account again:'),
            h('div', { class: 'share-box', 'data-testid': 'clear-setup-code' }, r.setupCode),
            h('p', { class: 'muted small' }, 'Without this code nobody can create an account on the empty site.'));
          m.el.querySelector('.modal-foot')?.replaceChildren(
            h('button', { class: 'btn btn-outline', type: 'button', onclick: () => navigator.clipboard?.writeText(r.setupCode).then(() => toast('Code copied'), () => {}) }, icon('copy'), 'Copy code'),
            h('button', { class: 'btn btn-primary', type: 'button', 'data-testid': 'clear-go-setup', onclick: () => { location.hash = ''; location.reload(); } }, 'Go to setup'));
          return;
        }
        m.close();
        toast(`Cleared ${r.removed} records. A backup was saved first. Reloading…`, { type: 'success' });
        setTimeout(() => { location.hash = '#/home'; location.reload(); }, 1500);
      } catch (err) {
        go.disabled = false;
        if (err.data?.field === 'password') { setFieldError(pw, err.message); pw.focus(); } else toastError(err);
      }
    } }, icon('trash'), 'Delete');
    const all = h('input', { type: 'checkbox', name: 'everything', 'data-testid': 'clear-everything' });
    const allNote = h('p', { class: 'muted small', hidden: true }, 'Also removes every account (yours too) and the audit log. Everyone is signed out and the site goes back to "Set up Opsly". You get a one-time setup code to create the first account again.');
    all.addEventListener('change', () => { allNote.hidden = !all.checked; go.lastChild.textContent = all.checked ? 'Delete everything' : 'Delete'; });
    const m = modal({
      title: 'Clear all company data?', label: 'clear-data',
      body: [
        h('p', {}, 'This deletes every task, expense, employee, asset, office request, supply, bill, vendor, announcement, saved report and bell notification, with their history.'),
        h('p', { class: 'muted small' }, 'Kept: all people accounts and their passwords, settings, your lists, report schedules and the audit log. A full copy of the database, and all uploaded files, are saved on the server first, so this can be undone by restoring that backup.'),
        h('label', { class: 'check-row' }, all, h('span', {}, h('b', {}, 'Remove everything, including all accounts'), ' (start completely from zero)')),
        allNote,
        field('Your password', pw),
      ],
      footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close() }, 'Cancel'), go],
    });
    setTimeout(() => pw.focus(), 50);
  };
  return h('section', { class: 'card card-pad', style: 'display:grid;gap:10px', 'data-testid': 'start-fresh' },
    h('h2', {}, 'Start fresh'),
    h('p', { class: 'muted small', style: 'margin:0' }, 'Remove all trial or wrong data and start again: tasks, expenses, employees, assets, office tools and reports. People accounts, settings and the audit log stay. A backup is saved first.'),
    h('div', {}, h('button', { class: 'btn btn-outline', type: 'button', 'data-testid': 'start-fresh-open', onclick: open }, icon('trash'), 'Clear company data…')));
}

function storageSection() {
  const sec = h('section', { class: 'card card-pad', style: 'display:grid;gap:10px', 'data-testid': 'storage-section' }, h('h2', {}, 'Data storage'), h('div', { class: 'spinner' }));
  get('/system/storage').then((s) => {
    const kb = s.sizeBytes == null ? 'unknown' : s.sizeBytes > 1048576 ? `${(s.sizeBytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(s.sizeBytes / 1024))} KB`;
    const when = (t) => (t ? new Date(t).toLocaleString() : 'unknown');
    const safe = s.persistent !== false;
    sec.replaceChildren(h('h2', {}, 'Data storage'),
      h('div', { class: `banner ${safe ? 'banner-brand' : 'banner-accent'}`, role: 'status' }, icon(safe ? 'shield' : 'alert'),
        h('span', {}, safe ? 'The database is outside the app folder, so updates keep your data.' : 'The database is inside the app folder: an update can replace it. Set DB_PATH=~/asmin-data/asmin.db in the hosting settings.')),
      h('dl', { class: 'kv small' },
        h('dt', {}, 'Database file'), h('dd', { 'data-testid': 'storage-path' }, s.dbPath ?? 'not reported'),
        h('dt', {}, 'Size'), h('dd', {}, kb),
        h('dt', {}, 'Server starts with this data'), h('dd', { 'data-testid': 'storage-restarts' }, String(s.restarts || '—')),
        h('dt', {}, 'First started'), h('dd', {}, when(s.firstStart)),
        h('dt', {}, 'Last started'), h('dd', {}, when(s.lastStart)),
        h('dt', {}, 'Data ID'), h('dd', { 'data-testid': 'storage-data-id' }, s.dataId ?? '—'),
        h('dt', {}, 'Daily backups'), h('dd', { 'data-testid': 'storage-backups' }, s.backups?.length ? `${s.backups.length} kept, newest ${s.backups[0].name.slice(6, 16)}` : 'none yet'),
        h('dt', {}, 'Version'), h('dd', {}, s.build)),
      h('a', { class: 'btn btn-outline btn-wrap', href: '/api/system/backup', download: '', 'data-testid': 'download-db-backup' }, icon('download'), 'Download full database backup'),
      h('a', { class: 'btn btn-outline btn-wrap', href: '/api/system/backup-with-files', download: '', 'data-testid': 'download-files-backup' }, icon('download'), 'Download database and uploaded files (.zip)'),
      h('p', { class: 'muted small', style: 'margin:0' }, 'Daily backups cover the database. Keep a copy of the .zip too: it also holds attachments, receipts, employee documents and bill invoices.'),
      h('p', { class: 'muted small', style: 'margin:0' }, '"Data ID" never changes for the same database, and "Server starts" goes up after each update or restart. A backup is saved in the backups folder next to the database every day.'));
  }).catch((err) => sec.replaceChildren(h('h2', {}, 'Data storage'), h('p', { class: 'field-error' }, err.message)));
  return sec;
}
