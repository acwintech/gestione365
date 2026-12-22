// Amministratori globali del cliente: chi c'è e l'invito di un nostro account come ospite (B2B)
// con il ruolo di Amministratore globale. TypeScript puro: la chiamata a Graph è in main/graph-admin.ts.
import type { RawAdmin } from './raw';

/** roleTemplateId dell'Amministratore globale: uguale in ogni tenant. */
export const GLOBAL_ADMIN_ROLE = '62e90394-69f5-4237-9190-012177145e10';

/**
 * Permessi delegati di Graph per le scritture dell'app. Ogni voce è un elenco di alternative:
 * basta averne una. Gli altri permessi dell'app sono in sola lettura.
 */
export const WRITE_SCOPES = {
  invite: [['User.Invite.All', 'User.ReadWrite.All', 'Directory.ReadWrite.All'], ['RoleManagement.ReadWrite.Directory']],
  createAdmin: [['User.ReadWrite.All', 'Directory.ReadWrite.All'], ['RoleManagement.ReadWrite.Directory']],
  licenses: [['LicenseAssignment.ReadWrite.All', 'User.ReadWrite.All', 'Directory.ReadWrite.All']],
  // casella nuova: l'utente e, se scelte, le licenze (User.ReadWrite.All basta per tutte e due)
  createUser: [['User.ReadWrite.All', 'Directory.ReadWrite.All']],
  // utente che se ne va: cancellato, o bloccato e senza licenze dopo la casella condivisa (Exchange a parte)
  removeUser: [['User.ReadWrite.All', 'Directory.ReadWrite.All']],
  // casella condivisa: la crea Exchange; Graph serve a bloccare l'accesso diretto al suo account
  createShared: [['User.ReadWrite.All', 'Directory.ReadWrite.All']],
} as const;
export type WriteKind = keyof typeof WRITE_SCOPES;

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

/**
 * Accesso temporaneo con un amministratore del cliente (portale, clienti GDAP): serve solo a creare l'account interno,
 * sta nella memoria del server e si dimentica dopo l'uso.
 */
export interface AdminAccess {
  upn: string;
  expiresAt: string;
}

/** Com'è andato l'accesso temporaneo: 'ok', o perché non vale. È nell'indirizzo al ritorno da Microsoft. */
export const ADMIN_ACCESS_ERROR = {
  annullato: 'Accesso annullato: non è cambiato nulla',
  tenant: 'Quell’account non è di questo cliente: riprova con un suo amministratore',
  ruolo: 'Quell’account non è Amministratore globale di questo cliente, o il ruolo non è attivo',
  permessi: 'Il consenso di questo cliente non comprende la creazione di amministratori: rifai il consenso, poi riprova',
  errore: 'Accesso non riuscito: il motivo è nel registro del portale',
} as const;
export type AdminAccessOutcome = 'ok' | keyof typeof ADMIN_ACCESS_ERROR;

/** Account interno dedicato, creato nel tenant del cliente (es. supporto.it@cliente.onmicrosoft.com). */
export interface CreateAdminInput {
  /** Parte prima della @. */
  alias: string;
  domain: string;
  displayName: string;
}

export interface CreateAdminResult {
  userId: string;
  upn: string;
  /** Mostrata una volta sola: l'app non la conserva. */
  password: string;
  alreadyAdmin: boolean;
}

/** Casella nuova per un cliente: l'utente con la password generata e le licenze scelte (skuId). */
export interface CreateUserInput {
  displayName: string;
  alias: string;
  domain: string;
  skuIds: string[];
  /** nomi delle licenze, solo per il registro */
  names?: Record<string, string>;
}

/** Casella condivisa nuova: niente licenza (fino a 50 GB) né password; `members` la aprono dalla loro casella. */
export interface CreateSharedInput {
  displayName: string;
  alias: string;
  domain: string;
  /** UPN di chi la usa: accesso completo e «invia come». */
  members: string[];
}

export interface CreateSharedResult {
  address: string;
  /** A chi è stato dato l'accesso, e a chi no (con il motivo). */
  granted: string[];
  failed: string[];
  /** Accesso diretto all'account della casella bloccato (come raccomanda Microsoft). */
  signInBlocked: boolean;
}

export interface CreateUserResult {
  userId: string;
  upn: string;
  /** Mostrata una volta sola: l'app non la conserva. Al primo accesso Microsoft chiede di cambiarla. */
  password: string;
  /** Utente creato ma licenze non assegnate: il motivo (si riprova da «Assegna licenze»). */
  licenseError: string | null;
}

/**
 * Utente che se ne va. `condivisa`: la casella diventa condivisa (posta conservata, nessun accesso), l'utente resta
 * bloccato e senza licenze. `cancella`: utente e casella nel cestino di Microsoft per 30 giorni.
 */
export interface RemoveUserInput {
  userId: string;
  upn: string;
  mode: 'condivisa' | 'cancella';
}

export interface RemoveUserResult {
  mode: 'condivisa' | 'cancella';
  /** licenze tolte (casella condivisa) */
  licensesRemoved: number;
  /** licenze lasciate apposta: archivio attivo o casella oltre 50 GB, che da condivisa la licenza la vogliono ancora */
  keptBecause: string | null;
}

/** Oltre questa dimensione una casella condivisa vuole ancora una licenza (Exchange Online Piano 2). */
export const SHARED_FREE_LIMIT_BYTES = 50 * 1024 ** 3;

/** Licenze da aggiungere e togliere a un utente (skuId). `names` e `upn` servono solo al registro. */
export interface LicenseChange {
  userId: string;
  upn?: string;
  add: string[];
  remove: string[];
  names?: Record<string, string>;
}

/** Indirizzo email accettabile per l'invito (Graph rifiuta comunque quelli con caratteri speciali). */
export function validEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
}

/** Parte locale di un UPN: lettere, cifre e . _ - (non all'inizio o alla fine il punto). */
export function validAlias(s: string): boolean {
  return /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(s.trim()) && s.trim().length <= 64;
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

/** Il contenuto di un JWT; null se non si legge. */
function jwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    // atob c'è sia in Node sia nel renderer; i nomi con accenti escono storpiati, scp e tid sono ASCII
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Permessi delegati nel token (claim scp); null se il token non si legge come JWT. */
export function tokenScopes(token: string): string[] | null {
  const json = jwtPayload(token);
  return json && typeof json.scp === 'string' ? json.scp.split(' ').filter(Boolean) : null;
}

/**
 * Il token è del tenant chiesto? Con un account di un altro tenant (GDAP: partner nel tenant CSP) MSAL può
 * restituire dalla cache il token del tenant di casa invece di quello del cliente: va riconosciuto e richiesto
 * nuovo. Un token che non si legge (non JWT) passa: allora decide Graph.
 */
export function tokenForTenant(token: string, tenantId: string): boolean {
  const tid = jwtPayload(token)?.tid;
  return typeof tid !== 'string' || tid.toLowerCase() === tenantId.toLowerCase();
}

/**
 * I permessi che mancano al token per una scrittura (il primo di ogni gruppo di alternative);
 * vuoto se ci sono o se il token non si legge: allora decide Graph.
 */
export function missingScopes(token: string, kind: WriteKind): string[] {
  const have = tokenScopes(token);
  if (!have) return [];
  const lower = new Set(have.map((s) => s.toLowerCase()));
  return WRITE_SCOPES[kind].filter((alts) => !alts.some((s) => lower.has(s.toLowerCase()))).map((alts) => alts[0]);
}

/**
 * Password robusta per un account nuovo: 20 caratteri, almeno una maiuscola, una minuscola,
 * una cifra e un simbolo, senza caratteri che si confondono (0/O, 1/l/I).
 */
export function generatePassword(length = 20): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!#$%*+-=?@_'];
  const all = sets.join('');
  /** Intero casuale in [0, n), uniforme: si scartano i valori oltre l'ultimo multiplo di n. */
  const rand = (n: number) => {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / n) * n;
    do crypto.getRandomValues(buf);
    while (buf[0] >= limit);
    return buf[0] % n;
  };
  const chars = [...sets.map((x) => x[rand(x.length)]), ...Array.from({ length: Math.max(0, length - sets.length) }, () => all[rand(all.length)])];
  // i quattro obbligatori non restano in testa
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** «Mario Rossi» → «mario.rossi»: senza accenti né spazi, quello che Microsoft accetta come nome utente. */
export function aliasFrom(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
}
