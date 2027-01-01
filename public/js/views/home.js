// Home = "My work" (PRD R1). Built like the Today views of Todoist/Asana/Linear:
// - what needs action comes first (approvals, then overdue, today, the next 7 days);
// - later and undated work is folded away, long sections show 5 and "Show more";
// - "Created by me" shows work handed to others (PRD: "assigned by me");
// - a short setup checklist that ticks itself and disappears; a team snapshot for managers.
import { h, icon, localDateStr } from '../dom.js';
import { get, post } from '../api.js';
import { state, store, isAdmin, isManager } from '../state.js';
import { taskRow, emptyState, loading } from '../components.js';
import { isStandalone } from '../install.js';
import { openAsset } from './assets.js';
import { openMeeting, meetingTime } from './meetings.js';

const LIMIT = 200; // rows fetched for the sections; the counts above come from the server and stay exact
const SHOW = 5;

export default {
  title: 'Home',
  async render(el, ctx) {
    el.append(loading());
    ctx.onTasksChanged(() => draw(el, ctx));
    await draw(el, ctx);
  },
};

const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00`); d.setDate(d.getDate() + n); return localDateStr(d); };

export function sectionOf(t, today) {
  if (!t.due_date) return 'none';
  if (t.due_date < today) return 'overdue';
  if (t.due_date === today) return 'today';
  if (t.due_date <= addDays(today, 7)) return 'week';
  return 'later';
}

const SECTIONS = [
  { key: 'overdue', title: 'Overdue', icon: 'alert', open: true },
  { key: 'today', title: 'Today', icon: 'calendar', open: true },
  { key: 'week', title: 'Next 7 days', icon: 'clock', open: true },
  { key: 'later', title: 'Later', icon: 'calendar', open: false },
  { key: 'none', title: 'No date', icon: 'list', open: false },
];

async function draw(el, ctx) {
  const today = localDateStr();
  const view = store.get('homeView', 'mine') === 'delegated' ? 'delegated' : 'mine';
  const [stats, tasks, inbox, mine, notices, meetingsToday] = await Promise.all([
    get(`/stats?today=${today}`),
    get(`/tasks?${view === 'mine' ? 'assignee=me' : 'creator=me'}&open=1&sort=smart&limit=${LIMIT}&today=${today}`),
    state.me.role === 'member' ? null : get('/approvals?view=waiting').catch(() => null),
    get('/me/employee').catch(() => null),
    get(`/announcements?today=${today}`).catch(() => []),
    get(`/meetings?from=${today}&to=${today}&scope=mine`).catch(() => []),
  ]);
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  const head = h('div', { class: 'page-head home-head' },
    h('div', {}, h('h1', {}, `${greet}, ${state.me.name.split(' ')[0]}`),
      h('div', { class: 'muted' }, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))),
    h('button', { class: 'btn btn-primary hide-mobile', type: 'button', onclick: () => ctx.newTask() }, icon('plus'), 'New task'));

  const go = (filters) => (e) => { e.preventDefault(); store.set('listFilters', { ...defaultsFilters(), ...filters }); ctx.navigate('/tasks'); };
  const pill = (key, label, n, filters, cls = '') => h('a', { class: `home-stat ${cls}`, href: '#/tasks', 'data-testid': `stat-${key}`, onclick: go(filters) },
    h('span', { class: 'num' }, String(n)), h('span', { class: 'lbl' }, label));
  const summary = h('div', { class: 'home-stats', 'aria-label': 'My work at a glance' },
    pill('overdue', 'Overdue', stats.myOverdue, { assignee: 'me', due: 'overdue' }, stats.myOverdue ? 'attention' : ''),
    pill('today', 'Due today', stats.myToday, { assignee: 'me', due: 'today' }),
    pill('week', 'Next 7 days', stats.myWeek, { assignee: 'me', due: 'week' }),
    pill('done', 'Done this week', stats.myDoneThisWeek, { assignee: 'me', status: 'done' }));

  const main = h('section', { class: 'home-main', 'aria-label': 'My work' }, myWork(tasks, view, stats, today, ctx, el));
  const side = h('aside', { class: 'home-side' },
    inbox?.items?.length ? approvalsCard(inbox, ctx) : null,
    mine?.assets?.length ? equipmentCard(mine.assets) : null,
    setupCard(stats, ctx),
    isManager() ? teamCard(stats, ctx) : null);
  // Approvals need action: in one column (phones, tablets) CSS moves them above the task list.
  // Native replaceChildren() would print a skipped (null) part as the text "null".
  el.replaceChildren(...[head, notices?.some((a) => !a.read_at) ? announcementsCard(notices) : null, meetingsToday?.length ? meetingsCard(meetingsToday) : null, summary, h('div', { class: 'home-grid' }, main, side)].filter(Boolean));
}

function myWork(tasks, view, stats, today, ctx, el) {
  const tabs = h('div', { class: 'segmented home-tabs', role: 'group', 'aria-label': 'Whose work' },
    [['mine', 'Assigned to me', stats.myOpen], ['delegated', 'Created by me', stats.delegatedOpen]].map(([v, label, n]) => h('button', {
      type: 'button', 'aria-pressed': String(view === v), 'data-testid': `home-tab-${v}`,
      onclick: () => { if (view !== v) { store.set('homeView', v); draw(el, ctx); } },
    }, label, h('span', { class: 'tab-count' }, String(n)))));
  const headRow = h('div', { class: 'section-title' }, tabs, h('a', { href: '#/tasks', class: 'small hide-mobile', onclick: (e) => { e.preventDefault(); store.set('listFilters', { ...defaultsFilters(), ...(view === 'mine' ? { assignee: 'me' } : {}) }); ctx.navigate('/tasks'); } }, 'All tasks'));

  if (!tasks.length) {
    return [headRow, h('div', { class: 'card' }, view === 'mine'
      ? emptyState({ iconName: 'sparkle', title: 'You are all caught up', text: stats.teamTotal ? 'Nothing open is assigned to you.' : 'Add your first task to get started.', action: { label: 'New task', onClick: () => ctx.newTask({ assignee_id: state.me.id }) } })
      : emptyState({ iconName: 'users', title: 'Nothing waiting on others', text: 'Tasks you create for teammates show up here until they are done.' }))];
  }
  const groups = Object.fromEntries(SECTIONS.map((s) => [s.key, []]));
  for (const t of tasks) groups[sectionOf(t, today)].push(t);
  const folded = store.get('homeFolded', {});
  const sections = SECTIONS.filter((s) => groups[s.key].length).map((s) => {
    const items = groups[s.key];
    let expanded = false;
    const list = h('div', { class: 'task-list', role: 'list' });
    const more = h('button', { class: 'btn btn-ghost btn-sm home-more', type: 'button' });
    const fill = () => {
      const shown = expanded ? items : items.slice(0, SHOW);
      list.replaceChildren(...shown.map((t) => taskRow(t, { onOpen: (x) => ctx.openTask(x.id), compact: true, showAssignee: view === 'delegated' })));
      more.hidden = items.length <= SHOW;
      more.textContent = expanded ? 'Show less' : `Show ${items.length - SHOW} more`;
    };
    more.onclick = () => { expanded = !expanded; fill(); };
    fill();
    const open = folded[s.key] === undefined ? s.open : !folded[s.key];
    // Saved on the click itself (the "toggle" event arrives later, after a quick reload it can be lost).
    const box = h('details', { class: `card home-section sec-${s.key}`, open, 'data-section': s.key },
      h('summary', { onclick: () => { store.set('homeFolded', { ...store.get('homeFolded', {}), [s.key]: box.open }); } }, icon(s.icon), h('span', { class: 'sec-title' }, s.title), h('span', { class: 'sec-count' }, String(items.length))),
      list, more);
    return box;
  });
  return [headRow, h('div', { class: 'home-sections' }, sections),
    tasks.length >= LIMIT ? h('p', { class: 'muted small' }, `Showing the first ${LIMIT}. Open All tasks to see everything.`) : null];
}

// Announcements from admins and managers that this person has not dismissed yet.
// Today's meetings for this person (invited, organised, or office events).
function meetingsCard(list) {
  return h('section', { class: 'card card-pad home-mt', 'data-testid': 'home-meetings', 'aria-label': "Today's meetings" },
    h('div', { class: 'section-title' }, h('h2', {}, "Today's meetings"), h('a', { class: 'btn btn-ghost btn-sm', href: '#/meetings' }, 'All meetings')),
    h('div', { class: 'mt-list' }, list.map((m) => h('button', { class: 'mt-row', type: 'button', onclick: () => openMeeting(m.id) },
      h('span', { class: 'mt-time' }, meetingTime(m)),
      h('span', { class: 'mt-main' }, h('b', {}, m.title), h('span', { class: 'muted small' }, [m.location, m.link ? 'Online' : ''].filter(Boolean).join(' · ') || `by ${m.organizer_name}`)),
      m.my_response === 'pending' ? h('span', { class: 'chip ans-pending' }, 'Please answer') : null))));
}

function announcementsCard(list) {
  const card = h('section', { class: 'card card-pad ann-card', 'data-testid': 'announcements', 'aria-label': 'Announcements' });
  const draw = () => {
    const open = list.filter((a) => !a.read_at);
    if (!open.length) { card.remove(); return; }
    card.replaceChildren(h('ul', { class: 'rec-list' }, open.slice(0, 3).map((a) => h('li', { 'data-testid': 'announcement' },
      h('div', {}, h('b', {}, icon('bell'), ` ${a.title}`), a.body ? h('div', { class: 'ann-body small' }, a.body) : null,
        h('div', { class: 'muted small' }, `${a.author ?? ''}${a.expires_on ? ` · until ${new Date(`${a.expires_on}T00:00:00`).toLocaleDateString()}` : ''}`)),
      h('button', {
        class: 'btn btn-sm btn-ghost', type: 'button', 'data-testid': 'announcement-dismiss',
        onclick: async () => { a.read_at = Date.now(); draw(); post(`/announcements/${a.id}/read`).catch(() => {}); },
      }, 'Got it')))),
    open.length > 3 ? h('p', { class: 'muted small' }, `${open.length - 3} more after these.`) : null);
  };
  draw();
  return card;
}

// Company equipment this person holds (from their employee profile, when an admin linked one).
function equipmentCard(assets) {
  return h('section', { class: 'card card-pad', 'data-testid': 'my-equipment' },
    h('div', { class: 'section-title' }, h('h2', {}, icon('laptop'), ` Equipment with you (${assets.length})`)),
    h('ul', { class: 'rec-list' }, assets.map((a) => h('li', {},
      h('button', { class: 'link-like', type: 'button', onclick: () => openAsset(a.id) }, h('code', {}, a.asset_tag), ` ${a.name}`),
      a.serial_number ? h('span', { class: 'muted small' }, `S/N ${a.serial_number}`) : null))),
    h('p', { class: 'muted small' }, 'Something missing or wrong? Tell your admin.'));
}

function approvalsCard(inbox, ctx) {
  return h('section', { class: 'card card-pad approvals-inbox', 'data-testid': 'approvals-inbox' },
    h('div', { class: 'section-title' }, h('h2', {}, icon('shield'), ` Needs your approval (${inbox.waitingCount})`)),
    h('ul', { class: 'approval-list' }, inbox.items.slice(0, 5).map((a) => h('li', {
      role: 'button', tabindex: 0, 'data-approval': a.id,
      onclick: () => ctx.openTask(a.task_id),
      onkeydown: (e) => { if (e.key === 'Enter') ctx.openTask(a.task_id); },
    },
    h('div', { class: 'grow' }, h('b', {}, a.task_title), h('div', { class: 'muted small' }, `${a.requested_by_name}${a.note ? `: ${a.note.slice(0, 90)}` : ''}`)),
    h('span', { class: 'btn btn-sm btn-primary' }, 'Review')))));
}

/** Ticks itself from real data; hidden once everything is done or when dismissed. */
function setupCard(stats, ctx) {
  if (store.get('setupDismissed')) return null;
  const items = [
    { done: stats.teamTotal > 0, label: 'Add your first task', act: () => ctx.newTask() },
    isAdmin() ? { done: state.users.length > 1, label: 'Add a teammate', act: () => ctx.navigate('/users') } : null,
    { done: Boolean(state.me.twoFactor), label: 'Turn on two-step sign-in', act: () => ctx.navigate('/settings') },
    { done: isStandalone() || store.get('installSeen'), label: 'Install Opsly on your phone', act: () => { store.set('installSeen', true); ctx.navigate('/settings'); } },
  ].filter(Boolean);
  const left = items.filter((i) => !i.done).length;
  if (!left) return null;
  const card = h('section', { class: 'card card-pad setup-card', 'data-testid': 'setup-card' },
    h('div', { class: 'section-title' }, h('h2', {}, 'Get set up'), h('span', { class: 'muted small' }, `${items.length - left} of ${items.length}`)),
    h('div', { class: 'progress', 'aria-hidden': 'true' }, h('span', { style: `width:${((items.length - left) / items.length) * 100}%` })),
    h('ul', { class: 'setup-list' }, items.map((i) => h('li', { class: i.done ? 'done' : '' },
      h('span', { class: 'tick' }, icon('check')),
      i.done ? h('span', {}, i.label) : h('button', { class: 'link-like', type: 'button', onclick: i.act }, i.label)))),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'data-testid': 'setup-dismiss', onclick: () => { store.set('setupDismissed', true); card.remove(); } }, 'Hide'));
  return card;
}

function teamCard(stats, ctx) {
  const row = (label, n, filters, cls = '') => h('a', { class: `team-row ${cls}`, href: '#/tasks', onclick: (e) => { e.preventDefault(); store.set('listFilters', { ...defaultsFilters(), ...filters }); ctx.navigate('/tasks'); } },
    h('span', {}, label), h('b', {}, String(n)));
  return h('section', { class: 'card card-pad team-card', 'data-testid': 'team-card' },
    h('div', { class: 'section-title' }, h('h2', {}, 'Team'), h('a', { href: '#/reports', class: 'small' }, 'Reports')),
    row('Open', stats.teamOpen, {}),
    row('Overdue', stats.teamOverdue, { due: 'overdue' }, stats.teamOverdue ? 'attention' : ''),
    row('Done this week', stats.doneThisWeek, { status: 'done' }),
    stats.delegatedOverdue ? row('Overdue, created by you', stats.delegatedOverdue, { due: 'overdue' }, 'attention') : null);
}

export function defaultsFilters() {
  return { q: '', status: '', priority: '', category: '', assignee: '', due: '', sort: 'smart' };
}
