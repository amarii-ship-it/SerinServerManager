'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('serin', {
  desktop: true,
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
});
window.addEventListener('DOMContentLoaded', () => {
  document.body.classList.add('electron');
  const bar = document.createElement('div');
  bar.className = 'drag';
  document.body.prepend(bar);
});
