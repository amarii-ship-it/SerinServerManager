// Home (no servers yet) and the New server wizard.
import { store, get, post, h, switchEl, fail, trackTask, TYPE_LABEL } from '../core.js';
import { softwareTile, GRASS_SVG } from '../software.js';
import { ic, logo } from '../icons.js';

export const key = 'create';
const HINTS = { vanilla: 'No mods', paper: 'Plugins, faster', purpur: 'Plugins, more options', fabric: 'Mods', forge: 'Mods', neoforge: 'Mods' };
const DEFAULT_GB = { vanilla: 4, paper: 4, purpur: 4, fabric: 6, forge: 6, neoforge: 6 };

export function memoryField(initialGb, onChange) {
  const total = store.system ? store.system.totalMem / 1024 ** 3 : 16;
  const max = Math.max(2, Math.floor(total * 0.75));
  const label = h('b', { class: 'txt' }, `${initialGb} GB`);
  const s = h('input', { type: 'range', class: 'slider', min: 1, max, step: 0.5, value: Math.min(initialGb, max), 'aria-label': 'Memory' });
  s.addEventListener('input', () => { label.textContent = `${s.value} GB`; onChange(Math.round(s.value * 1024)); });
  onChange(Math.round(Math.min(initialGb, max) * 1024));
  return h('div', { class: 'field' }, h('div', { class: 'row between' }, h('label', {}, 'Memory'), label), s, h('div', { class: 'hint' }, `This PC has ${Math.round(total)} GB.`));
}
export function eulaField(onChange) {
  return h('label', { class: 'row', style: { gap: '10px', fontWeight: 600, color: 'var(--text)' } }, switchEl(false, onChange, 'Accept the Minecraft EULA'), h('span', {}, 'I accept the ', h('a', { href: 'https://aka.ms/MinecraftEULA', target: '_blank', rel: 'noopener' }, 'Minecraft EULA')));
}

export async function mount(ctx) {
  const { go, refreshState } = ctx;
  if (ctx.home) {
    const el = h('div', { class: 'page', style: { maxWidth: '760px', paddingTop: '10vh' } },
      h('div', { class: 'col', style: { alignItems: 'center', gap: '14px', textAlign: 'center' } },
        h('div', { html: logo(48, 70) }),
        h('h1', { style: { font: '900 34px var(--head)' } }, 'Serin Manager'),
        h('p', { class: 'muted', style: { margin: 0 } }, 'Minecraft servers on this PC.'),
        h('div', { class: 'soft-strip', style: { marginTop: '10px' } }, ['vanilla', 'paper', 'purpur', 'fabric', 'forge', 'neoforge'].map((t) => softwareTile(t, 40)))),
      h('div', { class: 'types', style: { gridTemplateColumns: 'repeat(2,minmax(0,1fr))', marginTop: '24px' } },
        h('a', { class: 'type', href: '#/new', style: { color: 'inherit' } }, h('span', { class: 'em-ic', style: { margin: 0, width: '44px', height: '44px' }, html: ic('plus') }), h('span', { class: 'tx' }, h('b', {}, 'New server'), h('span', {}, 'Vanilla, Paper, Fabric, Forge or NeoForge'))),
        h('a', { class: 'type', href: '#/import', style: { color: 'inherit' } }, h('span', { class: 'em-ic', style: { margin: 0, width: '44px', height: '44px' }, html: ic('import') }), h('span', { class: 'tx' }, h('b', {}, 'Import server'), h('span', {}, 'From a host, a folder or a Modrinth modpack')))));
    return { el };
  }

  let type = 'fabric', mc = null, loader = null, name = '', memoryMb = 6144, eula = false, snapshots = false;
  const types = h('div', { class: 'types' });
  const verSel = h('select', { class: 'in', 'aria-label': 'Minecraft version' });
  const loaderSel = h('select', { class: 'in', 'aria-label': 'Loader version' });
  const loaderField = h('div', { class: 'field' }, h('label', {}, 'Loader version'), loaderSel);
  const nameIn = h('input', { class: 'in', 'aria-label': 'Server name', maxlength: 60 });
  const createBtn = h('button', { type: 'button', class: 'btn primary big', disabled: true, onclick: create }, 'Create server');
  const memBox = h('div');
  const ok = () => { createBtn.disabled = !(name.trim() && eula && mc); };
  nameIn.addEventListener('input', () => { name = nameIn.value; ok(); });

  function renderTypes() {
    types.replaceChildren(...Object.keys(TYPE_LABEL).map((t) => h('button', { type: 'button', class: 'type' + (t === type ? ' on' : ''), onclick: () => { type = t; renderTypes(); renderMem(); loadVersions(); } }, softwareTile(t, 44), h('span', { class: 'tx' }, h('b', {}, TYPE_LABEL[t]), h('span', {}, HINTS[t])))));
  }
  function renderMem() { memBox.replaceChildren(memoryField(DEFAULT_GB[type], (mb) => { memoryMb = mb; })); }
  async function loadVersions() {
    verSel.replaceChildren(h('option', {}, 'Loading…'));
    try {
      const vs = await get(`/api/versions/${type}${snapshots ? '?snapshots=1' : ''}`);
      mc = vs[0];
      verSel.replaceChildren(...vs.map((v) => h('option', { value: v }, v)));
    } catch (e) { fail(e); }
    loadLoaders(); ok();
  }
  async function loadLoaders() {
    const needs = ['fabric', 'forge', 'neoforge'].includes(type);
    loaderField.classList.toggle('hidden', !needs);
    loader = null;
    if (!needs || !mc) return;
    loaderSel.replaceChildren(h('option', {}, 'Loading…'));
    try {
      const ls = await get(`/api/loaders/${type}/${encodeURIComponent(mc)}`);
      loader = (ls.find((l) => l.stable) || ls[0])?.id || null;
      loaderSel.replaceChildren(...ls.map((l) => h('option', { value: l.id, selected: l.id === loader }, l.id + (l.stable ? '' : ' (beta)'))));
    } catch (e) { fail(e); }
  }
  verSel.addEventListener('change', () => { mc = verSel.value; loadLoaders(); });
  loaderSel.addEventListener('change', () => { loader = loaderSel.value; });

  async function create() {
    createBtn.disabled = true;
    try {
      trackTask(await post('/api/servers', { name: name.trim(), type, mc, loader, memoryMb, eula }), { doneText: `${name.trim()} is ready`, onDone: async (r) => { await refreshState(); go(`#/s/${r.id}/console`); } });
    } catch (e) { fail(e); createBtn.disabled = false; }
  }

  const el = h('div', { class: 'page', style: { maxWidth: '980px' } },
    h('div', { class: 'sec-title' }, h('h2', {}, 'New server')),
    h('section', { class: 'card col', style: { gap: '14px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Software'), types,
      h('div', { class: 'row wrap', style: { gap: '16px', alignItems: 'flex-end' } }, h('div', { class: 'field' }, h('label', {}, 'Minecraft version'), verSel), loaderField,
        h('label', { class: 'row', style: { gap: '8px', fontWeight: 600, height: '38px' } }, switchEl(false, (on) => { snapshots = on; loadVersions(); }), 'Snapshots'))),
    h('section', { class: 'card col', style: { gap: '16px' } },
      h('div', { class: 'field' }, h('label', {}, 'Name'), nameIn), memBox, eulaField((on) => { eula = on; ok(); })),
    h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, createBtn));
  renderTypes(); renderMem(); loadVersions();
  setTimeout(() => nameIn.focus(), 50);
  return { el };
}
