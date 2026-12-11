// Invito di un account esterno come ospite (B2B) con il ruolo di Amministratore globale.
// Due scritture su Graph: POST /invitations e POST /roleManagement/directory/roleAssignments.
import { setTimeout as sleep } from 'node:timers/promises';
import { GLOBAL_ADMIN_ROLE, type InviteAdminInput, type InviteAdminResult } from '@core/admins';
import { GraphError, graphFetch, graphGet } from './graph';

/** Errore di un passo dell'invito: il messaggio dice già cosa è andato storto e cosa fare. */
export class InviteError extends Error {}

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
      throw new InviteError(
        `Invito rifiutato: ${e.message}. Di solito l’account collegato (${signedInAs}) non può invitare ospiti, oppure le impostazioni di collaborazione esterna del cliente bloccano gli inviti o il dominio di ${input.email}.`,
      );
    if (e instanceof GraphError) throw new InviteError(`Invito non riuscito: ${e.message}`);
    throw e;
  }
  const userId = invite.invitedUser?.id;
  if (!userId) throw new InviteError('Graph ha creato l’invito senza restituire l’utente: riprova tra qualche secondo.');
  const base: Omit<InviteAdminResult, 'alreadyAdmin'> = {
    userId,
    upn: invite.invitedUser?.userPrincipalName ?? null,
    status: invite.status,
    redeemUrl: invite.status === 'Completed' ? null : (invite.inviteRedeemUrl ?? null),
  };

  // il ruolo c'è già (ospite invitato in passato): non si assegna due volte
  const filter = encodeURIComponent(`principalId eq '${userId}' and roleDefinitionId eq '${GLOBAL_ADMIN_ROLE}'`);
  const existing = await graphGet<{ value: unknown[] }>(token, `/roleManagement/directory/roleAssignments?$filter=${filter}`).catch(() => null);
  if (existing?.value.length) return { ...base, alreadyAdmin: true };

  // l'ospite appena creato può non essere ancora visibile alla gestione dei ruoli: si riprova per qualche secondo
  for (let attempt = 1; ; attempt++) {
    try {
      await graphFetch(token, '/roleManagement/directory/roleAssignments', {
        body: { '@odata.type': '#microsoft.graph.unifiedRoleAssignment', principalId: userId, roleDefinitionId: GLOBAL_ADMIN_ROLE, directoryScopeId: '/' },
      });
      return { ...base, alreadyAdmin: false };
    } catch (e) {
      if (!(e instanceof GraphError)) throw e;
      if ((e.status === 400 || e.status === 404) && attempt < 6 && /exist|not found|does not|non esiste/i.test(e.message)) {
        await sleep(4000);
        continue;
      }
      if (e.status === 409) return { ...base, alreadyAdmin: true };
      const why =
        e.status === 403
          ? `l’account collegato (${signedInAs}) deve essere Amministratore globale o Amministratore dei ruoli con privilegi`
          : e.message;
      throw new InviteError(`Ospite invitato, ma il ruolo di Amministratore globale non è stato assegnato: ${why}. Si può assegnare a mano da Entra › Ruoli e amministratori.`);
    }
  }
}
