// Import a server: from a host's .zip, a folder on this PC, a Modrinth modpack or a .mrpack file.
import { get, post, h, switchEl, fail, trackTask, upload, pickFile, plural, TYPE_LABEL } from '../core.js';
import { ic } from '../icons.js';
import { softwareGlyph } from '../software.js';
import { memoryField, eulaField } from './create.js';

export const key = 'import';

export async function mount(ctx) {
  const { go, refreshState } = ctx;
  let mode = 'zip';
  const body = h('div', { class: 'col', style: { gap: '16px' } });
  const tabs = h('div', { class: 'types', style: { gridTemplateColumns: 'repeat(4,minmax(0,1fr))' } });
  const MODES = [['zip', 'From a host', 'Server files as a .zip', 'zip'], ['folder', 'Folder on this PC', 'An existing server folder', 'folder'], ['modrinth', 'Modrinth modpack', 'Search and install', 'compass'], ['mrpack', '.mrpack file', 'A modpack file', 'cube']];
  function renderTabs() { tabs.replaceChildren(...MODES.map(([k, t, s, i]) => h('button', { type: 'button', class: 'type' + (mode === k ? ' on' : ''), onclick: () => { mode = k; renderTabs(); renderBody(); } }, h('span', { class: 'em-ic', style: { margin: 0, width: '40px', height: '40px', flex: '0 0 auto' }, html: ic(i) }), h('span', { class: 'tx' }, h('b', {}, t), h('span', {}, s))))); }

  const done = async (r, name) => { await refreshState(); go(`#/s/${r.id}/console`); };

  // ---- review step shared by zip and folder ----
  function review(found, source, defaultName) {
    let type = found.type || 'fabric', mc = found.mc, loader = found.loader, name = defaultName, memoryMb = 6144, eula = false;
    const typeSel = h('select', { class: 'in', 'aria-label': 'Software' }, Object.entries(TYPE_LABEL).map(([k, l]) => h('option', { value: k, selected: k === type }, l)));
    const verSel = h('select', { class: 'in', 'aria-label': 'Minecraft version' });
    const loaderSel = h('select', { class: 'in', 'aria-label': 'Loader version' });
    const glyphBox = h('span', { style: { display: 'grid' } }, softwareGlyph(type, 20));
    const loaderRow = h('div', { class: 'check' }, h('span', { class: 'k' }, 'Loader'), loaderSel);
    const go2 = h('button', { type: 'button', class: 'btn primary big', disabled: true }, 'Import server');
    const nameIn = h('input', { class: 'in', value: name, 'aria-label': 'Server name' });
    const okCheck = (good) => h('span', { html: good ? `<svg viewBox="0 0 24 24" style="fill:var(--ok)"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>` : `<svg viewBox="0 0 24 24"><path d="M10.3 3.4a2 2 0 0 1 3.4 0l8.6 15a2 2 0 0 1-1.7 3H3.4a2 2 0 0 1-1.7-3z" fill="#f5c451"/><path d="M11 9h2v6h-2zm0 7.5h2v2h-2z" fill="#2a1f05"/></svg>` });
    const ready = () => { go2.disabled = !(name.trim() && eula && mc); };
    async function loadVers() {
      verSel.replaceChildren(h('option', {}, 'Loading…'));
      const vs = await get(`/api/versions/${type}`).catch(() => []);
      if (!vs.includes(mc)) mc = mc && vs.length ? mc : vs[0];
      verSel.replaceChildren(...(vs.includes(mc) ? vs : [mc, ...vs]).filter(Boolean).map((v) => h('option', { value: v, selected: v === mc }, v)));
      loadLoaders(); ready();
    }
    async function loadLoaders() {
      const needs = ['fabric', 'forge', 'neoforge'].includes(type);
      loaderRow.classList.toggle('hidden', !needs);
      if (!needs) { loader = null; return; }
      const ls = await get(`/api/loaders/${type}/${encodeURIComponent(mc)}`).catch(() => []);
      if (!ls.some((l) => l.id === loader)) loader = (ls.find((l) => l.stable) || ls[0])?.id || loader;
      loaderSel.replaceChildren(...ls.map((l) => h('option', { value: l.id, selected: l.id === loader }, l.id)));
    }
    typeSel.addEventListener('change', () => { type = typeSel.value; glyphBox.replaceChildren(softwareGlyph(type, 20)); loadVers(); });
    verSel.addEventListener('change', () => { mc = verSel.value; loadLoaders(); ready(); });
    loaderSel.addEventListener('change', () => { loader = loaderSel.value; });
    nameIn.addEventListener('input', () => { name = nameIn.value; ready(); });
    go2.addEventListener('click', async () => {
      go2.disabled = true;
      try { trackTask(await post('/api/import', { ...source, name: name.trim(), type, mc, loader, memoryMb, eula }), { doneText: `${name.trim()} imported`, onDone: done }); } catch (e) { fail(e); go2.disabled = false; }
    });
    body.replaceChildren(
      h('section', { class: 'card col', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Found'),
        h('div', { class: 'checklist' },
          h('div', { class: 'check' }, okCheck(!!found.type), h('span', { class: 'k' }, 'Software'), glyphBox, typeSel),
          h('div', { class: 'check' }, okCheck(!!found.mc), h('span', { class: 'k' }, 'Minecraft'), verSel),
          loaderRow,
          h('div', { class: 'check' }, okCheck(!!found.world), h('span', { class: 'k' }, 'World'), h('span', { class: 'v' }, found.world || 'None. A new one is made.')),
          found.mods ? h('div', { class: 'check' }, okCheck(true), h('span', { class: 'k' }, 'Mods'), h('span', { class: 'v' }, String(found.mods))) : null,
          found.plugins ? h('div', { class: 'check' }, okCheck(true), h('span', { class: 'k' }, 'Plugins'), h('span', { class: 'v' }, String(found.plugins))) : null,
          found.datapacks ? h('div', { class: 'check' }, okCheck(true), h('span', { class: 'k' }, 'Datapacks'), h('span', { class: 'v' }, String(found.datapacks))) : null),
        h('span', { class: 'muted', style: { fontSize: '13px' } }, 'Java and launch files are set up for this PC. Client-only mods are turned off.')),
      h('section', { class: 'card col', style: { gap: '16px' } }, h('div', { class: 'field' }, h('label', {}, 'Name'), nameIn), memoryField(found.mods > 150 ? 8 : found.mods ? 6 : 4, (mb) => { memoryMb = mb; }), eulaField((on) => { eula = on; ready(); })),
      h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, go2));
    loadVers();
  }

  function progressCard(text) {
    const bar = h('div', { class: 'progress' }, h('i', { style: { width: '0%' } }));
    const label = h('b', { class: 'txt' }, text);
    body.replaceChildren(h('section', { class: 'card col', style: { gap: '10px' } }, label, bar));
    return { set: (p) => { bar.firstChild.style.width = `${Math.round(p * 100)}%`; }, label, indet: () => bar.classList.add('indet') };
  }

  async function takeZip(file) {
    if (!file) return;
    const p = progressCard(`Uploading ${file.name}`);
    try {
      const { uploadId } = await upload(`/api/uploads?name=${encodeURIComponent(file.name)}`, file, p.set);
      p.label.textContent = 'Looking inside'; p.indet();
      const found = await post('/api/import/inspect', { uploadId });
      if (found.modpack) return mrpackReview(found, uploadId);
      review(found, { uploadId }, file.name.replace(/\.(zip|mrpack)$/i, '').replace(/[-_]+/g, ' ').trim());
    } catch (e) { fail(e); renderBody(); }
  }

  function mrpackReview(found, uploadId) {
    let name = found.name || 'Modpack', memoryMb = 6144, eula = false;
    const nameIn = h('input', { class: 'in', value: name, 'aria-label': 'Server name' });
    const go2 = h('button', { type: 'button', class: 'btn primary big', disabled: true }, 'Create server');
    const ready = () => { go2.disabled = !(name.trim() && eula); };
    nameIn.addEventListener('input', () => { name = nameIn.value; ready(); });
    go2.addEventListener('click', async () => { go2.disabled = true; try { trackTask(await post('/api/modpack', { uploadId, name: name.trim(), memoryMb, eula }), { doneText: `${name.trim()} is ready`, onDone: done }); } catch (e) { fail(e); go2.disabled = false; } });
    body.replaceChildren(
      h('section', { class: 'card col', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, found.name || 'Modpack'),
        h('div', { class: 'checklist' }, h('div', { class: 'check' }, h('span', { class: 'k' }, 'Software'), softwareGlyph(found.type, 20), h('span', { class: 'v' }, `${TYPE_LABEL[found.type]} ${found.loader || ''}`)), h('div', { class: 'check' }, h('span', { class: 'k' }, 'Minecraft'), h('span', { class: 'v' }, found.mc)), h('div', { class: 'check' }, h('span', { class: 'k' }, 'Files'), h('span', { class: 'v' }, String(found.mods))))),
      h('section', { class: 'card col', style: { gap: '16px' } }, h('div', { class: 'field' }, h('label', {}, 'Name'), nameIn), memoryField(found.mods > 150 ? 8 : 6, (mb) => { memoryMb = mb; }), eulaField((on) => { eula = on; ready(); })),
      h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, go2));
  }

  function zipStart() {
    const zone = h('div', { class: 'dropzone', style: { cursor: 'pointer' }, onclick: async () => takeZip(await pickFile('.zip')) },
      h('div', { html: ic('upload'), style: { display: 'grid', placeItems: 'center', marginBottom: '8px' } }), h('b', { class: 'txt' }, 'Drop your server .zip here'), h('div', {}, 'or click to choose it'));
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); takeZip(e.dataTransfer.files[0]); });
    body.replaceChildren(
      h('section', { class: 'card col', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Get your files from the host'),
        h('ol', { class: 'steps-list' }, h('li', {}, 'Stop the server on your host.'), h('li', {}, 'Download everything as a .zip. Hosts put this under Backups or the File Manager.'), h('li', {}, 'Drop the .zip below.'))),
      zone);
  }

  function folderStart() {
    const input = h('input', { class: 'in grow', 'aria-label': 'Folder path', placeholder: '' });
    const pick = window.serin?.pickFolder ? h('button', { type: 'button', class: 'btn', html: ic('folder') + 'Choose folder', onclick: async () => { const p = await window.serin.pickFolder(); if (p) { input.value = p; inspect(); } } }) : null;
    const inspect = async () => {
      const folder = input.value.trim();
      if (!folder) return;
      const p = progressCard('Looking inside'); p.indet();
      try { review(await post('/api/import/inspect', { folder }), { folder }, folder.split(/[\\/]/).filter(Boolean).pop() || 'Server'); } catch (e) { fail(e); folderStart(); }
    };
    body.replaceChildren(h('section', { class: 'card col', style: { gap: '12px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Server folder'),
      h('div', { class: 'row', style: { gap: '8px' } }, input, pick, h('button', { type: 'button', class: 'btn primary', onclick: inspect }, 'Next')),
      h('span', { class: 'muted', style: { fontSize: '13px' } }, 'The folder is copied. The original stays untouched.')));
  }

  function modrinthStart() {
    const q = h('input', { type: 'text', 'aria-label': 'Search modpacks' });
    const results = h('div', { class: 'results' });
    let t;
    q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 300); });
    async function search() {
      results.replaceChildren(h('div', { class: 'empty' }, 'Searching…'));
      try {
        const res = await get(`/api/modrinth/search?kind=modpack&q=${encodeURIComponent(q.value)}&limit=20`);
        results.replaceChildren(...res.hits.map((hit) => h('div', { class: 'result' }, hit.icon ? h('img', { class: 'proj-icon', src: hit.icon, alt: '' }) : h('span', { class: 'proj-icon' }, hit.title[0]),
          h('div', { class: 'body' }, h('div', { class: 'row wrap', style: { gap: '8px' } }, h('span', { class: 'title' }, hit.title), h('span', { class: 'muted' }, `by ${hit.author}`)), h('div', { class: 'desc' }, hit.description), h('div', { class: 'row wrap', style: { gap: '6px' } }, (hit.categories || []).slice(0, 4).map((c) => h('span', { class: 'tag' }, c)))),
          h('div', { class: 'side' }, h('button', { type: 'button', class: 'btn primary', onclick: () => pickPack(hit) }, 'Choose'), h('span', {}, `${hit.downloads.toLocaleString()} downloads`)))));
        if (!res.hits.length) results.append(h('div', { class: 'empty' }, 'No server modpacks match.'));
      } catch (e) { results.replaceChildren(h('div', { class: 'empty' }, e.message)); }
    }
    body.replaceChildren(h('div', { class: 'search', html: ic('search') }), results);
    body.firstChild.append(q);
    q.focus(); search();
  }
  async function pickPack(hit) {
    let versions = [];
    try { versions = await get(`/api/modrinth/project/${hit.id}/versions`); } catch (e) { return fail(e); }
    let versionId = versions[0]?.id, name = hit.title, memoryMb = 6144, eula = false;
    const sel = h('select', { class: 'in', 'aria-label': 'Pack version' }, versions.map((v) => h('option', { value: v.id }, `${v.version_number} · Minecraft ${v.game_versions.join(', ')} · ${v.loaders.join(', ')}`)));
    sel.addEventListener('change', () => { versionId = sel.value; });
    const nameIn = h('input', { class: 'in', value: name, 'aria-label': 'Server name' });
    const go2 = h('button', { type: 'button', class: 'btn primary big', disabled: true }, 'Create server');
    const ready = () => { go2.disabled = !(name.trim() && eula && versionId); };
    nameIn.addEventListener('input', () => { name = nameIn.value; ready(); });
    go2.addEventListener('click', async () => { go2.disabled = true; try { trackTask(await post('/api/modpack', { versionId, name: name.trim(), memoryMb, eula }), { doneText: `${name.trim()} is ready`, onDone: done }); } catch (e) { fail(e); go2.disabled = false; } });
    body.replaceChildren(
      h('section', { class: 'card pack' }, hit.icon ? h('img', { class: 'proj-icon', src: hit.icon, alt: '' }) : null, h('div', { class: 'col grow' }, h('b', { class: 'txt', style: { font: '800 20px var(--head)' } }, hit.title), h('span', { class: 'muted' }, hit.description)), h('button', { type: 'button', class: 'btn ghost', onclick: modrinthStart }, 'Back')),
      h('section', { class: 'card col', style: { gap: '16px' } }, h('div', { class: 'field' }, h('label', {}, 'Version'), sel), h('div', { class: 'field' }, h('label', {}, 'Name'), nameIn), memoryField(6, (mb) => { memoryMb = mb; }), eulaField((on) => { eula = on; ready(); })),
      h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, go2));
  }

  function mrpackStart() {
    const zone = h('div', { class: 'dropzone', style: { cursor: 'pointer' }, onclick: async () => takeZip(await pickFile('.mrpack')) }, h('b', { class: 'txt' }, 'Drop a .mrpack file here'), h('div', {}, 'or click to choose it'));
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); takeZip(e.dataTransfer.files[0]); });
    body.replaceChildren(zone);
  }

  function renderBody() { ({ zip: zipStart, folder: folderStart, modrinth: modrinthStart, mrpack: mrpackStart })[mode](); }
  renderTabs(); renderBody();
  if (ctx.arg?.startsWith('modrinth:')) {
    mode = 'modrinth'; renderTabs();
    get(`/api/modrinth/project/${encodeURIComponent(ctx.arg.slice(9))}`).then((p) => pickPack({ id: p.id, title: p.title, description: p.description, icon: p.icon_url })).catch(fail);
  }
  const el = h('div', { class: 'page', style: { maxWidth: '1000px' } }, h('div', { class: 'sec-title' }, h('h2', {}, 'Import server')), tabs, body);
  return { el };
}
