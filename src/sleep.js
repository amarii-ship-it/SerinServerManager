'use strict';
// Wake on join: while a server is off, Serin answers on its port. The server list shows it as
// asleep, and a join attempt starts it. Also stops servers that sit empty too long.
const net = require('net');
const fs = require('fs');
const path = require('path');
const { bus } = require('./events');
const servers = require('./servers');

const listeners = new Map(); // id -> { srv, port, host }
const errors = new Map(); // id -> why the last arm failed
const lastWake = new Map();
const onlineSince = new Map();
const lastActive = new Map();

// ---------- Minecraft protocol, just enough for status and login ----------
function readVarInt(buf, pos) {
  let n = 0, shift = 0, b;
  do {
    if (pos >= buf.length) return null;
    b = buf[pos++];
    n |= (b & 0x7f) << shift;
    shift += 7;
    if (shift > 35) throw new Error('bad varint');
  } while (b & 0x80);
  return [n, pos];
}
function varInt(n) {
  const out = [];
  n >>>= 0;
  do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n);
  return Buffer.from(out);
}
const mcString = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varInt(b.length), b]); };
const packet = (id, ...parts) => { const body = Buffer.concat([varInt(id), ...parts]); return Buffer.concat([varInt(body.length), body]); };
function readString(buf, pos) {
  const r = readVarInt(buf, pos);
  if (!r) return null;
  const [len, p] = r;
  if (p + len > buf.length) return null;
  return [buf.toString('utf8', p, p + len), p + len];
}

async function statusJson(server, protocol) {
  const props = await servers.readProps(server).catch(() => ({}));
  const motd = String(props.motd || server.name).split(/\\n|\n/)[0];
  const out = {
    version: { name: server.mc || 'Minecraft', protocol },
    players: { max: Number(props['max-players'] || 20), online: 0, sample: [] },
    description: { text: `${motd}\n§7asleep. join to start it` },
  };
  try { out.favicon = 'data:image/png;base64,' + fs.readFileSync(path.join(server.dir, 'server-icon.png')).toString('base64'); } catch {}
  return out;
}

// Minutes until it's likely up: last startup time rounded up, else 2.
function startingText(id, server) {
  const secs = servers.rt(id).startupSeconds || server.lastStartupSeconds;
  const m = secs ? Math.max(1, Math.ceil(secs / 60)) : 2;
  return `starting now. check again in ~${m} minute${m === 1 ? '' : 's'}`;
}

async function whitelisted(server, name) {
  const props = await servers.readProps(server).catch(() => ({}));
  if (String(props['white-list']) !== 'true') return true;
  try { return JSON.parse(fs.readFileSync(path.join(server.dir, 'whitelist.json'), 'utf8')).some((p) => String(p.name).toLowerCase() === name.toLowerCase()); } catch { return false; }
}

// Reply first, then start: the client gives up if the answer waits on startup.
async function onLogin(id, name) {
  const server = await servers.load(id);
  if (!(await whitelisted(server, name))) return { msg: 'you\'re not on the whitelist' };
  if (servers.isRunning(id) || Date.now() - (lastWake.get(id) || 0) < 30000) return { msg: startingText(id, server) };
  lastWake.set(id, Date.now());
  return {
    msg: startingText(id, server),
    after: async () => {
      servers.panelLog(id, `${name} tried to join. Starting.`);
      try {
        const r = await servers.start(id);
        if (r && r.started === false) { lastWake.delete(id); servers.panelLog(id, `Couldn't start: ${(r.problems || []).map((p) => p.title).join(', ')}`, 'WARN'); arm(id); }
      } catch (e) { lastWake.delete(id); servers.panelLog(id, `Couldn't start: ${e.message}`, 'WARN'); arm(id); }
    },
  };
}

// Send the last packet, then reset instead of a normal close. A normal close from our side
// leaves TIME_WAIT entries on the game port, which Java on Windows can refuse to bind next to.
function closeHard(sock, data, after) {
  sock.write(data, () => {
    setTimeout(() => {
      if (typeof sock.resetAndDestroy === 'function') sock.resetAndDestroy(); else sock.destroy();
      after?.();
    }, 300);
  });
}

function handle(id, sock) {
  let buf = Buffer.alloc(0);
  let state = 0; let protocol = 0;
  sock.setTimeout(10000, () => sock.destroy());
  sock.on('error', () => {});
  sock.on('data', async (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length > 8192) return sock.destroy();
    if (state === 0 && buf[0] === 0xfe) return sock.destroy(); // legacy ping
    try {
      for (;;) {
        const lr = readVarInt(buf, 0);
        if (!lr) return;
        const [len, start] = lr;
        if (buf.length < start + len) return;
        const body = buf.subarray(start, start + len);
        buf = buf.subarray(start + len);
        const ir = readVarInt(body, 0);
        if (!ir) return sock.destroy();
        const [pid, p0] = ir;
        if (state === 0 && pid === 0) {
          const [proto, p1] = readVarInt(body, p0);
          const [, p2] = readString(body, p1);
          const [next] = readVarInt(body, p2 + 2);
          protocol = proto; state = next === 1 ? 1 : 2;
        } else if (state === 1 && pid === 0) {
          const server = await servers.load(id);
          sock.write(packet(0, mcString(JSON.stringify(await statusJson(server, protocol)))));
        } else if (state === 1 && pid === 1) {
          closeHard(sock, packet(1, body.subarray(p0)));
        } else if (state === 2 && pid === 0) {
          const name = (readString(body, p0) || ['player'])[0];
          const { msg, after } = await onLogin(id, name);
          closeHard(sock, packet(0, mcString(JSON.stringify({ text: msg }))), after);
          return;
        } else return sock.destroy();
      }
    } catch { sock.destroy(); }
  });
}

// ---------- listener lifecycle ----------
async function wanted(id) {
  if (bus.frozen) return null;
  // Only while truly off: during "starting" (Java download, checks) the real server needs the port.
  const st = servers.rt(id).status;
  if (st !== 'offline' && st !== 'crashed') return null;
  const s = await servers.load(id).catch(() => null);
  if (!s || !servers.wakeOn(s) || servers.isRunning(id)) return null;
  const props = await servers.readProps(s).catch(() => ({}));
  // No server-ip: listen on '::', which takes IPv4 and IPv6 like the real server does.
  // "localhost" often resolves to ::1 on Windows, and a 0.0.0.0 listener refuses it.
  return { port: Number(props['server-port'] || 25565), host: props['server-ip'] || '::' };
}

/** Free the port before the real server starts. */
function release(id) {
  const l = listeners.get(id);
  if (!l) return Promise.resolve();
  listeners.delete(id);
  bus.emit('event', { type: 'servers' });
  return new Promise((resolve) => l.srv.close(() => resolve()));
}

/** Listen if the server wants wake on join and is off; follow port changes. */
async function arm(id) {
  const want = await wanted(id);
  const have = listeners.get(id);
  if (have && (!want || have.port !== want.port || have.asked !== want.host)) await release(id);
  if (!want || listeners.get(id)) return;
  const srv = net.createServer((sock) => handle(id, sock));
  const entry = { srv, ...want, asked: want.host };
  listeners.set(id, entry);
  let triedV4 = false;
  srv.on('error', (e) => {
    // Machines without IPv6 can't bind '::'; fall back to IPv4 only.
    if (want.host === '::' && !triedV4 && ['EAFNOSUPPORT', 'EADDRNOTAVAIL', 'EINVAL'].includes(e.code)) { triedV4 = true; entry.host = '0.0.0.0'; srv.listen(want.port, '0.0.0.0'); return; }
    if (listeners.get(id) === entry) listeners.delete(id);
    servers.panelLog(id, `Wake on join can't use port ${want.port}: ${e.code || e.message}`, 'WARN');
    errors.set(id, e.code === 'EADDRINUSE' ? `port ${want.port} is in use` : (e.code || e.message));
    bus.emit('event', { type: 'servers' });
  });
  srv.on('listening', () => {
    errors.delete(id);
    servers.panelLog(id, `Asleep. Waiting for a join on port ${want.port}.`);
    bus.emit('event', { type: 'servers' });
  });
  srv.listen(want.port, want.host);
}
const asleep = (id) => listeners.has(id);

// ---------- stop when empty ----------
async function idleTick() {
  for (const id of await servers.listIds()) {
    const r = servers.rt(id);
    if (r.status !== 'online') continue;
    if (r.players.size) { lastActive.set(id, Date.now()); continue; }
    const s = await servers.load(id).catch(() => null);
    const mins = s ? servers.idleMinutes(s) : 0;
    if (!mins) continue;
    const since = Math.max(lastActive.get(id) || 0, onlineSince.get(id) || Date.now());
    if (Date.now() - since >= mins * 60000) {
      servers.panelLog(id, `Nobody online for ${mins} minutes. Stopping.`);
      lastActive.delete(id);
      servers.stop(id).catch(() => {});
    }
  }
}

function start() {
  bus.on('event', (ev) => {
    if (ev.type !== 'status') return;
    if (ev.status === 'online') { onlineSince.set(ev.serverId, Date.now()); if (ev.startupSeconds) servers.load(ev.serverId).then((s) => { s.lastStartupSeconds = ev.startupSeconds; return servers.saveMeta(s); }).catch(() => {}); }
    if (ev.status === 'crashed') lastWake.delete(ev.serverId); // a crash shouldn't keep telling joiners "starting now"
    if (ev.status === 'offline' || ev.status === 'crashed') setTimeout(() => arm(ev.serverId).catch(() => {}), 1500);
  });
  servers.listIds().then((ids) => ids.forEach((id) => arm(id).catch(() => {}))).catch(() => {});
  setInterval(() => idleTick().catch(() => {}), 20000).unref?.(); // checked often so the stop lands near the set time
  setInterval(() => {
    servers.listIds().then((ids) => ids.forEach((id) => arm(id).catch(() => {}))).catch(() => {});
  }, 60000).unref?.();
}

async function releaseAll() { await Promise.all([...listeners.keys()].map(release)); }

const anyAsleep = () => listeners.size > 0;

const wakeError = (id) => errors.get(id) || null;

module.exports = { start, arm, release, releaseAll, asleep, anyAsleep, wakeError };
