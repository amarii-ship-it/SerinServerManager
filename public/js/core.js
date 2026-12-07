// Shared plumbing: API calls, live events, DOM helpers, toasts, menus, modals, formatting.
import { ic } from './icons.js';

// Let null/false children be skipped everywhere, like in h().
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  for (const m of ['append', 'prepend', 'replaceChildren']) {
    const orig = proto[m];
    proto[m] = function (...a) { return orig.apply(this, a.flat(Infinity).filter((x) => x != null && x !== false)); };
  }
}

/** Sent with every change; the desktop app gives each launch its own. */
export const TOKEN = window.serin?.token || '1';

export const store = { servers: [], system: null, tasks: new Map(), current: null, details: null, listeners: new Set() };

export async function api(method, url, body, { raw = false } = {}) {
  const opts = { method, headers: { 'x-serin': TOKEN } };
  if (body instanceof Blob || body instanceof File) { opts.body = body; }
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
  const res = await fetch(url, opts);
  if (raw) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
  return data;
}
export const get = (u) => api('GET', u);
export const post = (u, b) => api('POST', u, b ?? {});

/** Upload a File with progress. */
export function upload(url, file, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', url);
    x.setRequestHeader('x-serin', TOKEN);
    x.upload.onprogress = (e) => onProgress && e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText); } catch {} x.status < 300 ? resolve(d) : reject(new Error(d.error || 'Upload failed')); };
    x.onerror = () => reject(new Error('Upload failed'));
    x.send(file);
  });
}

// ---------- live events ----------
export function connectEvents(onEvent) {
  const es = new EventSource('/api/events');
  es.onmessage = (m) => { try { onEvent(JSON.parse(m.data)); } catch (e) { console.error(e); } };
  return es;
}

// ---------- DOM ----------
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
export const icon = (name, cls) => { const t = document.createElement('template'); t.innerHTML = ic(name, cls); return t.content.firstChild; };
export const frag = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content; };

/** Empty state with the flame art. */
export function emptyState(iconName, title, text, action) {
  return h('div', { class: 'empty' }, h('img', { class: 'em-ic', src: 'img/flame.webp', alt: '' }), title ? h('h3', {}, title) : null, text ? h('div', {}, text) : null, action ? h('div', { style: { marginTop: '14px' } }, action) : null);
}

/** Sticky "Changes not saved" notice with Discard and Save. */
export function unsavedNotice({ onSave, onDiscard }) {
  const el = h('div', { class: 'unsaved hidden', role: 'status' },
    h('span', { html: ic('warn') }), h('span', { class: 'grow' }, 'Changes not saved'),
    h('button', { type: 'button', class: 'btn small ghost', onclick: () => onDiscard() }, 'Discard'),
    h('button', { type: 'button', class: 'btn small primary', onclick: () => onSave() }, 'Save'));
  return {
    el,
    show(on) { el.classList.toggle('hidden', !on); },
    flash() { el.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }], { duration: 260 }); },
  };
}

/** Floating panel anchored under an element; closes on outside click. */
const pops = new Set();
export function closePopovers() { for (const c of [...pops]) c(); }
export function popover(anchor, content) {
  closeMenu(); closePopovers();
  const el = h('div', { class: 'pop', role: 'menu' }, content);
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  el.style.left = Math.min(r.left, window.innerWidth - el.offsetWidth - 8) + 'px';
  el.style.top = Math.min(r.bottom + 6, window.innerHeight - el.offsetHeight - 8) + 'px';
  const close = () => { el.remove(); document.removeEventListener('mousedown', out); pops.delete(close); };
  pops.add(close);
  const out = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener('mousedown', out));
  el.addEventListener('click', (e) => { if (e.target.closest('button')) close(); });
  return { el, close };
}

export function switchEl(checked, onChange, label) {
  const input = h('input', { type: 'checkbox', 'aria-label': label || null });
  input.checked = !!checked;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'switch' }, input, h('i'));
}

// ---------- formatting ----------
export function bytes(n) {
  if (n == null) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}
export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}m`;
  const hrs = Math.floor(m / 60);
  if (hrs < 48) return `${hrs}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}
export function when(t) {
  if (!t) return 'Never';
  const d = new Date(t), now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Today, ${time}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${time}`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }) + `, ${time}`;
}
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---------- player heads (cached skin faces, pixel fallback) ----------
function hash(s) { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; }
function fallbackFace(name) {
  const n = hash(name);
  const skins = ['#e0b08a', '#c98e66', '#f0c9a4', '#8d5a3b', '#f2d3b3'];
  const hair = ['#3b2a1e', '#d8c27a', '#7a3b1f', '#1f1f1f', '#a0522d', '#5b3a8a'];
  const eye = ['#3b6fd6', '#3c8a4a', '#5a3a8a', '#6b4a2a'];
  const s = skins[n % 5], hr = hair[(n >> 3) % 6], e = eye[(n >> 6) % 4];
  return `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8' shape-rendering='crispEdges'><rect width='8' height='8' fill='${s}'/><rect width='8' height='3' fill='${hr}'/><rect y='3' width='1' height='2' fill='${hr}'/><rect x='7' y='3' width='1' height='2' fill='${hr}'/><rect x='1' y='4' width='2' height='1' fill='#fff'/><rect x='5' y='4' width='2' height='1' fill='#fff'/><rect x='2' y='4' width='1' height='1' fill='${e}'/><rect x='5' y='4' width='1' height='1' fill='${e}'/><rect x='3' y='6' width='2' height='1' fill='#9a5a44'/></svg>`)}")`;
}
const skinOk = new Map();
export function head(name, { large = false, uuid } = {}) {
  const el = h('span', { class: 'head' + (large ? ' lg' : ''), title: name });
  const size = large ? 36 : 28;
  el.style.backgroundImage = fallbackFace(name);
  el.style.backgroundSize = '100% 100%';
  const url = `/api/skin/${encodeURIComponent(name)}${uuid ? `?uuid=${uuid}` : ''}`;
  const apply = () => {
    // Face (8,8) and hat layer (40,8) of a 64x64 skin, scaled up.
    const s = size * 8;
    el.style.backgroundImage = `url("${url}"), url("${url}")`;
    el.style.backgroundSize = `${s}px ${s}px, ${s}px ${s}px`;
    el.style.backgroundPosition = `-${size * 5}px -${size}px, -${size}px -${size}px`;
  };
  if (skinOk.get(name) === true) apply();
  else if (skinOk.get(name) !== false) {
    const img = new Image();
    img.onload = () => { skinOk.set(name, true); apply(); };
    img.onerror = () => skinOk.set(name, false);
    img.src = url;
  }
  return el;
}

// ---------- tooltips ----------
let tip;
document.addEventListener('mouseover', (e) => {
  const t = e.target.closest('[data-tip]');
  if (!t) { tip?.remove(); tip = null; return; }
  if (!tip) { tip = h('div', { class: 'tooltip' }); document.body.append(tip); }
  tip.textContent = t.dataset.tip;
  const r = t.getBoundingClientRect();
  const w = tip.offsetWidth;
  tip.style.left = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2)) + 'px';
  tip.style.top = (r.bottom + 6 + 24 > window.innerHeight ? r.top - 30 : r.bottom + 6) + 'px';
});

// ---------- context menus ----------
let menuEl;
export function closeMenu() { menuEl?.remove(); menuEl = null; }
export function menu(x, y, items) {
  closeMenu();
  menuEl = h('div', { class: 'menu', role: 'menu' });
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { menuEl.append(h('hr')); continue; }
    if (it.label && it.header) { menuEl.append(h('div', { class: 'lbl' }, it.label)); continue; }
    menuEl.append(h('button', { type: 'button', role: 'menuitem', class: it.red ? 'red' : '', disabled: it.disabled, onclick: () => { closeMenu(); it.run(); } }, it.icon ? icon(it.icon) : null, it.label));
  }
  document.body.append(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px';
  menuEl.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px';
}
document.addEventListener('mousedown', (e) => { if (menuEl && !menuEl.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const had = pops.size || menuEl; closeMenu(); closePopovers(); if (!had) topModal()?.close(); } });
window.addEventListener('blur', closeMenu);
export function menuFrom(btn, items) { const r = btn.getBoundingClientRect(); menu(r.left, r.bottom + 4, items); }

// ---------- modals ----------
const modals = [];
const topModal = () => modals[modals.length - 1];
export function closeAllModals() { [...modals].reverse().forEach((m) => m.close()); }
export function modal({ title, body, footer, wide = false, onClose }) {
  const app = document.getElementById('app');
  const box = h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-label': title });
  const root = h('div', { class: 'modal-root' }, box);
  const m = {
    root, box,
    close() { root.remove(); modals.splice(modals.indexOf(m), 1); if (!modals.length) app.classList.remove('blurred'); onClose?.(); if (prev?.isConnected) prev.focus(); },
    set(title2, body2, footer2) {
      box.replaceChildren(
        h('div', { class: 'mh' }, h('h2', {}, title2), h('button', { type: 'button', class: 'close-x', 'aria-label': 'Close', onclick: () => m.close(), html: '<svg viewBox="0 0 24 24"><path d="M5 6.4 6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6z"/></svg>' })),
        h('div', { class: 'mb' }, body2),
        footer2 ? h('div', { class: 'mf' }, footer2) : null,
      );
    },
  };
  root.addEventListener('mousedown', (e) => { if (e.target === root) m.close(); });
  // Keep Tab inside the modal, and give focus back to where it was on close.
  const prev = document.activeElement;
  const focusables = () => [...box.querySelectorAll('button:not(:disabled),input:not(:disabled),select,textarea,a[href],[tabindex="0"]')].filter((x) => x.offsetParent !== null);
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const f = focusables(); if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    else if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  });
  m.set(title, body, footer);
  modals.push(m);
  app.classList.add('blurred');
  app.append(root);
  requestAnimationFrame(() => { if (box.contains(document.activeElement)) return; const f = focusables(); (f.find((x) => !x.classList.contains('close-x')) || f[0])?.focus(); });
  return m;
}

/** Only for big, hard-to-undo actions. */
export function confirmBig({ title, body, confirm, danger = true, typeToConfirm }) {
  return new Promise((resolve) => {
    let ok = false;
    const input = typeToConfirm ? h('input', { class: 'in', 'aria-label': `Type ${typeToConfirm}` }) : null;
    const btn = h('button', { type: 'button', class: 'btn ' + (danger ? 'danger' : 'primary'), disabled: !!typeToConfirm, onclick: () => { ok = true; m.close(); } }, confirm);
    input?.addEventListener('input', () => { btn.disabled = input.value.trim() !== typeToConfirm; });
    const m = modal({
      title,
      body: h('div', { class: 'col', style: { gap: '12px' } }, h('div', { class: 'txt' }, body), typeToConfirm ? h('div', { class: 'field' }, h('label', {}, `Type "${typeToConfirm}"`), input) : null),
      footer: [h('button', { type: 'button', class: 'btn ghost', style: { marginRight: 'auto' }, onclick: () => m.close() }, 'Cancel'), btn],
      onClose: () => resolve(ok),
    });
    input?.focus();
  });
}

/** Two-click confirm on a button: first click arms it. */
export function twoClick(btn, armedLabel, run) {
  let armed = false, t;
  const label = btn.innerHTML;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!armed) { armed = true; btn.textContent = armedLabel; btn.classList.add('danger'); t = setTimeout(() => { armed = false; btn.innerHTML = label; btn.classList.remove('danger'); }, 3500); return; }
    clearTimeout(t); run();
  });
  return btn;
}

// ---------- toasts ----------
let toastBox;
export function toast(text, { kind = '', actions = [], timeout = 6000, detail } = {}) {
  if (!toastBox) { toastBox = h('div', { class: 'toasts', 'aria-live': 'polite' }); document.body.append(toastBox); }
  const el = h('div', { class: 'toast ' + kind });
  const close = () => el.remove();
  el.append(h('div', { class: 'row' }, h('b', {}, text), h('button', { type: 'button', class: 'sq-btn', 'aria-label': 'Close', onclick: close, html: '<svg viewBox="0 0 24 24"><path d="M5 6.4 6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6z"/></svg>' })));
  if (detail) el.append(h('div', { style: { fontSize: '13px' } }, detail));
  if (actions.length) el.append(h('div', { class: 'acts' }, actions.map((a) => h('button', { type: 'button', class: 'btn small' + (a.primary ? ' primary' : ''), onclick: () => { close(); a.run(); } }, a.label))));
  toastBox.append(el);
  if (timeout) setTimeout(close, timeout);
  return { el, close };
}
export const fail = (e) => toast(e.message || String(e), { kind: 'err', timeout: 9000 });

/** Toast that follows a background task until it ends. */
const taskToasts = new Map();
export function trackTask(t, { onDone, doneText } = {}) {
  if (!t?.id) return;
  const bar = h('div', { class: 'progress indet' }, h('i'));
  const msg = h('div', { style: { fontSize: '13px' } }, '');
  const tt = toast(t.label, { timeout: 0 });
  tt.el.append(msg, bar);
  taskToasts.set(t.id, { tt, bar, msg, onDone, doneText });
}
export function onTaskEvent(t) {
  store.tasks.set(t.id, t);
  const e = taskToasts.get(t.id);
  if (!e) return;
  e.msg.textContent = t.message || '';
  if (t.progress != null) { e.bar.classList.remove('indet'); e.bar.firstChild.style.width = `${Math.round(t.progress * 100)}%`; }
  if (t.status === 'done') {
    e.tt.close(); taskToasts.delete(t.id);
    // A task can finish with a caveat (a backup missing locked files): show it, and keep it up.
    if (t.result?.warning) toast(t.result.warning, { kind: 'err', timeout: 0 });
    else if (e.doneText !== false) toast(e.doneText || `${t.label}: done`, { kind: 'ok' });
    e.onDone?.(t.result);
  } else if (t.status === 'failed') {
    e.tt.close(); taskToasts.delete(t.id);
    toast(`${t.label} failed`, { kind: 'err', detail: t.error, timeout: 0 });
  }
}

export function copy(text) {
  navigator.clipboard.writeText(text).then(() => toast('Copied', { kind: 'ok', timeout: 1500 }), () => {});
}

export function pickFile(accept, multiple = false) {
  return new Promise((resolve) => {
    const i = h('input', { type: 'file', accept, multiple });
    i.addEventListener('change', () => resolve(multiple ? [...i.files] : i.files[0] || null));
    i.click();
  });
}

export const TYPE_LABEL = { vanilla: 'Vanilla', paper: 'Paper', purpur: 'Purpur', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge' };
export const contentKind = (type) => ({ paper: 'plugins', purpur: 'plugins', fabric: 'mods', forge: 'mods', neoforge: 'mods' }[type] || null);
export const LOADERS = { vanilla: [], paper: ['paper', 'spigot', 'bukkit'], purpur: ['purpur', 'paper', 'spigot', 'bukkit'], fabric: ['fabric'], forge: ['forge'], neoforge: ['neoforge'] };

// A double click on any button counts once: stops double starts, saves and backups.
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('button');
  if (!b) return;
  const now = Date.now();
  if (b._lastClick && now - b._lastClick < 600) { e.stopImmediatePropagation(); e.preventDefault(); return; }
  b._lastClick = now;
}, true);
// Elements acting as buttons (stack-trace folds, dropzones) answer Enter and Space too.
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"]:not(button)')) { e.preventDefault(); e.target.click(); }
});

/** A page with unsaved edits registers a check; leaving asks first. */
let leaveGuard = null;
let keepFor = () => false;
/** keep(hash): hashes that stay on the same page (Console and Config share one), so no prompt. */
export function setLeaveGuard(fn, keep = () => false) { leaveGuard = fn; keepFor = keep; }
export const isDirty = (hash) => !!leaveGuard && !keepFor(hash) && !!leaveGuard();
export const keepsGuard = (hash) => !!leaveGuard && keepFor(hash);
export function clearLeaveGuard() { leaveGuard = null; keepFor = () => false; }

/** Force stop kills the server mid-save; always ask, from every Stop button. */
export async function forceStop(id) {
  const ok = await confirmBig({ title: 'Force stop?', body: 'The server is still saving. Forcing it can lose recent progress or damage the world.', confirm: 'Force stop', danger: true });
  if (ok) await api('POST', `/api/servers/${id}/kill`).catch(fail);
}

/** Make a test copy of a server, then offer to open it. */
export async function makeTestCopy(id, go, refreshState) {
  try {
    trackTask(await api('POST', `/api/servers/${id}/test-copy`), {
      doneText: false,
      onDone: async (r) => { await refreshState?.(); toast(`Test copy ready on port ${r.port}`, { kind: 'ok', actions: [{ label: 'Open', primary: true, run: () => go(`#/s/${r.id}/console`) }] }); },
    });
  } catch (e) { fail(e); }
}
