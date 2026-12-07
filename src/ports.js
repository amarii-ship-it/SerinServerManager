'use strict';
// Ports a server uses: Minecraft, Simple Voice Chat, and any extra ones you note down.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const servers = require('./servers');
const { parseProperties, updateProperties, exists, httpError } = require('./util');

const VC_FILES = ['config/voicechat/voicechat-server.properties', 'plugins/voicechat/voicechat-server.properties'];

/**
 * Find Simple Voice Chat among the server's jars, enabled or turned off: by the mod id inside the
 * jar ("voicechat"), its Modrinth project, or a file name like voicechat / voice-chat.
 */
const VC_PROJECT = '9eGKb6K1';
async function findVoiceJar(server) {
  const content = require('./content');
  for (const kind of ['mods', 'plugins']) {
    let items = [];
    try { items = await content.list(server, kind, { online: false }); } catch {}
    const it = items.find((i) => (i.ids || []).includes('voicechat') || i.mr?.projectId === VC_PROJECT || /voice[-_ ]?chat/i.test(i.file));
    if (it) return { kind, file: it.file, disabled: !it.enabled };
  }
  return null;
}

async function voiceChat(server) {
  for (const rel of VC_FILES) {
    const f = path.join(server.dir, rel);
    if (await exists(f)) {
      const p = parseProperties(await fsp.readFile(f, 'utf8'));
      return { installed: true, configured: true, file: rel, port: Number(p.port || 24454), voiceHost: p.voice_host || '' };
    }
  }
  // Installed but never started: the config file doesn't exist yet.
  const found = await findVoiceJar(server);
  if (found) return { installed: true, configured: false, port: 24454, voiceHost: '', disabled: found.disabled, jar: found };
  return { installed: false };
}

async function list(id) {
  const server = await servers.load(id);
  const props = await servers.readProps(server);
  const vc = await voiceChat(server);
  const out = [{ id: 'minecraft', kind: 'minecraft', name: 'Minecraft', port: Number(props['server-port'] || 25565), protocol: 'TCP' }];
  if (vc.installed) out.push({ id: 'voicechat', kind: 'voicechat', name: 'Simple Voice Chat', port: vc.port, protocol: 'UDP', configured: vc.configured, voiceHost: vc.voiceHost, file: vc.file });
  for (const p of server.ports || []) out.push({ ...p, kind: 'custom' });
  return { ports: out, lan: servers.lanAddress() };
}

async function saveCustom(id, ports) {
  const server = await servers.load(id);
  server.ports = (Array.isArray(ports) ? ports : []).map((p) => {
    const port = Number(p.port);
    if (!(port >= 1 && port <= 65535)) throw httpError(400, 'Ports are 1 to 65535.');
    return { id: p.id || crypto.randomUUID(), port, protocol: p.protocol === 'UDP' ? 'UDP' : p.protocol === 'TCP + UDP' ? 'TCP + UDP' : 'TCP', name: String(p.name || '').slice(0, 60) };
  });
  await servers.saveMeta(server);
  return list(id);
}

async function setVoiceChat(id, { port, voiceHost }) {
  const server = await servers.load(id);
  const vc = await voiceChat(server);
  if (!vc.configured) throw httpError(409, 'Start the server once first.');
  const changes = {};
  if (port != null) { const n = Number(port); if (!(n >= 1 && n <= 65535)) throw httpError(400, 'Ports are 1 to 65535.'); changes.port = String(n); }
  if (voiceHost != null) changes.voice_host = String(voiceHost).trim();
  await updateProperties(path.join(server.dir, vc.file), changes);
  return list(id);
}

/**
 * One-click voice chat: install Simple Voice Chat for this server's loader and version, and give it
 * a UDP port no other Serin server uses. Its config gets the rest of its defaults on first start.
 */
async function setupVoiceChat(id, task) {
  const installers = require('./installers');
  const modrinth = require('./modrinth');
  const server = await servers.load(id);
  const type = installers.TYPES[server.type];
  const kind = type?.content;
  if (!kind) throw httpError(409, 'Voice chat needs Fabric, Forge, NeoForge, Paper or Purpur.');
  const existing = await findVoiceJar(server);
  if (existing?.disabled) {
    // Already there but turned off: turn it on instead of downloading a second copy.
    task?.log('Turning Simple Voice Chat back on');
    await require('./content').setEnabled(server, existing.kind, existing.file, true);
  } else if (!existing) {
    const dir = path.join(server.dir, kind);
    await fsp.mkdir(dir, { recursive: true });
    task?.log('Installing Simple Voice Chat');
    await modrinth.installWithDeps({ projectId: 'simple-voice-chat' }, dir, { loaders: type.loaders, mc: server.mc, log: (m) => task?.log(m) });
  }
  // Pick a port: keep a configured one, else 24454 or the next one no other server uses.
  const vc = await voiceChat(server);
  if (vc.configured) return list(id);
  const port = await freeVoicePort(id);
  const file = path.join(server.dir, kind === 'plugins' ? VC_FILES[1] : VC_FILES[0]);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  if (await exists(file)) await updateProperties(file, { port: String(port) });
  else await fsp.writeFile(file, `port=${port}\n`); // Simple Voice Chat adds its other defaults on first start
  task?.log(`Voice chat port: UDP ${port}`);
  return list(id);
}

/** 24454, or the next UDP port no other server's voice chat uses. */
async function freeVoicePort(exceptId) {
  const used = new Set();
  for (const other of await servers.listIds()) {
    if (other === exceptId) continue;
    const s = await servers.load(other).catch(() => null);
    const v = s && (await voiceChat(s));
    if (v?.configured) used.add(v.port);
  }
  let port = 24454;
  while (used.has(port)) port++;
  return port;
}

module.exports = { list, saveCustom, setVoiceChat, setupVoiceChat, voiceChat, freeVoicePort };
