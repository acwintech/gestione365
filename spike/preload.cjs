const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  config: () => ipcRenderer.invoke('config'),
  list: () => ipcRenderer.invoke('clients:list'),
  add: (name) => ipcRenderer.invoke('clients:add', name),
  remove: (id) => ipcRenderer.invoke('clients:remove', id),
  login: (id) => ipcRenderer.invoke('clients:login', id),
  consent: (id) => ipcRenderer.invoke('clients:consent', id),
  probeGraph: (id) => ipcRenderer.invoke('probe:graph', id),
  probeExo: (id) => ipcRenderer.invoke('probe:exo', id),
  portal: (id, key) => ipcRenderer.invoke('portal:open', id, key),
});
