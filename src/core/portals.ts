// Portali Microsoft di un cliente: indirizzi e descrizioni. Logica pura, la usano l'app Mac (finestre con la
// sessione del cliente, src/main/portals.ts) e il portale web (nuova scheda del browser).
import type { Client, Portal } from '@shared/types';

type PortalClient = Pick<Client, 'tenantDomain'> & Partial<Pick<Client, 'tenantId' | 'gdapId'>>;

/**
 * Indirizzo «per conto del cliente» (AOBO) di un portale, per i clienti in GDAP: senza, il portale apre il tenant
 * dell'account con cui si è entrati (il nostro) o chiede il login. Formati letti da Partner Center › Clienti ›
 * Gestione servizi (18/12/2026): Entra, Intune e Azure col dominio nel percorso, Exchange e Teams con delegatedOrg,
 * Defender e Purview con tid, interfaccia di amministrazione e SharePoint con BeginClientSession (lì la pagina precisa
 * si perde: si arriva alla home del cliente). Si entra con un account del tenant partner che sta nel gruppo GDAP.
 */
export function aoboUrl(url: string, client: PortalClient): string {
  const tid = client.tenantId;
  if (!client.gdapId || !tid) return url;
  const org = client.tenantDomain ?? tid;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const host = u.hostname.toLowerCase();
  const session = (dest: string) => `https://admin.cloud.microsoft/Partner/BeginClientSession.aspx?CTID=${encodeURIComponent(tid)}&CSDEST=${dest}`;
  if (host === 'entra.microsoft.com' || host === 'intune.microsoft.com' || host === 'portal.azure.com') {
    // il tenant come primo pezzo del percorso; se c'è già (es. portal.azure.com/<dominio>) si lascia
    const first = u.pathname.split('/')[1] ?? '';
    if (first.includes('.') || /^[0-9a-f-]{36}$/i.test(first)) return url;
    return `${u.origin}/${encodeURIComponent(org)}${u.pathname === '/' ? '/' : u.pathname}${u.search}${u.hash}`;
  }
  if (host === 'admin.exchange.microsoft.com' || host === 'admin.teams.microsoft.com') {
    u.searchParams.set('delegatedOrg', org);
    return u.toString();
  }
  if (host === 'security.microsoft.com' || host === 'compliance.microsoft.com' || host === 'purview.microsoft.com') {
    u.searchParams.set('tid', tid);
    return u.toString();
  }
  if (host === 'admin.microsoft.com' || host === 'admin.cloud.microsoft') return u.pathname.toLowerCase().startsWith('/partner/') ? url : session('o365admincenter');
  if (host.endsWith('-admin.sharepoint.com')) return session('SharePoint');
  return url;
}

export function portalsFor(client: PortalClient): Portal[] {
  return basePortals(client).map((p) => (p.url ? { ...p, url: aoboUrl(p.url, client) } : p));
}

function basePortals(client: PortalClient): Portal[] {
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
