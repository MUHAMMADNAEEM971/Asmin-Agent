// Reusable UI: toasts (with Undo), modals, confirm dialogs, popup menus, bottom sheets.
import { h, icon } from './dom.js';

// ---------- toasts ----------
export function toast(message, { type = 'info', action, duration } = {}) {
  const host = document.getElementById('toasts');
  const el = h('div', { class: `toast ${type}`, role: type === 'error' ? 'alert' : 'status' },
    h('span', { class: 'msg' }, message));
  let timer;
  const close = () => { clearTimeout(timer); el.remove(); };
  if (action) {
    el.append(h('button', {
      class: 'btn btn-sm', type: 'button',
      onclick: async () => { close(); await action.fn(); },
    }, action.icon ? icon(action.icon) : null, action.label));
  }
  el.append(h('button', { class: 'btn btn-sm btn-icon', type: 'button', 'aria-label': 'Dismiss', onclick: close, style: 'border:0' }, icon('x')));
  host.append(el);
  while (host.children.length > 3) host.firstChild.remove();
  timer = setTimeout(close, duration ?? (action ? 8000 : type === 'error' ? 7000 : 4000));
  return close;
}
export const toastError = (err) => toast(err?.message || String(err), { type: 'error' });

// ---------- focus trap ----------
function trapFocus(container, onEscape) {
  const prev = document.activeElement;
  const handler = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); onEscape(); return; }
    if (e.key !== 'Tab') return;
    const f = [...container.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
      .filter((x) => !x.disabled && x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  container.addEventListener('keydown', handler);
  return () => { container.removeEventListener('keydown', handler); if (prev?.focus && document.contains(prev)) prev.focus(); };
}

// ---------- modal ----------
export function modal({ title, body, footer, onClose, dismissible = true, label }) {
  const overlay = h('div', { class: 'overlay modal-overlay' });
  const titleId = `m-${Math.random().toString(36).slice(2)}`;
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, 'data-modal': label || '', tabindex: -1 },
    h('div', { class: 'modal-head' },
      h('h2', { id: titleId }, title),
      dismissible ? h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('x')) : null),
    h('div', { class: 'modal-body' }, body),
    footer ? h('div', { class: 'modal-foot' }, footer) : null);
  let release;
  function close(result) {
    release?.();
    overlay.remove();
    box.remove();
    onClose?.(result);
  }
  if (dismissible) overlay.addEventListener('click', () => close());
  document.body.append(overlay, box);
  release = trapFocus(box, () => dismissible && close());
  // Focus the first field; a window without fields takes focus itself, so Escape and Tab still work.
  setTimeout(() => (box.querySelector('[autofocus]') || box.querySelector('input, select, textarea, .modal-foot .btn-primary, .modal-foot button') || box).focus(), 0);
  return { close, el: box };
}

/** Promise-based confirm. requireText = user must type this exact text. */
export function confirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, requireText }) {
  return new Promise((resolve) => {
    let input;
    const ok = h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'button', disabled: !!requireText, onclick: () => m.close(true) }, confirmLabel);
    const body = [h('p', { style: 'margin:0' }, message)];
    if (requireText) {
      input = h('input', {
        class: 'input', 'aria-label': 'Type to confirm', autofocus: true, autocomplete: 'off',
        oninput: () => { ok.disabled = input.value !== requireText; },
      });
      body.push(h('div', { class: 'field' }, h('label', { for: fieldId(input) }, 'Type ', h('b', {}, requireText), ' to confirm'), input));
    }
    const m = modal({
      title, body, label: 'confirm',
      footer: [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close(false) }, cancelLabel), ok],
      onClose: (r) => resolve(r === true),
    });
  });
}

// ---------- popup menu ----------
export function popupMenu(anchor, items) {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const menu = h('div', { class: 'menu', role: 'menu' },
    items.filter(Boolean).map((it) => h('button', {
      type: 'button', role: 'menuitem',
      onclick: (e) => { e.stopPropagation(); close(); it.onClick(); },
    }, it.icon ? icon(it.icon) : null, it.label)));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  const left = Math.min(Math.max(8, r.right - mw), window.innerWidth - mw - 8);
  const top = r.bottom + mh + 8 > window.innerHeight ? r.top - mh - 4 : r.bottom + 4;
  menu.style.left = `${left + window.scrollX}px`;
  menu.style.top = `${Math.max(8, top) + window.scrollY}px`;
  const onDoc = (e) => { if (!menu.contains(e.target)) close(); };
  // Escape closes only the menu, even inside a window (which would otherwise close itself first).
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); anchor.focus(); } };
  function close() { menu.remove(); document.removeEventListener('click', onDoc, true); document.removeEventListener('keydown', onKey, true); }
  document.addEventListener('keydown', onKey, true);
  setTimeout(() => document.addEventListener('click', onDoc, true), 0);
  menu.querySelector('button')?.focus();
  return close;
}

// ---------- bottom sheet (mobile) ----------
export function sheet(content, { label = 'Panel' } = {}) {
  const overlay = h('div', { class: 'overlay' });
  const box = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, h('div', { class: 'grabber' }), content);
  let release;
  const close = () => { release?.(); overlay.remove(); box.remove(); };
  overlay.addEventListener('click', close);
  document.body.append(overlay, box);
  release = trapFocus(box, close);
  return { close, el: box };
}

let fieldSeq = 0;
/** A form field whose <label> is programmatically tied to its input (screen readers). */
export function fieldId(input) {
  if (!input.id) { fieldSeq += 1; input.id = `fld-${fieldSeq}`; }
  return input.id;
}
export function field(labelText, input, ...extra) {
  return h('div', { class: 'field' }, h('label', { for: fieldId(input) }, labelText), input, ...extra);
}

export function setFieldError(input, message) {
  const field = input.closest('.field') || input.parentElement;
  field.querySelector('.field-error')?.remove();
  if (message) {
    input.setAttribute('aria-invalid', 'true');
    const id = `err-${Math.random().toString(36).slice(2)}`;
    input.setAttribute('aria-describedby', id);
    field.append(h('div', { class: 'field-error', id, role: 'alert' }, icon('alert'), message));
  } else {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
}
