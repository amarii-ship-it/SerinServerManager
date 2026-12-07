// App settings.
import { get, post, h, fail } from '../core.js';
import { ic } from '../icons.js';

export const key = 'settings';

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
    h('section', { class: 'card col', style: { gap: '6px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'About'),
      h('span', { class: 'txt' }, 'Serin Server Manager 0.1.0'),
      h('span', { class: 'muted' }, `${sys.cpus} CPU threads · ${Math.round(sys.totalMem / 1024 ** 3)} GB memory`)));
  return { el };
}
