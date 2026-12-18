// Account di servizio del tenant CSP (GDAP): il portale lo usa per tutti i clienti con la relazione GDAP, al posto
// dell'operatore entrato (che resta un account wintechsrl.it e serve solo per il login). Secure Application Model:
// un amministratore del portale lo collega una volta (login Microsoft con l'account di servizio, MFA compresa), poi
// i token per ogni tenant cliente si chiedono in silenzio dal refresh token.
//
// La cache MSAL sta in portale.db (tabella account_servizio), cifrata con una chiave derivata da PARTNER_KEY: non da
// SESSION_SECRET, così chi ruota il segreto delle sessioni non perde l'account di servizio, e viceversa.

import { ConfidentialClientApplication, InteractionRequiredAuthError, type ICachePlugin } from '@azure/msal-node';
import { hkdfSync } from 'node:crypto';
import type { Config, PartnerConfig } from './config.ts';
import type { Store } from './db.ts';
import { AuthError, decrypt, encrypt, tokenTenant } from './tokens.ts';

/** Al collegamento: Graph con i permessi già concessi nel tenant CSP, più il refresh token. */
export const SERVICE_LOGIN_SCOPES = ['https://graph.microsoft.com/.default', 'offline_access'];

/** Il consenso partner: relazioni GDAP e gruppo degli operatori, solo nel tenant CSP (come PARTNER_SCOPES dell'app Mac). */
// Più l'API di Partner Center: consenso dell'app nei tenant dei clienti senza finestre (prova, src/main/partner-center.ts).
export const PARTNER_CONSENT_SCOPES = [
  'https://graph.microsoft.com/DelegatedAdminRelationship.ReadWrite.All',
  'https://graph.microsoft.com/Directory.Read.All',
  'https://api.partnercenter.microsoft.com/user_impersonation',
];

export function partnerKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'gestione365', 'account-servizio', 32));
}

export interface ServiceStatus {
  upn: string;
  tenantId: string;
  linkedBy: string;
  linkedAt: string;
}

export class ServiceAccount {
  private readonly cfg: Config;
  private readonly partner: PartnerConfig;
  private readonly store: Store;
  private readonly key: Buffer;

  constructor(cfg: Config, partner: PartnerConfig, store: Store) {
    this.cfg = cfg;
    this.partner = partner;
    this.store = store;
    this.key = partnerKey(partner.key);
  }

  get tenantId(): string {
    return this.partner.tenantId;
  }

  status(): ServiceStatus | null {
    const a = this.store.serviceAccount();
    return a && { upn: a.upn, tenantId: a.tenantId, linkedBy: a.linkedBy, linkedAt: a.linkedAt };
  }

  private plugin(): ICachePlugin {
    return {
      beforeCacheAccess: async (ctx) => {
        const a = this.store.serviceAccount();
        if (!a) return;
        try {
          ctx.tokenCache.deserialize(decrypt(this.key, a.data));
        } catch {
          // chiave cambiata o dato rovinato: l'account va ricollegato
          this.store.unlinkServiceAccount();
        }
      },
      afterCacheAccess: async (ctx) => {
        if (ctx.cacheHasChanged && this.store.serviceAccount()) this.store.saveServiceCache(encrypt(this.key, ctx.tokenCache.serialize()));
      },
    };
  }

  /** Client MSAL per il tenant CSP: senza cache per il login, con la cache dell'account per i token. */
  client(withCache: boolean): ConfidentialClientApplication {
    return new ConfidentialClientApplication({
      auth: { clientId: this.cfg.clientId, clientSecret: this.cfg.clientSecret, authority: `https://login.microsoftonline.com/${this.partner.tenantId}` },
      ...(withCache ? { cache: { cachePlugin: this.plugin() } } : {}),
    });
  }

  /** Dopo il login: l'account deve essere del tenant CSP. Sostituisce quello di prima. */
  saveLink(app: ConfidentialClientApplication, account: { homeAccountId: string; tenantId: string; username: string }, by: string): void {
    if (account.tenantId.toLowerCase() !== this.partner.tenantId.toLowerCase()) throw new Error('L’account non è del tenant CSP (PARTNER_TENANT_ID)');
    this.store.linkServiceAccount({
      upn: account.username,
      homeAccountId: account.homeAccountId,
      tenantId: account.tenantId,
      data: encrypt(this.key, app.getTokenCache().serialize()),
      linkedBy: by,
    });
  }

  unlink(): void {
    this.store.unlinkServiceAccount();
  }

  /** Token silenzioso dell'account di servizio per un tenant (il CSP o un cliente via GDAP). */
  async token(tenantId: string, scopes: string[], forceRefresh = false): Promise<string> {
    const a = this.store.serviceAccount();
    if (!a) throw new AuthError('L’account di servizio GDAP non è collegato: lo collega un amministratore del portale dalla pagina «Accesso partner»', 'login-required');
    const app = this.client(true);
    const account = await app.getTokenCache().getAccountByHomeId(a.homeAccountId);
    if (!account) throw new AuthError('Account di servizio da ricollegare (pagina «Accesso partner»)', 'login-required');
    try {
      const req = { account, scopes, authority: `https://login.microsoftonline.com/${tenantId}` };
      let r = await app.acquireTokenSilent({ ...req, forceRefresh });
      // dalla cache può arrivare il token del tenant CSP (quello del collegamento) invece di quello del cliente:
      // allora se ne chiede uno nuovo per il tenant giusto
      const other = (t: string) => { const tid = tokenTenant(t); return !!tid && tid !== tenantId.toLowerCase(); };
      if (r?.accessToken && other(r.accessToken)) r = await app.acquireTokenSilent({ ...req, forceRefresh: true });
      if (!r?.accessToken) throw new AuthError('Microsoft non ha dato il token dell’account di servizio', 'login-required');
      if (other(r.accessToken)) throw new AuthError('Microsoft ha dato un token di un altro tenant: ricollega l’account di servizio', 'login-required');
      return r.accessToken;
    } catch (e) {
      if (e instanceof InteractionRequiredAuthError) {
        const msg = String(e.errorMessage);
        if (e.errorCode === 'consent_required' || msg.includes('AADSTS65001')) throw new AuthError('Nel tenant del cliente manca il consenso dell’app: «Consenso» sulla scheda del cliente', 'consent-required');
        if (msg.includes('AADSTS50020') || msg.includes('AADSTS50177'))
          throw new AuthError('L’account di servizio non entra nel tenant del cliente: la relazione GDAP è attiva e il gruppo ha i ruoli?', 'login-required');
        throw new AuthError(`Account di servizio da ricollegare (pagina «Accesso partner»): ${msg.split('\n')[0]!.slice(0, 160)}`, 'login-required');
      }
      throw e;
    }
  }
}
