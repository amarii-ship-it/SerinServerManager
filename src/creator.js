'use strict';
// Creating servers: new, imported from a host (zip or folder), from a Modrinth modpack. Also software changes and pack export.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DIRS, download, exists, updateProperties, readJson, writeJson, httpError, compareMc, fetchJson } = require('./util');
const { listZip, extractZip, readEntry, createZip, walkDir, safeTarget } = require('./zip');
const installers = require('./installers');
const modrinth = require('./modrinth');
const servers = require('./servers');

const DEFAULT_MEMORY = (type) => (['forge', 'neoforge', 'fabric'].includes(type) ? 6144 : 4096);

async function writeEula(dir) {
  await fsp.writeFile(path.join(dir, 'eula.txt'), `# Accepted in Serin Server Manager on ${new Date().toISOString()}\n# https://aka.ms/MinecraftEULA\neula=true\n`);
}

async function baseProps(dir, name, { keepPort = false } = {}) {
  const propsFile = path.join(dir, 'server.properties');
  const changes = {};
  const had = await exists(propsFile);
  if (!had) Object.assign(changes, { motd: name.replace(/[^\x20-\x7e]/g, ''), 'enable-command-block': 'false' });
  let port = 25565;
  if (had && keepPort) {
    const t = await fsp.readFile(propsFile, 'utf8');
    port = Number((/^server-port=(\d+)/m.exec(t) || [])[1] || 25565);
  }
  changes['server-port'] = String(await servers.nextFreePort(keepPort ? port : 25565));
  await updateProperties(propsFile, changes);
}

/** Turn off mods that only work in the game client. Packs and hosts often ship them anyway. */
async function disableClientMods(server, task) {
  const kind = installers.TYPES[server.type]?.content;
  if (kind !== 'mods') return 0;
  const content = require('./content');
  for (let round = 0; round < 5; round++) {
    const { missing } = await content.checkMods(server, kind).catch(() => ({ missing: [] }));
    const turnOn = [...new Set(missing.filter((m) => m.offFile).map((m) => m.offFile))];
    if (!turnOn.length) break;
    for (const f of turnOn) { await content.setEnabled(server, kind, f, true).catch(() => {}); task?.log(`Turned on ${f.replace(/\.disabled$/, '')}: a server mod needs it`); }
  }
  const { clientOnly } = await content.checkMods(server, kind).catch(() => ({ clientOnly: [] }));
  for (const c of clientOnly) await content.setEnabled(server, kind, c.file, false).catch(() => {});
  if (clientOnly.length) task?.log(`Turned off ${clientOnly.length} client-only mods`);
  return clientOnly.length;
}

async function finish(dir, id, meta, { eula, task } = {}) {
  if (eula) await writeEula(dir);
  await writeJson(servers.metaFile(dir), { ...meta, createdAt: Date.now() });
  const server = await servers.load(id);
  await servers.saveMeta(server);
  const disabled = await disableClientMods(server, task);
  return { id, disabledClientMods: disabled };
}

/** New server from scratch. */
async function create({ name, type, mc, loader, memoryMb, eula }, task) {
  if (!name?.trim()) throw httpError(400, 'Name required.');
  if (!installers.TYPES[type]) throw httpError(400, 'Unknown server type.');
  const id = await servers.newId(name);
  const dir = path.join(DIRS.servers, id);
  try {
    const res = await installers.install(dir, { type, mc, loader }, (m) => task.log(m), (d, t) => task.progress(d, t));
    await baseProps(dir, name);
    return await finish(dir, id, { name: name.trim(), type, mc, loader: res.loaderVersion, javaMajor: res.javaMajor, launch: res.launch, memoryMb: memoryMb || DEFAULT_MEMORY(type), pack: null }, { eula });
  } catch (e) {
    await fsp.rm(dir, { recursive: true, force: true });
    throw e;
  }
}

// ---------- detection for imports ----------
function detectFromNames(names) {
  const has = (re) => names.find((n) => re.test(n));
  const cap = (re) => { for (const n of names) { const m = re.exec(n); if (m) return m; } return null; };
  let m;
  const out = { type: null, mc: null, loader: null, found: [] };
  if ((m = cap(/(?:^|\/)libraries\/net\/neoforged\/neoforge\/([^/]+)\//))) Object.assign(out, { type: 'neoforge', loader: m[1], mc: installers.neoToMc(m[1]) });
  else if ((m = cap(/(?:^|\/)libraries\/net\/minecraftforge\/forge\/([^/-]+)-([^/]+)\//))) Object.assign(out, { type: 'forge', mc: m[1], loader: m[2] });
  else if ((m = cap(/(?:^|\/)libraries\/net\/neoforged\/forge\/([^/-]+)-([^/]+)\//))) Object.assign(out, { type: 'forge', mc: m[1], loader: null });
  else if ((m = cap(/(?:^|\/)libraries\/net\/fabricmc\/fabric-loader\/([^/]+)\//)) || has(/(?:^|\/)\.fabric\//) || has(/fabric-server-launch/)) Object.assign(out, { type: 'fabric', loader: m ? m[1] : null });
  else if ((m = cap(/(?:^|\/)purpur-(\d[\d.]*)-\d+\.jar$/))) Object.assign(out, { type: 'purpur', mc: m[1] });
  else if ((m = cap(/(?:^|\/)paper-(\d[\d.]*)-\d+\.jar$/)) || (m = cap(/(?:^|\/)versions\/([^/]+)\/paper-/)) || (m = cap(/(?:^|\/)cache\/mojang_([^/]+)\.jar$/))) Object.assign(out, { type: 'paper', mc: m[1] });
  else if (has(/(?:^|\/)plugins\/[^/]+\.jar$/)) out.type = 'paper';
  else if (has(/(?:^|\/)mods\/[^/]+\.jar$/)) out.type = null;
  else out.type = 'vanilla';
  if (!out.mc && (m = cap(/(?:^|\/)versions\/(\d+\.\d+(?:\.\d+)?)\//))) out.mc = m[1];
  if (!out.mc && (m = cap(/(?:^|\/)\.fabric\/server\/(\d[\d.]*)-server\.jar$/))) out.mc = m[1];
  const level = has(/(?:^|\/)level\.dat$/);
  out.world = level ? level.replace(/(?:^|\/)level\.dat$/, '').split('/').pop() || 'world' : null;
  out.mods = names.filter((n) => /(?:^|\/)mods\/[^/]+\.jar$/.test(n)).length;
  out.plugins = names.filter((n) => /(?:^|\/)plugins\/[^/]+\.jar$/.test(n)).length;
  out.datapacks = names.filter((n) => /\/datapacks\/[^/]+\.(zip|jar)$/.test(n) || /\/datapacks\/[^/]+\/pack\.mcmeta$/.test(n)).length;
  out.hasProps = !!has(/(?:^|\/)server\.properties$/);
  return out;
}

/** Common top folder shared by every entry (hosts often zip a "server" folder). */
function topFolder(names) {
  const firsts = new Set(names.map((n) => n.split('/')[0]));
  if (firsts.size !== 1) return '';
  const top = [...firsts][0];
  return names.some((n) => n.startsWith(top + '/')) && !/\.(jar|json|properties|txt)$/.test(top) ? top + '/' : '';
}

/** Look at an uploaded zip or a folder on this PC. */
async function inspect({ zipPath, folder }) {
  let names;
  if (zipPath) names = await listZip(zipPath);
  else names = await walkDir(folder, { exclude: (rel) => /^(world[^/]*\/(region|entities|poi|DIM)|logs|crash-reports|cache)\//.test(rel) });
  const strip = zipPath ? topFolder(names) : '';
  const rel = names.map((n) => (strip && n.startsWith(strip) ? n.slice(strip.length) : n));
  const d = detectFromNames(rel);
  // Mods can tell us the loader when the host stripped libraries.
  if (!d.type && d.mods) {
    const { scanJar } = require('./content');
    const jars = rel.filter((n) => /^mods\/[^/]+\.jar$/.test(n)).slice(0, 6);
    const counts = {};
    for (const j of jars) {
      const buf = zipPath ? await readEntry(zipPath, strip + j) : await fsp.readFile(path.join(folder, j));
      const meta = buf ? await scanJar(buf) : null;
      if (meta?.loader) counts[meta.loader] = (counts[meta.loader] || 0) + 1;
    }
    d.type = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'fabric';
    if (d.type === 'quilt') d.type = 'fabric';
  }
  if (d.type && !d.mc) {
    // Vanilla-style server.jar carries version.json.
    const jar = rel.find((n) => /^[^/]*server[^/]*\.jar$/i.test(n));
    if (jar) {
      try {
        const inner = zipPath ? await readEntry(zipPath, strip + jar) : await fsp.readFile(path.join(folder, jar));
        const vj = inner && (await readEntry(inner, 'version.json'));
        if (vj) d.mc = JSON.parse(vj.toString('utf8')).id;
      } catch {}
    }
  }
  if (d.type && !d.mc) {
    // The world records the version it was last played on (level.dat → Data.Version.Name).
    const lvl = rel.find((n) => /^[^/]+\/level\.dat$/.test(n));
    if (lvl) {
      try {
        const buf = zipPath ? await readEntry(zipPath, strip + lvl) : await fsp.readFile(path.join(folder, lvl));
        const nbt = require('zlib').gunzipSync(buf);
        const tag = Buffer.from([8, 0, 4, 0x4e, 0x61, 0x6d, 0x65]); // TAG_String "Name"
        for (let i = nbt.indexOf(tag); i !== -1; i = nbt.indexOf(tag, i + 1)) {
          const len = nbt.readUInt16BE(i + 7);
          const v = nbt.toString('utf8', i + 9, i + 9 + len);
          if (/^\d+\.\d+(\.\d+)?$/.test(v)) { d.mc = v; d.mcFrom = 'world'; break; }
        }
      } catch {}
    }
  }
  if (d.type && !d.mc) {
    // Last resort: the Minecraft version most mod file names mention (e.g. sodium-neoforge-1.21.1-0.6.jar).
    const tally = {};
    for (const n of rel) {
      if (!/^(mods|plugins)\/[^/]+\.jar$/i.test(n)) continue;
      const m = /(?:^|[-_+ ])(1\.\d{1,2}(?:\.\d{1,2})?)(?=[-_+ ]|\.jar$)/.exec(path.basename(n));
      if (m) tally[m[1]] = (tally[m[1]] || 0) + 1;
    }
    const best = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] >= 3) { d.mc = best[0]; d.mcFrom = 'mods'; }
  }
  return { ...d, strip };
}

/** Import from a host's zip or a folder on this PC. */
async function importServer({ zipPath, folder, name, type, mc, loader, memoryMb, eula }, task) {
  if (!name?.trim()) throw httpError(400, 'Name required.');
  const id = await servers.newId(name);
  const dir = path.join(DIRS.servers, id);
  try {
    if (zipPath) {
      const { strip } = await inspect({ zipPath });
      task.log('Unpacking files');
      await extractZip(zipPath, dir, { map: (n) => (strip ? (n.startsWith(strip) ? n.slice(strip.length) || null : null) : n), onProgress: (d, t) => task.progress(d, t) });
    } else {
      task.log('Copying files');
      await fsp.cp(folder, dir, { recursive: true, filter: (src) => !/[\\/]session\.lock$/.test(src) });
    }
    // Host launch files don't work here; install fresh software over the top (worlds and mods stay).
    for (const f of await fsp.readdir(dir)) {
      if (/\.(bat|sh|cmd)$/.test(f) || /^(paper|purpur|fabric-server|forge|neoforge|minecraft_server|server)[^/]*\.jar$/i.test(f)) await fsp.rm(path.join(dir, f), { force: true });
    }
    task.log(`Installing ${installers.TYPES[type].label} ${mc}`);
    const res = await installers.install(dir, { type, mc, loader }, (m) => task.log(m), (d, t) => task.progress(d, t));
    await baseProps(dir, name, { keepPort: true });
    return await finish(dir, id, { name: name.trim(), type, mc, loader: res.loaderVersion, javaMajor: res.javaMajor, launch: res.launch, memoryMb: memoryMb || DEFAULT_MEMORY(type), pack: { source: 'custom', name: name.trim(), version: '1.0.0' } }, { eula, task });
  } catch (e) {
    await fsp.rm(dir, { recursive: true, force: true });
    throw e;
  } finally {
    if (zipPath && zipPath.startsWith(DIRS.tmp)) await fsp.rm(zipPath, { force: true });
  }
}

// ---------- modpacks ----------
async function fetchPackFile(versionId, task) {
  const v = await modrinth.version(versionId);
  const f = v.files.find((x) => x.filename.endsWith('.mrpack')) || modrinth.primaryFile(v);
  const file = path.join(DIRS.tmp, `${v.id}.mrpack`);
  task.log(`Downloading ${f.filename}`);
  await download(f.url, file, { sha1: f.hashes.sha1, onProgress: (d, t) => task.progress(d, t) });
  return { file, v };
}

async function packFileList(file) {
  const idx = await modrinth.readMrpackIndex(file);
  // Paths come from a downloaded file; drop any that would land outside the server.
  return (idx.files || []).filter((f) => (f.env?.server ?? 'required') !== 'unsupported' && typeof f.path === 'string' && safeTarget('/srv', f.path)).map((f) => f.path);
}

/** New server from a Modrinth modpack version or an uploaded .mrpack file. */
async function createFromModpack({ versionId, mrpackPath, name, memoryMb, eula }, task) {
  let file = mrpackPath, v = null, proj = null;
  if (versionId) {
    ({ file, v } = await fetchPackFile(versionId, task));
    proj = await modrinth.project(v.project_id).catch(() => null);
  }
  const index = await modrinth.readMrpackIndex(file);
  const target = modrinth.packTarget(index);
  name = (name || proj?.title || index.name || 'Modpack').trim();
  const id = await servers.newId(name);
  const dir = path.join(DIRS.servers, id);
  try {
    task.log(`Installing ${installers.TYPES[target.type].label} ${target.mc}`);
    const res = await installers.install(dir, target, (m) => task.log(m));
    task.log('Downloading mods');
    await modrinth.applyMrpack(file, dir, { log: (m) => task.log(m), onProgress: (d, t) => task.progress(d, t) });
    await writeJson(path.join(dir, '.serin', 'pack-files.json'), await packFileList(file));
    await baseProps(dir, name);
    const pack = { source: v ? 'modrinth' : 'file', projectId: v?.project_id || null, versionId: v?.id || null, name: proj?.title || index.name, version: v?.version_number || index.versionId, icon: proj?.icon_url || null, slug: proj?.slug || null };
    return await finish(dir, id, { name, type: target.type, mc: target.mc, loader: res.loaderVersion, javaMajor: res.javaMajor, launch: res.launch, memoryMb: memoryMb || DEFAULT_MEMORY(target.type), pack }, { eula, task });
  } catch (e) {
    await fsp.rm(dir, { recursive: true, force: true });
    throw e;
  } finally {
    if (file && file.startsWith(DIRS.tmp)) await fsp.rm(file, { force: true });
  }
}

/** Swap a server's modpack version: old pack files out, new ones in. Your own extra mods stay. */
async function updatePack(id, versionId, task, opts = {}) {
  return servers.withBusy(id, 'the modpack update', () => updatePackNow(id, versionId, task, opts));
}
const numCmp = (a, b) => { const pa = String(a || '').split(/[.+-]/).map(Number), pb = String(b || '').split(/[.+-]/).map(Number); for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const x = (pa[i] || 0) - (pb[i] || 0); if (x) return x; } return 0; };
async function updatePackNow(id, versionId, task, { allowChange = false } = {}) {
  const server = await servers.load(id);
  const { file, v } = await fetchPackFile(versionId, task);
  try {
    const index = await modrinth.readMrpackIndex(file);
    const target = modrinth.packTarget(index);
    // The Minecraft version and loader only change when the user said so. Checked before anything is touched.
    if ((target.type !== server.type || target.mc !== server.mc) && !allowChange) {
      const err = httpError(409, `This pack version is for ${installers.TYPES[target.type]?.label || target.type} ${target.mc}, and your server runs ${installers.TYPES[server.type]?.label || server.type} ${server.mc}. Nothing was changed.`);
      err.code = 'version-change';
      throw err;
    }
    // Remember what the user turned off, so the new pack doesn't turn it back on.
    const content = require('./content');
    const kind = installers.TYPES[server.type]?.content || 'mods';
    const before = await content.list(server, kind, { online: false }).catch(() => []);
    const offIds = new Set(before.filter((i) => !i.enabled).flatMap((i) => i.ids || []));
    const oldFiles = await readJson(path.join(server.dir, '.serin', 'pack-files.json'), []);
    for (const rel of oldFiles) { const t = typeof rel === 'string' && safeTarget(server.dir, rel); if (t) await fsp.rm(t, { force: true }); }
    // Same Minecraft and loader type: never move the loader backwards (mods added later may need the newer one).
    const sameBase = target.type === server.type && target.mc === server.mc;
    const needInstall = !sameBase || (target.loader && server.loader && numCmp(target.loader, server.loader) > 0);
    if (needInstall) {
      task.log(`Updating ${installers.TYPES[target.type].label} to ${target.loader || target.mc}`);
      await installers.cleanSoftware(server.dir);
      const res = await installers.install(server.dir, target, (m) => task.log(m));
      Object.assign(server, { type: target.type, mc: target.mc, loader: res.loaderVersion, javaMajor: res.javaMajor, launch: res.launch });
    } else if (sameBase && target.loader !== server.loader) task.log(`Keeping ${installers.TYPES[server.type].label} ${server.loader} (the pack asks for ${target.loader})`);
    await modrinth.applyMrpack(file, server.dir, { log: (m) => task.log(m), onProgress: (d, t) => task.progress(d, t) });
    const packFiles = await packFileList(file);
    await writeJson(path.join(server.dir, '.serin', 'pack-files.json'), packFiles);
    await dedupeMods(server, kind, packFiles, offIds, task);
    let title = server.pack?.name, icon = server.pack?.icon;
    if (v.project_id !== server.pack?.projectId) { try { const pr = await modrinth.project(v.project_id); title = pr.title; icon = pr.icon_url; } catch {} }
    server.pack = { ...(server.pack || {}), source: 'modrinth', projectId: v.project_id, versionId: v.id, version: v.version_number, name: title, icon };
    await servers.saveMeta(server);
    await disableClientMods(server, task);
    return { version: v.version_number };
  } finally {
    await fsp.rm(file, { force: true });
  }
}

/**
 * After a pack change: one jar per mod id (keep the pack's copy, else the newest; extras go to the
 * trash), and mods the user had turned off stay off.
 */
async function dedupeMods(server, kind, packFiles, offIds, task) {
  const content = require('./content');
  const trash = require('./trash');
  const items = await content.list(server, kind, { online: false }).catch(() => []);
  const inPack = new Set(packFiles.map((p) => path.basename(p)));
  const groups = new Map();
  for (const it of items) { const key = (it.ids || [])[0]; if (!key) continue; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(it); }
  for (const [key, list] of groups) {
    if (list.length > 1) {
      const keep = list.find((i) => inPack.has(i.file.replace(/\.disabled$/, ''))) || list.slice().sort((a, b) => numCmp(b.version, a.version))[0];
      for (const it of list) if (it !== keep) { task?.log(`Removing duplicate ${it.file}`); await trash.put(server, it.rel).catch(() => {}); }
    }
    if (offIds.has(key)) for (const it of list) if (it.enabled) await content.setEnabled(server, kind, it.file, false).catch(() => {});
  }
}

/** Change server software or version (backup first is the caller's job). */
async function changeSoftware(id, opts, task) {
  return servers.withBusy(id, 'the software change', () => changeSoftwareNow(id, opts, task));
}
async function changeSoftwareNow(id, { type, mc, loader }, task) {
  const server = await servers.load(id);
  // Check the version exists before deleting the current software, so a bad pick can't leave nothing.
  if (!installers.TYPES[type]) throw httpError(400, 'Unknown software.');
  const known = await installers.listVersions(type, { snapshots: true }).catch(() => null);
  if (known && !known.includes(mc)) throw httpError(400, `${installers.TYPES[type].label || type} has no ${mc} version.`);
  task.log('Removing old server files');
  await installers.cleanSoftware(server.dir);
  const res = await installers.install(server.dir, { type, mc, loader }, (m) => task.log(m), (d, t) => task.progress(d, t));
  Object.assign(server, { type, mc, loader: res.loaderVersion, javaMajor: res.javaMajor, launch: res.launch });
  await servers.saveMeta(server);
  return { ok: true };
}

/** Build a .mrpack players can import in the Modrinth App or CurseForge-free launchers. */
async function exportMrpack(id, { name, version } = {}, task) {
  const server = await servers.load(id);
  const kind = installers.TYPES[server.type]?.content;
  const { list } = require('./content');
  const items = kind ? (await list(server, kind)).filter((i) => i.enabled) : [];
  const ids = items.filter((i) => i.mr).map((i) => i.mr.versionId);
  const vers = ids.length ? await fetchJson(`https://api.modrinth.com/v2/versions?ids=${encodeURIComponent(JSON.stringify(ids))}`) : [];
  const byId = Object.fromEntries(vers.map((v) => [v.id, v]));
  const files = [];
  const extra = [];
  const { contentDir } = require('./content');
  const dir = kind ? await contentDir(server, kind) : null;
  for (const it of items) {
    const v = it.mr && byId[it.mr.versionId];
    const f = v && v.files.find((x) => x.hashes.sha1 === it.sha1);
    if (f) {
      files.push({ path: `${kind}/${it.file}`, hashes: { sha1: f.hashes.sha1, sha512: f.hashes.sha512 }, env: { client: 'required', server: 'required' }, downloads: [f.url], fileSize: f.size });
    } else {
      extra.push([`overrides/${kind}/${it.file}`, await fsp.readFile(path.join(dir, it.file))]);
    }
  }
  const deps = { minecraft: server.mc };
  if (server.type === 'neoforge') deps.neoforge = server.loader;
  if (server.type === 'forge') deps.forge = server.loader;
  if (server.type === 'fabric') deps['fabric-loader'] = server.loader;
  const index = { formatVersion: 1, game: 'minecraft', versionId: version || server.pack?.version || '1.0.0', name: name || server.pack?.name || server.name, files, dependencies: deps };
  extra.push(['modrinth.index.json', JSON.stringify(index, null, 2)]);
  const clean = (x) => String(x || '').replace(/[^\w.-]+/g, '_').replace(/^\.+/, '') || 'pack';
  const out = path.join(DIRS.tmp, `${clean(index.name)}-${clean(index.versionId)}.mrpack`);
  const configs = await walkDir(path.join(server.dir, 'config')).catch(() => []);
  task?.log('Writing pack');
  await createZip(server.dir, out, { files: configs.map((r) => [`overrides/config/${r}`, path.join(server.dir, 'config', r)]), extra });
  return { file: out, name: path.basename(out), count: files.length, bundled: extra.length - 1 };
}

/**
 * Test copy: the whole server on its own ports, for trying mods or updates without touching the
 * real one. A running server's world is flushed first, the same way backups do it.
 */
async function testCopy(id, task) {
  const src = await servers.load(id);
  const props = await servers.readProps(src);
  const running = servers.isRunning(id) && servers.rt(id).status === 'online';
  const newId = await servers.newId(`${src.name} test`);
  const dir = path.join(DIRS.servers, newId);
  if (running) { task?.log('Saving the world'); servers.command(id, 'save-off'); await servers.commandAndWait(id, 'save-all flush', /Saved the game|Saved the world|All dimensions are saved/i, 120000); }
  try {
    task?.log('Copying files');
    await fsp.cp(src.dir, dir, { recursive: true, filter: (f) => !/[\\/](logs|crash-reports)$/.test(f) && !/session\.lock$/.test(f) && !/\.serin[\\/](mod-history|content-cache)\.json$/.test(f) });
  } finally { if (running && servers.isRunning(id)) servers.command(id, 'save-on'); }
  const port = await servers.nextFreePort(Number(props['server-port'] || 25565) + 1);
  await updateProperties(path.join(dir, 'server.properties'), { 'server-port': String(port) });
  const ports = require('./ports');
  const copy = await servers.load(newId);
  const vc = await ports.voiceChat(copy);
  if (vc.configured) await updateProperties(path.join(copy.dir, vc.file), { port: String(await ports.freeVoicePort(newId)) });
  // A test copy never wakes on join or runs the real server's schedules.
  Object.assign(copy, { name: `${src.name} (test)`, testOf: id, wakeOnJoin: false, idleStopMinutes: 0, schedules: [], createdAt: Date.now(), banner: src.banner });
  await servers.saveMeta(copy);
  task?.log(`Test copy on port ${port}`);
  return { id: newId, port };
}

/**
 * Copy a test copy's setup back to the real server: mods, configs, server software. Never the world,
 * player lists or server.properties. The real server is backed up first by the caller.
 */
const KEEP_ON_REAL = new Set(['server.properties', 'whitelist.json', 'ops.json', 'banned-players.json', 'banned-ips.json', 'usercache.json', 'logs', 'crash-reports', '.serin', 'eula.txt']);
async function copyBack(testId, task) {
  const test = await servers.load(testId);
  if (!test.testOf) throw httpError(400, 'This server is not a test copy.');
  const real = await servers.load(test.testOf).catch(() => { throw httpError(404, 'The original server no longer exists.'); });
  if (servers.isRunning(testId) || servers.isRunning(real.id)) throw httpError(409, 'Stop both servers first.');
  const level = (await servers.readProps(real))['level-name'] || 'world';
  const tLevel = (await servers.readProps(test))['level-name'] || 'world';
  const worlds = new Set([level, `${level}_nether`, `${level}_the_end`, tLevel, `${tLevel}_nether`, `${tLevel}_the_end`]);
  for (const name of await fsp.readdir(test.dir)) {
    if (KEEP_ON_REAL.has(name) || worlds.has(name)) continue;
    task?.log(`Copying ${name}`);
    await fsp.rm(path.join(real.dir, name), { recursive: true, force: true });
    await fsp.cp(path.join(test.dir, name), path.join(real.dir, name), { recursive: true });
  }
  await fsp.copyFile(path.join(test.dir, '.serin', 'pack-files.json'), path.join(real.dir, '.serin', 'pack-files.json')).catch(() => {});
  for (const k of ['type', 'mc', 'loader', 'launch', 'javaMajor', 'javaVersion', 'javaPath', 'jvmArgs', 'pack']) { if (k in test) real[k] = test[k]; else delete real[k]; }
  await servers.saveMeta(real);
  return { id: real.id };
}

module.exports = { create, inspect, importServer, createFromModpack, updatePack, changeSoftware, exportMrpack, writeEula, DEFAULT_MEMORY, dedupeMods, testCopy, copyBack, disableClientMods };
