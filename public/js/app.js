import { api, h, state, toast, btn, form, initials, card } from './core.js';
import { home } from './home.js';
import * as p from './pages.js';
import * as m from './manage.js';

const ROUTES = {
  '': ['Home', '🏠', home, 'me'],
  attendance: ['My attendance', '🗓️', p.attendance, 'me'],
  leave: ['Leave', '🌴', p.leave, 'me'],
  requests: ['Attendance requests', '📝', p.requests, 'me'],
  expenses: ['Expense claims', '🧾', p.expenses, 'me'],
  payslips: ['Payslips', '💰', p.payslip, 'me'],
  holidays: ['Holidays', '🎉', p.holidays, 'me'],
  announcements: ['Announcements', '📣', p.announcements, 'me'],
  directory: ['Directory', '👥', p.directory, 'me'],
  helpdesk: ['Helpdesk', '🛟', p.helpdesk, 'me'],
  profile: ['My profile and face', '🙂', p.profile, 'me'],
  notifications: ['Notifications', '🔔', p.notifications, 'me'],
  overview: ['Company overview', '📊', m.overview, 'manage'],
  approvals: ['Approvals', '✅', m.approvals, 'manage'],
  employees: ['Employees', '🧑‍💼', m.employees, 'manage'],
  reports: ['Reports', '📈', m.reports, 'manage'],
  tickets: ['Helpdesk tickets', '🎫', m.tickets, 'manage'],
  setup: ['Company setup', '⚙️', m.setup, 'hr'],
  logs: ['Security logs', '🛡️', m.logs, 'manage'],
};
const allowed = (scope) => scope === 'me'
  || (scope === 'manage' && ['HR', 'CEO'].includes(state.me.role))
  || (scope === 'hr' && state.me.role === 'HR');

const app = document.getElementById('app');
let cleanup = null;
let shell = null;
let renderId = 0;

const brand = () => h('div', { class: 'brand' }, h('img', { src: '/icon-192.png', alt: '' }), 'HITL Connect');

function authScreen(...content) {
  cleanup?.(); cleanup = null; shell = null;
  document.querySelectorAll('.modal').forEach((x) => x.remove());
  app.replaceChildren(h('div', { class: 'auth' }, card(h('img', { src: '/icon-512.png', alt: '' }), h('h1', {}, 'HITL Connect'), ...content)));
}

function login() {
  authScreen(h('p', { class: 'muted' }, 'Sign in to mark your attendance'),
    form([
      { name: 'login', label: 'Email or employee code', required: true, autocomplete: 'username', wide: true },
      { name: 'password', label: 'Password', type: 'password', required: true, autocomplete: 'current-password', wide: true },
    ], 'Sign in', async (d) => { await api('/auth/login', d); location.hash = '#/'; await start(); }),
    h('button', { class: 'link', onclick: forgot }, 'Forgot password?'));
}

function forgot() {
  authScreen(h('p', { class: 'muted' }, 'We will email you a reset link'),
    form([{ name: 'email', label: 'Work email', type: 'email', required: true, wide: true }], 'Send link', async (d) => { toast((await api('/auth/forgot-password', d)).message, 'ok'); login(); }),
    h('button', { class: 'link', onclick: login }, 'Back to sign in'));
}

function reset(token) {
  authScreen(h('p', { class: 'muted' }, 'Choose a new password (8+ characters with upper, lower, number, symbol)'),
    form([{ name: 'password', label: 'New password', type: 'password', required: true, autocomplete: 'new-password', wide: true }], 'Save password', async (d) => {
      toast((await api('/auth/reset-password', { ...d, token })).message, 'ok');
      history.replaceState(null, '', '#/');
      login();
    }));
}

function forcePassword() {
  authScreen(h('p', { class: 'muted' }, `Welcome ${state.me.name}. Set your own password to continue.`), p.passwordForm(() => start()));
}

async function signOut() {
  await api('/auth/logout', {});
  state.me = null;
  location.hash = '#/';
  login();
}

function buildShell() {
  const badge = h('span', { class: 'badge' });
  const main = h('main', { id: 'main' });
  const links = {};
  const groups = [['My work', 'me'], ['Management', 'manage']];
  const setOpen = (open) => { root.classList.toggle('open', open); menu.setAttribute('aria-expanded', open); };
  const nav = h('nav', { class: 'nav', 'aria-label': 'Menu' }, groups.map(([label, scope]) => {
    const items = Object.entries(ROUTES).filter(([, r]) => (r[3] === scope || (scope === 'manage' && r[3] === 'hr')) && allowed(r[3]));
    return items.length ? [h('div', { class: 'group' }, label), items.map(([key, r]) => (links[key] = h('a', { href: `#/${key}`, onclick: () => setOpen(false) }, h('span', { 'aria-hidden': 'true' }, r[1]), r[0])))] : null;
  }), h('div', { class: 'group' }, 'Account'), h('a', { href: '#/', onclick: (e) => { e.preventDefault(); signOut(); } }, h('span', {}, '🚪'), 'Sign out'));
  const menu = h('button', { class: 'iconbtn', 'aria-label': 'Open menu', 'aria-expanded': 'false', onclick: () => setOpen(true) }, '☰');
  const root = h('div', {},
    h('header', { class: 'topbar' }, menu, brand(), h('button', { class: 'iconbtn', 'aria-label': 'Notifications', onclick: () => { location.hash = '#/notifications'; } }, '🔔', badge)),
    h('div', { class: 'scrim', onclick: () => setOpen(false) }),
    h('aside', { class: 'drawer' }, h('div', { class: 'who' }, h('div', { class: 'avatar' }, initials(state.me.name)), h('b', {}, state.me.name), h('div', { class: 'small' }, `${state.me.emp_code} · ${state.me.designation || state.me.role}`)), nav),
    main);
  addEventListener('keydown', (e) => e.key === 'Escape' && setOpen(false));
  app.replaceChildren(root);
  const paintBadge = () => { badge.textContent = state.me.unread; badge.hidden = !state.me.unread; };
  paintBadge();
  return { main, links, setOpen, paintBadge };
}

async function render() {
  if (!state.me) return;
  const mine = ++renderId;
  const key = location.hash.replace(/^#\/?/, '');
  const route = ROUTES[key] && allowed(ROUTES[key][3]) ? ROUTES[key] : ROUTES[''];
  cleanup?.(); cleanup = null;
  document.querySelectorAll('.modal').forEach((x) => x.remove());
  shell ||= buildShell();
  shell.setOpen(false);
  for (const [k, a] of Object.entries(shell.links)) a.classList.toggle('active', ROUTES[k] === route);
  const view = h('div');
  shell.main.replaceChildren(view);
  document.title = `${route[0]} · HITL Connect`;
  try {
    const result = await route[2](view);
    if (typeof result === 'function') {
      if (mine === renderId) cleanup = result; else result();
    }
  } catch (e) {
    toast(e.message, 'bad');
    view.append(card(h('p', {}, e.message), btn('Try again', render)));
  }
}

async function start() {
  const token = location.hash.match(/^#\/reset\/([0-9a-f]{64})$/)?.[1];
  if (token) return reset(token);
  try { state.me = await api('/me'); } catch { return login(); }
  if (state.me.must_change_password) return forcePassword();
  shell = null;
  await render();
}

addEventListener('hashchange', () => (location.hash.startsWith('#/reset/') ? start() : render()));
addEventListener('refresh', render);
addEventListener('badge', () => shell?.paintBadge());
addEventListener('reload-me', async () => { state.me = await api('/me'); render(); });
addEventListener('signed-out', () => { toast('Your session ended. Please sign in again'); login(); });
start();
