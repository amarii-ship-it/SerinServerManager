// Connect: the addresses players use, and how friends outside your home can join.
import { get, post, api, h, copy, switchEl, fail, toast } from '../core.js';
import { ic } from '../icons.js';

export const key = 'connect';

export async function mount(ctx) {
  const { id } = ctx;
  const c = await get(`/api/servers/${id}/connect`);
  const addr = (label, value, note, icoName) => h('section', { class: 'card addr-card', style: { flex: '1 1 280px' } },
    h('div', { class: 'row', style: { gap: '12px' } }, h('span', { class: 'ic', html: ic(icoName) }), h('span', { class: 'txt grow', style: { fontWeight: 700 } }, label), note ? h('span', { class: 'muted', style: { fontSize: '13px' } }, note) : null),
    h('div', { class: 'row', style: { gap: '10px' } }, h('span', { class: 'big' }, value), h('button', { type: 'button', class: 'btn small', 'data-tip': 'Copy', 'aria-label': 'Copy', html: ic('copy'), onclick: () => copy(value) })),
  );
  const port = c.port === 25565 ? '' : `:${c.port}`;
  // Protection: free options only. Real DDoS filtering for a home connection comes from a tunnel like playit.gg.
  let props = await get(`/api/servers/${id}/properties`);
  const setProp = async (k, on) => { try { props = await api('PUT', `/api/servers/${id}/properties`, { [k]: on ? 'true' : 'false' }); if (k === 'white-list') await post(`/api/servers/${id}/players/whitelist`, { on }); toast('Saved', { kind: 'ok', timeout: 1500 }); } catch (e) { fail(e); } };
  const prow = (label, k, def) => h('div', { class: 'row between', style: { padding: '8px 0', borderBottom: '1px solid var(--line2)' } }, h('span', { class: 'txt', style: { fontWeight: 600 } }, label), switchEl((props[k] ?? def) === 'true', (on) => setProp(k, on), label));
  const protection = h('section', { class: 'card col', style: { gap: '10px' } },
    h('div', { class: 'row', style: { gap: '12px' } }, h('span', { class: 'em-ic', style: { margin: 0, width: '40px', height: '40px' }, html: ic('shield') }), h('h3', { class: 'card-title', style: { margin: 0 } }, 'Protection')),
    h('span', { class: 'txt' }, 'Use playit.gg instead of port forwarding. It hides your home IP and filters attacks for free.'),
    h('span', { class: 'muted', style: { fontSize: '13px' } }, 'Port forwarding shows your home IP to every player.'),
    h('div', {}, prow('Whitelist', 'white-list', 'false'), prow('Online mode', 'online-mode', 'true')));
  const el = h('div', { class: 'page centered' },
    h('div', { class: 'sec-title' }, h('h2', {}, 'Connect')),
    h('div', { class: 'cols' },
      addr('This PC', `localhost${port}`, 'Only you', 'monitor'),
      addr('Local address', `${c.lan}${port}`, 'Same Wi-Fi', 'wifi'),
      addr('Public address', c.publicIp ? `${c.publicIp}${port}` : 'Offline', 'Needs a setup below', 'globe')),
    h('div', { class: 'cols' },
      h('section', { class: 'card col', style: { flex: '1 1 380px', gap: '10px' } },
        h('h3', { class: 'card-title' }, 'Option 1: playit.gg'),
        h('span', { class: 'muted' }, 'Free. No router changes.'),
        h('ol', { class: 'steps-list' },
          h('li', {}, 'Download playit from ', h('a', { href: 'https://playit.gg/download', target: '_blank', rel: 'noopener' }, 'playit.gg'), ' and run it.'),
          h('li', {}, 'Sign in and add a tunnel: Minecraft Java.'),
          h('li', {}, `Set the local port to ${c.port}.`),
          h('li', {}, 'Share the address it shows.'))),
      h('section', { class: 'card col', style: { flex: '1 1 380px', gap: '10px' } },
        h('h3', { class: 'card-title' }, 'Option 2: Port forwarding'),
        h('span', { class: 'muted' }, 'Needs router access.'),
        h('ol', { class: 'steps-list' },
          h('li', {}, 'Open your router page. Usually ', h('span', { class: 'mono txt' }, '192.168.1.1'), ' or ', h('span', { class: 'mono txt' }, '192.168.0.1'), '.'),
          h('li', {}, 'Find Port Forwarding.'),
          h('li', {}, `Forward TCP port ${c.port} to `, h('span', { class: 'mono txt' }, c.lan), '.'),
          h('li', {}, 'Allow Java through Windows Firewall when asked.'),
          h('li', {}, 'Share the internet address above.')))),
    protection,
    h('section', { class: 'card col', style: { gap: '8px' } },
      h('h3', { class: 'card-title' }, 'Your own domain'),
      h('div', { class: 'mono txt' }, `A record → ${c.publicIp || 'your internet address'}`),
      c.port !== 25565 ? h('div', { class: 'mono txt' }, `SRV _minecraft._tcp → port ${c.port}`) : null));
  return { el };
}
