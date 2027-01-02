// Sign-in and first-run setup screens.
import { passwordRules } from '../password.js';
import { h, icon } from '../dom.js';
import { get, post } from '../api.js';
import { setFieldError } from '../ui.js';
import { renderCodeStep, setupWizard } from '../twofa.js';

function brandSide() {
  return h('aside', { class: 'auth-side' },
    h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, icon('check')), 'Opsly'),
    h('div', {},
      h('h1', {}, 'Run every admin task in one secure place.'),
      h('ul', {},
        h('li', {}, icon('check'), 'Tasks, board and calendar views'),
        h('li', {}, icon('check'), 'Onboarding and offboarding templates'),
        h('li', {}, icon('check'), 'Full history and undo: nothing gets lost'),
        h('li', {}, icon('check'), 'Roles, audit log and account lockout'))),
    h('div', { class: 'small', style: 'opacity:.9;position:relative;z-index:1;max-width:420px' }, 'Your data is protected with secure sessions and an audit log no one can edit.'));
}

function passwordInput(name, autocomplete, label) {
  const input = h('input', { class: 'input', type: 'password', name, id: `f-${name}`, autocomplete, required: true, style: 'padding-right:52px' });
  const caps = h('div', { class: 'caps-warning', hidden: true }, 'Caps Lock is on');
  const toggle = h('button', {
    class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'Show password', 'aria-pressed': 'false',
    onclick: () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.setAttribute('aria-pressed', String(show));
      toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      toggle.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
    },
  }, icon('eye'));
  const onKey = (e) => { caps.hidden = !e.getModifierState?.('CapsLock'); };
  input.addEventListener('keyup', onKey);
  input.addEventListener('keydown', onKey);
  return { input, el: h('div', { class: 'field' }, h('label', { for: `f-${name}` }, label), h('div', { class: 'input-group' }, input, toggle), caps) };
}

function strength(pw) {
  let s = 0;
  if (pw.length >= 10) s += 1;
  if (pw.length >= 14) s += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s += 1;
  if (/\d/.test(pw)) s += 1;
  if (/[^A-Za-z0-9]/.test(pw)) s += 1;
  return s;
}

// noAccounts: opened from the setup screen, so this database has no accounts at all yet.
export function renderLogin(root, { onSuccess, message, notice, email: prefill = '', noAccounts = false }) {
  const email = h('input', { class: 'input', type: 'email', name: 'email', id: 'f-email', autocomplete: 'username', required: true, autofocus: true, value: prefill });
  const pw = passwordInput('password', 'current-password', 'Password');
  const errorBox = h('div', { class: 'banner banner-accent', role: 'alert', hidden: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Sign in');
  const remember = h('input', { type: 'checkbox', id: 'f-remember', name: 'remember', checked: false, 'data-testid': 'remember' });
  const requestBox = h('div', { class: 'auth-alt', hidden: true, 'data-testid': 'request-box' },
    h('span', { class: 'muted' }, "Don't have an account?"),
    h('button', { class: 'btn btn-outline btn-block', type: 'button', 'data-testid': 'request-link', onclick: () => renderRequestAccess(root, { onSuccess, email: email.value }) }, icon('users'), 'Request access'));
  const form = h('form', {
    class: 'auth-card', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      setFieldError(email, null);
      if (!email.value.trim()) { setFieldError(email, 'Enter your email.'); email.focus(); return; }
      if (!pw.input.value) { setFieldError(pw.input, 'Enter your password.'); pw.input.focus(); return; }
      btn.disabled = true; btn.textContent = 'Signing in…';
      try {
        const res = await post('/auth/login', { email: email.value, password: pw.input.value, remember: remember.checked });
        if (res.twoFactor) {
          renderCodeStep(form, {
            ticket: res.ticket, onSuccess,
            onRestart: (msg) => renderLogin(root, { onSuccess, message: msg }),
          });
          return;
        }
        onSuccess(res);
      } catch (err) {
        const text = noAccounts && err.status === 401
          ? 'No account with this email is saved in this Opsly. Your earlier data is stored in a different place. Do not create a new account yet; ask whoever set up your hosting to check where the data went.'
          : err.message;
        errorBox.className = 'banner banner-accent'; errorBox.setAttribute('role', 'alert');
        errorBox.replaceChildren(icon('alert'), h('span', {}, text));
        errorBox.hidden = false;
        pw.input.value = '';
        pw.input.focus();
        btn.disabled = false; btn.textContent = 'Sign in';
      }
    },
  },
  h('div', {}, h('h1', {}, 'Welcome back'), h('p', { class: 'sub' }, 'Sign in to your admin workspace.')),
  errorBox,
  h('div', { class: 'field' }, h('label', { for: 'f-email' }, 'Email'), email),
  pw.el,
  h('label', { class: 'check-row', for: 'f-remember' }, remember, h('span', {}, 'Keep me signed in on this device'), h('span', { class: 'muted small' }, ' (30 days)')),
  btn,
  h('button', { class: 'btn btn-ghost btn-sm link-btn', type: 'button', 'data-testid': 'forgot-link', onclick: () => renderForgot(root, { onSuccess, email: email.value }) }, 'Forgot password?'),
  noAccounts ? h('div', { class: 'auth-alt', 'data-testid': 'back-to-setup' },
    h('span', { class: 'muted' }, 'First time using Opsly here?'),
    h('button', { class: 'btn btn-outline btn-block', type: 'button', onclick: () => renderSetup(root, { onSuccess }) }, 'Create the first admin account')) : requestBox);
  // Shown only while the admin allows requests (People page), and never before anyone exists.
  if (!noAccounts) get('/auth/request-access/available').then((r) => { requestBox.hidden = !r.enabled; }).catch(() => {});
  root.replaceChildren(h('div', { class: 'auth-wrap' }, brandSide(), h('main', { class: 'auth-main' }, form)));
  if (message) { errorBox.replaceChildren(icon('alert'), h('span', {}, message)); errorBox.hidden = false; }
  if (noAccounts && !message && !notice) {
    errorBox.className = 'banner banner-brand'; errorBox.setAttribute('role', 'status');
    errorBox.replaceChildren(icon('info'), h('span', {}, 'This Opsly has no accounts saved yet. If you made one before, sign in to check. If it does not work, your data is stored somewhere else: do not create a new account until it is found.'));
    errorBox.hidden = false;
  }
  if (notice) { errorBox.className = 'banner banner-brand'; errorBox.setAttribute('role', 'status'); errorBox.replaceChildren(icon('check'), h('span', {}, notice)); errorBox.hidden = false; }
  if (prefill) pw.input.focus(); else email.focus();
}

/** "Request access": name, email and an optional note go to the admins; nothing opens until they approve. */
export function renderRequestAccess(root, { onSuccess, email: prefill = '' }) {
  const name = h('input', { class: 'input', name: 'name', id: 'f-name', autocomplete: 'name', required: true, maxlength: 80 });
  const email = h('input', { class: 'input', type: 'email', name: 'email', id: 'f-email', autocomplete: 'email', required: true, maxlength: 120, value: prefill });
  const note = h('textarea', { class: 'textarea', name: 'note', id: 'f-note', rows: 3, maxlength: 300, placeholder: 'e.g. I joined the accounts team this week.' });
  // Hidden from people (and from screen readers); simple bots fill it in.
  const trap = h('input', { name: 'website', type: 'text', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true', class: 'hp-field' });
  const box = h('div', { class: 'banner', role: 'status', hidden: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit', 'data-testid': 'request-send' }, 'Send request');
  const back = () => renderLogin(root, { onSuccess });
  const inputs = { name, email, note };
  const fields = h('div', { class: 'stack' },
    h('div', { class: 'field' }, h('label', { for: 'f-name' }, 'Your full name'), name),
    h('div', { class: 'field' }, h('label', { for: 'f-email' }, 'Your work email'), email, h('div', { class: 'field-hint' }, 'You will sign in with this email.')),
    h('div', { class: 'field' }, h('label', { for: 'f-note' }, 'Note for the admin (optional)'), note),
    trap, btn);
  const form = h('form', {
    class: 'auth-card', novalidate: true, 'data-testid': 'request-form',
    onsubmit: async (e) => {
      e.preventDefault();
      Object.values(inputs).forEach((i) => setFieldError(i, null));
      box.hidden = true;
      if (!name.value.trim()) { setFieldError(name, 'Enter your full name.'); name.focus(); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { setFieldError(email, 'Enter a valid email address, e.g. sara@company.com'); email.focus(); return; }
      btn.disabled = true; btn.textContent = 'Sending…';
      try {
        const res = await post('/auth/request-access', { name: name.value, email: email.value.trim(), note: note.value, website: trap.value });
        box.className = 'banner banner-brand'; box.replaceChildren(icon('check'), h('span', {}, res.message)); box.hidden = false;
        fields.hidden = true;
      } catch (err) {
        btn.disabled = false; btn.textContent = 'Send request';
        if (inputs[err.data?.field]) { setFieldError(inputs[err.data.field], err.message); inputs[err.data.field].focus(); return; }
        box.className = 'banner banner-accent'; box.replaceChildren(icon('alert'), h('span', {}, err.message)); box.hidden = false;
      }
    },
  },
  h('div', {}, h('h1', {}, 'Request access'), h('p', { class: 'sub' }, 'Tell the admin who you are. You can sign in once they approve your request.')),
  box, fields,
  h('button', { class: 'btn btn-ghost btn-sm link-btn', type: 'button', onclick: back }, icon('arrowLeft'), 'Back to sign in'));
  root.replaceChildren(h('div', { class: 'auth-wrap' }, brandSide(), h('main', { class: 'auth-main' }, form)));
  name.focus();
}

/** "Forgot password": asks for the sign-in email and sends a one-time link to it. */
export function renderForgot(root, { onSuccess, email: prefill = '' }) {
  const email = h('input', { class: 'input', type: 'email', name: 'email', id: 'f-email', autocomplete: 'username', required: true, value: prefill });
  const box = h('div', { class: 'banner', role: 'status', hidden: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit', 'data-testid': 'forgot-send' }, 'Send reset link');
  const back = () => renderLogin(root, { onSuccess });
  const show = (kind, text) => { box.className = `banner ${kind === 'error' ? 'banner-accent' : 'banner-brand'}`; box.replaceChildren(icon(kind === 'error' ? 'alert' : 'check'), h('span', {}, text)); box.hidden = false; };
  const form = h('form', {
    class: 'auth-card', novalidate: true, 'data-testid': 'forgot-form',
    onsubmit: async (e) => {
      e.preventDefault();
      setFieldError(email, null);
      box.hidden = true;
      if (!/^[^\s@]+@[^\s@]+$/.test(email.value.trim())) { setFieldError(email, 'Enter the email you sign in with.'); email.focus(); return; }
      btn.disabled = true; btn.textContent = 'Sending…';
      try {
        const res = await post('/auth/forgot', { email: email.value.trim() });
        show('ok', res.message);
        btn.textContent = 'Send again';
      } catch (err) {
        show('error', err.message);
        btn.textContent = 'Send reset link';
      } finally { btn.disabled = false; }
    },
  },
  h('div', {}, h('h1', {}, 'Forgot your password?'), h('p', { class: 'sub' }, 'Enter the email your admin added for you. We will send you a link to choose a new password.')),
  box,
  h('div', { class: 'field' }, h('label', { for: 'f-email' }, 'Email'), email),
  btn,
  h('button', { class: 'btn btn-ghost btn-sm link-btn', type: 'button', onclick: back }, icon('arrowLeft'), 'Back to sign in'));
  root.replaceChildren(h('div', { class: 'auth-wrap' }, brandSide(), h('main', { class: 'auth-main' }, form)));
  email.focus();
}

/** Page opened from the emailed link (#/reset?token=…): choose a new password. */
export async function renderReset(root, { token, onDone }) {
  const main = h('main', { class: 'auth-main' });
  root.replaceChildren(h('div', { class: 'auth-wrap' }, brandSide(), main));
  let account;
  try { account = await post('/auth/reset/check', { token }); } catch (err) {
    main.replaceChildren(h('div', { class: 'auth-card', 'data-testid': 'reset-invalid' },
      h('h1', {}, 'This link no longer works'), h('div', { class: 'banner banner-accent', role: 'alert' }, icon('alert'), h('span', {}, err.message)),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => onDone({ forgot: true }) }, 'Ask for a new link')));
    return;
  }
  const pw = passwordInput('new-password', 'new-password', 'New password');
  const pw2 = passwordInput('confirm-password', 'new-password', 'Type it again');
  const rules = passwordRules(pw.input, () => account.email);
  const errorBox = h('div', { class: 'banner banner-accent', role: 'alert', hidden: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit', 'data-testid': 'reset-save' }, 'Save new password');
  const form = h('form', {
    class: 'auth-card', novalidate: true, 'data-testid': 'reset-form',
    onsubmit: async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      setFieldError(pw.input, null); setFieldError(pw2.input, null);
      if (!rules.isValid()) { setFieldError(pw.input, 'The password does not meet every rule below.'); pw.input.focus(); return; }
      if (pw.input.value !== pw2.input.value) { setFieldError(pw2.input, 'The two passwords are different.'); pw2.input.focus(); return; }
      btn.disabled = true; btn.textContent = 'Saving…';
      try {
        await post('/auth/reset', { token, password: pw.input.value });
        onDone({ message: 'Your password was changed. Sign in with the new password.', email: account.email });
      } catch (err) {
        errorBox.replaceChildren(icon('alert'), h('span', {}, err.message));
        errorBox.hidden = false;
        btn.disabled = false; btn.textContent = 'Save new password';
      }
    },
  },
  h('div', {}, h('h1', {}, 'Choose a new password'), h('p', { class: 'sub' }, `For ${account.email}`)),
  errorBox, pw.el, rules.el, pw2.el, btn);
  main.replaceChildren(form);
  pw.input.focus();
}

/** Full-page setup when the organisation requires two-step sign-in and this person has not set it up. */
export function renderForced2fa(root, { user, onDone, onSignOut }) {
  const card = h('div', { class: 'auth-card auth-card-wide' },
    h('div', {}, h('h1', {}, 'Set up two-step sign-in'), h('p', { class: 'sub' }, `Signed in as ${user.email}`)),
    setupWizard({ forced: true, onDone }),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: onSignOut }, icon('logout'), 'Sign out'));
  root.replaceChildren(h('div', { class: 'auth-wrap' }, brandSide(), h('main', { class: 'auth-main' }, card)));
}

export function renderSetup(root, { onSuccess, needsCode = false }) {
  const code = needsCode ? h('input', { class: 'input', name: 'setup_code', id: 'f-setup-code', autocomplete: 'off', required: true, maxlength: 40, placeholder: 'e.g. kf7m-29xq-pt4h', 'data-testid': 'setup-code' }) : null;
  const name = h('input', { class: 'input', name: 'name', id: 'f-name', autocomplete: 'name', required: true, autofocus: true, maxlength: 80 });
  const email = h('input', { class: 'input', type: 'email', name: 'email', id: 'f-email', autocomplete: 'username', required: true, maxlength: 120 });
  const pw = passwordInput('password', 'new-password', 'Create a password');
  const meter = h('div', { class: 'pw-meter', 'aria-hidden': 'true' }, h('span', { style: 'width:0' }));
  const meterText = h('div', { class: 'field-hint' }, 'At least 10 characters with letters and numbers.');
  pw.input.addEventListener('input', () => {
    const s = strength(pw.input.value);
    const bar = meter.firstChild;
    bar.style.width = `${(s / 5) * 100}%`;
    bar.style.background = s >= 4 ? 'var(--brand)' : 'var(--accent)';
    meterText.textContent = ['Too short', 'Weak', 'Okay', 'Good', 'Strong', 'Very strong'][s];
  });
  const rules = passwordRules(pw.input, () => email.value);
  email.addEventListener('input', rules.update);
  pw.el.append(meter, meterText, rules.el);
  const inputs = { name, email, password: pw.input, ...(code ? { setup_code: code } : {}) };
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Create admin account');
  const form = h('form', {
    class: 'auth-card', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      Object.values(inputs).forEach((i) => setFieldError(i, null));
      btn.disabled = true;
      try {
        const res = await post('/setup', { name: name.value, email: email.value, password: pw.input.value, ...(code ? { setup_code: code.value } : {}) });
        onSuccess(res);
      } catch (err) {
        btn.disabled = false;
        const target = inputs[err.data?.field] || name;
        setFieldError(target, err.message);
        target.focus();
      }
    },
  },
  h('div', {}, h('h1', {}, 'Set up Opsly'), h('p', { class: 'sub' }, 'Create the first admin account for your company.')),
  code ? h('div', { class: 'field' }, h('label', { for: 'f-setup-code' }, 'Setup code'), code,
    h('div', { class: 'field-hint' }, 'The data was reset. Enter the code that was shown to the person who reset it.')) : null,
  h('div', { class: 'field' }, h('label', { for: 'f-name' }, 'Your name'), name),
  h('div', { class: 'field' }, h('label', { for: 'f-email' }, 'Work email'), email),
  pw.el,
  btn,
  h('div', { class: 'auth-alt', 'data-testid': 'setup-signin' },
    h('span', { class: 'muted' }, 'Already have an account?'),
    h('button', { class: 'btn btn-outline btn-block', type: 'button', 'data-testid': 'setup-signin-link', onclick: () => renderLogin(root, { onSuccess, noAccounts: true, email: email.value }) }, 'Sign in')));
  root.replaceChildren(h('div', { class: 'auth-wrap' }, brandSide(), h('main', { class: 'auth-main' }, form)));
  (code ?? name).focus();
}
