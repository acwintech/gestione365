// La stessa interfaccia dell'app Mac, compilata per il portale web (vite.portal.config.ts, VITE_PORTAL=1).
// Qui solo ciò che nel browser cambia: utente entrato, uscita, chiamate al server, dimensione del testo con lo zoom CSS.
// L'interfaccia `Api` servita dal server è in portal-api.ts.

import { useEffect, useState } from 'react';

export const isPortal = import.meta.env.VITE_PORTAL === '1';

if (isPortal) document.documentElement.classList.add('web-portal');

export interface PortalUser {
  upn: string;
  name: string;
  role: 'admin' | 'operator';
  expiresAt: string;
  /** token anti-CSRF da rimandare nelle scritture */
  csrf: string;
}

export interface Operator {
  upn: string;
  addedBy: string;
  addedAt: string;
  lastLogin: string | null;
}

export interface UsersView {
  admins: string[];
  operators: Operator[];
  log: { at: string; who: string; action: string; detail: string }[];
}

let me: Promise<PortalUser | null> | null = null;

/** Chi è entrato. Sessione scaduta o tolta: si torna alla pagina di accesso. */
export function fetchMe(): Promise<PortalUser | null> {
  me ??= fetch('/api/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    .then(async (r) => {
      if (r.status === 401 || r.status === 403) {
        window.location.href = '/';
        return null;
      }
      return r.ok ? ((await r.json()) as PortalUser) : null;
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
      window.location.href = '/';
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
  add: (upn: string) => call<UsersView>('POST', '/api/utenti', { upn }),
  remove: (upn: string) => call<UsersView>('DELETE', `/api/utenti/${encodeURIComponent(upn)}`),
};

export function usePortalUser(): PortalUser | null {
  const [user, setUser] = useState<PortalUser | null>(null);
  useEffect(() => {
    void fetchMe().then(setUser);
  }, []);
  return user;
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
