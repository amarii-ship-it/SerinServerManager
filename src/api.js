'use strict';
// HTTP API + static files + live event stream. Bound to 127.0.0.1 only.
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');
const { DIRS, ROOT, safeJoin, httpError, exists, readJson, writeJson, parseProperties, updateProperties, fetchText } = require('./util');
const { bus, runTask, listTasks } = require('./events');
const servers = require('./servers');
const installers = require('./installers');
const content = require('./content');
const modrinth = require('./modrinth');
const backups = require('./backups');
const players = require('./players');
const creator = require('./creator');
const schedule = require('./schedule');
const ports = require('./ports');
const favorites = require('./favorites');
const trash = require('./trash');
const { installedJava, normalizeMajor } = require('./java');

const PUBLIC = path.join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon' };

const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler });
};

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 20e6) throw httpError(413, 'Too large.'); chunks.push(c); }
  const text = Buffer.concat(chunks).toString('utf8');
  const out = text ? JSON.parse(text) : {};
  return out && typeof out === 'object' ? out : {};
}

const send = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data ?? {}));
};
const sendFile = async (res, file, { download, type } = {}) => {
  const st = await fsp.stat(file).catch(() => null);
  if (!st || !st.isFile()) throw httpError(404, 'Not found.');
  const headers = { 'Content-Type': type || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' };
  if (download) {
    const name = path.basename(download);
    const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
    headers['Content-Disposition'] = `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }
  res.writeHead(200, headers);
  await pipeline(fs.createReadStream(file), res);
};
const task = (label, serverId, fn) => runTask({ label, serverId }, fn);

function openPath(p) {
  const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, [p], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

const loadersFor = (s) => installers.TYPES[s.type]?.loaders || [];
const ctxFor = (s) => ({ loaders: loadersFor(s), mc: s.mc });
const KINDS = ['mods', 'plugins', 'datapacks'];
const kindOk = (k) => { if (!KINDS.includes(k)) throw httpError(400, 'Unknown content kind.'); return k; };

// ---------- state ----------
route('GET', '/api/state', async () => {
  const list = [];
  for (const id of await servers.listIds()) {
    const s = await servers.load(id).then(servers.summary).catch(() => null); // one broken folder mustn't blank the list
    if (s) list.push(s);
  }
  return { servers: list.sort((a, b) => String(a.name).localeCompare(String(b.name))), tasks: listTasks(), system: await system() };
});
async function system() {
  return { totalMem: os.totalmem(), freeMem: os.freemem(), cpus: os.cpus().length, platform: process.platform, dataDir: DIRS.data, java: await installedJava() };
}
route('GET', '/api/system', system);

// ---------- servers ----------
route('POST', '/api/servers', async ({ req }) => {
  const b = await body(req);
  return task(`Creating ${b.name}`, null, (t) => creator.create(b, t));
});
route('GET', '/api/servers/:id', ({ p }) => servers.details(p.id));
route('POST', '/api/servers/:id/test-copy', ({ p }) => task('Making a test copy', p.id, (t) => creator.testCopy(p.id, t)));
route('POST', '/api/servers/:id/copy-back', async ({ p }) => {
  const test = await servers.load(p.id);
  if (!test.testOf) throw httpError(400, 'This server is not a test copy.');
  return task('Copying the test setup back', test.testOf, async (t) => {
    t.log('Backing up the real server first');
    await backups.create(test.testOf, { task: t, label: 'before-copy-back' });
    return servers.withBusy(test.testOf, 'the copy back', () => creator.copyBack(p.id, t));
  });
});
route('PATCH', '/api/servers/:id', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const b = await body(req);
  const int = (v, lo, hi) => { const n = Math.round(Number(v)); if (!Number.isFinite(n) || n < lo || n > hi) throw httpError(400, 'Value out of range.'); return n; };
  const str = (v, max) => { if (typeof v !== 'string') throw httpError(400, 'Expected text.'); return v.slice(0, max); };
  if ('name' in b) { const n = str(b.name, 80).trim(); if (!n) throw httpError(400, 'Name can\'t be empty.'); s.name = n; }
  if ('banner' in b) s.banner = str(b.banner, 30);
  if ('wakeOnJoin' in b) s.wakeOnJoin = !!b.wakeOnJoin;
  if ('autoRestart' in b) s.autoRestart = !!b.autoRestart;
  if ('idleStopMinutes' in b) s.idleStopMinutes = int(b.idleStopMinutes, 0, 10080);
  if ('memoryMb' in b) s.memoryMb = int(b.memoryMb, 512, 1024 * 1024);
  if ('jvmArgs' in b) s.jvmArgs = str(b.jvmArgs, 2000);
  if ('javaPath' in b) s.javaPath = str(b.javaPath, 1000).trim().replace(/^"(.*)"$/, '$1');
  if ('javaVersion' in b) s.javaVersion = b.javaVersion ? int(b.javaVersion, 8, 99) : null;
  if ('backupEveryHours' in b) s.backupEveryHours = int(b.backupEveryHours, 0, 168);
  if ('backupKeep' in b) s.backupKeep = int(b.backupKeep, 1, 1000);
  await servers.saveMeta(s);
  await require('./sleep').arm(p.id).catch(() => {});
  return servers.details(p.id);
});
route('DELETE', '/api/servers/:id', async ({ p }) => {
  if (listTasks().some((t) => t.status === 'running' && t.serverId === p.id)) throw httpError(409, 'Wait for this server\'s tasks to finish.');
  const s = await servers.load(p.id);
  await servers.withBusy(p.id, 'the delete', async () => {
    await require('./sleep').release(p.id);
    await fsp.rm(s.dir, { recursive: true, force: true });
  });
  bus.emit('event', { type: 'servers' });
  return { ok: true };
});
route('POST', '/api/servers/:id/start', async ({ p, req }) => servers.start(p.id, await body(req)));
route('POST', '/api/servers/:id/stop', async ({ p }) => { await servers.load(p.id); await servers.stop(p.id); return { ok: true }; });
route('POST', '/api/servers/:id/restart', ({ p }) => servers.restart(p.id));
route('POST', '/api/servers/:id/kill', async ({ p }) => { await servers.load(p.id); servers.kill(p.id); return { ok: true }; });
route('POST', '/api/servers/:id/command', async ({ p, req }) => { servers.command(p.id, (await body(req)).command); return { ok: true }; });
route('POST', '/api/servers/:id/backup-then-start', ({ p }) => task('Backup, then start', p.id, async (t) => {
  await backups.create(p.id, { task: t });
  t.log('Starting');
  return servers.start(p.id, { skipChecks: true });
}));
route('POST', '/api/servers/:id/issues/:issue/dismiss', async ({ p }) => { await servers.load(p.id); servers.dismissIssue(p.id, p.issue); return { ok: true }; });

/** One-click fixes offered by start checks and problems. */
route('POST', '/api/servers/:id/fix', async ({ p, req }) => {
  const { action, args = {} } = await body(req);
  const s = await servers.load(p.id);
  const props = path.join(s.dir, 'server.properties');
  switch (action) {
    case 'accept-eula': await creator.writeEula(s.dir); servers.clearIssues(p.id, ['eula']); break;
    case 'dedupe-mods': await creator.dedupeMods(s, 'mods', await readJson(path.join(s.dir, '.serin', 'pack-files.json'), []), new Set()); break;
    case 'move-config-jars': {
      await fsp.mkdir(path.join(s.dir, 'mods'), { recursive: true });
      for (const n of await fsp.readdir(path.join(s.dir, 'config')).catch(() => [])) {
        if (!/\.jar$/i.test(n)) continue;
        const to = path.join(s.dir, 'mods', n);
        if (await exists(to)) await fsp.rm(path.join(s.dir, 'config', n)); // same file already in mods
        else await fsp.rename(path.join(s.dir, 'config', n), to);
      }
      await creator.dedupeMods(s, 'mods', await readJson(path.join(s.dir, '.serin', 'pack-files.json'), []), new Set()); // a moved jar may duplicate one already in mods
      break;
    }
    case 'set-port': await updateProperties(props, { 'server-port': String(Number(args.port)) }); break;
    case 'free-port': await updateProperties(props, { 'server-port': String(await servers.nextFreePort(25566)) }); servers.clearIssues(p.id, ['port']); break;
    case 'set-memory': s.memoryMb = Number(args.memoryMb); await servers.saveMeta(s); break;
    case 'raise-memory': {
      const max = Math.floor((os.totalmem() / 1024 ** 2) * 0.75 / 1024) * 1024;
      s.memoryMb = Math.min(max, (s.memoryMb || 4096) + 2048);
      await servers.saveMeta(s);
      servers.panelLog(p.id, `Memory set to ${s.memoryMb / 1024} GB. Restart to apply.`);
      servers.clearIssues(p.id, ['oom']);
      break;
    }
    case 'auto-java': s.javaPath = ''; await servers.saveMeta(s); break;
    case 'disable-mod': await content.setEnabled(s, kindOk(args.kind), args.file, false); servers.clearIssues(p.id, ['crash', 'modload']); break;
    case 'enable-mod': await content.setEnabled(s, kindOk(args.kind), args.file, true); break;
    case 'install-dep': await installDependency(s, kindOk(args.kind), String(args.modId || '')); break;
    case 'disable-mods': for (const f of args.files || []) await content.setEnabled(s, kindOk(args.kind), f, false).catch(() => {}); break;
    default: throw httpError(400, 'Unknown fix.');
  }
  return { ok: true };
});

// ---------- properties ----------
route('GET', '/api/servers/:id/properties', async ({ p }) => {
  const s = await servers.load(p.id);
  return servers.readProps(s);
});
route('PUT', '/api/servers/:id/properties', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const b = await body(req);
  const clean = {};
  for (const [k, v] of Object.entries(b)) if (/^[a-z0-9.\-]+$/i.test(k)) clean[k] = String(v);
  if ('level-name' in clean && (/[\\/]|^\.\.?$/.test(clean['level-name']) || !clean['level-name'].trim())) throw httpError(400, 'World name can\'t contain slashes.');
  await updateProperties(path.join(s.dir, 'server.properties'), clean);
  await require('./sleep').arm(p.id).catch(() => {});
  return servers.readProps(s);
});
route('GET', '/api/servers/:id/icon', async ({ p, res }) => { const s = await servers.load(p.id); await sendFile(res, path.join(s.dir, 'server-icon.png')); });
route('POST', '/api/servers/:id/icon', async ({ p, req }) => {
  const s = await servers.load(p.id);
  await pipeline(req, fs.createWriteStream(path.join(s.dir, 'server-icon.png')));
  bus.emit('event', { type: 'servers' });
  return { ok: true };
});

/**
 * While a server runs, its world, jar and libraries are in use: deleting, renaming, replacing or
 * restoring them makes Minecraft write a fresh world or crash. Refuse, and say why.
 */
async function guardLive(s, ...rels) {
  if (!servers.isRunning(s.id)) return;
  const level = (await servers.readProps(s))['level-name'] || 'world';
  const live = [level, `${level}_nether`, `${level}_the_end`, 'server.jar', 'libraries', 'mods', 'plugins'];
  for (const rel of rels) {
    const top = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '').split('/')[0];
    if (!top || live.includes(top)) throw httpError(409, `Stop the server to change ${top || 'the server folder'}.`);
  }
}

/** Explorer's "Copy as path" wraps paths in quotes. */
const unquotePath = (p) => (typeof p === 'string' ? p.trim().replace(/^"(.*)"$/, '$1') : p);

/**
 * Install a missing dependency by its mod id (e.g. "fusion"). Mod ids aren't Modrinth slugs, so try
 * likely projects (slug match, then search with no client/server filter) and only install one whose
 * jar really declares that mod id.
 */
async function installDependency(s, kind, modId) {
  if (!/^[a-z0-9_.-]{2,64}$/i.test(modId)) throw httpError(400, 'Bad mod id.');
  const loaders = installers.TYPES[s.type]?.loaders || [];
  const candidates = [];
  // Best source: the Modrinth dependency list of the mods that need it.
  try {
    for (const it of await content.list(s, kind)) {
      if (!it.mr?.versionId || !(it.deps || []).some((d) => d.id === modId)) continue;
      const v = await modrinth.version(it.mr.versionId);
      for (const d of v.dependencies || []) if (d.dependency_type === 'required' && d.project_id) candidates.push(d.project_id);
    }
  } catch {}
  try { candidates.push((await modrinth.project(modId)).id); } catch {}
  try { for (const hit of (await modrinth.search({ query: modId, kind: kind === 'plugins' ? 'plugin' : 'mod', loaders, versions: [s.mc], limit: 8 })).hits) candidates.push(hit.id); } catch {}
  const dir = await content.contentDir(s, kind);
  for (const pid of [...new Set(candidates)].slice(0, 16)) {
    const v = await modrinth.bestVersion(pid, { loaders, mc: s.mc }).catch(() => null);
    if (!v) continue;
    const f = modrinth.primaryFile(v);
    const probe = path.join(DIRS.tmp, `probe-${crypto.randomUUID()}.jar`);
    try {
      await require('./util').download(f.url, probe, { sha1: f.hashes.sha1 });
      const meta = await content.scanJar(probe);
      if ([...(meta.ids || []), ...(meta.provides || [])].includes(modId)) {
        await fsp.mkdir(dir, { recursive: true });
        await modrinth.installWithDeps({ projectId: pid, versionId: v.id }, dir, { loaders, mc: s.mc, installed: (await content.list(s, kind)).filter((i) => i.mr).map((i) => i.mr.projectId) });
        return;
      }
    } finally { await fsp.rm(probe, { force: true }).catch(() => {}); }
  }
  throw httpError(404, `Couldn't find ${modId} for ${installers.TYPES[s.type]?.label} ${s.mc} on Modrinth.`);
}

// ---------- files ----------
/** Names Windows Explorer and Java can't handle: reserved device names, trailing dot or space. */
function okName(n) {
  if (!n || /[<>:"|?*\x00-\x1f]/.test(n) || /[. ]$/.test(n) || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) throw httpError(400, `"${n}" can't be used as a name on Windows.`);
  return n;
}
const HIDDEN = new Set(['.serin']);
route('GET', '/api/servers/:id/files', async ({ p, url }) => {
  const s = await servers.load(p.id);
  const dir = safeJoin(s.dir, url.searchParams.get('path') || '');
  const ents = await fsp.readdir(dir, { withFileTypes: true }).catch(() => { throw httpError(404, 'Folder not found.'); });
  const out = [];
  for (const e of ents) {
    if (HIDDEN.has(e.name)) continue;
    const st = await fsp.stat(path.join(dir, e.name)).catch(() => null);
    if (st) out.push({ name: e.name, dir: e.isDirectory(), size: st.size, mtime: st.mtimeMs });
  }
  return out.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
});
route('GET', '/api/servers/:id/files/content', async ({ p, url }) => {
  const s = await servers.load(p.id);
  const f = safeJoin(s.dir, url.searchParams.get('path'));
  const st = await fsp.stat(f);
  if (st.size > 3e6) throw httpError(413, 'Too large to edit here.');
  const buf = await fsp.readFile(f);
  if (buf.subarray(0, 8000).includes(0)) throw httpError(415, 'Not a text file.');
  return { text: buf.toString('utf8') };
});
route('PUT', '/api/servers/:id/files/content', async ({ p, url, req }) => {
  const s = await servers.load(p.id);
  const f = safeJoin(s.dir, url.searchParams.get('path'));
  await fsp.writeFile(f, (await body(req)).text ?? '');
  return { ok: true };
});
route('POST', '/api/servers/:id/files/upload', async ({ p, url, req }) => {
  const s = await servers.load(p.id);
  const name = okName(path.basename(url.searchParams.get('name') || 'upload'));
  const rel = path.join(url.searchParams.get('path') || '', name);
  const f = safeJoin(s.dir, rel);
  await fsp.mkdir(path.dirname(f), { recursive: true });
  // Upload to a temp file: an interrupted upload must never leave a half-written jar or world file.
  const tmp = `${f}.${Math.random().toString(36).slice(2, 8)}.uploading`;
  try { await pipeline(req, fs.createWriteStream(tmp)); } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  // Replacing a file: the old one goes to the trash, so an overwrite can be undone.
  let replaced = null;
  if (await exists(f)) {
    try { await guardLive(s, rel); } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
    replaced = await trash.put(s, rel.replace(/\\/g, '/'));
  }
  await fsp.rename(tmp, f);
  return { ok: true, replaced };
});
route('POST', '/api/servers/:id/files/mkdir', async ({ p, req }) => { const s = await servers.load(p.id); const rel = String((await body(req)).path || ''); okName(path.basename(rel)); await fsp.mkdir(safeJoin(s.dir, rel), { recursive: true }); return { ok: true }; });
route('POST', '/api/servers/:id/files/rename', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const b = await body(req);
  okName(path.basename(String(b.to || '')));
  await guardLive(s, b.from, b.to);
  const from = safeJoin(s.dir, b.from); const to = safeJoin(s.dir, b.to);
  // Renaming onto an existing name would silently replace it (case-only renames are fine).
  if (from.toLowerCase() !== to.toLowerCase() && (await exists(to))) throw httpError(409, `${path.basename(to)} already exists.`);
  await fsp.rename(from, to);
  return { ok: true };
});
route('DELETE', '/api/servers/:id/files', async ({ p, url }) => {
  const s = await servers.load(p.id);
  await guardLive(s, url.searchParams.get('path'));
  return { ok: true, trash: await trash.put(s, url.searchParams.get('path') || '') };
});
route('POST', '/api/servers/:id/files/restore', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const entry = (await body(req)).trash;
  const item = (await trash.list(p.id)).find((x) => x.entry === entry);
  if (item) await guardLive(s, item.path);
  return trash.restore(s, entry);
});
route('GET', '/api/servers/:id/trash', ({ p }) => trash.list(p.id));
route('DELETE', '/api/servers/:id/trash', ({ p }) => trash.empty(p.id));
route('DELETE', '/api/servers/:id/trash/:entry', ({ p }) => trash.remove(p.id, p.entry));
route('GET', '/api/servers/:id/files/download', async ({ p, url, res }) => {
  const s = await servers.load(p.id);
  const f = safeJoin(s.dir, url.searchParams.get('path'));
  const st = await fsp.stat(f);
  if (!st.isDirectory()) return sendFile(res, f, { download: path.basename(f) });
  const out = await zipPaths(s, [path.relative(s.dir, f)], path.basename(f) || s.id);
  await sendFile(res, out, { download: path.basename(out) });
  fsp.rm(out, { force: true }).catch(() => {});
});
/** Zip several files and folders from a server into one download. */
async function zipPaths(s, rels, name) {
  const { walkDir, createZip } = require('./zip');
  const pairs = [];
  for (const rel of rels) {
    const abs = safeJoin(s.dir, rel);
    const st = await fsp.stat(abs).catch(() => null);
    if (!st) continue;
    if (st.isDirectory()) for (const sub of await walkDir(abs)) pairs.push([`${path.basename(abs)}/${sub}`, path.join(abs, sub)]);
    else pairs.push([path.basename(abs), abs]);
  }
  const out = path.join(DIRS.tmp, `${String(name).replace(/[^\w.-]+/g, '_')}-${Date.now()}.zip`);
  await createZip(s.dir, out, { files: pairs });
  return out;
}
route('POST', '/api/servers/:id/files/zip', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const { paths = [] } = await body(req);
  const out = await zipPaths(s, paths, `${s.id}-files`);
  return { name: path.basename(out) };
});
route('POST', '/api/servers/:id/open', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const target = safeJoin(s.dir, (await body(req)).path || '');
  // Folders only: opening a file would run it (.bat, .jar).
  const st = await fsp.stat(target).catch(() => null);
  openPath(st?.isDirectory() ? target : path.dirname(target));
  return { ok: true };
});
route('POST', '/api/open-data', async () => { openPath(DIRS.data); return { ok: true }; });

// ---------- mods / plugins / datapacks ----------
route('GET', '/api/servers/:id/content/:kind', async ({ p }) => content.list(await servers.load(p.id), kindOk(p.kind)));
route('POST', '/api/servers/:id/content/:kind/toggle', async ({ p, req }) => {
  const b = await body(req);
  return { file: await content.setEnabled(await servers.load(p.id), kindOk(p.kind), b.file, !!b.enabled) };
});
route('DELETE', '/api/servers/:id/content/:kind', async ({ p, url }) => { await content.remove(await servers.load(p.id), kindOk(p.kind), url.searchParams.get('file')); return { ok: true }; });
route('POST', '/api/servers/:id/content/:kind/upload', async ({ p, url, req }) => {
  const s = await servers.load(p.id);
  const dir = await content.contentDir(s, kindOk(p.kind));
  const name = path.basename(url.searchParams.get('name') || '');
  if (!content.isContentFile(p.kind, name)) throw httpError(400, p.kind === 'datapacks' ? 'Datapacks are .zip files.' : 'Mods and plugins are .jar files.');
  await fsp.mkdir(dir, { recursive: true });
  await pipeline(req, fs.createWriteStream(path.join(dir, name)));
  return { ok: true };
});
route('POST', '/api/servers/:id/content/:kind/install', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const kind = kindOk(p.kind);
  const b = await body(req);
  return task(`Installing ${b.title || 'project'}`, p.id, async (t) => {
    const items = await content.list(s, kind);
    const dir = await content.contentDir(s, kind);
    await fsp.mkdir(dir, { recursive: true });
    const ctx = kind === 'datapacks' ? { loaders: ['datapack'], mc: s.mc } : ctxFor(s);
    const done = await modrinth.installWithDeps({ projectId: b.projectId, versionId: b.versionId }, dir, { ...ctx, installed: items.filter((i) => i.mr).map((i) => i.mr.projectId), log: (m) => t.log(m) });
    // Installing another version of something already there: drop the old file so both don't load.
    const main = done.find((d) => d.projectId === b.projectId);
    const changes = [];
    if (main) for (const it of items) if (it.mr?.projectId === b.projectId && it.file.replace(/\.disabled$/, '') !== main.filename) {
      const oldRel = path.relative(s.dir, path.join(dir, it.file)).split(path.sep).join('/');
      const entry = await trash.put(s, oldRel).catch(() => null);
      if (entry) changes.push({ title: b.title || it.title || it.file, from: it.file, to: main.filename, trash: entry });
    }
    await recordHistory(s, { kind, label: `Changed version of ${b.title || main?.filename}`, changes });
    return { installed: done.map((d) => d.filename) };
  });
});
// ---------- mod history: undo updates ----------
const historyFile = (s) => path.join(s.dir, '.serin', 'mod-history.json');
async function recordHistory(s, entry) {
  if (!entry.changes.length) return;
  const list = await readJson(historyFile(s), []);
  list.unshift({ id: crypto.randomUUID(), at: Date.now(), ...entry });
  await writeJson(historyFile(s), list.slice(0, 30));
}
route('GET', '/api/servers/:id/content/:kind/history', async ({ p }) => {
  const s = await servers.load(p.id);
  const inTrash = new Set((await trash.list(p.id)).map((x) => x.entry));
  // Undo works while every old jar is still in the trash (kept 7 days).
  return (await readJson(historyFile(s), [])).filter((e) => e.kind === kindOk(p.kind)).map((e) => ({ ...e, canUndo: !e.undone && e.changes.every((c) => inTrash.has(c.trash)) }));
});
route('POST', '/api/servers/:id/content/:kind/history/:hid/undo', async ({ p }) => {
  const s = await servers.load(p.id);
  const kind = kindOk(p.kind);
  if (kind !== 'datapacks' && servers.isRunning(p.id)) throw httpError(409, `Stop the server to undo ${kind} changes.`);
  const list = await readJson(historyFile(s), []);
  const e = list.find((x) => x.id === p.hid && x.kind === kind);
  if (!e || e.undone) throw httpError(404, 'Nothing to undo.');
  const dir = await content.contentDir(s, kind);
  for (const c of e.changes) {
    const newRel = path.relative(s.dir, path.join(dir, c.to)).split(path.sep).join('/');
    if (await exists(path.join(dir, c.to))) await trash.put(s, newRel);
    await trash.restore(s, c.trash);
  }
  e.undone = true; e.undoneAt = Date.now();
  await writeJson(historyFile(s), list);
  return { ok: true, count: e.changes.length };
});

route('GET', '/api/servers/:id/content/:kind/updates', async ({ p }) => {
  const s = await servers.load(p.id);
  const kind = kindOk(p.kind);
  return content.updates(s, kind, kind === 'datapacks' ? { loaders: ['datapack'], mc: s.mc } : ctxFor(s));
});
route('POST', '/api/servers/:id/content/:kind/update', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const kind = kindOk(p.kind);
  const { items = [] } = await body(req);
  // A running server holds its jars (locked on Windows), so the old file can't be removed and both would load.
  if (kind !== 'datapacks' && servers.isRunning(p.id)) throw httpError(409, `Stop the server to update ${kind}.`);
  for (const it of items) if (!it || typeof it.file !== 'string' || path.basename(it.file) !== it.file || !content.isContentFile(kind, it.file)) throw httpError(400, 'Bad file name.');
  return task(`Updating ${items.length} ${kind}`, p.id, async (t) => {
    const dir = await content.contentDir(s, kind);
    let n = 0;
    const changes = [];
    for (const it of items) {
      const v = await modrinth.version(it.versionId);
      const f = modrinth.primaryFile(v);
      t.log(`Updating ${f.filename}`);
      // Keep a disabled mod disabled.
      const name = it.file.endsWith('.disabled') ? `${f.filename}.disabled` : f.filename;
      await require('./util').download(f.url, path.join(dir, name), { sha1: f.hashes.sha1 });
      if (name !== it.file) {
        // The old jar goes to the trash, so the update can be undone from History.
        const oldRel = path.relative(s.dir, path.join(dir, it.file)).split(path.sep).join('/');
        try { changes.push({ title: it.title || it.file, from: it.file, to: name, trash: await trash.put(s, oldRel), toVersion: v.version_number }); } catch (e) { await fsp.rm(path.join(dir, name), { force: true }).catch(() => {}); throw e; }
      }
      t.progress(++n, items.length);
    }
    await recordHistory(s, { kind, label: `Updated ${changes.length} ${changes.length === 1 ? kind.replace(/s$/, '') : kind}`, changes });
    return { updated: n };
  });
});

// ---------- Modrinth ----------
route('GET', '/api/modrinth/search', async ({ url }) => {
  const sp = url.searchParams;
  const list = (k) => (sp.get(k) || '').split(',').filter(Boolean);
  return modrinth.search({ query: sp.get('q') || '', kind: sp.get('kind') || 'mod', loaders: list('loaders'), mc: sp.get('mc') || undefined, versions: list('versions'), categories: list('categories'), env: list('env'), offset: Number(sp.get('offset') || 0), limit: Number(sp.get('limit') || 20), sort: sp.get('sort') || 'relevance' });
});
route('GET', '/api/modrinth/tags', () => modrinth.tags());
route('GET', '/api/modrinth/project/:pid', ({ p }) => modrinth.project(p.pid));
route('GET', '/api/modrinth/version/:vid', ({ p }) => modrinth.version(p.vid));
// The mods inside a modpack version: read its .mrpack index and look up the Modrinth projects.
const packModsCache = new Map();
route('GET', '/api/modrinth/version/:vid/mods', async ({ p }) => {
  if (packModsCache.has(p.vid)) return packModsCache.get(p.vid);
  const v = await modrinth.version(p.vid);
  const f = v.files.find((x) => x.filename.endsWith('.mrpack')) || modrinth.primaryFile(v);
  const file = path.join(DIRS.tmp, `peek-${crypto.randomUUID()}.mrpack`);
  try {
    await require('./util').download(f.url, file, { sha1: f.hashes.sha1 });
    const idx = await modrinth.readMrpackIndex(file);
    const files = (idx.files || []).filter((x) => /^mods\//.test(x.path || ''));
    const ids = [...new Set(files.map((x) => /\/data\/([A-Za-z0-9]+)\/versions\//.exec((x.downloads || [])[0] || '')?.[1]).filter(Boolean))];
    const projects = Object.fromEntries((await modrinth.projects(ids)).map((pr) => [pr.id, pr]));
    const out = files.map((x) => {
      const pid = /\/data\/([A-Za-z0-9]+)\/versions\//.exec((x.downloads || [])[0] || '')?.[1];
      const pr = projects[pid];
      return { id: pr?.id || null, file: x.path.slice(5), title: pr?.title || x.path.slice(5), slug: pr?.slug || null, icon: pr?.icon_url || null, type: pr?.project_type || 'mod', server: x.env?.server !== 'unsupported' };
    }).sort((a, b) => a.title.localeCompare(b.title));
    packModsCache.set(p.vid, out);
    return out;
  } finally { await fsp.rm(file, { force: true }).catch(() => {}); }
});
route('GET', '/api/modrinth/project/:pid/versions', ({ p, url }) => modrinth.versions(p.pid, { loaders: (url.searchParams.get('loaders') || '').split(',').filter(Boolean), mc: url.searchParams.get('mc') || undefined }));

// ---------- modpack ----------
route('GET', '/api/servers/:id/pack', async ({ p }) => {
  const s = await servers.load(p.id);
  const pack = s.pack || { source: 'custom', name: s.name, version: '1.0.0' };
  let newer = [];
  if (pack.source === 'modrinth' && pack.projectId) {
    try {
      const all = await modrinth.versions(pack.projectId);
      const idx = all.findIndex((v) => v.id === pack.versionId);
      const loaders = installers.TYPES[s.type]?.loaders || [];
      newer = (idx === -1 ? all.slice(0, 5) : all.slice(0, idx)).map((v) => ({ id: v.id, version: v.version_number, name: v.name, date: v.date_published, type: v.version_type, changelog: v.changelog || '', mc: v.game_versions, loaders: v.loaders,
        fits: v.game_versions.includes(s.mc) && v.loaders.some((l) => loaders.includes(l)) }));
    } catch {}
  }
  return { pack, newer };
});
route('PATCH', '/api/servers/:id/pack', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const b = await body(req);
  s.pack = { ...(s.pack || { source: 'custom' }), ...(b.name != null ? { name: b.name } : {}), ...(b.version != null ? { version: b.version } : {}) };
  await servers.saveMeta(s);
  return s.pack;
});
route('POST', '/api/servers/:id/pack/update', async ({ p, req }) => {
  const { versionId, allowChange } = await body(req);
  if (servers.isRunning(p.id)) throw httpError(409, 'Stop the server first.');
  return task('Updating modpack', p.id, async (t) => {
    t.log('Backing up first');
    const bk = await backups.create(p.id, { task: t });
    try { return await creator.updatePack(p.id, versionId, t, { allowChange: !!allowChange }); } catch (e) {
      if (e.code === 'version-change') throw e; // refused before anything changed
      // Half-applied update: put the whole server back as it was.
      t.log('Update failed. Putting the server back.');
      await backups.restore(p.id, bk.file, { task: t }).catch((r) => t.log(`Couldn't put it back: ${r.message}`));
      throw httpError(500, `Update failed and the server was put back as it was: ${e.message}`);
    }
  });
});
route('POST', '/api/servers/:id/pack/export', async ({ p, req }) => {
  const b = await body(req);
  return task('Exporting modpack', p.id, (t) => creator.exportMrpack(p.id, b, t));
});
route('GET', '/api/tmp/:name', async ({ p, res }) => {
  const f = safeJoin(DIRS.tmp, p.name);
  await sendFile(res, f, { download: p.name });
});

// ---------- software ----------
route('GET', '/api/versions/:type', ({ p, url }) => installers.listVersions(p.type, { snapshots: url.searchParams.get('snapshots') === '1' }));
route('GET', '/api/loaders/:type/:mc', ({ p }) => installers.listLoaderVersions(p.type, decodeURIComponent(p.mc)));
route('POST', '/api/servers/:id/software', async ({ p, req }) => {
  const b = await body(req);
  if (servers.isRunning(p.id)) throw httpError(409, 'Stop the server first.');
  const cur = await servers.load(p.id);
  const downgrade = cur.mc && b.mc && require('./util').compareMc(b.mc, cur.mc) < 0;
  return task('Changing server software', p.id, async (t) => {
    // A downgrade always gets a backup, even with "Back up first" off.
    let bk = null;
    if (b.backup !== false || downgrade) { t.log('Backing up first'); bk = await backups.create(p.id, { task: t }); }
    try { return await creator.changeSoftware(p.id, b, t); } catch (e) {
      if (!bk) throw e;
      t.log('Change failed. Putting the server back.');
      await backups.restore(p.id, bk.file, { task: t }).catch((r) => t.log(`Couldn't put it back: ${r.message}`));
      throw httpError(500, `Change failed and the server was put back as it was: ${e.message}`);
    }
  });
});

// ---------- players ----------
route('GET', '/api/servers/:id/players', async ({ p }) => players.lists(await servers.load(p.id)));
route('POST', '/api/servers/:id/players', async ({ p, req }) => { const b = await body(req); return players.act(p.id, b.action, b.name); });
route('POST', '/api/servers/:id/players/whitelist', async ({ p, req }) => players.setWhitelist(p.id, !!(await body(req)).on));
route('GET', '/api/skin/:name', async ({ p, url, res }) => {
  try { await sendFile(res, await players.skin(p.name, url.searchParams.get('uuid')), { type: 'image/png' }); }
  catch { res.writeHead(404); res.end(); }
});

// ---------- backups ----------
route('GET', '/api/servers/:id/backups', ({ p }) => backups.list(p.id));
route('POST', '/api/servers/:id/backups', ({ p }) => task('Creating backup', p.id, (t) => backups.create(p.id, { task: t })));
route('POST', '/api/servers/:id/backups/:file/restore', ({ p }) => task('Restoring backup', p.id, (t) => backups.restore(p.id, decodeURIComponent(p.file), { task: t })));
route('DELETE', '/api/servers/:id/backups/:file', async ({ p }) => { await backups.remove(p.id, decodeURIComponent(p.file)); return { ok: true }; });
route('GET', '/api/servers/:id/backups/:file/download', async ({ p, res }) => {
  const f = safeJoin(backups.dirFor(p.id), decodeURIComponent(p.file));
  await sendFile(res, f, { download: path.basename(f) });
});
route('POST', '/api/servers/:id/backups/open', ({ p }) => { fs.mkdirSync(backups.dirFor(p.id), { recursive: true }); openPath(backups.dirFor(p.id)); return { ok: true }; });

// ---------- ports ----------
route('GET', '/api/servers/:id/ports', ({ p }) => ports.list(p.id));
route('PUT', '/api/servers/:id/ports', async ({ p, req }) => ports.saveCustom(p.id, (await body(req)).ports));
route('POST', '/api/servers/:id/ports/voicechat', async ({ p, req }) => ports.setVoiceChat(p.id, await body(req)));
route('POST', '/api/servers/:id/ports/voicechat/setup', ({ p }) => task('Setting up voice chat', p.id, (t) => ports.setupVoiceChat(p.id, t)));

// ---------- schedule ----------
route('GET', '/api/servers/:id/schedules', ({ p }) => schedule.list(p.id));
route('PUT', '/api/servers/:id/schedules', async ({ p, req }) => schedule.save(p.id, (await body(req)).items));

// ---------- uploads, import, modpacks ----------
route('POST', '/api/uploads', async ({ req, url }) => {
  const name = path.basename(url.searchParams.get('name') || 'upload.zip').replace(/[^\w.-]+/g, '_');
  const id = crypto.randomUUID();
  const file = path.join(DIRS.tmp, `${id}-${name}`);
  await pipeline(req, fs.createWriteStream(file));
  return { uploadId: path.basename(file) };
});
const uploadPath = (uploadId) => (uploadId ? safeJoin(DIRS.tmp, uploadId) : null);
route('POST', '/api/import/inspect', async ({ req }) => {
  const b = await body(req);
  if (b.uploadId && /\.mrpack$/i.test(b.uploadId)) {
    const index = await modrinth.readMrpackIndex(uploadPath(b.uploadId));
    return { modpack: true, name: index.name, version: index.versionId, ...modrinth.packTarget(index), mods: (index.files || []).length };
  }
  return creator.inspect({ zipPath: uploadPath(b.uploadId), folder: unquotePath(b.folder) });
});
route('POST', '/api/import', async ({ req }) => {
  const b = await body(req);
  return task(`Importing ${b.name}`, null, (t) => creator.importServer({ ...b, folder: unquotePath(b.folder), zipPath: uploadPath(b.uploadId) }, t));
});
route('POST', '/api/modpack', async ({ req }) => {
  const b = await body(req);
  return task(`Creating ${b.name || 'modpack server'}`, null, (t) => creator.createFromModpack({ ...b, mrpackPath: uploadPath(b.uploadId) }, t));
});

// ---------- connect ----------
route('GET', '/api/servers/:id/connect', async ({ p }) => {
  const s = await servers.load(p.id);
  const props = await servers.readProps(s);
  let publicIp = null;
  try { publicIp = (await fetchText('https://api.ipify.org')).trim(); } catch {}
  return { lan: servers.lanAddress(), port: Number(props['server-port'] || 25565), publicIp };
});

// ---------- data folder ----------
// ---------- favorites and Modrinth account ----------
route('GET', '/api/favorites', ({ url }) => favorites.list({ full: url.searchParams.get('full') === '1' }));
route('POST', '/api/favorites', async ({ req }) => favorites.add(await body(req)));
route('DELETE', '/api/favorites/:pid', ({ p }) => favorites.remove(p.pid));
route('GET', '/api/modrinth/account', () => favorites.account());
route('POST', '/api/modrinth/account', async ({ req }) => favorites.connect((await body(req)).token));
route('PATCH', '/api/modrinth/account', async ({ req }) => favorites.setOptions(await body(req)));
route('DELETE', '/api/modrinth/account', () => favorites.disconnect());
route('POST', '/api/modrinth/account/import', () => favorites.importRemote());

// ---------- playit.gg sharing ----------
route('GET', '/api/playit', ({ url }) => require('./playit').status(url.searchParams.get('server') || null));
route('POST', '/api/playit/link', () => require('./playit').startLink());
route('DELETE', '/api/playit/link', () => require('./playit').unlink());
route('POST', '/api/servers/:id/share', async ({ p }) => { await servers.load(p.id); return require('./playit').share(p.id); });
route('DELETE', '/api/servers/:id/share', async ({ p }) => { await servers.load(p.id); return require('./playit').unshare(p.id); });

route('GET', '/api/firewall', () => require('./firewall').status());
route('POST', '/api/firewall/allow', () => require('./firewall').allow());

route('GET', '/api/settings', () => ({ dataDir: DIRS.data, defaultDir: require('./util').DEFAULT_DATA, custom: path.resolve(DIRS.data) !== path.resolve(require('./util').DEFAULT_DATA), envLocked: !!process.env.SERIN_DATA }));
route('POST', '/api/data/move', async ({ req }) => {
  const { target, useDefault } = await body(req);
  const util = require('./util');
  if (process.env.SERIN_DATA) throw httpError(409, 'The data folder is set by SERIN_DATA.');
  for (const id of await servers.listIds()) if (servers.isRunning(id)) throw httpError(409, 'Stop every server first.');
  if (listTasks().some((t) => t.status === 'running')) throw httpError(409, 'Wait for running tasks to finish.');
  if (bus.frozen) throw httpError(409, 'Already moving.');
  let dest = useDefault ? util.DEFAULT_DATA : path.resolve(String(target || ''));
  if (!useDefault && path.basename(dest) !== 'Serin Server Manager') dest = path.join(dest, 'Serin Server Manager');
  const src = path.resolve(DIRS.data);
  if (dest === src) throw httpError(400, 'That is already the data folder.');
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (same(dest, src) || (process.platform === 'win32' ? dest.toLowerCase() : dest).startsWith((process.platform === 'win32' ? src.toLowerCase() : src) + path.sep)) throw httpError(400, 'Pick a folder outside the current data folder.');
  if (await exists(dest) && (await fsp.readdir(dest)).length) throw httpError(409, `${dest} isn't empty.`);
  // Freeze: no changes, wakes or schedules while files move. Lifted only if the move fails;
  // on success the app restarts on the new folder.
  bus.frozen = true;
  await require('./sleep').releaseAll();
  return task('Moving data folder', null, async (t) => {
    try {
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      let copied = false;
      try {
        await fsp.rename(src, dest); // same drive: instant
      } catch (e) {
        if (e.code !== 'EXDEV') throw e;
        t.log('Copying files');
        await fsp.cp(src, dest, { recursive: true, errorOnExist: false, force: true });
        copied = true;
      }
      // Point at the new copy before touching the old one.
      if (same(dest, path.resolve(util.DEFAULT_DATA))) await fsp.rm(util.POINTER, { force: true });
      else await fsp.writeFile(util.POINTER, JSON.stringify({ dataDir: dest }, null, 2));
      if (copied) {
        t.log('Removing old copy');
        await fsp.rm(src, { recursive: true, force: true }).catch(() => t.log('Some old files are in use; delete the old folder later.'));
      }
      return { dataDir: dest, restart: true };
    } catch (e) {
      bus.frozen = false;
      throw e;
    }
  });
});

// ---------- Java ----------
const JAVA_CHOICES = [8, 11, 17, 21, 25];
route('GET', '/api/java', async () => {
  const { walkDir } = require('./zip');
  const installed = [];
  for (const major of await installedJava()) {
    const dir = path.join(DIRS.runtime, `java-${major}`);
    let size = 0;
    for (const rel of await walkDir(dir)) size += (await fsp.stat(path.join(dir, rel)).catch(() => ({ size: 0 }))).size;
    installed.push({ major, size });
  }
  return { installed, choices: JAVA_CHOICES };
});
route('DELETE', '/api/java/:major', async ({ p }) => {
  const major = Number(p.major);
  for (const id of await servers.listIds()) {
    const s = await servers.load(id).catch(() => null);
    if (s && !s.javaPath && servers.isRunning(id) && normalizeMajor(s.javaVersion || s.javaMajor || 21) === major) throw httpError(409, `${s.name} is using Java ${major}.`);
  }
  await fsp.rm(path.join(DIRS.runtime, `java-${major}`), { recursive: true, force: true });
  return { ok: true };
});

// ---------- tasks ----------
route('GET', '/api/tasks', () => listTasks());

// ---------- server ----------
function handleEvents(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.write('retry: 2000\n\n');
  // A stalled client: stop queueing events for it instead of growing memory forever.
  const on = (ev) => { if (res.writableLength > 4 * 1024 * 1024) { res.destroy(); return; } res.write(`data: ${JSON.stringify(ev)}\n\n`); };
  bus.on('event', on);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { bus.off('event', on); clearInterval(ping); });
}

async function serveStatic(url, res) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = safeJoin(PUBLIC, rel);
  await sendFile(res, file);
}

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * token: required in the x-serin header on every change. The desktop app makes a random one per
 * launch and hands it to its own window only, so other programs on the PC can't drive the engine.
 */
function createServer({ allowedHosts, token = '1' }) {
  return http.createServer(async (req, res) => {
    try {
      const host = (req.headers.host || '').toLowerCase();
      if (!allowedHosts(host)) { res.writeHead(403); return res.end('Forbidden'); }
      const url = new URL(req.url, `http://${host}`);
      if (url.pathname === '/api/events') return handleEvents(req, res);
      if (!url.pathname.startsWith('/api/')) return await serveStatic(url, res);
      // Every change must carry our header: blocks other websites from driving the engine.
      if (req.method !== 'GET' && req.headers['x-serin'] !== token) { res.writeHead(403); return res.end('Forbidden'); }
      if (req.method !== 'GET' && bus.frozen) throw httpError(409, 'Moving the data folder. Serin restarts when it\'s done.');
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        const p = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        // Ids become folder names; anything else (../, %2F) must not reach a path.
        if ('id' in p && !ID_RE.test(p.id)) throw httpError(404, 'No such server.');
        const out = await r.handler({ req, res, url, p });
        if (!res.headersSent) send(res, 200, out);
        return;
      }
      throw httpError(404, 'Not found.');
    } catch (e) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) { e.status = 409; e.message = 'That file is in use. Stop the server first.'; }
      else if (e.code === 'ENOENT') { e.status = 404; e.message = 'Not found.'; }
      else if (['EISDIR', 'ENOTDIR'].includes(e.code)) { e.status = 400; e.message = 'That is a folder, not a file.'; }
      else if (e instanceof URIError || e instanceof SyntaxError) { e.status = 400; e.message = 'Bad request.'; }
      else if (e.code === 'ENOSPC') { e.status = 507; e.message = 'The disk is full.'; }
      if (!e.status || e.status >= 500) console.error(req.method, req.url, e);
      if (!res.headersSent) send(res, e.status || 500, { error: e.message || 'Something went wrong.' });
      else res.end();
    }
  });
}

module.exports = { createServer, system };
