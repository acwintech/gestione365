// Caselle degli utenti, comuni all'app Mac (ipc.ts) e al portale (server/handlers.ts): casella nuova con le licenze,
// utente che se ne va (casella condivisa o cancellazione). Controlli, registro e passaggi stanno qui; chi chiama dà
// il token Graph con i permessi di scrittura e, per la casella condivisa, il modo di lanciare lo script Exchange.
// Niente Electron: lo usa anche il portale.
import { SHARED_FREE_LIMIT_BYTES, validAlias, type CreateSharedInput, type CreateSharedResult, type CreateUserInput, type CreateUserResult, type RemoveUserInput, type RemoveUserResult } from '@core/admins';
import { REUSE_EXO_MS, type PendingChange } from '@core/pending';
import type { TenantSnapshot } from '@core/raw';
import type { Store } from './db';
import { loggedWrite } from './gdap-flow';
import { adminRolesOf, blockSignIn, createUser, deleteUser, disableAndUnlicense, tenantCountry } from './graph-admin';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type NewChange = Pick<PendingChange, 'userId' | 'label' | 'action'>;
/** Le modifiche appena fatte, da mostrare prima che Microsoft le faccia vedere (core/pending.ts). */
export const createdChange = (input: CreateUserInput, r: CreateUserResult): NewChange => ({
  userId: r.userId,
  label: `utente nuovo ${r.upn}`,
  action: { kind: 'user', name: String(input.displayName ?? '').trim(), upn: r.upn, skuIds: r.licenseError ? [] : cleanCreateUser(input).skuIds },
});
export const removedChange = (input: RemoveUserInput, r: RemoveUserResult): NewChange => ({
  userId: input.userId,
  label: r.mode === 'cancella' ? `${input.upn} cancellato` : `casella di ${input.upn} condivisa`,
  action: r.mode === 'cancella' ? { kind: 'deleted' } : { kind: 'shared', keepLicenses: !!r.keptBecause },
});

/** Impostazioni di Exchange e DNS dell'ultimo aggiornamento, se abbastanza recenti da non rileggerle per una conferma. */
export function recentExo(store: Store, clientId: string): Pick<TenantSnapshot, 'exo' | 'dns'> | null {
  const last = store.latestSnapshot<TenantSnapshot>(clientId, 'tenant')?.data;
  return last?.exo && Date.now() - Date.parse(last.takenAt) < REUSE_EXO_MS ? last : null;
}

/** Quello che restituisce pwsh/shared-mailbox.ps1. */
export interface SharedMailboxRaw {
  wasShared: boolean;
  sizeBytes: number | null;
  archive: boolean;
}

/** Dati della casella nuova ripuliti; un errore che dice cosa correggere. */
export function cleanCreateUser(input: CreateUserInput): CreateUserInput {
  const alias = String(input?.alias ?? '').trim();
  const domain = String(input?.domain ?? '').trim().toLowerCase();
  const displayName = String(input?.displayName ?? '').trim();
  if (!displayName) throw new Error('Manca il nome visualizzato');
  if (!validAlias(alias)) throw new Error('Nome utente non valido: lettere, cifre, punto, trattino e trattino basso');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new Error('Dominio non valido');
  const skuIds = [...new Set((Array.isArray(input?.skuIds) ? input.skuIds : []).filter((x) => typeof x === 'string' && GUID.test(x)))];
  const names = input?.names && typeof input.names === 'object' ? input.names : {};
  return { alias, domain, displayName, skuIds, names };
}

/** Quello che restituisce pwsh/new-shared-mailbox.ps1. */
export interface NewSharedRaw {
  upn: string;
  address: string;
  userId: string;
  granted: string[];
  failed: string[];
}

/** Variabili d'ambiente per lo script della casella condivisa (i dati già ripuliti). */
export function sharedEnv(input: CreateSharedInput): Record<string, string> {
  return {
    SHARED_NAME: input.displayName,
    SHARED_ALIAS: input.alias,
    SHARED_ADDRESS: `${input.alias}@${input.domain}`,
    SHARED_MEMBERS: input.members.join(','),
  };
}

export function cleanCreateShared(raw: CreateSharedInput): CreateSharedInput {
  const { displayName, alias, domain } = cleanCreateUser({ ...raw, skuIds: [] });
  const members = [...new Set((Array.isArray(raw?.members) ? raw.members : []).map((m) => String(m).trim().toLowerCase()).filter((m) => /^[^@\s,]+@[^@\s,]+$/.test(m)))].slice(0, 50);
  return { displayName, alias, domain, members };
}

/**
 * Casella condivisa nuova, nel registro del cliente: Exchange la crea e dà l'accesso a chi la usa (`run` lancia lo
 * script con le variabili di sharedEnv), poi Graph blocca l'accesso diretto al suo account.
 */
export async function sharedCreate(
  store: Store,
  clientId: string,
  token: string,
  raw: CreateSharedInput,
  run: (env: Record<string, string>) => Promise<NewSharedRaw>,
  by?: string,
): Promise<CreateSharedResult> {
  const input = cleanCreateShared(raw);
  const address = `${input.alias}@${input.domain}`;
  return loggedWrite(
    store,
    clientId,
    `Exchange: crea la casella condivisa ${address} (${input.displayName})${input.members.length ? `, accesso a ${input.members.join(', ')}` : ''}${by ? ` · ${by}` : ''}`,
    ['New-Mailbox -Shared', ...(input.members.length ? ['Add-MailboxPermission FullAccess', 'Add-RecipientPermission SendAs'] : []), 'PATCH /users/{id} accountEnabled=false'],
    async () => {
      const r = await run(sharedEnv(input));
      const signInBlocked = GUID.test(r.userId) ? await blockSignIn(token, r.userId) : false;
      return { address: r.address || address, granted: r.granted ?? [], failed: r.failed ?? [], signInBlocked };
    },
    (r) =>
      [`Casella condivisa ${r.address} creata`, r.granted.length ? `accesso a ${r.granted.join(', ')}` : null, r.failed.length ? `accesso NON dato: ${r.failed.join('; ')}` : null, r.signInBlocked ? null : 'accesso diretto non ancora bloccato']
        .filter(Boolean)
        .join(', '),
  );
}

/** Casella nuova, nel registro del cliente. La password torna a chi chiama e basta: mai nel registro. */
export async function userCreate(store: Store, clientId: string, token: string, raw: CreateUserInput, signedInAs: string, by?: string): Promise<CreateUserResult> {
  const input = cleanCreateUser(raw);
  const country = await tenantCountry(token);
  const lic = input.skuIds.map((x) => input.names?.[x] ?? x).join(', ');
  return loggedWrite(
    store,
    clientId,
    `Graph: crea l’utente ${input.alias}@${input.domain} (${input.displayName})${lic ? `, licenze ${lic}` : ', senza licenza'}${by ? ` · ${by}` : ''}`,
    ['POST /users', ...(input.skuIds.length ? ['POST /users/{id}/assignLicense'] : [])],
    () => createUser(token, input, country, signedInAs),
    (r) => (r.licenseError ? `Utente ${r.upn} creato, licenze NON assegnate: ${r.licenseError}` : `Utente ${r.upn} creato${lic ? ', licenze assegnate' : ''}`),
  );
}

/**
 * Utente che se ne va. Un amministratore non si toglie da qui (si tolgono prima i ruoli). Casella condivisa: Exchange
 * la trasforma, poi accesso bloccato e licenze tolte, salvo archivio attivo o casella oltre 50 GB (allora la licenza
 * serve ancora e resta). Cancellazione: utente e casella nel cestino di Microsoft per 30 giorni.
 */
export async function userRemove(
  store: Store,
  clientId: string,
  token: string,
  raw: RemoveUserInput,
  signedInAs: string,
  toShared: (upn: string) => Promise<SharedMailboxRaw>,
  by?: string,
): Promise<RemoveUserResult> {
  const userId = String(raw?.userId ?? '');
  const upn = String(raw?.upn ?? '').trim();
  const mode = raw?.mode;
  if (!GUID.test(userId)) throw new Error('Utente non valido');
  if (!upn.includes('@')) throw new Error('Indirizzo dell’utente non valido');
  if (mode !== 'condivisa' && mode !== 'cancella') throw new Error('Scegli se rendere condivisa la casella o cancellare l’utente');
  const roles = await adminRolesOf(token, userId);
  if (roles.length) throw new Error(`${upn} è un amministratore (${roles.join(', ')}): togli prima i ruoli in Entra, poi riprova`);
  const tail = by ? ` · ${by}` : '';
  if (mode === 'cancella')
    return loggedWrite(
      store,
      clientId,
      `Graph: cancella l’utente ${upn} (cestino di Microsoft per 30 giorni)${tail}`,
      [`DELETE /users/${userId}`],
      async () => (await deleteUser(token, userId, signedInAs), { mode, licensesRemoved: 0, keptBecause: null }),
      () => 'Utente cancellato, recuperabile per 30 giorni da Entra › Utenti eliminati',
    );
  return loggedWrite(
    store,
    clientId,
    `Exchange + Graph: casella di ${upn} condivisa, accesso bloccato, licenze tolte${tail}`,
    ['Set-Mailbox -Type Shared', `PATCH /users/${userId} (accountEnabled false)`, `POST /users/${userId}/assignLicense (toglie)`],
    async (): Promise<RemoveUserResult> => {
      const ex = await toShared(upn);
      const big = (ex.sizeBytes ?? 0) > SHARED_FREE_LIMIT_BYTES;
      const keptBecause = ex.archive ? 'la casella ha l’archivio attivo' : big ? 'la casella supera i 50 GB' : null;
      const lic = await disableAndUnlicense(token, userId, !keptBecause);
      return { mode, licensesRemoved: lic.removed.length, keptBecause };
    },
    (r) => (r.keptBecause ? `Casella condivisa, accesso bloccato; licenze lasciate perché ${r.keptBecause}` : `Casella condivisa, accesso bloccato, ${r.licensesRemoved} licenze tolte`),
  );
}
