'use strict';
// Desktop window around the engine. The engine also runs on its own (npm run engine) for a future remote panel.
const { app, BrowserWindow, dialog, ipcMain, shell, Menu } = require('electron');
const path = require('path');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.setName('Serin Server Manager');
if (process.platform === 'win32') app.setAppUserModelId('app.serin.servermanager');

let win, engine, quitting = false;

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
  win.once('ready-to-show', () => win.show());
  // Links to websites open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(engine.url)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); } });
  win.on('close', async (e) => {
    if (quitting) return;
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

ipcMain.handle('relaunch', async () => { quitting = true; await engine.stopAll(); app.relaunch(); app.exit(0); });

ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(async () => { await createWindow(); setupUpdates(); }).catch((e) => { dialog.showErrorBox('Serin Manager could not start', String(e?.stack || e)); app.quit(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', async (e) => {
  if (quitting || !engine) return;
  if (await runningServers()) { e.preventDefault(); quitting = true; await engine.stopAll(); app.quit(); }
});
