'use strict';
// Per-server trash for deleted files. Each deletion gets its own folder holding the item and
// meta.json with where it came from. Entries older than 7 days are removed.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DIRS, safeJoin, httpError, readJson, writeJson } = require('./util');

const ROOT = path.join(DIRS.data, 'recycle');
const KEEP_MS = 7 * 864e5;
const dirFor = (id) => path.join(ROOT, id);

async function move(src, dest) {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try {
    await fsp.rename(src, dest);
  } catch (e) {
    // Only copy across drives. A locked file (EBUSY/EPERM) must fail whole, not half-delete a folder.
    if (e.code !== 'EXDEV') throw e;
    await fsp.cp(src, dest, { recursive: true });
    await fsp.rm(src, { recursive: true, force: true });
  }
}

/** Move a server file or folder (relative path) into the trash. Returns the entry id. */
async function put(server, rel) {
  const src = safeJoin(server.dir, rel);
  if (src === path.resolve(server.dir)) throw httpError(400, 'Can\'t delete the server folder here.');
  const st = await fsp.stat(src);
  const entry = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const base = path.join(dirFor(server.id), entry);
  await move(src, path.join(base, path.basename(src)));
  await writeJson(path.join(base, 'meta.json'), { path: rel.replace(/\\/g, '/'), name: path.basename(src), dir: st.isDirectory(), size: st.isDirectory() ? null : st.size, deletedAt: Date.now() });
  return entry;
}

async function list(id) {
  let names = [];
  try { names = await fsp.readdir(dirFor(id)); } catch { return []; }
  const out = [];
  for (const entry of names) {
    const base = path.join(dirFor(id), entry);
    const meta = await readJson(path.join(base, 'meta.json'), null);
    if (meta) { out.push({ entry, ...meta }); continue; }
    // Older format: "<time>-<name>" with no record of the folder it came from.
    const m = /^(\d{13})-(.+)$/.exec(entry);
    const st = await fsp.stat(base).catch(() => null);
    if (m && st) out.push({ entry, legacy: true, path: m[2], name: m[2], dir: st.isDirectory(), size: st.isDirectory() ? null : st.size, deletedAt: Number(m[1]) });
  }
  return out.sort((a, b) => b.deletedAt - a.deletedAt).map((x) => ({ ...x, expiresAt: x.deletedAt + KEEP_MS }));
}

async function find(id, entry) {
  const item = (await list(id)).find((x) => x.entry === entry);
  if (!item) throw httpError(404, 'That item is no longer in the trash.');
  return item;
}

/** Put an item back where it was. A name already taken there gets " (restored)". */
async function restore(server, entry) {
  const item = await find(server.id, entry);
  const base = path.join(dirFor(server.id), entry);
  const src = item.legacy ? base : path.join(base, item.name);
  let dest = safeJoin(server.dir, item.path);
  if (fs.existsSync(dest)) {
    const ext = item.dir ? '' : path.extname(dest);
    const stem = dest.slice(0, dest.length - ext.length);
    let i = 1;
    do dest = `${stem} (restored${i > 1 ? ` ${i}` : ''})${ext}`; while (fs.existsSync(dest) && ++i);
  }
  await move(src, dest);
  if (!item.legacy) await fsp.rm(base, { recursive: true, force: true });
  return { ok: true, path: path.relative(server.dir, dest).replace(/\\/g, '/') };
}

async function remove(id, entry) {
  await find(id, entry);
  await fsp.rm(path.join(dirFor(id), entry), { recursive: true, force: true });
  return { ok: true };
}
async function empty(id) { await fsp.rm(dirFor(id), { recursive: true, force: true }); return { ok: true }; }

async function purge() {
  let ids = [];
  try { ids = await fsp.readdir(ROOT); } catch { return; }
  for (const id of ids) {
    for (const x of await list(id)) if (Date.now() > x.expiresAt) await fsp.rm(path.join(dirFor(id), x.entry), { recursive: true, force: true }).catch(() => {});
  }
}
// Downloads, uploads and exports in tmp are only needed briefly; drop anything a day old.
async function purgeTmp() {
  let names = [];
  try { names = await fsp.readdir(DIRS.tmp); } catch { return; }
  for (const n of names) {
    const p = path.join(DIRS.tmp, n);
    const st = await fsp.stat(p).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 864e5) await fsp.rm(p, { recursive: true, force: true }).catch(() => {});
  }
}
function start() {
  const run = () => { purge().catch(() => {}); purgeTmp().catch(() => {}); };
  run();
  setInterval(run, 6 * 3600e3).unref?.();
}

module.exports = { put, list, restore, remove, empty, purge, start };
