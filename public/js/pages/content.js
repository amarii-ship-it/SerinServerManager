// Mods / Plugins / Datapacks page, the Modpack section, the Modrinth browser and the update list.
import { get, post, api, h, icon, switchEl, bytes, plural, menu, menuFrom, toast, fail, trackTask, upload, pickFile, modal, contentKind, LOADERS } from '../core.js';
import { ic, raw } from '../icons.js';

export const key = (page) => (page === 'datapacks' ? 'datapacks' : 'content');

const fmtNum = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
const ago = (t) => { const d = (Date.now() - new Date(t)) / 864e5; return d < 1 ? 'today' : d < 30 ? `${Math.floor(d)} days ago` : d < 365 ? `${Math.floor(d / 30)} months ago` : `${Math.floor(d / 365)} years ago`; };
function projIcon(url, title) {
  if (url) return h('img', { class: 'proj-icon', src: url, alt: '', loading: 'lazy' });
  return h('span', { class: 'proj-icon' }, (title || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 1).toUpperCase() || '?');
}

export async function mount(ctx) {
  const { id, go, updateCounts, renderNav } = ctx;
  const d = await get(`/api/servers/${id}`);
  const isDatapacks = ctx.sub === 'datapacks';
  const kind = isDatapacks ? 'datapacks' : contentKind(d.type);
  const noun = kind === 'plugins' ? ['plugin', 'Plugins'] : kind === 'datapacks' ? ['datapack', 'Datapacks'] : ['mod', 'Mods'];
  const mrKind = kind === 'plugins' ? 'plugin' : kind === 'datapacks' ? 'datapack' : 'mod';
  const loaders = kind === 'datapacks' ? [] : LOADERS[d.type];
  const el = h('div', { class: 'page' });

  if (!kind) {
    el.append(h('div', { class: 'sec-title' }, h('h2', {}, 'Mods')),
      h('section', { class: 'card empty' }, h('h3', {}, 'Vanilla servers don\'t run mods'), h('p', {}, 'Switch to Fabric, NeoForge or Forge for mods, or Paper for plugins.'), h('a', { class: 'btn primary', href: `#/s/${id}/jar` }, 'Change server software')));
    return { el };
  }

  let items = [];
  let ups = [];
  let filter = { q: '', updates: false, disabled: false, unknown: false };
  const listBox = h('div', { class: 'table' });
  const countEl = h('span', { class: 'muted', style: { fontWeight: 600 } });
  const updBtn = h('button', { type: 'button', class: 'btn ghost', style: { color: 'var(--accent-hi)' }, onclick: () => openUpdates() });
  const filterBtn = h('button', { type: 'button', class: 'btn quiet', html: ic('filter') + 'Show', onclick: (e) => openFilter(e.currentTarget) });
  const searchIn = h('input', { type: 'text', 'aria-label': `Search ${noun[1].toLowerCase()}` });
  searchIn.addEventListener('input', () => { filter.q = searchIn.value.toLowerCase(); renderList(); });

  async function load() {
    try { items = await get(`/api/servers/${id}/content/${kind}`); } catch (e) { fail(e); }
    renderList();
    try {
      ups = await get(`/api/servers/${id}/content/${kind}/updates`);
      if (!isDatapacks) { updateCounts.set(id, ups.length); renderNav(); }
    } catch { ups = []; }
    renderList();
    if (wantUpdates) { wantUpdates = false; openUpdates(); }
  }
  let wantUpdates = false;

  function renderList() {
    const upBy = new Map(ups.map((u) => [u.file, u]));
    countEl.textContent = items.length ? `${items.filter((i) => i.enabled).length} on, ${items.length} total` : '';
    updBtn.innerHTML = ic('download') + `Update all (${ups.length})`;
    updBtn.classList.toggle('hidden', !ups.length);
    const shown = items.filter((i) => (!filter.q || i.title.toLowerCase().includes(filter.q) || i.file.toLowerCase().includes(filter.q))
      && (!filter.updates || upBy.has(i.file)) && (!filter.disabled || !i.enabled) && (!filter.unknown || !i.mr));
    if (!items.length) {
      listBox.replaceChildren(h('div', { class: 'dropzone', style: { margin: '14px' } }, h('h3', { style: { font: '800 18px var(--head)', marginBottom: '6px' } }, `No ${noun[1].toLowerCase()} yet`), `Drop .${kind === 'datapacks' ? 'zip' : 'jar'} files here, or browse Modrinth.`));
      return;
    }
    listBox.replaceChildren(h('div', { class: 'th' }, h('span', {}, 'Project'), h('span', {}, 'Version'), h('span', { style: { textAlign: 'right' } }, 'Actions')),
      ...shown.map((it) => row(it, upBy.get(it.file))),
      shown.length ? null : h('div', { class: 'empty' }, 'Nothing matches.'));
  }

  function row(it, up) {
    const sw = switchEl(it.enabled, async (on) => {
      try { const r = await post(`/api/servers/${id}/content/${kind}/toggle`, { file: it.file, enabled: on }); it.file = r.file; it.enabled = on; it.rel = it.rel.replace(/[^/]+$/, r.file); renderList(); } catch (e) { fail(e); renderList(); }
    }, `${it.title} on`);
    const more = h('button', { type: 'button', class: 'icon-btn', style: { width: '32px', height: '32px' }, 'aria-label': 'More', html: ic('dots') });
    const r = h('div', { class: 'mrow' + (it.enabled ? '' : ' off') },
      h('div', { class: 'who' }, projIcon(it.icon, it.title), h('div', { class: 'col', style: { minWidth: 0 } }, h('span', { class: 't' }, it.title, it.client || it.serverSide === 'unsupported' ? h('span', { class: 'tag err', style: { marginLeft: '8px' }, 'data-tip': 'Doesn\'t run on servers' }, 'Client only') : null), h('span', { class: 's' }, it.mr ? 'Modrinth' : 'Own file'))),
      h('div', { class: 'col', style: { minWidth: 0 } }, h('span', { class: 't', style: { fontWeight: 600 } }, it.version || '—'), h('span', { class: 's' }, it.file)),
      h('div', { class: 'acts' },
        up ? h('button', { type: 'button', class: 'tag update', style: { border: 0 }, 'data-tip': `Update to ${up.to}`, onclick: () => runUpdates([up]) }, 'Update') : null,
        sw,
        h('button', { type: 'button', class: 'icon-btn', style: { width: '32px', height: '32px' }, 'data-tip': 'Delete', 'aria-label': 'Delete', html: ic('trash'), onclick: () => del(it) }),
        more));
    const items2 = () => [
      it.slug ? { label: 'Open on Modrinth', icon: 'link', run: () => window.open(`https://modrinth.com/project/${it.slug}`, '_blank') } : null,
      { label: 'Show in folder', icon: 'folder', run: () => post(`/api/servers/${id}/open`, { path: it.rel.replace(/\/[^/]+$/, '') }).catch(fail) },
      up ? { label: `Update to ${up.to}`, icon: 'download', run: () => runUpdates([up]) } : null,
      '-',
      { label: 'Delete', icon: 'trash', red: true, run: () => del(it) },
    ];
    more.addEventListener('click', () => menuFrom(more, items2()));
    r.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(e.clientX, e.clientY, items2()); });
    return r;
  }

  async function del(it) {
    try {
      const res = await api('DELETE', `/api/servers/${id}/files?path=${encodeURIComponent(it.rel)}`);
      items = items.filter((x) => x !== it); renderList();
      toast(`Deleted ${it.title}`, { actions: [{ label: 'Undo', run: async () => { try { await post(`/api/servers/${id}/files/restore`, { trash: res.trash, path: it.rel }); load(); } catch (e) { fail(e); } } }] });
    } catch (e) { fail(e); }
  }

  function openFilter(btn) {
    const pop = h('div', { class: 'menu', style: { minWidth: '220px' } });
    const opt = (k, label) => h('div', { class: 'row between', style: { padding: '8px 10px' } }, h('span', { class: 'txt' }, label), switchEl(filter[k], (on) => { filter[k] = on; renderList(); }));
    pop.append(h('button', { type: 'button', onclick: () => { filter = { ...filter, updates: false, disabled: false, unknown: false }; pop.remove(); renderList(); } }, 'Show all'), h('hr'), opt('updates', 'Has update'), opt('disabled', 'Turned off'), opt('unknown', 'Not on Modrinth'));
    document.body.append(pop);
    const r = btn.getBoundingClientRect();
    pop.style.left = r.left + 'px'; pop.style.top = r.bottom + 4 + 'px';
    const close = (e) => { if (!pop.contains(e.target) && e.target !== btn) { pop.remove(); document.removeEventListener('mousedown', close); } };
    setTimeout(() => document.addEventListener('mousedown', close));
  }

  async function uploadFiles(files) {
    for (const f of files) {
      try { await upload(`/api/servers/${id}/content/${kind}/upload?name=${encodeURIComponent(f.name)}`, f); toast(`Added ${f.name}`, { kind: 'ok', timeout: 2500 }); } catch (e) { fail(e); }
    }
    load();
  }

  // ---------- updates ----------
  function openUpdates() {
    if (!ups.length) return toast('Everything is up to date.', { kind: 'ok' });
    const chosen = new Set(ups.map((u) => u.file));
    const backup = { on: true };
    const rows = ups.map((u) => {
      const cb = h('input', { type: 'checkbox', checked: true, 'aria-label': u.title, style: { width: '18px', height: '18px', accentColor: 'var(--accent)' } });
      cb.addEventListener('change', () => { if (cb.checked) chosen.add(u.file); else chosen.delete(u.file); go2.textContent = `Update ${plural(chosen.size, noun[0])}`; go2.disabled = !chosen.size; });
      const log = h('pre', { class: 'hidden', style: { margin: 0, background: 'var(--console)', borderRadius: '8px', padding: '8px 10px', whiteSpace: 'pre-wrap', font: '12px/1.6 var(--mono)', color: 'var(--text2)', maxHeight: '200px', overflow: 'auto' } }, u.changelog || 'No changelog.');
      return h('div', { class: 'col', style: { gap: '6px', padding: '8px 4px', borderTop: '1px solid var(--line2)' } },
        h('div', { class: 'row', style: { gap: '12px' } }, cb, projIcon(u.icon, u.title), h('b', { class: 'txt grow' }, u.title),
          h('span', { class: 'mono', style: { fontSize: '12px' } }, u.from || '?'), h('span', { class: 'muted' }, '→'), h('span', { class: 'mono txt', style: { fontSize: '12px' } }, u.to),
          h('button', { type: 'button', class: 'btn small', onclick: () => log.classList.toggle('hidden') }, 'Changelog')),
        log);
    });
    const go2 = h('button', { type: 'button', class: 'btn primary', html: '', onclick: async () => { m.close(); await runUpdates(ups.filter((u) => chosen.has(u.file)), backup.on); } });
    go2.textContent = `Update ${plural(ups.length, noun[0])}`;
    const m = modal({
      title: `${plural(ups.length, 'update')}`, wide: false,
      body: h('div', { class: 'col' }, rows),
      footer: [h('label', { class: 'row', style: { marginRight: 'auto', gap: '10px', fontWeight: 600 } }, switchEl(true, (on) => { backup.on = on; }), 'Back up first'), h('button', { type: 'button', class: 'btn ghost', onclick: () => m.close() }, 'Cancel'), go2],
    });
  }
  async function runUpdates(list, backupFirst = false) {
    try {
      if (backupFirst) await new Promise((resolve) => post(`/api/servers/${id}/backups`).then((t) => trackTask(t, { doneText: 'Backup created', onDone: resolve })).catch((e) => { fail(e); resolve(); }));
      trackTask(await post(`/api/servers/${id}/content/${kind}/update`, { items: list.map((u) => ({ file: u.file, versionId: u.versionId })) }), { doneText: `Updated ${plural(list.length, noun[0])}`, onDone: load });
    } catch (e) { fail(e); }
  }

  // ---------- Modrinth browser ----------
  function openBrowse(query = '') {
    let offset = 0, total = 0, sort = 'relevance';
    const installedIds = new Set(items.filter((i) => i.mr).map((i) => i.mr.projectId));
    const q = h('input', { type: 'text', value: query, 'aria-label': 'Search Modrinth' });
    const sortSel = h('select', { class: 'in', 'aria-label': 'Sort' }, [['relevance', 'Relevance'], ['downloads', 'Downloads'], ['follows', 'Follows'], ['newest', 'Newest'], ['updated', 'Updated']].map(([v, l]) => h('option', { value: v }, l)));
    const results = h('div', { class: 'results' });
    const moreBtn = h('button', { type: 'button', class: 'btn', style: { alignSelf: 'center' }, onclick: () => search(true) }, 'Load more');
    let t;
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => search(false), 300); });
    sortSel.addEventListener('change', () => { sort = sortSel.value; search(false); });
    async function search(more) {
      if (!more) { offset = 0; results.replaceChildren(h('div', { class: 'empty' }, 'Searching…')); }
      try {
        const res = await get(`/api/modrinth/search?q=${encodeURIComponent(q.value)}&kind=${mrKind}&loaders=${loaders.join(',')}&mc=${encodeURIComponent(d.mc)}&offset=${offset}&sort=${sort}`);
        total = res.total;
        if (!more) results.replaceChildren();
        for (const hit of res.hits) results.append(resultCard(hit));
        offset += res.hits.length;
        if (!results.childElementCount) results.append(h('div', { class: 'empty' }, `No ${noun[1].toLowerCase()} for Minecraft ${d.mc} match.`));
        moreBtn.classList.toggle('hidden', offset >= total);
      } catch (e) { results.replaceChildren(h('div', { class: 'empty' }, e.message)); }
    }
    function resultCard(hit) {
      const have = installedIds.has(hit.id);
      const btn = h('button', { type: 'button', class: 'btn ' + (have ? '' : 'primary'), disabled: have, html: have ? 'Installed' : ic('download') + 'Install' });
      btn.addEventListener('click', async () => {
        btn.disabled = true; btn.textContent = 'Installing…';
        try {
          trackTask(await post(`/api/servers/${id}/content/${kind}/install`, { projectId: hit.id, title: hit.title }), {
            doneText: false,
            onDone: (r) => { btn.textContent = 'Installed'; installedIds.add(hit.id); toast(`Installed ${hit.title}`, { kind: 'ok', detail: r?.installed?.length > 1 ? `Plus ${plural(r.installed.length - 1, 'dependency', 'dependencies')}.`.replace('dependencys', 'dependencies') : null }); load(); },
          });
        } catch (e) { btn.disabled = false; btn.innerHTML = ic('download') + 'Install'; fail(e); }
      });
      return h('div', { class: 'result' }, projIcon(hit.icon, hit.title),
        h('div', { class: 'body' }, h('div', { class: 'row wrap', style: { gap: '8px' } }, h('span', { class: 'title' }, hit.title), h('span', { class: 'muted' }, `by ${hit.author}`)), h('div', { class: 'desc' }, hit.description),
          h('div', { class: 'row wrap', style: { gap: '6px' } }, (hit.categories || []).slice(0, 4).map((c) => h('span', { class: 'tag' }, c)))),
        h('div', { class: 'side' }, btn, h('span', {}, `${fmtNum(hit.downloads)} downloads`), h('span', {}, `Updated ${ago(hit.updated)}`)));
    }
    modal({
      title: `Add ${noun[1].toLowerCase()}`, wide: true,
      body: h('div', { class: 'col', style: { gap: '12px' } },
        h('div', { class: 'row', style: { gap: '8px' } }, h('div', { class: 'search', html: ic('search') }, q), sortSel),
        h('div', { class: 'muted', style: { fontSize: '13px' } }, `Showing ${noun[1].toLowerCase()} for Minecraft ${d.mc}${loaders.length ? ` on ${d.typeLabel}` : ''}.`),
        results, moreBtn),
      onClose: load,
    });
    q.focus();
    search(false);
  }

  // ---------- modpack ----------
  const packBox = h('div', { class: 'col', style: { gap: '16px' } });
  async function renderPack() {
    if (kind !== 'mods') return;
    let info;
    try { info = await get(`/api/servers/${id}/pack`); } catch (e) { return; }
    const p = info.pack;
    const name = h('input', { class: 'in', value: p.name || d.name, 'aria-label': 'Pack name', style: { font: '800 18px var(--head)', height: '40px' } });
    const ver = h('input', { class: 'in', value: p.version || '1.0.0', 'aria-label': 'Pack version', style: { width: '160px' } });
    const saveMeta = async () => { try { await api('PATCH', `/api/servers/${id}/pack`, { name: name.value.trim(), version: ver.value.trim() }); } catch (e) { fail(e); } };
    name.addEventListener('change', saveMeta); ver.addEventListener('change', saveMeta);
    const source = p.source === 'modrinth' ? h('a', { href: `https://modrinth.com/modpack/${p.slug || p.projectId}`, target: '_blank', rel: 'noopener' }, 'Modrinth') : p.source === 'file' ? 'Imported .mrpack' : 'Your own pack';
    packBox.replaceChildren(
      h('div', { class: 'sec-title', id: 'modpack' }, h('h2', {}, 'Modpack')),
      h('section', { class: 'card col', style: { gap: '16px' } },
        h('div', { class: 'pack' }, projIcon(p.icon, p.name || d.name),
          h('div', { class: 'col grow', style: { gap: '8px', minWidth: '240px' } }, name, h('div', { class: 'row wrap', style: { gap: '10px' } }, h('span', { class: 'muted' }, 'Version'), ver, h('span', { class: 'muted' }, 'Source:'), h('span', { class: 'txt' }, source)))),
        h('div', { class: 'row wrap', style: { gap: '8px' } },
          info.newer.length ? h('button', { type: 'button', class: 'btn primary', html: ic('download') + `Update pack (${info.newer[0].version})`, onclick: () => packUpdates(info.newer) }) : p.source === 'modrinth' ? h('span', { class: 'tag', style: { color: 'var(--ok)' } }, 'Latest version') : null,
          h('button', { type: 'button', class: 'btn', html: ic('upload') + 'Export for players', 'data-tip': '.mrpack for the Modrinth App', onclick: exportPack }),
          h('a', { class: 'btn ghost', href: '#/import' }, 'New server from a modpack'))));
  }
  function packUpdates(newer) {
    const m = modal({
      title: 'Update modpack',
      body: h('div', { class: 'col', style: { gap: '8px' } }, h('div', { class: 'muted' }, 'A backup is made first. Mods you added yourself stay.'),
        newer.map((v, i) => {
          const log = h('pre', { class: i ? 'hidden' : '', style: { margin: 0, background: 'var(--console)', borderRadius: '8px', padding: '8px 10px', whiteSpace: 'pre-wrap', font: '12px/1.6 var(--mono)', color: 'var(--text2)', maxHeight: '220px', overflow: 'auto' } }, v.changelog || 'No changelog.');
          return h('div', { class: 'col', style: { gap: '6px', padding: '10px', background: 'var(--inset)', borderRadius: '12px' } },
            h('div', { class: 'row', style: { gap: '10px' } }, h('b', { class: 'txt grow' }, v.version), h('span', { class: 'muted' }, new Date(v.date).toLocaleDateString()),
              h('button', { type: 'button', class: 'btn small', onclick: () => log.classList.toggle('hidden') }, 'Changelog'),
              h('button', { type: 'button', class: 'btn small primary', onclick: async () => { m.close(); if (d.status !== 'offline' && d.status !== 'crashed') return toast('Stop the server first.', { kind: 'err' }); try { trackTask(await post(`/api/servers/${id}/pack/update`, { versionId: v.id }), { doneText: `Modpack updated to ${v.version}`, onDone: () => { load(); renderPack(); } }); } catch (e) { fail(e); } } }, 'Update')),
            log);
        })),
    });
  }
  async function exportPack() {
    try {
      trackTask(await post(`/api/servers/${id}/pack/export`, {}), { doneText: false, onDone: (r) => toast('Modpack exported', { kind: 'ok', timeout: 0, detail: `${plural(r.count, 'mod')} from Modrinth, ${plural(r.bundled, 'file')} bundled.`, actions: [{ label: 'Download', primary: true, run: () => { location.href = `/api/tmp/${encodeURIComponent(r.name)}`; } }] }) });
    } catch (e) { fail(e); }
  }

  // ---------- assemble ----------
  const searchBox = h('div', { class: 'search', html: ic('search') });
  searchBox.append(searchIn);
  el.append(
    h('div', { class: 'sec-title', id: 'mods' }, h('div', { class: 'row', style: { gap: '12px' } }, h('h2', {}, noun[1]), countEl), h('div', { class: 'row', style: { gap: '8px' } }, updBtn,
      h('button', { type: 'button', class: 'btn quiet', html: ic('upload') + 'Upload', onclick: async () => { const f = await pickFile(kind === 'datapacks' ? '.zip,.jar' : '.jar', true); if (f?.length) uploadFiles(f); } }),
      h('button', { type: 'button', class: 'btn primary', html: ic('plus') + `Add ${noun[1].toLowerCase()}`, onclick: () => openBrowse() }))),
    h('div', { class: 'toolbar' }, searchBox, filterBtn),
    d.status === 'online' ? h('div', { class: 'muted', style: { fontSize: '13px' } }, 'Changes apply after a restart.') : null,
    listBox, packBox);

  // Drag files anywhere on the page to add them.
  const mainEl = document.getElementById('main');
  const over = (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); mainEl.classList.add('drag-over'); } };
  const leave = (e) => { if (e.target === mainEl || !mainEl.contains(e.relatedTarget)) mainEl.classList.remove('drag-over'); };
  const drop = (e) => { e.preventDefault(); mainEl.classList.remove('drag-over'); const f = [...(e.dataTransfer?.files || [])]; if (f.length) uploadFiles(f); };
  mainEl.addEventListener('dragover', over); mainEl.addEventListener('dragleave', leave); mainEl.addEventListener('drop', drop);

  load();
  renderPack();
  return {
    el,
    focus(sub, arg) {
      if (sub === 'modpack') requestAnimationFrame(() => document.getElementById('modpack')?.scrollIntoView({ behavior: 'smooth' }) || setTimeout(() => document.getElementById('modpack')?.scrollIntoView({ behavior: 'smooth' }), 400));
      else mainEl.scrollTo({ top: 0, behavior: 'smooth' });
      if (arg === 'updates') { if (ups.length) openUpdates(); else wantUpdates = true; }
      if (arg?.startsWith('browse')) openBrowse(decodeURIComponent(arg.split(':')[1] || ''));
    },
    destroy() { mainEl.removeEventListener('dragover', over); mainEl.removeEventListener('dragleave', leave); mainEl.removeEventListener('drop', drop); mainEl.classList.remove('drag-over'); },
  };
}
