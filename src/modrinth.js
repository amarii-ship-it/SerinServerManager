'use strict';
// Modrinth API: search, versions, hash lookup, updates, downloads and .mrpack modpacks.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { fetchJson, download, httpError } = require('./util');
const { readEntry, extractZip } = require('./zip');

const API = 'https://api.modrinth.com/v2';
const q = (o) => Object.entries(o).filter(([, v]) => v != null).map(([k, v]) => `${k}=${encodeURIComponent(typeof v === 'string' ? v : JSON.stringify(v))}`).join('&');

/**
 * kind: mod | plugin | datapack | modpack
 * versions/loaders: OR within the list. categories: each one must match. env: client and/or server.
 */
async function search({ query = '', kind = 'mod', loaders = [], mc, versions = [], categories = [], env = [], offset = 0, limit = 20, sort = 'relevance' }) {
  const facets = [[`project_type:${kind}`]];
  if (mc && !versions.length) versions = [mc];
  if (versions.length) facets.push(versions.map((v) => `versions:${v}`));
  if (loaders.length) facets.push(loaders.map((l) => `categories:${l}`));
  for (const c of categories) facets.push([`categories:${c}`]);
  // "!= unsupported" keeps mods whose side is unknown; many older mods never set it.
  if (env.includes('server')) facets.push(['server_side!=unsupported']);
  if (env.includes('client')) facets.push(['client_side!=unsupported']);
  const d = await fetchJson(`${API}/search?${q({ query, facets, offset: String(offset), limit: String(Math.min(100, limit)), index: sort })}`);
  return {
    total: d.total_hits,
    hits: d.hits.map((h) => ({
      id: h.project_id, slug: h.slug, title: h.title, author: h.author, description: h.description,
      icon: h.icon_url, downloads: h.downloads, follows: h.follows, updated: h.date_modified, color: h.color,
      categories: h.display_categories || h.categories, allCategories: h.categories, versions: h.versions,
      clientSide: h.client_side, serverSide: h.server_side, type: h.project_type,
    })),
  };
}

let tagCache = null;
/** Categories (with icons), loaders and game versions, cached for a day. */
async function tags() {
  if (tagCache && Date.now() - tagCache.t < 864e5) return tagCache.v;
  const [categories, loaders, gameVersions] = await Promise.all([fetchJson(`${API}/tag/category`), fetchJson(`${API}/tag/loader`), fetchJson(`${API}/tag/game_version`)]);
  const v = {
    categories: categories.filter((c) => (['mod', 'modpack'].includes(c.project_type) && c.header === 'categories') || ['resourcepack', 'shader'].includes(c.project_type)).map((c) => ({ name: c.name, type: c.project_type, header: c.header, icon: c.icon })),
    loaders: loaders.map((l) => ({ name: l.name, icon: l.icon, types: l.supported_project_types })),
    gameVersions: gameVersions.map((g) => ({ version: g.version, type: g.version_type, major: g.major })),
  };
  tagCache = { t: Date.now(), v };
  return v;
}

const project = (id) => fetchJson(`${API}/project/${encodeURIComponent(id)}`);
async function projects(ids) {
  if (!ids.length) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await fetchJson(`${API}/projects?${q({ ids: ids.slice(i, i + 100) })}`)));
  return out;
}

async function versions(projectId, { loaders, mc } = {}) {
  const params = {};
  if (loaders?.length) params.loaders = loaders;
  if (mc) params.game_versions = [mc];
  return fetchJson(`${API}/project/${encodeURIComponent(projectId)}/version?${q(params)}`);
}
const version = (id) => fetchJson(`${API}/version/${encodeURIComponent(id)}`);

/** Best version for this server: newest release, else newest anything. */
async function bestVersion(projectId, ctx) {
  const list = await versions(projectId, ctx);
  return list.find((v) => v.version_type === 'release') || list[0] || null;
}

/** sha1 -> version for files Modrinth knows. */
async function identify(sha1s) {
  if (!sha1s.length) return {};
  const res = await fetchJson(`${API}/version_files`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hashes: sha1s, algorithm: 'sha1' }) });
  return res;
}

/** sha1 -> newest compatible version. */
async function latestFor(sha1s, { loaders, mc }) {
  if (!sha1s.length) return {};
  return fetchJson(`${API}/version_files/update`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hashes: sha1s, algorithm: 'sha1', loaders, game_versions: mc ? [mc] : undefined }),
  });
}

const primaryFile = (v) => v.files.find((f) => f.primary) || v.files[0];

const ALLOWED_HOSTS = ['cdn.modrinth.com', 'github.com', 'raw.githubusercontent.com', 'gitlab.com'];
function checkDownloadUrl(u) {
  const host = new URL(u).hostname;
  if (!ALLOWED_HOSTS.includes(host)) throw new Error(`Modpack file host not allowed: ${host}`);
}

/**
 * Install a project (or exact version) plus its required dependencies into dir.
 * ctx: { loaders, mc, installed: Set(projectIds), log }
 */
async function installWithDeps({ projectId, versionId }, dir, ctx) {
  const installed = [];
  const seen = new Set(ctx.installed || []);
  const queue = [{ projectId, versionId }];
  while (queue.length) {
    const item = queue.shift();
    let v = item.versionId ? await version(item.versionId) : await bestVersion(item.projectId, ctx);
    if (!v) {
      if (item.projectId === projectId) throw httpError(404, 'No version fits this server.');
      ctx.log?.(`Skipped a dependency: no compatible version`);
      continue;
    }
    if (seen.has(v.project_id) && item.projectId !== projectId) continue;
    seen.add(v.project_id);
    const f = primaryFile(v);
    await download(f.url, path.join(dir, f.filename), { sha1: f.hashes.sha1, sha512: f.hashes.sha512 });
    installed.push({ projectId: v.project_id, versionId: v.id, filename: f.filename });
    for (const d of v.dependencies || []) {
      if (d.dependency_type !== 'required') continue;
      if (d.project_id && seen.has(d.project_id)) continue;
      queue.push({ projectId: d.project_id, versionId: d.version_id });
    }
  }
  return installed;
}

// ---- .mrpack ----
async function readMrpackIndex(file) {
  const buf = await readEntry(file, 'modrinth.index.json');
  if (!buf) throw httpError(400, 'Not a Modrinth modpack: modrinth.index.json is missing.');
  return JSON.parse(buf.toString('utf8'));
}

/** Server type and versions a modpack needs. */
function packTarget(index) {
  const d = index.dependencies || {};
  const mc = d.minecraft;
  if (d.neoforge) return { type: 'neoforge', mc, loader: d.neoforge };
  if (d.forge) return { type: 'forge', mc, loader: d.forge };
  if (d['fabric-loader']) return { type: 'fabric', mc, loader: d['fabric-loader'] };
  if (d['quilt-loader']) throw httpError(400, 'Quilt modpacks are not supported yet.');
  return { type: 'vanilla', mc, loader: null };
}

/** Download pack files and copy overrides into dir. onProgress(done,total). */
async function applyMrpack(file, dir, { log = () => {}, onProgress } = {}) {
  const index = await readMrpackIndex(file);
  // Client-only files are skipped, except mod jars: those come down turned off (.disabled), because
  // packs sometimes label a library client-only that a server mod still needs. Serin turns those on.
  const files = (index.files || []).flatMap((f) => {
    if ((f.env?.server ?? 'required') !== 'unsupported') return [f];
    if (/^mods\/[^/]+\.jar$/i.test(f.path || '')) return [{ ...f, path: `${f.path}.disabled` }];
    return [];
  });
  const { safeTarget } = require('./zip');
  let done = 0;
  const worker = async () => {
    while (files.length) {
      const f = files.shift();
      const target = safeTarget(dir, f.path);
      if (!target) { log(`Skipped unsafe path ${f.path}`); continue; }
      let ok = false;
      for (const url of f.downloads || []) {
        try { checkDownloadUrl(url); await download(url, target, { sha1: f.hashes?.sha1, sha512: f.hashes?.sha512 }); ok = true; break; } catch (e) { log(`Retrying ${path.basename(f.path)}: ${e.message}`); }
      }
      if (!ok) throw new Error(`Could not download ${f.path}`);
      done++;
      onProgress && onProgress(done, total);
    }
  };
  const total = files.length;
  log(`Downloading ${total} files`);
  await Promise.all(Array.from({ length: 6 }, worker));
  log('Copying overrides');
  for (const prefix of ['overrides/', 'server-overrides/']) {
    await extractZip(file, dir, { map: (n) => (n.startsWith(prefix) ? n.slice(prefix.length) : null) });
  }
  return { index, count: total };
}

module.exports = { search, tags, project, projects, versions, version, bestVersion, identify, latestFor, primaryFile, installWithDeps, readMrpackIndex, packTarget, applyMrpack };
