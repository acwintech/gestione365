import { contextBridge, ipcRenderer } from 'electron';
import type { Api } from '@shared/types';

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

const api: Api = {
  app: {
    info: call('app:info') as Api['app']['info'],
    setClientId: call('app:setClientId') as Api['app']['setClientId'],
    getTheme: call('app:getTheme') as Api['app']['getTheme'],
    setTheme: call('app:setTheme') as Api['app']['setTheme'],
  },
  clients: {
    list: call('clients:list') as Api['clients']['list'],
    add: call('clients:add') as Api['clients']['add'],
    rename: call('clients:rename') as Api['clients']['rename'],
    remove: call('clients:remove') as Api['clients']['remove'],
    consent: call('clients:consent') as Api['clients']['consent'],
    login: call('clients:login') as Api['clients']['login'],
    verify: call('clients:verify') as Api['clients']['verify'],
  },
  portals: {
    list: call('portals:list') as Api['portals']['list'],
    open: call('portals:open') as Api['portals']['open'],
  },
};

contextBridge.exposeInMainWorld('api', api);
