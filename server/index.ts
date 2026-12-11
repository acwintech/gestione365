// Portale web di Gestione 365, prima tappa: login con Microsoft (tenant WinTech) e pagina di prova.
// Avvio: `node index.ts` (Node 26 esegue il TypeScript direttamente). Configurazione: config.ts.

import { ConfidentialClientApplication, CryptoProvider } from '@azure/msal-node';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { loadConfig } from './config.ts';
import { deniedPage, helloPage, loginPage } from './pages.ts';
import { cookie, parseCookies, sign, verify, type LoginFlow, type SessionUser } from './session.ts';

const cfg = loadConfig();
const secure = cfg.baseUrl.startsWith('https://');
const REDIRECT_URI = `${cfg.baseUrl}/auth/callback`;
const SCOPES = ['User.Read'];
const LOGIN_COOKIE = 'g365_login';
const SESSION_COOKIE = 'g365_session';
const LOGIN_TTL = 10 * 60_000;
const SESSION_TTL = cfg.sessionHours * 3_600_000;

const msal = new ConfidentialClientApplication({
  auth: {
    clientId: cfg.clientId,
    clientSecret: cfg.clientSecret,
    // solo account del tenant WinTech
    authority: `https://login.microsoftonline.com/${cfg.tenantId}`,
  },
});
const crypto = new CryptoProvider();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Traefik davanti

app.use((_req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  });
  next();
});

app.use('/static', express.static(path.join(import.meta.dirname, 'public'), { maxAge: '1h', index: false }));

app.get('/healthz', (_req, res) => {
  res.type('text/plain').send('ok');
});

function currentUser(req: Request): SessionUser | null {
  return verify<SessionUser>(cfg.sessionSecret, parseCookies(req.headers.cookie)[SESSION_COOKIE]);
}

function log(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

app.get('/', (req, res) => {
  const user = currentUser(req);
  if (!user) {
    const msg = req.query.uscito ? 'Sei uscito dal portale.' : undefined;
    res.type('html').send(loginPage(msg));
    return;
  }
  if (!cfg.allowedUsers.has(user.upn.toLowerCase())) {
    res.status(403).type('html').send(deniedPage(user.upn));
    return;
  }
  res.type('html').send(helloPage(user, sessionExpiry(req) ?? new Date()));
});

/** Scadenza della sessione letta dal cookie (il payload è leggibile, la firma l'ha già verificata currentUser). */
function sessionExpiry(req: Request): Date | null {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  try {
    const { exp } = JSON.parse(Buffer.from(token!.split('.')[0]!, 'base64url').toString('utf8')) as { exp: number };
    return new Date(exp);
  } catch {
    return null;
  }
}

app.get('/login', async (_req, res, next) => {
  try {
    const { verifier, challenge } = await crypto.generatePkceCodes();
    const flow: LoginFlow = { state: crypto.createNewGuid(), nonce: crypto.createNewGuid(), verifier };
    const url = await msal.getAuthCodeUrl({
      scopes: SCOPES,
      redirectUri: REDIRECT_URI,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: flow.state,
      nonce: flow.nonce,
      prompt: 'select_account',
    });
    res.set('Set-Cookie', cookie(LOGIN_COOKIE, sign(cfg.sessionSecret, flow, LOGIN_TTL), { secure, maxAgeSec: LOGIN_TTL / 1000 }));
    res.redirect(url);
  } catch (e) {
    next(e);
  }
});

/** Messaggi comprensibili per gli errori più comuni che Microsoft rimanda indietro. */
function microsoftError(code: string, description: string): string {
  if (description.includes('AADSTS50105')) return 'Il tuo account non è assegnato all\'app del portale in Entra. Chiedi l\'accesso all\'amministratore.';
  if (description.includes('AADSTS50020') || description.includes('AADSTS700016')) return 'Questo account non appartiene al tenant WinTech.';
  if (code === 'access_denied') return 'Accesso annullato o negato da Microsoft.';
  return `Microsoft ha rifiutato l'accesso (${code}).`;
}

app.get('/auth/callback', async (req, res, next) => {
  const clearLogin = cookie(LOGIN_COOKIE, '', { secure, maxAgeSec: 0 });
  const flow = verify<LoginFlow>(cfg.sessionSecret, parseCookies(req.headers.cookie)[LOGIN_COOKIE]);
  const q = req.query as Record<string, string | undefined>;
  res.set('Set-Cookie', clearLogin);

  if (q.error) {
    log('login_error', { code: q.error, description: q.error_description?.slice(0, 200) });
    res.status(401).type('html').send(loginPage(microsoftError(q.error, q.error_description ?? '')));
    return;
  }
  if (!flow || !q.code || q.state !== flow.state) {
    log('login_bad_state');
    res.status(400).type('html').send(loginPage('Il tentativo di accesso è scaduto o non è valido. Riprova.'));
    return;
  }
  try {
    const result = await msal.acquireTokenByCode({
      code: q.code,
      scopes: SCOPES,
      redirectUri: REDIRECT_URI,
      codeVerifier: flow.verifier,
      nonce: flow.nonce,
    });
    const claims = (result.idTokenClaims ?? {}) as Record<string, unknown>;
    const user: SessionUser = {
      oid: String(claims.oid ?? ''),
      tid: String(claims.tid ?? ''),
      upn: String(claims.preferred_username ?? result.account?.username ?? ''),
      name: String(claims.name ?? ''),
    };
    if (user.tid.toLowerCase() !== cfg.tenantId.toLowerCase() || !user.oid || !user.upn) {
      log('login_wrong_tenant', { tid: user.tid });
      res.status(403).type('html').send(loginPage('Questo account non appartiene al tenant WinTech.'));
      return;
    }
    const allowed = cfg.allowedUsers.has(user.upn.toLowerCase());
    log(allowed ? 'login_ok' : 'login_denied', { upn: user.upn });
    res.set('Set-Cookie', [
      clearLogin,
      cookie(SESSION_COOKIE, sign(cfg.sessionSecret, user, SESSION_TTL), { secure, maxAgeSec: SESSION_TTL / 1000 }),
    ]);
    res.redirect('/');
  } catch (e) {
    next(e);
  }
});

app.get('/logout', (req, res) => {
  const user = currentUser(req);
  if (user) log('logout', { upn: user.upn });
  res.set('Set-Cookie', cookie(SESSION_COOKIE, '', { secure, maxAgeSec: 0 }));
  res.redirect('/?uscito=1');
});

app.use((_req, res) => {
  res.status(404).type('text/plain').send('Pagina non trovata');
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  log('error', { message: err instanceof Error ? err.message : String(err) });
  res.status(500).type('html').send(loginPage('Errore durante l\'accesso. Riprova tra poco.'));
});

app.listen(cfg.port, () => log('start', { port: cfg.port, baseUrl: cfg.baseUrl, allowed: cfg.allowedUsers.size }));
