// Portale web di Gestione 365: login con Microsoft (tenant WinTech), pagina iniziale, utenti ammessi.
// Avvio: `node index.ts` (Node 26 esegue il TypeScript direttamente). Configurazione: config.ts.

import { ConfidentialClientApplication, CryptoProvider } from '@azure/msal-node';
import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { csrfOk, csrfToken, normalizeUpn, roleOf, type Role } from './access.ts';
import { loadConfig } from './config.ts';
import { Store } from './db.ts';
import { deniedPage, helloPage, loginPage, usersPage, type Flash } from './pages.ts';
import { cookie, parseCookies, sign, verify, type LoginFlow, type SessionUser } from './session.ts';

const cfg = loadConfig();
const store = new Store(path.join(cfg.dataDir, 'portale.db'));
const secure = cfg.baseUrl.startsWith('https://');
const REDIRECT_URI = `${cfg.baseUrl}/auth/callback`;
const SCOPES = ['User.Read'];
const LOGIN_COOKIE = 'g365_login';
const SESSION_COOKIE = 'g365_session';
const LOGIN_TTL = 10 * 60_000;
// Interfaccia (la stessa dell'app Mac, build di vite.portal.config.ts). Senza, resta la pagina di prova.
const WEB_DIR = process.env.WEB_DIR?.trim() || path.join(import.meta.dirname, 'web');
const WEB_INDEX = path.join(WEB_DIR, 'index.html');
const webIndex = existsSync(WEB_INDEX) ? readFileSync(WEB_INDEX, 'utf8') : null;
/** CSP dell'interfaccia: quella dell'app Mac (src/renderer/index.html), più i limiti di una pagina web. */
const APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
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
app.use(express.urlencoded({ extended: false, limit: '10kb' }));

app.get('/healthz', (_req, res) => {
  res.type('text/plain').send('ok');
});

function log(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

function sessionOf(req: Request): { user: SessionUser; expiresAt: Date } | null {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const user = verify<SessionUser>(cfg.sessionSecret, token);
  if (!user) return null;
  // il payload è leggibile: la firma l'ha appena verificata verify()
  const { exp } = JSON.parse(Buffer.from(token!.split('.')[0]!, 'base64url').toString('utf8')) as { exp: number };
  return { user, expiresAt: new Date(exp) };
}

interface Authed {
  user: SessionUser;
  role: Exclude<Role, null>;
  expiresAt: Date;
}

/**
 * Utente entrato e ancora ammesso: il ruolo si rilegge a ogni richiesta, così chi viene tolto
 * dall'elenco perde l'accesso subito, non alla scadenza della sessione.
 */
function authed(req: Request, res: Response): Authed | null {
  const s = sessionOf(req);
  if (!s) {
    if (req.method === 'GET' && req.path === '/') res.type('html').send(loginPage(req.query.uscito ? 'Sei uscito dal portale.' : undefined));
    else res.redirect('/');
    return null;
  }
  const role = roleOf(s.user.upn, cfg.adminUsers, store);
  if (!role) {
    res.status(403).type('html').send(deniedPage(s.user.upn));
    return null;
  }
  return { user: s.user, role, expiresAt: s.expiresAt };
}

app.get('/', (req, res) => {
  const a = authed(req, res);
  if (!a) return;
  if (!webIndex) {
    res.type('html').send(helloPage(a.user, a.role, a.expiresAt));
    return;
  }
  res.set('Content-Security-Policy', APP_CSP).type('html').send(webIndex);
});

// file dell'interfaccia (script, stili, caratteri): solo a chi è entrato
app.use('/assets', (req, res, next) => {
  const s = sessionOf(req);
  if (!s || !roleOf(s.user.upn, cfg.adminUsers, store)) {
    res.status(401).type('text/plain').send('Accesso richiesto');
    return;
  }
  res.set('Content-Security-Policy', APP_CSP);
  next();
}, express.static(path.join(WEB_DIR, 'assets'), { maxAge: '30d', immutable: true, index: false }));

/** Chi è entrato, per l'interfaccia. */
app.get('/api/me', (req, res) => {
  const s = sessionOf(req);
  if (!s) {
    res.status(401).json({ error: 'sessione assente o scaduta' });
    return;
  }
  const role = roleOf(s.user.upn, cfg.adminUsers, store);
  if (!role) {
    res.status(403).json({ error: 'non autorizzato' });
    return;
  }
  res.json({ upn: s.user.upn, name: s.user.name, role, expiresAt: s.expiresAt.toISOString() });
});

// --- utenti ammessi (solo amministratori) ---

const FLASH: Record<string, (upn: string) => Flash> = {
  aggiunto: (u) => ({ kind: 'ok', text: `${u} aggiunto. Ricorda di assegnarlo anche in Entra, se non l'hai già fatto.` }),
  presente: (u) => ({ kind: 'err', text: `${u} è già nell'elenco.` }),
  admin: (u) => ({ kind: 'err', text: `${u} è un amministratore: sta nel file di configurazione, non si cambia da qui.` }),
  rimosso: (u) => ({ kind: 'ok', text: `${u} non ha più accesso al portale. Toglilo anche in Entra, se non deve più entrare.` }),
  assente: (u) => ({ kind: 'err', text: `${u} non era nell'elenco.` }),
  invalido: () => ({ kind: 'err', text: 'Indirizzo non valido: scrivi l\'account completo, per esempio nome@wintechsrl.it.' }),
};

function admin(req: Request, res: Response): Authed | null {
  const a = authed(req, res);
  if (a && a.role !== 'admin') {
    res.status(403).type('html').send(deniedPage(a.user.upn));
    return null;
  }
  return a;
}

app.get('/utenti', (req, res) => {
  const a = admin(req, res);
  if (!a) return;
  const esito = typeof req.query.esito === 'string' ? FLASH[req.query.esito] : undefined;
  const upn = typeof req.query.upn === 'string' ? (normalizeUpn(req.query.upn) ?? '') : '';
  res.type('html').send(
    usersPage({
      me: a.user.upn.toLowerCase(),
      admins: [...cfg.adminUsers].sort(),
      operators: store.operators(),
      log: store.recentLog(20),
      csrf: csrfToken(cfg.sessionSecret, a.user.oid),
      flash: esito?.(upn),
    }),
  );
});

function back(res: Response, esito: string, upn = ''): void {
  res.redirect(303, `/utenti?esito=${esito}${upn ? `&upn=${encodeURIComponent(upn)}` : ''}`);
}

/** Amministratore e modulo autentico (token anti-CSRF), altrimenti risponde e restituisce null. */
function adminPost(req: Request, res: Response): Authed | null {
  const a = admin(req, res);
  if (!a) return null;
  if (!csrfOk(cfg.sessionSecret, a.user.oid, (req.body as Record<string, unknown> | undefined)?.csrf)) {
    log('csrf_rejected', { upn: a.user.upn, path: req.path });
    res.status(403).type('text/plain').send('Modulo scaduto o non valido: ricarica la pagina e riprova.');
    return null;
  }
  return a;
}

app.post('/utenti/aggiungi', (req, res) => {
  const a = adminPost(req, res);
  if (!a) return;
  const upn = normalizeUpn(String((req.body as Record<string, unknown>).upn ?? ''));
  if (!upn) return back(res, 'invalido');
  if (cfg.adminUsers.has(upn)) return back(res, 'admin', upn);
  if (!store.addOperator(upn, a.user.upn)) return back(res, 'presente', upn);
  store.log(a.user.upn, 'operatore aggiunto', upn);
  log('operator_added', { by: a.user.upn, upn });
  back(res, 'aggiunto', upn);
});

app.post('/utenti/rimuovi', (req, res) => {
  const a = adminPost(req, res);
  if (!a) return;
  const upn = normalizeUpn(String((req.body as Record<string, unknown>).upn ?? ''));
  if (!upn) return back(res, 'invalido');
  if (cfg.adminUsers.has(upn)) return back(res, 'admin', upn);
  if (!store.removeOperator(upn)) return back(res, 'assente', upn);
  store.log(a.user.upn, 'operatore rimosso', upn);
  log('operator_removed', { by: a.user.upn, upn });
  back(res, 'rimosso', upn);
});

// --- login con Microsoft ---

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
      upn: String(claims.preferred_username ?? result.account?.username ?? '').toLowerCase(),
      name: String(claims.name ?? ''),
    };
    if (user.tid.toLowerCase() !== cfg.tenantId.toLowerCase() || !user.oid || !user.upn) {
      log('login_wrong_tenant', { tid: user.tid });
      res.status(403).type('html').send(loginPage('Questo account non appartiene al tenant WinTech.'));
      return;
    }
    const role = roleOf(user.upn, cfg.adminUsers, store);
    log(role ? 'login_ok' : 'login_denied', { upn: user.upn, role });
    store.log(user.upn, role ? 'accesso' : 'accesso negato', role === 'admin' ? 'amministratore' : role ? 'operatore' : 'non in elenco');
    if (role === 'operator') store.touchLogin(user.upn);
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
  const s = sessionOf(req);
  if (s) log('logout', { upn: s.user.upn });
  res.set('Set-Cookie', cookie(SESSION_COOKIE, '', { secure, maxAgeSec: 0 }));
  res.redirect('/?uscito=1');
});

app.use((_req, res) => {
  res.status(404).type('text/plain').send('Pagina non trovata');
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  log('error', { message: err instanceof Error ? err.message : String(err) });
  res.status(500).type('html').send(loginPage('Errore imprevisto. Riprova tra poco.'));
});

app.listen(cfg.port, () => log('start', { port: cfg.port, baseUrl: cfg.baseUrl, admins: cfg.adminUsers.size, operators: store.operators().length, web: Boolean(webIndex) }));
