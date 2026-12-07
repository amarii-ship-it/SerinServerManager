// Server JAR: which server software and version runs, and switching it.
import { get, post, api, h, switchEl, toast, fail, trackTask, confirmBig, TYPE_LABEL } from '../core.js';
import { softwareTile, GRASS_SVG } from '../software.js';
import { ic } from '../icons.js';

export const key = 'jar';
const HINTS = { vanilla: 'No mods', paper: 'Plugins', purpur: 'Plugins', fabric: 'Mods', forge: 'Mods', neoforge: 'Mods' };

export async function mount(ctx) {
  const { id, refreshState } = ctx;
  const d = await get(`/api/servers/${id}`);
  let type = d.type, mc = d.mc, loader = d.loader, backup = true, snapshots = false;
  const el = h('div', { class: 'page' });
  const verSel = h('select', { class: 'in', 'aria-label': 'Minecraft version' });
  const loaderSel = h('select', { class: 'in', 'aria-label': 'Loader version' });
  const loaderField = h('div', { class: 'field' }, h('label', {}, 'Loader version'), loaderSel);
  const types = h('div', { class: 'types' });
  const apply = h('button', { type: 'button', class: 'btn primary big', onclick: run }, 'Apply');
  const warn = h('div', { class: 'muted', style: { fontSize: '13px' } });

  function renderTypes() {
    types.replaceChildren(...Object.keys(TYPE_LABEL).map((t) => h('button', { type: 'button', class: 'type' + (t === type ? ' on' : ''), onclick: () => { type = t; renderTypes(); loadVersions(); } }, softwareTile(t, 44), h('span', { class: 'tx' }, h('b', {}, TYPE_LABEL[t]), h('span', {}, HINTS[t])))));
  }
  async function loadVersions() {
    verSel.replaceChildren(h('option', {}, 'Loading…'));
    try {
      const vs = await get(`/api/versions/${type}${snapshots ? '?snapshots=1' : ''}`);
      if (!vs.includes(mc)) mc = vs.includes(d.mc) ? d.mc : vs[0];
      verSel.replaceChildren(...vs.map((v) => h('option', { value: v, selected: v === mc }, v)));
    } catch (e) { fail(e); }
    loadLoaders();
  }
  async function loadLoaders() {
    const needs = ['fabric', 'forge', 'neoforge'].includes(type);
    loaderField.classList.toggle('hidden', !needs);
    if (!needs) { loader = null; check(); return; }
    loaderSel.replaceChildren(h('option', {}, 'Loading…'));
    try {
      const ls = await get(`/api/loaders/${type}/${encodeURIComponent(mc)}`);
      // Back on the installed software: preselect the installed loader, not the newest.
      if (type === d.type && mc === d.mc && ls.some((l) => l.id === d.loader)) loader = d.loader;
      else if (!ls.some((l) => l.id === loader)) loader = (ls.find((l) => l.stable) || ls[0])?.id;
      loaderSel.replaceChildren(...ls.map((l) => h('option', { value: l.id, selected: l.id === loader }, l.id + (l.stable ? '' : ' · beta'))));
    } catch (e) { fail(e); }
    check();
  }
  verSel.addEventListener('change', () => { mc = verSel.value; loadLoaders(); });
  loaderSel.addEventListener('change', () => { loader = loaderSel.value; check(); });
  const cmp = (a, b) => { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); for (let i = 0; i < 4; i++) { const x = (pa[i] || 0) - (pb[i] || 0); if (x) return x; } return 0; };
  function check() {
    const same = type === d.type && mc === d.mc && (loader || null) === (d.loader || null);
    // Same choice = reinstall, the way to repair a broken server jar.
    apply.disabled = false;
    apply.textContent = same ? 'Reinstall' : 'Apply';
    const msgs = [];
    if (cmp(mc, d.mc) < 0) msgs.push('Older Minecraft versions can break existing worlds.');
    else if (cmp(mc, d.mc) > 0 && ['fabric', 'forge', 'neoforge'].includes(d.type)) msgs.push(`Most ${d.typeLabel} mods for ${d.mc} won't load on ${mc}.`);
    if (type !== d.type && ['fabric', 'forge', 'neoforge'].includes(d.type)) msgs.push(`Your ${d.typeLabel} mods won't load on ${TYPE_LABEL[type]}.`);
    warn.textContent = msgs.join(' ');
  }
  async function run() {
    if (!['offline', 'crashed'].includes(d.status)) return toast('Stop the server first.', { kind: 'err' });
    // Going back a Minecraft version can delete parts of the world; ask, and always back up.
    const down = cmp(mc, d.mc) < 0;
    if (down && !(await confirmBig({ title: `Downgrade to ${mc}?`, body: `This world was last played on ${d.mc}. Older versions can delete newer blocks and areas. A backup is made first.`, confirm: 'Downgrade', danger: true, typeToConfirm: mc }))) return;
    apply.disabled = true;
    try { trackTask(await post(`/api/servers/${id}/software`, { type, mc, loader, backup: backup || down }), { doneText: `Now running ${TYPE_LABEL[type]} ${mc}`, onDone: async () => { await refreshState(); location.reload(); } }); } catch (e) { fail(e); apply.disabled = false; }
  }

  const javaHead = h('b', { class: 'txt', style: { font: '800 20px var(--head)' } });
  const paintJava = () => { javaHead.textContent = d.javaPath ? 'Custom' : `Java ${d.javaVersion || d.javaMajor}`; };
  paintJava();
  // Java: automatic (what Minecraft asks for), a fixed version, or a custom java.exe.
  const javaSel = h('select', { class: 'in', 'aria-label': 'Java version' },
    h('option', { value: '' }, `Automatic · Java ${d.javaMajor}`),
    [8, 11, 17, 21, 25].map((v) => h('option', { value: String(v) }, `Java ${v}`)),
    h('option', { value: 'custom' }, 'Custom path'));
  javaSel.value = d.javaPath ? 'custom' : d.javaVersion ? String(d.javaVersion) : '';
  const javaPath = h('input', { class: 'in grow', value: d.javaPath || '', 'aria-label': 'Java path' });
  const pathRow = h('div', { class: 'row', style: { gap: '8px' } }, javaPath, h('button', { type: 'button', class: 'btn', onclick: () => saveJava({ javaPath: javaPath.value.trim(), javaVersion: null }) }, 'Save'));
  const javaWarn = h('div', { class: 'muted', style: { fontSize: '13px' } });
  const refreshJava = () => {
    pathRow.classList.toggle('hidden', javaSel.value !== 'custom');
    const v = Number(javaSel.value);
    javaWarn.textContent = v && v < d.javaMajor ? `Minecraft ${d.mc} needs Java ${d.javaMajor} or newer.`
      : v && d.javaMajor === 8 && v > 8 && /forge/.test(d.type) ? `Forge on ${d.mc} only runs on Java 8.` : '';
  };
  async function saveJava(body) {
    try {
      Object.assign(d, await api('PATCH', `/api/servers/${id}`, body));
      paintJava();
      toast(d.status === 'online' ? 'Saved. Restart to apply.' : 'Saved', { kind: 'ok', timeout: 2000 });
    } catch (e) { fail(e); }
  }
  javaSel.addEventListener('change', () => { refreshJava(); if (javaSel.value !== 'custom') saveJava({ javaVersion: javaSel.value ? Number(javaSel.value) : null, javaPath: '' }); });
  refreshJava();
  const javaCard = h('section', { class: 'card col', style: { gap: '10px' } },
    h('h3', { class: 'card-title', style: { margin: 0 } }, 'Java'),
    h('div', { class: 'row wrap', style: { gap: '10px' } }, javaSel, h('span', { class: 'muted' }, `Recommended for ${d.mc}: Java ${d.javaMajor}`)), pathRow, javaWarn);

  el.append(
    h('div', { class: 'sec-title' }, h('h2', {}, 'Server JAR')),
    h('section', { class: 'card row wrap', style: { gap: '24px' } },
      softwareTile(d.type, 56),
      h('div', { class: 'col' }, h('span', { class: 'muted' }, 'Software'), h('b', { class: 'txt', style: { font: '800 20px var(--head)' } }, `${d.typeLabel}${d.loader ? ' ' + d.loader : ''}`)),
      h('div', { class: 'col' }, h('span', { class: 'muted' }, 'Minecraft'), h('b', { class: 'txt', style: { font: '800 20px var(--head)' } }, d.mc)),
      h('div', { class: 'col' }, h('span', { class: 'muted' }, 'Java'), javaHead)),
    javaCard,
    h('section', { class: 'card col', style: { gap: '16px' } },
      h('h3', { class: 'card-title' }, 'Change software'),
      types,
      h('div', { class: 'row wrap', style: { gap: '16px', alignItems: 'flex-end' } },
        h('div', { class: 'field' }, h('label', {}, 'Minecraft version'), verSel),
        loaderField,
        h('label', { class: 'row', style: { gap: '8px', fontWeight: 600, height: '38px' } }, switchEl(false, (on) => { snapshots = on; loadVersions(); }), 'Snapshots')),
      warn,
      h('div', { class: 'row between wrap' }, h('label', { class: 'row', style: { gap: '10px', fontWeight: 600 } }, switchEl(true, (on) => { backup = on; }), 'Back up first'), apply)));
  renderTypes();
  loadVersions();
  return { el };
}
