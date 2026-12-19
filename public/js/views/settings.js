import { h, icon, avatar } from '../dom.js';
import { post } from '../api.js';
import { state } from '../state.js';
import { toast, toastError, setFieldError, field } from '../ui.js';
import { applyTheme, currentThemePref, showShortcuts, signOut } from '../shell.js';

export default {
  title: 'Settings',
  async render(el) {
    const me = state.me;
    const cur = h('input', { class: 'input', type: 'password', name: 'current', autocomplete: 'current-password' });
    const nxt = h('input', { class: 'input', type: 'password', name: 'next', autocomplete: 'new-password' });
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
          h('div', { style: 'flex:1;min-width:160px' }, h('h2', {}, me.name), h('div', { class: 'muted', style: 'overflow-wrap:anywhere' }, me.email), h('span', { class: 'chip chip-brand' }, me.role)),
          h('button', { class: 'btn btn-outline', type: 'button', onclick: signOut }, icon('logout'), 'Sign out')),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Appearance'), themeSeg),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Change password'),
          h('div', { class: 'form-grid' },
            field('Current password', cur),
            field('New password', nxt, h('div', { class: 'field-hint' }, 'At least 10 characters, letters and numbers.'))),
          h('div', {}, pwBtn)),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Backup & export'),
          h('p', { class: 'muted', style: 'margin:0' }, 'Download a copy of all tasks at any time.'),
          h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
            h('a', { class: 'btn btn-outline', href: '/api/export/tasks.csv', download: '' }, icon('download'), 'Export CSV (Excel)'),
            h('a', { class: 'btn btn-outline', href: '/api/export/tasks.json', download: '' }, icon('download'), 'Full backup (JSON)'))),
        h('section', { class: 'card card-pad', style: 'display:grid;gap:12px' }, h('h2', {}, 'Keyboard shortcuts'),
          h('div', {}, h('button', { class: 'btn btn-outline', type: 'button', onclick: showShortcuts }, icon('keyboard'), 'Show shortcuts')))));
  },
};
