// Portale web di Gestione 365: login con Microsoft (tenant WinTech), l'interfaccia dell'app (build di
// vite.portal.config.ts) e le API che usa (handlers.ts, con i moduli dell'app). Configurazione: config.ts.
// Si avvia dalla build (vite.server.config.ts → out/server/index.js): importa da src/ tramite handlers.ts.

import { CryptoProvider } from '@azure/msal-node';
import express, { type NextFunction, type Request, type Response } from 'express';
import { chmodSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { allowed, csrfOk, csrfToken, normalizeUpn, roleOf, rpcNeeds, ROLE_LABEL, type Role } from './access.ts';
import { loadConfig, loadPartnerConfig } from './config.ts';
import { PARTNER_CONSENT_SCOPES, RENEW_EVERY_MS, SERVICE_LOGIN_SCOPES, ServiceAccount } from './partner.ts';
import { Store, USER_ROLES, type UserRole } from './db.ts';
import { assetCache, packAssets, pickEncoding } from './assets.ts';
import { PAGE_PATHS, returnPath } from './paths.ts';
import { deniedPage, loginPage, type Notice } from './pages.ts';
import { cookie, parseCookies, sign, verify, type LoginFlow, type SessionUser } from './session.ts';
import { GRAPH_SCOPES, LOGIN_SCOPES, Tokens } from './tokens.ts';
import { dispatch, type HandlerTable } from './rpc.ts';
import { createHandlers, type Ctx, type Emit } from './handlers.ts';
import { pdfPrinter } from './pdf.ts';
import { Store as DataStore } from '../src/main/db';
import type { AdminAccessOutcome } from '@core/admins';

const cfg = loadConfig();
const store = new Store(path.join(cfg.dataDir, 'portale.db'));
// database, token e backup solo per l'utente del server: PowerShell gira con un altro (PWSH_USER) e non deve leggerli
chmodSync(cfg.dataDir, 0o700);
const secure = cfg.baseUrl.startsWith('https://');
const REDIRECT_URI = `${cfg.baseUrl}/auth/callback`;
const LOGIN_COOKIE = 'g365_login';
const SESSION_COOKIE = 'g365_session';
const LOGIN_TTL = 10 * 60_000;
const SESSION_TTL = cfg.sessionHours * 3_600_000;

// Cartella del server: questo file gira come dist/index.js, quindi è quella sopra (/app nel container).
const ROOT = path.resolve(import.meta.dirname, '..');

// --- l'interfaccia: senza la build il server non parte ---
const WEB_DIR = process.env.WEB_DIR?.trim() || path.join(ROOT, 'web');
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

const tokens = new Tokens(cfg, store);
const partnerCfg = loadPartnerConfig();
const service = partnerCfg ? new ServiceAccount(cfg, partnerCfg, store) : null;
const crypto = new CryptoProvider();

// Avanzamento degli aggiornamenti e modifiche degli altri operatori: a tutti i browser collegati (Server-Sent Events
// su /api/eventi), o solo a chi serve (`to`, `except`: upn dell'utente del portale).
const listeners = new Map<Response, string>();
const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const emit: Emit = (event, data, only = {}) => {
  const msg = sse(event, data);
  for (const [res, upn] of listeners) if ((!only.to || only.to === upn) && only.except !== upn) res.write(msg);
};

// PowerShell nel container (deploy/Dockerfile); in sviluppo quello di `npm run fetch-pwsh` (vedi .env.example).
const data = new DataStore(cfg.dataDir);
const { handlers, consentGiven, consentFailed, adminSignedIn, forgetAdminAccess, running, stopUpdates, closeConsoles } = createHandlers({
  data,
  tokens,
  service,
  tenantId: cfg.tenantId,
  clientId: cfg.clientId,
  emit,
  people: () => [...cfg.adminUsers, ...store.operators().filter((o) => o.role !== 'reader').map((o) => o.upn)],
  // Chromium per i PDF (deploy/Dockerfile); in sviluppo CHROMIUM_PATH verso un Chrome qualsiasi
  pdf: pdfPrinter({
    chromium: [process.env.CHROMIUM_PATH?.trim(), '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => p && existsSync(p)) ?? '/usr/bin/chromium',
    fontsDir: process.env.PDF_FONTS?.trim() || path.join(ROOT, 'fonts'),
  }),
  pwsh: {
    pwsh: process.env.PWSH_PATH?.trim() || '/opt/pwsh/pwsh',
    modules: process.env.PWSH_MODULES?.trim() || '/opt/modules',
    scripts: process.env.PWSH_SCRIPTS?.trim() || path.join(ROOT, 'pwsh'),
    runAs: process.env.PWSH_USER?.trim() || undefined,
  },
});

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

// richieste in corso, tranne il flusso degli eventi: allo spegnimento si aspetta che finiscano (vedi in fondo)
let inFlight = 0;
let draining = false;
app.use((req, res, next) => {
  if (req.path !== '/api/eventi') {
    inFlight++;
    res.once('close', () => inFlight--);
  }
  next();
});

/** Il «no-store» qui sopra vale per pagine e dati: i file fissi hanno la loro durata, che express.static mette solo se manca. */
app.use(
  '/static',
  express.static(path.join(ROOT, 'public'), { maxAge: '1h', index: false, setHeaders: (res) => void res.setHeader('Cache-Control', 'public, max-age=3600') }),
);

app.get('/healthz', (_req, res) => {
  res.type('text/plain').send('ok');
});

function log(event: string, data: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
}

// L'accesso dell'account di servizio scade dopo 90 giorni senza uso: il server lo rinnova da solo, un minuto dopo
// l'avvio e poi due volte al giorno. Se il rinnovo fallisce la pagina «Accesso partner» chiede di ricollegarlo.
if (service) {
  setTimeout(() => void service.renew(log), 60_000).unref();
  setInterval(() => void service.renew(log), RENEW_EVERY_MS).unref();
}

const login = (notice?: Notice, next?: string | null): string => loginPage(web.loginCss, notice, next);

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

app.get(PAGE_PATHS, (req, res) => {
  const s = sessionOf(req);
  if (!s) {
    res.type('html').send(login(req.query.uscito ? { kind: 'ok', text: 'Sei uscito dal portale.' } : undefined, returnPath(req.path)));
    return;
  }
  if (!authOf(req)) {
    res.status(403).type('html').send(deniedPage(web.loginCss, s.user.upn));
    return;
  }
  res.type('html').send(web.index);
});

// file dell'interfaccia: script e stili solo a chi è entrato; foglio e caratteri delle pagine di accesso a tutti
const packed = packAssets(path.join(WEB_DIR, 'assets'));
app.use(
  '/assets',
  (req, res, next) => {
    const file = req.path.replace(/^\//, '');
    const open = isPublicAsset(file);
    if (!open && !authOf(req)) return void res.status(401).type('text/plain').send('Accesso richiesto');
    res.locals.cache = assetCache(open);
    const p = packed.get(file);
    if (p) res.vary('Accept-Encoding');
    const enc = p && (req.method === 'GET' || req.method === 'HEAD') ? pickEncoding(req.get('accept-encoding')) : null;
    if (!p || !enc) return next();
    res.set({ 'Content-Type': p.type, 'Content-Encoding': enc, ETag: p.etag, 'Cache-Control': assetCache(open) });
    res.send(p[enc]); // 304 e HEAD li gestisce Express
  },
  // la durata si mette solo quando il file c'è: un 404 (file di una build di prima) resta «no-store»
  express.static(path.join(WEB_DIR, 'assets'), { index: false, setHeaders: (res) => void res.setHeader('Cache-Control', (res as Response).locals.cache as string) }),
);

// vecchio indirizzo della pagina degli utenti: ora è una finestra dell'interfaccia
app.get('/utenti', (_req, res) => res.redirect('/'));

// --- API dell'interfaccia (JSON) ---

const api = express.Router();
// l'elenco dei clienti da collegare sta in una richiesta sola: più grande delle altre
api.use('/rpc/onboarding', express.json({ limit: '100kb' }));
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

/** Voci del registro per pagina: lo stesso numero è in src/renderer/src/lib/portal.ts. */
const LOG_PAGE = 200;
const usersView = () => ({ admins: [...cfg.adminUsers].sort(), operators: store.operators(), log: store.recentLog(LOG_PAGE) });
const roleOfBody = (v: unknown): UserRole | null => (USER_ROLES as readonly unknown[]).includes(v) ? (v as UserRole) : null;

api.get('/utenti', (req, res) => {
  if (apiAuth(req, res, true)) res.json(usersView());
});

// voci più vecchie del registro, per «Carica voci più vecchie»
api.get('/registro', (req, res) => {
  if (!apiAuth(req, res, true)) return;
  const from = Math.max(0, Math.min(1_000_000, Number.parseInt(String(req.query.da ?? '0'), 10) || 0));
  res.json(store.recentLog(LOG_PAGE, from));
});

api.post('/utenti', (req, res) => {
  const a = apiWrite(req, res);
  if (!a) return;
  const body = req.body as { upn?: unknown; role?: unknown } | undefined;
  const upn = normalizeUpn(String(body?.upn ?? ''));
  const role = body?.role === undefined ? 'operator' : roleOfBody(body.role);
  if (!upn) return void res.status(400).json({ error: 'Indirizzo non valido: scrivi l’account completo, per esempio nome@wintechsrl.it' });
  if (!role) return void res.status(400).json({ error: 'Ruolo non valido' });
  if (cfg.adminUsers.has(upn)) return void res.status(400).json({ error: `${upn} è un amministratore: sta nel file di configurazione` });
  if (!store.addOperator(upn, a.user.upn, new Date(), role)) return void res.status(400).json({ error: `${upn} è già nell’elenco` });
  store.log(a.user.upn, 'utente aggiunto', `${upn} · ${ROLE_LABEL[role]}`);
  log('operator_added', { by: a.user.upn, upn, role });
  res.json(usersView());
});

api.post('/utenti/:upn/ruolo', (req, res) => {
  const a = apiWrite(req, res);
  if (!a) return;
  const upn = normalizeUpn(String(req.params.upn));
  const role = roleOfBody((req.body as { role?: unknown } | undefined)?.role);
  if (!upn || !role) return void res.status(400).json({ error: 'Utente o ruolo non valido' });
  if (cfg.adminUsers.has(upn)) return void res.status(400).json({ error: `${upn} è amministratore dal file di configurazione: il ruolo non si cambia da qui` });
  if (!store.setRole(upn, role)) return void res.status(404).json({ error: `${upn} non è nell’elenco` });
  store.log(a.user.upn, 'ruolo cambiato', `${upn} · ${ROLE_LABEL[role]}`);
  log('role_changed', { by: a.user.upn, upn, role });
  res.json(usersView());
});

api.delete('/utenti/:upn', (req, res) => {
  const a = apiWrite(req, res);
  if (!a) return;
  const upn = normalizeUpn(String(req.params.upn));
  if (!upn) return void res.status(400).json({ error: 'Indirizzo non valido' });
  if (cfg.adminUsers.has(upn)) return void res.status(400).json({ error: `${upn} è un amministratore: sta nel file di configurazione` });
  if (!store.removeOperator(upn)) return void res.status(404).json({ error: `${upn} non era nell’elenco` });
  store.log(a.user.upn, 'utente rimosso', upn);
  log('operator_removed', { by: a.user.upn, upn });
  res.json(usersView());
});

const RESTARTING = 'Il portale si sta riavviando: riprova tra un minuto';

// L'interfaccia `Api` dell'app (handlers.ts). Tutte POST, tutte col token anti-CSRF.
api.post('/rpc/:group/:method', async (req, res) => {
  const a = apiAuth(req, res);
  if (!a) return;
  if (!csrfOk(cfg.sessionSecret, a.user.oid, req.get('x-csrf-token'))) {
    log('csrf_rejected', { upn: a.user.upn, path: req.originalUrl });
    res.status(403).json({ error: 'Richiesta non valida: ricarica la pagina e riprova' });
    return;
  }
  const group = String(req.params.group);
  const method = String(req.params.method);
  const need = rpcNeeds(group, method);
  if (!allowed(a.role, need)) {
    log('rpc_denied', { upn: a.user.upn, role: a.role, fn: `${group}.${method}` });
    res.json({ ok: false, error: `Con il ruolo «${ROLE_LABEL[a.role]}» non puoi farlo: serve «${ROLE_LABEL[need]}». I ruoli li dà un amministratore del portale.` });
    return;
  }
  if (draining) {
    res.json({ ok: false, error: RESTARTING });
    return;
  }
  const ctx: Ctx = { user: a.user, role: a.role, log: (action, detail = '') => store.log(a.user.upn, action, detail) };
  const args = (req.body as { args?: unknown } | undefined)?.args ?? [];
  // contata anche da qui: chi chiude la scheda a metà di una scrittura chiude la richiesta, ma la scrittura continua
  inFlight++;
  const r = await dispatch(handlers as unknown as HandlerTable, String(req.params.group), String(req.params.method), ctx, args).finally(() => inFlight--);
  // fermato dallo spegnimento, non da chi l'ha lanciato: va detto (un annullamento voluto l'interfaccia lo tace)
  if (!r.ok && draining && r.error === 'Aggiornamento annullato') r.error = RESTARTING;
  if (!r.ok) log('rpc_error', { upn: a.user.upn, fn: `${req.params.group}.${req.params.method}`, error: r.error.slice(0, 200) });
  res.json(r);
});

api.get('/eventi', (req, res) => {
  const a = apiAuth(req, res);
  if (!a) return;
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write(': collegato\n\n');
  // chi apre il portale a metà di un aggiornamento (o si ricollega) sa subito quali sono in corso
  res.write(sse('dati', { kind: 'snapshot', running: running() }));
  listeners.set(res, a.user.upn);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    listeners.delete(res);
  });
});

api.use((_req, res) => {
  res.status(404).json({ error: 'Non trovato' });
});
app.use('/api', api);

// --- login con Microsoft ---

app.get('/login', async (req, res, next) => {
  try {
    const { verifier, challenge } = await crypto.generatePkceCodes();
    const back = returnPath(req.query.dopo);
    const flow: LoginFlow = { state: crypto.createNewGuid(), nonce: crypto.createNewGuid(), verifier, ...(back ? { next: back } : {}) };
    const url = await tokens.client().getAuthCodeUrl({
      scopes: LOGIN_SCOPES,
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

/** Perché Microsoft non ha concesso il consenso, in italiano. */
function consentError(code: string, description: string): string {
  if (/AADSTS90094|AADSTS90008|AADSTS65001|admin/i.test(description) || code === 'access_denied')
    return 'Microsoft lo accetta solo da un Amministratore globale (o Amministratore applicazioni cloud) del tenant, e chi l’ha chiesto non lo è o ha annullato.';
  return `Microsoft ha risposto: ${code}.`;
}

/** Messaggi comprensibili per gli errori più comuni che Microsoft rimanda indietro. */
function microsoftError(code: string, description: string): string {
  if (description.includes('AADSTS50105')) return 'Il tuo account non è assegnato all’app del portale in Entra. Chiedi l’accesso all’amministratore.';
  if (description.includes('AADSTS50020') || description.includes('AADSTS700016')) return 'Questo account non appartiene al tenant WinTech.';
  if (code === 'access_denied') return 'Accesso annullato o negato da Microsoft.';
  return `Microsoft ha rifiutato l’accesso (${code}).`;
}

/** Dopo il consenso si torna sulla scheda del cliente, con l'esito (App.tsx). */
function backToClient(tenant: string, outcome: 'ok' | 'errore'): string {
  const c = data.listClients().find((x) => x.tenantId?.toLowerCase() === tenant);
  return c ? `/?cliente=${encodeURIComponent(c.id)}&consenso=${outcome}` : '/';
}

app.get('/auth/callback', async (req, res, next) => {
  const clearLogin = cookie(LOGIN_COOKIE, '', { secure, maxAgeSec: 0 });
  const flow = verify<LoginFlow>(cfg.sessionSecret, parseCookies(req.headers.cookie)[LOGIN_COOKIE]);
  const q = req.query as Record<string, string | undefined>;
  res.set('Set-Cookie', clearLogin);

  // ritorno dal consenso amministratore (/consenso): niente codice, solo l'esito. Errori compresi: il motivo va sul
  // cliente e si torna all'interfaccia, non alla pagina di accesso (chi l'ha chiesto è già entrato).
  if (flow?.consent) {
    const a = authOf(req);
    const tenant = (flow.tenant ?? cfg.tenantId).toLowerCase();
    if (q.state !== flow.state || !a) {
      log('consent_bad_state');
      res.status(400).type('html').send(login({ kind: 'err', text: 'Il consenso è scaduto o non è valido. Riprova dalla scheda del cliente.' }));
      return;
    }
    if (q.error || q.admin_consent !== 'True' || (q.tenant ?? '').toLowerCase() !== tenant) {
      const why = q.error ? consentError(q.error, q.error_description ?? '') : 'Microsoft non ha confermato il consenso.';
      log('consent_failed', { upn: a.user.upn, tenant, code: q.error, description: q.error_description?.slice(0, 200) });
      store.log(a.user.upn, 'consenso amministratore non concesso', `${tenant} · ${q.error ?? ''}`);
      if (!flow.partnerConsent) consentFailed(tenant, why);
      res.redirect(flow.partnerConsent ? '/?partner=errore' : backToClient(tenant, 'errore'));
      return;
    }
    if (flow.partnerConsent) {
      store.log(a.user.upn, 'consenso partner', 'relazioni GDAP nel tenant CSP');
      log('partner_consent_ok', { upn: a.user.upn });
      res.redirect('/?partner=consenso');
      return;
    }
    store.log(a.user.upn, 'consenso amministratore', flow.tenant ? `tenant ${tenant} (GDAP)` : 'tenant WinTech');
    log('consent_ok', { upn: a.user.upn, tenant });
    await consentGiven({ user: a.user, role: a.role, log: (action, detail = '') => store.log(a.user.upn, action, detail) }, tenant);
    res.redirect(backToClient(tenant, 'ok'));
    return;
  }

  // ritorno dal collegamento dell'account di servizio: il codice si riscatta per lui, la sessione resta quella di prima
  if (flow?.partner) {
    const a = authOf(req);
    if (!a || a.role !== 'admin' || !service || q.state !== flow.state) {
      log('partner_bad_state');
      res.redirect('/');
      return;
    }
    if (q.error || !q.code) {
      log('partner_link_error', { upn: a.user.upn, code: q.error, description: q.error_description?.slice(0, 200) });
      store.log(a.user.upn, 'account di servizio non collegato', q.error ?? '');
      res.redirect('/?partner=errore');
      return;
    }
    try {
      const msal = service.client(false);
      const result = await msal.acquireTokenByCode({ code: q.code, scopes: SERVICE_LOGIN_SCOPES, redirectUri: REDIRECT_URI, codeVerifier: flow.verifier });
      if (!result.account) throw new Error('Microsoft non ha restituito l’account');
      service.saveLink(msal, result.account, a.user.upn);
      store.log(a.user.upn, 'account di servizio collegato', result.account.username);
      log('partner_linked', { by: a.user.upn, upn: result.account.username });
      res.redirect('/?partner=collegato');
    } catch (e) {
      log('partner_link_error', { upn: a.user.upn, message: (e as Error).message.slice(0, 200) });
      store.log(a.user.upn, 'account di servizio non collegato', (e as Error).message.slice(0, 160));
      res.redirect('/?partner=errore');
    }
    return;
  }

  // ritorno dall'accesso temporaneo con un amministratore del cliente: il token resta in memoria per creare l'account,
  // la sessione del portale non cambia
  if (flow?.adminFor) {
    const a = authOf(req);
    const id = flow.adminFor;
    const c = data.listClients().find((x) => x.id === id);
    if (!a || !allowed(a.role, 'operator') || !c?.tenantId || q.state !== flow.state) {
      log('admin_access_bad_state');
      res.redirect('/');
      return;
    }
    let outcome: AdminAccessOutcome = 'errore';
    if (q.error || !q.code) {
      if (q.error === 'access_denied') outcome = 'annullato';
      log('admin_access_error', { upn: a.user.upn, code: q.error, description: q.error_description?.slice(0, 200) });
    } else {
      try {
        // un client nuovo con la cache solo in memoria: finita la richiesta, il refresh token non c'è più
        const authority = `https://login.microsoftonline.com/${c.tenantId}`;
        const result = await tokens.client().acquireTokenByCode({ code: q.code, scopes: GRAPH_SCOPES, redirectUri: REDIRECT_URI, codeVerifier: flow.verifier, nonce: flow.nonce, authority });
        const ctx: Ctx = { user: a.user, role: a.role, log: (action, detail = '') => store.log(a.user.upn, action, detail) };
        outcome = await adminSignedIn(ctx, id, result.accessToken, result.account?.username ?? '');
      } catch (e) {
        log('admin_access_error', { upn: a.user.upn, message: (e as Error).message.slice(0, 200) });
      }
    }
    if (outcome === 'errore') store.log(a.user.upn, 'accesso con un amministratore del cliente non riuscito', `${c.name} · ${q.error ?? 'vedi log del server'}`);
    res.redirect(`/?cliente=${encodeURIComponent(id)}&accesso=${outcome}`);
    return;
  }
  if (q.error) {
    log('login_error', { code: q.error, description: q.error_description?.slice(0, 200) });
    res.status(401).type('html').send(login({ kind: 'err', text: microsoftError(q.error, q.error_description ?? '') }));
    return;
  }
  if (!flow || flow.consent || flow.partner || !q.code || q.state !== flow.state) {
    log('login_bad_state');
    res.status(400).type('html').send(login({ kind: 'err', text: 'Il tentativo di accesso è scaduto o non è valido. Riprova.' }));
    return;
  }
  try {
    const msal = tokens.client(); // cache vuota: dopo il login si salva sotto l'utente, se è ammesso
    const result = await msal.acquireTokenByCode({
      code: q.code,
      scopes: LOGIN_SCOPES,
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
    store.log(user.upn, role ? 'accesso' : 'accesso negato', role ? ROLE_LABEL[role] : 'non in elenco');
    if (role && !cfg.adminUsers.has(user.upn)) store.touchLogin(user.upn);
    if (role) tokens.saveLogin(msal, user);
    res.set('Set-Cookie', [
      clearLogin,
      cookie(SESSION_COOKIE, sign(cfg.sessionSecret, user, SESSION_TTL), { secure, maxAgeSec: SESSION_TTL / 1000 }),
    ]);
    res.redirect(returnPath(flow.next) ?? '/');
  } catch (e) {
    next(e);
  }
});

// Consenso amministratore nel tenant WinTech: concede i permessi dell'app (letture Graph, Exchange). Lo può chiedere
// chiunque sia entrato: decide Microsoft, che lo accetta solo da un Amministratore globale (o Amministratore applicazioni
// cloud) del tenant, che può essere anche un operatore del portale. Ritorno su /auth/callback.
// Con ?cliente=<id> di un cliente GDAP il consenso è nel suo tenant, e lo dà l'account di servizio (Amministratore
// applicazioni cloud nella relazione): su Microsoft si entra con lui.
app.get('/consenso', (req, res) => {
  const a = authOf(req);
  if (!a || !allowed(a.role, 'operator')) return void res.redirect('/');
  const id = typeof req.query.cliente === 'string' ? req.query.cliente : '';
  let tenant: string | undefined;
  let gdap = false;
  if (id) {
    const c = data.listClients().find((x) => x.id === id);
    // un cliente che non c'è o senza tenant (richiesta GDAP non ancora accettata) non ripiega sul tenant WinTech
    if (!c?.tenantId) {
      log('consent_refused', { upn: a.user.upn, cliente: id });
      return void res.redirect('/');
    }
    if (c.tenantId.toLowerCase() !== cfg.tenantId.toLowerCase()) tenant = c.tenantId;
    gdap = !!tenant || !!c.gdapId; // anche WinTech, se si apre via GDAP
  }
  const flow: LoginFlow = { state: crypto.createNewGuid(), nonce: '', verifier: '', consent: true, ...(tenant ? { tenant } : {}) };
  res.set('Set-Cookie', cookie(LOGIN_COOKIE, sign(cfg.sessionSecret, flow, LOGIN_TTL), { secure, maxAgeSec: LOGIN_TTL / 1000 }));
  const url = new URL(`https://login.microsoftonline.com/${tenant ?? cfg.tenantId}/adminconsent`);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', REDIRECT_URI);
  url.searchParams.set('state', flow.state);
  // si entra con un account del tenant CSP nel gruppo GDAP: senza la scelta Microsoft usa quello già aperto nel browser,
  // che di solito è l'operatore wintechsrl.it, senza il ruolo
  if (gdap) url.searchParams.set('prompt', 'select_account');
  log('consent_start', { upn: a.user.upn, tenant: tenant ?? 'wintech' });
  res.redirect(url.toString());
});

// Accesso temporaneo con un amministratore di un cliente GDAP, per crearvi un Amministratore globale (con GDAP non si può).
// Si entra nel tenant del cliente e si richiedono le credenziali: l'account già aperto nel browser è quello di WinTech.
app.get('/accesso-cliente', async (req, res, next) => {
  const a = authOf(req);
  const id = typeof req.query.cliente === 'string' ? req.query.cliente : '';
  const c = data.listClients().find((x) => x.id === id);
  if (!a || !allowed(a.role, 'operator') || !c?.tenantId) return void res.redirect('/');
  try {
    const { verifier, challenge } = await crypto.generatePkceCodes();
    const flow: LoginFlow = { state: crypto.createNewGuid(), nonce: crypto.createNewGuid(), verifier, adminFor: c.id };
    const url = await tokens.client().getAuthCodeUrl({
      scopes: GRAPH_SCOPES,
      authority: `https://login.microsoftonline.com/${c.tenantId}`,
      redirectUri: REDIRECT_URI,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: flow.state,
      nonce: flow.nonce,
      prompt: 'login',
    });
    res.set('Set-Cookie', cookie(LOGIN_COOKIE, sign(cfg.sessionSecret, flow, LOGIN_TTL), { secure, maxAgeSec: LOGIN_TTL / 1000 }));
    log('admin_access_start', { upn: a.user.upn, cliente: c.id });
    res.redirect(url);
  } catch (e) {
    next(e);
  }
});

// Consenso partner (solo amministratori): il permesso per le relazioni GDAP nel tenant CSP, che non sta nella
// registrazione dell'app (altrimenti lo chiederebbe a ogni cliente). Endpoint v2 con lo scope esplicito; lo accetta
// un Amministratore globale del tenant CSP. Vale per tutto il tenant, quindi anche per l'account di servizio.
app.get('/partner/consenso', (req, res) => {
  const a = authOf(req);
  if (!a || a.role !== 'admin' || !service) return void res.redirect('/');
  const flow: LoginFlow = { state: crypto.createNewGuid(), nonce: '', verifier: '', consent: true, tenant: service.tenantId, partnerConsent: true };
  res.set('Set-Cookie', cookie(LOGIN_COOKIE, sign(cfg.sessionSecret, flow, LOGIN_TTL), { secure, maxAgeSec: LOGIN_TTL / 1000 }));
  const url = new URL(`https://login.microsoftonline.com/${service.tenantId}/v2.0/adminconsent`);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('scope', PARTNER_CONSENT_SCOPES.join(' '));
  url.searchParams.set('redirect_uri', REDIRECT_URI);
  url.searchParams.set('state', flow.state);
  log('partner_consent_start', { upn: a.user.upn });
  res.redirect(url.toString());
});

// Collegamento dell'account di servizio del tenant CSP (solo amministratori): login Microsoft con quell'account,
// poi i suoi token restano al server. La sessione del portale non cambia.
app.get('/partner/collega', async (req, res, next) => {
  const a = authOf(req);
  if (!a || a.role !== 'admin' || !service) return void res.redirect('/');
  try {
    const { verifier, challenge } = await crypto.generatePkceCodes();
    const flow: LoginFlow = { state: crypto.createNewGuid(), nonce: '', verifier, partner: true };
    const url = await service.client(false).getAuthCodeUrl({
      scopes: SERVICE_LOGIN_SCOPES,
      redirectUri: REDIRECT_URI,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      state: flow.state,
      prompt: 'login',
    });
    res.set('Set-Cookie', cookie(LOGIN_COOKIE, sign(cfg.sessionSecret, flow, LOGIN_TTL), { secure, maxAgeSec: LOGIN_TTL / 1000 }));
    log('partner_link_start', { upn: a.user.upn });
    res.redirect(url);
  } catch (e) {
    next(e);
  }
});

app.get('/logout', (req, res) => {
  const s = sessionOf(req);
  if (s) log('logout', { upn: s.user.upn });
  if (s) tokens.forget(s.user.oid); // all'uscita via anche i token Microsoft
  if (s) forgetAdminAccess(s.user.oid);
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

const server = app.listen(cfg.port, () => log('start', { port: cfg.port, baseUrl: cfg.baseUrl, admins: cfg.adminUsers.size, operators: store.operators().length }));

// --- spegnimento (docker stop, deploy) ---
// Una scrittura su un tenant non si taglia a metà: si rifiutano le richieste nuove, si annullano gli aggiornamenti (sono
// letture: si rilanciano) e si aspetta che il resto finisca. Docker aspetta `stop_grace_period` (deploy/docker-compose.yml),
// che deve restare più lungo di DRAIN_MS.
const DRAIN_MS = 75_000;
async function shutdown(signal: string): Promise<void> {
  if (draining) return;
  draining = true;
  const started = Date.now();
  log('stop', { signal, inFlight });
  stopUpdates();
  while (inFlight > 0 && Date.now() - started < DRAIN_MS) await new Promise((r) => setTimeout(r, 100));
  closeConsoles();
  for (const res of listeners.keys()) res.end();
  server.close();
  server.closeAllConnections();
  data.close();
  store.close();
  log('stopped', { ms: Date.now() - started, interrupted: inFlight });
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
