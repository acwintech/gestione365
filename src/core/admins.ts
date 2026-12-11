// Amministratori globali del cliente: chi c'è e l'invito di un nostro account come ospite (B2B)
// con il ruolo di Amministratore globale. TypeScript puro: la chiamata a Graph è in main/graph-admin.ts.
import type { RawAdmin } from './raw';

/** roleTemplateId dell'Amministratore globale: uguale in ogni tenant. */
export const GLOBAL_ADMIN_ROLE = '62e90394-69f5-4237-9190-012177145e10';

/** Permessi delegati di Graph che servono all'invito; gli altri dell'app sono in sola lettura. */
export const INVITE_SCOPES = ['User.Invite.All', 'RoleManagement.ReadWrite.Directory'] as const;

export interface InviteAdminInput {
  email: string;
  displayName?: string;
  /** Manda l'email d'invito di Microsoft. Senza, l'invito si accetta al primo accesso al tenant. */
  sendMail: boolean;
}

export interface InviteAdminResult {
  userId: string;
  upn: string | null;
  /** Stato dell'invito: PendingAcceptance finché l'ospite non entra la prima volta, poi Completed. */
  status: string;
  /** Link per accettare l'invito; null se l'ospite l'aveva già accettato. */
  redeemUrl: string | null;
  /** Il ruolo c'era già: non è stato assegnato di nuovo. */
  alreadyAdmin: boolean;
}

/** Indirizzo email accettabile per l'invito (Graph rifiuta comunque quelli con caratteri speciali). */
export function validEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
}

/**
 * L'amministratore è l'account con questo indirizzo: un membro con quell'UPN, oppure l'ospite
 * invitato con quell'email, il cui UPN nel tenant del cliente è nome_dominio#EXT#@….
 */
export function isAccount(a: Pick<RawAdmin, 'upn'>, email: string): boolean {
  const e = email.trim().toLowerCase();
  if (!e) return false;
  const upn = a.upn.toLowerCase();
  return upn === e || upn.startsWith(`${e.replace('@', '_')}#ext#@`);
}

/** Permessi delegati nel token (claim scp); null se il token non si legge come JWT. */
export function tokenScopes(token: string): string[] | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    // atob c'è sia in Node sia nel renderer; i nomi con accenti escono storpiati, scp è ASCII
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { scp?: unknown };
    return typeof json.scp === 'string' ? json.scp.split(' ').filter(Boolean) : null;
  } catch {
    return null;
  }
}

/** I permessi per l'invito che il token non ha; vuoto se ci sono tutti o se il token non si legge. */
export function missingInviteScopes(token: string): string[] {
  const have = tokenScopes(token);
  if (!have) return [];
  const lower = new Set(have.map((s) => s.toLowerCase()));
  // Directory.ReadWrite.All comprende l'invito, non l'assegnazione dei ruoli
  return INVITE_SCOPES.filter((s) => !lower.has(s.toLowerCase()) && !(s === 'User.Invite.All' && lower.has('directory.readwrite.all')));
}
