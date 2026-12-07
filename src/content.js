'use strict';
// Installed mods, plugins and datapacks: listing, Modrinth matching, metadata, updates, dependency checks.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { sha1File, readJson, writeJson, exists, parseProperties } = require('./util');
const { readEntries, walkZip, streamToBuffer } = require('./zip');
const modrinth = require('./modrinth');

/** Folder for a content kind on this server. */
async function contentDir(server, kind) {
  if (kind === 'datapacks') {
    let level = 'world';
    try { level = parseProperties(await fsp.readFile(path.join(server.dir, 'server.properties'), 'utf8'))['level-name'] || 'world'; } catch {}
    // level-name is user-editable; keep it inside the server folder.
    const world = path.resolve(server.dir, level);
    if (world !== path.resolve(server.dir) && world.startsWith(path.resolve(server.dir) + path.sep)) return path.join(world, 'datapacks');
    return path.join(server.dir, 'world', 'datapacks');
  }
  return path.join(server.dir, kind);
}

const isContentFile = (kind, f) => (kind === 'datapacks' ? /\.(zip|jar)(\.disabled)?$/i.test(f) : /\.jar(\.disabled)?$/i.test(f));

// ---- tiny TOML reader: enough for mods.toml / neoforge.mods.toml ----
function parseModsToml(text) {
  const mods = [];
  const deps = [];
  let cur = null;
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    let m;
    if (line === '[[mods]]') { cur = {}; mods.push(cur); continue; }
    if ((m = /^\[\[dependencies\.(.+?)\]\]$/.exec(line))) { cur = { owner: m[1].replace(/"/g, '') }; deps.push(cur); continue; }
    if (/^\[/.test(line)) { cur = null; continue; }
    if (cur && (m = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/.exec(line))) {
      let v = m[2].trim();
      if (/^"""/.test(v)) continue;
      if (/^".*"$|^'.*'$/.test(v)) v = v.slice(1, -1);
      else if (v === 'true' || v === 'false') v = v === 'true';
      cur[m[1]] = v;
    }
  }
  return { mods, deps };
}

/** Read a mod/plugin jar's own metadata (and the ids of jars bundled inside it). */
async function scanJar(src, depth = 0) {
  const meta = { ids: [], name: null, version: null, deps: [], provides: [], client: false, loader: null };
  const wanted = (n) => /^(META-INF\/(neoforge\.)?mods\.toml|fabric\.mod\.json|quilt\.mod\.json|plugin\.yml|paper-plugin\.yml|mcmod\.info|pack\.mcmeta)$/.test(n) || (depth === 0 && /^META-INF\/(jars|jarjar)\/[^/]+\.jar$/.test(n));
  let files;
  try { files = await readEntries(src, wanted); } catch { return meta; }
  for (const key of ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml']) {
    if (!files[key]) continue;
    const { mods, deps } = parseModsToml(files[key].toString('utf8'));
    meta.loader = key.includes('neoforge') ? 'neoforge' : 'forge';
    for (const m of mods) {
      if (m.modId) meta.ids.push(m.modId);
      meta.name = meta.name || m.displayName || m.modId;
      if (m.version && !/\$\{/.test(m.version)) meta.version = meta.version || m.version;
    }
    for (const d of deps) {
      const required = d.type ? String(d.type).toLowerCase() === 'required' : d.mandatory === true;
      const side = String(d.side || 'BOTH').toUpperCase();
      if (d.modId && required && side !== 'CLIENT') meta.deps.push({ id: d.modId, versionRange: d.versionRange || '' });
      if (d.modId === 'minecraft' && side === 'CLIENT') meta.client = true;
    }
  }
  const fabric = files['fabric.mod.json'] || files['quilt.mod.json'];
  if (fabric) {
    try {
      const j = JSON.parse(fabric.toString('utf8').replace(/[\u0000-\u001f]+/g, ' '));
      const q = j.quilt_loader;
      meta.loader = q ? 'quilt' : 'fabric';
      const id = q ? q.id : j.id;
      if (id) meta.ids.push(id);
      meta.name = meta.name || q?.metadata?.name || j.name || id;
      meta.version = meta.version || q?.version || j.version;
      for (const p of [].concat(j.provides || [], q?.provides || [])) meta.provides.push(typeof p === 'string' ? p : p.id);
      if (j.environment === 'client') meta.client = true;
      for (const [dep] of Object.entries(j.depends || {})) meta.deps.push({ id: dep });
    } catch {}
  }
  for (const key of ['plugin.yml', 'paper-plugin.yml']) {
    if (!files[key]) continue;
    const t = files[key].toString('utf8');
    const get = (k) => (new RegExp(`^${k}:\\s*['"]?([^'"\\n]+)`, 'm').exec(t) || [])[1]?.trim();
    meta.loader = 'plugin';
    const n = get('name');
    if (n) meta.ids.push(n);
    meta.name = meta.name || n;
    meta.version = meta.version || get('version');
    const dep = /^depend:\s*\[([^\]]*)\]/m.exec(t);
    if (dep) for (const d of dep[1].split(',').map((x) => x.trim().replace(/['"]/g, '')).filter(Boolean)) meta.deps.push({ id: d });
  }
  for (const [k, buf] of Object.entries(files)) {
    if (!/^META-INF\/(jars|jarjar)\//.test(k)) continue;
    const inner = await scanJar(buf, depth + 1);
    meta.provides.push(...inner.ids, ...inner.provides);
  }
  return meta;
}

// ---- per-server cache of file hashes and Modrinth matches ----
const cacheFile = (server) => path.join(server.dir, '.serin', 'content-cache.json');

/**
 * List content with metadata. Matches files to Modrinth when online.
 * Returns [{ file, enabled, size, sha1, name, version, ids, deps, client, modrinth: {projectId, versionId, title, icon, slug, serverSide} }]
 */
const locks = new Map();
/** One listing per server and kind at a time; callers share the running one. */
function list(server, kind, opts = {}) {
  const key = `${server.id}:${kind}:${opts.online !== false}`;
  if (locks.has(key)) return locks.get(key);
  const p = listInner(server, kind, opts).finally(() => locks.delete(key));
  locks.set(key, p);
  return p;
}

async function listInner(server, kind, { online = true } = {}) {
  const dir = await contentDir(server, kind);
  let names = [];
  try { names = (await fsp.readdir(dir)).filter((f) => isContentFile(kind, f)); } catch {}
  const cache = await readJson(cacheFile(server), { files: {}, projects: {} });
  const items = [];
  for (const file of names) {
    const full = path.join(dir, file);
    let st;
    try { st = await fsp.stat(full); } catch { continue; }
    const key = `${kind}/${file.replace(/\.disabled$/, '')}`;
    let c = cache.files[key];
    if (!c || c.size !== st.size || c.mtime !== st.mtimeMs) {
      const meta = kind === 'datapacks' ? { ids: [], deps: [], provides: [] } : await scanJar(full);
      c = { size: st.size, mtime: st.mtimeMs, sha1: await sha1File(full), meta, mr: undefined };
      cache.files[key] = c;
    }
    items.push({ key, file, rel: path.relative(server.dir, full).split(path.sep).join('/'), enabled: !file.endsWith('.disabled'), size: st.size, added: st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs, sha1: c.sha1, ...c.meta, mr: c.mr });
  }
  // Ask Modrinth about anything not matched yet.
  const unknown = items.filter((i) => i.mr === undefined).map((i) => i.sha1);
  if (online && unknown.length) {
    try {
      const found = await modrinth.identify(unknown);
      const newProjects = [...new Set(Object.values(found).map((v) => v.project_id))].filter((p) => !cache.projects[p]);
      for (const p of await modrinth.projects(newProjects)) {
        cache.projects[p.id] = { title: p.title, icon: p.icon_url, slug: p.slug, serverSide: p.server_side, clientSide: p.client_side };
      }
      for (const it of items) {
        if (it.mr !== undefined) continue;
        const v = found[it.sha1];
        it.mr = v ? { projectId: v.project_id, versionId: v.id, versionNumber: v.version_number } : null;
        cache.files[it.key].mr = it.mr;
      }
    } catch { /* offline: try again next time */ }
  }
  // Drop cache entries for deleted files.
  const live = new Set(items.map((i) => i.key));
  for (const k of Object.keys(cache.files)) if (k.startsWith(kind + '/') && !live.has(k)) delete cache.files[k];
  await writeJson(cacheFile(server), cache);
  return items.map((it) => {
    const p = it.mr ? cache.projects[it.mr.projectId] : null;
    return {
      ...it,
      title: p?.title || it.name || it.file.replace(/\.(jar|zip)(\.disabled)?$/i, ''),
      icon: p?.icon || null,
      slug: p?.slug || null,
      serverSide: p?.serverSide || null,
      version: it.mr?.versionNumber || it.version || null,
    };
  }).sort((a, b) => a.title.localeCompare(b.title));
}

async function setEnabled(server, kind, file, enabled) {
  file = String(file || '');
  if (!file || path.basename(file) !== file || file.includes('\\') || file === '..' || !isContentFile(kind, file)) throw Object.assign(new Error('Bad file name.'), { status: 400 });
  const dir = await contentDir(server, kind);
  const base = file.replace(/\.disabled$/, '');
  const from = path.join(dir, file);
  const to = path.join(dir, enabled ? base : base + '.disabled');
  if (from !== to) await fsp.rename(from, to);
  return path.basename(to);
}

async function remove(server, kind, file) {
  const dir = await contentDir(server, kind);
  if (file.includes('/') || file.includes('\\')) throw new Error('Bad file name');
  await fsp.rm(path.join(dir, file), { force: true });
}

/** Newest compatible version for each Modrinth-matched file. */
async function updates(server, kind, ctx) {
  const items = await list(server, kind);
  const matched = items.filter((i) => i.mr);
  const latest = await modrinth.latestFor(matched.map((i) => i.sha1), ctx);
  const out = [];
  for (const it of matched) {
    const v = latest[it.sha1];
    if (v && v.id !== it.mr.versionId) {
      const f = modrinth.primaryFile(v);
      out.push({ file: it.file, title: it.title, icon: it.icon, from: it.version, to: v.version_number, versionId: v.id, projectId: v.project_id, newFile: f.filename, changelog: v.changelog || '' });
    }
  }
  return out;
}

/** Problems found in installed mods: missing required mods and client-only mods. */
async function checkMods(server, kind) {
  const all = await list(server, kind);
  const items = all.filter((i) => i.enabled);
  const have = new Set(['minecraft', 'java', 'neoforge', 'forge', 'fml', 'javafml', 'fabricloader', 'fabric-loader', 'quilt_loader', 'mixinextras', 'lowcodefml']);
  for (const it of items) for (const id of [...(it.ids || []), ...(it.provides || [])]) have.add(id);
  if (have.has('fabric-api')) have.add('fabric');
  const missing = [];
  for (const it of items) {
    for (const d of it.deps || []) {
      if (have.has(d.id)) continue;
      // fabric-* modules ship inside Fabric API; a missing one means Fabric API is missing.
      const needs = /^fabric-/.test(d.id) && d.id !== 'fabric-language-kotlin' ? 'fabric-api' : d.id;
      if (needs === 'fabric-api' && have.has('fabric-api')) continue;
      if (!missing.some((x) => x.file === it.file && x.needs === needs)) {
        // A turned-off jar that provides it: offer to turn it on instead of downloading.
        const off = all.find((o) => !o.enabled && [...(o.ids || []), ...(o.provides || [])].includes(needs));
        missing.push({ mod: it.title, file: it.file, needs, offFile: off?.file || null });
      }
    }
  }
  // A mod another mod requires is never "client-only", whatever its labels say (e.g. athena, fusion).
  const needed = new Set(items.flatMap((i) => (i.deps || []).map((d) => d.id)));
  const clientOnly = items.filter((i) => (i.client || i.serverSide === 'unsupported') && !(i.ids || []).some((x) => needed.has(x))).map((i) => ({ mod: i.title, file: i.file }));
  return { missing, clientOnly };
}

module.exports = { contentDir, list, setEnabled, remove, updates, checkMods, scanJar, isContentFile };
