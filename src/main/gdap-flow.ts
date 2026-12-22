// Il flusso GDAP comune all'app Mac (ipc.ts) e al portale (server/handlers.ts): relazioni abbinate ai clienti, nuova
// richiesta, collegamento di una relazione accettata. Chi chiama dà il token Graph del tenant CSP (account partner
// nell'app, account di servizio nel portale) e il database; l'accesso al cliente, dopo, lo fa ciascuno a modo suo.
// Niente Electron: lo usa anche il portale.
import type { GdapOverview } from '@shared/types';
import { GDAP_GROUP, inviteText, inviteUrl, PHASE_LABEL, relationshipProblem, type GdapRelationship } from '@core/gdap';
import type { ClientRecord, Store } from './db';
import { GraphError } from './graph';
import { assignGroup, findGdapGroup, getRelationship, groupAssignment, listRelationships, lockRelationship, requestRelationship, type PartnerGroup } from './graph-partner';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

/**
 * Il cliente dell'app di una relazione: per id della relazione, poi per tenant. Una relazione chiusa vale solo per id:
 * quella vecchia di un cliente che ne ha già una nuova non è più sua.
 */
export function clientOf(rel: Pick<GdapRelationship, 'id' | 'customerTenantId' | 'phase'>, clients: ClientRecord[]): ClientRecord | undefined {
  const byId = clients.find((x) => x.gdapId === rel.id);
  if (byId || rel.phase === 'chiusa' || !rel.customerTenantId) return byId;
  return clients.find((x) => x.tenantId?.toLowerCase() === rel.customerTenantId);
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
export async function gdapRequest(token: string, store: Store, input: { name?: string; clientId?: string; tenantId?: string }, by?: string) {
  const name = String(input?.name ?? '').trim();
  // tenant di una relazione da rifare (ruoli che mancano, chiusa): solo quel tenant potrà accettare la nuova
  const tenantId = input?.tenantId === undefined ? undefined : String(input.tenantId).toLowerCase();
  if (tenantId !== undefined && !GUID.test(tenantId)) throw new Error('Tenant non valido');
  let c = input?.clientId ? store.getClient(input.clientId) : tenantId ? (store.listClients().find((x) => x.tenantId?.toLowerCase() === tenantId) ?? null) : null;
  if (!c && !name) throw new Error('Il nome del cliente è obbligatorio');
  const all = await listRelationships(token);
  const current = c?.gdapId ? all.find((r) => r.id === c!.gdapId) : undefined;
  if (c && current) {
    // bozza: la relazione c'è ma il cliente non la può ancora accettare, si ribloccano quella e basta
    if (current.phase === 'bozza') {
      const target = c;
      await loggedWrite(store, c.id, `Graph (tenant CSP): relazione «${current.name}» pronta per il cliente${by ? ` · ${by}` : ''}`, ['POST …/requests (lockForApproval)'], () => lockRelationship(token, current.id), () => 'In attesa del cliente');
      const rel = { ...current, phase: 'in-attesa' as const, inviteUrl: inviteUrl(current.id) };
      return { relationship: rel, client: target, text: inviteText(rel, rel.inviteUrl!) };
    }
    // una nuova solo se quella di prima è chiusa (o non c'è più) o non ha i ruoli dell'app
    if (current.phase !== 'chiusa' && !current.missingAppRoles.length) throw new Error(`«${c.name}» ha già la relazione GDAP «${current.name}» (${PHASE_LABEL[current.phase]}): la trovi in «Accesso partner»`);
  }
  const existing = all.map((r) => r.name);
  const created = !c;
  if (!c) c = store.addClient(name);
  if (tenantId && !c.tenantId) c = store.updateClient(c.id, { tenantId });
  const target = c;
  try {
    const rel = await loggedWrite(
      store,
      target.id,
      `Graph (tenant CSP): nuova relazione GDAP per «${target.name}»${target.tenantId ? ` (solo tenant ${target.tenantId})` : ''}, 10 ruoli, 730 giorni, estensione automatica${by ? ` · ${by}` : ''}`,
      ['POST /tenantRelationships/delegatedAdminRelationships', 'POST …/requests (lockForApproval)'],
      () => requestRelationship(token, target.name, existing, target.tenantId),
      (r) => `Relazione «${r.name}» in attesa del cliente`,
    );
    // un cliente mai collegato aspetta la relazione come uno nuovo: nella scheda la guida GDAP (link, Collega)
    const never = target.status !== 'collegato' && !target.loggedAt && !target.consentAt;
    c = store.updateClient(target.id, { gdapId: rel.id, ...(never ? { status: 'nuovo' as const, lastError: undefined } : {}) });
    return { relationship: rel, client: c, text: inviteText(rel, rel.inviteUrl!) };
  } catch (e) {
    const id = (e as { relationshipId?: string }).relationshipId;
    if (id) store.updateClient(target.id, { gdapId: id }); // creata ma non bloccata: resta sul cliente, si riprova da lì
    else if (created) store.removeClient(target.id); // nessuna relazione: il cliente appena creato non serve
    throw e;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Quanto si aspetta l'attivazione dei ruoli, e ogni quanto si guarda. */
const ROLES_WAIT_MS = 120_000;
const ROLES_POLL_MS = 5_000;

/**
 * Prepara il collegamento di una relazione: attiva, con i ruoli dell'app, ruoli assegnati al gruppo degli operatori
 * (se mancano li assegna: serve l'Agente amministratore), cliente trovato o creato con tenant e id della relazione.
 * I ruoli si danno qui, al primo «Collega»: Microsoft li attiva in un tempo che va da pochi secondi a un paio di minuti,
 * quindi si aspetta invece di fermarsi (prima il primo clic falliva sempre). `activated`: attivati in questo momento.
 */
export async function gdapPrepareLink(token: string, store: Store, relationshipId: string, group: PartnerGroup | null, by?: string): Promise<{ client: ClientRecord; group: PartnerGroup; activated: boolean }> {
  if (typeof relationshipId !== 'string' || !relationshipId) throw new Error('Relazione non valida');
  const rel = await getRelationship(token, relationshipId);
  if (rel.phase !== 'attiva' && rel.phase !== 'in-scadenza')
    throw new Error(`La relazione «${rel.name}» è ${PHASE_LABEL[rel.phase]}: si collega quando il cliente l’ha accettata e Microsoft l’ha attivata`);
  if (!rel.customerTenantId) throw new Error(`La relazione «${rel.name}» non indica il tenant del cliente`);
  if (rel.missingAppRoles.length) throw new Error(relationshipProblem(rel)!);

  const g = group ?? (await findGdapGroup(token));
  if (!g) throw new Error(`Nel tenant CSP manca il gruppo di sicurezza «${GDAP_GROUP}»: crealo in Entra e mettici gli account che lavorano sui clienti`);

  const all = store.listClients();
  let c = clientOf(rel, all);
  if (c?.tenantId && c.tenantId.toLowerCase() !== rel.customerTenantId)
    throw new Error(`La relazione «${rel.name}» l’ha accettata il tenant ${rel.customerName ?? rel.customerTenantId}, non quello di «${c.name}»`);
  // il cliente della richiesta non ha ancora il tenant, ma quel tenant è già un altro cliente: niente doppioni
  const other = all.find((x) => x.id !== c?.id && x.tenantId?.toLowerCase() === rel.customerTenantId);
  if (c && other)
    throw new Error(`Il tenant che ha accettato «${rel.name}» è già il cliente «${other.name}»: rimuovi «${c.name}» (creato con la richiesta) e premi di nuovo «Collega»`);
  if (!c) c = store.addClient(rel.customerName ?? rel.name);
  c = store.updateClient(c.id, { gdapId: rel.id, tenantId: rel.customerTenantId });

  let state = await groupAssignment(token, rel.id, g.id);
  const activated = state !== 'attiva';
  if (state === 'assente')
    await loggedWrite(
      store,
      c.id,
      `Graph (tenant CSP): ruoli della relazione «${rel.name}» al gruppo ${g.name}${by ? ` · ${by}` : ''}`,
      ['POST …/accessAssignments'],
      () => assignGroup(token, rel, g.id),
      () => 'Assegnazione creata',
    );
  if (state === 'assente') state = 'in-corso';
  for (const end = Date.now() + ROLES_WAIT_MS; state !== 'attiva' && state !== 'errore' && Date.now() < end; ) {
    await sleep(ROLES_POLL_MS);
    state = await groupAssignment(token, rel.id, g.id);
  }
  if (state === 'errore') throw new Error(`L’assegnazione dei ruoli al gruppo ${g.name} su «${rel.name}» è in errore: guardala in Partner Center`);
  if (state !== 'attiva') {
    const msg = `Ruoli assegnati al gruppo ${g.name}: Microsoft ci mette più del solito ad attivarli. Riprova «Collega» tra qualche minuto.`;
    store.updateClient(c.id, { lastError: msg });
    throw new Error(msg);
  }
  return { client: c, group: g, activated };
}

/**
 * Il primo accesso al cliente. Con i ruoli appena attivati l'accesso può essere rifiutato ancora per qualche secondo:
 * solo in quel caso si riprova; ogni altro errore esce subito.
 */
export async function firstAccess<T>(activated: boolean, open: () => Promise<T>): Promise<T> {
  for (let left = activated ? 4 : 0; ; left--) {
    try {
      return await open();
    } catch (e) {
      const early = (e instanceof GraphError && e.status === 403) || /non entra nel tenant/.test((e as Error).message);
      if (!early || left <= 0) throw e;
      await sleep(ROLES_POLL_MS * 2);
    }
  }
}
