// Sign-in and first-run setup screens.
import { passwordRules } from '../password.js';
import { h, icon } from '../dom.js';
import { post } from '../api.js';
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

export function renderLogin(root, { onSuccess, message }) {
  const email = h('input', { class: 'input', type: 'email', name: 'email', id: 'f-email', autocomplete: 'username', required: true, autofocus: true });
  const pw = passwordInput('password', 'current-password', 'Password');
  const errorBox = h('div', { class: 'banner banner-accent', role: 'alert', hidden: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Sign in');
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
        const res = await post('/auth/login', { email: email.value, password: pw.input.value });
        if (res.twoFactor) {
          renderCodeStep(form, {
            ticket: res.ticket, onSuccess,
            onRestart: (msg) => renderLogin(root, { onSuccess, message: msg }),
          });
          return;
        }
        onSuccess(res);
      } catch (err) {
        errorBox.replaceChildren(icon('alert'), h('span', {}, err.message));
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
  btn,
  h('p', { class: 'muted small', style: 'margin:0' }, 'Forgot your password? Ask your admin to reset it.'));
  root.replaceChildren(h('div', { class: 'auth-wrap' }, brandSide(), h('main', { class: 'auth-main' }, form)));
  if (message) { errorBox.replaceChildren(icon('alert'), h('span', {}, message)); errorBox.hidden = false; }
  email.focus();
}

/** Full-page setup when the organisation requires two-step sign-in and this person has not set it up. */
export function renderForced2fa(root, { user, onDone, onSignOut }) {
  const card = h('div', { class: 'auth-card auth-card-wide' },
    h('div', {}, h('h1', {}, 'Set up two-step sign-in'), h('p', { class: 'sub' }, `Signed in as ${user.email}`)),
    setupWizard({ forced: true, onDone }),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: onSignOut }, icon('logout'), 'Sign out'));
  root.replaceChildren(h('div', { class: 'auth-wrap' }, brandSide(), h('main', { class: 'auth-main' }, card)));
}

export function renderSetup(root, { onSuccess }) {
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
  const inputs = { name, email, password: pw.input };
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Create admin account');
  const form = h('form', {
    class: 'auth-card', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      Object.values(inputs).forEach((i) => setFieldError(i, null));
      btn.disabled = true;
      try {
        const res = await post('/setup', { name: name.value, email: email.value, password: pw.input.value });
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
  h('div', { class: 'field' }, h('label', { for: 'f-name' }, 'Your name'), name),
  h('div', { class: 'field' }, h('label', { for: 'f-email' }, 'Work email'), email),
  pw.el,
  btn);
  root.replaceChildren(h('div', { class: 'auth-wrap' }, brandSide(), h('main', { class: 'auth-main' }, form)));
  name.focus();
}
