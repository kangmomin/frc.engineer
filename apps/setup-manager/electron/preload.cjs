const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  onUpdateStatus: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  installUpdate: () => {
    ipcRenderer.send('install-update');
  },
  getSetting: (key) => ipcRenderer.invoke('get-setting', key),
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),
  getAllSettings: () => ipcRenderer.invoke('get-all-settings'),
  getOverlayHotkeys: () => ipcRenderer.invoke('get-overlay-hotkeys'),
  setOverlayHotkeys: (hotkeys) => ipcRenderer.invoke('set-overlay-hotkeys', hotkeys),
  getSenderStorageInfo: () => ipcRenderer.invoke('get-sender-storage-info'),
  selectDirectory: (defaultPath) => ipcRenderer.invoke('select-directory', defaultPath),
  restartSender: () => ipcRenderer.invoke('restart-sender'),
  onOpenSenderUdpSettings: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('open-sender-udp-settings', listener);
    return () => ipcRenderer.removeListener('open-sender-udp-settings', listener);
  },
  getIntercomBridgeToken: () => ipcRenderer.invoke('get-intercom-bridge-token'),
});
