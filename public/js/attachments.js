// "Files" tab of the task panel: upload (button or drag and drop), image previews,
// download, remove with undo, and restore of removed files.
import { h, icon, timeAgo } from './dom.js';
import { get, post, del } from './api.js';
import { toast, toastError, modal } from './ui.js';
import { state } from './state.js';

export const MAX_BYTES = 10 * 1024 * 1024;
export const ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.doc,.docx,.xls,.xlsx,.pptx,.odt,.ods,.txt,.csv,.md,.json,.log,.eml,.zip';
const ALLOWED = new Set(ACCEPT.split(',').map((x) => x.slice(1)));

export const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const extOf = (name) => (name.includes('.') ? name.split('.').pop().toLowerCase() : '');
const url = (a, inline) => `/api/attachments/${a.id}${inline ? '?inline=1' : ''}`;

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    r.readAsDataURL(file);
  });
}

function preview(a) {
  modal({
    title: a.filename, label: 'file-preview',
    body: h('div', { class: 'file-preview' }, h('img', { src: url(a, true), alt: a.filename })),
    footer: [
      h('a', { class: 'btn btn-primary', href: url(a), download: a.filename }, icon('download'), 'Download'),
    ],
  });
}

/**
 * @param panel   element to fill
 * @param opts    { taskId, attachments, canAdd, onChange(list) }
 */
export function renderFiles(panel, { taskId, attachments, canAdd, onChange }) {
  let list = attachments.slice();
  const status = h('div', { class: 'muted small', role: 'status', 'aria-live': 'polite' });
  const items = h('ul', { class: 'file-list', 'data-testid': 'file-list' });
  const removedHost = h('div', {});
  const input = h('input', { type: 'file', multiple: true, accept: ACCEPT, hidden: true, 'data-testid': 'file-input' });

  async function upload(files) {
    const picked = [...files];
    if (!picked.length) return;
    let ok = 0;
    for (const [i, f] of picked.entries()) {
      if (!ALLOWED.has(extOf(f.name))) { toast(`${f.name}: this file type is not allowed.`, { type: 'error' }); continue; }
      if (f.size > MAX_BYTES) { toast(`${f.name} is ${fmtBytes(f.size)}. Files can be at most 10 MB.`, { type: 'error' }); continue; }
      if (!f.size) { toast(`${f.name} is empty.`, { type: 'error' }); continue; }
      status.textContent = `Uploading ${picked.length > 1 ? `${i + 1} of ${picked.length}: ` : ''}${f.name}…`;
      try {
        const data = await readBase64(f);
        const { attachment } = await post(`/tasks/${taskId}/attachments`, { filename: f.name, data });
        list.push(attachment);
        ok += 1;
        draw();
      } catch (err) { toastError(err.message.includes(f.name) ? err : new Error(`${f.name}: ${err.message}`)); }
    }
    status.textContent = '';
    input.value = '';
    if (ok) { toast(ok === 1 ? 'File added' : `${ok} files added`, { type: 'success' }); onChange(list); }
  }
  input.addEventListener('change', () => upload(input.files));

  async function remove(a) {
    try {
      await del(`/attachments/${a.id}`);
      list = list.filter((x) => x.id !== a.id);
      draw(); onChange(list);
      toast(`"${a.filename}" removed`, {
        action: { label: 'Undo', icon: 'restore', fn: () => restore(a) },
      });
    } catch (err) { toastError(err); }
  }
  async function restore(a) {
    try {
      const { attachment } = await post(`/attachments/${a.id}/restore`);
      list.push(attachment);
      list.sort((x, y) => x.id - y.id);
      draw(); onChange(list);
      toast(`"${a.filename}" is back`, { type: 'success' });
    } catch (err) { toastError(err); }
  }

  function row(a) {
    const mine = a.user_id === state.me.id;
    const canRemove = canAdd || mine || state.me.role !== 'member';
    const thumb = a.image
      ? h('button', { class: 'file-thumb', type: 'button', 'aria-label': `Preview ${a.filename}`, onclick: () => preview(a) },
        h('img', { src: url(a, true), alt: '', loading: 'lazy' }))
      : h('span', { class: 'file-thumb file-icon', 'aria-hidden': 'true' }, icon('file'), h('span', {}, extOf(a.filename).slice(0, 4)));
    return h('li', { 'data-file': a.filename },
      thumb,
      h('div', { class: 'file-meta' },
        a.mime === 'application/pdf'
          ? h('a', { href: url(a, true), target: '_blank', rel: 'noopener', class: 'file-name' }, a.filename)
          : h('a', { href: url(a), download: a.filename, class: 'file-name' }, a.filename),
        h('div', { class: 'muted small' }, `${fmtBytes(a.size)} · ${a.user_name ?? 'Someone'} · ${timeAgo(a.created_at)}`)),
      h('div', { class: 'file-actions' },
        h('a', { class: 'btn btn-ghost btn-icon btn-sm', href: url(a), download: a.filename, 'aria-label': `Download ${a.filename}` }, icon('download')),
        canRemove ? h('button', { class: 'btn btn-ghost btn-icon btn-sm', type: 'button', 'aria-label': `Remove ${a.filename}`, onclick: () => remove(a) }, icon('trash')) : null));
  }

  function draw() {
    items.replaceChildren(...list.map(row));
    if (!list.length) items.append(h('li', { class: 'file-empty muted small' }, canAdd ? 'No files yet. Add receipts, contracts, screenshots or forms.' : 'No files on this task.'));
  }

  async function showRemoved() {
    try {
      const { removed } = await get(`/tasks/${taskId}/attachments`);
      if (!removed.length) { toast('No removed files.'); return; }
      removedHost.replaceChildren(h('div', { class: 'section-title' }, h('span', { class: 'label' }, icon('trash'), 'Removed files')),
        h('ul', { class: 'file-list removed' }, removed.map((a) => h('li', {},
          h('span', { class: 'file-thumb file-icon', 'aria-hidden': 'true' }, icon('file')),
          h('div', { class: 'file-meta' }, h('span', { class: 'file-name' }, a.filename), h('div', { class: 'muted small' }, `Removed ${timeAgo(a.deleted_at)}`)),
          h('div', { class: 'file-actions' }, h('button', { class: 'btn btn-sm btn-outline', type: 'button', onclick: async () => { await restore(a); showRemoved(); } }, icon('restore'), 'Restore'))))));
    } catch (err) { toastError(err); }
  }

  const drop = canAdd ? h('div', {
    class: 'file-drop', tabindex: 0, role: 'button', 'data-testid': 'file-drop',
    'aria-label': 'Add files: press Enter to choose, or drop files here',
    onclick: () => input.click(),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } },
    ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
    ondragleave: (e) => e.currentTarget.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); upload(e.dataTransfer.files); },
  }, icon('paperclip'), h('div', {}, h('b', {}, 'Add files'), h('div', { class: 'muted small' }, 'Drop files here or tap to choose · up to 10 MB each')), input) : null;

  draw();
  panel.append(drop, status, items,
    h('div', { class: 'file-foot' }, h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: showRemoved }, icon('restore'), 'Show removed files')),
    removedHost);
}
