'use strict';
// Windows Firewall: allow Serin's Java runtimes (and Serin itself, for wake on join) to accept
// connections from friends. One UAC prompt runs a short netsh script.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { execFile } = require('child_process');
const { DIRS, httpError } = require('./util');
const { findJavaBin } = require('./java');
const servers = require('./servers');

const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { windowsHide: true }, (e, out, err) => resolve({ code: e ? e.code || 1 : 0, out: String(out || ''), err: String(err || '') })));

/** Programs that need inbound access: every downloaded Java, custom Java paths, and Serin. */
async function programs() {
  const list = [];
  for (const e of await fsp.readdir(DIRS.runtime).catch(() => [])) {
    const m = /^java-(\d+)$/.exec(e);
    const bin = m && (await findJavaBin(path.join(DIRS.runtime, e)));
    if (bin) list.push({ name: `Serin Java ${m[1]}`, path: bin });
  }
  for (const id of await servers.listIds()) {
    const s = await servers.load(id).catch(() => null);
    if (s?.javaPath && fs.existsSync(s.javaPath)) list.push({ name: `Serin Java (${s.name})`, path: s.javaPath });
  }
  if (process.versions.electron) list.push({ name: 'Serin Server Manager', path: process.execPath });
  const seen = new Set();
  return list.filter((p) => (seen.has(p.path.toLowerCase()) ? false : seen.add(p.path.toLowerCase())));
}

/** Which programs already have an allow rule from Serin. Read-only, no admin needed. */
async function status() {
  if (process.platform !== 'win32') return { supported: false };
  const progs = await programs();
  const out = [];
  for (const p of progs) {
    const r = await run('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${p.name}`]);
    out.push({ ...p, allowed: r.code === 0 && /Allow/i.test(r.out) });
  }
  return { supported: true, programs: out, allAllowed: out.length > 0 && out.every((p) => p.allowed) };
}

/** Remove old rules for each program (including Windows' own Block rules), then add Allow rules. */
async function allow() {
  if (process.platform !== 'win32') throw httpError(400, 'Only on Windows.');
  const progs = await programs();
  if (!progs.length) throw httpError(409, 'Start a server once first, so Java is downloaded.');
  const q = (s) => s.replace(/"/g, '');
  const lines = ['@echo off'];
  for (const p of progs) {
    lines.push(`netsh advfirewall firewall delete rule name=all program="${q(p.path)}" >nul 2>&1`);
    for (const proto of ['TCP', 'UDP']) lines.push(`netsh advfirewall firewall add rule name="${q(p.name)}" dir=in action=allow program="${q(p.path)}" protocol=${proto} profile=private,public enable=yes >nul`);
  }
  const script = path.join(DIRS.tmp, `firewall-${Date.now()}.cmd`);
  await fsp.writeFile(script, lines.join('\r\n') + '\r\n');
  try {
    // Start-Process -Verb RunAs shows the UAC prompt; declining it makes PowerShell fail.
    const ps = `try { $p = Start-Process -FilePath '${script.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode } catch { exit 1223 }`;
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
    if (r.code === 1223) throw httpError(409, 'Cancelled at the Windows prompt.');
  } finally { await fsp.rm(script, { force: true }).catch(() => {}); }
  return status();
}

module.exports = { status, allow, programs };
