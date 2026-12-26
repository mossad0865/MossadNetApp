'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mossadDesktop', {
  isDesktop: true,
  platform: process.platform,
  getAppInfo: () => ipcRenderer.invoke('mossad:get-app-info'),
  downloadAndInstallUpdate: (payload) =>
    ipcRenderer.invoke('mossad:download-and-install-update', payload),
  onUpdateProgress: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('mossad:update-progress', handler);
    return () => ipcRenderer.removeListener('mossad:update-progress', handler);
  },
  getDesktopPrefs: () => ipcRenderer.invoke('mossad:get-desktop-prefs'),
  setDesktopPrefs: (patch) => ipcRenderer.invoke('mossad:set-desktop-prefs', patch),
  setSyncStatus: (payload) => ipcRenderer.invoke('mossad:set-sync-status', payload),
  getSavedAuth: () => ipcRenderer.invoke('mossad:get-saved-auth'),
  saveAuth: (payload) => ipcRenderer.invoke('mossad:save-auth', payload),
  clearSavedAuth: () => ipcRenderer.invoke('mossad:clear-saved-auth'),
  showNotification: (payload) => ipcRenderer.invoke('mossad:show-notification', payload),
});
