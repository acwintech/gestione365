import { app, BrowserWindow, dialog, nativeTheme, shell } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Theme } from '@shared/types';
import { Store } from './db';
import { registerIpc } from './ipc';

const HERE = path.dirname(fileURLToPath(import.meta.url));

app.setName('Gestione 365');

/* Chiusura: il pulsante rosso e ⌘Q chiedono conferma e poi chiudono davvero l'app
   (niente app che resta nel Dock senza finestre). Le finestre dei portali si chiudono senza chiedere. */
let quitting = false;
let mainWindow: BrowserWindow | undefined;
let asking = false;

async function confirmQuit(parent?: BrowserWindow): Promise<void> {
  if (quitting || asking) return;
  asking = true;
  const opts: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: ['Chiudi', 'Annulla'],
    defaultId: 0,
    cancelId: 1,
    message: 'Chiudere Gestione 365?',
    detail: "I clienti restano collegati: alla prossima apertura non serve rifare l'accesso. Si chiudono anche le finestre dei portali.",
  };
  try {
    const { response } = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
    if (response === 0) {
      quitting = true;
      app.quit();
    }
  } finally {
    asking = false;
  }
}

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
  mainWindow = win;
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = undefined;
  });
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    void confirmQuit(win);
  });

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

// ⌘Q o «Esci» dal menu dell'app: stessa conferma.
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  void confirmQuit(mainWindow);
});

// Su Mac l'app resterebbe aperta senza finestre: qui invece si chiude sempre.
app.on('window-all-closed', () => {
  quitting = true;
  app.quit();
});
