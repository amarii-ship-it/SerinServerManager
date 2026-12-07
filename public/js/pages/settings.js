// App settings.
import { get, post, h, fail } from '../core.js';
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
    s.onUpdate((u) => s.updateState().then(show));
    btn.addEventListener('click', async () => { btn.disabled = true; show(await s.checkUpdate()); btn.disabled = false; });
  }
  return h('section', { class: 'card col', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Updates'), line, h('div', { class: 'row', style: { gap: '8px' } }, btn, restart));
}

export async function mount() {
  const sys = await get('/api/system');
  const el = h('div', { class: 'page', style: { maxWidth: '900px' } },
    h('div', { class: 'sec-title' }, h('h2', {}, 'Settings')),
    h('section', { class: 'card col', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Data folder'),
      h('div', { class: 'row wrap', style: { gap: '10px' } }, h('span', { class: 'mono txt grow' }, sys.dataDir), h('button', { type: 'button', class: 'btn', html: ic('folder') + 'Open', onclick: () => post('/api/open-data').catch(fail) })),
      h('span', { class: 'muted', style: { fontSize: '13px' } }, 'Servers, backups and Java live here.')),
    h('section', { class: 'card col', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Java'),
      h('span', { class: 'txt' }, sys.java.length ? sys.java.map((j) => `Java ${j}`).join(', ') : 'None downloaded yet.'),
      h('span', { class: 'muted', style: { fontSize: '13px' } }, 'Downloaded automatically when a server needs it.')),
    updatesCard(),
    h('section', { class: 'card col', style: { gap: '6px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'About'),
      h('span', { class: 'txt' }, 'Serin Server Manager'),
      h('span', { class: 'muted' }, `${sys.cpus} CPU threads · ${Math.round(sys.totalMem / 1024 ** 3)} GB memory`)));
  return { el };
}
