import { BrowserWindow, session, shell } from 'electron';
import type { PortalKey } from '@shared/types';
import { aoboUrl, isPortalUrl, portalsFor } from '@core/portals';
import { PARTNER_PARTITION } from './auth';
import type { ClientRecord } from './db';

export { isPortalUrl, portalsFor };

const open = new Map<string, BrowserWindow>();

/**
 * Finestra di un portale nella partizione del cliente: stessi cookie del login, quindi già autenticata.
 * Una per `id`: se c'è già torna in primo piano, e con `navigate` va all'indirizzo chiesto.
 */
function show(client: ClientRecord, id: string, name: string, url: string, navigate: boolean) {
  const existing = open.get(id);
  if (existing && !existing.isDestroyed()) {
    if (navigate) void existing.loadURL(url);
    existing.focus();
    return;
  }

  // cliente GDAP: si entra con l'account partner, i cui cookie stanno nella sua partizione
  const ses = session.fromPartition(client.gdapId ? PARTNER_PARTITION : client.partition);
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    title: `${client.name} — ${name}`,
    autoHideMenuBar: true,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true },
  });
  // Il titolo resta quello del cliente: con più clienti aperti si distinguono le finestre.
  win.on('page-title-updated', (e) => e.preventDefault());
  // Popup dei portali (es. "apri in nuova scheda") nella stessa partizione; mailto & co. fuori.
  win.webContents.setWindowOpenHandler(({ url: next }) => {
    if (/^https:\/\//.test(next)) {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { session: ses, sandbox: true } } };
    }
    void shell.openExternal(next);
    return { action: 'deny' };
  });
  win.on('closed', () => open.delete(id));
  open.set(id, win);
  void win.loadURL(url);
}

/** Apre una pagina precisa di un portale; riusa la finestra di quel portale. */
export function openPortalUrl(client: ClientRecord, url: string) {
  if (!isPortalUrl(url)) throw new Error('Indirizzo non ammesso: solo i portali di amministrazione Microsoft');
  const host = new URL(url).hostname.toLowerCase();
  show(client, `${client.id}:url:${host}`, host, aoboUrl(url, client), true);
}

/** Apre la pagina iniziale di un portale. */
export function openPortal(client: ClientRecord, key: PortalKey) {
  const portal = portalsFor(client).find((p) => p.key === key);
  if (!portal?.url) throw new Error('Portale non disponibile per questo cliente');
  show(client, `${client.id}:${key}`, portal.name, portal.url, false);
}
