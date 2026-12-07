'use strict';
// Favorite projects, kept locally. With a Modrinth token, favorites also follow the project
// on Modrinth, or go into one of the account's collections.
const path = require('path');
const fsp = require('fs').promises;
const { DIRS, readJson, writeJson, fetchJson, httpError } = require('./util');
const modrinth = require('./modrinth');

const FILE = path.join(DIRS.data, 'favorites.json');
const ACCOUNT = path.join(DIRS.data, 'modrinth-account.json');
const V2 = 'https://api.modrinth.com/v2';
const V3 = 'https://api.modrinth.com/v3';

// Inside Electron the token is encrypted with the OS keychain; plain Node keeps it as is.
let safe = null;
try { const e = require('electron'); if (typeof e === 'object' && e.safeStorage) safe = e.safeStorage; } catch {}
const seal = (t) => (safe?.isEncryptionAvailable() ? { enc: safe.encryptString(t).toString('base64') } : { plain: t });
const unseal = (s) => (s?.enc ? safe.decryptString(Buffer.from(s.enc, 'base64')) : s?.plain || null);

const PLUGIN_LOADERS = ['paper', 'purpur', 'spigot', 'bukkit', 'folia', 'velocity', 'bungeecord', 'waterfall', 'sponge'];
const tabOf = (p) => (p.project_type === 'modpack' ? 'modpacks' : p.project_type === 'resourcepack' ? 'resourcepacks' : p.project_type === 'shader' ? 'shaders' : p.loaders?.includes('datapack') ? 'datapacks'
  : p.loaders?.length && p.loaders.every((l) => PLUGIN_LOADERS.includes(l)) ? 'plugins' : 'mods');

async function load() { return (await readJson(FILE, null))?.items || []; }
async function save(items) { await writeJson(FILE, { items }); }

/** Stored snapshots, or with full, fresh Modrinth data in the same shape as search hits. */
async function list({ full = false } = {}) {
  const items = await load();
  if (!full || !items.length) return items;
  const fresh = Object.fromEntries((await modrinth.projects(items.map((i) => i.id))).map((p) => [p.id, p]));
  return items.map((i) => {
    const p = fresh[i.id];
    if (!p) return { ...i, gone: true };
    return {
      ...i, slug: p.slug, title: p.title, description: p.description, icon: p.icon_url, downloads: p.downloads, follows: p.followers,
      updated: p.updated, color: p.color, categories: [...p.loaders, ...p.categories], allCategories: [...p.loaders, ...p.categories, ...(p.additional_categories || [])],
      versions: p.game_versions, clientSide: p.client_side, serverSide: p.server_side, type: p.project_type, tab: i.tab || tabOf(p),
    };
  });
}

let lock = Promise.resolve();
const locked = (fn) => { const r = lock.then(fn, fn); lock = r.catch(() => {}); return r; };

async function add(hit) {
  if (!hit?.id) throw httpError(400, 'Missing project.');
  await locked(async () => {
    const items = await load();
    if (items.some((i) => i.id === hit.id)) return;
    items.unshift({ id: hit.id, slug: hit.slug, title: hit.title, author: hit.author || '', icon: hit.icon || null, tab: hit.tab || null, addedAt: Date.now() });
    await save(items);
  });
  return { ok: true, synced: await syncOne(hit.id, true) };
}
async function remove(id) {
  await locked(async () => save((await load()).filter((i) => i.id !== id)));
  return { ok: true, synced: await syncOne(id, false) };
}

// ---------- Modrinth account ----------
async function readAccount() { return readJson(ACCOUNT, null); }
async function token() { const a = await readAccount(); try { return a ? unseal(a.token) : null; } catch { return null; } }
async function authed(url, opts = {}) {
  const t = await token();
  if (!t) throw httpError(400, 'Not connected to Modrinth.');
  try {
    return await fetchJson(url, { ...opts, headers: { Authorization: t, ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  } catch (e) {
    if (e.status === 401) throw httpError(401, 'Modrinth rejected the token.');
    if (e.status === 403 || /scope/i.test(e.message)) throw httpError(403, 'The token is missing a scope.');
    throw e;
  }
}
// fetchJson parses the body; follow and PATCH answer 204 with none.
const send = (url, method, body) => authed(url, { method, body: body ? JSON.stringify(body) : undefined }).catch((e) => { if (e instanceof SyntaxError) return null; throw e; });

async function account() {
  const a = await readAccount();
  if (!a) return { connected: false };
  // The OS keychain can lose the key (new Windows profile, restored backup): ask to sign in again.
  if (!(await token())) return { connected: false, error: 'Connect again: the saved token can\'t be read.' };
  let collections = [];
  try { collections = (await authed(`${V3}/user/${a.user.id}/collections`)).map((c) => ({ id: c.id, name: c.name, count: c.projects.length })); } catch {}
  return { connected: true, user: a.user, target: a.target || 'follows', sync: a.sync !== false, collections };
}
async function connect(t) {
  t = String(t || '').trim();
  if (!t) throw httpError(400, 'Paste a token.');
  let u;
  try { u = await fetchJson(`${V2}/user`, { headers: { Authorization: t } }); } catch (e) { throw httpError(400, e.status === 401 ? 'Modrinth rejected the token.' : e.message); }
  await writeJson(ACCOUNT, { token: seal(t), user: { id: u.id, username: u.username, avatar: u.avatar_url }, target: 'follows', sync: true });
  return account();
}
async function disconnect() { await fsp.rm(ACCOUNT, { force: true }); return { connected: false }; }
async function setOptions({ target, sync }) {
  const a = await readAccount();
  if (!a) throw httpError(400, 'Not connected to Modrinth.');
  if (target !== undefined) a.target = target || 'follows';
  if (sync !== undefined) a.sync = !!sync;
  await writeJson(ACCOUNT, a);
  return account();
}

async function remoteIds(a) {
  if (a.target === 'follows' || !a.target) return (await authed(`${V2}/user/${a.user.id}/follows`)).map((p) => p.id);
  return (await authed(`${V3}/collection/${a.target}`)).projects;
}
/** Mirror one change to Modrinth. Returns true, false when not connected, or the error text. */
async function syncOne(id, on) {
  const a = await readAccount();
  if (!a || a.sync === false) return false;
  try {
    if (a.target === 'follows' || !a.target) {
      await send(`${V2}/project/${id}/follow`, on ? 'POST' : 'DELETE').catch((e) => { if (e.status !== 400) throw e; }); // 400: already (un)followed
    } else {
      const ids = await remoteIds(a);
      const next = on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id);
      if (next.length !== ids.length) await send(`${V3}/collection/${a.target}`, 'PATCH', { new_projects: next });
    }
    return true;
  } catch (e) { return e.message; }
}
/** Pull the account's follows or collection into local favorites. */
async function importRemote() {
  const a = await readAccount();
  if (!a) throw httpError(400, 'Not connected to Modrinth.');
  const ids = await remoteIds(a);
  const have = new Set((await load()).map((i) => i.id));
  const fresh = await modrinth.projects(ids.filter((x) => !have.has(x)));
  await locked(async () => {
    const items = await load();
    for (const p of fresh) if (!items.some((i) => i.id === p.id)) items.push({ id: p.id, slug: p.slug, title: p.title, author: '', icon: p.icon_url, tab: tabOf(p), addedAt: Date.now() });
    await save(items);
  });
  return { added: fresh.length };
}

module.exports = { list, add, remove, account, connect, disconnect, setOptions, importRemote };
