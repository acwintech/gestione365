// Contratto tra main process e interfaccia. Unica fonte dei tipi condivisi.
import type { MailboxReport, MailboxSummary } from '@core/mailboxes';
import type { TenantData, TenantSummary } from '@core/tenant';
export type { Issue, MailboxReport, MailboxRow, MailboxSummary, PolicyView, Severity, TagView } from '@core/mailboxes';
export type { LicenseReport, LicenseSummary, LicensedUser, SkuRow, SubscriptionView } from '@core/license-report';
export type { CellStatus, DnsCell, DomainDns } from '@core/dns';
export type { Check, CheckGroup, DomainRow, SecureScore, TenantData, TenantReport, TenantSummary } from '@core/tenant';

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
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };

export type Theme = 'system' | 'light' | 'dark';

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

/** Riepilogo dell'ultimo aggiornamento di un cliente, per il registro. */
export interface ClientSummary extends MailboxSummary {
  takenAt: string;
}

/** Avanzamento di tenant.sync: token → lettura (Graph ed Exchange insieme) → dns → salvataggio. */
export interface TenantProgress {
  clientId: string;
  phase: 'token' | 'lettura' | 'dns' | 'salvataggio';
}

export interface Api {
  app: {
    info(): Promise<Result<AppInfo>>;
    setClientId(clientId: string): Promise<Result<AppInfo>>;
    getTheme(): Promise<Result<Theme>>;
    setTheme(theme: Theme): Promise<Result<Theme>>;
  };
  clients: {
    list(): Promise<Result<Client[]>>;
    add(name: string): Promise<Result<Client>>;
    rename(id: string, name: string): Promise<Result<Client>>;
    remove(id: string): Promise<Result<true>>;
    /** Consenso amministratore (primo collegamento) e poi login. */
    consent(id: string): Promise<Result<Client>>;
    /** Login normale (consenso già dato nel tenant). */
    login(id: string): Promise<Result<Client>>;
    /** Verifica silenziosa del token. */
    verify(id: string): Promise<Result<Client>>;
  };
  portals: {
    list(id: string): Promise<Result<Portal[]>>;
    open(id: string, key: PortalKey): Promise<Result<true>>;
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
    sync(id: string): Promise<Result<TenantData>>;
    cancel(id: string): Promise<Result<true>>;
    summaries(): Promise<Result<Record<string, TenantSummary>>>;
    /** Prezzo al mese per licenza di un abbonamento (skuPartNumber), uguale per tutti i clienti. null = toglie il prezzo. */
    setPrice(part: string, price: number | null): Promise<Result<true>>;
  };
  events: {
    onSyncProgress(cb: (p: SyncProgress) => void): () => void;
    onTenantProgress(cb: (p: TenantProgress) => void): () => void;
  };
}
