import { contextBridge, ipcRenderer } from 'electron';
import type { Api, ConsoleClosed, SyncProgress, TenantProgress } from '@shared/types';

const call = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

const api: Api = {
  app: {
    info: call('app:info') as Api['app']['info'],
    setClientId: call('app:setClientId') as Api['app']['setClientId'],
    getTheme: call('app:getTheme') as Api['app']['getTheme'],
    setTheme: call('app:setTheme') as Api['app']['setTheme'],
    getTextSize: call('app:getTextSize') as Api['app']['getTextSize'],
    setTextSize: call('app:setTextSize') as Api['app']['setTextSize'],
  },
  clients: {
    list: call('clients:list') as Api['clients']['list'],
    add: call('clients:add') as Api['clients']['add'],
    rename: call('clients:rename') as Api['clients']['rename'],
    remove: call('clients:remove') as Api['clients']['remove'],
    consent: call('clients:consent') as Api['clients']['consent'],
    login: call('clients:login') as Api['clients']['login'],
    verify: call('clients:verify') as Api['clients']['verify'],
    renewAll: call('clients:renewAll') as Api['clients']['renewAll'],
    inviteAdmin: call('clients:inviteAdmin') as Api['clients']['inviteAdmin'],
    createAdmin: call('clients:createAdmin') as Api['clients']['createAdmin'],
    adminLogin: call('clients:adminLogin') as Api['clients']['adminLogin'],
    adminAccess: call('clients:adminAccess') as Api['clients']['adminAccess'],
    adminAccessEnd: call('clients:adminAccessEnd') as Api['clients']['adminAccessEnd'],
    setThresholds: call('clients:setThresholds') as Api['clients']['setThresholds'],
  },
  issues: {
    accept: call('issues:accept') as Api['issues']['accept'],
    unaccept: call('issues:unaccept') as Api['issues']['unaccept'],
  },
  portals: {
    list: call('portals:list') as Api['portals']['list'],
    open: call('portals:open') as Api['portals']['open'],
    openUrl: call('portals:openUrl') as Api['portals']['openUrl'],
  },
  console: {
    status: call('console:status') as Api['console']['status'],
    start: call('console:start') as Api['console']['start'],
    run: call('console:run') as Api['console']['run'],
    setMode: call('console:setMode') as Api['console']['setMode'],
    stop: call('console:stop') as Api['console']['stop'],
    log: call('console:log') as Api['console']['log'],
  },
  mailboxes: {
    get: call('mailboxes:get') as Api['mailboxes']['get'],
    sync: call('mailboxes:sync') as Api['mailboxes']['sync'],
    cancel: call('mailboxes:cancel') as Api['mailboxes']['cancel'],
    summaries: call('mailboxes:summaries') as Api['mailboxes']['summaries'],
    exportCsv: call('mailboxes:exportCsv') as Api['mailboxes']['exportCsv'],
    exportPdf: call('mailboxes:exportPdf') as Api['mailboxes']['exportPdf'],
  },
  tenant: {
    get: call('tenant:get') as Api['tenant']['get'],
    sync: call('tenant:sync') as Api['tenant']['sync'],
    cancel: call('tenant:cancel') as Api['tenant']['cancel'],
    summaries: call('tenant:summaries') as Api['tenant']['summaries'],
    setPrice: call('tenant:setPrice') as Api['tenant']['setPrice'],
    setLicenses: call('tenant:setLicenses') as Api['tenant']['setLicenses'],
    createUser: call('tenant:createUser') as Api['tenant']['createUser'],
    createShared: call('tenant:createShared') as Api['tenant']['createShared'],
    removeUser: call('tenant:removeUser') as Api['tenant']['removeUser'],
    exportPdf: call('tenant:exportPdf') as Api['tenant']['exportPdf'],
  },
  partner: {
    status: call('partner:status') as Api['partner']['status'],
    connect: call('partner:connect') as Api['partner']['connect'],
    disconnect: call('partner:disconnect') as Api['partner']['disconnect'],
    relationships: call('partner:relationships') as Api['partner']['relationships'],
    request: call('partner:request') as Api['partner']['request'],
    link: call('partner:link') as Api['partner']['link'],
    members: call('partner:members') as Api['partner']['members'],
    myAccount: call('partner:myAccount') as Api['partner']['myAccount'],
    setMyAccount: call('partner:setMyAccount') as Api['partner']['setMyAccount'],
  },
  onboarding: {
    list: call('onboarding:list') as Api['onboarding']['list'],
    check: call('onboarding:check') as Api['onboarding']['check'],
    import: call('onboarding:import') as Api['onboarding']['import'],
    update: call('onboarding:update') as Api['onboarding']['update'],
    remove: call('onboarding:remove') as Api['onboarding']['remove'],
  },
  events: {
    onSyncProgress(cb) {
      const fn = (_e: Electron.IpcRendererEvent, p: SyncProgress) => cb(p);
      ipcRenderer.on('sync:progress', fn);
      return () => ipcRenderer.removeListener('sync:progress', fn);
    },
    onTenantProgress(cb) {
      const fn = (_e: Electron.IpcRendererEvent, p: TenantProgress) => cb(p);
      ipcRenderer.on('tenant:progress', fn);
      return () => ipcRenderer.removeListener('tenant:progress', fn);
    },
    onConsoleClosed(cb) {
      const fn = (_e: Electron.IpcRendererEvent, p: ConsoleClosed) => cb(p);
      ipcRenderer.on('console:closed', fn);
      return () => ipcRenderer.removeListener('console:closed', fn);
    },
    // un solo operatore: nessun altro cambia i dati
    onRemote: () => () => {},
  },
};

contextBridge.exposeInMainWorld('api', api);
