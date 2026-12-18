// Token Microsoft degli utenti del portale. Al login si chiede solo User.Read (lo può dare chiunque); i token per
// Graph ed Exchange si ottengono dopo, in silenzio, dal refresh token: con `.default` Microsoft dà i permessi già
// concessi nel tenant (consenso amministratore), senza schermate. Con GDAP basterà cambiare `tenantId`.
//
// La cache di MSAL (refresh token compresi) è per utente, cifrata con AES-256-GCM in portale.db. La chiave deriva
// da SESSION_SECRET: chi ruota quel segreto fa solo rientrare tutti.

import { ConfidentialClientApplication, InteractionRequiredAuthError, type AuthenticationResult, type ICachePlugin } from '@azure/msal-node';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { Config } from './config.ts';
import type { Store } from './db.ts';

export const LOGIN_SCOPES = ['User.Read'];
export const GRAPH_SCOPES = ['https://graph.microsoft.com/.default'];
export const EXO_SCOPES = ['https://outlook.office365.com/.default'];

export class AuthError extends Error {
  readonly code: 'consent-required' | 'login-required';
  constructor(message: string, code: 'consent-required' | 'login-required') {
    super(message);
    this.code = code;
  }
}

export interface TokenUser {
  oid: string;
  tid: string;
  upn: string;
}

export function cacheKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'gestione365', 'token-cache', 32));
}

/** «v1.iv.tag.testo», tutto in base64url. */
export function encrypt(key: Buffer, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), data].map((x) => (typeof x === 'string' ? x : x.toString('base64url'))).join('.');
}

export function decrypt(key: Buffer, blob: string): string {
  const [v, iv, tag, data] = blob.split('.');
  if (v !== 'v1' || !iv || !tag || data === undefined) throw new Error('Formato della cache non valido');
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}

/** Tenant (claim `tid`, minuscolo) di un token di accesso; null se il token non si legge. */
export function tokenTenant(token: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { tid?: string };
    return typeof payload.tid === 'string' ? payload.tid.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Permessi (claim `scp`) di un token di accesso; null se il token non si legge. */
export function tokenScopes(token: string): string[] | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { scp?: string };
    return typeof payload.scp === 'string' ? payload.scp.split(' ').filter(Boolean) : [];
  } catch {
    return null;
  }
}

export class Tokens {
  private readonly key: Buffer;
  private readonly cfg: Config;
  private readonly store: Store;

  constructor(cfg: Config, store: Store) {
    this.cfg = cfg;
    this.store = store;
    this.key = cacheKey(cfg.sessionSecret);
  }

  private plugin(user: TokenUser): ICachePlugin {
    return {
      beforeCacheAccess: async (ctx) => {
        const blob = this.store.tokenCache(user.oid);
        if (!blob) return;
        try {
          ctx.tokenCache.deserialize(decrypt(this.key, blob));
        } catch {
          // chiave cambiata o dato rovinato: come se non ci fosse, l'utente rientra
          this.store.deleteTokenCache(user.oid);
        }
      },
      afterCacheAccess: async (ctx) => {
        if (ctx.cacheHasChanged) this.store.saveTokenCache(user.oid, user.upn, encrypt(this.key, ctx.tokenCache.serialize()));
      },
    };
  }

  /** Client MSAL: senza utente per il login (la cache si salva dopo, quando si sa chi è), con utente per i token. */
  client(user?: TokenUser): ConfidentialClientApplication {
    return new ConfidentialClientApplication({
      auth: { clientId: this.cfg.clientId, clientSecret: this.cfg.clientSecret, authority: `https://login.microsoftonline.com/${this.cfg.tenantId}` },
      ...(user ? { cache: { cachePlugin: this.plugin(user) } } : {}),
    });
  }

  /** Dopo il login: conserva la cache del client che ha riscattato il codice, cifrata, sotto l'utente. */
  saveLogin(app: ConfidentialClientApplication, user: TokenUser): void {
    this.store.saveTokenCache(user.oid, user.upn, encrypt(this.key, app.getTokenCache().serialize()));
  }

  forget(oid: string): void {
    this.store.deleteTokenCache(oid);
  }

  /** Token silenzioso per un tenant. `forceRefresh` lo chiede nuovo (dopo un consenso, o per verificare davvero). */
  async token(user: TokenUser, tenantId: string, scopes: string[], forceRefresh = false): Promise<string> {
    const app = this.client(user);
    const account = await app.getTokenCache().getAccountByHomeId(`${user.oid}.${user.tid}`);
    if (!account) throw new AuthError('Accesso a Microsoft da rinnovare: esci e rientra nel portale', 'login-required');
    let r: AuthenticationResult | null;
    try {
      const req = { account, scopes, authority: `https://login.microsoftonline.com/${tenantId}` };
      r = await app.acquireTokenSilent({ ...req, forceRefresh });
      const tid = r?.accessToken ? tokenTenant(r.accessToken) : null;
      if (tid && tid !== tenantId.toLowerCase()) r = await app.acquireTokenSilent({ ...req, forceRefresh: true });
      const again = r?.accessToken ? tokenTenant(r.accessToken) : null;
      if (again && again !== tenantId.toLowerCase()) throw new AuthError('Microsoft ha dato un token di un altro tenant: esci e rientra nel portale', 'login-required');
    } catch (e) {
      if (e instanceof InteractionRequiredAuthError) {
        const consent = e.errorCode === 'consent_required' || String(e.errorMessage).includes('AADSTS65001');
        throw new AuthError(
          consent ? 'Manca il consenso amministratore nel tenant: un amministratore del portale lo concede dal pulsante «Consenso»' : 'Accesso a Microsoft scaduto: esci e rientra nel portale',
          consent ? 'consent-required' : 'login-required',
        );
      }
      throw e;
    }
    if (!r?.accessToken) throw new AuthError('Microsoft non ha dato il token: esci e rientra nel portale', 'login-required');
    return r.accessToken;
  }
}
