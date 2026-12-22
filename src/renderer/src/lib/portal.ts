// La stessa interfaccia dell'app Mac, compilata per il portale web (vite.portal.config.ts, VITE_PORTAL=1).
// Qui solo ciò che nel browser cambia: utente entrato, uscita, chiamate al server, dimensione del testo con lo zoom CSS.
// L'interfaccia `Api` servita dal server è in portal-api.ts.

import { useEffect, useState } from 'react';
import { ZOOM_CHANGED } from './room';

export const isPortal = import.meta.env.VITE_PORTAL === '1';

if (isPortal) document.documentElement.classList.add('web-portal');

/** Ruoli degli utenti del portale (server/access.ts), dal più basso al più alto. */
export type PortalRole = 'reader' | 'operator' | 'admin';
export const PORTAL_ROLES: readonly PortalRole[] = ['reader', 'operator', 'admin'];
export const ROLE_LABEL: Record<PortalRole, string> = { reader: 'sola lettura', operator: 'operatore', admin: 'amministratore' };
export const ROLE_HINT: Record<PortalRole, string> = {
  reader: 'vede tutto e lancia gli aggiornamenti',
  operator: 'in più aggiunge e collega clienti (GDAP), dà i consensi, accetta segnalazioni, cambia soglie e prezzi',
  admin: 'in più la pagina Amministrazione (utenti e ruoli, account partner, registro); rimuove clienti e utenti',
};
/** `role` basta per `need`? Solo per mostrare o nascondere: il controllo vero lo fa il server. */
export const canDo = (role: PortalRole | undefined, need: PortalRole) => !!role && PORTAL_ROLES.indexOf(role) >= PORTAL_ROLES.indexOf(need);

export interface PortalUser {
  upn: string;
  name: string;
  role: PortalRole;
  expiresAt: string;
  /** token anti-CSRF da rimandare nelle scritture */
  csrf: string;
}

export interface Operator {
  upn: string;
  role: PortalRole;
  addedBy: string;
  addedAt: string;
  lastLogin: string | null;
}

export interface PortalLogEntry {
  at: string;
  who: string;
  action: string;
  detail: string;
}

export interface UsersView {
  admins: string[];
  operators: Operator[];
  /** le ultime LOG_PAGE voci del registro; le altre con portalUsers.log */
  log: PortalLogEntry[];
}

/** Voci del registro per pagina: lo stesso numero è in server/index.ts. */
export const LOG_PAGE = 200;

/** La pagina Amministrazione del portale: la aprono la voce nella barra laterale e lo scudo in basso. */
export const OPEN_ADMIN = 'g365:open-admin';

let me: Promise<PortalUser | null> | null = null;
/** Lo stesso, quando la risposta è arrivata: chi compare dopo non parte da «non so chi sei» (i bottoni lampeggerebbero). */
let known: PortalUser | null = null;
/** Ricarica la pagina dov'è: senza sessione il server mostra l'accesso, e dopo riporta qui. */
const backToLogin = () => window.location.reload();

/** Chi è entrato. Sessione scaduta o tolta: si torna alla pagina di accesso. */
export function fetchMe(): Promise<PortalUser | null> {
  me ??= fetch('/api/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    .then(async (r) => {
      if (r.status === 401 || r.status === 403) {
        backToLogin();
        return null;
      }
      return r.ok ? (known = (await r.json()) as PortalUser) : null;
    })
    .catch(() => null);
  return me;
}

/** Chiamata alle API del portale: sessione scaduta → pagina di accesso; errore → messaggio in italiano. */
async function call<T>(method: 'GET' | 'POST' | 'DELETE', url: string, body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const user = method === 'GET' ? null : await fetchMe();
    const r = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(user ? { 'X-CSRF-Token': user.csrf } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401) {
      backToLogin();
      return { ok: false, error: 'Sessione scaduta' };
    }
    const json = (await r.json().catch(() => ({}))) as T & { error?: string };
    return r.ok ? { ok: true, data: json } : { ok: false, error: json.error ?? `Errore ${r.status}` };
  } catch {
    return { ok: false, error: 'Portale non raggiungibile: controlla la connessione' };
  }
}

/** Una funzione dell'interfaccia `Api` sul server (server/handlers.ts): stessa forma Result<T> dell'IPC dell'app Mac. */
export async function rpc<T>(group: string, method: string, args: unknown[] = []): Promise<{ ok: true; data: T } | { ok: false; error: string; code?: string }> {
  const r = await call<{ ok: true; data: T } | { ok: false; error: string; code?: string }>('POST', `/api/rpc/${group}/${method}`, { args });
  return r.ok ? r.data : r;
}

export const portalUsers = {
  list: () => call<UsersView>('GET', '/api/utenti'),
  add: (upn: string, role: PortalRole) => call<UsersView>('POST', '/api/utenti', { upn, role }),
  setRole: (upn: string, role: PortalRole) => call<UsersView>('POST', `/api/utenti/${encodeURIComponent(upn)}/ruolo`, { role }),
  remove: (upn: string) => call<UsersView>('DELETE', `/api/utenti/${encodeURIComponent(upn)}`),
  /** voci più vecchie del registro, dalla `from`-esima */
  log: (from: number) => call<PortalLogEntry[]>('GET', `/api/registro?da=${from}`),
};

export function usePortalUser(): PortalUser | null {
  const [user, setUser] = useState<PortalUser | null>(known);
  useEffect(() => {
    if (isPortal) void fetchMe().then(setUser);
  }, []);
  return user;
}

/**
 * Il ruolo basta per `need`? Nell'app Mac sempre sì; nel portale secondo l'utente entrato (finché non si sa, no).
 * Serve a nascondere i bottoni che il server rifiuterebbe.
 */
export function useCan(need: PortalRole): boolean {
  const user = usePortalUser();
  return !isPortal || canDo(user?.role, need);
}

/** Nel browser due gradini in più dell'app Mac: sui monitor esterni senza Retina il testo rende più piccolo. */
export const PORTAL_TEXT_SIZES = [1, 1.1, 1.2, 1.35, 1.5] as const;
/** Predefinito del portale: più grande dell'app Mac (1.1), che sui monitor normali risultava piccolo.
 *  Lo stesso valore è in server/public/theme.js per le pagine di accesso. */
export const PORTAL_DEFAULT_TEXT_SIZE = 1.2;

export function applyZoom(factor: number): void {
  // lo zoom sta sul body (vedi .web-portal body in app.css), non sulla radice: Firefox sulla radice lo applica
  // in modo diverso e l'app usciva dalla finestra. Le finestre (createPortal nel body) lo ereditano.
  document.documentElement.style.setProperty('--zoom', String(factor));
  // l'impaginazione guarda lo spazio che resta a questa dimensione (lib/room.ts)
  window.dispatchEvent(new Event(ZOOM_CHANGED));
}

const KEY = 'g365.portal.';
export const stored = {
  get: (k: string): string | null => {
    try {
      return localStorage.getItem(KEY + k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string): void => {
    try {
      localStorage.setItem(KEY + k, v);
    } catch {
      // archiviazione non disponibile: vale solo per questa pagina
    }
  },
};
