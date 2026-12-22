// Login dei clienti: finestra Electron nella partizione del cliente + MSAL Node (PKCE).
// I cookie restano nella partizione, così i portali Microsoft si aprono già autenticati.
// Verificato nello spike (Fase 0) sul primo cliente reale.
import { BrowserWindow, session, safeStorage } from 'electron';
import {
  PublicClientApplication,
  CryptoProvider,
  InteractionRequiredAuthError,
  type ICachePlugin,
  type AccountInfo,
} from '@azure/msal-node';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ClientRecord } from './db';
import { tokenForTenant } from '@core/admins';

export const GRAPH_SCOPES = ['https://graph.microsoft.com/.default'];
export const EXO_SCOPES = ['https://outlook.office365.com/.default'];
const REDIRECT_URI = 'https://login.microsoftonline.com/common/oauth2/nativeclient';
/** Partizione dell'account partner: i suoi cookie servono al consenso via GDAP senza rifare l'accesso. */
export const PARTNER_PARTITION = 'persist:partner';

export class AuthError extends Error {
  constructor(message: string, readonly code: 'consent-required' | 'login-required' | 'cancelled' | 'other') {
    super(message);
  }
}

/** Cache dei token cifrata col Portachiavi di macOS (safeStorage). */
function cachePlugin(file: string): ICachePlugin {
  return {
    async beforeCacheAccess(ctx) {
      if (!existsSync(file)) return;
      ctx.tokenCache.deserialize(safeStorage.decryptString(await fs.readFile(file)));
    },
    async afterCacheAccess(ctx) {
      if (!ctx.cacheHasChanged) return;
      await fs.writeFile(file, safeStorage.encryptString(ctx.tokenCache.serialize()), { mode: 0o600 });
    },
  };
}

export interface LoginResult {
  homeAccountId: string;
  tenantId: string;
  upn: string;
}

export class Auth {
  private pca: PublicClientApplication;

  constructor(readonly clientId: string, dataDir: string) {
    this.pca = new PublicClientApplication({
      auth: { clientId, authority: 'https://login.microsoftonline.com/organizations' },
      cache: { cachePlugin: cachePlugin(path.join(dataDir, 'token-cache.bin')) },
    });
  }

  /**
   * Apre una finestra nella partizione del cliente su `url` e aspetta il redirect su REDIRECT_URI.
   * Restituisce i parametri del redirect.
   */
  private captureRedirect(partition: string, url: string, title: string): Promise<URLSearchParams> {
    const ses = session.fromPartition(partition);
    return new Promise((resolve, reject) => {
      const win = new BrowserWindow({
        width: 500,
        height: 720,
        title,
        autoHideMenuBar: true,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true },
      });
      let done = false;
      ses.webRequest.onBeforeRequest({ urls: [REDIRECT_URI + '*'] }, (details, cb) => {
        cb({ cancel: true });
        if (done) return;
        done = true;
        resolve(new URL(details.url).searchParams);
        win.close();
      });
      win.on('closed', () => {
        if (!done) {
          done = true;
          reject(new AuthError('Finestra chiusa prima di completare l’accesso', 'cancelled'));
        }
      });
      void win.loadURL(url);
    });
  }

  /**
   * Login interattivo. Se il tenant non ha ancora dato il consenso → AuthError consent-required.
   * Per un cliente già collegato il login passa dall'endpoint del SUO tenant: Entra rifiuta da solo
   * gli account di altre aziende (chi chiama verifica comunque il tenant del risultato).
   */
  async login(client: ClientRecord): Promise<LoginResult> {
    const { verifier, challenge } = await new CryptoProvider().generatePkceCodes();
    const authority = client.tenantId ? `https://login.microsoftonline.com/${client.tenantId}` : undefined;
    const url = await this.pca.getAuthCodeUrl({
      scopes: GRAPH_SCOPES,
      redirectUri: REDIRECT_URI,
      authority,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      prompt: 'select_account',
      loginHint: client.upn,
    });
    const params = await this.captureRedirect(client.partition, url, `Accesso — ${client.name}`);
    const error = params.get('error');
    if (error) {
      const desc = params.get('error_description') ?? '';
      // AADSTS65001 / consent_required: l'app non è ancora approvata nel tenant
      if (error === 'consent_required' || desc.includes('AADSTS65001')) {
        throw new AuthError('Il tenant non ha ancora approvato l’app: serve il consenso amministratore', 'consent-required');
      }
      throw new AuthError(`${error}: ${desc.split('\n')[0]}`, 'other');
    }
    const res = await this.pca.acquireTokenByCode({
      code: params.get('code') ?? '',
      scopes: GRAPH_SCOPES,
      redirectUri: REDIRECT_URI,
      authority,
      codeVerifier: verifier,
    });
    if (!res.account) throw new AuthError('Nessun account restituito dal login', 'other');
    return { homeAccountId: res.account.homeAccountId, tenantId: res.account.tenantId, upn: res.account.username };
  }

  /**
   * Consenso amministratore: concede nel tenant del cliente TUTTI i permessi configurati
   * nella registrazione dell'app. Serve un Global Admin del cliente. Poi fa il login.
   */
  async consentAndLogin(client: ClientRecord): Promise<LoginResult> {
    const tenant = client.tenantId ?? 'organizations';
    const url =
      `https://login.microsoftonline.com/${tenant}/adminconsent` +
      `?client_id=${this.clientId}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;
    const params = await this.captureRedirect(client.partition, url, `Consenso amministratore — ${client.name}`);
    if (params.get('admin_consent') !== 'True') {
      const desc = params.get('error_description')?.split('\n')[0] ?? 'consenso non concesso';
      throw new AuthError(desc, 'other');
    }
    return this.login(client);
  }

  // ---------- account partner (GDAP) ----------

  /** Accesso con l'account partner (tenant CSP), con i permessi espliciti per le relazioni GDAP. */
  async partnerLogin(scopes: string[]): Promise<LoginResult> {
    const { verifier, challenge } = await new CryptoProvider().generatePkceCodes();
    const url = await this.pca.getAuthCodeUrl({ scopes, redirectUri: REDIRECT_URI, codeChallenge: challenge, codeChallengeMethod: 'S256', prompt: 'select_account' });
    const params = await this.captureRedirect(PARTNER_PARTITION, url, 'Accesso — account partner');
    const error = params.get('error');
    if (error) throw new AuthError(`${error}: ${(params.get('error_description') ?? '').split('\n')[0]}`, error === 'consent_required' ? 'consent-required' : 'other');
    const res = await this.pca.acquireTokenByCode({ code: params.get('code') ?? '', scopes, redirectUri: REDIRECT_URI, codeVerifier: verifier });
    if (!res.account) throw new AuthError('Nessun account restituito dal login', 'other');
    return { homeAccountId: res.account.homeAccountId, tenantId: res.account.tenantId, upn: res.account.username };
  }

  /**
   * I token ancora validi, per account, tenant e permessi. MSAL cerca in cache col tenant di casa dell'account, quindi
   * con GDAP quello del cliente non lo ritrova e ne chiederebbe uno nuovo a ogni chiamata (come server/partner.ts).
   */
  private readonly recent = new Map<string, { token: string; until: number }>();
  private known(home: string, tenantId: string, scopes: string[]): string | null {
    const k = this.recent.get([home, tenantId.toLowerCase(), ...scopes].join('|'));
    return k && k.until > Date.now() ? k.token : null;
  }
  private remember(home: string, tenantId: string, scopes: string[], r: { accessToken: string; expiresOn: Date | null }): void {
    this.recent.set([home, tenantId.toLowerCase(), ...scopes].join('|'), { token: r.accessToken, until: (r.expiresOn?.getTime() ?? 0) - 5 * 60_000 });
  }

  /**
   * Token silenzioso dell'account partner per un tenant: il suo (CSP) per le relazioni, quello di un cliente per
   * lavorarci via GDAP. È il primo accesso a un cliente GDAP: nessuna finestra, basta la relazione attiva.
   */
  async partnerToken(homeAccountId: string, tenantId: string, scopes: string[], forceRefresh = false): Promise<string> {
    const account = await this.pca.getTokenCache().getAccountByHomeId(homeAccountId);
    if (!account) throw new AuthError('Account partner non più presente: ricollegalo dalle Impostazioni', 'login-required');
    const known = this.known(homeAccountId, tenantId, scopes);
    if (known && !forceRefresh) return known;
    try {
      const req = { account, scopes, authority: `https://login.microsoftonline.com/${tenantId}` };
      let r = await this.pca.acquireTokenSilent({ ...req, forceRefresh });
      // dalla cache può arrivare il token del tenant CSP invece di quello del cliente: allora uno nuovo
      if (!tokenForTenant(r.accessToken, tenantId)) r = await this.pca.acquireTokenSilent({ ...req, forceRefresh: true });
      if (!tokenForTenant(r.accessToken, tenantId)) throw new AuthError('Microsoft ha dato un token di un altro tenant: ricollega l’account partner', 'login-required');
      this.remember(homeAccountId, tenantId, scopes, r);
      return r.accessToken;
    } catch (e) {
      if (e instanceof InteractionRequiredAuthError) {
        const consent = e.errorCode === 'consent_required' || String(e.errorMessage).includes('AADSTS65001');
        throw new AuthError(
          consent ? 'Nel tenant manca il consenso dell’app' : `Accesso partner da rinnovare: ricollegalo dalle Impostazioni (${String(e.errorMessage).split('\n')[0].slice(0, 160)})`,
          consent ? 'consent-required' : 'login-required',
        );
      }
      throw e;
    }
  }

  /**
   * Consenso amministratore nel tenant di un cliente dato dall'account partner via GDAP (Amministratore applicazione
   * cloud nella relazione): si apre nella partizione del partner, quindi di solito basta un clic su «Accetto».
   */
  async partnerConsent(tenantId: string, clientName: string): Promise<void> {
    const url = `https://login.microsoftonline.com/${tenantId}/adminconsent?client_id=${this.clientId}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;
    const params = await this.captureRedirect(PARTNER_PARTITION, url, `Consenso amministratore (GDAP) — ${clientName}`);
    if (params.get('admin_consent') !== 'True') throw new AuthError(params.get('error_description')?.split('\n')[0] ?? 'consenso non concesso', 'other');
  }

  /** Toglie l'account partner: token e cookie della sua partizione. */
  async forgetPartner(homeAccountId: string | undefined): Promise<void> {
    if (homeAccountId) {
      const acc = await this.pca.getTokenCache().getAccountByHomeId(homeAccountId);
      if (acc) await this.pca.getTokenCache().removeAccount(acc);
    }
    await session.fromPartition(PARTNER_PARTITION).clearData();
  }

  private async account(client: ClientRecord): Promise<AccountInfo> {
    if (!client.homeAccountId) throw new AuthError('Cliente non ancora collegato', 'login-required');
    const acc = await this.pca.getTokenCache().getAccountByHomeId(client.homeAccountId);
    if (!acc) throw new AuthError('Accesso non più presente: ricollega il cliente', 'login-required');
    return acc;
  }

  /**
   * Token silenzioso per il tenant del cliente (refresh automatico).
   * `forceRefresh`: non usa il token in cache ma ne chiede uno nuovo, così l'accesso viene davvero verificato.
   */
  async token(client: ClientRecord, scopes: string[], forceRefresh = false): Promise<string> {
    const account = await this.account(client);
    const known = client.tenantId ? this.known(account.homeAccountId, client.tenantId, scopes) : null;
    if (known && !forceRefresh) return known;
    try {
      const req = { account, scopes, authority: `https://login.microsoftonline.com/${client.tenantId}` };
      let r = await this.pca.acquireTokenSilent({ ...req, forceRefresh });
      // GDAP: dalla cache può arrivare il token del tenant di casa dell'account, non quello del cliente
      if (client.tenantId && !tokenForTenant(r.accessToken, client.tenantId)) r = await this.pca.acquireTokenSilent({ ...req, forceRefresh: true });
      if (client.tenantId && !tokenForTenant(r.accessToken, client.tenantId)) throw new AuthError('Microsoft ha dato un token di un altro tenant: ricollega il cliente', 'login-required');
      if (client.tenantId) this.remember(account.homeAccountId, client.tenantId, scopes, r);
      return r.accessToken;
    } catch (e) {
      if (e instanceof InteractionRequiredAuthError) {
        const consent = e.errorCode === 'consent_required' || String(e.errorMessage).includes('AADSTS65001');
        throw new AuthError(
          consent ? 'Mancano permessi: ripeti il consenso amministratore' : 'Sessione scaduta: ricollega il cliente',
          consent ? 'consent-required' : 'login-required',
        );
      }
      throw e;
    }
  }

  /**
   * Cancella i cookie della partizione del cliente e, se indicato, un account dalla cache dei token.
   * Serve a rimuovere un cliente e ad annullare un login finito sul tenant sbagliato.
   * L'account NON va indicato se lo usa anche un altro cliente (stesso admin ospite in più tenant).
   */
  async forget(client: ClientRecord, homeAccountId?: string) {
    if (homeAccountId) {
      const acc = await this.pca.getTokenCache().getAccountByHomeId(homeAccountId);
      if (acc) await this.pca.getTokenCache().removeAccount(acc);
    }
    await session.fromPartition(client.partition).clearData();
  }
}
