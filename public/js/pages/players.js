// Players: online now, whitelist, operators and bans.
import { get, post, h, switchEl, duration, head, menu, fail } from '../core.js';
import { ic } from '../icons.js';

export const key = 'players';

export async function mount(ctx) {
  const { id } = ctx;
  let d = await get(`/api/servers/${id}`);
  let lists = await get(`/api/servers/${id}/players`);
  const el = h('div', { class: 'page centered' });
  const act = (action, name) => post(`/api/servers/${id}/players`, { action, name }).then((l) => { lists = l; render(); }).catch(fail);

  function adder(action, label) {
    const input = h('input', { class: 'in grow', 'aria-label': label, autocomplete: 'off' });
    const go = () => { const n = input.value.trim(); if (n) { act(action, n); input.value = ''; } };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    return h('div', { class: 'row', style: { gap: '8px', marginBottom: '6px' } }, input, h('button', { type: 'button', class: 'btn', html: ic('plus') + label, onclick: go }));
  }
  function list(people, removeAction, removeLabel, extra) {
    if (!people.length) return h('div', { class: 'muted', style: { padding: '10px 4px' } }, 'Nobody yet.');
    return h('div', {}, people.map((p) => h('div', { class: 'list-row' }, head(p.name, { large: true, uuid: p.uuid }), h('b', { class: 'txt grow' }, p.name), extra?.(p), h('button', { type: 'button', class: 'btn small', onclick: () => act(removeAction, p.name) }, removeLabel))));
  }
  function render() {
    const ops = new Set(lists.ops.map((o) => o.name.toLowerCase()));
    const online = d.players.map((p) => {
      const r = h('div', { class: 'list-row' }, head(p.name, { large: true }), h('b', { class: 'txt grow' }, p.name), ops.has(p.name.toLowerCase()) ? h('span', { class: 'tag op' }, 'OP') : null, h('span', { class: 'muted' }, duration(Date.now() - p.joinedAt)),
        h('button', { type: 'button', class: 'icon-btn', style: { width: '32px', height: '32px' }, 'aria-label': 'More', html: ic('dots'), onclick: (e) => { const b = e.currentTarget.getBoundingClientRect(); open(b.left, b.bottom, p.name); } }));
      r.addEventListener('contextmenu', (e) => { e.preventDefault(); open(e.clientX, e.clientY, p.name); });
      return r;
    });
    function open(x, y, name) {
      const isOp = ops.has(name.toLowerCase());
      menu(x, y, [{ label: isOp ? 'Remove OP' : 'Make OP', run: () => act(isOp ? 'deop' : 'op', name) }, { label: 'Add to whitelist', run: () => act('whitelist-add', name) }, '-', { label: 'Kick', red: true, run: () => act('kick', name) }, { label: 'Ban', red: true, run: () => act('ban', name) }]);
    }
    el.replaceChildren(
      h('div', { class: 'sec-title' }, h('h2', {}, 'Players')),
      h('section', { class: 'card' }, h('h3', { class: 'card-title' }, `Online (${d.players.length})`), online.length ? online : h('div', { class: 'muted', style: { padding: '6px 4px' } }, d.status === 'online' ? 'Nobody online.' : 'Server is offline.')),
      h('div', { class: 'cols' },
        h('section', { class: 'card', style: { flex: '1 1 360px' } }, h('div', { class: 'row between', style: { marginBottom: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Whitelist'), h('label', { class: 'row', style: { gap: '8px', fontWeight: 600 } }, lists.whitelistOn ? 'On' : 'Off', switchEl(lists.whitelistOn, (on) => post(`/api/servers/${id}/players/whitelist`, { on }).then((l) => { lists = l; render(); }).catch(fail), 'Whitelist'))),
          adder('whitelist-add', 'Add'), list(lists.whitelist, 'whitelist-remove', 'Remove')),
        h('section', { class: 'card', style: { flex: '1 1 360px' } }, h('h3', { class: 'card-title' }, 'Operators'), adder('op', 'Add'), list(lists.ops, 'deop', 'Remove', (p) => h('span', { class: 'tag' }, `Level ${p.level ?? 4}`))),
        h('section', { class: 'card', style: { flex: '1 1 360px' } }, h('h3', { class: 'card-title' }, 'Banned'), adder('ban', 'Ban'), list(lists.bans, 'pardon', 'Unban', (p) => (p.reason ? h('span', { class: 'muted', style: { fontSize: '12px' } }, p.reason) : null)))));
  }
  render();
  return {
    el,
    onEvent(ev) {
      if (ev.serverId !== id) return;
      if (ev.type === 'players') { d.players = ev.players; get(`/api/servers/${id}/players`).then((l) => { lists = l; render(); }).catch(() => render()); }
      if (ev.type === 'status') { d.status = ev.status; render(); }
    },
  };
}
