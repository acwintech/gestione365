import { app, BrowserWindow, dialog, nativeTheme, screen, shell } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Theme } from '@shared/types';
import { Store } from './db';
import { registerIpc, textSize } from './ipc';
import { htmlToPdf } from './pdf';
import { evaluate } from '@core/mailboxes';
import { mailboxReportHtml } from '@core/report-html';
import { sampleHistory, sampleSnapshot } from '@core/sample';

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

/** All'apertura la finestra prende l'86% dello schermo (mai meno di 1320×860, mai più dello schermo), centrata. */
function initialSize(): { width: number; height: number } {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const fit = (share: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(max * share)));
  return { width: fit(0.86, 1320, area.width), height: fit(0.9, 860, area.height) };
}

function createWindow(zoom: number) {
  const win = new BrowserWindow({
    ...initialSize(),
    center: true,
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
      zoomFactor: zoom,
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

app.whenReady().then(async () => {
  // In sviluppo il Dock mostrerebbe l'icona di Electron: si usa quella dell'app (build/icon.png).
  // Nell'app impacchettata l'icona arriva da build/icon.icns.
  const devIcon = path.join(app.getAppPath(), 'build', 'icon.png');
  if (!app.isPackaged && process.platform === 'darwin' && existsSync(devIcon)) app.dock?.setIcon(devIcon);

  // Sviluppo: `npm run sample-pdf` genera il report PDF del tenant di esempio e chiude.
  const samplePdf = process.env.G365_SAMPLE_PDF;
  if (samplePdf && !app.isPackaged) {
    const snap = sampleSnapshot();
    const report = evaluate(snap, { history: sampleHistory(snap) });
    const client = { name: 'Studio Esempio', tenantName: 'Studio Esempio S.r.l.', tenantDomain: 'studioesempio.onmicrosoft.com', tenantId: '00000000-1111-2222-3333-444444444444' };
    const { writeFile } = await import('node:fs/promises');
    await writeFile(samplePdf, await htmlToPdf((fontCss) => mailboxReportHtml({ client, report, fontCss }), 'Studio Esempio · Report caselle e archiviazione'));
    if (process.env.G365_SAMPLE_HTML) await writeFile(process.env.G365_SAMPLE_HTML, mailboxReportHtml({ client, report }));
    quitting = true;
    app.quit();
    return;
  }
  const dataDir = app.getPath('userData');
  const store = new Store(dataDir);
  // pulizia degli snapshot vecchi all'avvio, con la compattazione del file (lo storico dei trend resta)
  try {
    const n = store.pruneSnapshots({ compact: true });
    if (n) console.log(`[db] ${n} snapshot vecchi rimossi`);
  } catch (e) {
    console.error('[db] pulizia degli snapshot non riuscita', e);
  }

  // Sviluppo: se manca il client ID, lo prende da spike/config.json (già compilato in Fase 0).
  if (!store.getSetting('clientId') && !app.isPackaged) {
    const cfg = path.join(app.getAppPath(), 'spike', 'config.json');
    if (existsSync(cfg)) {
      const { clientId } = JSON.parse(readFileSync(cfg, 'utf8')) as { clientId?: string };
      if (clientId && !/^0{8}-/.test(clientId)) store.setSetting('clientId', clientId);
    }
  }
  nativeTheme.themeSource = (store.getSetting('theme') as Theme | undefined) ?? 'system';

  registerIpc(store, dataDir);
  createWindow(textSize(store));
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(textSize(store));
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
  if (process.env.G365_SAMPLE_PDF && !app.isPackaged) return; // la finestra di stampa non è l'app
  quitting = true;
  app.quit();
});
