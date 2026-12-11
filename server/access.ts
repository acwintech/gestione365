// Chi può entrare e chi può gestire gli accessi.
// - Amministratori: ADMIN_USERS nel file di configurazione. Fissi, non si tolgono dalla pagina: nessuno
//   può chiudersi fuori.
// - Operatori: nel database, li aggiunge e li toglie un amministratore dalla pagina «Utenti ammessi».
// In più, in Entra, l'app ha l'assegnazione obbligatoria: chi non è assegnato non arriva nemmeno qui.

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Store } from './db.ts';

export type Role = 'admin' | 'operator' | null;

const UPN = /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

/** UPN normalizzato (minuscolo, senza spazi) o null se non è un indirizzo valido. */
export function normalizeUpn(input: string): string | null {
  const upn = input.trim().toLowerCase();
  return upn.length <= 254 && UPN.test(upn) ? upn : null;
}

export function roleOf(upn: string, admins: ReadonlySet<string>, store: Store): Role {
  const u = upn.toLowerCase();
  if (admins.has(u)) return 'admin';
  return store.isOperator(u) ? 'operator' : null;
}

/** Token anti-CSRF dei moduli: legato all'utente della sessione, non si indovina senza la chiave. */
export function csrfToken(secret: string, oid: string): string {
  return createHmac('sha256', secret).update(`csrf:${oid}`).digest('base64url');
}

export function csrfOk(secret: string, oid: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(csrfToken(secret, oid));
  return a.length === b.length && timingSafeEqual(a, b);
}
