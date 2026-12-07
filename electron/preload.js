'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('serin', {
  desktop: true,
  token: (process.argv.find((a) => a.startsWith('--serin-token=')) || '').slice(14) || '1',
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  relaunch: () => ipcRenderer.invoke('relaunch'),
  keepAwake: (on) => ipcRenderer.invoke('keep-awake', on),
  appSettings: (patch) => ipcRenderer.invoke('app-settings', patch),
  updateState: () => ipcRenderer.invoke('update-state'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onUpdate: (cb) => ipcRenderer.on('update', (_e, state) => cb(state)),
});
window.addEventListener('DOMContentLoaded', () => {
  document.body.classList.add('electron');
  const bar = document.createElement('div');
  bar.className = 'drag';
  document.body.prepend(bar);
});
