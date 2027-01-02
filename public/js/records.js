// Shared pieces for record pages (Employees, Assets): detail rows, export menu, file reading,
// a labelled select, and a form dialog that shows server field errors next to the field.
import { h, icon } from './dom.js';
import { modal, popupMenu, setFieldError, fieldId, toast, toastError } from './ui.js';

export const fmtRs = (n) => (n === null || n === undefined || n === '' ? '—' : `Rs ${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
export const fmtDate = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const daysUntil = (iso, today) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);

/** Opens a modal that also closes when the person moves to another page. */
export function pageModal(opts) {
  const onHash = () => m.close();
  const m = modal({ ...opts, onClose: (r) => { window.removeEventListener('hashchange', onHash); opts.onClose?.(r); } });
  window.addEventListener('hashchange', onHash);
  return m;
}

/** A definition list of [label, value] pairs; empty values show as a dash. */
export function details(pairs) {
  return h('dl', { class: 'kv rec-kv' }, pairs.filter(Boolean).flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v === '' || v === null || v === undefined ? '—' : v)]));
}

export function select(name, options, value, attrs = {}) {
  return h('select', { class: 'select', name, ...attrs }, options.map((o) => h('option', { value: o.value, selected: String(o.value) === String(value ?? '') }, o.label)));
}
export function input(name, value, attrs = {}) {
  return h('input', { class: 'input', name, value: value ?? '', autocomplete: 'off', ...attrs });
}
export function datalistInput(name, value, choices, attrs = {}) {
  const id = `dl-${name}-${Math.random().toString(36).slice(2, 7)}`;
  return [h('input', { class: 'input', name, value: value ?? '', list: id, autocomplete: 'off', ...attrs }), h('datalist', { id }, choices.map((c) => h('option', { value: c })))];
}
export function labelled(text, control, hint) {
  const ctl = Array.isArray(control) ? control : [control];
  return h('div', { class: 'field' }, h('label', { for: fieldId(ctl[0]) }, text), ...ctl, hint ? h('div', { class: 'field-hint' }, hint) : null);
}

/** Reads a form into an object (empty strings kept, so fields can be cleared). */
export function formValues(form) {
  const out = {};
  for (const el of form.elements) if (el.name && !el.disabled) out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  return out;
}

/**
 * A dialog with a form. submit(values) returns a promise; a server error with `field` is shown on
 * that field, other errors as a toast. Resolves with submit's result, or null when closed.
 */
export function formDialog({ title, label, fields, submitLabel = 'Save', submit, wide = true }) {
  return new Promise((resolve) => {
    const save = h('button', { class: 'btn btn-primary', type: 'submit', 'data-testid': `${label}-save` }, icon('check'), submitLabel);
    const form = h('form', {
      class: `form-grid${wide ? '' : ' one'}`, novalidate: true, 'data-testid': `${label}-form`,
      onsubmit: async (e) => {
        e.preventDefault();
        form.querySelectorAll('[aria-invalid]').forEach((x) => setFieldError(x, null));
        save.disabled = true;
        try {
          const r = await submit(formValues(form));
          done = r; m.close(r);
        } catch (err) {
          const el = err.data?.field && form.elements[err.data.field];
          if (el) { setFieldError(el, err.message); el.focus(); } else toastError(err);
        } finally { save.disabled = false; }
      },
    }, fields, h('div', { class: 'form-actions full' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => m.close(null) }, 'Cancel'), save));
    let done = null;
    const m = pageModal({ title, label, body: form, onClose: () => resolve(done) });
  });
}

/** "Export" button with Excel / PDF / CSV, each a plain download link built by urlFor(format). */
export function exportButton(urlFor, { label = 'Export', testid = 'export', formats = ['xlsx', 'pdf', 'csv'] } = {}) {
  const NAMES = { xlsx: 'Excel (.xlsx)', pdf: 'PDF', csv: 'CSV' };
  const btn = h('button', {
    class: 'btn btn-outline', type: 'button', 'data-testid': testid, 'aria-haspopup': 'menu',
    onclick: () => popupMenu(btn, formats.map((f) => [f, NAMES[f]]).map(([f, l]) => ({
      label: l, icon: 'download',
      onClick: () => { const a = h('a', { href: urlFor(f), download: '' }); document.body.append(a); a.click(); a.remove(); toast('Download started'); },
    }))),
  }, icon('download'), label);
  return btn;
}

export function readBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    r.readAsDataURL(file);
  });
}

export function statTile({ label, value, testid, attention = false, onClick }) {
  return h(onClick ? 'button' : 'div', { class: `rec-stat${attention ? ' attention' : ''}`, type: onClick ? 'button' : undefined, 'data-testid': testid, onclick: onClick },
    h('span', { class: 'num' }, String(value)), h('span', { class: 'lbl' }, label));
}
