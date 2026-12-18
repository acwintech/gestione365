// Il flusso GDAP comune all'app Mac (ipc.ts) e al portale (server/handlers.ts): relazioni abbinate ai clienti, nuova
// richiesta, collegamento di una relazione accettata. Chi chiama dà il token Graph del tenant CSP (account partner
// nell'app, account di servizio nel portale) e il database; l'accesso al cliente, dopo, lo fa ciascuno a modo suo.
// Niente Electron: lo usa anche il portale.
import type { GdapOverview } from '@shared/types';
import { GDAP_GROUP, inviteText, PHASE_LABEL, relationshipProblem, type GdapRelationship } from '@core/gdap';
import type { ClientRecord, Store } from './db';
import { assignGroup, findGdapGroup, getRelationship, groupAssignment, listRelationships, requestRelationship, type PartnerGroup } from './graph-partner';

/** Una scrittura registrata nella console del cliente, come le altre: prima «interrotta», poi con l'esito. */
export async function loggedWrite<T>(store: Store, clientId: string, command: string, writes: string[], fn: () => Promise<T>, summary: (r: T) => string): Promise<T> {
  const logId = store.logCommand(clientId, { at: new Date().toISOString(), mode: 'edit', command, ok: false, summary: 'interrotto', action: null, writes });
  try {
    const r = await fn();
    store.finishCommand(logId, true, summary(r));
    return r;
  } catch (e) {
    store.finishCommand(logId, false, (e as Error).message.slice(0, 500));
    throw e;
  }
}

/** Il cliente dell'app di una relazione: per id della relazione, poi per tenant. */
export function clientOf(rel: Pick<GdapRelationship, 'id' | 'customerTenantId'>, clients: ClientRecord[]): ClientRecord | undefined {
  return clients.find((x) => x.gdapId === rel.id) ?? (rel.customerTenantId ? clients.find((x) => x.tenantId?.toLowerCase() === rel.customerTenantId) : undefined);
}

/** Tutte le relazioni del partner, ognuna con il suo cliente (se c'è) e il problema; quanti clienti nuovi. */
export async function gdapOverview(token: string, clients: ClientRecord[]): Promise<GdapOverview> {
  const rels = await listRelationships(token);
  const rows = rels.map((r) => {
    const c = clientOf(r, clients);
    return { ...r, clientId: c?.id ?? null, clientName: c?.name ?? null, problem: relationshipProblem(r) };
  });
  // nuovi = da collegare davvero: attive, senza cliente nell'app, con i ruoli che servono all'app
  const fresh = new Set(rows.filter((r) => (r.phase === 'attiva' || r.phase === 'in-scadenza') && !r.clientId && r.customerTenantId && !r.missingAppRoles.length).map((r) => r.customerTenantId));
  return { rows, newClients: fresh.size, readAt: new Date().toISOString() };
}

/**
 * Nuova relazione per un cliente (nuovo: si crea; già nell'app: solo il suo tenant la potrà accettare). Il cliente
 * resta in attesa con l'id della relazione. Restituisce anche il testo della mail con il link.
 */
export async function gdapRequest(token: string, store: Store, input: { name?: string; clientId?: string }, by?: string) {
  const name = String(input?.name ?? '').trim();
  let c = input?.clientId ? store.getClient(input.clientId) : null;
  if (!c && !name) throw new Error('Il nome del cliente è obbligatorio');
  if (c?.gdapId) throw new Error(`«${c.name}» ha già una relazione GDAP: la trovi in «Accesso partner»`);
  const existing = (await listRelationships(token)).map((r) => r.name);
  if (!c) c = store.addClient(name);
  const target = c;
  const rel = await loggedWrite(
    store,
    target.id,
    `Graph (tenant CSP): nuova relazione GDAP per «${target.name}»${target.tenantId ? ` (solo tenant ${target.tenantId})` : ''}, 10 ruoli, 730 giorni, estensione automatica${by ? ` · ${by}` : ''}`,
    ['POST /tenantRelationships/delegatedAdminRelationships', 'POST …/requests (lockForApproval)'],
    () => requestRelationship(token, target.name, existing, target.tenantId),
    (r) => `Relazione «${r.name}» in attesa del cliente`,
  );
  c = store.updateClient(target.id, { gdapId: rel.id });
  return { relationship: rel, client: c, text: inviteText(rel, rel.inviteUrl!) };
}

/**
 * Prepara il collegamento di una relazione: attiva, con i ruoli dell'app, ruoli assegnati al gruppo degli operatori
 * (se mancano li assegna: serve l'Agente amministratore), cliente trovato o creato con tenant e id della relazione.
 * Se Microsoft sta ancora attivando l'assegnazione si ferma con un messaggio: si riprova tra qualche minuto.
 */
export async function gdapPrepareLink(token: string, store: Store, relationshipId: string, group: PartnerGroup | null, by?: string): Promise<{ client: ClientRecord; group: PartnerGroup }> {
  if (typeof relationshipId !== 'string' || !relationshipId) throw new Error('Relazione non valida');
  const rel = await getRelationship(token, relationshipId);
  if (rel.phase !== 'attiva' && rel.phase !== 'in-scadenza')
    throw new Error(`La relazione «${rel.name}» è ${PHASE_LABEL[rel.phase]}: si collega quando il cliente l’ha accettata e Microsoft l’ha attivata`);
  if (!rel.customerTenantId) throw new Error(`La relazione «${rel.name}» non indica il tenant del cliente`);
  if (rel.missingAppRoles.length) throw new Error(relationshipProblem(rel)!);

  const g = group ?? (await findGdapGroup(token));
  if (!g) throw new Error(`Nel tenant CSP manca il gruppo di sicurezza «${GDAP_GROUP}»: crealo in Entra e mettici gli account che lavorano sui clienti`);

  let c = clientOf(rel, store.listClients());
  if (c?.tenantId && c.tenantId.toLowerCase() !== rel.customerTenantId)
    throw new Error(`La relazione «${rel.name}» l’ha accettata il tenant ${rel.customerName ?? rel.customerTenantId}, non quello di «${c.name}»`);
  if (!c) c = store.addClient(rel.customerName ?? rel.name);
  c = store.updateClient(c.id, { gdapId: rel.id, tenantId: rel.customerTenantId });

  const state = await groupAssignment(token, rel.id, g.id);
  if (state === 'assente')
    await loggedWrite(
      store,
      c.id,
      `Graph (tenant CSP): ruoli della relazione «${rel.name}» al gruppo ${g.name}${by ? ` · ${by}` : ''}`,
      ['POST …/accessAssignments'],
      () => assignGroup(token, rel, g.id),
      () => 'Assegnazione creata',
    );
  if (state === 'errore') throw new Error(`L’assegnazione dei ruoli al gruppo ${g.name} su «${rel.name}» è in errore: guardala in Partner Center`);
  if (state !== 'attiva') {
    const msg = `Ruoli assegnati al gruppo ${g.name}: Microsoft li sta attivando, di solito in pochi minuti. Poi «Collega» di nuovo.`;
    store.updateClient(c.id, { lastError: msg });
    throw new Error(msg);
  }
  return { client: c, group: g };
}
