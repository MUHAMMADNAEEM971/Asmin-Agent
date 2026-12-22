import { h, icon, localDateStr } from '../dom.js';
import { get } from '../api.js';
import { state, store, isAdmin } from '../state.js';
import { taskRow, emptyState, loading } from '../components.js';

export default {
  title: 'Home',
  async render(el, ctx) {
    el.append(loading());
    ctx.onTasksChanged(() => draw(el, ctx));
    await draw(el, ctx);
  },
};

async function draw(el, ctx) {
  {
    const today = localDateStr();
    const [stats, mine, recent, inbox] = await Promise.all([
      get(`/stats?today=${today}`),
      get(`/tasks?assignee=me&open=1&sort=smart&limit=8&today=${today}`),
      get('/tasks?sort=updated&limit=6'),
      state.me.role === 'member' ? null : get('/approvals?view=waiting'),
    ]);
    el.replaceChildren();
    const hour = new Date().getHours();
    const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

    el.append(h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, `${greet}, ${state.me.name.split(' ')[0]}`),
        h('div', { class: 'muted' }, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.newTask() }, icon('plus'), 'New task')));

    if (!store.get('welcomeDismissed')) {
      const card = h('section', { class: 'card welcome', 'aria-label': 'Getting started' },
        h('div', { style: 'display:flex;justify-content:space-between;gap:12px;align-items:flex-start' },
          h('div', {}, h('h2', {}, 'Welcome to Opsly'), h('p', { style: 'margin:4px 0 0;opacity:.9' }, 'Three steps to get your admin work organised.')),
          h('button', { class: 'btn btn-sm', type: 'button', style: 'background:rgba(255,255,255,.15);color:inherit', onclick: () => { store.set('welcomeDismissed', true); card.remove(); } }, 'Dismiss')),
        h('div', { class: 'steps' },
          step('1', 'Add your first task', 'Type in the quick-add bar, e.g. "Renew domain friday !high".', 'Add a task', () => ctx.newTask()),
          step('2', 'Use a template', 'Onboarding, offboarding and IT checks with ready checklists.', 'Browse templates', () => ctx.navigate('/templates')),
          isAdmin() ? step('3', 'Invite your team', 'Add teammates and choose what each person can do.', 'Add people', () => ctx.navigate('/users'))
            : step('3', 'Plan your week', 'See everything by due date in the calendar.', 'Open calendar', () => ctx.navigate('/calendar'))));
      el.append(card);
    }

    el.append(h('div', { class: 'grid-stats' },
      stat('My overdue', stats.myOverdue, 'alert', stats.myOverdue ? 'attention' : '', '/tasks', { assignee: 'me', due: 'overdue' }),
      stat('Due today', stats.myToday, 'calendar', '', '/tasks', { assignee: 'me', due: 'today' }),
      stat('My open tasks', stats.myOpen, 'list', 'brand', '/tasks', { assignee: 'me', status: '' }),
      stat('Done this week', stats.doneThisWeek, 'check', '', '/tasks', { status: 'done' })));

    function stat(label, n, ic, cls, path, filters) {
      return h('a', {
        class: `card stat ${cls}`, href: `#${path}`, 'data-testid': `stat-${label.toLowerCase().replace(/\s+/g, '-')}`,
        onclick: (e) => { e.preventDefault(); store.set('listFilters', { ...defaultsFilters(), ...filters }); ctx.navigate(path); },
      }, h('span', { class: 'lbl' }, icon(ic), label), h('span', { class: 'num' }, String(n)));
    }

    if (inbox?.items.length) {
      el.append(h('section', { class: 'card card-pad approvals-inbox', 'data-testid': 'approvals-inbox', style: 'margin-bottom:16px' },
        h('div', { class: 'section-title' }, h('h2', {}, icon('shield'), ` Waiting for your approval (${inbox.waitingCount})`)),
        h('ul', { class: 'approval-list' }, inbox.items.slice(0, 6).map((a) => h('li', {
          role: 'button', tabindex: 0, 'data-approval': a.id,
          onclick: () => ctx.openTask(a.task_id),
          onkeydown: (e) => { if (e.key === 'Enter') ctx.openTask(a.task_id); },
        },
        h('div', { class: 'grow' }, h('b', {}, a.task_title), h('div', { class: 'muted small' }, `${a.requested_by_name}${a.note ? `: ${a.note.slice(0, 90)}` : ''}`)),
        h('span', { class: 'btn btn-sm btn-primary' }, 'Review'))))));
    }

    const mineList = mine.length
      ? h('div', { class: 'card task-list', role: 'list' }, mine.map((t) => taskRow(t, { onOpen: (x) => ctx.openTask(x.id) })))
      : h('div', { class: 'card' }, emptyState({ iconName: 'sparkle', title: 'You are all caught up', text: 'No open tasks are assigned to you.', action: { label: 'Create a task', onClick: () => ctx.newTask({ assignee_id: state.me.id }) } }));
    const recentList = recent.length
      ? h('div', { class: 'card task-list', role: 'list' }, recent.map((t) => taskRow(t, { onOpen: (x) => ctx.openTask(x.id) })))
      : h('div', { class: 'card' }, emptyState({ iconName: 'history', title: 'No activity yet', text: 'Tasks your team works on will appear here.' }));

    el.append(h('div', { class: 'two-col' },
      h('section', {}, h('div', { class: 'section-title' }, h('h2', {}, 'My focus'), h('a', { href: '#/tasks', class: 'small' }, 'See all')), mineList),
      h('section', {}, h('div', { class: 'section-title' }, h('h2', {}, 'Recently updated'), h('span', { class: 'muted small' }, `${stats.teamOpen} open · ${stats.teamOverdue} overdue`)), recentList)));
  }
}

function step(n, title, text, label, onClick) {
  return h('div', { class: 'step' },
    h('span', { class: 'avatar', style: 'background:#fff;color:var(--brand)' }, n),
    h('div', {}, h('b', {}, title), h('span', { class: 'small', style: 'opacity:.9' }, text),
      h('div', {}, h('button', { class: 'btn btn-sm btn-accent', type: 'button', onclick: onClick }, label))));
}

export function defaultsFilters() {
  return { q: '', status: '', priority: '', category: '', assignee: '', due: '', sort: 'smart' };
}
