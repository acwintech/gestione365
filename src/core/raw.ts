// Dati GREZZI raccolti da un aggiornamento: è ciò che si salva nello snapshot.
// Le regole (mailboxes.ts) si applicano ogni volta che si leggono: una regola corretta vale anche
// per gli snapshot vecchi, e lo storico (Fase 5) ha i numeri veri, non le valutazioni.

/** Uscita di pwsh/mailboxes.ps1. Byte già convertiti, date in ISO UTC, età dei tag in giorni. */
export interface ExoRaw {
  pwsh: string;
  module: string;
  culture: string;
  org: { autoExpandingArchive: boolean; autoArchivingThreshold: number | null };
  acceptedDomains: string[];
  tags: RawTag[];
  policies: RawPolicy[];
  mailboxes: RawMailbox[];
  warnings: string[];
}

export interface RawTag {
  name: string;
  /** Name, Identity, Guid, DistinguishedName: i collegamenti delle policy possono usare uno qualsiasi. */
  keys: string[];
  type: string; //    All, Personal, Inbox, ...
  action: string; //  MoveToArchive, DeleteAndAllowRecovery, ...
  days: number | null; // null/0 = mai
  /** false solo se Exchange lo dice esplicitamente. I tag «never» sono salvati con RetentionEnabled=False. */
  enabled: boolean;
}

export interface RawPolicy {
  name: string;
  isDefault: boolean;
  links: string[];
}

export interface RawMailbox {
  id: string; // ExternalDirectoryObjectId (= id dell'utente in Entra/Graph)
  name: string;
  address: string;
  upn: string;
  type: 'UserMailbox' | 'SharedMailbox';
  items: number | null;
  primaryBytes: number | null;
  primaryQuota: number | null; // null = illimitata/non letta
  recovBytes: number | null;
  recovQuota: number | null;
  archive: boolean;
  archiveBytes: number | null; // elementi + eliminati, come lo script
  archiveItems: number | null;
  archiveQuota: number | null;
  autoExpanding: boolean; //       della casella (quello del tenant è in org)
  retentionPolicy: string | null;
  retentionHold: boolean;
  elcDisabled: boolean;
  litigationHold: boolean;
  forwardingSmtp: string | null;
  forwarding: { name: string; smtp: string | null; type: string } | null; // ForwardingAddress risolto
  deliverAndForward: boolean;
  /** PersistedCapabilities, letto solo per le condivise (ripiego se Graph non risponde). */
  capabilities: string[] | null;
  /** Managed Folder Assistant, solo per le caselle con archivio. */
  elc: { lastRun: string | null; archivedLastRun: number | null; error: string | null } | null;
  statsError: string | null;
}

/** Raccolto in TypeScript da Graph. Ogni parte può mancare: Graph non blocca l'aggiornamento. */
export interface GraphRaw {
  users: GraphUser[] | null;
  skus: GraphSku[] | null;
  /** Ultima attività della casella (report di utilizzo D30). */
  usage: { upn: string; lastActivity: string | null }[] | null;
  /** I report mostrano nomi anonimizzati: l'ultima attività non si può abbinare alle caselle. */
  concealed: boolean | null;
  errors: string[];
}

export interface GraphUser {
  id: string;
  upn: string;
  enabled: boolean;
  licenses: { skuId: string; disabledPlans: string[] }[];
}

export interface GraphSku {
  skuId: string;
  part: string; // skuPartNumber
  enabled: number; // prepaidUnits.enabled
  consumed: number;
  plans: { id: string; name: string }[];
}

export interface MailboxSnapshot {
  takenAt: string;
  durationMs: number;
  exo: ExoRaw;
  graph: GraphRaw;
}

// ---------- Fase 4: licenze e impostazioni del tenant ----------
// Uno snapshot «tenant» per aggiornamento: Graph + Exchange (pwsh/tenant.ps1) + DNS.
// Ogni parte può mancare da sola (permesso negato, Exchange non raggiungibile, DNS in errore).

export interface DirUser extends GraphUser {
  name: string;
  guest: boolean;
  created: string | null;
  /** Sincronizzato da Active Directory (onPremisesSyncEnabled). */
  synced: boolean;
  /** Assegnazioni di licenza in errore (licenseAssignmentStates con state=Error). */
  /**
   * Assegnazioni in errore. `active`: stato ActiveWithError, la licenza è assegnata e funziona ma alcuni
   * servizi no; assente o false = Error, la licenza non è assegnata (aggiornamenti vecchi: sempre Error).
   */
  licenseErrors: { skuId: string; error: string; byGroup: boolean; active?: boolean }[];
  /** Licenze che arrivano da un gruppo (non si tolgono dall'utente). Assente negli aggiornamenti vecchi. */
  groupLicenses?: string[];
  /** Ultimo accesso riuscito (signInActivity). Assente = non letto: serve Entra ID P1. */
  lastSignIn?: string | null;
}

export interface DirSku extends GraphSku {
  /** Unità in periodo di tolleranza (abbonamento scaduto, ancora utilizzabili). */
  warning: number;
  suspended: number;
  /** capabilityStatus: Enabled, Warning, Suspended, Deleted, LockedOut */
  status: string;
}

/** Abbonamento commerciale (/directory/subscriptions): più abbonamenti possono dare lo stesso prodotto. */
export interface RawSubscription {
  id: string;
  skuId: string;
  part: string;
  total: number;
  status: string;
  trial: boolean;
  created: string | null;
  /** Prossimo rinnovo o scadenza (nextLifecycleDateTime). */
  next: string | null;
}

export interface RawDomain {
  name: string;
  verified: boolean;
  isDefault: boolean;
  isInitial: boolean;
  /** Usato per la posta (supportedServices contiene Email). */
  email: boolean;
}

export interface RawCaPolicy {
  id: string;
  name: string;
  state: 'enabled' | 'disabled' | 'enabledForReportingButNotEnforced';
  allUsers: boolean;
  includeRoles: string[];
  /** Utenti, gruppi e ruoli esclusi, in totale. */
  exclusions: number;
  allApps: boolean;
  clientAppTypes: string[];
  /** builtInControls: mfa, block, compliantDevice... */
  controls: string[];
  authStrength: string | null;
}

export interface RawAdmin {
  id: string;
  upn: string;
  name: string;
  enabled: boolean;
  synced: boolean;
  /** Ospite: la sua MFA è nel tenant di origine e da qui non si legge. Assente negli aggiornamenti vecchi. */
  guest?: boolean;
  /** Gruppo da cui ha il ruolo (gruppo assegnabile ai ruoli); assente = assegnato direttamente. */
  viaGroup?: string;
}

export interface RawMfaUser {
  id: string;
  upn: string;
  /** Almeno un metodo forte registrato (password ed email non contano). */
  registered: boolean;
  methods: string[];
}

/** Account OneDrive o sito SharePoint dai report di utilizzo. */
export interface RawStorage {
  /** UPN del proprietario o URL del sito (anonimizzati se il tenant nasconde i nomi nei report). */
  owner: string;
  used: number;
  allocated: number | null;
  lastActivity: string | null;
}

/** App di terze parti con permessi delegati (quelle di Microsoft sono escluse alla raccolta). */
export interface RawApp {
  appId: string;
  name: string;
  publisher: string | null;
  verified: boolean;
  /** Permessi concessi per tutta l'organizzazione (consenso amministratore). */
  adminScopes: string[];
  /** Permessi concessi da singoli utenti, e quanti. */
  userScopes: string[];
  users: number;
}

export interface RawCredential {
  appId: string;
  app: string;
  kind: 'secret' | 'certificate';
  name: string | null;
  expires: string;
}

export interface RawServiceIssue {
  id: string;
  title: string;
  service: string;
  /** incident | advisory */
  classification: string;
  status: string;
  started: string | null;
}

export interface TenantGraphRaw {
  org: { name: string; dirSync: boolean; lastDirSync: string | null } | null;
  users: DirUser[] | null;
  /** signInActivity letto. false = negato: il tenant non ha Entra ID P1. */
  signIns: boolean;
  skus: DirSku[] | null;
  subscriptions: RawSubscription[] | null;
  usage: GraphRaw['usage'];
  concealed: boolean | null;
  domains: RawDomain[] | null;
  securityDefaults: boolean | null;
  caPolicies: RawCaPolicy[] | null;
  /** Global Admin (solo utenti). */
  admins: RawAdmin[] | null;
  mfa: RawMfaUser[] | null;
  /** Secure Score giornaliero, dal più recente. */
  secureScores: { date: string; current: number; max: number }[] | null;
  oneDrive: RawStorage[] | null;
  sites: RawStorage[] | null;
  apps: RawApp[] | null;
  credentials: RawCredential[] | null;
  health: RawServiceIssue[] | null;
  /** Parti non lette: `part` è il nome del campo qui sopra. */
  errors: { part: string; message: string }[];
}

/** Uscita di pwsh/tenant.ps1. Ogni campo è null se il suo cmdlet è fallito (motivo in warnings). */
export interface ExoTenantRaw {
  pwsh: string;
  module: string;
  org: { autoExpandingArchive: boolean; autoArchivingThreshold: number | null } | null;
  acceptedDomains: string[];
  /** TransportConfig.SmtpClientAuthenticationDisabled */
  smtpAuthDisabled: boolean | null;
  /** Policy anti-spam in uscita: AutoForwardingMode = Automatic | Off | On */
  outboundSpam: { name: string; isDefault: boolean; autoForwarding: string }[] | null;
  /** AdminAuditLogConfig.UnifiedAuditLogIngestionEnabled */
  unifiedAudit: boolean | null;
  dkim: { domain: string; enabled: boolean; status: string; selector1: string | null; selector2: string | null }[] | null;
  /** Policy di conservazione e caselle a cui sono assegnate. */
  policies: { name: string; isDefault: boolean; mailboxes: number }[] | null;
  warnings: string[];
}

/** Risposta di una ricerca DNS. `error` null = risposta valida, anche vuota (record assente). */
export interface DnsAnswer<T> {
  records: T[];
  error: string | null;
}

export interface DnsRaw {
  domain: string;
  mx: DnsAnswer<{ exchange: string; priority: number }>;
  /** TXT del dominio (per l'SPF). */
  txt: DnsAnswer<string>;
  /** TXT di _dmarc.<dominio> */
  dmarc: DnsAnswer<string>;
  /** Destinazione dei CNAME selector1/selector2._domainkey.<dominio> */
  dkim: { selector1: DnsAnswer<string>; selector2: DnsAnswer<string> };
  /**
   * L'SPF seguito attraverso include e redirect: ricerche DNS totali (limite RFC: 10) e nomi raggiunti.
   * null = non calcolato (SPF assente o doppio, oppure un include non si è letto).
   */
  spfWalk: { lookups: number; hosts: string[] } | null;
}

export interface TenantSnapshot {
  takenAt: string;
  durationMs: number;
  graph: TenantGraphRaw;
  exo: ExoTenantRaw | null;
  /** Perché Exchange non è stato letto (PowerShell mancante, permessi, annullato). */
  exoError: string | null;
  dns: DnsRaw[];
}
