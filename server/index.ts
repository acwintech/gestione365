// Portale web di Gestione 365: login con Microsoft (tenant WinTech), l'interfaccia dell'app (build di
// vite.portal.config.ts) e le API che usa. Avvio: `node index.ts` (Node 26 esegue il TypeScript). Configurazione: config.ts.

import { ConfidentialClientApplication, CryptoProvider } from '@azure/msal-node';
import express, { type NextFunction, type Request, type Response } from 'express';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { csrfOk, csrfToken, normalizeUpn, roleOf, type Role } from './access.ts';
import { loadConfig } from './config.ts';
import { Store } from './db.ts';
import { deniedPage, loginPage, type Notice } from './pages.ts';
import { cookie, parseCookies, sign, verify, type LoginFlow, type SessionUser } from './session.ts';

const cfg = loadConfig();
const store = new Store(path.join(cfg.dataDir, 'portale.db'));
const secure = cfg.baseUrl.startsWith('https://');
const REDIRECT_URI = `${cfg.baseUrl}/auth/callback`;
const SCOPES = ['User.Read'];
const LOGIN_COOKIE = 'g365_login';
const SESSION_COOKIE = 'g365_session';
const LOGIN_TTL = 10 * 60_000;
const SESSION_TTL = cfg.sessionHours * 3_600_000;

// --- l'interfaccia: senza la build il server non parte ---
const WEB_DIR = process.env.WEB_DIR?.trim() || path.join(import.meta.dirname, 'web');
function loadWeb(): { index: string; loginCss: string } {
  try {
    const index = readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
    const manifest = JSON.parse(readFileSync(path.join(WEB_DIR, '.vite', 'manifest.json'), 'utf8')) as Record<string, { file: string }>;
    const entry = Object.entries(manifest).find(([k]) => k.endsWith('styles/login.css'));
    if (!entry) throw new Error('login.css non è nel manifest');
    return { index, loginCss: `/${entry[1].file}` };
  } catch (e) {
    throw new Error(`Interfaccia non trovata in ${WEB_DIR} (dalla radice: npx vite build -c vite.portal.config.ts): ${(e as Error).message}`);
  }
}
const web = loadWeb();
/** Le pagine di accesso: foglio e caratteri si servono anche a chi non è entrato. Il resto no. */
const isPublicAsset = (file: string): boolean => `/assets/${file}` === web.loginCss || /\.woff2?$/.test(file);

/** CSP dell'interfaccia: quella dell'app Mac (src/renderer/index.html), più i limiti di una pagina web. */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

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
    'Content-Security-Policy': CSP,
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

function log(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

const login = (notice?: Notice): string => loginPage(web.loginCss, notice);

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

/** Utente entrato e ancora ammesso: il ruolo si rilegge a ogni richiesta, così chi viene tolto esce subito. */
function authOf(req: Request): Authed | null {
  const s = sessionOf(req);
  if (!s) return null;
  const role = roleOf(s.user.upn, cfg.adminUsers, store);
  return role ? { user: s.user, role, expiresAt: s.expiresAt } : null;
}

app.get('/', (req, res) => {
  const s = sessionOf(req);
  if (!s) {
    res.type('html').send(login(req.query.uscito ? { kind: 'ok', text: 'Sei uscito dal portale.' } : undefined));
    return;
  }
  if (!authOf(req)) {
    res.status(403).type('html').send(deniedPage(web.loginCss, s.user.upn));
    return;
  }
  res.type('html').send(web.index);
});

// file dell'interfaccia: script e stili solo a chi è entrato; foglio e caratteri delle pagine di accesso a tutti
app.use(
  '/assets',
  (req, res, next) => {
    if (isPublicAsset(req.path.replace(/^\//, '')) || authOf(req)) return next();
    res.status(401).type('text/plain').send('Accesso richiesto');
  },
  express.static(path.join(WEB_DIR, 'assets'), { maxAge: '30d', immutable: true, index: false }),
);

// vecchio indirizzo della pagina degli utenti: ora è una finestra dell'interfaccia
app.get('/utenti', (_req, res) => res.redirect('/'));

// --- API dell'interfaccia (JSON) ---

const api = express.Router();
api.use(express.json({ limit: '10kb' }));

/** Entrato e ammesso (e amministratore, se richiesto), altrimenti 401/403 in JSON. */
function apiAuth(req: Request, res: Response, adminOnly = false): Authed | null {
  const a = authOf(req);
  if (!a) {
    res.status(sessionOf(req) ? 403 : 401).json({ error: sessionOf(req) ? 'Non autorizzato' : 'Sessione scaduta: rientra' });
    return null;
  }
  if (adminOnly && a.role !== 'admin') {
    res.status(403).json({ error: 'Solo gli amministratori del portale' });
    return null;
  }
  return a;
}

/** Le scritture vogliono il token anti-CSRF nell'intestazione (lo dà /api/me). */
function apiWrite(req: Request, res: Response): Authed | null {
  const a = apiAuth(req, res, true);
  if (!a) return null;
  if (!csrfOk(cfg.sessionSecret, a.user.oid, req.get('x-csrf-token'))) {
    log('csrf_rejected', { upn: a.user.upn, path: req.originalUrl });
    res.status(403).json({ error: 'Richiesta non valida: ricarica la pagina e riprova' });
    return null;
  }
  return a;
}

api.get('/me', (req, res) => {
  const a = apiAuth(req, res);
  if (!a) return;
  res.json({ upn: a.user.upn, name: a.user.name, role: a.role, expiresAt: a.expiresAt.toISOString(), csrf: csrfToken(cfg.sessionSecret, a.user.oid) });
});

const usersView = () => ({ admins: [...cfg.adminUsers].sort(), operators: store.operators(), log: store.recentLog(20) });

api.get('/utenti', (req, res) => {
  if (apiAuth(req, res, true)) res.json(usersView());
});

api.post('/utenti', (req, res) => {
  const a = apiWrite(req, res);
  if (!a) return;
  const upn = normalizeUpn(String((req.body as { upn?: unknown } | undefined)?.upn ?? ''));
  if (!upn) return void res.status(400).json({ error: 'Indirizzo non valido: scrivi l’account completo, per esempio nome@wintechsrl.it' });
  if (cfg.adminUsers.has(upn)) return void res.status(400).json({ error: `${upn} è un amministratore: sta nel file di configurazione` });
  if (!store.addOperator(upn, a.user.upn)) return void res.status(400).json({ error: `${upn} è già nell’elenco` });
  store.log(a.user.upn, 'operatore aggiunto', upn);
  log('operator_added', { by: a.user.upn, upn });
  res.json(usersView());
});

api.delete('/utenti/:upn', (req, res) => {
  const a = apiWrite(req, res);
  if (!a) return;
  const upn = normalizeUpn(String(req.params.upn));
  if (!upn) return void res.status(400).json({ error: 'Indirizzo non valido' });
  if (cfg.adminUsers.has(upn)) return void res.status(400).json({ error: `${upn} è un amministratore: sta nel file di configurazione` });
  if (!store.removeOperator(upn)) return void res.status(404).json({ error: `${upn} non era nell’elenco` });
  store.log(a.user.upn, 'operatore rimosso', upn);
  log('operator_removed', { by: a.user.upn, upn });
  res.json(usersView());
});

api.use((_req, res) => {
  res.status(404).json({ error: 'Non trovato' });
});
app.use('/api', api);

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
  if (description.includes('AADSTS50105')) return 'Il tuo account non è assegnato all’app del portale in Entra. Chiedi l’accesso all’amministratore.';
  if (description.includes('AADSTS50020') || description.includes('AADSTS700016')) return 'Questo account non appartiene al tenant WinTech.';
  if (code === 'access_denied') return 'Accesso annullato o negato da Microsoft.';
  return `Microsoft ha rifiutato l’accesso (${code}).`;
}

app.get('/auth/callback', async (req, res, next) => {
  const clearLogin = cookie(LOGIN_COOKIE, '', { secure, maxAgeSec: 0 });
  const flow = verify<LoginFlow>(cfg.sessionSecret, parseCookies(req.headers.cookie)[LOGIN_COOKIE]);
  const q = req.query as Record<string, string | undefined>;
  res.set('Set-Cookie', clearLogin);

  if (q.error) {
    log('login_error', { code: q.error, description: q.error_description?.slice(0, 200) });
    res.status(401).type('html').send(login({ kind: 'err', text: microsoftError(q.error, q.error_description ?? '') }));
    return;
  }
  if (!flow || !q.code || q.state !== flow.state) {
    log('login_bad_state');
    res.status(400).type('html').send(login({ kind: 'err', text: 'Il tentativo di accesso è scaduto o non è valido. Riprova.' }));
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
      res.status(403).type('html').send(login({ kind: 'err', text: 'Questo account non appartiene al tenant WinTech.' }));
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
  res.status(500).type('html').send(login({ kind: 'err', text: 'Errore imprevisto. Riprova tra poco.' }));
});

app.listen(cfg.port, () => log('start', { port: cfg.port, baseUrl: cfg.baseUrl, admins: cfg.adminUsers.size, operators: store.operators().length }));
