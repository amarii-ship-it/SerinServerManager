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
  for (const n of names) if (await exists(metaFile(path.join(DIRS.servers, n)))) ids.push(n);
  return ids;
}

async function load(id) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw httpError(404, 'No such server.');
  const dir = path.join(DIRS.servers, id);
  const meta = await readJson(metaFile(dir), null);
  if (!meta) throw httpError(404, 'No such server.');
  return { ...meta, id, dir };
}

async function saveMeta(server) {
  const { dir, ...meta } = server;
  await writeJson(metaFile(dir), meta);
  emit('servers', {});
}

async function newId(name) {
  const base = slugify(name);
  let id = base;
  for (let i = 2; await exists(path.join(DIRS.servers, id)); i++) id = `${base}-${i}`;
  return id;
}

async function readProps(server) {
  try { return parseProperties(await fsp.readFile(path.join(server.dir, 'server.properties'), 'utf8')); } catch { return {}; }
}

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)) return a.address;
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
    autoRestart: !!server.autoRestart, wakeOnJoin: !!server.wakeOnJoin, idleStopMinutes: Number(server.idleStopMinutes) || 0, asleep: require('./sleep').asleep(server.id), banner: server.banner || 'random', backupEveryHours: server.backupEveryHours || 0, backupKeep: server.backupKeep || 10,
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
  if (Date.now() < r.suppressUntil && /tps|tick|mspt|ms\/tick|Overall|Dim |running normally|Percentiles|frozen|sprint/i.test(text)) { parseTps(id, text); return; }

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
function parseTps(id, text) {
  const r = rt(id);
  let m;
  if ((m = /Overall\s*:?\s*(?:Mean TPS:?\s*)?([\d.]+)\s*TPS/i.exec(text)) || (m = /Overall.*?Mean TPS:\s*([\d.]+)/i.exec(text))) r.tps = Math.min(20, Number(m[1]));
  else if ((m = /TPS from last 1m, 5m, 15m:\s*\*?([\d.]+)/i.exec(text))) r.tps = Math.min(20, Number(m[1]));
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
    try { r.proc.stdin.write(cmd + '\n'); } catch {}
  };
  setTimeout(poll, 3000);
  r.tpsTimer = setInterval(poll, 15000);
}

// ---------- stats ----------
function startStats(id, memMaxBytes) {
  const r = rt(id);
  clearInterval(r.statTimer);
  r.samples = [];
  r.statTimer = setInterval(async () => {
    if (!r.proc?.pid) return;
    try {
      const s = await pidusage(r.proc.pid);
      const sample = { t: Date.now(), cpu: Math.min(100, s.cpu / os.cpus().length), mem: s.memory, memMax: memMaxBytes, memPct: s.memory / memMaxBytes, tps: r.tps };
      r.samples.push(sample);
      if (r.samples.length > SAMPLE_LIMIT) r.samples.shift();
      emit('stats', { serverId: id, sample });
    } catch {}
  }, 3000);
}
function stopTimers(id) {
  const r = rt(id);
  clearInterval(r.statTimer); r.statTimer = null;
  clearInterval(r.tpsTimer); r.tpsTimer = null;
  pidusage.clear?.();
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
      for (const m of missing) byNeed.set(m.needs, [...(byNeed.get(m.needs) || []), m.mod]);
      for (const [needs, mods] of byNeed) problems.push({ severity: 'error', title: 'Missing dependency', detail: `${mods.slice(0, 2).join(', ')}${mods.length > 2 ? ` and ${mods.length - 2} more` : ''} ${mods.length === 1 ? 'needs' : 'need'} ${needs}.`, fix: { label: `Find ${needs}`, action: 'find-mod', args: { query: needs } } });
      if (clientOnly.length === 1) problems.push({ severity: 'error', title: 'Client-only mod', detail: `${clientOnly[0].mod} doesn't run on servers.`, fix: { label: `Disable ${clientOnly[0].mod}`, action: 'disable-mod', args: { kind, file: clientOnly[0].file } } });
      else if (clientOnly.length > 1) problems.push({ severity: 'error', title: `${clientOnly.length} client-only mods`, detail: `${clientOnly.slice(0, 2).map((c) => c.mod).join(', ')} and ${clientOnly.length - 2 > 0 ? `${clientOnly.length - 2} more` : 'others'}.`.replace(' and others.', '.'), fix: { label: 'Disable all', action: 'disable-mods', args: { kind, files: clientOnly.map((c) => c.file) } } });
    } catch (e) { console.error('mod check failed', e); }
  }
  return problems;
}

// ---------- start / stop ----------
async function start(id, { skipChecks = false } = {}) {
  const server = await load(id);
  const r = rt(id);
  if (r.proc) throw httpError(409, 'Already running.');
  await require('./sleep').release(id); // wake-on-join holds the port while the server is off
  if (!skipChecks) {
    const problems = await startChecks(server);
    if (problems.length) return { started: false, problems };
  }
  r.stopRequested = false;
  r.players.clear(); emitPlayers(id);
  r.lag = []; r.errorTimes = []; r.tps = null; r.startupSeconds = null;
  clearIssues(id, ['lag', 'errors', 'crash', 'oom', 'modload', 'port', 'eula']);
  setStatus(id, 'starting');
  r.startedAt = Date.now();
  let java;
  try {
    java = server.javaPath || (await ensureJava(server.javaVersion || server.javaMajor || 21, (m) => panelLog(id, m)));
  } catch (e) {
    panelLog(id, e.message, 'ERROR');
    setStatus(id, 'offline');
    throw e;
  }
  const mem = Math.max(512, Number(server.memoryMb) || 4096);
  const args = [`-Xms${Math.min(mem, 1024)}M`, `-Xmx${mem}M`, ...(server.jvmArgs ? server.jvmArgs.split(/\s+/).filter(Boolean) : [])];
  if (server.launch?.kind === 'args') args.push(...server.launch.args);
  else args.push('-jar', server.launch?.jar || 'server.jar');
  args.push('nogui');
  panelLog(id, `Starting with ${(mem / 1024).toFixed(mem % 1024 ? 1 : 0)} GB memory`);
  const proc = spawn(java, args, { cwd: server.dir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  r.proc = proc;
  readline.createInterface({ input: proc.stdout }).on('line', (l) => handleLine(id, l));
  readline.createInterface({ input: proc.stderr }).on('line', (l) => handleLine(id, l));
  startStats(id, mem * 1024 * 1024);
  proc.on('error', (e) => { panelLog(id, `Could not start Java: ${e.message}`, 'ERROR'); });
  proc.on('exit', (code, signal) => onExit(id, code, signal));
  return { started: true };
}

async function onExit(id, code, signal) {
  const r = rt(id);
  r.proc = null;
  stopTimers(id);
  r.players.clear(); emitPlayers(id);
  const expected = r.stopRequested;
  if (expected || code === 0) {
    panelLog(id, 'Server stopped');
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
    lines: r.logs.filter((l) => l.level === 'ERROR' && !l.cont && l.kind !== 'panel').slice(-3).map((l) => `${l.time} ${l.text}`), actions,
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

async function stop(id) {
  const r = rt(id);
  if (!r.proc) { setStatus(id, 'offline'); return; }
  r.stopRequested = true;
  setStatus(id, 'stopping');
  try { r.proc.stdin.write('stop\n'); } catch {}
  const proc = r.proc;
  setTimeout(() => { if (r.proc === proc) { panelLog(id, 'Stop timed out. Forcing.', 'WARN'); proc.kill('SIGKILL'); } }, 90000);
}

async function restart(id) {
  const r = rt(id);
  if (!r.proc) return start(id, { skipChecks: true });
  r.restartAfterStop = true;
  await stop(id);
  return { started: true };
}

function kill(id) {
  const r = rt(id);
  if (r.proc) { r.stopRequested = true; r.proc.kill('SIGKILL'); }
}

function command(id, cmd) {
  const r = rt(id);
  if (!r.proc) throw httpError(409, 'Server is offline.');
  cmd = String(cmd).replace(/^\//, '').replace(/[\r\n]+/g, ' ').trim();
  if (!cmd) return;
  pushLog(id, { t: Date.now(), time: new Date().toTimeString().slice(0, 8), level: 'INFO', kind: 'command', text: cmd });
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

const isRunning = (id) => !!rt(id).proc;
const runningIds = () => [...runtime.keys()].filter(isRunning);

async function stopAll() {
  const ids = [...runtime.keys()].filter(isRunning);
  await Promise.all(ids.map((id) => new Promise((resolve) => {
    const r = rt(id);
    r.proc.once('exit', resolve);
    stop(id);
    setTimeout(resolve, 100000); // longer than stop()'s 90 s force-kill, so saves can finish
  })));
}

module.exports = {
  listIds, load, saveMeta, newId, summary, details, readProps, updateProperties, lanAddress,
  start, stop, restart, kill, command, commandAndWait, isRunning, runningIds, stopAll, startChecks, nextFreePort,
  addIssue, dismissIssue, clearIssues, panelLog, rt, setStatus, metaFile,
};
