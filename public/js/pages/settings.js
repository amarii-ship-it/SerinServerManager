// App settings: data folder, Java runtimes, updates.
import { get, post, api, h, fail, toast, trackTask, confirmBig, twoClick, bytes, modal, switchEl } from '../core.js';
import { modrinthGlyph } from '../software.js';
import { loadFavs } from '../favorites.js';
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

function modrinthCard() {
  const card = h('section', { class: 'card col', style: { gap: '10px' } });
  const title = h('h3', { class: 'card-title row', style: { margin: 0, gap: '8px' } }, modrinthGlyph(20), 'Modrinth account');
  async function draw(acc) {
    if (!acc) { try { acc = await get('/api/modrinth/account'); } catch (e) { acc = { connected: false }; } }
    if (!acc.connected) {
      const tok = h('input', { class: 'in grow', type: 'password', 'aria-label': 'Modrinth token', autocomplete: 'off' });
      const go = h('button', { type: 'button', class: 'btn primary' }, 'Connect');
      const connect = async () => {
        go.disabled = true;
        try { const a = await post('/api/modrinth/account', { token: tok.value }); await post('/api/modrinth/account/import'); loadFavs(true); draw(a); toast(`Connected as ${a.user.username}`, { kind: 'ok', timeout: 2500 }); }
        catch (e) { fail(e); go.disabled = false; }
      };
      go.addEventListener('click', connect);
      tok.addEventListener('keydown', (e) => { if (e.key === 'Enter') connect(); });
      card.replaceChildren(title,
        h('div', { class: 'field' }, h('label', {}, 'Personal access token'), h('div', { class: 'row', style: { gap: '8px' } }, tok, go),
          h('div', { class: 'hint' }, 'Scopes: user data and collections, read and write. ', h('a', { href: 'https://modrinth.com/settings/pats', target: '_blank', rel: 'noopener' }, 'Make a token'))));
      return;
    }
    const target = h('select', { class: 'in', 'aria-label': 'Save favorites to' },
      h('option', { value: 'follows' }, 'Followed projects'),
      acc.collections.map((c) => h('option', { value: c.id }, `${c.name} · ${c.count}`)));
    target.value = acc.target;
    target.addEventListener('change', async () => { try { await api('PATCH', '/api/modrinth/account', { target: target.value }); } catch (e) { fail(e); } });
    const pull = h('button', { type: 'button', class: 'btn', html: ic('download') + 'Import from Modrinth' });
    pull.addEventListener('click', async () => {
      pull.disabled = true;
      try { const r = await post('/api/modrinth/account/import'); loadFavs(true); toast(r.added ? `Added ${r.added} favorites` : 'Nothing new', { kind: 'ok', timeout: 2500 }); } catch (e) { fail(e); }
      pull.disabled = false;
    });
    card.replaceChildren(title,
      h('div', { class: 'row', style: { gap: '10px' } },
        acc.user.avatar ? h('img', { src: acc.user.avatar, alt: '', style: { width: '32px', height: '32px', borderRadius: '50%' } }) : null,
        h('b', { class: 'txt grow' }, acc.user.username),
        h('button', { type: 'button', class: 'btn small ghost', onclick: async () => { try { draw(await api('DELETE', '/api/modrinth/account')); } catch (e) { fail(e); } } }, 'Disconnect')),
      h('div', { class: 'row wrap', style: { gap: '10px', alignItems: 'flex-end' } },
        h('div', { class: 'field' }, h('label', {}, 'Save favorites to'), target),
        h('label', { class: 'row', style: { gap: '8px', fontWeight: 600, height: '40px' } }, switchEl(acc.sync, async (on) => { try { await api('PATCH', '/api/modrinth/account', { sync: on }); } catch (e) { fail(e); } }, 'Sync favorites'), 'Sync favorites'),
        pull));
  }
  draw();
  return card;
}

export async function mount() {
  const [sys, cfg] = await Promise.all([get('/api/system'), get('/api/settings')]);
  const el = h('div', { class: 'page', style: { maxWidth: '900px' } });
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
      modrinthCard(),
      window.serin?.appSettings ? (() => {
        const card = h('section', { class: 'card col', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Startup'));
        window.serin.appSettings().then((st) => card.append(
          h('div', { class: 'row between' }, h('span', { class: 'txt', style: { fontWeight: 600 } }, 'Open when Windows starts'), switchEl(st.openAtLogin, (on) => window.serin.appSettings({ openAtLogin: on }), 'Open when Windows starts')),
          h('div', { class: 'row between' }, h('span', { class: 'txt', style: { fontWeight: 600 } }, 'Keep PC awake'), switchEl(st.keepAwake, (on) => window.serin.appSettings({ keepAwake: on }), 'Keep PC awake'))));
        return card;
      })() : null,
      updatesCard(),
      h('section', { class: 'card col', style: { gap: '6px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'About'),
        h('span', { class: 'txt' }, 'Serin Server Manager'),
        h('span', { class: 'muted' }, `${sys.cpus} CPU threads · ${Math.round(sys.totalMem / 1024 ** 3)} GB memory`))));
  loadJava();
  return { el };
}
