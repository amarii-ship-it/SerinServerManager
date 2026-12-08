// Connect: the addresses players use, and how friends outside your home can join.
import { get, post, api, h, copy, switchEl, fail, toast } from '../core.js';
import { ic } from '../icons.js';

export const key = 'connect';

// Share with friends anywhere: playit.gg, built in. Link once, then one click per server.
function shareCard(id) {
  if (!/win/i.test(navigator.platform)) return null;
  const card = h('section', { class: 'card col', style: { gap: '10px', borderColor: 'var(--accent)' } });
  let timer = null;
  const draw = async () => {
    clearTimeout(timer);
    if (!card.isConnected && card.dataset.drawn) return;
    card.dataset.drawn = '1';
    let st;
    try { st = await get(`/api/playit?server=${encodeURIComponent(id)}`); } catch (e) { return card.replaceChildren(h('span', { class: 'muted' }, e.message)); }
    if (!st.supported) return card.remove();
    const title = h('div', { class: 'row between wrap', style: { gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Share with friends'), h('span', { class: 'muted' }, 'via playit.gg'));
    const act = (label, fn, cls = 'btn primary') => { const b = h('button', { type: 'button', class: cls }, label); b.addEventListener('click', async () => { b.disabled = true; try { await fn(); } catch (e) { fail(e); } draw(); }); return b; };
    if (!st.linked) {
      if (st.linking) {
        card.replaceChildren(title, h('span', { class: 'txt' }, 'Approve Serin on the playit.gg page that opened.'),
          h('div', { class: 'row', style: { gap: '8px' } }, h('a', { class: 'btn', href: st.linking.url, target: '_blank', rel: 'noopener' }, 'Open the page again'), act('Cancel', () => api('DELETE', '/api/playit/link'), 'btn ghost')));
        timer = setTimeout(draw, 3000);
      } else {
        card.replaceChildren(title, h('span', { class: 'txt' }, 'Lets friends join from anywhere. Free, no router setup, hides your home IP.'),
          st.error ? h('span', { style: { color: 'var(--err)' } }, st.error) : null,
          act('Link playit.gg', async () => { const r = await post('/api/playit/link'); window.open(r.url, '_blank'); }));
      }
      return;
    }
    if (!st.tunnel) {
      card.replaceChildren(title, act('Share this server', () => post(`/api/servers/${id}/share`)));
      return;
    }
    if (st.tunnel.pending || !st.tunnel.address) {
      card.replaceChildren(title, h('span', { class: 'txt' }, 'Getting an address from playit.gg…'));
      timer = setTimeout(draw, 3000);
      return;
    }
    card.replaceChildren(title,
      h('div', { class: 'row wrap', style: { gap: '10px' } }, h('span', { class: 'big mono', style: { font: '700 22px var(--mono)', color: 'var(--text)' } }, st.tunnel.address),
        h('button', { type: 'button', class: 'btn', html: ic('copy') + 'Copy', onclick: () => { copy(st.tunnel.address); toast('Copied', { kind: 'ok', timeout: 1500 }); } })),
      h('span', { class: 'muted' }, st.agentRunning ? 'Friends join with this address. Keep Serin open.' : 'Starting the playit connection…'),
      h('div', { class: 'row', style: { gap: '8px' } }, act('Stop sharing', () => api('DELETE', `/api/servers/${id}/share`), 'btn ghost')));
    if (!st.agentRunning) timer = setTimeout(draw, 4000);
  };
  draw();
  return card;
}

// Windows Firewall: one button that lets friends reach Serin's Java (and wake on join).
function firewallCard() {
  if (!/win/i.test(navigator.platform)) return null;
  const card = h('section', { class: 'card row between wrap', style: { gap: '12px' } });
  const draw = async () => {
    let st;
    try { st = await get('/api/firewall'); } catch { return card.remove(); }
    if (!st.supported) return card.remove();
    const btn = h('button', { type: 'button', class: st.allAllowed ? 'btn' : 'btn primary', html: ic('shield') + (st.allAllowed ? 'Allow again' : 'Allow through firewall') });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try { await post('/api/firewall/allow'); toast('Friends can reach your server now', { kind: 'ok' }); } catch (e) { fail(e); }
      draw();
    });
    card.replaceChildren(
      h('div', { class: 'col', style: { gap: '2px' } }, h('b', { class: 'txt' }, 'Windows Firewall'),
        h('span', { class: st.allAllowed ? 'muted' : 'txt', style: st.allAllowed ? null : { color: 'var(--warn)' } }, st.allAllowed ? 'Allowed' : 'Friends may be blocked')),
      btn);
  };
  draw();
  return card;
}

export async function mount(ctx) {
  const { id } = ctx;
  const c = await get(`/api/servers/${id}/connect`);
  const addr = (label, value, note, icoName) => h('section', { class: 'card addr-card', style: { flex: '1 1 280px' } },
    h('div', { class: 'row', style: { gap: '12px' } }, h('span', { class: 'ic', html: ic(icoName) }), h('span', { class: 'txt grow', style: { fontWeight: 700 } }, label), note ? h('span', { class: 'muted', style: { fontSize: '13px' } }, note) : null),
    h('div', { class: 'row', style: { gap: '10px' } }, h('span', { class: 'big' }, value), value === 'Not found' ? null : h('button', { type: 'button', class: 'btn small', 'data-tip': 'Copy', 'aria-label': 'Copy', html: ic('copy'), onclick: () => copy(value) })),
  );
  const port = c.port === 25565 ? '' : `:${c.port}`;
  // Protection: free options only. Real DDoS filtering for a home connection comes from a tunnel like playit.gg.
  let props = await get(`/api/servers/${id}/properties`);
  const setProp = async (k, on) => { try { props = await api('PUT', `/api/servers/${id}/properties`, { [k]: on ? 'true' : 'false' }); if (k === 'white-list') await post(`/api/servers/${id}/players/whitelist`, { on }); toast('Saved', { kind: 'ok', timeout: 1500 }); } catch (e) { fail(e); } };
  const prow = (label, k, def) => h('div', { class: 'row between', style: { padding: '8px 0', borderBottom: '1px solid var(--line2)' } }, h('span', { class: 'txt', style: { fontWeight: 600 } }, label), switchEl((props[k] ?? def) === 'true', (on) => setProp(k, on), label));
  const protection = h('section', { class: 'card col', style: { gap: '10px' } },
    h('div', { class: 'row', style: { gap: '12px' } }, h('span', { class: 'em-ic', style: { margin: 0, width: '40px', height: '40px' }, html: ic('shield') }), h('h3', { class: 'card-title', style: { margin: 0 } }, 'Protection')),
    h('span', { class: 'txt' }, 'Use playit.gg instead of port forwarding. It hides your home IP.'),
    h('span', { class: 'muted', style: { fontSize: '13px' } }, 'Port forwarding shows players your IP.'),
    h('div', {}, prow('Whitelist', 'white-list', 'false'), prow('Online mode', 'online-mode', 'true')));
  const el = h('div', { class: 'page' },
    h('div', { class: 'sec-title' }, h('h2', {}, 'Connect')),
    shareCard(ctx.id),
    firewallCard(),
    h('div', { class: 'cols' },
      addr('This PC', `localhost${port}`, 'Only you', 'monitor'),
      addr('Local address', `${c.lan}${port}`, 'Same Wi-Fi', 'wifi'),
      addr('Public address', c.publicIp ? `${c.publicIp}${port}` : 'Not found', 'Needs a setup below', 'globe')),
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
          h('li', {}, 'Share the public address above.')))),
    protection,
    h('section', { class: 'card col', style: { gap: '8px' } },
      h('h3', { class: 'card-title' }, 'Your own domain'),
      h('div', { class: 'mono txt' }, `A record → ${c.publicIp || 'your public address'}`),
      c.port !== 25565 ? h('div', { class: 'mono txt' }, `SRV _minecraft._tcp → port ${c.port}`) : null));
  return { el };
}
