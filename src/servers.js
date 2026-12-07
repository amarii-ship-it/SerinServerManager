'use strict';
// Server registry and process manager: start/stop, console, stats, players and problem detection.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const readline = require('readline');
const { spawn } = require('child_process');
const pidusage = require('pidusage');
const { DIRS, readJson, writeJson, exists, parseProperties, updateProperties, slugify, httpError, compareMc } = require('./util');
const { ensureJava } = require('./java');
const { TYPES } = require('./installers');
const { bus } = require('./events');

const LOG_LIMIT = 3000;
const SAMPLE_LIMIT = 200;

const metaFile = (dir) => path.join(dir, '.serin', 'server.json');
const runtime = new Map(); // id -> live state

function rt(id) {
  if (!runtime.has(id)) {
    runtime.set(id, {
      status: 'offline', proc: null, logs: [], players: new Map(), startedAt: null, startupSeconds: null,
      samples: [], tps: null, issues: [], lag: [], stopRequested: false, crashes: [], lastLevel: 'INFO', suppressUntil: 0, tpsTimer: null, statTimer: null,
    });
  }
  return runtime.get(id);
}

const emit = (type, data) => bus.emit('event', { type, ...data });

// ---------- registry ----------
async function listIds() {
  let names = [];
  try { names = await fsp.readdir(DIRS.servers); } catch {}
  const ids = [];
  // Skip folders that aren't valid ids: "x - Copy" from Explorer, restore leftovers.
  for (const n of names) if (ID_RE.test(n) && (await exists(metaFile(path.join(DIRS.servers, n))))) ids.push(n);
  return ids;
}

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
// Wake on join is on unless turned off; with it on, an empty server stops after an hour unless set.
const wakeOn = (s) => s.wakeOnJoin !== false;
const idleMinutes = (s) => (s.idleStopMinutes != null ? Number(s.idleStopMinutes) || 0 : wakeOn(s) ? 60 : 0);

async function load(id) {
  if (!ID_RE.test(id)) throw httpError(404, 'No such server.');
  const dir = path.join(DIRS.servers, id);
  const meta = await readJson(metaFile(dir), null);
  if (!meta) throw httpError(404, 'No such server.');
  const out = { ...meta, id, dir };
  // Remember what was loaded, so saveMeta writes only what this caller changed.
  Object.defineProperty(out, '__orig', { value: JSON.stringify(meta), writable: true, enumerable: false, configurable: true });
  return out;
}

// One save at a time per server. Each save re-reads the file and applies only the fields the
// caller changed since it loaded, so a long task can't undo edits made while it ran.
const metaLocks = new Map();
function lockMeta(id, fn) {
  const prev = metaLocks.get(id) || Promise.resolve();
  const next = prev.then(fn, fn);
  metaLocks.set(id, next.catch(() => {}));
  return next;
}
async function saveMeta(server, { create = false } = {}) {
  const { dir, ...meta } = server;
  await lockMeta(server.id, async () => {
    if (!create && server.__orig && !(await exists(dir))) return; // deleted meanwhile: don't bring it back
    const file = metaFile(dir);
    let next = meta;
    if (server.__orig && !create) {
      const orig = JSON.parse(server.__orig);
      const disk = (await readJson(file, null)) || orig;
      next = { ...disk };
      for (const k of new Set([...Object.keys(orig), ...Object.keys(meta)])) {
        if (JSON.stringify(orig[k]) === JSON.stringify(meta[k])) continue;
        if (meta[k] === undefined) delete next[k]; else next[k] = meta[k];
      }
    }
    await writeJson(file, next);
    Object.defineProperty(server, '__orig', { value: JSON.stringify(next), writable: true, enumerable: false, configurable: true });
  });
  emit('servers', {});
}

async function newId(name) {
  const base = slugify(name);
  let id = base;
  // Also skip ids whose backups or trash are still around, so a new server doesn't inherit them.
  const taken = async (x) => (await exists(path.join(DIRS.servers, x))) || (await exists(path.join(DIRS.backups, x))) || (await exists(path.join(DIRS.data, 'recycle', x)));
  for (let i = 2; await taken(id); i++) id = `${base}-${i}`;
  return id;
}

/** Mark a server busy (restore, software change, pack update, delete) so it can't start meanwhile. */
async function withBusy(id, label, fn) {
  const r = rt(id);
  if (r.busy) throw httpError(409, `Wait for ${r.busy} to finish.`);
  if (isRunning(id)) throw httpError(409, 'Stop the server first.');
  r.busy = label;
  try { return await fn(); } finally { r.busy = null; }
}

async function readProps(server) {
  try { return parseProperties(await fsp.readFile(path.join(server.dir, 'server.properties'), 'utf8')); } catch { return {}; }
}

// Prefer the real Wi-Fi/Ethernet adapter over virtual ones (WSL, Hyper-V, VPNs, VirtualBox).
const VIRTUAL = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|vboxnet|docker|br-|virbr|Loopback|Tailscale|ZeroTier|Hamachi|TAP|tun|utun/i;
function lanAddress() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (list || []).map((a) => ({ ...a, name })));
  const priv = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
  const score = (a) => (priv(a) ? 2 : 0) + (VIRTUAL.test(a.name) ? 0 : 4) + (/^192\.168\./.test(a.address) ? 1 : 0);
  const best = all.filter((a) => a.family === 'IPv4' && !a.internal).sort((x, y) => score(y) - score(x))[0];
  if (best) return best.address;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && priv(a)) return a.address;
  }
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  return '127.0.0.1';
}

async function summary(server) {
  const r = rt(server.id);
  const props = await readProps(server);
  return {
    id: server.id, name: server.name, type: server.type, typeLabel: TYPES[server.type]?.label || server.type, mc: server.mc, loader: server.loader,
    memoryMb: server.memoryMb, status: r.status, startedAt: r.startedAt, startupSeconds: r.startupSeconds,
    port: Number(props['server-port'] || 25565), maxPlayers: Number(props['max-players'] || 20), motd: props.motd || '',
    playerCount: r.players.size, issues: r.issues.length, issueAreas: [...new Set(r.issues.map((i) => i.area))],
    hasIcon: await exists(path.join(server.dir, 'server-icon.png')), pack: server.pack || null, lastBackup: server.lastBackup || null,
  };
}

async function details(id) {
  const server = await load(id);
  const r = rt(id);
  const s = await summary(server);
  return {
    ...s, address: `${lanAddress()}:${s.port}`, javaMajor: server.javaMajor, javaVersion: server.javaVersion || null, javaPath: server.javaPath || '', jvmArgs: server.jvmArgs || '',
    testOf: server.testOf || null, autoRestart: !!server.autoRestart, wakeOnJoin: wakeOn(server), idleStopMinutes: idleMinutes(server), asleep: require('./sleep').asleep(server.id), wakeError: wakeOn(server) ? require('./sleep').wakeError(server.id) : null, banner: server.banner || 'random', backupEveryHours: server.backupEveryHours || 0, backupKeep: server.backupKeep || 10,
    logs: r.logs.slice(-800), players: playersList(r), samples: r.samples, tps: r.tps, issues: r.issues, dir: server.dir,
  };
}

const playersList = (r) => [...r.players.entries()].map(([name, p]) => ({ name, joinedAt: p.joinedAt }));

// ---------- logs ----------
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const LINE = /^\[(\d\d:\d\d:\d\d)(?:\.\d+)?\] \[([^\]]+?)\/(INFO|WARN|ERROR|FATAL|DEBUG|TRACE)\](?: \[([^\]]*)\])?:? ?(.*)$/;
// Paper / Purpur style: [12:00:00 INFO]: [Plugin] message
const LINE_PAPER = /^\[(\d\d:\d\d:\d\d) (INFO|WARN|ERROR|FATAL|DEBUG)\]:? ?(?:\[([^\]]*)\] )?(.*)$/;
const COLOR_CODES = /\u00a7[0-9a-fk-or]/gi;

function pushLog(id, entry) {
  const r = rt(id);
  r.logs.push(entry);
  if (r.logs.length > LOG_LIMIT) r.logs.splice(0, r.logs.length - LOG_LIMIT);
  emit('log', { serverId: id, entry });
}

function panelLog(id, text, level = 'INFO') {
  pushLog(id, { t: Date.now(), time: new Date().toTimeString().slice(0, 8), level, kind: 'panel', text });
}

function handleLine(id, raw) {
  const r = rt(id);
  const line = raw.replace(ANSI, '').replace(COLOR_CODES, '').replace(/\r$/, '');
  if (!line.trim()) return;
  const m = LINE.exec(line);
  const mp = !m && LINE_PAPER.exec(line);
  let level = r.lastLevel, time = new Date().toTimeString().slice(0, 8), text = line, thread = '', source = '', cont = false;
  if (m) { [, time, thread, level, source, text] = m; r.lastLevel = level; }
  else if (mp) { [, time, level, source, text] = mp; source = source || ''; r.lastLevel = level; }
  else if (/^\[[^\]]+\]/.test(line) && !/^\s*at /.test(line)) level = 'INFO';
  else cont = true; // stack traces and bare lines keep the previous level
  if (level === 'FATAL') level = 'ERROR';

  // Hide replies to our own TPS polling.
  // Only the known reply shapes; never chat, joins or leaves, even if they mention ticks.
  if (Date.now() < r.suppressUntil && TPS_REPLY.test(text) && !/joined the game|left the game|^<[^>]+>|^\[[^\]]+\] </i.test(text)) { parseTps(id, text); return; }

  const entry = { t: Date.now(), time, level, kind: 'log', text, source: source || thread };
  if (cont) entry.cont = true;
  let mm;
  if ((mm = /^Done \(([\d.]+)s\)!/.exec(text))) {
    r.startupSeconds = Number(mm[1]);
    entry.kind = 'done';
    entry.text = `Started in ${mm[1]}s`;
    setStatus(id, 'online');
    startTpsPolling(id);
  } else if ((mm = /^<([^>]+)> (.*)$/.exec(text)) || (mm = /^\[Not Secure\] <([^>]+)> (.*)$/.exec(text))) {
    entry.kind = 'chat'; entry.player = mm[1]; entry.text = mm[2];
  } else if ((mm = /^(\w{2,16}) joined the game/.exec(text))) {
    r.players.set(mm[1], { joinedAt: Date.now() }); emitPlayers(id);
  } else if ((mm = /^(\w{2,16}) left the game/.exec(text)) || (mm = /^(\w{2,16}) lost connection/.exec(text))) {
    if (r.players.delete(mm[1])) emitPlayers(id);
  } else if (/Can't keep up!/.test(text)) {
    r.lag.push(Date.now());
    checkLag(id);
  } else if (/OutOfMemoryError/.test(text)) {
    addIssue(id, { key: 'oom', severity: 'error', area: 'console', title: 'Out of memory', detail: 'Java ran out of memory.', lines: [text], actions: [{ label: 'Raise memory', action: 'raise-memory' }] });
  } else if (/Mod loading has failed|Missing or unsupported mandatory dependencies|ModLoadingException|Incompatible mods found/.test(text)) {
    addIssue(id, { key: 'modload', severity: 'error', area: 'mods', title: 'Mods failed to load', detail: '', lines: [text], actions: [{ label: 'Show in console', action: 'show-console' }] });
  } else if (/You need to agree to the EULA/.test(text)) {
    addIssue(id, { key: 'eula', severity: 'error', area: 'console', title: 'Minecraft EULA not accepted', detail: 'Required to run a server.', actions: [{ label: 'Accept EULA', action: 'accept-eula' }] });
  } else if (/FAILED TO BIND TO PORT/i.test(text)) {
    addIssue(id, { key: 'port', severity: 'error', area: 'console', title: 'Port in use', detail: 'Another program is using this port.', actions: [{ label: 'Use a free port', action: 'free-port' }] });
  }
  if (level === 'ERROR' && entry.kind === 'log' && !cont) noteError(id, entry);
  pushLog(id, entry);
}

function emitPlayers(id) { emit('players', { serverId: id, players: playersList(rt(id)) }); }

// ---------- problems ----------
function addIssue(id, issue) {
  const r = rt(id);
  const existing = r.issues.find((i) => i.key === issue.key);
  if (existing) {
    Object.assign(existing, issue, { lines: [...(existing.lines || []), ...(issue.lines || [])].slice(-6), at: Date.now() });
  } else {
    r.issues.unshift({ id: crypto.randomUUID(), at: Date.now(), lines: [], actions: [], ...issue });
  }
  emit('issues', { serverId: id, issues: r.issues });
}

function dismissIssue(id, issueId) {
  const r = rt(id);
  r.issues = r.issues.filter((i) => i.id !== issueId);
  emit('issues', { serverId: id, issues: r.issues });
}

function clearIssues(id, keys) {
  const r = rt(id);
  r.issues = keys ? r.issues.filter((i) => !keys.includes(i.key)) : [];
  emit('issues', { serverId: id, issues: r.issues });
}

function noteError(id, entry) {
  const r = rt(id);
  r.errorTimes = (r.errorTimes || []).filter((t) => Date.now() - t < 5 * 60e3);
  r.errorTimes.push(Date.now());
  if (r.status !== 'online') return; // startup noise is common in modded servers
  addIssue(id, { key: 'errors', severity: 'warn', area: 'console', title: `${r.errorTimes.length} error${r.errorTimes.length === 1 ? '' : 's'} in the log`, detail: 'Last 5 min.', lines: [`${entry.time} ${entry.text}`], actions: [{ label: 'Show in console', action: 'show-console' }] });
}

function checkLag(id) {
  const r = rt(id);
  r.lag = r.lag.filter((t) => Date.now() - t < 5 * 60e3);
  if (r.lag.length < 3) return;
  const last = r.samples[r.samples.length - 1];
  const memHigh = last && last.memPct >= 0.9;
  addIssue(id, {
    key: 'lag', severity: memHigh ? 'error' : 'warn', area: 'console', title: 'Server is lagging',
    detail: `${r.lag.length} lag warnings in 5 min.${last ? ` Memory ${(last.mem / 1024 ** 3).toFixed(1)} / ${(last.memMax / 1024 ** 3).toFixed(0)} GB (${Math.round(last.memPct * 100)}%).` : ''}`,
    lines: r.logs.filter((l) => /Can't keep up/.test(l.text)).slice(-3).map((l) => `${l.time} ${l.text.replace(/^Can't keep up! Is the server overloaded\? /, '')}`),
    actions: memHigh ? [{ label: 'Raise memory', action: 'raise-memory' }, { label: 'Show in console', action: 'show-console' }] : [{ label: 'Show in console', action: 'show-console' }],
  });
}

// ---------- TPS ----------
function tpsCommand(server) {
  if (server.type === 'neoforge') return 'neoforge tps';
  if (server.type === 'forge') return 'forge tps';
  if (server.type === 'paper' || server.type === 'purpur') return 'tps';
  if (/^\d/.test(server.mc) && compareMc(server.mc, '1.20.3') >= 0) return 'tick query';
  return null;
}
const TPS_REPLY = /^\s*(?:§.)*\s*(?:TPS from last|Overall\b|Dim\b|Dimension\b|Mean tick time|Mean TPS|Average time per tick|Target tick rate|The game is running normally|The game is frozen|Percentiles|P50|P95|P99|Current Memory Usage|Ticking|Sprint|No sprint|Average tick time)/i;
function parseTps(id, text) {
  const r = rt(id);
  let m;
  if ((m = /Overall\s*:?\s*(?:Mean TPS:?\s*)?([\d.]+)\s*TPS/i.exec(text)) || (m = /Overall.*?Mean TPS:\s*([\d.]+)/i.exec(text))) r.tps = Math.min(20, Number(m[1]));
  // Paper: "1m, 5m, 15m"; Purpur adds 5s first. Values may carry color codes.
  else if ((m = /TPS from last [^:]*:\s*\*?([\d.]+)/i.exec(text.replace(/§./g, '')))) r.tps = Math.min(20, Number(m[1]));
  else if ((m = /Average time per tick:\s*([\d.]+)\s*ms/i.exec(text))) r.tps = Math.min(20, 1000 / Math.max(50, Number(m[1])));
}
async function startTpsPolling(id) {
  const r = rt(id);
  const server = await load(id).catch(() => null);
  if (!server) return;
  const cmd = tpsCommand(server);
  if (!cmd || r.tpsTimer) return;
  const poll = () => {
    if (r.status !== 'online' || !r.proc) return;
    r.suppressUntil = Date.now() + 1500;
    try { if (r.proc.stdin.writable) r.proc.stdin.write(cmd + '\n'); } catch {}
  };
  setTimeout(poll, 3000);
  r.tpsTimer = setInterval(poll, 15000);
}

// ---------- stats ----------
function startStats(id, memMaxBytes) {
  const r = rt(id);
  clearTimeout(r.statTimer);
  r.samples = [];
  // On Windows each sample starts PowerShell (WMIC is gone), so sample less often there.
  // A setTimeout chain means a slow sample can't overlap the next one.
  const every = process.platform === 'win32' ? 10000 : 3000;
  const proc = r.proc;
  const tick = async () => {
    if (!r.proc?.pid || r.proc !== proc) return;
    try {
      const s = await pidusage(r.proc.pid);
      const sample = { t: Date.now(), cpu: Math.min(100, s.cpu / os.cpus().length), mem: s.memory, memMax: memMaxBytes, memPct: s.memory / memMaxBytes, tps: r.tps };
      r.samples.push(sample);
      if (r.samples.length > SAMPLE_LIMIT) r.samples.shift();
      emit('stats', { serverId: id, sample });
    } catch {}
    if (r.proc === proc) r.statTimer = setTimeout(tick, every);
  };
  r.statTimer = setTimeout(tick, Math.min(every, 3000));
}
function stopTimers(id) {
  const r = rt(id);
  clearTimeout(r.statTimer); r.statTimer = null;
  clearInterval(r.tpsTimer); r.tpsTimer = null;
  if (r.proc?.pid) { try { pidusage.clear?.(r.proc.pid); } catch {} }
}

function setStatus(id, status) {
  const r = rt(id);
  if (r.status === status) return;
  r.status = status;
  emit('status', { serverId: id, status, startupSeconds: r.startupSeconds, startedAt: r.startedAt });
  emit('servers', {});
}

// ---------- start checks ----------
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '0.0.0.0');
  });
}
async function nextFreePort(from) {
  const used = new Set();
  for (const id of await listIds()) {
    const s = await load(id).catch(() => null);
    if (s) used.add(Number((await readProps(s))['server-port'] || 25565));
  }
  for (let p = from; p < from + 200; p++) if (!used.has(p) && (await portFree(p))) return p;
  return from + 1;
}

async function startChecks(server) {
  const problems = [];
  const props = await readProps(server);
  const eula = await fsp.readFile(path.join(server.dir, 'eula.txt'), 'utf8').catch(() => '');
  // Two copies of one mod: Fabric and Forge refuse to start, NeoForge loads one at random.
  if (TYPES[server.type]?.content === 'mods') {
    const items = await require('./content').list(server, 'mods', { online: false }).catch(() => []);
    const seen = new Map(); const dups = new Set();
    for (const it of items.filter((i) => i.enabled)) { const k = (it.ids || [])[0]; if (!k) continue; if (seen.has(k)) dups.add(it.title || k); else seen.set(k, it); }
    if (dups.size) problems.push({ severity: 'warn', title: `Duplicate mods: ${[...dups].slice(0, 3).join(', ')}${dups.size > 3 ? '…' : ''}`, detail: 'Two copies of the same mod.', fix: { label: 'Remove older copies', action: 'dedupe-mods' } });
  }
  // Mod jars in config/ (a workaround on some hosts) never load: offer to move them.
  const misplaced = (await fsp.readdir(path.join(server.dir, 'config')).catch(() => [])).filter((n) => /\.jar$/i.test(n));
  if (misplaced.length && TYPES[server.type]?.content === 'mods') problems.push({ severity: 'warn', title: `${misplaced.length} mod${misplaced.length === 1 ? '' : 's'} in the config folder`, detail: 'Mods only load from the mods folder.', fix: { label: 'Move to mods', action: 'move-config-jars' } });
  if (!/eula\s*=\s*true/i.test(eula)) problems.push({ severity: 'error', title: 'Minecraft EULA not accepted', detail: 'Required to run a server.', fix: { label: 'Accept EULA', action: 'accept-eula' }, link: 'https://aka.ms/MinecraftEULA' });
  const port = Number(props['server-port'] || 25565);
  if (!(await portFree(port))) {
    const free = await nextFreePort(port + 1);
    problems.push({ severity: 'warn', title: `Port ${port} in use`, detail: 'Another program is using it.', fix: { label: `Use ${free}`, action: 'set-port', args: { port: free } } });
  }
  const freeGb = os.freemem() / 1024 ** 3;
  const wantGb = server.memoryMb / 1024;
  if (wantGb > freeGb) {
    const fit = Math.max(1, Math.floor(freeGb));
    problems.push({ severity: 'warn', title: 'Low memory', detail: `${wantGb.toFixed(0)} GB set. ${freeGb.toFixed(1)} GB free on this PC.`, fix: { label: `Set to ${fit} GB`, action: 'set-memory', args: { memoryMb: fit * 1024 } } });
  }
  if (server.javaPath && !(await exists(server.javaPath))) problems.push({ severity: 'error', title: 'Java not found', detail: server.javaPath, fix: { label: 'Use automatic Java', action: 'auto-java' } });
  const kind = TYPES[server.type]?.content;
  if (kind) {
    try {
      const { checkMods } = require('./content');
      const { missing, clientOnly } = await checkMods(server, kind);
      const byNeed = new Map();
      const offFor = new Map();
      for (const m of missing) { byNeed.set(m.needs, [...(byNeed.get(m.needs) || []), m.mod]); if (m.offFile) offFor.set(m.needs, m.offFile); }
      for (const [needs, mods] of byNeed) problems.push({ severity: 'error', title: 'Missing dependency', detail: `${mods.slice(0, 2).join(', ')}${mods.length > 2 ? ` and ${mods.length - 2} more` : ''} ${mods.length === 1 ? 'needs' : 'need'} ${needs}.`, fix: offFor.has(needs) ? { label: `Turn on ${needs}`, action: 'enable-mod', args: { kind, file: offFor.get(needs) } } : { label: `Install ${needs}`, action: 'install-dep', args: { kind, modId: needs } } });
      if (clientOnly.length === 1) problems.push({ severity: 'error', title: 'Client-only mod', detail: `${clientOnly[0].mod} doesn't run on servers.`, fix: { label: `Disable ${clientOnly[0].mod}`, action: 'disable-mod', args: { kind, file: clientOnly[0].file } } });
      else if (clientOnly.length > 1) problems.push({ severity: 'error', title: `${clientOnly.length} client-only mods`, detail: `${clientOnly.slice(0, 2).map((c) => c.mod).join(', ')} and ${clientOnly.length - 2 > 0 ? `${clientOnly.length - 2} more` : 'others'}.`.replace(' and others.', '.'), fix: { label: 'Disable all', action: 'disable-mods', args: { kind, files: clientOnly.map((c) => c.file) } } });
    } catch (e) { console.error('mod check failed', e); }
  }
  return problems;
}

// ---------- start / stop ----------
/** Split JVM flags like a shell would: quotes group words with spaces. */
function splitArgs(str) {
  const out = []; let cur = ''; let q = null; let any = false;
  for (const ch of String(str || '')) {
    if (q) { if (ch === q) q = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; any = true; continue; }
    if (/\s/.test(ch)) { if (cur || any) out.push(cur); cur = ''; any = false; continue; }
    cur += ch;
  }
  if (cur || any) out.push(cur);
  return out;
}
/** "Copy as path" in Explorer wraps paths in quotes. */
const unquote = (p) => String(p || '').trim().replace(/^"(.*)"$/, '$1');

async function start(id, { skipChecks = false } = {}) {
  const server = await load(id);
  const r = rt(id);
  // Claim the start before any await, so a double click or a wake racing a manual start can't spawn twice.
  if (r.proc || r.starting) throw httpError(409, 'Already running.');
  if (r.busy) throw httpError(409, `Wait for ${r.busy} to finish.`);
  r.starting = true; r.cancelStart = false;
  try {
    await require('./sleep').release(id); // wake-on-join holds the port while the server is off
    if (!skipChecks) {
      const problems = await startChecks(server);
      if (problems.length) { setTimeout(() => require('./sleep').arm(id).catch(() => {}), 0); return { started: false, problems }; }
    }
    r.stopRequested = false;
    r.players.clear(); emitPlayers(id);
    r.lag = []; r.errorTimes = []; r.tps = null; r.startupSeconds = null;
    clearIssues(id, ['lag', 'errors', 'crash', 'oom', 'modload', 'port', 'eula']);
    setStatus(id, 'starting');
    r.startedAt = Date.now();
    let java;
    try {
      java = unquote(server.javaPath) || (await ensureJava(server.javaVersion || server.javaMajor || 21, (m) => panelLog(id, m)));
    } catch (e) {
      panelLog(id, e.message, 'ERROR');
      setStatus(id, 'offline');
      throw e;
    }
    if (r.cancelStart) { panelLog(id, 'Start cancelled'); setStatus(id, 'offline'); return { started: false, cancelled: true }; }
    const mem = Math.max(512, Number(server.memoryMb) || 4096);
    const args = [`-Xms${Math.min(mem, 1024)}M`, `-Xmx${mem}M`, ...splitArgs(server.jvmArgs)];
    if (server.launch?.kind === 'args' && Array.isArray(server.launch.args)) args.push(...server.launch.args);
    else args.push('-jar', server.launch?.jar || 'server.jar');
    args.push('nogui');
    panelLog(id, `Starting with ${(mem / 1024).toFixed(mem % 1024 ? 1 : 0)} GB memory`);
    let proc;
    try {
      proc = spawn(java, args, { cwd: server.dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      // Synchronous failures: a .bat as java on Windows, bad characters in the path.
      panelLog(id, `Could not start Java: ${e.message}`, 'ERROR');
      setStatus(id, 'offline');
      throw httpError(400, `Could not start Java: ${e.message}`);
    }
    r.proc = proc;
    proc.stdin.on('error', () => {}); // EPIPE when the server exits mid-write
    readline.createInterface({ input: proc.stdout }).on('line', (l) => handleLine(id, l));
    readline.createInterface({ input: proc.stderr }).on('line', (l) => handleLine(id, l));
    startStats(id, mem * 1024 * 1024);
    proc.on('error', (e) => {
      panelLog(id, `Could not start Java: ${e.message}`, 'ERROR');
      // A spawn that never started emits 'error' and no 'exit'.
      if (!proc.pid && r.proc === proc) { r.stopRequested = true; r.restartAfterStop = false; onExit(id, null, 'spawn failed'); }
    });
    proc.on('exit', (code, signal) => { if (r.proc === proc) onExit(id, code, signal); });
    return { started: true };
  } catch (e) {
    if (r.status === 'starting' && !r.proc) setStatus(id, 'offline');
    throw e;
  } finally {
    r.starting = false;
  }
}

const JVM_FATAL = /Invalid or corrupt jarfile|Unable to access jarfile|Could not find or load main class|UnsupportedClassVersionError|has been compiled by a more recent version|Error occurred during initialization of VM|Could not reserve enough space|FAILED TO BIND TO PORT/i;
async function onExit(id, code, signal) {
  const r = rt(id);
  r.proc = null;
  stopTimers(id);
  r.players.clear(); emitPlayers(id);
  const expected = r.stopRequested;
  // Exit code 0 during startup (world locked, bad config) is a failed start, not a clean stop.
  if (expected || (code === 0 && r.status !== 'starting')) {
    // A kill isn't a clean stop: say so, since the world may not have saved.
    if (r.forced) { r.forced = false; panelLog(id, 'Server force-stopped. Unsaved progress may be lost.', 'WARN'); } else panelLog(id, 'Server stopped');
    setStatus(id, 'offline');
    if (r.restartAfterStop) { r.restartAfterStop = false; start(id, { skipChecks: true }).catch(() => {}); }
    return;
  }
  panelLog(id, `Server crashed (exit code ${code ?? signal})`, 'ERROR');
  setStatus(id, 'crashed');
  const server = await load(id).catch(() => null);
  if (!server) return;
  const report = await latestCrashReport(server, r.startedAt);
  const actions = [];
  if (report?.suspects?.length) {
    try {
      const { list } = require('./content');
      const kind = TYPES[server.type]?.content || 'mods';
      const items = await list(server, kind, { online: false });
      for (const s of report.suspects.slice(0, 2)) {
        const it = items.find((i) => i.enabled && (i.ids || []).includes(s.id));
        if (it) actions.push({ label: `Disable ${it.title}`, action: 'disable-mod', args: { kind, file: it.file } });
      }
    } catch {}
  }
  actions.push({ label: 'Start', action: 'start' });
  if (report) actions.push({ label: 'Crash report', action: 'open-file', args: { path: report.rel } });
  addIssue(id, {
    key: 'crash', severity: 'error', area: report?.suspects?.length ? 'mods' : 'console', title: 'Server crashed',
    detail: report?.suspects?.length ? `Suspected: ${report.suspects.map((s) => s.name).join(', ')}.` : report?.description || `Exit code ${code ?? signal}.`,
    // This run only, and Java's own fatal lines (corrupt jar, wrong Java) even though they log as plain text.
    lines: r.logs.filter((l) => l.t >= (r.startedAt || 0) && l.kind !== 'panel' && !l.cont && (l.level === 'ERROR' || JVM_FATAL.test(l.text))).slice(-3).map((l) => `${l.time} ${l.text}`), actions,
  });
  // Auto restart, at most 3 times in 10 minutes.
  r.crashes = r.crashes.filter((t) => Date.now() - t < 10 * 60e3);
  if (server.autoRestart && r.crashes.length < 3) {
    r.crashes.push(Date.now());
    panelLog(id, 'Restarting in 10s');
    setTimeout(() => start(id, { skipChecks: true }).catch(() => {}), 10000);
  }
}

async function latestCrashReport(server, since) {
  const dir = path.join(server.dir, 'crash-reports');
  let files = [];
  try { files = await fsp.readdir(dir); } catch { return null; }
  let best = null;
  for (const f of files) {
    const st = await fsp.stat(path.join(dir, f)).catch(() => null);
    if (st && st.mtimeMs >= (since || 0) - 1000 && (!best || st.mtimeMs > best.mtime)) best = { f, mtime: st.mtimeMs };
  }
  if (!best) return null;
  const text = await fsp.readFile(path.join(dir, best.f), 'utf8').catch(() => '');
  const suspects = [];
  const sm = /Suspected Mods?:\s*([\s\S]*?)\n\s*\n/.exec(text);
  if (sm) for (const m of sm[1].matchAll(/^\s*(.+?) \(([a-z0-9_\-]+)\)/gm)) suspects.push({ name: m[1].trim(), id: m[2] });
  const description = (/^Description:\s*(.+)$/m.exec(text) || [])[1];
  return { rel: `crash-reports/${best.f}`, suspects, description };
}

async function stop(id, { keepRestart = false } = {}) {
  const r = rt(id);
  if (!keepRestart) r.restartAfterStop = false;
  if (!r.proc) { if (r.starting) r.cancelStart = true; else setStatus(id, 'offline'); return; }
  r.stopRequested = true;
  setStatus(id, 'stopping');
  try { if (r.proc.stdin.writable) r.proc.stdin.write('stop\n'); } catch {}
  const proc = r.proc;
  // Big modded worlds on slow disks can take minutes to save; only force after 5 quiet-ish minutes.
  setTimeout(() => { if (r.proc === proc) { panelLog(id, 'Stop took over 5 minutes. Forcing.', 'WARN'); r.forced = true; proc.kill('SIGKILL'); } }, 300000);
}

async function restart(id) {
  const r = rt(id);
  if (!r.proc) return start(id, { skipChecks: true });
  r.restartAfterStop = true;
  await stop(id, { keepRestart: true });
  return { started: true };
}

function kill(id) {
  const r = rt(id);
  r.restartAfterStop = false;
  if (r.proc) { r.stopRequested = true; r.forced = true; r.proc.kill('SIGKILL'); } else if (r.starting) r.cancelStart = true;
}

function command(id, cmd) {
  const r = rt(id);
  if (!r.proc) throw httpError(409, 'Server is offline.');
  cmd = String(cmd ?? '').replace(/^\//, '').replace(/[\r\n]+/g, ' ').trim();
  if (!cmd) return;
  pushLog(id, { t: Date.now(), time: new Date().toTimeString().slice(0, 8), level: 'INFO', kind: 'command', text: cmd });
  if (!r.proc.stdin.writable) throw httpError(409, 'Server is not accepting commands.');
  r.proc.stdin.write(cmd + '\n');
}

/** Send a command and resolve when a matching log line appears (or after timeout). */
function commandAndWait(id, cmd, match, timeout = 15000) {
  return new Promise((resolve) => {
    const onEvent = (ev) => {
      if (ev.type === 'log' && ev.serverId === id && match.test(ev.entry.text)) done(true);
    };
    const done = (ok) => { bus.off('event', onEvent); clearTimeout(t); resolve(ok); };
    const t = setTimeout(() => done(false), timeout);
    bus.on('event', onEvent);
    try { command(id, cmd); } catch { done(false); }
  });
}

const isRunning = (id) => !!(rt(id).proc || rt(id).starting);
const runningIds = () => [...runtime.keys()].filter(isRunning);

async function stopAll() {
  const ids = [...runtime.keys()].filter(isRunning);
  await Promise.all(ids.map((id) => new Promise((resolve) => {
    const r = rt(id);
    if (!r.proc) { stop(id); return resolve(); }
    r.proc.once('exit', resolve);
    stop(id);
    setTimeout(resolve, 310000); // longer than stop()'s 5 min force-kill, so saves can finish
  })));
}

module.exports = {
  listIds, load, saveMeta, newId, summary, details, readProps, updateProperties, lanAddress,
  start, stop, restart, kill, command, commandAndWait, isRunning, runningIds, stopAll, withBusy, wakeOn, idleMinutes, startChecks, nextFreePort,
  addIssue, dismissIssue, clearIssues, panelLog, rt, setStatus, metaFile,
};
