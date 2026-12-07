'use strict';
// Server software: version lists and installs for Vanilla, Paper, Purpur, Fabric, Forge and NeoForge.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');
const { fetchJson, fetchText, download, compareMc, exists } = require('./util');
const { ensureJava } = require('./java');

const TYPES = {
  vanilla: { label: 'Vanilla', content: null, loaders: [] },
  paper: { label: 'Paper', content: 'plugins', loaders: ['paper', 'spigot', 'bukkit'] },
  purpur: { label: 'Purpur', content: 'plugins', loaders: ['purpur', 'paper', 'spigot', 'bukkit'] },
  fabric: { label: 'Fabric', content: 'mods', loaders: ['fabric'] },
  forge: { label: 'Forge', content: 'mods', loaders: ['forge'] },
  neoforge: { label: 'NeoForge', content: 'mods', loaders: ['neoforge'] },
};

// ---- small cache so version lists don't hit the network every click ----
const cache = new Map();
async function cached(key, ms, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ms) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  return v;
}

const mojangManifest = () => cached('mojang', 10 * 60e3, () => fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'));

async function mojangVersion(mc) {
  const m = await mojangManifest();
  const v = m.versions.find((x) => x.id === mc);
  if (!v) return null;
  return cached('mv:' + mc, 60 * 60e3, () => fetchJson(v.url));
}

/** Java major version Minecraft needs, from Mojang's own metadata. */
async function javaMajorFor(mc) {
  try {
    const v = await mojangVersion(mc);
    if (v?.javaVersion?.majorVersion) return v.javaVersion.majorVersion;
  } catch {}
  // Offline fallback by version number.
  if (compareMc(mc, '26') >= 0) return 25;
  if (compareMc(mc, '1.20.5') >= 0) return 21;
  if (compareMc(mc, '1.18') >= 0) return 17;
  if (compareMc(mc, '1.17') >= 0) return 16;
  return 8;
}

const isStableMc = (v) => /^\d+(\.\d+)+$/.test(v);

/** Minecraft versions each server type supports, newest first. */
async function listVersions(type, { snapshots = false } = {}) {
  switch (type) {
    case 'vanilla': {
      const m = await mojangManifest();
      return m.versions.filter((v) => v.type === 'release' || (snapshots && v.type === 'snapshot')).map((v) => v.id);
    }
    case 'paper': {
      const d = await cached('paper', 10 * 60e3, () => fetchJson('https://fill.papermc.io/v3/projects/paper'));
      return Object.values(d.versions).flat().filter((v) => snapshots || isStableMc(v)).sort((a, b) => compareMc(b, a));
    }
    case 'purpur': {
      const d = await cached('purpur', 10 * 60e3, () => fetchJson('https://api.purpurmc.org/v2/purpur'));
      return d.versions.slice().reverse();
    }
    case 'fabric': {
      const d = await cached('fabric', 10 * 60e3, () => fetchJson('https://meta.fabricmc.net/v2/versions/game'));
      return d.filter((v) => snapshots || v.stable).map((v) => v.version);
    }
    case 'forge': {
      const d = await forgePromos();
      const set = new Set(Object.keys(d.promos).map((k) => k.replace(/-(latest|recommended)$/, '')));
      return [...set].filter((v) => compareMc(v, '1.12') >= 0).sort((a, b) => compareMc(b, a));
    }
    case 'neoforge': {
      const all = await neoforgeVersions();
      const set = new Set(all.map(neoToMc).filter(Boolean));
      return [...set].sort((a, b) => compareMc(b, a));
    }
  }
  throw new Error('Unknown server type ' + type);
}

const forgePromos = () => cached('forge', 10 * 60e3, () => fetchJson('https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json'));

async function neoforgeVersions() {
  return cached('neo', 10 * 60e3, async () => {
    const xml = await fetchText('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
    return [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]);
  });
}
/** NeoForge 21.1.77 -> Minecraft 1.21.1; 26.1.2.130 -> 26.1.2; 26.3.0.119 -> 26.3. */
function neoToMc(v) {
  const p = v.split('-')[0].split('.').map(Number);
  if (p.length < 3 || p.some(isNaN)) return null;
  if (p[0] >= 26) return p[2] ? `${p[0]}.${p[1]}.${p[2]}` : `${p[0]}.${p[1]}`;
  return p[1] ? `1.${p[0]}.${p[1]}` : `1.${p[0]}`;
}

/** Loader versions for a Minecraft version, newest first. */
async function listLoaderVersions(type, mc) {
  if (type === 'fabric') {
    const d = await fetchJson(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mc)}`);
    return d.map((x) => ({ id: x.loader.version, stable: x.loader.stable }));
  }
  if (type === 'forge') {
    const d = await forgePromos();
    const out = [];
    const rec = d.promos[`${mc}-recommended`];
    const lat = d.promos[`${mc}-latest`];
    if (rec) out.push({ id: rec, stable: true });
    if (lat && lat !== rec) out.push({ id: lat, stable: false });
    return out;
  }
  if (type === 'neoforge') {
    const all = await neoforgeVersions();
    return all.filter((v) => neoToMc(v) === mc).reverse().map((v) => ({ id: v, stable: !/beta|alpha/.test(v) }));
  }
  return [];
}

async function defaultLoader(type, mc) {
  const list = await listLoaderVersions(type, mc);
  return (list.find((x) => x.stable) || list[0])?.id || null;
}

function runJava(java, args, cwd, log) {
  return new Promise((resolve, reject) => {
    const p = spawn(java, args, { cwd, windowsHide: true });
    let tail = '';
    const onData = (d) => {
      const s = d.toString();
      tail = (tail + s).slice(-4000);
      for (const line of s.split(/\r?\n/)) if (line.trim()) log(line.trim());
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('Installer failed:\n' + tail.split('\n').slice(-8).join('\n')))));
  });
}

/** Turn the installer's run.bat / run.sh into a launch arg list we control. */
async function launchFromRunScript(dir) {
  const file = path.join(dir, process.platform === 'win32' ? 'run.bat' : 'run.sh');
  const text = await fsp.readFile(file, 'utf8');
  // Newer installers write `exec java ...`; older ones just `java ...`.
  const line = text.split(/\r?\n/).find((l) => /^\s*(exec\s+)?"?java"?\s/.test(l));
  if (!line) throw new Error('Could not read the launch command from ' + path.basename(file));
  const tokens = line.trim().replace(/^exec\s+/, '').split(/\s+/).slice(1);
  const args = tokens.filter((t) => !/^@user_jvm_args\.txt$/.test(t) && !/^(%\*|"\$@"|\$@)$/.test(t) && t !== 'nogui');
  return { kind: 'args', args };
}

/**
 * Download/install server software into dir.
 * Returns { launch, loaderVersion, javaMajor }.
 */
async function install(dir, { type, mc, loader }, log = () => {}, onProgress) {
  await fsp.mkdir(dir, { recursive: true });
  const javaMajor = await javaMajorFor(mc);
  const jarPath = path.join(dir, 'server.jar');
  switch (type) {
    case 'vanilla': {
      const v = await mojangVersion(mc);
      if (!v?.downloads?.server) throw new Error(`Minecraft ${mc} has no server download.`);
      log(`Downloading Minecraft ${mc}`);
      await download(v.downloads.server.url, jarPath, { sha1: v.downloads.server.sha1, onProgress });
      return { launch: { kind: 'jar', jar: 'server.jar' }, loaderVersion: null, javaMajor };
    }
    case 'paper': {
      const b = await fetchJson(`https://fill.papermc.io/v3/projects/paper/versions/${encodeURIComponent(mc)}/builds/latest`);
      const dl = b.downloads['server:default'];
      log(`Downloading Paper ${mc} build ${b.id}`);
      await download(dl.url, jarPath, { sha256: dl.checksums?.sha256, onProgress });
      return { launch: { kind: 'jar', jar: 'server.jar' }, loaderVersion: String(b.id), javaMajor };
    }
    case 'purpur': {
      const info = await fetchJson(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mc)}/latest`);
      log(`Downloading Purpur ${mc} build ${info.build}`);
      await download(`https://api.purpurmc.org/v2/purpur/${encodeURIComponent(mc)}/${info.build}/download`, jarPath, { onProgress });
      return { launch: { kind: 'jar', jar: 'server.jar' }, loaderVersion: String(info.build), javaMajor };
    }
    case 'fabric': {
      loader = loader || (await defaultLoader('fabric', mc));
      const inst = await fetchJson('https://meta.fabricmc.net/v2/versions/installer');
      const installer = (inst.find((x) => x.stable) || inst[0]).version;
      log(`Downloading Fabric ${loader} for ${mc}`);
      await download(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(mc)}/${encodeURIComponent(loader)}/${encodeURIComponent(installer)}/server/jar`, jarPath, { onProgress });
      return { launch: { kind: 'jar', jar: 'server.jar' }, loaderVersion: loader, javaMajor };
    }
    case 'forge':
    case 'neoforge': {
      loader = loader || (await defaultLoader(type, mc));
      if (!loader) throw new Error(`No ${TYPES[type].label} version for Minecraft ${mc}.`);
      const url = type === 'forge'
        ? `https://maven.minecraftforge.net/net/minecraftforge/forge/${mc}-${loader}/forge-${mc}-${loader}-installer.jar`
        : `https://maven.neoforged.net/releases/net/neoforged/neoforge/${loader}/neoforge-${loader}-installer.jar`;
      const installerJar = path.join(dir, 'installer.jar');
      log(`Downloading ${TYPES[type].label} ${loader} installer`);
      await download(url, installerJar, { onProgress });
      const java = await ensureJava(javaMajor, log);
      log(`Installing ${TYPES[type].label} ${loader}`);
      await runJava(java, ['-jar', installerJar, '--installServer'], dir, (l) => { if (/^(Downloading|Extracting|Processor|Successfully|Considering)/.test(l)) log(l); });
      await fsp.rm(installerJar, { force: true });
      await fsp.rm(installerJar + '.log', { force: true });
      let launch;
      if ((await exists(path.join(dir, 'run.bat'))) || (await exists(path.join(dir, 'run.sh')))) launch = await launchFromRunScript(dir);
      else {
        // Old Forge (1.12 to 1.16): a runnable jar in the folder.
        const jar = (await fsp.readdir(dir)).find((f) => /^forge-.*\.jar$/.test(f) && !/installer/.test(f));
        if (!jar) throw new Error('Forge installed but no server jar was found.');
        launch = { kind: 'jar', jar };
      }
      return { launch, loaderVersion: loader, javaMajor };
    }
  }
  throw new Error('Unknown server type ' + type);
}

/** Remove the files a previous install left, before switching software. */
async function cleanSoftware(dir) {
  for (const f of ['server.jar', 'run.bat', 'run.sh', 'user_jvm_args.txt', 'libraries', 'versions', '.fabric']) {
    await fsp.rm(path.join(dir, f), { recursive: true, force: true });
  }
  for (const f of await fsp.readdir(dir).catch(() => [])) {
    if (/^(forge|neoforge)-.*\.jar$/.test(f)) await fsp.rm(path.join(dir, f), { force: true });
  }
}

module.exports = { TYPES, listVersions, listLoaderVersions, defaultLoader, install, cleanSoftware, javaMajorFor, neoToMc, mojangManifest };
