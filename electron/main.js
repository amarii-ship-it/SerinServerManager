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
function applyAwake() {
  if (settings.keepAwake && awakeId == null) awakeId = powerSaveBlocker.start('prevent-app-suspension');
  if (!settings.keepAwake && awakeId != null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
}
function applyLogin() {
  if (process.platform === 'win32' || process.platform === 'darwin') app.setLoginItemSettings({ openAtLogin: !!settings.openAtLogin, args: ['--hidden'] });
}

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setName('Serin Server Manager');
if (process.platform === 'win32') app.setAppUserModelId('app.serin.servermanager');

let win, engine, tray, quitting = false, toldTray = false;

async function createWindow() {
  const { startEngine } = require('../src/index');
  engine = await startEngine({ port: 0 });
  win = new BrowserWindow({
    width: 1440, height: 920, minWidth: 980, minHeight: 640,
    backgroundColor: '#100c2b', title: 'Serin Manager', show: false,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: '#0c0922', symbolColor: '#a9a3d6', height: 34 },
    trafficLightPosition: { x: 14, y: 12 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => { if (!process.argv.includes('--hidden')) win.show(); else ensureTray(); });
  // Links to websites open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(engine.url)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); } });
  win.on('close', async (e) => {
    if (quitting) return;
    // With wake on join on, closing hides to the tray so the server can still be woken.
    if (await wakeServers()) {
      e.preventDefault();
      win.hide();
      ensureTray();
      if (!toldTray && Notification.isSupported()) { toldTray = true; new Notification({ title: 'Serin Manager', body: 'Still running in the tray.' }).show(); }
      return;
    }
    const running = await runningServers();
    if (!running) return;
    e.preventDefault();
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Stop and quit', 'Cancel'], defaultId: 0, cancelId: 1,
      title: 'Serin Manager', message: `${running} server${running === 1 ? ' is' : 's are'} running.`,
    });
    if (response !== 0) return;
    quitting = true;
    win.webContents.executeJavaScript('document.title="Stopping servers…"').catch(() => {});
    await engine.stopAll();
    app.quit();
  });
  await win.loadURL(engine.url);
}

async function wakeServers() {
  const servers = require('../src/servers');
  for (const id of await servers.listIds()) { const s = await servers.load(id).catch(() => null); if (s?.wakeOnJoin) return true; }
  return false;
}
function showWindow() { if (!win) return; win.show(); if (win.isMinimized()) win.restore(); win.focus(); }
function ensureTray() {
  if (tray) return;
  const img = nativeImage.createFromPath(path.join(__dirname, 'tray.png')).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Serin Manager');
  tray.on('click', showWindow);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open', click: showWindow },
    { label: 'Quit', click: async () => { quitting = true; await engine?.stopAll(); app.quit(); } },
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
function sendUpdate() { win?.webContents.send('update', updateState); }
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
ipcMain.handle('relaunch', async () => { quitting = true; await engine.stopAll(); app.relaunch(); app.exit(0); });

ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

app.on('second-instance', showWindow);
app.whenReady().then(async () => { loadSettings(); applyAwake(); applyLogin(); await createWindow(); setupUpdates(); }).catch((e) => { dialog.showErrorBox('Serin Manager could not start', String(e?.stack || e)); app.quit(); });
app.on('window-all-closed', () => { if (!tray) app.quit(); });
app.on('before-quit', async (e) => {
  if (quitting || !engine) return;
  if (await runningServers()) { e.preventDefault(); quitting = true; await engine.stopAll(); app.quit(); }
});
