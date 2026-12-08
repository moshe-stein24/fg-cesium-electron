'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('app', {
  config: () => ipcRenderer.invoke('cfg:get'),
  geoid: (lat, lon) => ipcRenderer.invoke('geoid:n', lat, lon),
  logSample: (o) => ipcRenderer.send('log:sample', o),
});
