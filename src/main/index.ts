import { app, BrowserWindow, nativeTheme, shell } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Theme } from '@shared/types';
import { Store } from './db';
import { registerIpc } from './ipc';

const HERE = path.dirname(fileURLToPath(import.meta.url));

app.setName('Gestione 365');

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 620,
    title: 'Gestione 365',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#05080e' : '#eef2f7',
    show: false,
    webPreferences: {
      preload: path.join(HERE, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => win.show());

  // Nessuna navigazione fuori dall'app: i link esterni vanno nel browser di sistema.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault();
  });

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(path.join(HERE, '../renderer/index.html'));
}

app.whenReady().then(() => {
  const dataDir = app.getPath('userData');
  const store = new Store(dataDir);

  // Sviluppo: se manca il client ID, lo prende da spike/config.json (già compilato in Fase 0).
  if (!store.getSetting('clientId') && !app.isPackaged) {
    const cfg = path.join(app.getAppPath(), 'spike', 'config.json');
    if (existsSync(cfg)) {
      const { clientId } = JSON.parse(readFileSync(cfg, 'utf8')) as { clientId?: string };
      if (clientId && !/^0{8}-/.test(clientId)) store.setSetting('clientId', clientId);
    }
  }
  nativeTheme.themeSource = (store.getSetting('theme') as Theme | undefined) ?? 'dark';

  registerIpc(store, dataDir);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
