'use strict';
// Player lists (whitelist, ops, bans) and cached skins.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DIRS, readJson, writeJson, fetchJson, download, exists, httpError, updateProperties } = require('./util');
const servers = require('./servers');

const FILES = { whitelist: 'whitelist.json', ops: 'ops.json', bans: 'banned-players.json' };

async function lists(server) {
  const out = {};
  for (const [k, f] of Object.entries(FILES)) out[k] = await readJson(path.join(server.dir, f), []);
  const props = await servers.readProps(server);
  out.whitelistOn = props['white-list'] === 'true';
  out.known = (await readJson(path.join(server.dir, 'usercache.json'), [])).map((u) => ({ name: u.name, uuid: u.uuid }));
  return out;
}

const dashed = (id) => id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

async function uuidFor(server, name) {
  const cache = await readJson(path.join(server.dir, 'usercache.json'), []);
  const hit = cache.find((u) => u.name.toLowerCase() === name.toLowerCase());
  if (hit) return { name: hit.name, uuid: hit.uuid };
  const p = await fetchJson(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`).catch(() => null);
  if (!p?.id) throw httpError(404, `No Minecraft account named ${name}.`);
  return { name: p.name, uuid: dashed(p.id) };
}

const COMMANDS = {
  'whitelist-add': (n) => `whitelist add ${n}`, 'whitelist-remove': (n) => `whitelist remove ${n}`,
  op: (n) => `op ${n}`, deop: (n) => `deop ${n}`, ban: (n) => `ban ${n}`, pardon: (n) => `pardon ${n}`, kick: (n) => `kick ${n}`,
};

async function act(id, action, name) {
  if (!/^\w{2,16}$/.test(name || '')) throw httpError(400, 'Not a valid player name.');
  if (!COMMANDS[action]) throw httpError(400, 'Unknown action.');
  const server = await servers.load(id);
  if (servers.isRunning(id)) {
    // The server answers unknown names in the console; surface that instead of silently doing nothing.
    const unknown = await servers.commandAndWait(id, COMMANDS[action](name), /does not exist|Unknown player|No player was found|Couldn't find/i, 1500);
    if (unknown && /add|op|ban/.test(action) && !/remove|deop|pardon/.test(action)) throw httpError(404, `No Minecraft player named ${name}.`);
    return lists(server);
  }
  if (action === 'kick') throw httpError(409, 'Server is offline.');
  const p = await uuidFor(server, name);
  const edit = async (key, fn) => {
    const file = path.join(server.dir, FILES[key]);
    const arr = await readJson(file, []);
    await writeJson(file, fn(arr.filter((x) => x.uuid !== p.uuid)));
  };
  const now = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' +0000');
  if (action === 'whitelist-add') await edit('whitelist', (a) => [...a, p]);
  if (action === 'whitelist-remove') await edit('whitelist', (a) => a);
  if (action === 'op') await edit('ops', (a) => [...a, { ...p, level: 4, bypassesPlayerLimit: false }]);
  if (action === 'deop') await edit('ops', (a) => a);
  if (action === 'ban') await edit('bans', (a) => [...a, { ...p, created: now, source: 'Server', expires: 'forever', reason: 'Banned by an operator.' }]);
  if (action === 'pardon') await edit('bans', (a) => a);
  return lists(server);
}

async function setWhitelist(id, on) {
  const server = await servers.load(id);
  await updateProperties(path.join(server.dir, 'server.properties'), { 'white-list': on ? 'true' : 'false' });
  if (servers.isRunning(id)) servers.command(id, on ? 'whitelist on' : 'whitelist off');
  return lists(server);
}

/** Path to a cached skin PNG for a player name, fetched once. */
async function skin(name, uuidHint) {
  if (!/^\w{2,16}$/.test(name)) throw httpError(400, 'Bad name');
  const dir = path.join(DIRS.cache, 'skins');
  const file = path.join(dir, name.toLowerCase() + '.png');
  if (await exists(file)) {
    const st = await fsp.stat(file);
    if (Date.now() - st.mtimeMs < 7 * 86400e3) return file;
  }
  let uuid = uuidHint ? uuidHint.replace(/-/g, '') : null;
  if (!uuid) uuid = (await fetchJson(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`)).id;
  const prof = await fetchJson(`https://sessionserver.mojang.com/session/minecraft/profile/${uuid}`);
  const tex = JSON.parse(Buffer.from(prof.properties.find((p) => p.name === 'textures').value, 'base64').toString('utf8'));
  const url = tex.textures?.SKIN?.url;
  if (!url) throw httpError(404, 'No skin');
  await download(url.replace(/^http:/, 'https:'), file);
  return file;
}

module.exports = { lists, act, setWhitelist, skin };
