// Scritture su Graph dell'app, tutte avviate da un clic e scritte nel registro della console:
// - un nostro account come ospite (B2B) con il ruolo di Amministratore globale;
// - un account interno dedicato con lo stesso ruolo (l'Admin Center di Microsoft 365 non accetta gli ospiti);
// - assegnazione e rimozione delle licenze di un utente;
// - casella nuova (utente con password generata e licenze) e utente che se ne va (cancellato, o bloccato e senza
//   licenze dopo che Exchange ha reso la sua casella condivisa).
import { setTimeout as sleep } from 'node:timers/promises';
import { GLOBAL_ADMIN_ROLE, generatePassword, type CreateAdminInput, type CreateAdminResult, type CreateUserInput, type CreateUserResult, type InviteAdminInput, type InviteAdminResult } from '@core/admins';
import { GraphError, graphAll, graphFetch, graphGet } from './graph';

/** Errore di un passo: il messaggio dice già cosa è andato storto e cosa fare. */
export class WriteError extends Error {}

interface Invitation {
  status: string;
  inviteRedeemUrl?: string;
  invitedUser?: { id: string; userPrincipalName?: string };
}

export async function inviteGlobalAdmin(token: string, tenantId: string, input: InviteAdminInput, signedInAs: string): Promise<InviteAdminResult> {
  let invite: Invitation;
  try {
    invite = (await (
      await graphFetch(token, '/invitations', {
        body: {
          invitedUserEmailAddress: input.email,
          ...(input.displayName ? { invitedUserDisplayName: input.displayName } : {}),
          inviteRedirectUrl: `https://myapps.microsoft.com/?tenantid=${tenantId}`,
          sendInvitationMessage: input.sendMail,
        },
      })
    ).json()) as Invitation;
  } catch (e) {
    if (e instanceof GraphError && e.status === 403)
      throw new WriteError(
        `Invito rifiutato: ${e.message}. Di solito l’account collegato (${signedInAs}) non può invitare ospiti, oppure le impostazioni di collaborazione esterna del cliente bloccano gli inviti o il dominio di ${input.email}.`,
      );
    if (e instanceof GraphError) throw new WriteError(`Invito non riuscito: ${e.message}`);
    throw e;
  }
  const userId = invite.invitedUser?.id;
  if (!userId) throw new WriteError('Graph ha creato l’invito senza restituire l’utente: riprova tra qualche secondo.');
  const alreadyAdmin = await assignGlobalAdmin(token, userId, signedInAs, 'Ospite invitato');
  return {
    userId,
    upn: invite.invitedUser?.userPrincipalName ?? null,
    status: invite.status,
    redeemUrl: invite.status === 'Completed' ? null : (invite.inviteRedeemUrl ?? null),
    alreadyAdmin,
  };
}

/**
 * Account interno nuovo con password generata (restituita una volta, mai salvata) e ruolo di
 * Amministratore globale. Senza licenza: per amministrare non serve.
 */
export async function createInternalAdmin(token: string, input: CreateAdminInput, usageLocation: string | null, signedInAs: string): Promise<CreateAdminResult> {
  const upn = `${input.alias}@${input.domain}`;
  const password = generatePassword();
  let user: { id: string; userPrincipalName: string };
  try {
    user = (await (
      await graphFetch(token, '/users', {
        body: {
          accountEnabled: true,
          displayName: input.displayName,
          mailNickname: input.alias.replace(/[^A-Za-z0-9._-]/g, ''),
          userPrincipalName: upn,
          ...(usageLocation ? { usageLocation } : {}),
          passwordProfile: { password, forceChangePasswordNextSignIn: false },
        },
      })
    ).json()) as { id: string; userPrincipalName: string };
  } catch (e) {
    if (e instanceof GraphError && /already exists/i.test(e.message)) throw new WriteError(`Esiste già un account ${upn} in questo tenant: scegli un altro nome utente.`);
    if (e instanceof GraphError && e.status === 403) throw new WriteError(`Creazione dell’account rifiutata: l’account collegato (${signedInAs}) deve essere Amministratore globale o Amministratore utenti.`);
    if (e instanceof GraphError) throw new WriteError(`Creazione dell’account non riuscita: ${e.message}`);
    throw e;
  }
  const alreadyAdmin = await assignGlobalAdmin(token, user.id, signedInAs, `Account ${upn} creato`);
  return { userId: user.id, upn: user.userPrincipalName, password, alreadyAdmin };
}

/**
 * Chi ha dato il token è Amministratore globale (attivo) nel suo tenant? Si guarda prima di creare un account: se il
 * ruolo non si può assegnare, resterebbe un utente a metà.
 */
export async function isGlobalAdmin(token: string): Promise<boolean> {
  const all = await graphAll<{ '@odata.type'?: string; roleTemplateId?: string }>(token, '/me/transitiveMemberOf');
  return all.some((m) => m['@odata.type'] === '#microsoft.graph.directoryRole' && m.roleTemplateId?.toLowerCase() === GLOBAL_ADMIN_ROLE);
}

/** Assegna il ruolo; true se c'era già. `done` apre il messaggio d'errore: cosa è riuscito prima. */
async function assignGlobalAdmin(token: string, userId: string, signedInAs: string, done: string): Promise<boolean> {
  const filter = encodeURIComponent(`principalId eq '${userId}' and roleDefinitionId eq '${GLOBAL_ADMIN_ROLE}'`);
  const existing = await graphGet<{ value: unknown[] }>(token, `/roleManagement/directory/roleAssignments?$filter=${filter}`).catch(() => null);
  if (existing?.value.length) return true;

  // l'utente appena creato può non essere ancora visibile alla gestione dei ruoli: si riprova per qualche secondo
  for (let attempt = 1; ; attempt++) {
    try {
      await graphFetch(token, '/roleManagement/directory/roleAssignments', {
        body: { '@odata.type': '#microsoft.graph.unifiedRoleAssignment', principalId: userId, roleDefinitionId: GLOBAL_ADMIN_ROLE, directoryScopeId: '/' },
      });
      return false;
    } catch (e) {
      if (!(e instanceof GraphError)) throw e;
      if ((e.status === 400 || e.status === 404) && attempt < 6 && /exist|not found|does not|non esiste/i.test(e.message)) {
        await sleep(4000);
        continue;
      }
      if (e.status === 409) return true;
      const why = e.status === 403 ? `l’account collegato (${signedInAs}) deve essere Amministratore globale o Amministratore dei ruoli con privilegi` : e.message;
      throw new WriteError(`${done}, ma il ruolo di Amministratore globale non è stato assegnato: ${why}. Si può assegnare a mano da Entra › Ruoli e amministratori.`);
    }
  }
}

/**
 * Aggiunge e toglie licenze a un utente in una sola chiamata. Se l'utente non ha il paese d'uso
 * (obbligatorio per assegnare una licenza) gli si dà quello del tenant e si riprova.
 */
export async function setUserLicenses(token: string, userId: string, add: string[], remove: string[], usageLocation: string | null): Promise<void> {
  const call = () => graphFetch(token, `/users/${userId}/assignLicense`, { body: { addLicenses: add.map((skuId) => ({ skuId, disabledPlans: [] })), removeLicenses: remove } });
  try {
    await call();
  } catch (e) {
    if (!(e instanceof GraphError)) throw e;
    if (/usage location/i.test(e.message) && usageLocation) {
      try {
        await graphFetch(token, `/users/${userId}`, { method: 'PATCH', body: { usageLocation } });
        await call();
        return;
      } catch (e2) {
        if (e2 instanceof GraphError) throw new WriteError(`L’utente non ha il paese d’uso e impostarlo (${usageLocation}) non è riuscito: ${e2.message}`);
        throw e2;
      }
    }
    if (e.status === 403) throw new WriteError(`Modifica delle licenze rifiutata: l’account collegato deve essere Amministratore globale o Amministratore licenze. (${e.message})`);
    if (/inherited|group/i.test(e.message)) throw new WriteError(`Licenza assegnata da un gruppo: si toglie dal gruppo, non dall’utente. (${e.message})`);
    if (/available licenses|not enough licenses/i.test(e.message)) throw new WriteError(`Licenze esaurite per l’abbonamento scelto: ${e.message}`);
    throw new WriteError(`Modifica delle licenze non riuscita: ${e.message}`);
  }
}

/** Paese del tenant (countryLetterCode), per il paese d'uso degli utenti nuovi. */
export async function tenantCountry(token: string): Promise<string | null> {
  const r = await graphGet<{ value: { countryLetterCode?: string | null }[] }>(token, '/organization?$select=countryLetterCode').catch(() => null);
  return r?.value[0]?.countryLetterCode ?? null;
}

/**
 * Casella nuova: utente con password generata (restituita una volta, mai salvata; Microsoft chiede di cambiarla al
 * primo accesso) e le licenze scelte. La casella la crea Exchange da solo, qualche minuto dopo la licenza.
 * Se l'utente nasce ma le licenze no, non si annulla nulla: si dice perché, e si riprova da «Assegna licenze».
 */
export async function createUser(token: string, input: CreateUserInput, usageLocation: string | null, signedInAs: string): Promise<CreateUserResult> {
  const upn = `${input.alias}@${input.domain}`;
  const password = generatePassword();
  let user: { id: string; userPrincipalName: string };
  try {
    user = (await (
      await graphFetch(token, '/users', {
        body: {
          accountEnabled: true,
          displayName: input.displayName,
          mailNickname: input.alias.replace(/[^A-Za-z0-9._-]/g, ''),
          userPrincipalName: upn,
          // senza paese d'uso Microsoft non assegna licenze
          ...(usageLocation ? { usageLocation } : {}),
          passwordProfile: { password, forceChangePasswordNextSignIn: true },
        },
      })
    ).json()) as { id: string; userPrincipalName: string };
  } catch (e) {
    if (e instanceof GraphError && /already exists/i.test(e.message)) throw new WriteError(`Esiste già un account ${upn} in questo tenant: scegli un altro nome utente.`);
    if (e instanceof GraphError && e.status === 403) throw new WriteError(`Creazione dell’utente rifiutata: l’account collegato (${signedInAs}) deve essere Amministratore utenti o Amministratore globale.`);
    if (e instanceof GraphError) throw new WriteError(`Creazione dell’utente non riuscita: ${e.message}`);
    throw e;
  }
  let licenseError: string | null = null;
  if (input.skuIds.length) {
    // l'utente appena creato può non essere ancora visibile all'assegnazione: si riprova per qualche secondo
    for (let attempt = 1; ; attempt++) {
      try {
        await setUserLicenses(token, user.id, input.skuIds, [], usageLocation);
        break;
      } catch (e) {
        if (attempt < 5 && /not found|does not exist|non esiste/i.test((e as Error).message)) {
          await sleep(3000);
          continue;
        }
        licenseError = (e as Error).message;
        break;
      }
    }
  }
  return { userId: user.id, upn: user.userPrincipalName, password, licenseError };
}

/** Ruoli di amministratore dell'utente (nomi): un amministratore non si toglie da qui. */
export async function adminRolesOf(token: string, userId: string): Promise<string[]> {
  const filter = encodeURIComponent(`principalId eq '${userId}'`);
  const r = await graphGet<{ value: { roleDefinition?: { displayName?: string } }[] }>(token, `/roleManagement/directory/roleAssignments?$filter=${filter}&$expand=roleDefinition`);
  return r.value.map((x) => x.roleDefinition?.displayName ?? 'ruolo di amministratore');
}

/** Cancella l'utente: lui e la sua casella restano nel cestino di Microsoft per 30 giorni (Entra › Utenti eliminati). */
export async function deleteUser(token: string, userId: string, signedInAs: string): Promise<void> {
  try {
    await graphFetch(token, `/users/${userId}`, { method: 'DELETE' });
  } catch (e) {
    if (e instanceof GraphError && e.status === 403) throw new WriteError(`Cancellazione rifiutata: l’account collegato (${signedInAs}) deve essere Amministratore utenti o Amministratore globale.`);
    if (e instanceof GraphError && e.status === 404) throw new WriteError('L’utente non c’è più: forse è già stato cancellato. Aggiorna il tenant.');
    if (e instanceof GraphError) throw new WriteError(`Cancellazione non riuscita: ${e.message}`);
    throw e;
  }
}

/**
 * Dopo la casella condivisa: accesso bloccato e tutte le licenze tolte (quelle dirette; quelle di un gruppo restano e
 * si dicono). Restituisce i nomi tecnici delle licenze tolte e quelle rimaste per un gruppo.
 */
export async function disableAndUnlicense(token: string, userId: string, removeLicenses = true): Promise<{ removed: string[]; byGroup: string[] }> {
  try {
    await graphFetch(token, `/users/${userId}`, { method: 'PATCH', body: { accountEnabled: false } });
  } catch (e) {
    if (e instanceof GraphError) throw new WriteError(`Casella condivisa, ma il blocco dell’accesso non è riuscito: ${e.message}. Bloccalo a mano dall’interfaccia di Microsoft.`);
    throw e;
  }
  if (!removeLicenses) return { removed: [], byGroup: [] };
  const u = await graphGet<{ licenseAssignmentStates?: { skuId: string; assignedByGroup: string | null }[] }>(token, `/users/${userId}?$select=licenseAssignmentStates`);
  const states = u.licenseAssignmentStates ?? [];
  const direct = [...new Set(states.filter((s) => !s.assignedByGroup).map((s) => s.skuId))];
  const byGroup = [...new Set(states.filter((s) => s.assignedByGroup).map((s) => s.skuId))];
  if (direct.length) {
    try {
      await setUserLicenses(token, userId, [], direct, null);
    } catch (e) {
      throw new WriteError(`Casella condivisa e accesso bloccato, ma le licenze non sono state tolte: ${(e as Error).message}`);
    }
  }
  return { removed: direct, byGroup };
}

/**
 * Blocca l'accesso diretto all'account di una casella condivisa appena creata da Exchange. L'utente arriva in Entra
 * qualche secondo dopo: si riprova per un po'. false = non ancora riuscito (si blocca a mano, non è grave).
 */
export async function blockSignIn(token: string, userId: string, tries = 6, waitMs = 5000): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      await graphFetch(token, `/users/${userId}`, { method: 'PATCH', body: { accountEnabled: false } });
      return true;
    } catch (e) {
      if (!(e instanceof GraphError) || i === tries - 1) return false;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  return false;
}
