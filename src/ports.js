'use strict';
// Ports a server uses: Minecraft, Simple Voice Chat, and any extra ones you note down.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const servers = require('./servers');
const { parseProperties, updateProperties, exists, httpError } = require('./util');

const VC_FILES = ['config/voicechat/voicechat-server.properties', 'plugins/voicechat/voicechat-server.properties'];

async function voiceChat(server) {
  for (const rel of VC_FILES) {
    const f = path.join(server.dir, rel);
    if (await exists(f)) {
      const p = parseProperties(await fsp.readFile(f, 'utf8'));
      return { installed: true, configured: true, file: rel, port: Number(p.port || 24454), voiceHost: p.voice_host || '' };
    }
  }
  // Installed but never started: the config file doesn't exist yet.
  for (const dir of ['mods', 'plugins']) {
    const names = await fsp.readdir(path.join(server.dir, dir)).catch(() => []);
    if (names.some((n) => /voicechat/i.test(n) && /\.jar$/i.test(n))) return { installed: true, configured: false, port: 24454, voiceHost: '' };
  }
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

module.exports = { list, saveCustom, setVoiceChat };
