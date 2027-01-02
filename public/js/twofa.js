// Two-step sign-in screens: the code step at sign-in, the setup wizard and backup codes.
import { h, icon } from './dom.js';
import { get, post } from './api.js';
import { toast, setFieldError, field } from './ui.js';

const touch = () => window.matchMedia?.('(pointer: coarse)').matches;

const codeInput = (name = 'code') => h('input', {
  class: 'input code-input', name, id: `f-${name}`, inputmode: 'numeric', autocomplete: 'one-time-code',
  maxlength: 6, pattern: '[0-9]*', placeholder: '123456', 'aria-describedby': `f-${name}-hint`,
});

/** Sign-in step 2. Replaces the sign-in card's contents. */
export function renderCodeStep(card, { ticket, onSuccess, onRestart }) {
  let backup = false;
  const input = codeInput();
  const hint = h('div', { class: 'field-hint', id: 'f-code-hint' }, 'Open your authenticator app and type the 6-digit code for Opsly.');
  const label = h('label', { for: 'f-code' }, 'Verification code');
  const errorBox = h('div', { class: 'banner banner-accent', role: 'alert', hidden: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Verify');
  const toggle = h('button', {
    class: 'btn btn-ghost btn-sm', type: 'button', 'data-testid': 'use-backup',
    onclick: () => {
      backup = !backup;
      input.value = '';
      input.maxLength = backup ? 9 : 6;
      input.inputMode = backup ? 'text' : 'numeric';
      input.placeholder = backup ? 'ABCD-2345' : '123456';
      input.autocomplete = backup ? 'off' : 'one-time-code';
      label.textContent = backup ? 'Backup code' : 'Verification code';
      hint.textContent = backup ? 'Type one of the backup codes you saved. Each code works once.' : 'Open your authenticator app and type the 6-digit code for Opsly.';
      toggle.textContent = backup ? 'Use the code from my app' : 'Lost your phone? Use a backup code';
      input.focus();
    },
  }, 'Lost your phone? Use a backup code');
  const form = h('form', {
    class: 'auth-card', novalidate: true, 'data-testid': 'twofa-step',
    onsubmit: async (e) => {
      e.preventDefault();
      errorBox.hidden = true;
      const code = input.value.trim();
      if (!backup && !/^\d{6}$/.test(code.replace(/\s/g, ''))) { setFieldError(input, 'Type the 6 digits from your app.'); input.focus(); return; }
      if (backup && code.replace(/[^a-z0-9]/gi, '').length !== 8) { setFieldError(input, 'Backup codes have 8 letters and numbers.'); input.focus(); return; }
      btn.disabled = true; btn.textContent = 'Checking…';
      try {
        const res = await post('/auth/2fa', { ticket, code });
        onSuccess(res);
        if (res.usedBackupCode) {
          toast(res.backupCodesLeft <= 2
            ? `Backup code used. Only ${res.backupCodesLeft} left: make new ones in Settings.`
            : `Backup code used. ${res.backupCodesLeft} left.`, { type: res.backupCodesLeft <= 2 ? 'error' : 'info', duration: 9000 });
        }
      } catch (err) {
        if (err.data?.restart) { onRestart(err.message); return; }
        errorBox.replaceChildren(icon('alert'), h('span', {}, err.message));
        errorBox.hidden = false;
        input.value = '';
        input.focus();
        btn.disabled = false; btn.textContent = 'Verify';
      }
    },
  },
  h('div', {}, h('h1', {}, 'Two-step sign-in'), h('p', { class: 'sub' }, 'Your password was right. One more step keeps your account safe.')),
  errorBox,
  h('div', { class: 'field' }, label, input, hint),
  btn,
  h('div', { class: 'row-gap' }, toggle,
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => onRestart() }, 'Back to sign in')));
  input.addEventListener('input', () => {
    if (!backup && /^\d{6}$/.test(input.value)) form.requestSubmit(); // auto-submit when 6 digits are in
  });
  card.replaceWith(form);
  input.focus();
  return form;
}

/** Shows backup codes with copy / download, and a confirmation before continuing. */
export function backupCodesView(codes, { onDone, doneLabel = 'Done' }) {
  const text = `Opsly backup codes\nEach code works once. Keep them somewhere safe.\n\n${codes.join('\n')}\n`;
  const ack = h('input', { type: 'checkbox', 'data-testid': 'codes-saved' });
  const done = h('button', { class: 'btn btn-primary', type: 'button', disabled: true, 'data-testid': 'codes-done', onclick: () => onDone() }, doneLabel);
  ack.addEventListener('change', () => { done.disabled = !ack.checked; });
  return h('div', { class: 'twofa-codes' },
    h('p', {}, h('b', {}, 'Save these backup codes now. '), 'If you lose your phone, each code lets you sign in once. You will not see them again.'),
    h('ol', { class: 'code-grid', 'data-testid': 'backup-codes' }, codes.map((c) => h('li', {}, h('code', {}, c)))),
    h('div', { class: 'row-gap' },
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Codes copied'); } catch { toast('Copy failed: select and copy them by hand.', { type: 'error' }); } } }, icon('copy'), 'Copy'),
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => {
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        const a = h('a', { href: url, download: 'opsly-backup-codes.txt' });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } }, icon('download'), 'Download .txt')),
    h('label', { class: 'toggle' }, ack, 'I have saved my backup codes'),
    h('div', { class: 'form-actions' }, done));
}

/** Setup wizard: confirm password → scan QR → type a code → save backup codes. */
export function setupWizard({ onDone, onCancel, forced = false }) {
  const host = h('div', { class: 'twofa-wizard', 'data-testid': 'twofa-wizard' });
  const steps = h('ol', { class: 'steps' }, h('li', { class: 'on' }, 'Confirm password'), h('li', {}, 'Scan code'), h('li', {}, 'Save backup codes'));
  const mark = (i) => [...steps.children].forEach((li, n) => { li.className = n < i ? 'done' : n === i ? 'on' : ''; });
  const body = h('div', {});
  host.append(steps, body);

  const cancelBtn = () => (onCancel ? h('button', { class: 'btn btn-ghost', type: 'button', onclick: onCancel }, 'Cancel') : null);

  function stepPassword() {
    mark(0);
    const pw = h('input', { class: 'input', type: 'password', name: 'password', autocomplete: 'current-password', autofocus: true });
    const go = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Continue');
    body.replaceChildren(h('form', {
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        if (!pw.value) { setFieldError(pw, 'Enter your password.'); pw.focus(); return; }
        go.disabled = true;
        try { stepScan(await post('/auth/2fa/setup', { password: pw.value })); } catch (err) { go.disabled = false; setFieldError(pw, err.message); pw.focus(); }
      },
    },
    h('p', { class: 'muted' }, forced
      ? 'Your organisation asks everyone in your role to use two-step sign-in. It takes about a minute.'
      : 'Two-step sign-in asks for a code from your phone after your password, so a stolen password is not enough to get in.'),
    h('p', { class: 'muted small' }, 'You need an authenticator app on your phone, for example Google Authenticator, Microsoft Authenticator, 1Password or Authy.'),
    field('Your password', pw),
    h('div', { class: 'form-actions' }, cancelBtn(), go)));
    pw.focus();
  }

  function stepScan({ secret, qr, otpauth }) {
    mark(1);
    const input = codeInput('setup-code');
    const go = h('button', { class: 'btn btn-primary', type: 'submit', 'data-testid': 'twofa-enable' }, 'Turn on');
    const grouped = secret.match(/.{1,4}/g).join(' ');
    const clockTip = h('p', { class: 'banner banner-accent small', hidden: true, 'data-testid': 'twofa-clock-tip' },
      'Code refused? On your phone, turn on Settings → Date & time → "Set automatically", then try the newest code.');
    body.replaceChildren(h('form', {
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        if (!/^\d{6}$/.test(input.value.trim())) { setFieldError(input, 'Type the 6 digits from your app.'); input.focus(); return; }
        go.disabled = true;
        try { const r = await post('/auth/2fa/enable', { code: input.value.trim() }); stepCodes(r.backupCodes); } catch (err) {
          go.disabled = false; setFieldError(input, err.message); input.value = ''; input.focus();
          clockTip.hidden = false; // the usual cause of a refused code is a phone clock set by hand
        }
      },
    },
    h('div', { class: 'twofa-scan' },
      h('div', { class: 'qr-wrap' },
        h('img', { src: qr, alt: 'QR code to add Opsly to your authenticator app', class: 'qr', width: 260, height: 260, 'data-testid': 'twofa-qr' }),
        h('button', {
          class: 'btn btn-ghost btn-sm', type: 'button', 'data-testid': 'twofa-qr-bigger', 'aria-pressed': 'false',
          onclick: (e) => {
            const big = e.currentTarget.closest('.qr-wrap').classList.toggle('qr-big');
            e.currentTarget.setAttribute('aria-pressed', String(big));
            e.currentTarget.lastChild.textContent = big ? 'Show smaller' : 'Show bigger';
          },
        }, icon('search'), 'Show bigger'),
        h('p', { class: 'muted small' }, 'Hold the phone 15–30 cm from the screen, with the whole code inside the frame. Turn up screen brightness if it does not catch.')),
      h('div', {},
        h('p', {}, h('b', {}, '1. '), 'Open an authenticator app (Google Authenticator or Microsoft Authenticator), tap ', h('b', {}, '+'), ', choose ', h('b', {}, 'Scan a QR code'), ' and scan this.'),
        h('p', { class: 'muted small', 'data-testid': 'twofa-camera-note' }, "The phone's normal camera or Google Lens can read the code but can't save it: scan from inside the authenticator app."),
        // Setting up on the phone itself: the QR is on the same screen, so offer the app directly.
        otpauth && touch() ? h('a', { class: 'btn btn-outline btn-sm', href: otpauth, 'data-testid': 'twofa-open-app' }, icon('shield'), 'Add to authenticator app on this phone') : null,
        h('details', { class: 'small' }, h('summary', {}, "Can't scan? Type this key instead"),
          h('code', { class: 'secret', 'data-testid': 'twofa-secret', 'data-secret': secret }, grouped),
          h('button', {
            class: 'btn btn-outline btn-sm', type: 'button', 'data-testid': 'twofa-copy-key',
            onclick: async () => { try { await navigator.clipboard.writeText(secret); toast('Key copied'); } catch { toast('Copy failed: select the key and copy it by hand.', { type: 'error' }); } },
          }, icon('copy'), 'Copy key'),
          h('p', { class: 'muted' }, 'In the app choose "Enter a setup key". Account: your email · Key type: time-based.')),
        h('p', {}, h('b', {}, '2. '), 'Type the 6-digit code the app shows:'),
        h('div', { class: 'field' }, input, h('div', { class: 'field-hint', id: 'f-setup-code-hint' }, 'The code changes every 30 seconds.')),
        clockTip)),
    h('div', { class: 'form-actions' }, cancelBtn(), go)));
    input.focus();
  }

  function stepCodes(codes) {
    mark(2);
    body.replaceChildren(backupCodesView(codes, { onDone: () => onDone(), doneLabel: forced ? 'Continue to Opsly' : 'Done' }));
  }

  stepPassword();
  return host;
}

/** Status line for Settings. */
export async function twoFactorStatus() { return get('/auth/2fa'); }
