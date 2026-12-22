// Chi può entrare e cosa può fare.
// - Amministratori fissi: ADMIN_USERS nel file di configurazione. Non si tolgono né si declassano dalla pagina Amministrazione:
//   nessuno può chiudersi fuori.
// - Gli altri utenti: nel database, ciascuno con il suo ruolo (sola lettura, operatore, amministratore), dati da un
//   amministratore nella pagina Amministrazione.
// È l'unico controllo: in Entra l'assegnazione obbligatoria è stata tolta (21/12/2026, bloccava GDAP su WinTech).

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Store, UserRole } from './db.ts';

export type Role = UserRole | null;

const RANK: Record<UserRole, number> = { reader: 0, operator: 1, admin: 2 };
export const ROLE_LABEL: Record<UserRole, string> = { reader: 'sola lettura', operator: 'operatore', admin: 'amministratore' };

/** `role` basta per quello che chiede `need`? */
export function allowed(role: UserRole, need: UserRole): boolean {
  return RANK[role] >= RANK[need];
}

/**
 * Il ruolo minimo per le funzioni dell'interfaccia (POST /api/rpc/<gruppo>/<metodo>). Quelle non elencate sono
 * letture, o aggiornamenti dei dati dai tenant: bastano a chiunque sia entrato.
 */
export const RPC_NEEDS: Readonly<Record<string, UserRole>> = {
  'clients.add': 'operator',
  'clients.rename': 'operator',
  'clients.remove': 'admin',
  // collegare può voler dire dare il consenso dell'app nel tenant del cliente (via Partner Center): una scrittura
  'clients.login': 'operator',
  'clients.setThresholds': 'operator',
  // un Amministratore globale nel tenant del cliente: solo gli amministratori del portale
  'clients.inviteAdmin': 'admin',
  // operatori: solo sui clienti GDAP, con l'accesso temporaneo di un amministratore del cliente; sul tenant WinTech, dove si
  // usano i poteri di chi è entrato, resta agli amministratori (handlers.ts)
  'clients.createAdmin': 'operator',
  'clients.adminAccess': 'operator',
  'clients.adminAccessEnd': 'operator',
  'issues.accept': 'operator',
  'issues.unaccept': 'operator',
  'tenant.setPrice': 'operator',
  'tenant.setLicenses': 'operator',
  'tenant.createUser': 'operator',
  'tenant.createShared': 'operator',
  // togliere un utente (cancellarlo o renderne condivisa la casella): solo gli amministratori del portale
  'tenant.removeUser': 'admin',
  'partner.request': 'operator',
  'partner.link': 'operator',
  'partner.disconnect': 'admin',
  'partner.members': 'admin',
  // l'elenco dei clienti da portare su GDAP: lo prepara un amministratore, chi lavora segna chi ha la 2FA
  'onboarding.check': 'admin',
  'onboarding.import': 'admin',
  'onboarding.update': 'operator',
  'onboarding.remove': 'admin',
  // la Console Exchange: guardare stato e registro è di tutti, aprirla e lanciare comandi degli operatori.
  // setMode resta a tutti: l'app lo chiama a ogni cambio di cliente per tornare in sola lettura, e senza «run» non serve
  'console.start': 'operator',
  'console.run': 'operator',
  'console.stop': 'operator',
};

export function rpcNeeds(group: string, method: string): UserRole {
  return RPC_NEEDS[`${group}.${method}`] ?? 'reader';
}

const UPN = /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

/** UPN normalizzato (minuscolo, senza spazi) o null se non è un indirizzo valido. */
export function normalizeUpn(input: string): string | null {
  const upn = input.trim().toLowerCase();
  return upn.length <= 254 && UPN.test(upn) ? upn : null;
}

export function roleOf(upn: string, admins: ReadonlySet<string>, store: Store): Role {
  const u = upn.toLowerCase();
  if (admins.has(u)) return 'admin';
  return store.userRole(u);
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
