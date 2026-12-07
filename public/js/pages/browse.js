// Browse: a Modrinth catalog. Open browsing, or locked to one server's Minecraft version and loader.
import { store, get, post, api, h, emptyState, confirmBig, switchEl, plural, menu, toast, fail, trackTask, modal, contentKind, LOADERS, TYPE_LABEL } from '../core.js';
import { ic, raw } from '../icons.js';
import { serverIcon } from '../app.js';
import { softwareGlyph, modrinthGlyph, logoUrl, PICTURE } from '../software.js';
import { renderMarkdown } from '../markdown.js';
import { favButton, loadFavs, onFavs, isFav, toggleFav, favIds } from '../favorites.js';

export const key = (page) => 'browse';

const TABS = { mods: ['Mods', 'mod'], plugins: ['Plugins', 'plugin'], datapacks: ['Datapacks', 'datapack'], modpacks: ['Modpacks', 'modpack'], resourcepacks: ['Resource packs', 'resourcepack'], shaders: ['Shaders', 'shader'], favorites: ['Favorites', null] };
const LOADER_TABS = ['mods', 'plugins', 'modpacks'];
const LOADER_CHOICES = { mods: ['fabric', 'forge', 'neoforge', 'quilt'], modpacks: ['fabric', 'forge', 'neoforge', 'quilt'], plugins: ['paper', 'purpur', 'spigot', 'bukkit', 'folia'], datapacks: [], resourcepacks: [], shaders: ['iris', 'optifine', 'canvas', 'vanilla'] };
const LOADER_COLOR = { fabric: '#dbb69b', forge: '#959eef', neoforge: '#f99e6b', quilt: '#c796f9', paper: '#eeaaaa', purpur: '#c3abf7', spigot: '#f1cc84', bukkit: '#f6af7b', folia: '#a5e388' };
const NICE = (s) => ({ neoforge: 'NeoForge', optifine: 'OptiFine', '8x-': '8x or lower', '512x+': '512x or higher', 'path-tracing': 'Path Tracing', 'pbr': 'PBR', 'game-mechanics': 'Game Mechanics', 'kitchen-sink': 'Kitchen Sink', worldgen: 'World Generation' }[s] || s.replace(/(^|-)(\w)/g, (_, a, b) => (a ? ' ' : '') + b.toUpperCase()));
const num = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
const unit = (n, w) => `${n} ${w}${n === 1 ? '' : 's'} ago`;
const ago = (t) => { const s = (Date.now() - new Date(t)) / 1000; if (s < 3600) return unit(Math.max(1, Math.floor(s / 60)), 'minute'); if (s < 86400) return unit(Math.floor(s / 3600), 'hour'); const d = s / 86400; if (d < 30) return unit(Math.floor(d), 'day'); if (d < 365) return unit(Math.floor(d / 30), 'month'); return unit(Math.floor(d / 365), 'year'); };
const svgImg = (svg, color = '#a9a3d6') => {
  if (!svg) return null;
  let s = svg.replace(/currentColor/g, color);
  if (!/xmlns=/.test(s)) s = s.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  if (/xlink:/.test(s) && !/xmlns:xlink=/.test(s)) s = s.replace('<svg', '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
  return h('img', { alt: '', src: 'data:image/svg+xml,' + encodeURIComponent(s) });
};

export async function mount(ctx) {
  const { id, go } = ctx;
  const server = id ? await get(`/api/servers/${id}`) : null;
  const kind = server ? contentKind(server.type) : null;
  const tabs = server ? [...(kind === 'mods' ? ['mods'] : kind === 'plugins' ? ['plugins'] : []), 'datapacks', ...(kind === 'mods' ? ['modpacks'] : []), 'resourcepacks', 'shaders'] : ['mods', 'plugins', 'datapacks', 'modpacks', 'resourcepacks', 'shaders'];
  tabs.push('favorites');
  let tagsData = null;
  get('/api/modrinth/tags').then((t) => { tagsData = t; renderFilters(); }).catch(() => {});

  const st = { tab: tabs[0], q: '', sort: 'relevance', limit: Number(localStorage.browseLimit || 20), page: 1, versions: new Set(), loaders: new Set(), categories: new Set(), env: new Set(), lockVersion: !!server, lockLoader: !!server, lockEnv: !!server, hideInstalled: false, showAll: false, favTypes: new Set(), onlyFits: !!server, snapshots: false, open: { version: true, loader: true, category: true, env: true } };
  let installed = new Set();
  let props = null;
  if (server) get(`/api/servers/${id}/properties`).then((p) => { props = p; }).catch(() => {});
  let total = 0;
  let reqId = 0;

  // ---------- header ----------
  const head = server
    ? h('div', { class: 'bhead' },
      h('button', { type: 'button', class: 'back', 'aria-label': 'Back', html: `<svg viewBox="0 0 24 24">${raw.left}</svg>`, onclick: () => go(`#/s/${id}/${st.tab === 'datapacks' ? 'datapacks' : 'mods'}`) }),
      serverIcon(server, 56),
      h('div', { class: 'col' }, h('h1', {}, server.name), h('div', { class: 'sub' }, h('span', { class: 'row', style: { gap: '6px' } }, modrinthGlyph(16), 'Installing content'), h('span', { style: { color: '#4b437f' } }, '•'), h('span', {}, `Minecraft ${server.mc}`), h('span', { style: { color: '#4b437f' } }, '•'), h('span', { class: 'row', style: { gap: '6px' } }, softwareGlyph(server.type, 16), server.typeLabel))))
    : h('div', { class: 'bhead' }, h('h1', {}, 'Browse'), h('span', { class: 'row', style: { gap: '6px', color: 'var(--dim)', fontWeight: 600 } }, modrinthGlyph(22), 'Modrinth'));
  const pills = h('div', { class: 'pills', role: 'tablist' });
  const searchIn = h('input', { type: 'text', 'aria-label': 'Search' });
  const searchBox = h('div', { class: 'search', style: { height: '48px', borderRadius: '14px', flex: 'none' }, html: ic('search') });
  searchBox.append(searchIn);
  const sortSel = h('select', { class: 'in', 'aria-label': 'Sort by', style: { height: '40px', fontWeight: 700 } }, [['relevance', 'Relevance'], ['downloads', 'Downloads'], ['follows', 'Followers'], ['newest', 'Date published'], ['updated', 'Date updated']].map(([v, l]) => h('option', { value: v }, `Sort by: ${l}`)));
  const viewSel = h('select', { class: 'in', 'aria-label': 'View', style: { height: '40px', fontWeight: 700 } }, [20, 50, 100].map((n) => h('option', { value: n, selected: n === st.limit }, `View: ${n}`)));
  const pager = h('div', { class: 'pager' });
  const pagerBottom = h('div', { class: 'pager' });
  const results = h('div', { class: 'col', style: { gap: '12px' } });
  const filters = h('aside', { class: 'filters', 'aria-label': 'Filters' });

  let t;
  searchIn.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { st.q = searchIn.value; st.page = 1; search(); }, 300); });
  sortSel.addEventListener('change', () => { st.sort = sortSel.value; st.page = 1; search(); });
  viewSel.addEventListener('change', () => { st.limit = Number(viewSel.value); localStorage.browseLimit = st.limit; st.page = 1; search(); });

  function renderPills() {
    pills.replaceChildren(...tabs.map((k) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(st.tab === k), class: st.tab === k ? 'on' : '', html: (k === 'favorites' ? ic('heart') : '') + TABS[k][0], onclick: () => setTab(k) })));
    const fav = st.tab === 'favorites';
    for (const x of [sortSel, viewSel, pager, pagerBottom]) x.classList.toggle('hidden', fav);
  }
  function setTab(k) {
    st.tab = k; st.page = 1; st.loaders.clear(); st.categories.clear(); st.showAll = false;
    // Keep the address in step so Back/Forward and reloads land on this tab.
    const want = server ? `#/s/${id}/browse/${k}` : `#/browse/${k}`;
    if (location.hash !== want) history.replaceState(null, '', want);
    renderPills(); renderFilters(); loadInstalled().then(search);
  }

  // ---------- installed state ----------
  const kindsForTab = () => (st.tab === 'datapacks' ? ['datapacks'] : st.tab === 'favorites' ? [kind, 'datapacks'] : [kind]).filter(Boolean);
  async function loadInstalled() {
    installed = new Set();
    if (!server) return;
    for (const k of kindsForTab()) {
      try { (await get(`/api/servers/${id}/content/${k}`)).forEach((i) => { if (i.mr) installed.add(i.mr.projectId); }); } catch {}
    }
  }

  // ---------- filters ----------
  const effVersions = () => (server && st.lockVersion && !st.showAll ? [server.mc] : [...st.versions]);
  const effLoaders = (tab = st.tab) => (tab === 'shaders' ? [...st.loaders] : !LOADER_TABS.includes(tab) ? [] : server && st.lockLoader && !st.showAll ? LOADERS[server.type] : [...st.loaders]);
  const effEnv = () => (!LOADER_TABS.includes(st.tab) ? [] : server && st.lockEnv && !st.showAll ? ['server'] : [...st.env]);

  function section(keyName, title, body) {
    const open = st.open[keyName];
    return h('div', { class: 'fsec' },
      h('button', { type: 'button', class: 'fh', 'aria-expanded': String(open), onclick: () => { st.open[keyName] = !open; renderFilters(); } }, title, h('span', { html: `<svg viewBox="0 0 24 24">${open ? raw.up : raw.down}</svg>` })),
      open ? h('div', { class: 'fbody' }, body) : null);
  }
  const item = (on, label, iconEl, click) => h('button', { type: 'button', class: 'fitem' + (on ? ' on' : ''), 'aria-pressed': String(on), onclick: click }, iconEl, h('span', {}, label), h('span', { html: `<svg class="ck" viewBox="0 0 24 24">${raw.check}</svg>` }));
  const lockedBox = (chips, what, unlock) => h('div', { class: 'col', style: { gap: '8px' } }, h('div', { class: 'row wrap', style: { gap: '6px' } }, chips.map((c) => h('span', { class: 'lockchip' }, c))),
    h('div', { class: 'locked' }, h('b', {}, `${what} is set by the server`), h('span', { class: 'muted', style: { fontSize: '13px' } }, 'May show incompatible content.'),
      h('button', { type: 'button', class: 'btn small', style: { alignSelf: 'flex-start' }, html: ic('unlock') + 'Unlock filter', onclick: unlock })));
  const relock = (fn) => (server ? h('button', { type: 'button', class: 'btn small ghost', style: { alignSelf: 'flex-start', marginTop: '4px' }, html: ic('lock') + 'Match the server', onclick: fn }) : null);

  function renderFilters() {
    const parts = [];
    if (st.tab === 'favorites') {
      if (server) parts.push(h('div', { class: 'fsec row between' }, h('b', { class: 'txt', style: { font: '800 16px var(--head)' } }, `Fits ${server.name}`), switchEl(st.onlyFits, (on) => { st.onlyFits = on; search(); }, 'Only ones that fit')));
      parts.push(section('category', 'Type', ['mods', 'plugins', 'datapacks', 'modpacks', 'resourcepacks', 'shaders'].map((k) => item(st.favTypes.has(k), TABS[k][0], null, () => { st.favTypes.has(k) ? st.favTypes.delete(k) : st.favTypes.add(k); renderFilters(); search(); }))));
      filters.replaceChildren(...parts);
      return;
    }
    if (server) parts.push(h('div', { class: 'fsec row between' }, h('b', { class: 'txt', style: { font: '800 16px var(--head)' } }, 'Hide installed'), switchEl(st.hideInstalled, (on) => { st.hideInstalled = on; renderResults(); }, 'Hide installed')));
    // Game version
    if (server && st.lockVersion) parts.push(section('version', 'Game version', lockedBox([server.mc], 'Game version', () => { st.lockVersion = false; st.versions = new Set([server.mc]); renderFilters(); search(); })));
    else {
      const vs = (tagsData?.gameVersions || []).filter((v) => st.snapshots || v.type === 'release');
      const vsearch = h('input', { class: 'in', 'aria-label': 'Find a version', style: { height: '34px', marginBottom: '6px' } });
      const list = h('div', { class: 'vlist' });
      const fill = () => list.replaceChildren(...vs.filter((v) => !vsearch.value || v.version.includes(vsearch.value)).slice(0, 200).map((v) => item(st.versions.has(v.version), v.version, null, () => { st.versions.has(v.version) ? st.versions.delete(v.version) : st.versions.add(v.version); st.page = 1; fill(); search(); })));
      vsearch.addEventListener('input', fill);
      fill();
      parts.push(section('version', 'Game version', [vsearch, list, h('label', { class: 'row between', style: { padding: '8px 8px 0', fontWeight: 600 } }, 'Show snapshots', switchEl(st.snapshots, (on) => { st.snapshots = on; renderFilters(); })), relock(() => { st.lockVersion = true; st.versions.clear(); renderFilters(); search(); })]));
    }
    // Loader
    if (LOADER_TABS.includes(st.tab) || st.tab === 'shaders') {
      if (server && st.lockLoader && st.tab !== 'shaders') parts.push(section('loader', 'Loader', lockedBox([server.typeLabel], 'Loader', () => { st.lockLoader = false; st.loaders = new Set(LOADERS[server.type].slice(0, 1)); renderFilters(); search(); })));
      else {
        const icons = Object.fromEntries((tagsData?.loaders || []).map((l) => [l.name, l.icon]));
        parts.push(section('loader', 'Loader', [...LOADER_CHOICES[st.tab].map((l) => item(st.loaders.has(l), NICE(l), PICTURE[l] ? h('img', { alt: '', src: logoUrl(l), style: { borderRadius: '3px', imageRendering: l === 'neoforge' || l === 'fabric' ? 'pixelated' : 'auto', opacity: 1 } }) : svgImg(icons[l], LOADER_COLOR[l]), () => { st.loaders.has(l) ? st.loaders.delete(l) : st.loaders.add(l); st.page = 1; renderFilters(); search(); })), relock(() => { st.lockLoader = true; st.loaders.clear(); renderFilters(); search(); })]));
      }
    }
    // Category
    const ctype = { modpacks: 'modpack', resourcepacks: 'resourcepack', shaders: 'shader' }[st.tab] || 'mod';
    const all = (tagsData?.categories || []).filter((c) => c.type === ctype);
    const HEAD = { categories: 'Category', features: 'Features', resolutions: 'Resolution', 'performance impact': 'Performance impact' };
    for (const hd of Object.keys(HEAD).filter((x) => x !== 'categories' && all.some((c) => c.header === x))) {
      parts.push(section(hd, HEAD[hd], all.filter((c) => c.header === hd).map((c) => item(st.categories.has(c.name), NICE(c.name), svgImg(c.icon), () => { st.categories.has(c.name) ? st.categories.delete(c.name) : st.categories.add(c.name); st.page = 1; renderFilters(); search(); }))));
    }
    const cats = all.filter((c) => !c.header || c.header === 'categories');
    parts.splice(parts.length - all.filter((c) => c.header && c.header !== 'categories').map((c) => c.header).filter((v, i, a) => a.indexOf(v) === i).length, 0, section('category', 'Category', cats.length ? cats.map((c) => item(st.categories.has(c.name), NICE(c.name), svgImg(c.icon), () => { st.categories.has(c.name) ? st.categories.delete(c.name) : st.categories.add(c.name); st.page = 1; renderFilters(); search(); })) : h('span', { class: 'muted', style: { padding: '4px 8px' } }, 'Loading…')));
    // Environment
    if (LOADER_TABS.includes(st.tab)) {
      if (server && st.lockEnv) parts.push(section('env', 'Environment', lockedBox(['Server'], 'Environment', () => { st.lockEnv = false; st.env = new Set(['server']); renderFilters(); search(); })));
      else parts.push(section('env', 'Environment', [['client', 'Client'], ['server', 'Server']].map(([k, l]) => item(st.env.has(k), l, h('span', { html: ic(k === 'client' ? 'console' : 'jar') }), () => { st.env.has(k) ? st.env.delete(k) : st.env.add(k); st.page = 1; renderFilters(); search(); }))));
    }
    filters.replaceChildren(...parts);
  }

  // ---------- search ----------
  let hits = [];
  async function search() {
    const my = ++reqId;
    if (st.tab === 'favorites') return searchFavs(my);
    results.replaceChildren(h('div', { class: 'empty' }, 'Searching…'));
    const p = new URLSearchParams({ q: st.q, kind: TABS[st.tab][1], versions: effVersions().join(','), loaders: effLoaders().join(','), categories: [...st.categories].join(','), env: effEnv().join(','), offset: String((st.page - 1) * st.limit), limit: String(st.limit), sort: st.sort });
    try {
      const res = await get(`/api/modrinth/search?${p}`);
      if (my !== reqId) return;
      hits = res.hits.map((x) => ({ ...x, tab: st.tab })); total = res.total;
      notice.replaceChildren();
      renderResults(); renderPager();
      checkHidden(my);
      document.getElementById('main').scrollTo({ top: 0 });
    } catch (e) { if (my === reqId) results.replaceChildren(h('div', { class: 'empty' }, e.message)); }
  }

  let favCache = null;
  async function searchFavs(my) {
    notice.replaceChildren();
    if (!favCache) results.replaceChildren(h('div', { class: 'empty' }, 'Loading…'));
    try {
      if (!favCache) favCache = await get('/api/favorites?full=1');
      if (my !== reqId) return;
      const q = st.q.trim().toLowerCase();
      hits = favCache.filter((x) => !x.gone && isFav(x.id)
        && (!q || x.title.toLowerCase().includes(q) || (x.description || '').toLowerCase().includes(q))
        && (!st.favTypes.size || st.favTypes.has(x.tab))
        && (!server || !st.onlyFits || compatible(x, server).ok));
      total = hits.length;
      renderResults();
    } catch (e) { if (my === reqId) results.replaceChildren(h('div', { class: 'empty' }, e.message)); }
  }
  // A removed favorite drops out at once; one added back (Undo) needs a fresh fetch.
  const offFavs = onFavs(() => {
    if (st.tab !== 'favorites') { favCache = null; return; } // refetch next time the tab opens
    if (!favCache) return;
    const have = new Set(favCache.map((x) => x.id));
    if (favIds().some((x) => !have.has(x))) favCache = null;
    search();
  });

  // When the server's filters hide matches, say how many and offer to show them.
  const notice = h('div');
  async function checkHidden(my) {
    if (!server || !st.q || !(st.lockVersion || st.lockLoader)) return;
    if (st.showAll) {
      notice.replaceChildren(h('div', { class: 'fitnote' }, h('span', { class: 'grow' }, 'Showing everything.'), h('button', { type: 'button', class: 'btn small', onclick: () => { st.showAll = false; st.page = 1; search(); } }, `Only ${server.typeLabel} ${server.mc}`)));
      return;
    }
    try {
      const p = new URLSearchParams({ q: st.q, kind: TABS[st.tab][1], categories: [...st.categories].join(','), limit: '1' });
      const all = await get(`/api/modrinth/search?${p}`);
      if (my !== reqId) return;
      const extra = all.total - total;
      if (extra > 0) notice.replaceChildren(h('div', { class: 'fitnote' }, h('span', { html: ic('warn').replace('class="i ', 'class="i warnc ') }), h('span', { class: 'grow' }, `${extra} more for other versions or loaders.`), h('button', { type: 'button', class: 'btn small', onclick: () => { st.showAll = true; st.page = 1; search(); } }, 'Show them')));
    } catch {}
  }

  function renderPager() {
    const pages = Math.max(1, Math.ceil(total / st.limit));
    const mk = (n) => h('button', { type: 'button', class: n === st.page ? 'on' : '', onclick: () => { st.page = n; search(); } }, String(n));
    const nums = [];
    const add = (n) => { if (!nums.includes(n) && n >= 1 && n <= pages) nums.push(n); };
    [1, st.page - 1, st.page, st.page + 1, pages].forEach(add);
    nums.sort((a, b) => a - b);
    const kids = [h('button', { type: 'button', 'aria-label': 'Previous page', disabled: st.page === 1, html: `<svg viewBox="0 0 24 24">${raw.left}</svg>`, onclick: () => { st.page--; search(); } })];
    nums.forEach((n, i) => { if (i && n - nums[i - 1] > 1) kids.push(h('span', { class: 'gap' }, '…')); kids.push(mk(n)); });
    kids.push(h('button', { type: 'button', 'aria-label': 'Next page', disabled: st.page >= pages, html: `<svg viewBox="0 0 24 24">${raw.right}</svg>`, onclick: () => { st.page++; search(); } }));
    pager.replaceChildren(...kids);
    pagerBottom.replaceChildren(...kids.map((k) => { const c = k.cloneNode(true); c.onclick = null; c.addEventListener('click', () => k.click()); return c; }));
  }

  function compatible(hit, s) {
    if (!s) return { ok: false, why: '' };
    const tab = hit.tab || st.tab;
    if (tab === 'shaders') return { ok: false, why: 'Client only' };
    if (tab === 'resourcepacks') return (hit.versions || []).includes(s.mc) ? { ok: true, kind: 'resourcepack' } : { ok: false, why: `Not for ${s.mc}` };
    const k = tab === 'datapacks' ? 'datapacks' : contentKind(s.type);
    if (!k) return { ok: false, why: 'Vanilla' };
    if ((tab === 'mods' || tab === 'modpacks') && k !== 'mods') return { ok: false, why: TYPE_LABEL[s.type] };
    if (tab === 'plugins' && k !== 'plugins') return { ok: false, why: TYPE_LABEL[s.type] };
    if (!(hit.versions || []).includes(s.mc)) return { ok: false, why: `Not for ${s.mc}` };
    if (tab !== 'datapacks' && !LOADERS[s.type].some((l) => (hit.allCategories || hit.categories || []).includes(l))) return { ok: false, why: `Not for ${TYPE_LABEL[s.type]}` };
    return { ok: true, kind: k };
  }

  async function install(hit, s, btn, versionId) {
    const c = compatible(hit, s);
    if (btn) { btn.disabled = true; btn.textContent = 'Installing…'; }
    try {
      trackTask(await post(`/api/servers/${s.id}/content/${c.kind || (hit.tab === 'datapacks' ? 'datapacks' : contentKind(s.type))}/install`, { projectId: hit.id, versionId, title: hit.title }), {
        doneText: false,
        onDone: (r) => {
          toast(`Installed ${hit.title}${server ? '' : ` on ${s.name}`}`, { kind: 'ok', detail: r?.installed?.length > 1 ? `Plus ${r.installed.length - 1} required ${r.installed.length === 2 ? 'mod' : 'mods'}.` : null });
          if (server) { installed.add(hit.id); renderResults(); }
          if (btn) { btn.className = 'inst done'; btn.disabled = true; btn.innerHTML = ic('check') + 'Installed'; }
        },
      });
    } catch (e) { fail(e); if (btn) { btn.disabled = false; btn.innerHTML = ic('plus') + 'Install'; } }
  }

  function whyNot(hit) {
    if (!server || ['modpacks', 'shaders'].includes(hit.tab)) return null;
    const c = compatible(hit, server);
    if (c.ok) return null;
    if (!(hit.versions || []).includes(server.mc)) return `No ${server.mc} version`;
    const has = ['fabric', 'forge', 'neoforge', 'quilt', 'paper', 'purpur', 'spigot', 'bukkit', 'folia'].filter((l) => (hit.allCategories || hit.categories || []).includes(l)).map(NICE);
    return has.length ? `${has.join(', ')} only` : c.why;
  }

  async function switchPack(hit, versionId) {
    if (!['offline', 'crashed'].includes(server.status)) return toast('Stop the server first.', { kind: 'err' });
    const ok = await confirmBig({ title: `Switch to ${hit.title}?`, body: 'Replaces the current pack\'s mods. Backs up first.', confirm: 'Switch pack', danger: false });
    if (!ok) return;
    try {
      if (!versionId) {
        const vs = await get(`/api/modrinth/project/${hit.id}/versions?${new URLSearchParams({ loaders: LOADERS[server.type].join(','), mc: server.mc })}`);
        // Modrinth ignores the loader filter for modpacks; check it here so a NeoForge server never gets a Fabric pack.
        const fit = vs.filter((v) => v.game_versions.includes(server.mc) && v.loaders.some((l) => LOADERS[server.type].includes(l)));
        versionId = (fit.find((v) => v.version_type === 'release') || fit[0])?.id;
        if (!versionId) return toast(`No version of ${hit.title} for ${server.typeLabel} ${server.mc}.`, { kind: 'err' });
      }
      trackTask(await post(`/api/servers/${id}/pack/update`, { versionId }), { doneText: `Switched to ${hit.title}` });
    } catch (e) { fail(e); }
  }

  // Resource packs and shaders: download the file, or set a resource pack as the server's pack.
  async function fileFor(hit, versionId) {
    const vs = versionId ? [await get(`/api/modrinth/version/${versionId}`)] : await get(`/api/modrinth/project/${hit.id}/versions?${new URLSearchParams({ loaders: effLoaders(hit.tab).join(','), mc: server ? server.mc : effVersions()[0] || '' })}`);
    const v = vs.find((x) => x.version_type === 'release') || vs[0];
    const f = v && (v.files.find((x) => x.primary) || v.files[0]);
    if (!f) throw new Error(server ? `No version for ${server.mc}.` : 'No file to download.');
    return f;
  }
  async function download(hit, versionId) {
    try { window.open((await fileFor(hit, versionId)).url, '_blank'); } catch (e) { fail(e); }
  }
  const packInUse = (hit) => !!props?.['resource-pack'] && props['resource-pack'].includes(`/data/${hit.id}/`);
  async function usePack(hit, versionId) {
    try {
      const f = await fileFor(hit, versionId);
      props = await api('PUT', `/api/servers/${id}/properties`, { 'resource-pack': f.url, 'resource-pack-sha1': f.hashes.sha1 });
      toast(`${hit.title} is the server's resource pack`, { kind: 'ok', detail: server.status === 'online' ? 'Restart to apply.' : null });
      renderResults();
    } catch (e) { fail(e); }
  }
  async function stopPack() {
    try { props = await api('PUT', `/api/servers/${id}/properties`, { 'resource-pack': '', 'resource-pack-sha1': '' }); renderResults(); } catch (e) { fail(e); }
  }

  function installButton(hit) {
    if (hit.tab === 'shaders' || (hit.tab === 'resourcepacks' && !server)) return h('button', { type: 'button', class: 'inst', html: ic('download') + 'Download', onclick: (e) => { e.stopPropagation(); download(hit); } });
    if (hit.tab === 'resourcepacks') {
      if (packInUse(hit)) return h('button', { type: 'button', class: 'inst done', html: ic('check') + 'In use', 'data-tip': 'Click to stop using', onclick: (e) => { e.stopPropagation(); stopPack(); } });
      const c = compatible(hit, server);
      if (!c.ok) return h('button', { type: 'button', class: 'inst no', disabled: true, 'data-tip': c.why }, 'Incompatible');
      return h('button', { type: 'button', class: 'inst', html: ic('plus') + 'Use on server', onclick: (e) => { e.stopPropagation(); usePack(hit); } });
    }
    if (hit.tab === 'modpacks' && server) return h('button', { type: 'button', class: 'inst', html: ic('cube') + 'Switch to this', onclick: (e) => { e.stopPropagation(); switchPack(hit); } });
    if (hit.tab === 'modpacks') return h('button', { type: 'button', class: 'inst', html: ic('plus') + 'Create server', onclick: (e) => { e.stopPropagation(); go(`#/import/modrinth:${hit.id}`); } });
    if (server) {
      if (installed.has(hit.id)) return h('button', { type: 'button', class: 'inst done', disabled: true, html: ic('check') + 'Installed' });
      const c = compatible(hit, server);
      if (!c.ok) return h('button', { type: 'button', class: 'inst no', disabled: true, 'data-tip': c.why }, 'Incompatible');
      const b = h('button', { type: 'button', class: 'inst', html: ic('plus') + 'Install' });
      b.addEventListener('click', (e) => { e.stopPropagation(); install(hit, server, b); });
      return b;
    }
    const b = h('button', { type: 'button', class: 'inst', html: ic('plus') + 'Install' });
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = b.getBoundingClientRect();
      if (!store.servers.length) return toast('Make a server first.', { actions: [{ label: 'New server', primary: true, run: () => go('#/new') }] });
      menu(r.left, r.bottom + 4, [{ label: 'Install to', header: true }, ...store.servers.map((s) => { const c = compatible(hit, s); return { label: c.ok ? s.name : `${s.name} · ${c.why}`, disabled: !c.ok, run: () => install(hit, s, null) }; })]);
    });
    return b;
  }

  function envTag(hit) {
    const c = hit.clientSide, s = hit.serverSide;
    const label = s === 'unsupported' ? 'Client' : c === 'unsupported' ? 'Server' : c === 'required' && s === 'required' ? 'Client and server' : 'Client or server';
    return h('span', { class: 'ctag', html: ic(label === 'Server' ? 'jar' : label === 'Client' ? 'console' : 'globe') }, label);
  }
  function tagsFor(hit) {
    const cats = Object.fromEntries((tagsData?.categories || []).map((c) => [c.name, c.icon]));
    const lic = Object.fromEntries((tagsData?.loaders || []).map((l) => [l.name, l.icon]));
    const list = [LOADER_TABS.includes(hit.tab) ? envTag(hit) : null];
    const shown = (hit.categories || []).filter((c) => c !== 'minecraft').slice(0, 5);
    for (const c of shown) {
      const loader = LOADER_COLOR[c];
      list.push(h('span', { class: 'ctag', style: loader ? { color: loader } : null }, PICTURE[c] ? h('img', { alt: '', src: logoUrl(c), style: { borderRadius: '3px', imageRendering: c === 'neoforge' || c === 'fabric' ? 'pixelated' : 'auto' } }) : svgImg(loader ? lic[c] : cats[c], loader || '#a9a3d6'), NICE(c)));
    }
    if ((hit.categories || []).length > 5) list.push(h('span', { class: 'ctag' }, `+${hit.categories.length - 5}`));
    return list;
  }

  function renderResults() {
    const list = st.hideInstalled ? hits.filter((x) => !installed.has(x.id)) : hits;
    if (!list.length && st.tab === 'favorites') { results.replaceChildren(emptyState('heart', 'No favorites', favCache?.length ? 'None match these filters.' : 'Heart a project to keep it here.')); return; }
    if (!list.length) { results.replaceChildren(emptyState('search', 'Nothing found', server && (st.lockVersion || st.lockLoader) ? `Nothing for Minecraft ${server.mc} on ${server.typeLabel} matches.` : 'Try other filters.')); return; }
    results.replaceChildren(...list.map((hit) => {
      const card = h('article', { class: 'hit', tabindex: '0' },
        hit.icon ? h('img', { class: 'ico', src: hit.icon, alt: '', loading: 'lazy' }) : h('span', { class: 'ico' }, hit.title[0]),
        h('div', { class: 'mid' }, h('div', { class: 'ttl' }, h('b', {}, hit.title), hit.author ? h('span', {}, `by ${hit.author}`) : null, st.tab === 'favorites' ? h('span', { class: 'ctag' }, TABS[hit.tab]?.[0] || 'Mods') : null, whyNot(hit) ? h('span', { class: 'tag err' }, whyNot(hit)) : null), h('div', { class: 'desc' }, hit.description), h('div', { class: 'tags' }, tagsFor(hit))),
        h('div', { class: 'rt' }, h('div', { class: 'row', style: { gap: '8px' } }, favButton(hit), installButton(hit)),
          h('div', { class: 'stats' }, h('span', { 'data-tip': 'Downloads', html: ic('download') }, num(hit.downloads)), h('span', { 'data-tip': 'Followers', html: ic('heart') }, num(hit.follows))),
          h('div', { class: 'stats' }, h('span', { html: ic('clock') }, ago(hit.updated)))));
      card.addEventListener('click', () => details(hit));
      card.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        menu(e.clientX, e.clientY, [
          { label: isFav(hit.id) ? 'Remove from favorites' : 'Favorite', icon: 'heart', run: () => toggleFav(hit) },
          { label: 'Details', icon: 'search', run: () => details(hit) },
          { label: 'Open on Modrinth', icon: 'globe', run: () => window.open(`https://modrinth.com/${hit.type || 'mod'}/${hit.slug || hit.id}`, '_blank') },
        ]);
      });
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter') details(hit); });
      return card;
    }));
  }

  // A modpack version's mod list, each linking to its Modrinth page.
  async function packMods(target, v) {
    target.replaceChildren(h('div', { class: 'empty' }, 'Loading…'));
    try {
      const mods = await get(`/api/modrinth/version/${v.id}/mods`);
      const find = h('input', { type: 'text', 'aria-label': 'Find a mod' });
      const box = h('div', { class: 'search', style: { height: '36px', flex: '1 1 240px' }, html: ic('search') }, find);
      const list = h('div', { class: 'col', style: { gap: '2px' } });
      // Click: the mod's details in Serin. Right-click: open it on modrinth.com in the browser.
      const openWeb = (x) => window.open(`https://modrinth.com/${x.type}/${x.slug}`, '_blank');
      const row = (x) => {
        const r = h('div', { class: 'row modrow', role: 'button', tabindex: '0', style: { gap: '12px', padding: '8px 10px', borderRadius: '10px', color: 'var(--text)', cursor: x.id ? 'pointer' : 'default' } },
          x.icon ? h('img', { src: x.icon, alt: '', loading: 'lazy', style: { width: '40px', height: '40px', borderRadius: '9px' } }) : h('span', { style: { width: '40px' } }),
          h('b', { class: 'grow', style: { fontSize: '15px' } }, x.title), x.server ? null : h('span', { class: 'tag' }, 'Client only'));
        if (x.id) {
          r.addEventListener('click', () => details({ id: x.id, slug: x.slug, title: x.title, icon: x.icon, type: x.type, tab: 'mods', categories: [], versions: [] }));
          r.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(e.clientX, e.clientY, [{ label: 'Open on Modrinth', icon: 'globe', run: () => openWeb(x) }]); });
        }
        return r;
      };
      const draw = () => { const q = find.value.toLowerCase(); list.replaceChildren(...mods.filter((x) => !q || x.title.toLowerCase().includes(q)).map(row)); };
      find.addEventListener('input', draw); draw();
      target.replaceChildren(h('div', { class: 'row', style: { gap: '12px', marginBottom: '8px' } }, box, h('span', { class: 'muted' }, `${v.version_number} · ${mods.length} mods`)), list);
    } catch (e) { target.replaceChildren(h('div', { class: 'empty' }, e.message)); }
  }

  // ---------- project details ----------
  async function details(hit) {
    const m = modal({ title: hit.title, wide: true, body: h('div', { class: 'empty' }, 'Loading…') });
    try {
      const [p, versions] = await Promise.all([get(`/api/modrinth/project/${hit.id}`), get(`/api/modrinth/project/${hit.id}/versions?${new URLSearchParams({ loaders: (hit.tab === 'datapacks' ? [] : server && (st.lockLoader || st.tab === 'favorites') ? LOADERS[server.type] : effLoaders(hit.tab)).join(','), mc: server && (st.lockVersion || st.tab === 'favorites') ? server.mc : '' })}`)]);
      const links = [['Modrinth', `https://modrinth.com/${p.project_type}/${p.slug}`], ['Source', p.source_url], ['Issues', p.issues_url], ['Wiki', p.wiki_url], ['Discord', p.discord_url]].filter(([, u]) => u);
      // Tabs like Modrinth's: Description, Versions, Gallery; modpacks open on their Mods list.
      const panel = h('div');
      const names = [...(hit.tab === 'modpacks' ? [['mods', 'Mods']] : []), ['description', 'Description'], ['versions', 'Versions'], ...(p.gallery?.length ? [['gallery', 'Gallery']] : [])];
      const tabs = Object.fromEntries(names.map(([k, l]) => [k, h('button', { type: 'button', role: 'tab', onclick: () => showTab(k, k === 'mods' ? versions[0] : null) }, l)]));
      function showTab(which, v) {
        for (const [k, b] of Object.entries(tabs)) b.classList.toggle('on', k === which);
        if (which === 'mods') { if (v) packMods(panel, v); else panel.replaceChildren(h('div', { class: 'muted' }, 'No versions.')); }
        else if (which === 'description') panel.replaceChildren(p.body ? renderMarkdown(p.body) : h('div', { class: 'muted' }, p.description));
        else if (which === 'gallery') panel.replaceChildren(h('div', { class: 'gallery big' }, p.gallery.map((g) => h('figure', {}, h('img', { src: g.url, alt: g.title || '', loading: 'lazy' }), g.title ? h('figcaption', { class: 'muted' }, g.title) : null))));
        else panel.replaceChildren(vrows.length ? h('div', {}, vrows) : h('div', { class: 'muted' }, 'No versions match.'));
      }
      const vrows = versions.slice(0, 30).map((v) => {
        let act;
        const modsBtn = hit.tab === 'modpacks' ? h('button', { type: 'button', class: 'btn small quiet', onclick: () => showTab('mods', v) }, 'View mods') : null;
        if (hit.tab === 'shaders' || (hit.tab === 'resourcepacks' && !server)) act = h('button', { type: 'button', class: 'btn small', onclick: () => download(hit, v.id) }, 'Download');
        else if (hit.tab === 'resourcepacks') act = h('button', { type: 'button', class: 'btn small' + (v.game_versions.includes(server.mc) ? ' primary' : ''), disabled: !v.game_versions.includes(server.mc), onclick: () => { m.close(); usePack(hit, v.id); } }, v.game_versions.includes(server.mc) ? 'Use' : 'Incompatible');
        else if (hit.tab === 'modpacks' && server) act = h('button', { type: 'button', class: 'btn small primary', onclick: () => { m.close(); switchPack(hit, v.id); } }, 'Switch');
        else if (hit.tab === 'modpacks') act = h('button', { type: 'button', class: 'btn small', onclick: () => { m.close(); go(`#/import/modrinth:${hit.id}`); } }, 'Create server');
        else if (server) {
          const ok = v.game_versions.includes(server.mc) && (hit.tab === 'datapacks' || v.loaders.some((l) => LOADERS[server.type].includes(l)));
          act = h('button', { type: 'button', class: 'btn small' + (ok ? ' primary' : ''), disabled: !ok, onclick: (e) => { m.close(); install(hit, server, null, v.id); } }, ok ? 'Install' : 'Incompatible');
        } else act = null;
        return h('div', { class: 'vrow' }, h('b', { class: 'txt' }, v.version_number), h('span', { class: 'muted', style: { fontSize: '12px' } }, `${v.loaders.map(NICE).join(', ')} · ${v.game_versions.slice(-3).join(', ')}${v.game_versions.length > 3 ? '…' : ''}`), h('span', { class: 'muted', style: { fontSize: '12px' } }, new Date(v.date_published).toLocaleDateString()), h('div', { class: 'row', style: { gap: '6px', justifyContent: 'flex-end' } }, modsBtn, act));
      });
      m.set('', h('div', { class: 'col', style: { gap: '14px' } },
        h('div', { class: 'row', style: { gap: '18px', alignItems: 'flex-start' } }, (p.icon_url || hit.icon) ? h('img', { class: 'ico', src: p.icon_url || hit.icon, alt: '', style: { width: '104px', height: '104px', borderRadius: '20px' } }) : null,
          h('div', { class: 'col grow', style: { gap: '8px' } },
            h('a', { class: 'pd-title', href: `https://modrinth.com/${p.project_type}/${p.slug}`, target: '_blank', rel: 'noopener', 'data-tip': 'Open on Modrinth' }, p.title),
            h('span', { class: 'txt', style: { fontSize: '15px' } }, p.description),
            h('div', { class: 'row wrap', style: { gap: '14px', color: 'var(--dim)', fontWeight: 600 } },
              h('span', { class: 'row', style: { gap: '5px' }, html: ic('download') + `${num(p.downloads)} downloads` }), h('span', { class: 'row', style: { gap: '5px' }, html: ic('heart') + `${num(p.followers)} followers` }),
              ...(p.categories || []).map((c) => h('span', { class: 'ctag' }, NICE(c)))),
            h('div', { class: 'row wrap', style: { gap: '12px', fontWeight: 600 } }, links.filter(([l]) => l !== 'Modrinth').map(([l, u]) => h('a', { href: u, target: '_blank', rel: 'noopener' }, l)))),
          h('div', { class: 'row', style: { gap: '8px' } }, favButton(hit), installButton(hit))),
        h('div', { class: 'pills', role: 'tablist', style: { marginTop: '4px' } }, Object.values(tabs)),
        panel));
      showTab(hit.tab === 'modpacks' ? 'mods' : 'description', versions[0]);
    } catch (e) { m.set(hit.title, h('div', { class: 'empty' }, e.message)); }
  }

  const el = h('div', { class: 'browse' },
    h('div', { class: 'col', style: { gap: '16px' } }, head, pills, searchBox, h('div', { class: 'row wrap', style: { gap: '8px' } }, sortSel, viewSel, pager), notice, results, h('div', { class: 'row' }, pagerBottom)),
    filters);
  renderPills(); renderFilters();
  await Promise.all([loadInstalled(), loadFavs(true)]);
  search();

  return {
    el,
    destroy: offFavs,
    focus(sub, arg) {
      const [tab, q] = (arg || '').split('/');
      const t2 = tab && TABS[tab] && tabs.includes(tab) ? tab : tabs[0];
      if (t2 !== st.tab) setTab(t2);
      if (q?.startsWith('q:')) { searchIn.value = decodeURIComponent(q.slice(2)); st.q = searchIn.value; st.page = 1; search(); }
    },
  };
}
