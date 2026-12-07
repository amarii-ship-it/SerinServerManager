'use strict';
// Backups: zip the server folder (pausing world saves while running), restore, schedule.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DIRS, httpError } = require('./util');
const { createZip, extractZip } = require('./zip');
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

async function create(id, { auto = false, task } = {}) {
  const server = await servers.load(id);
  const running = servers.isRunning(id) && servers.rt(id).status === 'online';
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const file = `${stamp}${auto ? '-auto' : ''}.zip`;
  if (running) {
    task?.log('Saving the world');
    servers.command(id, 'save-off');
    await servers.commandAndWait(id, 'save-all flush', /Saved the game|Saved the world/i, 30000);
  }
  try {
    task?.log('Zipping files');
    const res = await createZip(server.dir, path.join(dirFor(id), file), { exclude: SKIP, onProgress: (d, t) => task?.progress(d, t) });
    server.lastBackup = Date.now();
    await servers.saveMeta(server);
    await prune(id, server.backupKeep || 10);
    return { file, skipped: res.skipped };
  } finally {
    if (running && servers.isRunning(id)) servers.command(id, 'save-on');
  }
}

async function prune(id, keep) {
  const autos = (await list(id)).filter((b) => b.auto);
  for (const b of autos.slice(keep)) await fsp.rm(path.join(dirFor(id), b.file), { force: true });
}

async function restore(id, file, { task } = {}) {
  if (servers.isRunning(id)) throw httpError(409, 'Stop the server first.');
  if (!/^[\w.-]+\.zip$/.test(file)) throw httpError(400, 'Bad backup name.');
  const server = await servers.load(id);
  const src = path.join(dirFor(id), file);
  const staging = server.dir + '.restoring';
  const old = server.dir + '.before-restore';
  await fsp.rm(staging, { recursive: true, force: true });
  task?.log('Unpacking backup');
  await extractZip(src, staging, { onProgress: (d, t) => task?.progress(d, t) });
  // Keep the current panel settings (name, memory) over the backup's copy.
  await fsp.mkdir(path.join(staging, '.serin'), { recursive: true });
  await fsp.copyFile(servers.metaFile(server.dir), servers.metaFile(staging));
  await fsp.rm(old, { recursive: true, force: true });
  await fsp.rename(server.dir, old);
  try {
    await fsp.rename(staging, server.dir);
  } catch (e) {
    await fsp.rename(old, server.dir);
    throw e;
  }
  await fsp.rm(old, { recursive: true, force: true });
  return { restored: file };
}

async function remove(id, file) {
  if (!/^[\w.-]+\.zip$/.test(file)) throw httpError(400, 'Bad backup name.');
  await fsp.rm(path.join(dirFor(id), file), { force: true });
}

/** Every minute: run due automatic backups. */
function startScheduler(runTask) {
  setInterval(async () => {
    for (const id of await servers.listIds()) {
      const s = await servers.load(id).catch(() => null);
      if (!s?.backupEveryHours) continue;
      if (Date.now() - (s.lastBackup || 0) < s.backupEveryHours * 3600e3) continue;
      if (servers.rt(id).backingUp) continue;
      servers.rt(id).backingUp = true;
      runTask({ label: `Backing up ${s.name}`, serverId: id }, (task) => create(id, { auto: true, task })).id;
      setTimeout(() => { servers.rt(id).backingUp = false; }, 60e3);
    }
  }, 60e3);
}

module.exports = { list, create, restore, remove, dirFor, startScheduler };
