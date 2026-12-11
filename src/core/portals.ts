// Portali Microsoft di un cliente: indirizzi e descrizioni. Logica pura, la usano l'app Mac (finestre con la
// sessione del cliente, src/main/portals.ts) e il portale web (nuova scheda del browser).
import type { Client, Portal } from '@shared/types';

export function portalsFor(client: Pick<Client, 'tenantDomain'>): Portal[] {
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

/**
 * Host dei portali Microsoft che si possono aprire con un indirizzo preciso (link «Apri nel portale»).
 * admin.cloud.microsoft è il nuovo indirizzo di admin.microsoft.com, che oggi vi reindirizza.
 */
const PORTAL_HOST = /^(admin\.microsoft\.com|admin\.cloud\.microsoft|entra\.microsoft\.com|security\.microsoft\.com|purview\.microsoft\.com|compliance\.microsoft\.com|admin\.exchange\.microsoft\.com|intune\.microsoft\.com|admin\.teams\.microsoft\.com|[a-z0-9-]+-admin\.sharepoint\.com)$/i;

export function isPortalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && PORTAL_HOST.test(u.hostname);
  } catch {
    return false;
  }
}
