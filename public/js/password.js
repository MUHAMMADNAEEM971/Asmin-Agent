// Live password checklist that mirrors the server's password policy (server/security.js),
// so people see exactly which rule is missing before they press Save.
import { h, icon } from './dom.js';

const COMMON = new Set(['password', 'password1', 'password123', '123456789', '1234567890', 'qwertyuiop',
  'iloveyou', 'admin12345', 'welcome123', 'letmein123', 'passw0rd123', 'qwerty12345']);

export function passwordChecks(pw, email = '') {
  const name = String(email).split('@')[0].toLowerCase();
  return [
    { key: 'length', ok: pw.length >= 10 && pw.length <= 128, text: 'At least 10 characters' },
    { key: 'letters', ok: /[a-zA-Z]/.test(pw), text: 'Has a letter' },
    { key: 'numbers', ok: /[0-9]/.test(pw), text: 'Has a number' },
    { key: 'email', ok: !(name.length >= 4 && pw.toLowerCase().includes(name)), text: name.length >= 4 ? `Does not contain "${name}" from the email` : 'Does not contain the email name' },
    { key: 'common', ok: !COMMON.has(pw.toLowerCase()), text: 'Not a common password' },
  ];
}

/** Strong random password that always passes the policy. */
// Small letters and digits only, without look-alikes (0/o, 1/l/i), in groups of four: easy to read out
// and to type on a phone, where capitals are easy to get wrong. 12 of 31 symbols ≈ 59 bits, and
// sign-in locks after 5 wrong tries.
export function generatePassword() {
  const sets = ['abcdefghjkmnpqrstuvwxyz', '23456789'];
  const all = sets.join('');
  // Exactly 12 characters are used below, so build exactly 12 (a guaranteed digit can't be lost).
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = [...bytes].map((b) => all[b % all.length]);
  sets.forEach((set, i) => { chars[i] = set[bytes[i] % set.length]; }); // at least one letter and one digit
  for (let i = chars.length - 1; i > 0; i -= 1) { const j = bytes[i] % (i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`;
}

/** Checklist element that updates as the user types. getEmail() returns the account email. */
export function passwordRules(input, getEmail = () => '') {
  const list = h('ul', { class: 'pw-rules', 'aria-live': 'polite', 'data-testid': 'pw-rules' });
  const update = () => {
    const checks = passwordChecks(input.value, getEmail());
    list.replaceChildren(...checks.map((c) => h('li', { class: c.ok ? 'ok' : '', 'data-rule': c.key }, icon(c.ok ? 'check' : 'x'), c.text)));
    return checks.every((c) => c.ok);
  };
  input.addEventListener('input', update);
  update();
  return { el: list, update, isValid: () => passwordChecks(input.value, getEmail()).every((c) => c.ok) };
}

/** Show/hide toggle button for a password input. */
export function revealButton(input) {
  const btn = h('button', {
    class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'Show password', 'aria-pressed': 'false',
    onclick: () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      btn.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
    },
  }, icon('eye'));
  return btn;
}
