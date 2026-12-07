'use strict';
// Scheduled restarts, backups, stops, starts and commands, per server.
const crypto = require('crypto');
const servers = require('./servers');
const backups = require('./backups');
const { httpError } = require('./util');

const ACTIONS = ['restart', 'backup', 'stop', 'start', 'command'];
const WARN_SECONDS = 60;

function clean(list) {
  if (!Array.isArray(list)) throw httpError(400, 'Bad schedule.');
  return list.map((s) => {
    if (!ACTIONS.includes(s.action)) throw httpError(400, 'Unknown action.');
    if (!s || typeof s !== 'object') throw httpError(400, 'Bad schedule.');
    let when;
    if (s.when?.type === 'daily') {
      const m = /^(\d\d):(\d\d)$/.exec(String(s.when.time || '04:00'));
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw httpError(400, 'Time must be HH:MM.');
      const raw = s.when.days ?? [0, 1, 2, 3, 4, 5, 6];
      if (!Array.isArray(raw)) throw httpError(400, 'Pick at least one day.');
      const days = [...new Set(raw.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
      if (!days.length) throw httpError(400, 'Pick at least one day.');
      when = { type: 'daily', time: m[0], days };
    } else when = { type: 'every', hours: Math.min(168, Math.max(1, Number(s.when?.hours) || 6)) };
    return { id: s.id || crypto.randomUUID(), action: s.action, when, command: String(s.command || '').slice(0, 200), warn: s.warn !== false, enabled: s.enabled !== false, lastRun: s.lastRun || null, createdAt: s.createdAt || Date.now() };
  });
}

/** Next time this schedule runs, as a timestamp. */
function nextRun(s, now = Date.now()) {
  if (s.when.type === 'every') return (s.lastRun || s.createdAt) + s.when.hours * 3600e3;
  const [hh, mm] = s.when.time.split(':').map(Number);
  for (let i = 0; i < 8; i++) {
    const d = new Date(now); d.setDate(d.getDate() + i); d.setHours(hh, mm, 0, 0);
    if (d.getTime() > now - 60e3 && s.when.days.includes(d.getDay()) && (!s.lastRun || d.getTime() - s.lastRun > 120e3)) return d.getTime();
  }
  return null;
}

async function list(id) {
  const server = await migrate(await servers.load(id));
  return (server.schedules || []).map((s) => ({ ...s, next: s.enabled ? nextRun(s) : null }));
}

async function save(id, items) {
  const server = await servers.load(id);
  server.schedules = clean(items);
  await servers.saveMeta(server);
  return list(id);
}

/** Older versions kept automatic backups as backupEveryHours. */
async function migrate(server) {
  if (server.backupEveryHours) {
    server.schedules = [...(server.schedules || []), ...clean([{ action: 'backup', when: { type: 'every', hours: server.backupEveryHours } }])];
    server.backupEveryHours = 0;
    await servers.saveMeta(server);
  }
  return server;
}

const say = (id, text) => { try { servers.command(id, `say ${text}`); } catch {} };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(id, s, runTask) {
  const running = servers.isRunning(id) && servers.rt(id).status === 'online';
  const players = servers.rt(id).players.size;
  const warnFirst = async (what) => {
    if (s.warn && players > 0) { say(id, `${what} in ${WARN_SECONDS} seconds`); await wait(WARN_SECONDS * 1000); }
  };
  switch (s.action) {
    case 'restart':
      if (!running) return;
      servers.panelLog(id, 'Scheduled restart');
      await warnFirst('Restarting');
      return servers.restart(id);
    case 'stop':
      if (!running) return;
      servers.panelLog(id, 'Scheduled stop');
      await warnFirst('Stopping');
      return servers.stop(id);
    case 'start':
      if (servers.isRunning(id)) return;
      servers.panelLog(id, 'Scheduled start');
      return servers.start(id, { skipChecks: true });
    case 'command':
      if (running && s.command) servers.command(id, s.command);
      return;
    case 'backup':
      return runTask({ label: 'Scheduled backup', serverId: id }, (task) => backups.create(id, { auto: true, task }));
  }
}

const busy = new Set();
function start(runTask) {
  setInterval(() => tick(runTask).catch(() => {}), 30e3);
}
async function tick(runTask) {
  if (require('./events').bus.frozen) return;
  {
    for (const id of await servers.listIds()) {
      let server;
      try { server = await migrate(await servers.load(id)); } catch { continue; }
      let changed = false;
      for (const s of server.schedules || []) {
        if (!s.enabled || busy.has(s.id)) continue;
        const next = nextRun(s);
        if (next == null || next > Date.now()) continue;
        s.lastRun = Date.now();
        changed = true;
        busy.add(s.id);
        run(id, s, runTask).catch((e) => servers.panelLog(id, `Scheduled ${s.action} failed: ${e.message}`, 'ERROR')).finally(() => busy.delete(s.id));
      }
      if (changed) await servers.saveMeta(server).catch(() => {});
    }
  }
}

module.exports = { list, save, start, nextRun };
