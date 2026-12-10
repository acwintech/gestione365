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
