// Connect: the addresses players use, and how friends outside your home can join.
import { get, h, copy } from '../core.js';
import { ic } from '../icons.js';

export const key = 'connect';

export async function mount(ctx) {
  const { id } = ctx;
  const c = await get(`/api/servers/${id}/connect`);
  const addr = (label, value, note, icoName) => h('section', { class: 'card addr-card', style: { flex: '1 1 280px' } },
    h('div', { class: 'row', style: { gap: '12px' } }, h('span', { class: 'ic', html: ic(icoName) }), h('span', { class: 'muted', style: { fontWeight: 600 } }, label)),
    h('div', { class: 'row', style: { gap: '10px' } }, h('span', { class: 'big' }, value), h('button', { type: 'button', class: 'btn small', 'data-tip': 'Copy', 'aria-label': 'Copy', html: ic('copy'), onclick: () => copy(value) })),
    note ? h('span', { class: 'muted', style: { fontSize: '13px' } }, note) : null);
  const port = c.port === 25565 ? '' : `:${c.port}`;
  const el = h('div', { class: 'page' },
    h('div', { class: 'sec-title' }, h('h2', {}, 'Connect')),
    h('div', { class: 'cols' },
      addr('This PC', `localhost${port}`, null, 'monitor'),
      addr('Same Wi-Fi', `${c.lan}${port}`, null, 'wifi'),
      addr('Over the internet', c.publicIp ? `${c.publicIp}${port}` : 'Offline', 'Works after one of the setups below.', 'globe')),
    h('div', { class: 'cols' },
      h('section', { class: 'card col', style: { flex: '1 1 380px', gap: '10px' } },
        h('h3', { class: 'card-title' }, 'Option 1: playit.gg'),
        h('span', { class: 'muted' }, 'Free. No router changes. Friends get an address like name.joinmc.link.'),
        h('ol', { class: 'steps-list' },
          h('li', {}, 'Download playit from ', h('a', { href: 'https://playit.gg/download', target: '_blank', rel: 'noopener' }, 'playit.gg'), ' and run it.'),
          h('li', {}, 'Sign in and add a tunnel: Minecraft Java.'),
          h('li', {}, `Set the local port to ${c.port}.`),
          h('li', {}, 'Share the address it shows.'))),
      h('section', { class: 'card col', style: { flex: '1 1 380px', gap: '10px' } },
        h('h3', { class: 'card-title' }, 'Option 2: Port forwarding'),
        h('span', { class: 'muted' }, 'Uses your own internet address. Needs router access.'),
        h('ol', { class: 'steps-list' },
          h('li', {}, 'Open your router page. Usually ', h('span', { class: 'mono txt' }, '192.168.1.1'), ' or ', h('span', { class: 'mono txt' }, '192.168.0.1'), '.'),
          h('li', {}, 'Find Port Forwarding. Sometimes under Advanced or NAT.'),
          h('li', {}, `Forward TCP port ${c.port} to `, h('span', { class: 'mono txt' }, c.lan), '.'),
          h('li', {}, 'Allow Java through Windows Firewall when asked.'),
          h('li', {}, 'Share the internet address above.')))),
    h('section', { class: 'card col', style: { gap: '8px' } },
      h('h3', { class: 'card-title' }, 'Your own domain'),
      h('span', { class: 'muted' }, `With a domain you own, add an A record pointing to ${c.publicIp || 'your internet address'}. For a port other than 25565, add an SRV record _minecraft._tcp with port ${c.port}.`)));
  return { el };
}
