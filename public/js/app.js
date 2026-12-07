// Boot, routing and the side navigation.
import { store, TOKEN, forceStop, get, h, icon, isDirty, keepsGuard, clearLeaveGuard, confirmBig, connectEvents, onTaskEvent, menu, menuFrom, bytes, fail, contentKind, closeAllModals, closeMenu, toast, popover, closePopovers } from './core.js';
import { ic, logo, warnIcon } from './icons.js';
import { softwareTile, softwareGlyph, SOFTWARE } from './software.js';
import { startServer } from './startcheck.js';

const PAGES = {
  console: () => import('./pages/console.js'), config: () => import('./pages/console.js'),
  files: () => import('./pages/files.js'),
  datapacks: () => import('./pages/content.js'), mods: () => import('./pages/content.js'), modpack: () => import('./pages/content.js'),
  browse: () => import('./pages/browse.js'),
  jar: () => import('./pages/jar.js'), schedule: () => import('./pages/schedule.js'), players: () => import('./pages/players.js'), backups: () => import('./pages/backups.js'), connect: () => import('./pages/connect.js'), ports: () => import('./pages/ports.js'),
};
const nav = document.getElementById('nav');
const main = document.getElementById('main');
let current = null; // { key, page }
const updateCounts = new Map(); // serverId -> number of mod updates

export function go(hash) { if (location.hash !== hash) location.hash = hash; else route(); }
window.serinGo = go;

// Banner art rotates at random on each page, unless a server has one pinned.
export const BANNERS = { dusk: 'Dusk castle', jungle: 'Jungle temple' };
let lastBanner = null;
export function setBanner(pinned) {
  const names = Object.keys(BANNERS);
  let name = names.includes(pinned) ? pinned : null;
  if (!name) { const pool = names.filter((n) => n !== lastBanner); name = pool[Math.floor(Math.random() * pool.length)]; }
  lastBanner = name;
  document.body.style.setProperty('--banner', `url(img/banner-${name}.webp)`);
}

function parse() {
  const p = location.hash.replace(/^#\/?/, '').split('/');
  if (p[0] === 's' && p[1]) return { server: p[1], page: p[2] || 'console', arg: p.slice(3).join('/') };
  return { app: p[0] || 'home', arg: p.slice(1).join('/') };
}

export async function refreshState() {
  const s = await get('/api/state');
  store.servers = s.servers;
  store.system = s.system;
  for (const t of s.tasks) store.tasks.set(t.id, t);
  renderNav();
  return s;
}

const serverById = (id) => store.servers.find((s) => s.id === id);

let lastHash = location.hash;
let leaving = false;
async function route() {
  // Unsaved edits: step back to the page, ask, then continue if confirmed.
  if (!leaving && location.hash !== lastHash && isDirty(location.hash)) {
    const target = location.hash;
    leaving = true; history.replaceState(null, '', lastHash || '#/'); leaving = false;
    if (!(await confirmBig({ title: 'Leave without saving?', body: 'Changes on this page will be lost.', confirm: 'Leave', danger: true }))) return;
    clearLeaveGuard(); location.hash = target; return;
  }
  lastHash = location.hash;
  if (!keepsGuard(location.hash)) clearLeaveGuard();
  closeAllModals(); closeMenu(); closePopovers();
  const r = parse();
  setBanner(r.app ? 'random' : serverById(r.server)?.banner);
  if (r.app) {
    store.current = null;
    renderNav();
    if (r.app === 'home') {
      if (store.servers.length) return go(`#/s/${(store.servers.find((s) => s.id === localStorage.lastServer) || store.servers[0]).id}/console`);
      return mount('home', () => import('./pages/create.js'), { home: true });
    }
    if (r.app === 'new') return mount('new', () => import('./pages/create.js'), {});
    if (r.app === 'import') return mount('import:' + (r.arg || ''), () => import('./pages/import.js'), { arg: r.arg });
    if (r.app === 'browse') {
      if (current?.key === 'browse' && current.page?.focus) return current.page.focus('browse', r.arg);
      return mount('browse', () => import('./pages/browse.js'), { sub: 'browse', arg: r.arg });
    }
    if (r.app === 'settings') return mount('settings', () => import('./pages/settings.js'), {});
    return go('#/');
  }
  if (!serverById(r.server)) { await refreshState(); if (!serverById(r.server)) return go('#/'); }
  store.current = r.server;
  localStorage.lastServer = r.server;
  renderNav(r.page === 'browse' ? (r.arg.startsWith('datapacks') ? 'datapacks' : 'mods') : r.page);
  const loader = PAGES[r.page] || PAGES.console;
  const mk = (await loader()).key;
  const key = `${r.server}:${typeof mk === 'function' ? mk(r.page) : mk || r.page}`;
  if (current?.key === key && current.page.focus) { current.page.focus(r.page, r.arg); return; }
  return mount(key, loader, { id: r.server, sub: r.page, arg: r.arg });
}

async function mount(key, loader, ctx) {
  current?.page?.destroy?.();
  const mod = await loader();
  const token = {};
  current = { key, page: null, token };
  main.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, 'Loading…')));
  main.scrollTop = 0;
  try {
    const page = await mod.mount({ ...ctx, server: ctx.id ? serverById(ctx.id) : null, go, refreshState, updateCounts, renderNav });
    if (current.token !== token) { page.destroy?.(); return; }
    current.page = page;
    main.replaceChildren(page.el);
    page.focus?.(ctx.sub, ctx.arg);
  } catch (e) {
    console.error(e);
    main.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, h('h3', {}, 'Couldn\'t load this page'), e.message)));
  }
}

// ---------- nav ----------
const ITEMS = [
  ['console', 'Console', 'console'], ['config', 'Config', 'config'], ['files', 'Files', 'folder'], ['datapacks', 'Datapacks', 'datapack'],
  ['mods', 'Mods', 'mods'], ['modpack', 'Modpacks', 'cube'], ['jar', 'Server JAR', 'jar'], '-', ['players', 'Players', 'players'], ['backups', 'Backups', 'backup'], ['schedule', 'Schedule', 'clock'], ['connect', 'Connect', 'globe'], ['ports', 'Ports', 'plug'],
];

function statusLabel(s) {
  return { online: 'Online', offline: 'Offline', starting: 'Starting', stopping: 'Stopping', crashed: 'Crashed', installing: 'Installing' }[s] || s;
}

/** Server icon: its own picture with a software badge, or the software logo tile. */
export function serverIcon(s, size = 38) {
  const wrap = h('span', { class: 'sv-wrap' });
  if (s?.hasIcon) {
    wrap.append(h('img', { src: `/api/servers/${s.id}/icon?v=${s.iconV || 0}`, alt: '', style: { width: size + 'px', height: size + 'px', borderRadius: Math.round(size * 0.26) + 'px', imageRendering: 'pixelated', display: 'block' } }));
    if (SOFTWARE[s.type]) wrap.append(h('span', { class: 'sv-badge' }, softwareGlyph(s.type, Math.max(12, Math.round(size * 0.34)))));
  } else wrap.append(softwareTile(s?.type || 'vanilla', size));
  return wrap;
}

// Small Start / Restart / Stop bar on every server page except Console.
const powerbar = h('div', { id: 'powerbar', class: 'hidden', role: 'toolbar', 'aria-label': 'Server power' });
document.body.append(powerbar);
function renderPowerbar(page) {
  const s = store.current ? serverById(store.current) : null;
  const show = !!s && page !== 'console' && page !== 'config' && !!parse().server;
  document.body.classList.toggle('has-powerbar', show);
  powerbar.classList.toggle('hidden', !show);
  if (!show) return;
  const st = s.status;
  const live = st === 'online' || st === 'starting';
  const b = (cls, icoName, label, disabled, run) => h('button', { type: 'button', class: `btn ${cls}`, disabled, html: ic(icoName) + label, onclick: run });
  powerbar.replaceChildren(
    b('start', 'play', 'Start', live || st === 'stopping', () => startServer(s.id, { onFindMod: (q) => go(`#/s/${s.id}/browse/${contentKind(s.type) || 'datapacks'}/q:${encodeURIComponent(q)}`) })),
    b('', 'restart', 'Restart', !live, () => fetch(`/api/servers/${s.id}/restart`, { method: 'POST', headers: { 'x-serin': TOKEN } })),
    b('stop', 'stop', st === 'stopping' ? 'Force stop' : 'Stop', !(live || st === 'stopping'), () => (st === 'stopping' ? forceStop(s.id) : fetch(`/api/servers/${s.id}/stop`, { method: 'POST', headers: { 'x-serin': TOKEN } }))));
}

function renderNav(active = parse().page) {
  renderPowerbar(active);
  const s = store.current ? serverById(store.current) : null;
  const items = [];
  items.push(h('div', { class: 'brand', html: logo(30, 44) + '<span>Serin Manager</span>' }));
  const sw = h('button', { type: 'button', class: 'switcher', 'aria-haspopup': 'menu', onclick: (e) => openSwitcher(e.currentTarget) },
    s ? serverIcon(s, 38) : h('span', { class: 'sv-icon', html: ic('plus') }),
    h('span', { class: 'n' }, h('b', {}, s ? s.name : store.servers.length ? 'Choose a server' : 'No servers yet'), s ? h('span', { class: `status-text st-${s.status}` }, '● ' + statusLabel(s.status)) : null),
    s?.issues ? h('span', { html: warnIcon() }) : null,
    icon('down'));
  items.push(sw);
  if (s) {
    const kind = contentKind(s.type);
    for (const it of ITEMS) {
      if (it === '-') { items.push(h('div', { class: 'sep' })); continue; }
      const [key, label0, ico] = it;
      let label = label0;
      if (key === 'mods' && kind === 'plugins') label = 'Plugins';
      if (key === 'modpack' && kind !== 'mods') continue;
      const warn = (key === 'console' && s.issueAreas?.includes('console')) || (key === 'mods' && s.issueAreas?.includes('mods'));
      const count = key === 'mods' ? updateCounts.get(s.id) : 0;
      items.push(h('a', { class: 'item' + (active === key ? ' on' : ''), href: `#/s/${s.id}/${key}` }, icon(ico), h('span', { class: 'grow' }, label), count ? h('span', { class: 'badge', 'data-tip': `${count} updates` }, count) : null, warn ? h('span', { html: warnIcon() }) : null));
    }
  }
  items.push(h('div', { class: 'grow' }));
  items.push(h('a', { class: 'item' + (parse().app === 'browse' ? ' on' : ''), href: '#/browse' }, icon('compass'), 'Browse'));
  items.push(h('a', { class: 'item' + (parse().app === 'import' ? ' on' : ''), href: '#/import' }, icon('import'), 'Import server'));
  items.push(h('a', { class: 'item' + (parse().app === 'new' ? ' on' : ''), href: '#/new' }, icon('plus'), 'New server'));
  const sys = store.system;
  const used = sys ? sys.totalMem - sys.freeMem : 0;
  items.push(h('div', { class: 'foot' },
    h('a', { class: 'icon-btn', href: '#/settings', 'data-tip': 'Settings', 'aria-label': 'Settings', html: ic('gear') }),
    sys ? h('div', { class: 'meter', 'data-tip': 'PC memory in use' }, h('div', { class: 'row' }, h('span', {}, 'PC memory'), h('b', {}, `${(used / 1024 ** 3).toFixed(0)} / ${(sys.totalMem / 1024 ** 3).toFixed(0)} GB (${Math.round(used / sys.totalMem * 100)}%)`)), h('div', { class: 'bar' }, h('i', { style: { width: `${Math.round(used / sys.totalMem * 100)}%` } }))) : null));
  nav.replaceChildren(...items);
}

const DOT = { online: 'var(--ok)', starting: 'var(--warn)', stopping: 'var(--warn)', crashed: 'var(--err)', offline: '#4b437f' };
function openSwitcher(btn) {
  const rows = store.servers.map((s) => h('button', { type: 'button', class: 'srow' + (s.id === store.current ? ' on' : ''), onclick: () => go(`#/s/${s.id}/console`) },
    serverIcon(s, 36),
    h('span', { class: 'col grow', style: { minWidth: 0 } }, h('b', { style: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, s.name), h('span', { class: 'meta' }, softwareGlyph(s.type, 13), `${SOFTWARE[s.type]?.label || s.type} ${s.mc}`)),
    h('span', { class: 'dot', 'data-tip': statusLabel(s.status), style: { background: DOT[s.status] || DOT.offline } })));
  popover(btn, [
    ...rows, rows.length ? h('hr') : null,
    h('button', { type: 'button', class: 'srow', onclick: () => go('#/new') }, h('span', { class: 'sv-icon', style: { width: '36px', height: '36px', background: 'var(--grad)' }, html: ic('plus') }), h('b', {}, 'New server')),
    h('button', { type: 'button', class: 'srow', onclick: () => go('#/import') }, h('span', { class: 'sv-icon', style: { width: '36px', height: '36px', background: 'var(--grad)' }, html: ic('import') }), h('b', {}, 'Import server')),
    h('button', { type: 'button', class: 'srow', onclick: () => go('#/browse/modpacks') }, h('span', { class: 'sv-icon', style: { width: '36px', height: '36px', background: 'var(--grad)' }, html: ic('compass') }), h('b', {}, 'Browse modpacks')),
  ]);
}

// ---------- events ----------
function onEvent(ev) {
  if (ev.type === 'task') onTaskEvent(ev.task);
  if (ev.type === 'servers') { clearTimeout(onEvent.t); onEvent.t = setTimeout(() => refreshState().catch(() => {}), 150); }
  if (ev.type === 'status') { const s = serverById(ev.serverId); if (s) { s.status = ev.status; renderNav(); } }
  if (ev.type === 'issues') { const s = serverById(ev.serverId); if (s) { s.issues = ev.issues.length; s.issueAreas = [...new Set(ev.issues.map((i) => i.area))]; renderNav(); } }
  if (ev.type === 'players') { const s = serverById(ev.serverId); if (s) s.playerCount = ev.players.length; }
  current?.page?.onEvent?.(ev);
}

// Files dropped anywhere outside a drop zone shouldn't navigate the window away.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

async function boot() {
  try { await refreshState(); } catch (e) { fail(e); }
  connectEvents(onEvent);
  setInterval(async () => { try { store.system = await get('/api/system'); renderNav(); } catch {} }, 10000);
  window.addEventListener('hashchange', route);
  // Desktop app: show a toast once an update has downloaded.
  let shownFor = null;
  window.serin?.onUpdate?.((u) => {
    if (u.status === 'ready' && shownFor !== u.version) {
      shownFor = u.version;
      toast(`Update ready: ${u.version}`, { timeout: 0, actions: [{ label: 'Restart', primary: true, run: () => window.serin.installUpdate() }] });
    }
  });
  route();
}
boot();
