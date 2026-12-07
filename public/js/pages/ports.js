// Ports: Minecraft's own port, Simple Voice Chat, and extra ports for other mods.
import { get, post, api, h, toast, fail, copy, emptyState, trackTask, contentKind } from '../core.js';
import { modrinthGlyph } from '../software.js';
import { ic } from '../icons.js';

export const key = 'ports';

export async function mount(ctx) {
  const { id } = ctx;
  let data = await get(`/api/servers/${id}/ports`);
  const server = await get(`/api/servers/${id}`);
  const el = h('div', { class: 'page', style: { maxWidth: '1100px' } });
  const listBox = h('div', { class: 'col', style: { gap: '10px' } });
  const addBox = h('div');
  const custom = () => data.ports.filter((p) => p.kind === 'custom');
  const saveCustom = async (ports) => { try { data = await api('PUT', `/api/servers/${id}/ports`, { ports }); render(); return true; } catch (e) { fail(e); return false; } };

  function portRow(p) {
    const proto = h('span', { class: 'tag', style: { color: p.protocol === 'UDP' ? 'var(--warn)' : 'var(--accent-hi)' } }, p.protocol);
    const right = [];
    if (p.kind === 'voicechat' && p.configured) {
      const inp = h('input', { class: 'in', type: 'number', value: p.port, 'aria-label': 'Voice chat port', style: { width: '110px', height: '34px' } });
      right.push(inp, h('button', { type: 'button', class: 'btn small', onclick: async () => { try { data = await post(`/api/servers/${id}/ports/voicechat`, { port: inp.value }); render(); toast('Saved. Restart to apply.', { kind: 'ok' }); } catch (e) { fail(e); } } }, 'Save'));
    }
    if (p.kind === 'custom') right.push(h('button', { type: 'button', class: 'icon-btn', style: { width: '34px', height: '34px' }, 'aria-label': 'Delete', 'data-tip': 'Delete', html: ic('trash'), onclick: async () => { const before = custom(); if (!(await saveCustom(before.filter((x) => x.id !== p.id)))) return; toast('Port removed', { actions: [{ label: 'Undo', run: () => saveCustom(before) }] }); } }));
    return h('section', { class: 'card sched' },
      h('span', { class: 'em-ic', style: { margin: 0, width: '44px', height: '44px', flex: '0 0 auto' }, html: ic(p.kind === 'minecraft' ? 'cube' : p.kind === 'voicechat' ? 'wifi' : 'plug') }),
      h('div', { class: 'col grow', style: { minWidth: 0, gap: '2px' } },
        h('div', { class: 'row', style: { gap: '10px' } }, h('b', { class: 'mono txt', style: { fontSize: '20px' } }, String(p.port)), proto),
        h('span', { class: 'muted' }, p.name || 'Extra port', p.kind === 'voicechat' && !p.configured ? ' · Settings appear after the first start' : '')),
      h('button', { type: 'button', class: 'btn small ghost', 'data-tip': 'Copy address', html: ic('copy'), onclick: () => copy(`${data.lan}:${p.port}`) }),
      ...right);
  }

  function voiceSetup() {
    const vc = data.ports.find((p) => p.kind === 'voicechat');
    const can = !!contentKind(server.type);
    const port = vc?.port || 24454;
    const setup = async (btn) => {
      btn.disabled = true;
      try {
        trackTask(await post(`/api/servers/${id}/ports/voicechat/setup`), {
          doneText: server.status === 'online' ? 'Voice chat ready. Restart to load it.' : 'Voice chat ready',
          onDone: async () => { data = await get(`/api/servers/${id}/ports`); render(); },
        });
      } catch (e) { fail(e); btn.disabled = false; }
    };
    const title = h('h3', { class: 'card-title row', style: { margin: 0, gap: '8px' } }, modrinthGlyph(18), 'Simple Voice Chat');
    if (!can) return h('section', { class: 'card col', style: { gap: '8px' } }, title, h('span', { class: 'muted' }, 'Needs Fabric, Forge, NeoForge, Paper or Purpur.'));
    const steps = h('ol', { class: 'steps-list' },
      h('li', { class: vc ? 'done' : '' }, vc ? 'Voice chat is installed.' : 'Click Set up voice chat.'),
      h('li', {}, 'Restart the server.'),
      h('li', {}, 'Open ', h('b', { class: 'txt' }, `UDP ${port}`), ': forward it to ', h('span', { class: 'mono txt' }, data.lan), ', or add a UDP tunnel in playit.gg.'),
      h('li', {}, 'Each player installs Simple Voice Chat.'));
    const kids = [title, steps];
    if (!vc || !vc.configured) {
      const btn = h('button', { type: 'button', class: 'btn primary', style: { alignSelf: 'flex-start' }, html: ic('wifi') + 'Set up voice chat' });
      btn.addEventListener('click', () => setup(btn));
      kids.push(btn);
    } else {
      const host = h('input', { class: 'in grow', value: vc.voiceHost || '', 'aria-label': 'Voice host' });
      kids.push(h('div', { class: 'row', style: { gap: '8px' } }, h('label', { class: 'txt', style: { fontWeight: 600, whiteSpace: 'nowrap' } }, 'playit.gg address'), host,
        h('button', { type: 'button', class: 'btn', onclick: async () => { try { data = await post(`/api/servers/${id}/ports/voicechat`, { voiceHost: host.value }); render(); toast('Saved. Restart to apply.', { kind: 'ok' }); } catch (e) { fail(e); } } }, 'Save')),
        h('span', { class: 'muted', style: { fontSize: '13px' } }, 'Empty for port forwarding.'));
    }
    return h('section', { class: 'card col', style: { gap: '10px' } }, ...kids);
  }

  function openAdd() {
    const port = h('input', { class: 'in', type: 'number', min: 1, max: 65535, 'aria-label': 'Port', style: { width: '120px' } });
    const proto = h('select', { class: 'in', 'aria-label': 'Protocol' }, ['TCP', 'UDP', 'TCP + UDP'].map((p) => h('option', { value: p }, p)));
    const name = h('input', { class: 'in grow', 'aria-label': 'Name', maxlength: 60 });
    addBox.replaceChildren(h('section', { class: 'card row wrap', style: { gap: '10px' } },
      h('div', { class: 'field' }, h('label', {}, 'Port'), port), h('div', { class: 'field' }, h('label', {}, 'Protocol'), proto), h('div', { class: 'field grow' }, h('label', {}, 'Name'), name),
      h('div', { class: 'row', style: { gap: '8px', alignSelf: 'flex-end' } }, h('button', { type: 'button', class: 'btn ghost', onclick: () => addBox.replaceChildren() }, 'Cancel'),
        h('button', { type: 'button', class: 'btn primary', onclick: async () => { if (await saveCustom([...custom(), { port: port.value, protocol: proto.value, name: name.value }])) addBox.replaceChildren(); } }, 'Add'))));
    port.focus();
  }

  function render() {
    listBox.replaceChildren(...data.ports.map(portRow));
    el.replaceChildren(
      h('div', { class: 'sec-title' }, h('h2', {}, 'Ports'), h('button', { type: 'button', class: 'btn primary', html: ic('plus') + 'Add port', onclick: openAdd })),
      h('div', { class: 'col', style: { gap: '16px' } }, addBox, listBox, voiceSetup()));
  }
  render();
  return { el };
}
