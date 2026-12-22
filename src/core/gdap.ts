// GDAP (accesso partner ai clienti): il modello di ruoli unico, il nome delle relazioni, gli stati e cosa manca
// per collegare un cliente. TypeScript puro: le chiamate a Graph sono in main/graph-partner.ts.
// Le decisioni dietro (ruoli, durata, nome, gruppo) sono in PIANO.md, «Prossimi sviluppi: accesso partner (GDAP)».
import { GLOBAL_ADMIN_ROLE } from './admins';

/** Un ruolo del modello: roleTemplateId (uguale in ogni tenant) e nome come lo mostra Partner Center in italiano. */
export interface GdapRole {
  id: string;
  name: string;
  /** Lo usa l'app (letture, Console Exchange, licenze, utenti, consenso): senza, qualcosa non funziona. */
  app: boolean;
}

/**
 * I 10 ruoli di ogni relazione (deciso il 18/12/2026). ID verificati sulla pagina Microsoft dei ruoli predefiniti
 * di Entra. Niente Amministratore globale: impedisce l'estensione automatica.
 */
export const GDAP_ROLES: readonly GdapRole[] = [
  { id: 'f2ef992c-3afb-46b9-b7cf-a126ee74c451', name: 'Lettore globale', app: true },
  { id: '29232cdf-9323-42fd-ade2-1d097af3e4de', name: 'Amministratore di Exchange', app: true },
  { id: '4d6ac14f-3453-41d0-bef9-a3e0c569773a', name: 'Amministratore licenze', app: true },
  { id: 'fe930be7-5e62-47db-91af-98c3a49a38b1', name: 'Amministratore utenti', app: true },
  { id: '158c047a-c907-4556-b7ef-446551a6b5f7', name: 'Amministratore applicazione cloud', app: true },
  { id: 'c4e39bd9-1100-46d3-8c65-fb160da0071f', name: 'Amministratore autenticazione', app: false },
  { id: '69091246-20e8-4a56-aa4d-066075b2a7a8', name: 'Amministratore di Teams', app: false },
  { id: 'f28a1f50-f6e7-4571-818b-6a12f2af6b6c', name: 'Amministratore di SharePoint', app: false },
  { id: '194ae4cb-b126-40b2-bd5b-6091b380977d', name: 'Amministratore della sicurezza', app: false },
  { id: 'f023fd81-a637-4b56-95fd-791ac0226033', name: 'Amministratore del supporto dei servizi', app: false },
];

/** Ruoli che non vanno mai in una relazione del modello (vedi PIANO.md). */
const OTHER_ROLES: Record<string, string> = {
  '62e90394-69f5-4237-9190-012177145e10': 'Amministratore globale',
  'e8611ab8-c189-46e8-94e1-60213ab1f814': 'Amministratore ruoli con privilegi',
};

export const GDAP_DURATION = 'P730D';
export const GDAP_AUTO_EXTEND = 'P180D';
/** Gruppo di sicurezza del tenant CSP che riceve i ruoli di ogni relazione. */
export const GDAP_GROUP = 'GDAP-Gestione365';

/** Un membro del gruppo GDAP: chi può aprire i portali dei clienti per conto loro (e l'account di servizio). */
export interface GdapMember {
  id: string;
  name: string;
  upn: string;
  enabled: boolean;
  guest: boolean;
  /** Un gruppo dentro il gruppo: i suoi membri ereditano i ruoli. */
  group: boolean;
  /** Solo nel portale: l'utente del portale che l'ha indicato come suo account partner. */
  portalUser?: string | null;
}

/**
 * L'account partner di chi usa l'interfaccia: con quello, nel browser, si aprono i portali Microsoft dei clienti GDAP.
 * Nel portale ognuno indica il suo (se ce l'ha) e il server controlla che stia nel gruppo; nell'app Mac è quello
 * collegato nelle Impostazioni.
 */
export interface MyPartnerAccount {
  upn: string | null;
  /** true = sta nel gruppo GDAP e può aprire i portali dei clienti. */
  ok: boolean;
  /** Perché non va (non nel gruppo, ospite, disattivato…). */
  problem: string | null;
}

/** Messaggio per chi prova ad aprire un portale di un cliente GDAP senza un account partner valido. */
export const NO_PARTNER_ACCOUNT =
  'I portali Microsoft di un cliente GDAP si aprono con un account del tenant partner che sta nel gruppo GDAP. Se ce l’hai, indicalo dall’icona con la chiave in basso a sinistra; altrimenti lavora dal portale, o chiedi l’account a un amministratore.';

/** Perché un membro del gruppo non può usare GDAP (null se può). */
export function memberProblem(m: GdapMember): string | null {
  if (m.guest) return 'ospite: con GDAP Microsoft non accetta account ospiti, serve un utente del tenant partner';
  if (!m.enabled) return 'account disattivato';
  return null;
}
/** Graph: il nome è unico fra tutte le relazioni del partner, al massimo 50 caratteri. */
export const GDAP_NAME_MAX = 50;
const SUFFIX = '-wintech';

export function roleName(id: string): string {
  return GDAP_ROLES.find((r) => r.id === id)?.name ?? OTHER_ROLES[id] ?? id;
}

/**
 * Nome della relazione: `<nomecliente>-wintech`, senza accenti né spazi, accorciato a 50 caratteri; se esiste già
 * (anche fra le relazioni scadute o chiuse) `-2`, `-3`…
 */
export function relationshipName(clientName: string, existing: readonly string[]): string {
  const base =
    clientName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 40) || 'cliente';
  const taken = new Set(existing.map((n) => n.toLowerCase()));
  for (let i = 1; ; i++) {
    const name = `${base}${SUFFIX}${i === 1 ? '' : `-${i}`}`;
    if (!taken.has(name)) return name;
  }
}

/** Link che il cliente apre per accettare (così lo dà Partner Center dal 18/12/2026). */
export function inviteUrl(relationshipId: string): string {
  return `https://admin.cloud.microsoft/AdminPortal/Home#/partners/invitation/granularAdminRelationships/${relationshipId}`;
}

/** Relazione come la restituisce Graph (`/tenantRelationships/delegatedAdminRelationships`), solo i campi usati. */
export interface RawRelationship {
  id: string;
  displayName: string;
  status: string;
  duration?: string;
  autoExtendDuration?: string;
  createdDateTime?: string;
  activatedDateTime?: string | null;
  endDateTime?: string | null;
  customer?: { tenantId?: string | null; displayName?: string | null } | null;
  accessDetails?: { unifiedRoles?: { roleDefinitionId: string }[] } | null;
}

export type GdapPhase =
  | 'bozza' //        creata, non ancora bloccata per l'approvazione
  | 'in-attesa' //    il cliente non ha ancora accettato
  | 'attivazione' //  accettata, Microsoft la sta attivando
  | 'attiva'
  | 'in-scadenza'
  | 'chiusa'; //       scaduta, terminata o in chiusura

const PHASES: Record<string, GdapPhase> = {
  created: 'bozza',
  approvalPending: 'in-attesa',
  approved: 'attivazione',
  activating: 'attivazione',
  active: 'attiva',
  expiring: 'in-scadenza',
  expired: 'chiusa',
  terminationRequested: 'chiusa',
  terminating: 'chiusa',
  terminated: 'chiusa',
};

export const PHASE_LABEL: Record<GdapPhase, string> = {
  bozza: 'bozza',
  'in-attesa': 'in attesa del cliente',
  attivazione: 'in attivazione',
  attiva: 'attiva',
  'in-scadenza': 'in scadenza',
  chiusa: 'chiusa',
};

export interface GdapRelationship {
  id: string;
  name: string;
  phase: GdapPhase;
  /** Stato di Graph così com'è, per chi deve capire un caso strano. */
  status: string;
  customerTenantId: string | null;
  customerName: string | null;
  createdAt: string | null;
  endAt: string | null;
  autoExtend: boolean;
  roles: string[];
  /** Ruoli del modello che servono all'app e mancano: con questi il collegamento resta a metà. */
  missingAppRoles: string[];
  /** Ruoli in più rispetto al modello che non dovrebbero esserci (Amministratore globale…). */
  extraRoles: string[];
  /** Il link per il cliente, finché non ha accettato. */
  inviteUrl: string | null;
  /** Giorni alla scadenza (null senza data o se si estende da sola). */
  daysLeft: number | null;
}

/** Una richiesta che nessuno accetta scade da sola dopo 90 giorni (FAQ GDAP); fino ad allora il partner non la può annullare. */
export function requestExpiry(r: Pick<GdapRelationship, 'phase' | 'createdAt'>): string | null {
  return r.phase === 'in-attesa' && r.createdAt ? new Date(Date.parse(r.createdAt) + 90 * 86_400_000).toISOString() : null;
}

export function toRelationship(r: RawRelationship, now = Date.now()): GdapRelationship {
  const phase = PHASES[r.status] ?? 'chiusa';
  const roles = (r.accessDetails?.unifiedRoles ?? []).map((x) => x.roleDefinitionId.toLowerCase());
  const have = new Set(roles);
  // valori ammessi da Graph: P0D / PT0S (niente estensione) o P180D
  const autoExtend = !!r.autoExtendDuration && !/^PT?0[DS]$/i.test(r.autoExtendDuration);
  const end = r.endDateTime ? Date.parse(r.endDateTime) : NaN;
  return {
    id: r.id,
    name: r.displayName,
    phase,
    status: r.status,
    customerTenantId: r.customer?.tenantId?.toLowerCase() || null,
    customerName: r.customer?.displayName || null,
    createdAt: r.createdDateTime ?? null,
    endAt: r.endDateTime ?? null,
    autoExtend,
    roles,
    missingAppRoles: GDAP_ROLES.filter((x) => x.app && !have.has(x.id)).map((x) => x.name),
    extraRoles: roles.filter((id) => !GDAP_ROLES.some((x) => x.id === id)).map(roleName),
    // una bozza il cliente non la può accettare: il link vale solo dopo il blocco per l'approvazione
    // con Amministratore globale dentro (fatta a mano in Partner Center) il link non si propone: non va accettata
    inviteUrl: phase === 'in-attesa' && !have.has(GLOBAL_ADMIN_ROLE) ? inviteUrl(r.id) : null,
    daysLeft: Number.isFinite(end) && !autoExtend ? Math.ceil((end - now) / 86_400_000) : null,
  };
}

/** Corpo di POST /tenantRelationships/delegatedAdminRelationships con il modello. */
export function relationshipBody(name: string, customerTenantId?: string) {
  return {
    displayName: name,
    duration: GDAP_DURATION,
    autoExtendDuration: GDAP_AUTO_EXTEND,
    accessDetails: { unifiedRoles: GDAP_ROLES.map((r) => ({ roleDefinitionId: r.id })) },
    ...(customerTenantId ? { customer: { tenantId: customerTenantId } } : {}),
  };
}

/** Testo da mandare al cliente insieme al link (lo stesso nell'app e nel portale). */
export function inviteText(rel: Pick<GdapRelationship, 'name'>, url: string): string {
  return [
    'Buongiorno,',
    '',
    'per gestire il vostro Microsoft 365 senza usare account e password del vostro tenant, vi chiediamo di approvare',
    `la relazione di amministrazione delegata «${rel.name}» di WinTech. Va aperta e accettata da un Amministratore`,
    'globale del vostro tenant:',
    '',
    url,
    '',
    'La relazione dura due anni e si rinnova da sola; potete vederla o chiuderla in qualsiasi momento',
    'dall’interfaccia di amministrazione di Microsoft 365, in Impostazioni › Partner.',
    '',
    'Grazie,',
    'WinTech',
  ].join('\n');
}

/** Cosa manca a una relazione per lavorare sul cliente, dal punto di vista dell'operatore (null = niente). */
export function relationshipProblem(rel: GdapRelationship): string | null {
  if (rel.phase === 'chiusa') return 'Relazione chiusa: per lavorare sul cliente ne serve una nuova';
  if (rel.phase === 'bozza') return 'Richiesta non finita: il cliente non la può ancora accettare. Sul cliente, ⋯ → «Richiedi relazione GDAP» la completa';
  if (rel.phase !== 'attiva' && rel.phase !== 'in-scadenza') return null;
  if (rel.missingAppRoles.length) return `Mancano ruoli che servono all’app: ${rel.missingAppRoles.join(', ')}. Serve una relazione nuova`;
  if (rel.daysLeft !== null && rel.daysLeft <= 30) return `Scade tra ${Math.max(rel.daysLeft, 0)} giorni e non si rinnova da sola`;
  return null;
}

type GroupRow = Pick<GdapRelationship, 'id' | 'customerTenantId' | 'phase' | 'missingAppRoles' | 'endAt' | 'createdAt'>;

/** Quanto è «buona» una relazione per rappresentare il cliente: prima le attive con i ruoli giusti, ultime le chiuse. */
function groupRank(r: GroupRow): number {
  const active = r.phase === 'attiva' || r.phase === 'in-scadenza';
  if (active && !r.missingAppRoles.length) return 0;
  if (r.phase === 'attivazione') return 1;
  if (r.phase === 'in-attesa') return 2;
  if (r.phase === 'bozza') return 3;
  if (active) return 4;
  return 5;
}

/** Le relazioni di un cliente: quella che lo rappresenta, le altre ancora aperte (da chiudere) e quante sono chiuse. */
export interface RelationGroup<T> {
  main: T;
  /** altre relazioni non chiuse dello stesso tenant: quelle vecchie, da chiudere in Partner Center */
  old: T[];
  closed: T[];
}

/**
 * Una riga per cliente: le relazioni si raggruppano per tenant (quelle in attesa senza tenant restano da sole). Con
 * 100 e più clienti la tabella resta leggibile e la relazione vecchia non sembra un cliente in più.
 */
export function relationGroups<T extends GroupRow>(rows: readonly T[]): RelationGroup<T>[] {
  const byKey = new Map<string, T[]>();
  for (const r of rows) {
    const k = r.customerTenantId ?? `rel:${r.id}`;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  const newer = (a: T, b: T) => Date.parse(b.endAt ?? b.createdAt ?? '') - Date.parse(a.endAt ?? a.createdAt ?? '') || 0;
  return [...byKey.values()].map((list) => {
    const sorted = [...list].sort((a, b) => groupRank(a) - groupRank(b) || newer(a, b));
    const [main, ...rest] = sorted;
    return { main, old: rest.filter((r) => r.phase !== 'chiusa'), closed: rest.filter((r) => r.phase === 'chiusa') };
  });
}

/**
 * Con GDAP non si aggiunge un Amministratore globale: i 10 ruoli del modello non comprendono Amministratore ruoli con
 * privilegi, escluso apposta (si darebbe da solo Amministratore globale). Lo dicono l'app, il portale e il server.
 */
export const GDAP_NO_GLOBAL_ADMIN =
  'Con l’accesso partner (GDAP) non si aggiunge un Amministratore globale: i ruoli della relazione non lo permettono, per scelta. Se serve davvero, lo fa un Amministratore globale del cliente da Entra.';
