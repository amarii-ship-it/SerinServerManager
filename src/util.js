'use strict';
// Small helpers shared by the whole panel: paths, downloads, JSON files, server.properties.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

const ROOT = path.resolve(__dirname, '..');
const os = require('os');
// All servers, backups and Java runtimes live in one easy-to-find folder.
// Where the data folder lives is remembered in a small file in the home folder, so it can be moved.
const DEFAULT_DATA = path.join(os.homedir(), 'Serin Server Manager');
const POINTER = path.join(os.homedir(), '.serin-server-manager.json');
function chosenData() {
  try { const d = JSON.parse(fs.readFileSync(POINTER, 'utf8')).dataDir; if (d && path.isAbsolute(d)) return d; } catch {}
  return DEFAULT_DATA;
}
const DATA = process.env.SERIN_DATA ? path.resolve(process.env.SERIN_DATA) : chosenData();
const DIRS = {
  data: DATA,
  servers: path.join(DATA, 'servers'),
  backups: path.join(DATA, 'backups'),
  runtime: path.join(DATA, 'runtime'),
  tmp: path.join(DATA, 'tmp'),
  cache: path.join(DATA, 'cache'),
};
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

const UA = 'serin-server-manager/0.1.0';

async function request(url, opts = {}) {
  let res;
  try {
    res = await fetch(url, { redirect: 'follow', ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
  } catch (e) {
    const why = e.cause?.code || e.cause?.message || '';
    // Certificate errors usually mean antivirus HTTPS scanning or a proxy, not a dead connection.
    if (/CERT|SELF_SIGNED|UNABLE_TO_/i.test(why)) throw new Error(`Can't verify ${new URL(url).host} (${why}). Antivirus HTTPS scanning or a proxy may be in the way.`);
    throw new Error(`Can't reach ${new URL(url).host}${why ? ` (${why})` : ''}. Check your internet connection.`);
  }
  if (!res.ok) {
    let body = '';
    try { body = (await res.text()).slice(0, 200); } catch {}
    const err = new Error(`${new URL(url).host} answered ${res.status}${body ? ': ' + body : ''}`);
    err.status = res.status;
    throw err;
  }
  return res;
}
/**
 * rename, retried on Windows while antivirus scans a file it just saw written
 * (EPERM/EACCES/EBUSY for a few seconds). For files Serin just created, not user files.
 */
async function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { return await fsp.rename(from, to); } catch (e) {
      if (process.platform !== 'win32' || i >= 12 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, Math.min(2000, 100 * 2 ** i)));
    }
  }
}

const fetchJson = async (url, opts) => (await request(url, opts)).json();
const fetchText = async (url, opts) => (await request(url, opts)).text();

/** Download url to dest. Verifies sha1/sha256/sha512 when given. onProgress(bytesDone, bytesTotal). */
async function download(url, dest, { sha1, sha256, sha512, onProgress } = {}) {
  const res = await request(url);
  const total = Number(res.headers.get('content-length')) || 0;
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.part`;
  const out = fs.createWriteStream(tmp);
  // Write errors (disk full, locked file) arrive as events; turn them into a rejection.
  let outErr = null;
  const failed = new Promise((_, reject) => out.on('error', (e) => { outErr = e; reject(e); }));
  failed.catch(() => {});
  const hashes = {};
  if (sha1) hashes.sha1 = [crypto.createHash('sha1'), sha1];
  if (sha256) hashes.sha256 = [crypto.createHash('sha256'), sha256];
  if (sha512) hashes.sha512 = [crypto.createHash('sha512'), sha512];
  let done = 0;
  let lastReport = 0;
  try {
    for await (const chunk of Readable.fromWeb(res.body)) {
      for (const [h] of Object.values(hashes)) h.update(chunk);
      done += chunk.length;
      if (outErr) throw outErr;
      if (!out.write(chunk)) await Promise.race([new Promise((r) => out.once('drain', r)), failed]);
      const now = Date.now();
      if (onProgress && now - lastReport > 250) { lastReport = now; onProgress(done, total); }
    }
    await Promise.race([new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve()))), failed]);
  } catch (e) {
    out.destroy();
    await fsp.rm(tmp, { force: true });
    throw e;
  }
  for (const [name, [h, expected]] of Object.entries(hashes)) {
    if (h.digest('hex') !== String(expected).toLowerCase()) {
      await fsp.rm(tmp, { force: true });
      throw new Error(`Download of ${path.basename(dest)} was corrupted. Try again.`);
    }
  }
  await renameRetry(tmp, dest);
  onProgress && onProgress(done, total || done);
  return dest;
}

/** Join a user-supplied relative path onto root, refusing anything that escapes root. */
function safeJoin(root, rel = '') {
  const cleaned = String(rel).replace(/\\/g, '/').replace(/^\/+/, '');
  const full = path.resolve(root, cleaned);
  const r = path.resolve(root);
  if (full !== r && !full.startsWith(r + path.sep)) throw httpError(400, 'That path is outside the server folder.');
  return full;
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJson(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2));
  await renameRetry(tmp, file);
}
async function exists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

async function sha1File(file) {
  const h = crypto.createHash('sha1');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

// ---- server.properties (keeps comments and ordering) ----
function parseProperties(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^\s*[#!]/.test(line)) continue;
    const i = line.search(/[=:]/);
    if (i < 0) continue;
    out[line.slice(0, i).trim()] = unescapeProp(line.slice(i + 1).trim());
  }
  return out;
}
// One pass, like Java's Properties: "\\u0041" (a typed backslash) stays as text.
function unescapeProp(v) {
  return v.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, x) => (x.length === 5 ? String.fromCharCode(parseInt(x.slice(1), 16)) : ({ n: '\n', t: '\t', r: '\r' }[x] || x)));
}
function escapeProp(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).replace(/^ /, '\\ ');
}
async function updateProperties(file, changes) {
  let text = '';
  try { text = await fsp.readFile(file, 'utf8'); } catch {}
  const lines = text ? text.split(/\r?\n/) : ['#Minecraft server properties'];
  const left = { ...changes };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*[#!]/.test(line)) continue;
    const j = line.search(/[=:]/);
    if (j < 0) continue;
    const key = line.slice(0, j).trim();
    if (key in left) { lines[i] = `${key}=${escapeProp(left[key])}`; delete left[key]; }
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const [k, v] of Object.entries(left)) lines.push(`${k}=${escapeProp(v)}`);
  await fsp.writeFile(file, lines.join('\n') + '\n');
}

function slugify(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'server';
}

/** Compare Minecraft versions like 1.20.4 / 26.1 (numeric parts only). */
function compareMc(a, b) {
  const pa = String(a).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

module.exports = {
  renameRetry, ROOT, DIRS, DEFAULT_DATA, POINTER, UA, request, fetchJson, fetchText, download, safeJoin, httpError, readJson, writeJson, exists,
  sha1File, parseProperties, updateProperties, slugify, compareMc,
};
