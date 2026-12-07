'use strict';
// Desktop window around the engine. The engine also runs on its own (npm run engine) for a future remote panel.
const { app, BrowserWindow, dialog, ipcMain, shell, Menu, Tray, nativeImage, powerSaveBlocker, Notification } = require('electron');
const path = require('path');
const fs = require('fs');

// App settings kept by the desktop wrapper. keepAwake: block system sleep while open.
// openAtLogin: start with Windows, hidden in the tray.
const SETTINGS = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { keepAwake: true, openAtLogin: false };
function loadSettings() { try { settings = { ...settings, ...JSON.parse(fs.readFileSync(SETTINGS(), 'utf8')) }; } catch {} }
function saveSettings() { try { fs.mkdirSync(path.dirname(SETTINGS()), { recursive: true }); fs.writeFileSync(SETTINGS(), JSON.stringify(settings, null, 2)); } catch {} }
let awakeId = null;
// Block sleep only while a server runs or waits for a join; an idle Serin shouldn't keep a laptop up.
function applyAwake() {
  let needed = false;
  try { const servers = require('../src/servers'); needed = servers.runningIds().length > 0 || require('../src/sleep').anyAsleep(); } catch {}
  const want = settings.keepAwake && needed;
  if (want && awakeId == null) awakeId = powerSaveBlocker.start('prevent-app-suspension');
  if (!want && awakeId != null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
}
setInterval(applyAwake, 30000).unref?.();
function applyLogin() {
  if (process.platform === 'win32' || process.platform === 'darwin') app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin, args: ['--hidden'] });
}

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setName('Serin Server Manager');
if (process.platform === 'win32') app.setAppUserModelId('app.serin.servermanager');

let win, engine, tray, quitting = false, toldTray = false, ready = false, wantShow = false;

async function createWindow() {
  const { startEngine } = require('../src/index');
  // A fixed port keeps the page origin the same between launches, so UI preferences survive.
  const token = require('crypto').randomBytes(24).toString('hex');
  engine = await startEngine({ port: 47815, token }).catch(() => startEngine({ port: 0, token }));
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 640,
    backgroundColor: '#100c2b', title: 'Serin Manager', show: false,
    icon: path.join(__dirname, 'tray.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: '#0c0922', symbolColor: '#a9a3d6', height: 34 },
    trafficLightPosition: { x: 14, y: 12 },
    webPreferences: { additionalArguments: [`--serin-token=${engine.token}`], preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => { ready = true; if (!process.argv.includes('--hidden') || wantShow) win.show(); else ensureTray(); });
  // Links to websites open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?:\/\/|modrinth:\/\/)/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(engine.url)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); } });
  // preventDefault has to run before any await, or the window is already gone.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    onClose().catch(() => {});
  });
  // Windows shutdown, restart or sign-out: stop servers so worlds save.
  win.on('query-session-end', (e) => {
    if (!anyRunning()) return;
    e.preventDefault();
    quitApp().catch(() => {});
  });
  win.on('session-end', () => { if (!quitting) quitApp().catch(() => {}); });
  await win.loadURL(engine.url);
}

async function onClose() {
  // With wake on join on, closing hides to the tray so the server can still be woken.
  if (await wakeServers()) {
    win.hide();
    ensureTray();
    if (!toldTray && Notification.isSupported()) { toldTray = true; new Notification({ title: 'Serin Manager', body: 'Still running in the tray.' }).show(); }
    return;
  }
  const running = await runningServers();
  if (running) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Stop and quit', 'Cancel'], defaultId: 0, cancelId: 1,
      title: 'Serin Manager', message: `${running} server${running === 1 ? ' is' : 's are'} running.`,
    });
    if (response !== 0) return;
  }
  await quitApp();
}

/** Stop every server, then quit. Safe to call more than once. */
let quitPromise = null;
function quitApp() {
  if (quitPromise) return quitPromise;
  quitting = true;
  if (win && !win.isDestroyed()) { win.webContents.executeJavaScript('document.title="Stopping servers…"').catch(() => {}); }
  quitPromise = (async () => { try { await engine?.stopAll(); } finally { app.quit(); } })();
  return quitPromise;
}
const anyRunning = () => require('../src/servers').runningIds().length > 0;

async function wakeServers() {
  const servers = require('../src/servers');
  for (const id of await servers.listIds()) { const s = await servers.load(id).catch(() => null); if (s && servers.wakeOn(s)) return true; }
  return false;
}
function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (!ready) { wantShow = true; return; }
  win.show(); if (win.isMinimized()) win.restore(); win.focus();
}
function ensureTray() {
  if (tray) return;
  const img = process.platform === 'win32' ? nativeImage.createFromPath(path.join(__dirname, 'tray.ico')) : nativeImage.createFromPath(path.join(__dirname, 'tray.png')).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Serin Manager');
  tray.on('click', showWindow);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open', click: showWindow },
    { label: 'Quit', click: () => { quitApp().catch(() => {}); } },
  ]));
}

async function runningServers() {
  const servers = require('../src/servers');
  let n = 0;
  for (const id of await servers.listIds()) if (servers.isRunning(id)) n++;
  return n;
}

// ---------- updates (GitHub Releases) ----------
let updater = null;
const updateState = { status: 'idle', version: null, error: null };
function sendUpdate() { if (win && !win.isDestroyed()) win.webContents.send('update', updateState); }
function setupUpdates() {
  if (!app.isPackaged) return;
  try { ({ autoUpdater: updater } = require('electron-updater')); } catch { return; }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => { updateState.status = 'checking'; sendUpdate(); });
  updater.on('update-available', (i) => { updateState.status = 'downloading'; updateState.version = i.version; sendUpdate(); });
  updater.on('update-not-available', () => { updateState.status = 'latest'; sendUpdate(); });
  updater.on('update-downloaded', (i) => { updateState.status = 'ready'; updateState.version = i.version; sendUpdate(); });
  updater.on('error', (e) => { updateState.status = 'error'; updateState.error = String(e?.message || e).split('\n')[0]; sendUpdate(); });
  const check = () => updater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000);
  setInterval(check, 6 * 3600e3);
}
ipcMain.handle('update-state', () => ({ ...updateState, current: app.getVersion() }));
ipcMain.handle('check-update', async () => { if (!updater) return { ...updateState, status: 'dev', current: app.getVersion() }; await updater.checkForUpdates().catch(() => {}); return { ...updateState, current: app.getVersion() }; });
ipcMain.handle('install-update', async () => {
  if (updateState.status !== 'ready') return;
  quitting = true;
  await engine.stopAll();
  updater.quitAndInstall(true, true); // silent install, then reopen
});

ipcMain.handle('keep-awake', (_e, on) => { if (typeof on === 'boolean') { settings.keepAwake = on; saveSettings(); applyAwake(); } return settings.keepAwake; });
ipcMain.handle('app-settings', (_e, patch) => {
  if (patch && typeof patch === 'object') {
    if ('openAtLogin' in patch) settings.openAtLogin = !!patch.openAtLogin;
    if ('keepAwake' in patch) settings.keepAwake = !!patch.keepAwake;
    saveSettings(); applyAwake(); applyLogin();
  }
  return { ...settings };
});
ipcMain.handle('relaunch', async () => { quitting = true; await engine.stopAll(); app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--hidden') }); app.exit(0); });

ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

app.on('second-instance', showWindow);
app.whenReady().then(async () => { loadSettings(); applyAwake(); applyLogin(); await createWindow(); setupUpdates(); }).catch((e) => { dialog.showErrorBox('Serin Manager could not start', String(e?.stack || e)); app.quit(); });
app.on('window-all-closed', () => { if (!tray) app.quit(); });
app.on('before-quit', (e) => {
  if (quitting || !engine) return;
  if (!anyRunning()) { quitting = true; return; }
  e.preventDefault();
  quitApp().catch(() => {});
});
