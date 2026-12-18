// Graph dal lato partner (tenant CSP, account partner): relazioni GDAP con i clienti e ruoli ai gruppi.
// Permesso delegato DelegatedAdminRelationship.ReadWrite.All, chiesto solo nel tenant CSP (vedi PIANO.md); l'utente
// deve avere il ruolo Admin Agent in Partner Center per creare relazioni.
// Niente Electron: lo usa anche il portale.
import { graphAll, graphFetch, graphGet, GraphError } from './graph';
import { relationshipBody, relationshipName, toRelationship, GDAP_GROUP, GDAP_ROLES, type GdapMember, type GdapRelationship, type RawRelationship } from '@core/gdap';

/** Permessi espliciti del token partner: niente `.default`, così non serve aggiungerli alla registrazione dell'app. */
export const PARTNER_SCOPES = ['https://graph.microsoft.com/DelegatedAdminRelationship.ReadWrite.All', 'https://graph.microsoft.com/Directory.Read.All'];

const BASE = '/tenantRelationships/delegatedAdminRelationships';

/** Errori di Graph spiegati per chi usa l'app (i più probabili con GDAP). */
function explain(e: unknown, what: string): Error {
  if (!(e instanceof GraphError)) return e as Error;
  if (e.status === 403)
    return new Error(`${what}: Microsoft lo nega. Serve il ruolo Admin Agent in Partner Center e il permesso DelegatedAdminRelationship.ReadWrite.All consentito nel tenant CSP (${e.message})`);
  return new Error(`${what}: ${e.message}`);
}

export async function listRelationships(token: string, signal?: AbortSignal, now = Date.now()): Promise<GdapRelationship[]> {
  try {
    const raw = await graphAll<RawRelationship>(token, BASE, signal);
    return raw.map((r) => toRelationship(r, now)).sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  } catch (e) {
    throw explain(e, 'Lettura delle relazioni GDAP');
  }
}

export async function getRelationship(token: string, id: string, signal?: AbortSignal): Promise<GdapRelationship> {
  try {
    return toRelationship(await graphGet<RawRelationship>(token, `${BASE}/${encodeURIComponent(id)}`, signal));
  } catch (e) {
    throw explain(e, 'Lettura della relazione GDAP');
  }
}

/**
 * Crea la relazione con il modello di ruoli e la blocca per l'approvazione: da qui il cliente la può accettare.
 * `existing` sono i nomi già usati (unici fra tutte le relazioni del partner). Per un cliente già noto si passa il
 * suo tenant: solo quel tenant potrà accettarla.
 */
export async function requestRelationship(token: string, clientName: string, existing: readonly string[], customerTenantId?: string): Promise<GdapRelationship> {
  const name = relationshipName(clientName, existing);
  let created: RawRelationship;
  try {
    created = (await (await graphFetch(token, BASE, { body: relationshipBody(name, customerTenantId) })).json()) as RawRelationship;
  } catch (e) {
    throw explain(e, `Creazione della relazione «${name}»`);
  }
  try {
    await graphFetch(token, `${BASE}/${encodeURIComponent(created.id)}/requests`, { body: { action: 'lockForApproval' } });
  } catch (e) {
    // la relazione esiste già in Partner Center: chi chiama ne salva l'id, e la richiesta si riprova sullo stesso cliente
    throw Object.assign(explain(e, `Relazione «${name}» creata ma non ancora pronta per il cliente: riprova con «Richiedi relazione GDAP» sullo stesso cliente`), { relationshipId: created.id });
  }
  return toRelationship({ ...created, status: 'approvalPending' });
}

/** Rifà il blocco per l'approvazione di una relazione rimasta in bozza. */
export async function lockRelationship(token: string, id: string): Promise<void> {
  try {
    await graphFetch(token, `${BASE}/${encodeURIComponent(id)}/requests`, { body: { action: 'lockForApproval' } });
  } catch (e) {
    throw explain(e, 'Blocco della relazione per l’approvazione');
  }
}

export interface PartnerGroup {
  id: string;
  name: string;
}

/** Il gruppo di sicurezza degli operatori nel tenant CSP (GDAP-Gestione365). */
export async function findGdapGroup(token: string, name = GDAP_GROUP): Promise<PartnerGroup | null> {
  const r = await graphGet<{ value: { id: string; displayName: string; securityEnabled: boolean }[] }>(
    token,
    `/groups?$filter=displayName eq '${name.replace(/'/g, "''")}'&$select=id,displayName,securityEnabled`,
  );
  const g = r.value.find((x) => x.securityEnabled);
  return g ? { id: g.id, name: g.displayName } : null;
}

/** Membri diretti del gruppo GDAP nel tenant CSP (Directory.Read.All, già nel consenso partner). */
export async function groupMembers(token: string, groupId: string): Promise<GdapMember[]> {
  type Raw = { '@odata.type'?: string; id: string; displayName?: string; userPrincipalName?: string; accountEnabled?: boolean; userType?: string };
  const raw = await graphAll<Raw>(token, `/groups/${encodeURIComponent(groupId)}/members?$select=id,displayName,userPrincipalName,accountEnabled,userType&$top=100`);
  return raw
    .map((m) => {
      const group = m['@odata.type'] === '#microsoft.graph.group';
      return { id: m.id, name: m.displayName ?? m.userPrincipalName ?? m.id, upn: m.userPrincipalName ?? '', enabled: group || m.accountEnabled !== false, guest: m.userType === 'Guest', group };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'it'));
}

interface RawAssignment {
  id: string;
  status: string;
  accessContainer?: { accessContainerId?: string };
  accessDetails?: { unifiedRoles?: { roleDefinitionId: string }[] };
}

export type AssignmentState = 'assente' | 'in-corso' | 'attiva' | 'errore';

/** A che punto è il gruppo sulla relazione: senza assegnazione attiva nessuno entra nel cliente. */
export async function groupAssignment(token: string, relationshipId: string, groupId: string): Promise<AssignmentState> {
  const list = await graphAll<RawAssignment>(token, `${BASE}/${encodeURIComponent(relationshipId)}/accessAssignments`);
  const a = list.find((x) => x.accessContainer?.accessContainerId?.toLowerCase() === groupId.toLowerCase() && !/delet/i.test(x.status));
  if (!a) return 'assente';
  if (a.status === 'active') return 'attiva';
  if (a.status === 'error') return 'errore';
  return 'in-corso';
}

/** Dà al gruppo tutti i ruoli della relazione (quelli del modello che la relazione ha davvero). */
export async function assignGroup(token: string, rel: GdapRelationship, groupId: string): Promise<void> {
  const roles = rel.roles.filter((id) => GDAP_ROLES.some((r) => r.id === id));
  if (!roles.length) throw new Error(`La relazione «${rel.name}» non ha nessuno dei ruoli del modello`);
  try {
    await graphFetch(token, `${BASE}/${encodeURIComponent(rel.id)}/accessAssignments`, {
      body: { accessContainer: { accessContainerId: groupId, accessContainerType: 'securityGroup' }, accessDetails: { unifiedRoles: roles.map((roleDefinitionId) => ({ roleDefinitionId })) } },
    });
  } catch (e) {
    throw explain(e, `Assegnazione del gruppo alla relazione «${rel.name}»`);
  }
}
