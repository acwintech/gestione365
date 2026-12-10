// Contratto tra main process e interfaccia. Unica fonte dei tipi condivisi.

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
}
