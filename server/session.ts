// Cookie firmati (HMAC-SHA256): il contenuto è leggibile ma non modificabile, e scade da solo.
// Due cookie: `g365_login` vive i pochi minuti del giro su Microsoft (state, nonce, verifier PKCE),
// `g365_session` è l'utente entrato.

import { createHmac, timingSafeEqual } from 'node:crypto';

export interface LoginFlow {
  state: string;
  nonce: string;
  verifier: string;
  /** Consenso amministratore (/consenso): al ritorno non c'è un codice da riscattare. */
  consent?: boolean;
  /** Tenant del consenso, se non è quello WinTech (un cliente GDAP, consenso dato dall'account di servizio). */
  tenant?: string;
  /** Consenso partner (/partner/consenso): il permesso per le relazioni GDAP nel tenant CSP. */
  partnerConsent?: boolean;
  /** Collegamento dell'account di servizio (/partner/collega): il codice si riscatta per lui, non per una sessione. */
  partner?: boolean;
  /** Accesso temporaneo con un amministratore di questo cliente (/accesso-cliente): il token serve solo a creare un account. */
  adminFor?: string;
  /** Pagina dell'interfaccia a cui tornare dopo l'accesso (paths.ts). */
  next?: string;
}

export interface SessionUser {
  oid: string;
  tid: string;
  upn: string;
  name: string;
}

const b64 = (s: string | Buffer): string => Buffer.from(s).toString('base64url');

function mac(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

/** `payload.firma`, con la scadenza (ms) dentro il payload. */
export function sign<T>(secret: string, value: T, ttlMs: number, now = Date.now()): string {
  const payload = b64(JSON.stringify({ v: value, exp: now + ttlMs }));
  return `${payload}.${mac(secret, payload)}`;
}

/** Il valore se firma e scadenza sono buone, altrimenti null. */
export function verify<T>(secret: string, token: string | undefined, now = Date.now()): T | null {
  if (!token) return null;
  const dot = token.indexOf('.');
  if (dot < 1) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(mac(secret, payload));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const { v, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { v: T; exp: number };
    return typeof exp === 'number' && exp > now ? v : null;
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    try {
      out[name] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      // cookie malformato: ignorato
    }
  }
  return out;
}

export interface CookieOptions {
  secure: boolean;
  maxAgeSec: number;
}

export function cookie(name: string, value: string, { secure, maxAgeSec }: CookieOptions): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    secure ? 'Secure' : '',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ]
    .filter(Boolean)
    .join('; ');
}
