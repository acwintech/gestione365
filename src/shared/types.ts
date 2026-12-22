// Contratto tra main process e interfaccia. Unica fonte dei tipi condivisi.
import type { MailboxReport, MailboxSummary, Thresholds } from '@core/mailboxes';
import type { TenantData, TenantSummary } from '@core/tenant';
export type { Issue, MailboxReport, MailboxRow, MailboxSummary, PolicyView, Severity, TagView, Thresholds } from '@core/mailboxes';
export type { LicenseReport, LicenseSummary, LicensedUser, SkuRow, SubscriptionView } from '@core/license-report';
export type { CellStatus, DnsCell, DomainDns } from '@core/dns';
export type { Check, CheckGroup, DomainRow, Person, SecureScore, TenantData, TenantReport, TenantSummary } from '@core/tenant';
export type { Trend } from '@core/trend';
export type { CreateAdminInput, CreateAdminResult, CreateSharedInput, CreateSharedResult, CreateUserInput, CreateUserResult, InviteAdminInput, InviteAdminResult, AdminAccess, LicenseChange, RemoveUserInput, RemoveUserResult } from '@core/admins';
import type { CreateAdminInput, CreateAdminResult, CreateSharedInput, CreateSharedResult, CreateUserInput, CreateUserResult, InviteAdminInput, InviteAdminResult, AdminAccess, LicenseChange, RemoveUserInput, RemoveUserResult } from '@core/admins';
export type { RawAdmin } from '@core/raw';
export type { Change, ChangeSet } from '@core/changes';
export type { Accepted } from '@core/accept';
export type { ClientLight, Light } from '@core/overview';
import type { OnboardingCandidate, OnboardingItem, OnboardingList, OnboardingPatch, OnboardingRow } from '@core/onboarding';
export type { GdapMember, GdapPhase, GdapRelationship, MyPartnerAccount } from '@core/gdap';
import type { GdapMember, GdapRelationship, MyPartnerAccount } from '@core/gdap';

export type ClientStatus =
  | 'nuovo' //           mai collegato
  | 'collegato' //       account in cache, ultimo token ottenuto
  | 'da-ricollegare'; // token scaduto/revocato o consenso mancante

export interface Client {
  id: string;
  name: string;
  status: ClientStatus;
  createdAt: string;
  tenantId?: string;
  tenantName?: string; //   nome dell'organizzazione da Graph
  tenantDomain?: string; // dominio iniziale *.onmicrosoft.com
  upn?: string; //          account admin usato per il login
  loggedAt?: string;
  consentAt?: string;
  lastError?: string;
  /** Soglie di valutazione proprie del cliente. Assenti = quelle predefinite (DEFAULT_THRESHOLDS). */
  thresholds?: Thresholds;
  /**
   * Relazione GDAP con cui si entra nel cliente (account partner al posto di un suo amministratore). Su un cliente
   * appena richiesto c'è già, senza tenant: il tenant arriva quando il cliente accetta.
   */
  gdapId?: string;
}

/** L'account partner (tenant CSP) con cui si lavora sui clienti via GDAP. */
export interface PartnerStatus {
  /** null = nessun account partner collegato. */
  upn: string | null;
  tenantId: string | null;
  /** Gruppo di sicurezza che riceve i ruoli delle relazioni (GDAP-Gestione365); null se non trovato. */
  group: { id: string; name: string } | null;
  /** L'ultimo problema (accesso scaduto, permesso mancante…), da mostrare così com'è. */
  error: string | null;
  /** Solo nel portale: chi ha collegato l'account di servizio e quando. */
  linkedBy?: string | null;
  linkedAt?: string | null;
  /** Solo nel portale: ultimo rinnovo dell'accesso dell'account di servizio (scade dopo 90 giorni senza uso). */
  renewedAt?: string | null;
  /** Solo nel portale: l'account di servizio va ricollegato, e perché. */
  relink?: string | null;
}

/** Una relazione GDAP con il cliente dell'app che le corrisponde (per tenant o per relazione). */
export interface GdapRow extends GdapRelationship {
  clientId: string | null;
  clientName: string | null;
  /** Cosa manca per lavorare (ruoli, scadenza, relazione chiusa…), o null. */
  problem: string | null;
}

export interface GdapOverview {
  rows: GdapRow[];
  /** Relazioni attive il cui cliente non è ancora nell'app: «N nuovi clienti in Partner Center». */
  newClients: number;
  /** Quando sono state lette. */
  readAt: string;
}

export interface GdapRequestResult {
  relationship: GdapRelationship;
  /** Il cliente nell'app, in attesa che accetti. */
  client: Client;
  /** Il testo da mandare al cliente, con il link. */
  text: string;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };

export type Theme = 'system' | 'light' | 'dark';
/** Dimensione dell'interfaccia: fattore di zoom della finestra principale. */
export const TEXT_SIZES = [1, 1.1, 1.2] as const;
export const DEFAULT_TEXT_SIZE = 1.1;

export interface AppInfo {
  version: string;
  clientId: string | null;
  pwshAvailable: boolean;
  encryptionAvailable: boolean;
  dataDir: string;
}

export type PortalKey = 'admin' | 'exchange' | 'entra' | 'defender' | 'purview' | 'teams' | 'sharepoint' | 'intune';

export interface Portal {
  key: PortalKey;
  name: string;
  description: string;
  url: string | null; // null = non disponibile (es. SharePoint senza dominio del tenant)
}

/** Avanzamento di un aggiornamento, inviato dal main process durante mailboxes.sync. */
export interface SyncProgress {
  clientId: string;
  phase: 'token' | 'connessione' | 'configurazione' | 'caselle' | 'salvataggio';
  done: number;
  total: number;
  current: string;
}

/** Riepilogo dell'ultimo aggiornamento delle caselle di un cliente, per il registro. */
export interface ClientSummary extends MailboxSummary {
  takenAt: string;
  /** Cambiamenti da guardare rispetto all'aggiornamento precedente. */
  changes: number;
}

/** Avanzamento di tenant.sync: token → lettura (Graph ed Exchange insieme) → dns → salvataggio. */
export interface TenantProgress {
  clientId: string;
  phase: 'token' | 'lettura' | 'dns' | 'salvataggio';
}

/** Quale report PDF di licenze e tenant: la scheda Licenze o la scheda Tenant. */
export type TenantReportKind = 'licenze' | 'tenant';

// ---------- Console (Fase 6) ----------
export type ConsoleMode = 'read' | 'edit';
export interface ConsoleStatus {
  /** off = nessuna sessione; starting = connessione a Exchange in corso */
  state: 'off' | 'starting' | 'ready' | 'busy';
  mode: ConsoleMode;
  /** Fino a quando resta la modalità modifica (ISO); null in sola lettura. */
  editUntil: string | null;
}
/** Oggetti restituiti da un comando, già ridotti a testo: le colonne che PowerShell mostrerebbe. */
export interface ConsoleTable {
  columns: string[];
  rows: string[][];
  /** Oggetti restituiti (le righe arrivano al massimo a 2000). */
  total: number;
  /** Un oggetto solo: tutte le sue proprietà, nome e valore. */
  props: [string, string][] | null;
}
/** Esito di un comando: eseguito, da confermare (modifica), bloccato o non valido. */
export type ConsoleRunResult =
  | { kind: 'done'; ok: boolean; output: string; table: ConsoleTable | null; errors: string[]; warnings: string[]; truncated: boolean; ms: number; writes: string[] }
  | { kind: 'confirm'; writes: string[] }
  | { kind: 'readonly'; writes: string[] }
  | { kind: 'blocked'; commands: string[] }
  | { kind: 'invalid'; error: string };
export interface ConsoleLogEntry {
  at: string;
  mode: ConsoleMode;
  command: string;
  ok: boolean;
  /** Prime righe dell'output o dell'errore. */
  summary: string;
  /** Azione guidata da cui viene il comando, se c'è. */
  action: string | null;
  /** I cmdlet che modificavano; vuoto = solo lettura. null = registrato prima che il registro li tenesse. */
  writes: string[] | null;
}
/**
 * La sessione di un cliente si è chiusa senza che l'abbia chiesto chi guarda: per inattività, o perché PowerShell è
 * finito. Nel portale anche per far posto a un'altra (`room`), o perché l'ha chiusa un altro operatore (`stopped`).
 */
export interface ConsoleClosed {
  clientId: string;
  by: 'idle' | 'exited' | 'room' | 'stopped';
  /** Per `idle`: dopo quanti minuti senza comandi. */
  minutes?: number;
  /** Per `stopped`: chi l'ha chiusa. */
  who?: string;
}

/** Un aggiornamento in corso sul server del portale, e chi l'ha lanciato. */
export interface RemoteSync {
  clientId: string;
  kind: 'mailboxes' | 'tenant';
  by: string;
}

/**
 * Solo nel portale: cosa succede ai dati per mano di chiunque sia collegato, noi compresi.
 * - `snapshot`: gli aggiornamenti in corso, al collegamento;
 * - `start` / `end`: un aggiornamento iniziato o finito (`ok`: ci sono dati nuovi);
 * - `changed`: accettazioni o soglie di un cliente, prezzi (`clientId` null: tutti), elenco dei clienti.
 */
export type RemoteEvent =
  | { kind: 'snapshot'; running: RemoteSync[] }
  | { kind: 'start'; sync: RemoteSync }
  | { kind: 'end'; sync: RemoteSync; ok: boolean }
  | { kind: 'changed'; what: 'client' | 'prices' | 'clients'; clientId: string | null };

export interface Api {
  app: {
    info(): Promise<Result<AppInfo>>;
    setClientId(clientId: string): Promise<Result<AppInfo>>;
    getTheme(): Promise<Result<Theme>>;
    setTheme(theme: Theme): Promise<Result<Theme>>;
    getTextSize(): Promise<Result<number>>;
    setTextSize(factor: number): Promise<Result<number>>;
  };
  clients: {
    list(): Promise<Result<Client[]>>;
    /**
     * `tenant` (facoltativo): ID o dominio del tenant del cliente. Serve per entrare con l'account partner
     * (GDAP): il login passa dall'endpoint di quel tenant invece che da quello dell'account.
     */
    add(name: string, tenant?: string): Promise<Result<Client>>;
    rename(id: string, name: string): Promise<Result<Client>>;
    remove(id: string): Promise<Result<true>>;
    /** Consenso amministratore (primo collegamento) e poi login. */
    consent(id: string): Promise<Result<Client>>;
    /** Login normale (consenso già dato nel tenant). */
    login(id: string): Promise<Result<Client>>;
    /** Verifica silenziosa del token. */
    verify(id: string): Promise<Result<Client>>;
    /**
     * Rinnova in silenzio l'accesso di tutti i clienti collegati (all'avvio): tiene vivi i token e scopre
     * subito chi va ricollegato. Senza rete non cambia nulla. Restituisce l'elenco aggiornato.
     */
    renewAll(): Promise<Result<Client[]>>;
    /** Soglie del cliente; null = torna a quelle predefinite. Lancia un errore leggibile se i valori non vanno. */
    setThresholds(id: string, values: Thresholds | null): Promise<Result<Client>>;
    /** Invita un account esterno come ospite e gli assegna il ruolo di Amministratore globale. */
    inviteAdmin(id: string, input: InviteAdminInput): Promise<Result<InviteAdminResult>>;
    /** Crea un account interno con il ruolo di Amministratore globale; la password torna una volta sola. */
    createAdmin(id: string, input: CreateAdminInput): Promise<Result<CreateAdminResult>>;
    /** Portale, cliente GDAP: accesso temporaneo con un amministratore del cliente (pagina Microsoft), per createAdmin. */
    adminLogin(id: string): Promise<Result<true>>;
    /** L'accesso temporaneo ancora valido, o null. */
    adminAccess(id: string): Promise<Result<AdminAccess | null>>;
    /** Dimentica l'accesso temporaneo (chi chiude senza creare). */
    adminAccessEnd(id: string): Promise<Result<true>>;
  };
  /** «Accettato con nota»: la segnalazione resta visibile ma non conta più negli stati e nel semaforo. */
  issues: {
    /** `key` e `fp` sono quelli della segnalazione (Issue o Check). Se il fatto cambia, l'accettazione decade da sola. */
    accept(clientId: string, key: string, fp: string, note: string): Promise<Result<true>>;
    unaccept(clientId: string, key: string): Promise<Result<true>>;
  };
  portals: {
    list(id: string): Promise<Result<Portal[]>>;
    open(id: string, key: PortalKey): Promise<Result<true>>;
    /** Apre una pagina precisa di un portale Microsoft nella partizione del cliente (già autenticato). */
    openUrl(id: string, url: string): Promise<Result<true>>;
  };
  mailboxes: {
    /** Ultimo aggiornamento salvato, valutato con le regole correnti. null = mai aggiornato. */
    get(id: string): Promise<Result<MailboxReport | null>>;
    /** Legge caselle (Exchange) e utenti/licenze (Graph), salva lo snapshot e lo restituisce valutato. */
    sync(id: string): Promise<Result<MailboxReport>>;
    cancel(id: string): Promise<Result<true>>;
    summaries(): Promise<Result<Record<string, ClientSummary>>>;
    /** Chiede dove salvare e scrive il CSV. null = annullato. */
    exportCsv(id: string): Promise<Result<string | null>>;
    /** Report PDF del cliente (stile del vecchio report HTML). null = annullato. */
    exportPdf(id: string): Promise<Result<string | null>>;
  };
  /** Licenze e impostazioni del tenant: un solo aggiornamento (Graph + Exchange + DNS), separato dalle caselle. */
  tenant: {
    /** Ultimo aggiornamento salvato, valutato con le regole e i prezzi correnti. null = mai aggiornato. */
    get(id: string): Promise<Result<TenantData | null>>;
    /** `quick`: rilettura per confermare una modifica appena fatta, senza Exchange né DNS se quelli letti sono recenti. */
    sync(id: string, quick?: boolean): Promise<Result<TenantData>>;
    cancel(id: string): Promise<Result<true>>;
    summaries(): Promise<Result<Record<string, TenantSummary>>>;
    /** Prezzo al mese per licenza di un abbonamento (skuPartNumber), uguale per tutti i clienti. null = toglie il prezzo. */
    setPrice(part: string, price: number | null): Promise<Result<true>>;
    /** Aggiunge e toglie licenze a un utente (scrittura su Graph). */
    setLicenses(id: string, change: LicenseChange): Promise<Result<true>>;
    /** Casella nuova: utente con password generata (restituita una volta) e le licenze scelte. */
    createUser(id: string, input: CreateUserInput): Promise<Result<CreateUserResult>>;
    /** Casella condivisa nuova (Exchange), con l'accesso a chi la usa. */
    createShared(id: string, input: CreateSharedInput): Promise<Result<CreateSharedResult>>;
    /** Utente che se ne va: casella condivisa (accesso bloccato, licenze tolte) o cancellazione. */
    removeUser(id: string, input: RemoveUserInput): Promise<Result<RemoveUserResult>>;
    /** Report PDF della scheda Licenze o Tenant; restituisce il percorso salvato, null se annullato. */
    exportPdf(id: string, report: TenantReportKind): Promise<Result<string | null>>;
  };
  console: {
    status(id: string): Promise<Result<ConsoleStatus>>;
    /** Apre la sessione (connessione a Exchange): qualche secondo. */
    start(id: string): Promise<Result<ConsoleStatus>>;
    /** Esegue un comando. Una modifica in modalità modifica va confermata: si richiama con `confirmed`. */
    /** `width`: colonne di testo del terminale, per impaginare l'output di Format-Table senza scorrere di lato. */
    run(id: string, text: string, opts?: { confirmed?: boolean; action?: string; width?: number }): Promise<Result<ConsoleRunResult>>;
    setMode(id: string, mode: ConsoleMode): Promise<Result<ConsoleStatus>>;
    /** Interrompe il comando in corso chiudendo la sessione (PowerShell non ha un «Ctrl+C» da qui). */
    stop(id: string): Promise<Result<ConsoleStatus>>;
    log(id: string): Promise<Result<ConsoleLogEntry[]>>;
  };
  /** Accesso partner (GDAP): account partner, relazioni con i clienti, richieste e collegamento. */
  partner: {
    status(): Promise<Result<PartnerStatus>>;
    /** App Mac: accesso con l'account partner in una finestra. Portale: lo collega un amministratore da una pagina. */
    connect(): Promise<Result<PartnerStatus>>;
    /** Toglie l'account partner: i clienti collegati via GDAP vanno ricollegati. */
    disconnect(): Promise<Result<PartnerStatus>>;
    /** Relazioni GDAP lette dal tenant CSP, abbinate ai clienti dell'app. */
    relationships(): Promise<Result<GdapOverview>>;
    /**
     * Nuova relazione con il modello di ruoli, pronta per il cliente. `clientId`: un cliente già nell'app (la relazione
     * vale solo per il suo tenant); senza, si crea il cliente `name` in attesa.
     */
    /** Nuova relazione: per un cliente nuovo (nome), uno dell'app (clientId) o il tenant di una relazione da rifare (tenantId). */
    request(input: { name: string; clientId?: string; tenantId?: string }): Promise<Result<GdapRequestResult>>;
    /**
     * Collega il cliente di una relazione attiva: ruoli al gruppo, cliente nell'app (creato se manca), consenso
     * dell'app se serve, accesso con l'account partner. Se il gruppo non è ancora attivo lo dice e si riprova dopo.
     */
    link(relationshipId: string): Promise<Result<Client>>;
    /** Membri del gruppo GDAP nel tenant CSP: chi può aprire i portali dei clienti. Nel portale solo amministratori. */
    members(): Promise<Result<GdapMember[]>>;
    /** Il mio account partner (per aprire i portali dei clienti GDAP) e se è valido. */
    myAccount(): Promise<Result<MyPartnerAccount>>;
    /** Portale: indica (o toglie, con null) il proprio account partner. App Mac: è quello delle Impostazioni. */
    setMyAccount(upn: string | null): Promise<Result<MyPartnerAccount>>;
  };
  /** Clienti da portare su GDAP: l'elenco di lavoro in «Accesso partner › Da collegare». */
  onboarding: {
    list(): Promise<Result<OnboardingList>>;
    /** Anteprima di un elenco «nome;dominio»: trova i tenant, unisce i doppi, segna i dubbi. Non salva nulla. */
    check(text: string): Promise<Result<{ rows: OnboardingCandidate[]; skipped: string[] }>>;
    /** Mette in elenco i clienti scelti (quanti nuovi). Non crea richieste. */
    import(rows: OnboardingRow[]): Promise<Result<number>>;
    update(tenantId: string, patch: OnboardingPatch): Promise<Result<OnboardingItem>>;
    /** Toglie il cliente dall'elenco di lavoro; relazioni e cliente nell'app restano. */
    remove(tenantId: string): Promise<Result<true>>;
  };
  events: {
    onSyncProgress(cb: (p: SyncProgress) => void): () => void;
    onTenantProgress(cb: (p: TenantProgress) => void): () => void;
    onConsoleClosed(cb: (p: ConsoleClosed) => void): () => void;
    /** Solo nel portale (più operatori insieme): nell'app Mac non arriva nulla. */
    onRemote(cb: (e: RemoteEvent) => void): () => void;
  };
}
