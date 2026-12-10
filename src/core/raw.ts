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
