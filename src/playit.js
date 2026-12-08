'use strict';
// playit.gg tunnels, built in: link a playit account once, then "Share" a server to get an address
// friends can join from anywhere. Serin runs playit's own agent (playitd.exe, signed, from the
// official GitHub release) in the background with this install's secret.
// API shapes follow playit-agent's api_client (POST JSON, {status, data}, "Agent-Key" auth).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { DIRS, readJson, writeJson, download, httpError } = require('./util');
const servers = require('./servers');

const API = process.env.SERIN_PLAYIT_API || 'https://api.playit.gg'; // override only for tests
const SUPPORTED = process.platform === 'win32' || !!process.env.SERIN_PLAYIT_API;
const AGENT_VERSION = 'v2.1.0';
const AGENT_URL = `https://github.com/playit-cloud/playit-agent/releases/download/${AGENT_VERSION}/playitd-windows-x86_64-signed.exe`;
const FILE = path.join(DIRS.data, 'playit.json');
const AGENT_DIR = path.join(DIRS.runtime, 'playit');
const AGENT_BIN = path.join(AGENT_DIR, `playitd-${AGENT_VERSION}.exe`);

// The secret is sealed with the OS keychain inside Electron, like the Modrinth token.
let safe = null;
try { const e = require('electron'); if (typeof e === 'object' && e.safeStorage) safe = e.safeStorage; } catch {}
const seal = (t) => (safe?.isEncryptionAvailable() ? { enc: safe.encryptString(t).toString('base64') } : { plain: t });
const unseal = (s) => (s?.enc ? safe.decryptString(Buffer.from(s.enc, 'base64')) : s?.plain || null);

const load = () => readJson(FILE, {});
const save = (d) => writeJson(FILE, d);
async function secret() { try { return unseal((await load()).secret); } catch { return null; } }

async function call(pathname, body, key) {
  let res;
  try {
    res = await fetch(API + pathname, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Agent-Key ${key}` } : {}) }, body: JSON.stringify(body || {}) });
  } catch { throw httpError(502, 'Can\'t reach playit.gg. Check your internet connection.'); }
  if (res.status === 429) throw httpError(429, 'playit.gg is busy. Try again in a minute.');
  const out = await res.json().catch(() => null);
  if (out?.status === 'success') return out.data;
  const why = typeof out?.data === 'string' ? out.data : out?.data?.message || JSON.stringify(out?.data || out);
  throw httpError(res.status >= 400 ? res.status : 400, `playit.gg: ${why}`);
}

// ---------- linking ----------
let claim = null; // { code, url, state, error }
async function startLink() {
  if (!SUPPORTED) throw httpError(400, 'Sharing is Windows only for now.');
  const code = crypto.randomBytes(5).toString('hex');
  claim = { code, url: `https://playit.gg/claim/${code}`, state: 'waiting', error: null };
  pollClaim(claim).catch(() => {});
  return { url: claim.url };
}
async function pollClaim(c) {
  const until = Date.now() + 15 * 60e3;
  while (claim === c && Date.now() < until) {
    try {
      const r = await call('/claim/setup', { code: c.code, agent_type: 'self-managed', version: 'Serin Server Manager' });
      if (r === 'UserRejected') { c.state = 'failed'; c.error = 'Cancelled on playit.gg.'; return; }
      if (r === 'UserAccepted') {
        const { secret_key: key } = await call('/claim/exchange', { code: c.code });
        const run = await call('/agents/rundata', {}, key);
        await save({ ...(await load()), secret: seal(key), agentId: run.agent_id, tunnels: {} });
        c.state = 'linked';
        startAgent().catch(() => {});
        return;
      }
    } catch (e) { c.error = e.message; }
    await new Promise((r) => setTimeout(r, 2500));
  }
  if (claim === c && c.state === 'waiting') { c.state = 'failed'; c.error = 'The link expired. Try again.'; }
}
async function unlink() {
  stopAgent();
  claim = null;
  await save({});
  return { linked: false };
}

// ---------- the agent process ----------
let agent = null; let wantAgent = false; let restarts = 0;
async function ensureAgentBinary() {
  if (fs.existsSync(AGENT_BIN)) return AGENT_BIN;
  await fsp.mkdir(AGENT_DIR, { recursive: true });
  await download(AGENT_URL, AGENT_BIN);
  return AGENT_BIN;
}
async function startAgent() {
  if (process.platform !== 'win32') return;
  const key = await secret();
  if (!key || agent) return;
  wantAgent = true;
  const bin = await ensureAgentBinary();
  const log = path.join(AGENT_DIR, 'playitd.log');
  // Own pipe name, so it never collides with a separately installed playit app.
  agent = spawn(bin, ['--secret', key, '--socket-path', '\\\\.\\pipe\\serin-playitd', '-l', log], { windowsHide: true, stdio: 'ignore' });
  agent.on('error', () => {});
  agent.on('exit', () => {
    agent = null;
    if (wantAgent && restarts < 20) { restarts++; setTimeout(() => startAgent().catch(() => {}), Math.min(60000, 2000 * restarts)); }
  });
  setTimeout(() => { if (agent) restarts = 0; }, 60000);
}
function stopAgent() { wantAgent = false; if (agent) { try { agent.kill(); } catch {} agent = null; } }

// ---------- tunnels ----------
async function linked() { const k = await secret(); if (!k) throw httpError(409, 'Link playit.gg first.'); return k; }
async function share(id) {
  const key = await linked();
  const server = await servers.load(id);
  const port = Number((await servers.readProps(server))['server-port'] || 25565);
  const d = await load();
  const existing = d.tunnels?.[id];
  if (existing && existing.localPort === port) return status(id);
  if (existing) await call('/tunnels/delete', { tunnel_id: existing.id }, key).catch(() => {});
  const created = await call('/tunnels/create', {
    name: `Serin ${server.name}`.slice(0, 60), tunnel_type: 'minecraft-java', port_type: 'tcp', port_count: 1,
    origin: { type: 'agent', data: { agent_id: d.agentId, local_ip: '127.0.0.1', local_port: port } },
    enabled: true, alloc: null, firewall_id: null, proxy_protocol: null,
  }, key);
  d.tunnels = { ...(d.tunnels || {}), [id]: { id: created.id, localPort: port, address: null } };
  await save(d);
  await startAgent();
  return status(id);
}
async function unshare(id) {
  const key = await linked();
  const d = await load();
  const t = d.tunnels?.[id];
  if (t) { await call('/tunnels/delete', { tunnel_id: t.id }, key).catch(() => {}); delete d.tunnels[id]; await save(d); }
  return status(id);
}

/** Linked? Agent running? This server's tunnel and address (filled in once playit assigns it). */
async function status(id) {
  const out = { supported: SUPPORTED, linked: false, linking: claim && claim.state === 'waiting' ? { url: claim.url } : null, error: claim?.error || null, agentRunning: !!agent };
  const key = await secret();
  if (!key) return out;
  out.linked = true;
  const d = await load();
  const t = id ? d.tunnels?.[id] : null;
  if (t) {
    out.tunnel = { localPort: t.localPort, address: t.address, pending: !t.address };
    try {
      const run = await call('/agents/rundata', {}, key);
      const live = (run.tunnels || []).find((x) => x.id === t.id);
      if (live) {
        // Minecraft tunnels get an SRV record, so the bare domain works without a port.
        const address = live.assigned_domain;
        out.tunnel = { localPort: t.localPort, address, port: live.port?.from, pending: false, disabled: !!live.disabled };
        if (address !== t.address) { t.address = address; await save(d); }
      } else if ((run.pending || []).some((x) => x.id === t.id)) out.tunnel.pending = true;
    } catch (e) { out.error = e.message; }
  }
  return out;
}

function start() { secret().then((k) => { if (k) startAgent().catch(() => {}); }).catch(() => {}); }

module.exports = { startLink, unlink, share, unshare, status, start, stopAgent };
