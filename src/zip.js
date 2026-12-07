'use strict';
const { renameRetry } = require('./util');
// Zip helpers built on yauzl (read) and yazl (write).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const yauzl = require('yauzl');
const yazl = require('yazl');
const { pipeline } = require('stream/promises');

const openZip = (src) => new Promise((resolve, reject) => {
  const cb = (err, zip) => (err ? reject(err) : resolve(zip));
  if (Buffer.isBuffer(src)) yauzl.fromBuffer(src, { lazyEntries: true, decodeStrings: true }, cb);
  else yauzl.open(src, { lazyEntries: true, decodeStrings: true, autoClose: false }, cb);
});

/** Walk every entry: onEntry(entry, openStream) may return a promise. */
async function walkZip(src, onEntry) {
  const zip = await openZip(src);
  try {
    await new Promise((resolve, reject) => {
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', async (entry) => {
        try {
          const open = () => new Promise((res, rej) => zip.openReadStream(entry, (e, s) => (e ? rej(e) : res(s))));
          const stop = await onEntry(entry, open);
          if (stop === false) return resolve();
          zip.readEntry();
        } catch (e) { reject(e); }
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const c of stream) chunks.push(c);
  return Buffer.concat(chunks);
}

async function listZip(src) {
  const names = [];
  await walkZip(src, (e) => { names.push(e.fileName); });
  return names;
}

/** Read several entries (exact names, or a predicate) into Buffers. */
async function readEntries(src, want) {
  const out = {};
  const match = typeof want === 'function' ? want : (n) => want.includes(n);
  await walkZip(src, async (e, open) => {
    if (!e.fileName.endsWith('/') && match(e.fileName)) out[e.fileName] = await streamToBuffer(await open());
  });
  return out;
}
async function readEntry(src, name) {
  return (await readEntries(src, [name]))[name] || null;
}

/** Resolve an archive path under dest, refusing anything that escapes it. */
function safeTarget(dest, rel) {
  const clean = rel.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.').join('/');
  if (!clean || clean.split('/').includes('..')) return null;
  const full = path.resolve(dest, clean);
  const root = path.resolve(dest);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

/**
 * Extract a zip into dest. map(name) returns the relative output path, or null to skip.
 * onProgress(done, total) counts entries.
 */
async function extractZip(src, dest, { map = (n) => n, onProgress } = {}) {
  await fsp.mkdir(dest, { recursive: true });
  let total = 0;
  if (onProgress) total = (await listZip(src)).length;
  let done = 0;
  await walkZip(src, async (e, open) => {
    done++;
    const rel = map(e.fileName);
    if (rel != null) {
      const target = safeTarget(dest, rel);
      if (target) {
        if (e.fileName.endsWith('/')) await fsp.mkdir(target, { recursive: true });
        else {
          await fsp.mkdir(path.dirname(target), { recursive: true });
          await pipeline(await open(), fs.createWriteStream(target));
          const mode = (e.externalFileAttributes >>> 16) & 0o777;
          if (mode & 0o100) await fsp.chmod(target, 0o755).catch(() => {});
        }
      }
    }
    if (onProgress && done % 25 === 0) onProgress(done, total);
  });
  onProgress && onProgress(total, total);
}

/** List files under dir (relative paths with forward slashes). */
async function walkDir(dir, { exclude = () => false } = {}, base = dir, out = [], seen = new Set()) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
  // Follow symlinked folders (a world on another drive) once each, so cycles end.
  try { const real = await fsp.realpath(dir); if (seen.has(real)) return out; seen.add(real); } catch {}
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (exclude(rel, ent)) continue;
    let isDir = ent.isDirectory(); let isFile = ent.isFile();
    if (ent.isSymbolicLink()) { const st = await fsp.stat(full).catch(() => null); isDir = !!st?.isDirectory(); isFile = !!st?.isFile(); }
    if (isDir) await walkDir(full, { exclude }, base, out, seen);
    else if (isFile) out.push(rel);
  }
  return out;
}

/**
 * Zip a folder. files: optional explicit list of [relPath, absPath] pairs.
 * Files that can't be read (locked by a running server) are skipped and reported.
 */
async function createZip(srcDir, destFile, { exclude, files, extra = [], onProgress } = {}) {
  const list = files || (await walkDir(srcDir, { exclude })).map((rel) => [rel, path.join(srcDir, rel)]);
  const zip = new yazl.ZipFile();
  const skipped = [];
  await fsp.mkdir(path.dirname(destFile), { recursive: true });
  const tmp = `${destFile}.${Math.random().toString(36).slice(2, 8)}.part`;
  const done = pipeline(zip.outputStream, fs.createWriteStream(tmp));
  done.catch(() => {}); // awaited below; this stops an early write error from crashing the engine
  let i = 0;
  for (const [rel, abs] of list) {
    i++;
    try {
      const st = await fsp.stat(abs);
      // Read small files up front so a locked file fails here, not mid-stream.
      if (st.size < 8 * 1024 * 1024) zip.addBuffer(await fsp.readFile(abs), rel, { mtime: st.mtime });
      else {
        const fd = await fsp.open(abs, 'r'); await fd.close();
        zip.addFile(abs, rel, { mtime: st.mtime });
      }
    } catch {
      skipped.push(rel);
    }
    if (onProgress && i % 50 === 0) onProgress(i, list.length);
  }
  for (const [rel, buf] of extra) zip.addBuffer(Buffer.isBuffer(buf) ? buf : Buffer.from(buf), rel);
  zip.end();
  try { await done; } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  await renameRetry(tmp, destFile);
  onProgress && onProgress(list.length, list.length);
  return { count: list.length - skipped.length, skipped };
}

/**
 * Read every entry of a zip and check its CRC32, and that each level.dat (gzip) unpacks.
 * yauzl doesn't check CRCs itself. Returns { entries, bytes } or throws with the bad entry's name.
 */
async function verifyZip(src, { onProgress } = {}) {
  const zlib = require('zlib');
  let entries = 0; let bytes = 0;
  await walkZip(src, async (e, open) => {
    if (e.fileName.endsWith('/')) return;
    const stream = await open();
    let crc = 0; const keep = /(^|\/)level\.dat$/.test(e.fileName) ? [] : null;
    for await (const chunk of stream) { crc = zlib.crc32(chunk, crc); bytes += chunk.length; if (keep) keep.push(chunk); }
    if ((crc >>> 0) !== (e.crc32 >>> 0)) throw new Error(`${e.fileName} is damaged in the backup.`);
    if (keep) { try { zlib.gunzipSync(Buffer.concat(keep)); } catch { throw new Error(`${e.fileName} in the backup isn't readable.`); } }
    entries++;
    if (onProgress && entries % 200 === 0) onProgress(entries);
  });
  return { entries, bytes };
}

module.exports = { verifyZip, walkZip, listZip, readEntries, readEntry, extractZip, createZip, walkDir, safeTarget, streamToBuffer };
