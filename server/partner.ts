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
import { AuthError, decrypt, encrypt, GRAPH_SCOPES, tokenTenant } from './tokens.ts';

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
  /** Ultimo rinnovo dell'accesso (refresh token): Microsoft lo fa scadere dopo 90 giorni senza uso. */
  renewedAt: string;
}

/** Ogni quanto il server rinnova da solo l'accesso dell'account di servizio. */
export const RENEW_EVERY_MS = 12 * 3_600_000;
const DAY = 86_400_000;

/**
 * Se l'account di servizio va ricollegato, il messaggio da mostrare; null se è a posto. Il server rinnova l'accesso
 * da solo due volte al giorno: se il rinnovo fallisce (password o MFA cambiate, account bloccato) va ricollegato
 * subito; se da 60 giorni non si rinnova (server fermo, rinnovi saltati) lo si dice prima dei 90 di Microsoft.
 */
export function relinkNotice(renewedAt: string | null, failure: { at: string; message: string } | null, now = Date.now()): string | null {
  if (failure) return `L’account di servizio non riesce più a rinnovare l’accesso e va ricollegato (${failure.message})`;
  const t = renewedAt ? Date.parse(renewedAt) : NaN;
  if (!Number.isFinite(t)) return null;
  const days = Math.floor((now - t) / DAY);
  if (days < 60) return null;
  const left = 90 - days;
  return left > 0
    ? `L’accesso dell’account di servizio non si rinnova da ${days} giorni: Microsoft lo fa scadere tra ${left}. Ricollegalo.`
    : `L’accesso dell’account di servizio non si rinnova da ${days} giorni ed è probabilmente scaduto: ricollegalo.`;
}

/**
 * Il rifiuto di Microsoft al token dell'account di servizio, spiegato. null se non è un problema di accesso (rete…).
 * I codici AADSTS si guardano su ogni errore: non tutti arrivano da MSAL come InteractionRequiredAuthError.
 */
export function serviceTokenError(e: unknown): AuthError | null {
  const msg = String((e as { errorMessage?: unknown } | null)?.errorMessage ?? (e as Error | null)?.message ?? '');
  if ((e as { errorCode?: unknown } | null)?.errorCode === 'consent_required' || msg.includes('AADSTS65001'))
    return new AuthError('Nel tenant del cliente manca il consenso dell’app: «Consenso amministratore» sulla scheda del cliente', 'consent-required');
  // l'account di servizio non sta nella directory del cliente, quindi non gli si può assegnare l'app
  if (msg.includes('AADSTS50105'))
    return new AuthError(
      'Nel tenant del cliente l’app «Gestione 365» ha l’assegnazione obbligatoria, che blocca l’accesso partner: va messa su «No» in Entra › Applicazioni aziendali › Gestione 365 › Proprietà',
      'login-required',
    );
  if (msg.includes('AADSTS50020') || msg.includes('AADSTS50177'))
    return new AuthError('L’account di servizio non entra nel tenant del cliente: la relazione GDAP è attiva e il gruppo ha i ruoli?', 'login-required');
  if (e instanceof InteractionRequiredAuthError)
    return new AuthError(`Account di servizio da ricollegare (pagina «Accesso partner»): ${msg.split('\n')[0]!.slice(0, 160)}`, 'login-required');
  return null;
}

export class ServiceAccount {
  private readonly cfg: Config;
  private readonly partner: PartnerConfig;
  private readonly store: Store;
  private readonly key: Buffer;
  /**
   * I token ancora validi, per tenant e permessi. MSAL cerca in cache col tenant di casa dell'account (il CSP), quindi
   * quello di un cliente non lo ritrova e ne chiederebbe uno nuovo a ogni chiamata: la Console si ricollegava a ogni
   * comando, fino a finire la memoria.
   */
  private readonly recent = new Map<string, { token: string; until: number }>();
  /** Ultimo rinnovo non riuscito (in memoria: dopo un riavvio il primo rinnovo lo ritrova). */
  private failure: { at: string; message: string } | null = null;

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
    return a && { upn: a.upn, tenantId: a.tenantId, linkedBy: a.linkedBy, linkedAt: a.linkedAt, renewedAt: a.renewedAt };
  }

  /** Il messaggio per ricollegarlo, se serve (vedi relinkNotice). */
  relink(now = Date.now()): string | null {
    const a = this.store.serviceAccount();
    return a ? relinkNotice(a.renewedAt, this.failure, now) : null;
  }

  /**
   * Rinnova l'accesso nel tenant CSP con un refresh: MSAL riceve un refresh token nuovo e lo salva, così i 90 giorni
   * di Microsoft ripartono. Lo chiama il server a intervalli; l'esito va nel log, un fallimento nella pagina.
   */
  async renew(log: (event: string, data?: Record<string, unknown>) => void): Promise<void> {
    if (!this.store.serviceAccount()) return;
    try {
      await this.token(this.partner.tenantId, GRAPH_SCOPES, true);
      this.failure = null;
      log('service_renewed');
    } catch (e) {
      const message = (e as Error).message.slice(0, 200);
      // solo i problemi di accesso chiedono un nuovo collegamento; la rete che cade no
      if (e instanceof AuthError) this.failure = { at: new Date().toISOString(), message };
      log('service_renew_failed', { error: message });
    }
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
    this.failure = null;
    this.recent.clear();
  }

  unlink(): void {
    this.recent.clear();
    this.store.unlinkServiceAccount();
  }

  /** Token silenzioso dell'account di servizio per un tenant (il CSP o un cliente via GDAP). */
  async token(tenantId: string, scopes: string[], forceRefresh = false): Promise<string> {
    const a = this.store.serviceAccount();
    const key = [a?.homeAccountId, tenantId.toLowerCase(), ...scopes].join('|');
    const known = this.recent.get(key);
    if (a && known && !forceRefresh && known.until > Date.now()) return known.token;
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
      this.recent.set(key, { token: r.accessToken, until: (r.expiresOn?.getTime() ?? 0) - 5 * 60_000 });
      return r.accessToken;
    } catch (e) {
      throw (e instanceof AuthError ? null : serviceTokenError(e)) ?? e;
    }
  }
}
