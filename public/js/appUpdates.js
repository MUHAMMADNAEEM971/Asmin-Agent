// New releases without signing in again: the page remembers the build it loaded and asks the
// server for the current one when the tab comes back into view, on focus and every few minutes.
// When they differ it shows a small "Refresh" bar, and reloads by itself on the next page change
// if nothing is being edited. The sign-in session is untouched, so a refresh keeps you signed in.
import { h, icon } from './dom.js';

let loaded = null;
let ready = false;
let bar = null;
let isBusy = () => false;

async function current() {
  try {
    const r = await fetch('/api/version', { cache: 'no-store', credentials: 'same-origin' });
    if (!r.ok) return null;
    return (await r.json()).build ?? null;
  } catch { return null; } // offline or restarting: try again later
}

function showBar() {
  if (bar) return;
  bar = h('div', { class: 'update-bar', role: 'status', 'data-testid': 'update-bar' },
    icon('sparkle'), h('span', {}, 'A new version of Opsly is ready.'),
    h('button', { class: 'btn btn-sm btn-primary', type: 'button', 'data-testid': 'update-refresh', onclick: () => location.reload() }, 'Refresh'),
    h('button', { class: 'btn btn-sm btn-ghost btn-icon', type: 'button', 'aria-label': 'Later', onclick: () => { bar.remove(); } }, icon('x')));
  document.body.append(bar);
}

export async function check() {
  if (ready || !loaded) return ready;
  const now = await current();
  if (now && now !== loaded) { ready = true; showBar(); }
  return ready;
}

/** On a page change: if a new version is waiting and nothing is being edited, load it now. */
export function reloadIfReady() {
  if (!ready || isBusy() || document.querySelector('.modal, .drawer')) return false;
  location.reload();
  return true;
}

export async function watchForUpdates({ busy = () => false, everyMs = 5 * 60 * 1000 } = {}) {
  isBusy = busy;
  loaded = await current();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  window.addEventListener('focus', () => check());
  setInterval(check, everyMs);
}
