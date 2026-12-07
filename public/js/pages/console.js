// Console page: header, live console, problems, players, performance, then Config below it.
import { store, forceStop, makeTestCopy, get, post, api, h, icon, unsavedNotice, setLeaveGuard, switchEl, duration, when, plural, head, menu, toast, fail, copy, trackTask, pickFile, confirmBig, contentKind, TYPE_LABEL } from '../core.js';
import { ic, raw } from '../icons.js';
import { softwareTile, softwareGlyph } from '../software.js';
import { startServer } from '../startcheck.js';
import { setBanner, BANNERS } from '../app.js';

export const key = 'console';
const MAX_LINES = 1500;

export async function mount(ctx) {
  const { id, go, updateCounts, renderNav, refreshState } = ctx;
  let d = await get(`/api/servers/${id}`);
  let props = await get(`/api/servers/${id}/properties`);
  let lists = await get(`/api/servers/${id}/players`).catch(() => ({ ops: [], whitelist: [], whitelistOn: false }));
  const kind = contentKind(d.type);
  let modCount = null;
  let updates = updateCounts.get(id) ?? null;
  const timers = [];

  // ---------- header ----------
  const iconBtn = h('button', { type: 'button', class: 'big-icon', 'data-tip': 'Change icon', 'aria-label': 'Change icon', onclick: changeIcon });
  const title = h('h1', {});
  title.addEventListener('dblclick', renameInline);
  const chip = h('span', { class: 'chip' });
  const meta = h('div', { class: 'meta' });
  const bStart = h('button', { type: 'button', class: 'btn big start', html: ic('play') + 'Start', onclick: () => startServer(id, { onFindMod: (q) => go(`#/s/${id}/browse/${kind || 'datapacks'}/q:${encodeURIComponent(q)}`) }) });
  const bRestart = h('button', { type: 'button', class: 'btn big', html: ic('restart') + 'Restart', onclick: () => post(`/api/servers/${id}/restart`).catch(fail) });
  const bStop = h('button', { type: 'button', class: 'btn big stop', html: ic('stop') + 'Stop', onclick: () => (d.status === 'stopping' ? forceStop(id) : post(`/api/servers/${id}/stop`).catch(fail)) });
  const addrBtn = h('button', { type: 'button', class: 'btn small quiet addr', 'data-tip': 'Copy address', onclick: () => copy(d.address) });
  const hero = h('section', { class: 'card hero', id: 'console' },
    h('div', { class: 'left' }, iconBtn, h('div', { class: 'col', style: { gap: '6px', minWidth: 0 } }, h('div', { class: 'row wrap', style: { gap: '10px' } }, title, chip), meta)),
    h('div', { class: 'right' },
      h('div', { class: 'power' }, bStart, bRestart, bStop),
      h('div', { class: 'mini' },
        h('button', { type: 'button', class: 'btn small quiet', style: { width: '30px', padding: 0 }, 'data-tip': 'Open folder', 'aria-label': 'Open folder', html: ic('folder'), onclick: () => post(`/api/servers/${id}/open`, { path: '' }).catch(fail) }),
        h('button', { type: 'button', class: 'btn small quiet', html: ic('copy') + 'Test copy', 'data-tip': 'A copy to try changes on', onclick: () => makeTestCopy(id, go, refreshState) }),
        h('button', { type: 'button', class: 'btn small quiet', html: ic('backup') + 'Create backup', onclick: async () => { try { trackTask(await post(`/api/servers/${id}/backups`), { doneText: 'Backup created' }); } catch (e) { fail(e); } } }),
        addrBtn)));

  // Right-click the header to pick its banner art.
  hero.addEventListener('contextmenu', (e) => {
    if (e.target.closest('button,input,a')) return;
    e.preventDefault();
    const pick = (banner) => async () => { try { d = { ...d, ...(await api('PATCH', `/api/servers/${id}`, { banner })) }; setBanner(banner); const s = store.servers.find((x) => x.id === id); if (s) s.banner = banner; } catch (err) { fail(err); } };
    menu(e.clientX, e.clientY, [{ label: 'Banner', header: true }, { label: 'Random', icon: !BANNERS[d.banner] ? 'check' : null, run: pick('random') },
      ...Object.entries(BANNERS).map(([k, label]) => ({ label, icon: d.banner === k ? 'check' : null, run: pick(k) }))]);
  });

  function renderHeader() {
    iconBtn.innerHTML = '';
    if (d.hasIcon) iconBtn.append(h('img', { src: `/api/servers/${id}/icon?v=${Date.now()}`, alt: '' }));
    else { iconBtn.style.background = 'transparent'; iconBtn.append(softwareTile(d.type, 68)); }
    iconBtn.append(h('span', { class: 'pen', html: `<svg viewBox="0 0 24 24">${raw.pencil}</svg>` }));
    title.textContent = d.name;
    const st = d.status;
    const label = { online: 'Online', offline: 'Offline', starting: 'Starting', stopping: 'Stopping', crashed: 'Crashed' }[st] || st;
    chip.className = `chip ${st}`;
    chip.replaceChildren(h('span', { class: 'dot' }), st === 'online' && d.startedAt ? `${label} · ${duration(Date.now() - d.startedAt)}` : label);
    meta.replaceChildren(softwareGlyph(d.type, 15), ...[`${TYPE_LABEL[d.type]}${d.loader && d.type !== 'paper' && d.type !== 'purpur' ? ' ' + d.loader : ''}`, `Minecraft ${d.mc}`, modCount != null && kind ? plural(modCount, kind === 'plugins' ? 'plugin' : 'mod') : null].filter(Boolean).flatMap((t, i) => (i ? [h('span', { class: 's' }, '•'), h('span', {}, t)] : [h('span', {}, t)])));
    const live = st === 'online' || st === 'starting';
    bStart.disabled = live || st === 'stopping';
    bRestart.disabled = !live;
    bStop.disabled = !(live || st === 'stopping');
    bStop.innerHTML = ic('stop') + (st === 'stopping' ? 'Force stop' : 'Stop');
    addrBtn.innerHTML = `${d.address}<span class="cp">${ic('copy')}</span>`;
  }

  async function changeIcon() {
    const f = await pickFile('image/*');
    if (!f) return;
    try {
      const img = await createImageBitmap(f);
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const g = c.getContext('2d');
      const s = Math.min(img.width, img.height);
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 64, 64);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      await api('POST', `/api/servers/${id}/icon`, blob);
      d.hasIcon = true; renderHeader(); renderMotdPreview();
      const s2 = store.servers.find((x) => x.id === id); if (s2) { s2.hasIcon = true; s2.iconV = Date.now(); renderNav(); }
    } catch (e) { fail(e); }
  }

  function renameInline() {
    const input = h('input', { class: 'in', value: d.name, style: { font: '800 24px var(--head)', height: '40px', width: '360px' } });
    let finished = false;
    const done = async (save) => {
      if (finished) return; finished = true; // blur fires after Enter/Escape too
      const name = input.value.trim();
      input.replaceWith(title);
      if (save && name && name !== d.name) {
        try { d = { ...d, ...(await api('PATCH', `/api/servers/${id}`, { name })) }; renderHeader(); refreshState(); } catch (e) { fail(e); }
      }
    };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
    input.addEventListener('blur', () => done(true));
    title.replaceWith(input);
    input.focus(); input.select();
  }

  // ---------- console ----------
  const out = h('div', { class: 'out', role: 'log', 'aria-live': 'off' });
  const cmd = h('input', { id: 'cmd', type: 'text', autocomplete: 'off', spellcheck: 'false' });
  const history = JSON.parse(localStorage[`hist:${id}`] || '[]');
  let hi = history.length;
  cmd.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && hi > 0) { cmd.value = history[--hi]; e.preventDefault(); }
    if (e.key === 'ArrowDown') { hi = Math.min(history.length, hi + 1); cmd.value = history[hi] || ''; e.preventDefault(); }
  });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const c = cmd.value.trim();
    if (!c) return;
    history.push(c); if (history.length > 100) history.shift(); hi = history.length;
    localStorage[`hist:${id}`] = JSON.stringify(history);
    cmd.value = '';
    try { await post(`/api/servers/${id}/command`, { command: c }); } catch (err) { fail(err); }
  } }, h('label', { for: 'cmd' }, '>'), cmd, h('button', { type: 'submit', class: 'btn small', style: { height: '36px', padding: '0 16px', fontWeight: '700', fontSize: '13px' } }, 'Send'));
  const consoleBox = h('section', { class: 'console', 'aria-label': 'Console' }, out, form);

  const MARK = {
    tri: `<svg viewBox="0 0 24 24">${raw.tri}</svg>`, dot: `<svg viewBox="0 0 24 24">${raw.circle}</svg>`, check: `<svg viewBox="0 0 24 24">${raw.check}</svg>`,
  };
  let group = null; // stack trace folding
  function lineEl(e) {
    if (e.cont && group) {
      group.count++;
      const el = h('div', { class: `ln cont ${group.cls}` }, h('span', { class: 'tx' }, e.text));
      if (group.count > 2 && !group.open) {
        el.classList.add('hidden');
        if (!group.fold.isConnected) group.after.after(group.fold);
        group.fold.textContent = `+${group.count - 2} more lines`;
      }
      group.lines.push(el);
      return el;
    }
    const cls = e.kind === 'done' ? 'done' : e.kind === 'command' ? 'cmd' : e.kind === 'panel' ? (e.level === 'ERROR' ? 'error' : 'panel') : e.kind === 'chat' ? 'chat' : e.level === 'WARN' ? 'warn' : e.level === 'ERROR' ? 'error' : 'info';
    const mk = h('span', { class: 'mk' });
    if (cls === 'warn') mk.innerHTML = MARK.tri;
    else if (cls === 'error') mk.innerHTML = MARK.dot;
    else if (cls === 'done') mk.innerHTML = MARK.check;
    else if (cls === 'cmd') mk.textContent = '>';
    else mk.append(h('i', { style: cls === 'panel' ? { background: 'var(--accent-hi)' } : null }));
    const el = h('div', { class: `ln ${cls}`, dataset: { t: e.t } }, mk, h('span', { class: 'tm' }, e.time), h('span', { class: 'tx' }, e.kind === 'chat' ? [h('span', { class: 'who' }, e.player), e.text] : e.text));
    const fold = h('div', { class: 'stack-fold', role: 'button', tabindex: '0' });
    const g = { count: 0, lines: [], open: false, fold, after: el, cls: cls === 'error' || cls === 'warn' ? cls : '' };
    fold.addEventListener('click', () => { g.open = true; g.lines.forEach((l) => l.classList.remove('hidden')); fold.remove(); });
    group = g;
    return el;
  }
  function appendLines(entries, scroll = true) {
    const atBottom = out.scrollHeight - out.scrollTop - out.clientHeight < 60;
    const f = document.createDocumentFragment();
    for (const e of entries) {
      const el = lineEl(e);
      f.append(el);
      if (e.cont && group) group.after = group.lines.length > 2 && !group.open ? group.after : el;
    }
    out.append(f);
    while (out.childElementCount > MAX_LINES) out.firstElementChild.remove();
    if (scroll && atBottom) out.scrollTop = out.scrollHeight;
  }
  appendLines(d.logs, false);
  requestAnimationFrame(() => { out.scrollTop = out.scrollHeight; });

  function showInConsole(text) {
    consoleBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const needle = String(text || '').replace(/^\d\d:\d\d(:\d\d)? /, '').slice(0, 40);
    const lines = [...out.querySelectorAll('.ln')].reverse();
    const hit = needle && lines.find((l) => l.textContent.includes(needle));
    if (hit) { hit.classList.remove('hidden'); hit.scrollIntoView({ block: 'center' }); hit.classList.add('flash'); setTimeout(() => hit.classList.remove('flash'), 2500); }
  }

  // ---------- problems block ----------
  const statusBox = h('div');
  const openIssues = new Set();
  function renderIssues() {
    const list = [...d.issues];
    if (updates) list.push({ id: 'updates', key: 'updates', severity: 'info', title: `${plural(updates, kind === 'plugins' ? 'plugin update' : 'mod update')}`, detail: '', lines: [], actions: [{ label: 'Review updates', action: 'review-updates' }], local: true });
    const real = list.filter((i) => !i.local);
    const good = h('section', { class: 'good-block', role: 'status', html: `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">${raw.okDot}</svg>server is good lalala` });
    if (!real.length) {
      const upd = list.find((i) => i.local);
      const idle = d.status === 'online' ? good : h('section', { class: 'idle-block', role: 'status' }, h('i'), { starting: 'server is starting', stopping: 'server is stopping' }[d.status] || (d.asleep ? 'server is asleep' : d.wakeError ? `can't wake: ${d.wakeError}` : 'server is stopped'));
      statusBox.replaceChildren(h('div', { class: 'col', style: { gap: '12px' } }, idle, upd ? h('button', { type: 'button', class: 'tile row', style: { gap: '10px', textAlign: 'left', color: 'var(--text)', font: '700 14px var(--ui)' }, onclick: () => go(`#/s/${id}/mods/updates`), html: `<svg width="18" height="18" viewBox="0 0 24 24" style="fill:var(--accent)">${raw.download}</svg><span class="grow">${upd.title}</span><span class="tag update">Review</span>` }) : null));
      return;
    }
    const wrap = h('section', { class: 'issues', role: 'alert', style: real.length ? null : { borderColor: 'var(--line)' } },
      h('div', { class: 'hd', html: (real.length ? `<svg width="18" height="18" viewBox="0 0 24 24">${raw.warn}</svg>` : '') + `<span>${real.length ? plural(real.length, 'problem') : 'Updates'}</span>` }));
    for (const is of list) {
      const open = openIssues.has(is.id) || (openIssues.size === 0 && is === real[0]);
      const ico = is.severity === 'error' ? `<svg width="18" height="18" viewBox="0 0 24 24" style="fill:var(--err)">${raw.errorDot}</svg>` : is.severity === 'warn' ? `<svg width="18" height="18" viewBox="0 0 24 24">${raw.warn}</svg>` : `<svg width="18" height="18" viewBox="0 0 24 24" style="fill:var(--accent)">${raw.download}</svg>`;
      const card = h('div', { class: `issue ${is.severity}` },
        h('div', { class: 'top' }, h('span', { html: ico, style: { display: 'grid' } }), h('b', { style: is.severity === 'info' ? { color: 'var(--text)' } : null }, is.title),
          h('button', { type: 'button', class: 'sq-btn', 'aria-label': open ? 'Collapse' : 'Expand', html: `<svg viewBox="0 0 24 24">${open ? raw.up : raw.down}</svg>`, onclick: () => { if (openIssues.has(is.id)) openIssues.delete(is.id); else openIssues.add(is.id); if (open && !openIssues.has(is.id)) openIssues.add('__none'); renderIssues(); } }),
          h('button', { type: 'button', class: 'sq-btn', 'aria-label': 'Dismiss', html: `<svg viewBox="0 0 24 24">${raw.x}</svg>`, onclick: async () => { if (is.local) { updates = 0; updateCounts.set(id, 0); renderNav(); renderIssues(); return; } try { await post(`/api/servers/${id}/issues/${is.id}/dismiss`); } catch (e) { fail(e); } } })));
      if (open) {
        if (is.detail) card.append(h('div', { class: 'd' }, is.detail));
        if (is.lines?.length) card.append(h('pre', {}, is.lines.join('\n')));
        if (is.actions?.length) card.append(h('div', { class: 'row wrap', style: { gap: '6px' } }, is.actions.map((a, i) => h('button', { type: 'button', class: 'btn small' + (i === 0 && is.severity === 'error' ? ' danger' : i === 0 ? ' primary' : ''), onclick: () => runAction(a, is) }, a.label))));
      }
      wrap.append(card);
    }
    statusBox.replaceChildren(wrap);
  }
  async function runAction(a, is) {
    try {
      if (a.action === 'show-console') return showInConsole(is.lines?.[is.lines.length - 1]);
      if (a.action === 'review-updates') return go(`#/s/${id}/mods/updates`);
      if (a.action === 'start') return startServer(id, { onFindMod: (q) => go(`#/s/${id}/browse/${kind || 'datapacks'}/q:${encodeURIComponent(q)}`) });
      if (a.action === 'open-file') return go(`#/s/${id}/files/edit:${encodeURIComponent(a.args.path)}`);
      await post(`/api/servers/${id}/fix`, { action: a.action, args: a.args });
      if (a.action === 'raise-memory') { d = await get(`/api/servers/${id}`); renderConfig(); toast('Memory raised. Restart to apply.', { kind: 'ok', actions: d.status === 'online' ? [{ label: 'Restart', primary: true, run: () => post(`/api/servers/${id}/restart`).catch(fail) }] : [] }); }
      else toast('Fixed', { kind: 'ok' });
    } catch (e) { fail(e); }
  }

  // ---------- tiles + players ----------
  const tiles = h('div', { class: 'tiles' });
  // Keep PC awake: an app setting, shown here so it's easy to find. Desktop app only.
  const awakeRow = h('div', { class: 'tile row between hidden', style: { padding: '10px 14px' } });
  if (window.serin?.keepAwake) {
    window.serin.keepAwake().then((on) => {
      awakeRow.replaceChildren(h('span', { class: 'txt', style: { fontWeight: 600 }, 'data-tip': 'Blocks sleep while a server runs' }, 'Keep PC awake'),
        switchEl(on, (v) => window.serin.keepAwake(v), 'Keep PC awake'));
      awakeRow.classList.remove('hidden');
    });
  }
  // Wake on join, right where the status is: applies at once.
  const wakeRow = h('div', { class: 'tile row between', style: { padding: '10px 14px' } });
  function renderWake() {
    wakeRow.replaceChildren(h('span', { class: 'txt', style: { fontWeight: 600 }, 'data-tip': 'Starts when someone tries to join' }, 'Wake on join'),
      switchEl(d.wakeOnJoin, async (on) => {
        try { d = { ...d, ...(await api('PATCH', `/api/servers/${id}`, on && !d.idleStopMinutes ? { wakeOnJoin: true, idleStopMinutes: 60 } : { wakeOnJoin: on })) }; renderIssues(); renderConfig(); }
        catch (e) { fail(e); renderWake(); }
      }, 'Wake on join'));
  }
  function renderTiles() {
    renderWake();
    tiles.replaceChildren(
      h('div', { class: 'tile' }, h('div', { class: 'k' }, 'Uptime'), h('div', { class: 'v' }, d.status === 'online' && d.startedAt ? duration(Date.now() - d.startedAt) : '—')),
      h('div', { class: 'tile hoverable', tabindex: '0' }, h('div', { class: 'k' }, 'Last backup'), h('div', { class: 'v' }, d.lastBackup ? when(d.lastBackup).replace(/^Today, /, '') : 'Never'),
        h('div', { class: 'pop-acts' },
          h('button', { type: 'button', class: 'btn small primary', html: ic('backup') + 'Back up now', onclick: async () => { try { trackTask(await post(`/api/servers/${id}/backups`), { doneText: 'Backup created' }); } catch (e) { fail(e); } } }),
          h('a', { class: 'btn small', href: `#/s/${id}/backups` }, 'Backups'))));
  }
  const playersCard = h('section', { class: 'players-card', 'aria-label': 'Players' });
  playersCard.addEventListener('dblclick', (e) => { if (!e.target.closest('.switch')) go(`#/s/${id}/players`); });
  function renderPlayers() {
    const ops = new Set((lists.ops || []).map((o) => o.name.toLowerCase()));
    const wl = switchEl(lists.whitelistOn, async (on) => { try { lists = await post(`/api/servers/${id}/players/whitelist`, { on }); } catch (e) { fail(e); } }, 'Whitelist');
    playersCard.replaceChildren(
      h('div', { class: 'hd' }, h('h2', { style: { font: '800 17px var(--head)' } }, 'Players'), h('span', { class: 'count' }, String(d.players.length), h('small', {}, ` / ${props['max-players'] || 20}`))),
      h('div', { class: 'row between', style: { padding: '6px 4px 10px', borderBottom: '1px solid var(--line2)', marginBottom: '4px', fontWeight: '600' } }, h('span', {}, 'Whitelist'), wl),
      d.players.length ? d.players.map((p) => {
        const row = h('button', { type: 'button', class: 'prow' }, head(p.name), h('span', { class: 'grow' }, p.name), ops.has(p.name.toLowerCase()) ? h('span', { class: 'tag op' }, 'OP') : null, h('span', { class: 't' }, duration(Date.now() - p.joinedAt)));
        const open = (x, y) => playerMenu(x, y, p.name, ops.has(p.name.toLowerCase()));
        row.addEventListener('contextmenu', (e) => { e.preventDefault(); open(e.clientX, e.clientY); });
        row.addEventListener('click', (e) => { const r = row.getBoundingClientRect(); open(r.left + 30, r.bottom); });
        return row;
      }) : h('div', { class: 'muted', style: { padding: '8px 6px' } }, d.status === 'online' ? 'Nobody online.' : 'Server is offline.'));
  }
  function playerMenu(x, y, name, isOp) {
    const act = (action) => post(`/api/servers/${id}/players`, { action, name }).then((l) => { lists = l; renderPlayers(); }).catch(fail);
    menu(x, y, [
      { label: 'Message', run: () => { cmd.value = `msg ${name} `; cmd.focus(); } },
      { label: isOp ? 'Remove OP' : 'Make OP', run: () => act(isOp ? 'deop' : 'op') },
      { label: 'Add to whitelist', run: () => act('whitelist-add') },
      '-',
      { label: 'Kick', red: true, run: () => act('kick') },
      { label: 'Ban', red: true, run: () => act('ban') },
    ]);
  }

  // ---------- performance ----------
  let view = localStorage.perfView || 'graphs';
  const perf = h('section', { class: 'perf', 'aria-label': 'Performance' });
  function renderPerf() {
    const s = d.samples;
    const last = s[s.length - 1];
    const memPct = last ? last.mem / last.memMax : 0;
    const tps = last?.tps ?? d.tps;
    const metrics = [
      { label: 'Memory', value: last ? `${(last.mem / 1024 ** 3).toFixed(1)} / ${(last.memMax / 1024 ** 3).toFixed(0)} GB (${Math.round(memPct * 100)}%)` : '—', pct: memPct, data: s.map((x) => x.mem / x.memMax), color: 'var(--accent)', bad: memPct >= 0.92 },
      { label: 'CPU', value: last ? `${(last.cpu / 100 * (store.system?.cpus || 1)).toFixed(1)} / ${store.system?.cpus || 1} threads (${Math.round(last.cpu)}%)` : '—', pct: (last?.cpu || 0) / 100, data: s.map((x) => x.cpu / 100), color: 'var(--accent)', bad: (last?.cpu || 0) >= 90 },
      { label: 'TPS', value: tps != null ? tps.toFixed(1) : '—', pct: (tps ?? 0) / 20, data: s.filter((x) => x.tps != null).map((x) => x.tps / 20), color: 'var(--info)', bad: tps != null && tps < 15 },
    ];
    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'View' }, ['Simple', 'Graphs'].map((l) => h('button', { type: 'button', class: view === l.toLowerCase() ? 'on' : '', onclick: () => { view = l.toLowerCase(); localStorage.perfView = view; renderPerf(); } }, l)));
    perf.replaceChildren(
      h('div', { class: 'row between' }, h('h2', { style: { font: '800 18px var(--head)' } }, 'Performance'), seg),
      h('div', { class: 'grid' }, metrics.map((m) => {
        const color = m.bad ? 'var(--err)' : m.color;
        let viz;
        if (view === 'graphs') {
          const pts = m.data.length > 1 ? m.data.map((v, i) => `${(i / (m.data.length - 1) * 100).toFixed(1)},${(32 - Math.max(0, Math.min(1, v)) * 30).toFixed(1)}`).join(' ') : '';
          const grid = [8, 16, 24].map((y) => `<line x1="0" x2="100" y1="${y}" y2="${y}" stroke="rgba(255,255,255,.07)" stroke-width="1" vector-effect="non-scaling-stroke"/>`).join('') + '<line x1="0" x2="100" y1="31.5" y2="31.5" stroke="rgba(255,255,255,.16)" stroke-width="1" vector-effect="non-scaling-stroke"/>';
          viz = h('div', { html: `<svg class="chart" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">${grid}${pts ? `<polygon points="0,32 ${pts} 100,32" fill="${color}" opacity=".12"/><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.2" vector-effect="non-scaling-stroke"/>` : ''}</svg>` });
        } else viz = h('div', { class: 'progress' }, h('i', { style: { width: `${Math.round(Math.min(1, m.pct) * 100)}%`, background: color } }));
        return h('div', { class: 'metric' + (m.bad ? ' bad' : '') }, h('div', { class: 'row' }, h('span', {}, m.label), h('span', { class: 'v' }, m.value)), viz);
      })));
  }

  // ---------- config ----------
  const cfgEl = h('div', { class: 'col', style: { gap: '16px' } });
  let advanced = localStorage.advanced === '1';
  let cfgExpanded = false, cfgQuery = '';
  let pending = {}; let pendingMeta = {};
  const saveBtn = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: save });
  saveBtn.textContent = 'Save';
  const notice = unsavedNotice({ onSave: () => save(), onDiscard: () => { pending = {}; pendingMeta = {}; dirty(); renderConfig(); } });
  function dirty() { saveBtn.disabled = !Object.keys(pending).length && !Object.keys(pendingMeta).length; notice.show(!saveBtn.disabled); }
  setLeaveGuard(() => !saveBtn.disabled, (h2) => h2 === `#/s/${id}/console` || h2 === `#/s/${id}/config`);
  const setProp = (k, v) => { if (String(v) === String(props[k] ?? '')) delete pending[k]; else pending[k] = String(v); dirty(); };
  const val = (k, def = '') => pending[k] ?? props[k] ?? def;

  async function save() {
    try {
      if (Object.keys(pending).length) props = await api('PUT', `/api/servers/${id}/properties`, pending);
      if (Object.keys(pendingMeta).length) d = { ...d, ...(await api('PATCH', `/api/servers/${id}`, pendingMeta)) };
      pending = {}; pendingMeta = {}; dirty();
      renderConfig(); renderPlayers();
      toast('Saved', { kind: 'ok', detail: d.status === 'online' ? 'Restart to apply.' : null, actions: d.status === 'online' ? [{ label: 'Restart', primary: true, run: () => post(`/api/servers/${id}/restart`).catch(fail) }] : [] });
    } catch (e) { fail(e); }
  }

  const sel = (k, options, def) => { const s = h('select', { class: 'in', 'aria-label': k }, options.map(([v, l]) => h('option', { value: v, selected: String(val(k, def)) === v }, l))); s.addEventListener('change', () => setProp(k, s.value)); return s; };
  const num = (k, def, min, max) => { const i = h('input', { class: 'in', type: 'number', min, max, value: val(k, def), 'aria-label': k }); i.addEventListener('input', () => setProp(k, i.value)); return i; };
  const sw = (k, def) => switchEl(String(val(k, def)) === 'true', (on) => setProp(k, on ? 'true' : 'false'), k);
  const txt = (k, def) => { const i = h('input', { class: 'in', value: val(k, def), 'aria-label': k }); i.addEventListener('input', () => setProp(k, i.value)); return i; };
  const r = (label, control, tip) => h('div', { class: 'r' }, h('span', tip ? { 'data-tip': tip } : {}, label), control);

  const motdArea = h('textarea', { class: 'in', rows: 3, id: 'motd', spellcheck: 'false' });
  const motdPreview = h('div', { class: 'mc-preview' });
  const toAmp = (s) => s.replace(/\u00a7([0-9a-fk-or])/gi, '&$1');
  const toSect = (s) => s.replace(/&([0-9a-fk-or])/gi, '\u00a7$1');
  function mcText(s) {
    const COLORS = { 0: '#000', 1: '#00a', 2: '#0a0', 3: '#0aa', 4: '#a00', 5: '#a0a', 6: '#fa0', 7: '#aaa', 8: '#555', 9: '#55f', a: '#5f5', b: '#5ff', c: '#f55', d: '#f5f', e: '#ff5', f: '#fff' };
    const frag = document.createDocumentFragment();
    let style = { color: '#aaa' };
    for (const part of s.split(/(\u00a7[0-9a-fk-or])/i)) {
      const m = /^\u00a7([0-9a-fk-or])$/i.exec(part);
      if (m) {
        const c = m[1].toLowerCase();
        if (COLORS[c]) style = { color: COLORS[c] };
        else if (c === 'l') style = { ...style, fontWeight: '700' };
        else if (c === 'o') style = { ...style, fontStyle: 'italic' };
        else if (c === 'n') style = { ...style, textDecoration: 'underline' };
        else if (c === 'm') style = { ...style, textDecoration: 'line-through' };
        else if (c === 'r') style = { color: '#aaa' };
        continue;
      }
      if (part) frag.append(h('span', { style: { ...style } }, part));
    }
    return frag;
  }
  function renderMotdPreview() {
    const text = toSect(motdArea.value).split('\n');
    const ic2 = h('span', { class: 'ic' });
    if (d.hasIcon) ic2.append(h('img', { src: `/api/servers/${id}/icon?v=${Date.now()}`, alt: '' }));
    motdPreview.replaceChildren(ic2, h('div', { class: 'grow' }, h('div', { style: { color: '#fff' } }, d.name, ' ', h('span', { style: { color: '#aaa' } }, `${d.players.length}/${val('max-players', 20)}`)), h('div', {}, mcText(text[0] || '')), h('div', {}, mcText(text[1] || ''))));
  }
  motdArea.addEventListener('input', () => { setProp('motd', toSect(motdArea.value)); renderMotdPreview(); });
  function insertCode(code) {
    const a = motdArea.selectionStart, b = motdArea.selectionEnd;
    motdArea.setRangeText(`&${code}`, a, b, 'end');
    motdArea.focus(); motdArea.dispatchEvent(new Event('input'));
  }

  function renderConfig() {
    const totalGb = store.system ? store.system.totalMem / 1024 ** 3 : 16;
    const maxGb = Math.max(2, Math.floor(totalGb * 0.75));
    const memGb = (pendingMeta.memoryMb ?? d.memoryMb) / 1024;
    const memLabel = h('b', { class: 'txt' }, `${memGb} GB`);
    const slider = h('input', { type: 'range', class: 'slider', min: 1, max: maxGb, step: 0.5, value: memGb, 'aria-label': 'Memory' });
    slider.addEventListener('input', () => { memLabel.textContent = `${slider.value} GB`; const mb = Math.round(slider.value * 1024); if (mb === d.memoryMb) delete pendingMeta.memoryMb; else pendingMeta.memoryMb = mb; dirty(); });
    const rec = kind === 'mods' ? (modCount > 150 ? '8–10 GB' : modCount > 60 ? '6–8 GB' : '4–6 GB') : '3–4 GB';

    motdArea.value = toAmp(val('motd', ''));
    renderMotdPreview();
    const COLORS = [['b', '#55ffff', 'Aqua'], ['6', '#ffaa00', 'Gold'], ['a', '#55ff55', 'Green'], ['9', '#5555ff', 'Blue'], ['d', '#ff55ff', 'Pink'], ['c', '#ff5555', 'Red'], ['e', '#ffff55', 'Yellow'], ['f', '#ffffff', 'White'], ['7', '#aaaaaa', 'Gray'], ['3', '#00aaaa', 'Dark aqua']];

    const FRIENDLY = new Set(['gamemode', 'pvp', 'difficulty', 'hardcore', 'max-players', 'allow-flight', 'view-distance', 'spawn-monsters', 'simulation-distance', 'enable-command-block', 'spawn-protection', 'online-mode', 'level-seed', 'level-name', 'server-port', 'motd']);
    const rawControl = (k) => { const v = String(val(k, '')); return v === 'true' || v === 'false' ? sw(k, v) : /^-?\d+$/.test(v) ? num(k, v) : txt(k, v); };
    const rawRows = Object.keys({ ...props, ...pending }).filter((k) => !FRIENDLY.has(k)).sort().map((k) => { const row = r(k, rawControl(k)); row.firstChild.classList.add('mono'); row.firstChild.style.fontSize = '12.5px'; row.dataset.raw = '1'; return row; });
    const friendlyKv = h('div', { class: 'kv' },
        r('Game mode', sel('gamemode', [['survival', 'Survival'], ['creative', 'Creative'], ['adventure', 'Adventure'], ['spectator', 'Spectator']], 'survival')),
        r('PvP', sw('pvp', 'true')),
        r('Difficulty', sel('difficulty', [['peaceful', 'Peaceful'], ['easy', 'Easy'], ['normal', 'Normal'], ['hard', 'Hard']], 'easy')),
        r('Hardcore', sw('hardcore', 'false')),
        r('Max players', num('max-players', 20, 1, 1000)),
        r('Allow flight', sw('allow-flight', 'false')),
        r('View distance', num('view-distance', 10, 2, 32)),
        r('Spawn monsters', sw('spawn-monsters', 'true')),
        r('Simulation distance', num('simulation-distance', 10, 2, 32)),
        r('Command blocks', sw('enable-command-block', 'false')),
        r('Spawn protection', num('spawn-protection', 16, 0, 1000)),
        r('Online mode', sw('online-mode', 'true'), 'Off: players get new inventories'),
        r('Seed', txt('level-seed', ''), 'New worlds only'),
        r('World name', txt('level-name', 'world'), 'A new name starts a new world'));
    const allKv = h('div', { class: 'kv', style: { marginTop: '6px' } }, rawRows);
    const findIn = h('input', { type: 'text', value: cfgQuery, 'aria-label': 'Find a setting' });
    const findBox = h('div', { class: 'search', style: { height: '32px', flex: '0 1 220px', borderRadius: '9px' }, html: ic('search') }, findIn);
    const filterRows = () => {
      const q = cfgQuery.trim().toLowerCase();
      for (const row of [...friendlyKv.children, ...allKv.children]) {
        const label = (row.firstChild.textContent || '').toLowerCase();
        const keyHit = row.querySelector('[aria-label]')?.getAttribute('aria-label')?.toLowerCase() || '';
        const match = !q || label.includes(q) || keyHit.includes(q);
        row.classList.toggle('hidden', !match || (!!row.dataset.raw && !cfgExpanded && !q));
      }
      allKv.classList.toggle('hidden', !cfgExpanded && !q);
      // The Server card's settings (memory, port, wake on join) are searchable too.
      for (const row of serverCard.querySelectorAll(':scope > .col > *')) {
        const text = row.textContent.toLowerCase() + ' ' + [...row.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label').toLowerCase()).join(' ');
        row.classList.toggle('hidden', !!q && !text.includes(q) && !(q.includes('port') && text.includes('server-port')));
      }
    };
    findIn.addEventListener('input', () => { cfgQuery = findIn.value; filterRows(); });
    const expandBtn = h('button', { type: 'button', class: 'sq-btn', style: { width: '32px', height: '32px', borderRadius: '9px', background: 'var(--raised)' }, 'aria-expanded': String(cfgExpanded), 'data-tip': cfgExpanded ? 'Fewer settings' : 'All settings', html: `<svg viewBox="0 0 24 24">${cfgExpanded ? raw.up : raw.down}</svg>`, onclick: () => { cfgExpanded = !cfgExpanded; renderConfig(); } });
    const gameplay = h('section', { class: 'card' },
      h('div', { class: 'row between', style: { marginBottom: '8px', gap: '10px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Gameplay'), h('div', { class: 'row', style: { gap: '8px' } }, findBox, expandBtn)),
      friendlyKv, allKv);
    setTimeout(filterRows);

    const serverCard = h('section', { class: 'card' }, h('div', { class: 'row between', style: { marginBottom: '8px' } }, h('h3', { class: 'card-title', style: { margin: 0 } }, 'Server'), h('span', { class: 'muted', style: { fontSize: '13px', fontWeight: 500 } }, `PC memory: ${Math.round(totalGb)} GB`)),
      h('div', { class: 'col', style: { gap: '14px' } },
        h('div', { class: 'field' }, h('div', { class: 'row between' }, h('label', {}, 'Memory'), memLabel), slider, h('div', { class: 'hint' }, `Recommended: ${rec}. Restart to apply.`)),
        h('div', { class: 'row between' }, h('span', { class: 'txt', style: { fontWeight: 600 } }, 'Restart after a crash'), switchEl(pendingMeta.autoRestart ?? d.autoRestart, (on) => { if (on === d.autoRestart) delete pendingMeta.autoRestart; else pendingMeta.autoRestart = on; dirty(); })),
        h('div', { class: 'row between' }, h('span', { class: 'txt', style: { fontWeight: 600 }, 'data-tip': 'Starts when someone tries to join' }, 'Wake on join'), switchEl(pendingMeta.wakeOnJoin ?? d.wakeOnJoin, (on) => {
          if (on === d.wakeOnJoin) delete pendingMeta.wakeOnJoin; else pendingMeta.wakeOnJoin = on;
          if (on && !(pendingMeta.idleStopMinutes ?? d.idleStopMinutes)) { pendingMeta.idleStopMinutes = 60; renderConfig(); }
          dirty();
        })),
        h('div', { class: 'row between' }, h('span', { class: 'txt', style: { fontWeight: 600 } }, 'Stop when empty'), (() => {
          const s = h('select', { class: 'in', 'aria-label': 'Stop when empty' }, [[0, 'Off'], [15, 'After 15 min'], [30, 'After 30 min'], [60, 'After 1 hour'], [120, 'After 2 hours']].map(([v, l]) => h('option', { value: v, selected: Number(pendingMeta.idleStopMinutes ?? d.idleStopMinutes) === v }, l)));
          s.addEventListener('change', () => { const v = Number(s.value); if (v === d.idleStopMinutes) delete pendingMeta.idleStopMinutes; else pendingMeta.idleStopMinutes = v; dirty(); });
          return s;
        })()),
        h('div', { class: 'row between' }, h('span', { class: 'txt', style: { fontWeight: 600 } }, 'Port'), num('server-port', 25565, 1024, 65535))));

    const motdCard = h('section', { class: 'card motd' }, h('h3', { class: 'card-title', style: { marginBottom: 0 } }, 'Server list'), motdPreview,
      h('label', { for: 'motd', class: 'txt', style: { fontWeight: 600 } }, 'Message of the day'),
      h('div', { class: 'swatches' }, COLORS.map(([c, hex, name]) => h('button', { type: 'button', style: { background: hex }, 'data-tip': name, 'aria-label': name, onclick: () => insertCode(c) })),
        h('button', { type: 'button', class: 'fmt', 'data-tip': 'Bold', onclick: () => insertCode('l') }, 'B'), h('button', { type: 'button', class: 'fmt', style: { fontStyle: 'italic' }, 'data-tip': 'Italic', onclick: () => insertCode('o') }, 'I'), h('button', { type: 'button', class: 'fmt', 'data-tip': 'Reset', onclick: () => insertCode('r') }, 'R')),
      motdArea,
      h('button', { type: 'button', class: 'btn quiet small', style: { alignSelf: 'flex-start' }, html: ic('pencil') + 'Change icon', onclick: changeIcon }));

    const parts = [h('div', { class: 'cfg' }, h('div', { class: 'col gameplay', style: { gap: '16px', flex: '1 1 520px' } }, gameplay, serverCard), motdCard)];

    if (advanced) {
      const jvm = h('input', { class: 'in', value: pendingMeta.jvmArgs ?? d.jvmArgs, placeholder: '' });
      jvm.addEventListener('input', () => { if (jvm.value === (d.jvmArgs || '')) delete pendingMeta.jvmArgs; else pendingMeta.jvmArgs = jvm.value; dirty(); });
      parts.push(h('section', { class: 'card' }, h('h3', { class: 'card-title' }, 'Java'),
        h('div', { class: 'col', style: { gap: '12px' } },
          h('div', { class: 'field' }, h('label', {}, 'Java flags'), jvm))));
      const del = h('button', { type: 'button', class: 'btn danger', html: ic('trash') + 'Delete server', onclick: async () => {
        if (d.status !== 'offline' && d.status !== 'crashed') return toast('Stop the server first.', { kind: 'err' });
        if (await confirmBig({ title: `Delete ${d.name}?`, body: 'Deletes the server and its world.', confirm: 'Delete server', typeToConfirm: d.name })) {
          try { await api('DELETE', `/api/servers/${id}`); await refreshState(); go('#/'); } catch (e) { fail(e); }
        }
      } });
      parts.push(h('section', { class: 'card danger-zone row between wrap' }, h('b', { class: 'txt' }, 'Delete server'), del));
    }
    cfgEl.replaceChildren(...parts);
  }
  const advSwitch = switchEl(advanced, (on) => { advanced = on; localStorage.advanced = on ? '1' : '0'; renderConfig(); }, 'Advanced');
  const configHead = h('div', { class: 'sec-title', id: 'config' }, h('h2', {}, 'Config'), h('div', { class: 'row', style: { gap: '12px' } }, h('label', { class: 'row', style: { fontWeight: 600 } }, 'Advanced', advSwitch), saveBtn));

  // ---------- assemble ----------
  // On a test copy: a bar to copy the setup back to the real server, or throw the copy away.
  const testBar = d.testOf ? (() => {
    const real = store.servers.find((x) => x.id === d.testOf);
    const realName = real?.name || 'the original';
    return h('section', { class: 'card row between wrap', style: { gap: '10px', borderColor: 'var(--accent)' } },
      h('span', { class: 'txt', style: { fontWeight: 700 } }, `Test copy of ${realName}`),
      h('div', { class: 'row', style: { gap: '8px' } },
        real ? h('button', { type: 'button', class: 'btn primary', html: ic('upload') + `Copy back to ${realName}`, onclick: async () => {
          if (!(await confirmBig({ title: `Copy this setup to ${realName}?`, body: `Mods, configs and server software go to ${realName}. Its world and players stay as they are. ${realName} is backed up first.`, confirm: 'Copy back', danger: false }))) return;
          try { trackTask(await post(`/api/servers/${id}/copy-back`), { doneText: `${realName} now has this setup` }); } catch (e) { fail(e); }
        } }) : null,
        h('button', { type: 'button', class: 'btn danger', html: ic('trash') + 'Delete copy', onclick: async () => {
          if (!['offline', 'crashed'].includes(d.status)) return toast('Stop the server first.', { kind: 'err' });
          if (!(await confirmBig({ title: 'Delete this test copy?', body: `${realName} isn't touched.`, confirm: 'Delete copy' }))) return;
          try { await api('DELETE', `/api/servers/${id}`); await refreshState(); go(real ? `#/s/${real.id}/console` : '#/'); } catch (e) { fail(e); }
        } })));
  })() : null;

  const el = h('div', { class: 'page' },
    testBar,
    h('div', { class: 'screen' }, hero, h('div', { class: 'cols' }, consoleBox, h('aside', { class: 'side-col' }, statusBox, tiles, wakeRow, awakeRow, playersCard)), perf),
    configHead, cfgEl, notice.el);
  renderHeader(); renderIssues(); renderTiles(); renderPlayers(); renderPerf(); renderConfig();

  // Mod count and update count load in the background.
  if (kind) {
    get(`/api/servers/${id}/content/${kind}`).then((items) => { modCount = items.filter((i) => i.enabled).length; renderHeader(); renderConfig(); }).catch(() => {});
    if (updates == null) get(`/api/servers/${id}/content/${kind}/updates`).then((u) => { updates = u.length; updateCounts.set(id, updates); renderNav(); renderIssues(); }).catch(() => {});
  }
  timers.push(setInterval(() => { renderHeader(); renderTiles(); renderPlayers(); }, 30000));

  let perfQueued = false;
  return {
    el,
    focus(sub) {
      if (sub === 'config') requestAnimationFrame(() => configHead.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      else requestAnimationFrame(() => { document.getElementById('main').scrollTo({ top: 0, behavior: 'smooth' }); });
    },
    onEvent(ev) {
      if (ev.serverId && ev.serverId !== id) return;
      if (ev.type === 'log') { d.logs.push(ev.entry); appendLines([ev.entry]); }
      else if (ev.type === 'status') { d.status = ev.status; d.startedAt = ev.startedAt; if (ev.status === 'starting') { d.samples = []; } renderHeader(); renderTiles(); renderPlayers(); renderIssues(); }
      else if (ev.type === 'stats') { d.samples.push(ev.sample); if (d.samples.length > 200) d.samples.shift(); if (!perfQueued) { perfQueued = true; requestAnimationFrame(() => { perfQueued = false; renderPerf(); }); } }
      else if (ev.type === 'players') { d.players = ev.players; renderPlayers(); renderMotdPreview(); get(`/api/servers/${id}/players`).then((l) => { lists = l; renderPlayers(); }).catch(() => {}); }
      else if (ev.type === 'issues') { d.issues = ev.issues; renderIssues(); }
      else if (ev.type === 'servers') { get(`/api/servers/${id}`).then((x) => { const keep = d.logs; d = { ...x, logs: keep }; renderHeader(); renderTiles(); renderIssues(); }).catch(() => {}); }
    },
    destroy() { timers.forEach(clearInterval); },
  };
}
