'use strict';
// Backups: zip the server folder (pausing world saves while running), restore, schedule.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DIRS, httpError, renameRetry } = require('./util');
const { createZip, extractZip, verifyZip, walkDir } = require('./zip');
const servers = require('./servers');

const dirFor = (id) => path.join(DIRS.backups, id);
const SKIP = (rel) => /^(logs|crash-reports|cache|\.serin\/content-cache\.json)(\/|$)/.test(rel) || /(^|\/)session\.lock$/.test(rel) || rel.endsWith('.part');

async function list(id) {
  let files = [];
  try { files = await fsp.readdir(dirFor(id)); } catch {}
  const out = [];
  for (const f of files.filter((x) => x.endsWith('.zip'))) {
    const st = await fsp.stat(path.join(dirFor(id), f)).catch(() => null);
    if (st) out.push({ file: f, size: st.size, at: st.mtimeMs, auto: f.includes('-auto') });
  }
  return out.sort((a, b) => b.at - a.at);
}

// One backup per server at a time: two at once would zip a world mid-save twice.
const backingUp = new Set();
async function create(id, opts = {}) {
  if (backingUp.has(id)) throw httpError(409, 'A backup is already running.');
  backingUp.add(id);
  try { return await createNow(id, opts); } finally { backingUp.delete(id); }
}
async function createNow(id, { auto = false, task, label = '', prune: doPrune = true } = {}) {
  const server = await servers.load(id);
  const st = servers.rt(id).status;
  if (st === 'starting' || st === 'stopping') throw httpError(409, `Wait until the server is ${st === 'starting' ? 'online' : 'stopped'}: the world is being written.`);
  const running = servers.isRunning(id) && st === 'online';
  let saved = true;
  await checkSpace(server, id);
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const tag = `${label ? `-${label}` : ''}${auto ? '-auto' : ''}`;
  let file = `${stamp}${tag}.zip`;
  for (let i = 2; fs.existsSync(path.join(dirFor(id), file)); i++) file = `${stamp}-${i}${tag}.zip`;
  if (running) {
    task?.log('Saving the world');
    servers.command(id, 'save-off');
    // Modded worlds can take a while to flush; wait up to 2 minutes for Minecraft to confirm.
    saved = await servers.commandAndWait(id, 'save-all flush', /Saved the game|Saved the world|All dimensions are saved/i, 120000);
    if (!saved) task?.log('Minecraft did not confirm the save. Backing up anyway; check this backup before relying on it.');
  }
  try {
    task?.log('Zipping files');
    const dest = path.join(dirFor(id), file);
    const res = await createZip(server.dir, dest, { exclude: SKIP, onProgress: (d, t) => task?.progress(d, t) });
    // Re-read the whole zip and check every file before calling it a backup.
    task?.log('Checking the backup');
    try { await verifyZip(dest); } catch (e) {
      await fsp.rm(dest, { force: true }).catch(() => {});
      throw httpError(500, `Backup failed its check and was deleted: ${e.message}`);
    }
    // World files that couldn't be read (locked) make the backup incomplete: say so.
    const missing = res.skipped.filter((r) => !/(^|\/)(logs|crash-reports)\//.test(r));
    server.lastBackup = Date.now();
    await servers.saveMeta(server);
    if (doPrune) await prune(id, server.backupKeep || 10);
    const warning = missing.length ? `Backup is missing ${missing.length} file${missing.length === 1 ? '' : 's'} that were in use: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? '…' : ''}` : (running && !saved ? 'Minecraft did not confirm the save before this backup.' : null);
    return { file, skipped: res.skipped, warning };
  } finally {
    if (running && servers.isRunning(id)) servers.command(id, 'save-on');
  }
}

/** Refuse to start a backup that can't fit, instead of leaving half a zip on a full disk. */
async function checkSpace(server, id) {
  if (typeof fsp.statfs !== 'function') return;
  await fsp.mkdir(dirFor(id), { recursive: true });
  let need = 0;
  for (const rel of await walkDir(server.dir, { exclude: SKIP })) { const st = await fsp.stat(path.join(server.dir, rel)).catch(() => null); if (st) need += st.size; }
  const fsInfo = await fsp.statfs(dirFor(id)).catch(() => null);
  if (!fsInfo) return;
  const free = fsInfo.bavail * fsInfo.bsize;
  const gb = (n) => `${(n / 1024 ** 3).toFixed(1)} GB`;
  // Zips of worlds shrink a little; leave headroom anyway.
  if (free < need * 1.05 + 256 * 1024 ** 2) throw httpError(507, `Not enough disk space for a backup: needs about ${gb(need)}, ${gb(free)} free.`);
}

async function prune(id, keep) {
  const autos = (await list(id)).filter((b) => b.auto);
  for (const b of autos.slice(keep)) await fsp.rm(path.join(dirFor(id), b.file), { force: true });
}

async function restore(id, file, opts = {}) {
  if (!/^[\w.-]+\.zip$/.test(file)) throw httpError(400, 'Bad backup name.');
  return servers.withBusy(id, 'the restore', () => restoreNow(id, file, opts));
}
async function restoreNow(id, file, { task } = {}) {
  const server = await servers.load(id);
  const src = path.join(dirFor(id), file);
  // Never replace a world with a damaged backup.
  task?.log('Checking the backup');
  await verifyZip(src).catch((e) => { throw httpError(409, `This backup is damaged, so nothing was changed: ${e.message}`); });
  // Back up the current state first, so the restore itself can be undone.
  task?.log('Backing up the current world first');
  // Not pruned now: cleanup could delete the very backup being restored.
  if (backingUp.has(id)) throw httpError(409, 'A backup is already running.');
  backingUp.add(id);
  let safety;
  try { safety = await createNow(id, { auto: true, task, label: 'before-restore', prune: false }); } finally { backingUp.delete(id); }
  const staging = server.dir + '.restoring';
  const old = server.dir + '.before-restore';
  await fsp.rm(staging, { recursive: true, force: true });
  task?.log('Unpacking backup');
  await extractZip(src, staging, { onProgress: (d, t) => task?.progress(d, t) });
  // Keep the current panel settings (name, memory, schedules), but the software (version, loader,
  // launch command, Java, pack) must match the files that came back, or the server won't start.
  await fsp.mkdir(path.join(staging, '.serin'), { recursive: true });
  const current = JSON.parse(await fsp.readFile(servers.metaFile(server.dir), 'utf8'));
  const fromBackup = await fsp.readFile(servers.metaFile(staging), 'utf8').then(JSON.parse).catch(() => null);
  const merged = { ...current };
  if (fromBackup) for (const k of ['type', 'mc', 'loader', 'launch', 'javaMajor', 'javaVersion', 'javaPath', 'pack']) { if (k in fromBackup) merged[k] = fromBackup[k]; else delete merged[k]; }
  await fsp.writeFile(servers.metaFile(staging), JSON.stringify(merged, null, 2));
  await fsp.rm(old, { recursive: true, force: true });
  await fsp.rename(server.dir, old);
  try {
    await renameRetry(staging, server.dir);
  } catch (e) {
    await fsp.rename(old, server.dir);
    throw e;
  }
  // The restore is done; a leftover old copy (Windows file lock) is only wasted space.
  await fsp.rm(old, { recursive: true, force: true }).catch(() => {});
  return { restored: file, safety: safety.file };
}

async function remove(id, file) {
  if (!/^[\w.-]+\.zip$/.test(file)) throw httpError(400, 'Bad backup name.');
  await fsp.rm(path.join(dirFor(id), file), { force: true });
}

module.exports = { list, create, restore, remove, dirFor };
