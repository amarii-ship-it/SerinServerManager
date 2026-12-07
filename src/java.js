'use strict';
// Finds or downloads the right Java for a Minecraft version (Eclipse Temurin from Adoptium).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DIRS, download, fetchJson, renameRetry } = require('./util');
const { extractZip } = require('./zip');

function platform() {
  const os = { win32: 'windows', darwin: 'mac', linux: 'linux' }[process.platform] || 'linux';
  const arch = { x64: 'x64', arm64: 'aarch64' }[process.arch] || 'x64';
  return { os, arch };
}

async function findJavaBin(dir, depth = 0) {
  if (depth > 5) return null;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return null; }
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  if (path.basename(dir) === 'bin' && entries.some((e) => e.name === exe)) return path.join(dir, exe);
  for (const e of entries) {
    if (e.isDirectory()) {
      const r = await findJavaBin(path.join(dir, e.name), depth + 1);
      if (r) return r;
    }
  }
  return null;
}

/** Java majors Adoptium publishes; odd old versions map to the next LTS. */
function normalizeMajor(m) {
  m = Number(m) || 21;
  if (m <= 8) return 8;
  if (m <= 11) return 11;
  if (m <= 17) return 17;
  if (m <= 21) return 21;
  return m;
}

const pending = new Map();

/** Returns the path of a java executable for this major version, downloading it once if needed. */
function ensureJava(major, log = () => {}, onProgress) {
  major = normalizeMajor(major);
  if (pending.has(major)) return pending.get(major);
  const p = (async () => {
    const dir = path.join(DIRS.runtime, `java-${major}`);
    const have = await findJavaBin(dir);
    if (have) return have;
    const { os, arch } = platform();
    const ext = os === 'windows' ? 'zip' : 'tar.gz';
    const archive = path.join(DIRS.tmp, `java-${major}.${ext}`);
    let url = null;
    for (const image of ['jre', 'jdk']) {
      try {
        const info = await fetchJson(`https://api.adoptium.net/v3/assets/latest/${major}/hotspot?os=${os}&architecture=${arch}&image_type=${image}&vendor=eclipse`);
        const pkg = info?.[0]?.binary?.package;
        if (pkg?.link) { url = pkg; break; }
      } catch { /* try next */ }
    }
    if (!url) throw new Error(`Java ${major} isn't available for this computer.`);
    log(`Downloading Java ${major}`);
    await download(url.link, archive, { sha256: url.checksum, onProgress });
    const tmpDir = dir + '.tmp';
    await fsp.rm(tmpDir, { recursive: true, force: true });
    await fsp.mkdir(tmpDir, { recursive: true });
    if (ext === 'zip') await extractZip(archive, tmpDir);
    else await require('tar').x({ file: archive, cwd: tmpDir });
    await fsp.rm(dir, { recursive: true, force: true });
    await renameRetry(tmpDir, dir);
    await fsp.rm(archive, { force: true });
    const bin = await findJavaBin(dir);
    if (!bin) throw new Error(`Java ${major} downloaded but java wasn't found inside it.`);
    if (process.platform !== 'win32') await fsp.chmod(bin, 0o755).catch(() => {});
    log(`Java ${major} ready`);
    return bin;
  })();
  pending.set(major, p);
  p.then(() => pending.delete(major), () => pending.delete(major));
  return p;
}

async function installedJava() {
  const out = [];
  let entries = [];
  try { entries = await fsp.readdir(DIRS.runtime); } catch {}
  for (const e of entries) {
    const m = /^java-(\d+)$/.exec(e);
    if (m && (await findJavaBin(path.join(DIRS.runtime, e)))) out.push(Number(m[1]));
  }
  return out.sort((a, b) => a - b);
}

module.exports = { ensureJava, normalizeMajor, installedJava, findJavaBin };
