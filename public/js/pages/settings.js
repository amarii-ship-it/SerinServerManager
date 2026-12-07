// App settings: data folder, Java runtimes, updates.
import { get, post, api, h, fail, toast, trackTask, confirmBig, twoClick, bytes, modal } from '../core.js';
import { ic } from '../icons.js';

export const key = 'settings';

function updatesCard() {
  const s = window.serin;
  const line = h('span', { class: 'txt' });
  const btn = h('button', { type: 'button', class: 'btn', html: ic('refresh') + 'Check for updates' });
  const restart = h('button', { type: 'button', class: 'btn primary hidden', onclick: () => s.installUpdate() }, 'Restart to update');
  const show = (u) => {
    const v = u.current ? `Version ${u.current}. ` : '';
    line.textContent = v + ({ checking: 'Checking…', downloading: `Downloading ${u.version}…`, ready: `${u.version} is ready.`, latest: 'Up to date.', error: `Couldn't check: ${u.error}`, dev: 'Updates only run in the installed app.' }[u.status] || '');
    restart.classList.toggle('hidden', u.status !== 'ready');
  };
  if (!s?.updateState) { line.textContent = 'Updates run in the desktop app.'; btn.disabled = true; }
  else {
    s.updateState().then(show);
    s.onUpdate(() => s.updateState().then(show));
    btn.addEventListener('click', async () => { btn.disabled = true; show(await s.checkUpdate()); btn.disabled = false; });
  }
  return h('section', { class: 'card col', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Updates'), line, h('div', { class: 'row', style: { gap: '8px' } }, btn, restart));
}

export async function mount() {
  const [sys, cfg] = await Promise.all([get('/api/system'), get('/api/settings')]);
  const el = h('div', { class: 'page centered', style: { maxWidth: '900px' } });
  const javaBox = h('div', { class: 'col' });

  async function move(target, useDefault) {
    const where = useDefault ? cfg.defaultDir : (/[\\/]Serin Server Manager$/.test(target) ? target : `${target.replace(/[\\/]+$/, '')}${target.includes('\\') ? '\\' : '/'}Serin Server Manager`);
    const ok = await confirmBig({ title: 'Move data folder?', body: `Moves every server, backup and Java download to ${where}. Serin restarts after.`, confirm: 'Move', danger: false });
    if (!ok) return;
    try {
      trackTask(await post('/api/data/move', useDefault ? { useDefault: true } : { target }), {
        doneText: 'Data folder moved',
        onDone: () => { if (window.serin?.relaunch) window.serin.relaunch(); else toast('Restart Serin to finish.', { timeout: 0 }); },
      });
    } catch (e) { fail(e); }
  }
  async function pickTarget() {
    if (window.serin?.pickFolder) { const p = await window.serin.pickFolder(); if (p) move(p); return; }
    const input = h('input', { class: 'in', 'aria-label': 'Folder' });
    const m = modal({ title: 'Move data folder', body: h('div', { class: 'field' }, h('label', {}, 'Folder'), input),
      footer: [h('button', { type: 'button', class: 'btn ghost', onclick: () => m.close() }, 'Cancel'), h('button', { type: 'button', class: 'btn primary', onclick: () => { const v = input.value.trim(); m.close(); if (v) move(v); } }, 'Next')] });
    input.focus();
  }

  async function loadJava() {
    let j;
    try { j = await get('/api/java'); } catch (e) { return fail(e); }
    javaBox.replaceChildren(...(j.installed.length ? j.installed.map((x) => h('div', { class: 'list-row' },
      h('b', { class: 'txt grow' }, `Java ${x.major}`), h('span', { class: 'muted' }, bytes(x.size)),
      twoClick(h('button', { type: 'button', class: 'btn small ghost', html: ic('trash') + 'Remove' }), 'Click again', async () => { try { await api('DELETE', `/api/java/${x.major}`); loadJava(); } catch (e) { fail(e); } }))) : [h('span', { class: 'muted' }, 'None yet.')]));
  }

  el.append(
    h('div', { class: 'sec-title' }, h('h2', {}, 'Settings')),
    h('div', { class: 'col', style: { gap: '16px' } },
      h('section', { class: 'card col', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Data folder'),
        h('div', { class: 'row wrap', style: { gap: '10px' } }, h('span', { class: 'mono txt grow' }, cfg.dataDir),
          h('button', { type: 'button', class: 'btn', html: ic('folder') + 'Open', onclick: () => post('/api/open-data').catch(fail) }),
          cfg.envLocked ? null : h('button', { type: 'button', class: 'btn', html: ic('upload') + 'Move', onclick: pickTarget })),
        cfg.custom && !cfg.envLocked ? h('button', { type: 'button', class: 'btn small ghost', style: { alignSelf: 'flex-start' }, onclick: () => move(null, true) }, 'Move back to default') : null),
      h('section', { class: 'card col', style: { gap: '6px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Java'), javaBox),
      updatesCard(),
      h('section', { class: 'card col', style: { gap: '6px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'About'),
        h('span', { class: 'txt' }, 'Serin Server Manager'),
        h('span', { class: 'muted' }, `${sys.cpus} CPU threads · ${Math.round(sys.totalMem / 1024 ** 3)} GB memory`))));
  loadJava();
  return { el };
}
