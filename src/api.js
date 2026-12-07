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
const { installedJava } = require('./java');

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
  return text ? JSON.parse(text) : {};
}

const send = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data ?? {}));
};
const sendFile = async (res, file, { download, type } = {}) => {
  const st = await fsp.stat(file).catch(() => null);
  if (!st || !st.isFile()) throw httpError(404, 'Not found.');
  const headers = { 'Content-Type': type || MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' };
  if (download) headers['Content-Disposition'] = `attachment; filename="${path.basename(download).replace(/"/g, '')}"`;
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
  for (const id of await servers.listIds()) list.push(await servers.summary(await servers.load(id)));
  return { servers: list.sort((a, b) => a.name.localeCompare(b.name)), tasks: listTasks(), system: await system() };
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
route('PATCH', '/api/servers/:id', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const b = await body(req);
  for (const k of ['name', 'memoryMb', 'jvmArgs', 'javaPath', 'javaVersion', 'autoRestart', 'backupEveryHours', 'backupKeep']) if (k in b) s[k] = b[k];
  if ('javaVersion' in b) s.javaVersion = b.javaVersion ? Number(b.javaVersion) : null;
  if (s.memoryMb) s.memoryMb = Math.max(512, Math.round(Number(s.memoryMb)));
  await servers.saveMeta(s);
  return servers.details(p.id);
});
route('DELETE', '/api/servers/:id', async ({ p }) => {
  if (servers.isRunning(p.id)) throw httpError(409, 'Stop the server first.');
  const s = await servers.load(p.id);
  await fsp.rm(s.dir, { recursive: true, force: true });
  bus.emit('event', { type: 'servers' });
  return { ok: true };
});
route('POST', '/api/servers/:id/start', async ({ p, req }) => servers.start(p.id, await body(req)));
route('POST', '/api/servers/:id/stop', async ({ p }) => { await servers.stop(p.id); return { ok: true }; });
route('POST', '/api/servers/:id/restart', ({ p }) => servers.restart(p.id));
route('POST', '/api/servers/:id/kill', ({ p }) => { servers.kill(p.id); return { ok: true }; });
route('POST', '/api/servers/:id/command', async ({ p, req }) => { servers.command(p.id, (await body(req)).command); return { ok: true }; });
route('POST', '/api/servers/:id/backup-then-start', ({ p }) => task('Backup, then start', p.id, async (t) => {
  await backups.create(p.id, { task: t });
  t.log('Starting');
  return servers.start(p.id, { skipChecks: true });
}));
route('POST', '/api/servers/:id/issues/:issue/dismiss', ({ p }) => { servers.dismissIssue(p.id, p.issue); return { ok: true }; });

/** One-click fixes offered by start checks and problems. */
route('POST', '/api/servers/:id/fix', async ({ p, req }) => {
  const { action, args = {} } = await body(req);
  const s = await servers.load(p.id);
  const props = path.join(s.dir, 'server.properties');
  switch (action) {
    case 'accept-eula': await creator.writeEula(s.dir); servers.clearIssues(p.id, ['eula']); break;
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
  await updateProperties(path.join(s.dir, 'server.properties'), clean);
  return servers.readProps(s);
});
route('GET', '/api/servers/:id/icon', async ({ p, res }) => { const s = await servers.load(p.id); await sendFile(res, path.join(s.dir, 'server-icon.png')); });
route('POST', '/api/servers/:id/icon', async ({ p, req }) => {
  const s = await servers.load(p.id);
  await pipeline(req, fs.createWriteStream(path.join(s.dir, 'server-icon.png')));
  bus.emit('event', { type: 'servers' });
  return { ok: true };
});

// ---------- files ----------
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
  const name = path.basename(url.searchParams.get('name') || 'upload');
  const f = safeJoin(s.dir, path.join(url.searchParams.get('path') || '', name));
  await fsp.mkdir(path.dirname(f), { recursive: true });
  await pipeline(req, fs.createWriteStream(f));
  return { ok: true };
});
route('POST', '/api/servers/:id/files/mkdir', async ({ p, req }) => { const s = await servers.load(p.id); await fsp.mkdir(safeJoin(s.dir, (await body(req)).path), { recursive: true }); return { ok: true }; });
route('POST', '/api/servers/:id/files/rename', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const b = await body(req);
  await fsp.rename(safeJoin(s.dir, b.from), safeJoin(s.dir, b.to));
  return { ok: true };
});
route('DELETE', '/api/servers/:id/files', async ({ p, url }) => {
  const s = await servers.load(p.id);
  const f = safeJoin(s.dir, url.searchParams.get('path'));
  if (f === path.resolve(s.dir)) throw httpError(400, 'Can\'t delete the server folder here.');
  const trash = path.join(DIRS.data, 'recycle', p.id, `${Date.now()}-${path.basename(f)}`);
  await fsp.mkdir(path.dirname(trash), { recursive: true });
  await fsp.rename(f, trash).catch(async () => { await fsp.cp(f, trash, { recursive: true }); await fsp.rm(f, { recursive: true, force: true }); });
  return { ok: true, trash: path.relative(DIRS.data, trash) };
});
route('POST', '/api/servers/:id/files/restore', async ({ p, req }) => {
  const s = await servers.load(p.id);
  const b = await body(req);
  const src = safeJoin(DIRS.data, b.trash);
  await fsp.rename(src, safeJoin(s.dir, b.path));
  return { ok: true };
});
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
  openPath(safeJoin(s.dir, (await body(req)).path || ''));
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
    return { installed: done.map((d) => d.filename) };
  });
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
  return task(`Updating ${items.length} ${kind}`, p.id, async (t) => {
    const dir = await content.contentDir(s, kind);
    let n = 0;
    for (const it of items) {
      const v = await modrinth.version(it.versionId);
      const f = modrinth.primaryFile(v);
      t.log(`Updating ${f.filename}`);
      await require('./util').download(f.url, path.join(dir, f.filename), { sha1: f.hashes.sha1 });
      if (f.filename !== it.file) await fsp.rm(path.join(dir, path.basename(it.file)), { force: true });
      t.progress(++n, items.length);
    }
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
      newer = (idx === -1 ? all.slice(0, 5) : all.slice(0, idx)).map((v) => ({ id: v.id, version: v.version_number, name: v.name, date: v.date_published, type: v.version_type, changelog: v.changelog || '' }));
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
  const { versionId } = await body(req);
  return task('Updating modpack', p.id, async (t) => {
    t.log('Backing up first');
    await backups.create(p.id, { task: t });
    return creator.updatePack(p.id, versionId, t);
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
  return task('Changing server software', p.id, async (t) => {
    if (b.backup !== false) { t.log('Backing up first'); await backups.create(p.id, { task: t }); }
    return creator.changeSoftware(p.id, b, t);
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
  return creator.inspect({ zipPath: uploadPath(b.uploadId), folder: b.folder });
});
route('POST', '/api/import', async ({ req }) => {
  const b = await body(req);
  return task(`Importing ${b.name}`, null, (t) => creator.importServer({ ...b, zipPath: uploadPath(b.uploadId) }, t));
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

route('GET', '/api/settings', () => ({ dataDir: DIRS.data, defaultDir: require('./util').DEFAULT_DATA, custom: path.resolve(DIRS.data) !== path.resolve(require('./util').DEFAULT_DATA), envLocked: !!process.env.SERIN_DATA }));
route('POST', '/api/data/move', async ({ req }) => {
  const { target, useDefault } = await body(req);
  const util = require('./util');
  if (process.env.SERIN_DATA) throw httpError(409, 'The data folder is set by SERIN_DATA.');
  for (const id of await servers.listIds()) if (servers.isRunning(id)) throw httpError(409, 'Stop every server first.');
  if (listTasks().some((t) => t.status === 'running')) throw httpError(409, 'Wait for running tasks to finish.');
  let dest = useDefault ? util.DEFAULT_DATA : path.resolve(String(target || ''));
  if (!useDefault && path.basename(dest) !== 'Serin Server Manager') dest = path.join(dest, 'Serin Server Manager');
  const src = path.resolve(DIRS.data);
  if (dest === src) throw httpError(400, 'That is already the data folder.');
  if (dest.startsWith(src + path.sep)) throw httpError(400, 'Pick a folder outside the current data folder.');
  if (await exists(dest) && (await fsp.readdir(dest)).length) throw httpError(409, `${dest} isn't empty.`);
  return task('Moving data folder', null, async (t) => {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    try {
      await fsp.rename(src, dest); // same drive: instant
    } catch {
      t.log('Copying files');
      await fsp.cp(src, dest, { recursive: true, errorOnExist: false, force: true });
      t.log('Removing old copy');
      await fsp.rm(src, { recursive: true, force: true });
    }
    if (dest === path.resolve(util.DEFAULT_DATA)) await fsp.rm(util.POINTER, { force: true });
    else await fsp.writeFile(util.POINTER, JSON.stringify({ dataDir: dest }, null, 2));
    return { dataDir: dest, restart: true };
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
    if (s && servers.isRunning(id) && (s.javaVersion || s.javaMajor) === major) throw httpError(409, `${s.name} is using Java ${major}.`);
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
  const on = (ev) => res.write(`data: ${JSON.stringify(ev)}\n\n`);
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

function createServer({ allowedHosts }) {
  return http.createServer(async (req, res) => {
    try {
      const host = (req.headers.host || '').toLowerCase();
      if (!allowedHosts(host)) { res.writeHead(403); return res.end('Forbidden'); }
      const url = new URL(req.url, `http://${host}`);
      if (url.pathname === '/api/events') return handleEvents(req, res);
      if (!url.pathname.startsWith('/api/')) return await serveStatic(url, res);
      // Every change must carry our header: blocks other websites from driving the engine.
      if (req.method !== 'GET' && req.headers['x-serin'] !== '1') { res.writeHead(403); return res.end('Forbidden'); }
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        const p = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        const out = await r.handler({ req, res, url, p });
        if (!res.headersSent) send(res, 200, out);
        return;
      }
      throw httpError(404, 'Not found.');
    } catch (e) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) { e.status = 409; e.message = 'That file is in use. Stop the server first.'; }
      if (!e.status || e.status >= 500) console.error(req.method, req.url, e);
      if (!res.headersSent) send(res, e.status || 500, { error: e.message || 'Something went wrong.' });
      else res.end();
    }
  });
}

module.exports = { createServer, system };
