import { BrowserWindow, session, shell } from 'electron';
import type { Portal, PortalKey } from '@shared/types';
import type { ClientRecord } from './db';

export function portalsFor(client: ClientRecord): Portal[] {
  // contoso.onmicrosoft.com → https://contoso-admin.sharepoint.com
  const prefix = client.tenantDomain?.replace(/\.onmicrosoft\.com$/i, '');
  return [
    { key: 'admin', name: 'Microsoft 365', description: 'Interfaccia di amministrazione: utenti, licenze, fatturazione', url: 'https://admin.microsoft.com/' },
    { key: 'exchange', name: 'Exchange', description: 'Caselle, flussi di posta, policy di conservazione', url: 'https://admin.exchange.microsoft.com/' },
    { key: 'entra', name: 'Entra ID', description: 'Identità, accesso condizionale, app aziendali', url: 'https://entra.microsoft.com/' },
    { key: 'defender', name: 'Defender', description: 'Sicurezza, quarantena, criteri anti-phishing', url: 'https://security.microsoft.com/' },
    { key: 'purview', name: 'Purview', description: 'Conservazione, audit, eDiscovery', url: 'https://purview.microsoft.com/' },
    { key: 'teams', name: 'Teams', description: 'Criteri di riunione, telefonia, app', url: 'https://admin.teams.microsoft.com/' },
    {
      key: 'sharepoint',
      name: 'SharePoint',
      description: 'Siti, condivisione esterna, spazio di archiviazione',
      url: prefix && prefix !== client.tenantDomain ? `https://${prefix}-admin.sharepoint.com/` : null,
    },
    { key: 'intune', name: 'Intune', description: 'Dispositivi, conformità, distribuzione app', url: 'https://intune.microsoft.com/' },
  ];
}

const open = new Map<string, BrowserWindow>();

/** Host dei portali Microsoft che si possono aprire con un indirizzo preciso (link «Apri nel portale»). */
const PORTAL_HOST = /^(admin\.microsoft\.com|entra\.microsoft\.com|security\.microsoft\.com|purview\.microsoft\.com|compliance\.microsoft\.com|admin\.exchange\.microsoft\.com|intune\.microsoft\.com|admin\.teams\.microsoft\.com|[a-z0-9-]+-admin\.sharepoint\.com)$/i;

export function isPortalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && PORTAL_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

/** Apre una pagina precisa di un portale nella partizione del cliente; riusa la finestra di quel portale. */
export function openPortalUrl(client: ClientRecord, url: string) {
  if (!isPortalUrl(url)) throw new Error('Indirizzo non ammesso: solo i portali di amministrazione Microsoft');
  const host = new URL(url).hostname.toLowerCase();
  const id = `${client.id}:url:${host}`;
  const existing = open.get(id);
  if (existing && !existing.isDestroyed()) {
    void existing.loadURL(url);
    existing.focus();
    return;
  }
  const ses = session.fromPartition(client.partition);
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    title: `${client.name} — ${host}`,
    autoHideMenuBar: true,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true },
  });
  win.on('page-title-updated', (e) => e.preventDefault());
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

/** Apre il portale nella partizione del cliente: stessi cookie del login, quindi già autenticato. */
export function openPortal(client: ClientRecord, key: PortalKey) {
  const portal = portalsFor(client).find((p) => p.key === key);
  if (!portal?.url) throw new Error('Portale non disponibile per questo cliente');

  const id = `${client.id}:${key}`;
  const existing = open.get(id);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return;
  }

  const ses = session.fromPartition(client.partition);
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    title: `${client.name} — ${portal.name}`,
    autoHideMenuBar: true,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true },
  });
  // Il titolo resta quello del cliente: con più clienti aperti si distinguono le finestre.
  win.on('page-title-updated', (e) => e.preventDefault());
  // Popup dei portali (es. "apri in nuova scheda") nella stessa partizione; mailto & co. fuori.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { session: ses, sandbox: true } } };
    }
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => open.delete(id));
  open.set(id, win);
  void win.loadURL(portal.url);
}
