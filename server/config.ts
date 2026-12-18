// Configurazione del portale, tutta dalle variabili d'ambiente (sulla VM: /srv/stack/env/gestione365.env).
// Se manca qualcosa il server non parte: meglio fermo che aperto per sbaglio.

export interface Config {
  port: number;
  /** Indirizzo pubblico, senza barra finale: https://gestione365.wintechsrl.it */
  baseUrl: string;
  /** App registrata in Entra (quella di Gestione 365), con piattaforma Web e segreto. */
  clientId: string;
  clientSecret: string;
  /** Tenant di WinTech: si entra solo con account di questo tenant. */
  tenantId: string;
  /** Chiave per firmare i cookie di sessione (almeno 32 caratteri). */
  sessionSecret: string;
  /** Amministratori del portale (UPN, minuscolo): entrano sempre e gestiscono gli utenti ammessi. */
  adminUsers: Set<string>;
  /** Cartella dei dati (database). */
  dataDir: string;
  sessionHours: number;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const missing: string[] = [];
  const need = (name: string): string => {
    const v = env[name]?.trim();
    if (!v) missing.push(name);
    return v ?? '';
  };
  const cfg: Config = {
    port: Number(env.PORT ?? 3000),
    baseUrl: need('BASE_URL').replace(/\/+$/, ''),
    clientId: need('CLIENT_ID'),
    clientSecret: need('CLIENT_SECRET'),
    tenantId: need('TENANT_ID'),
    sessionSecret: need('SESSION_SECRET'),
    adminUsers: new Set(
      need('ADMIN_USERS')
        .split(/[,;\s]+/)
        .map((u) => u.trim().toLowerCase())
        .filter(Boolean),
    ),
    sessionHours: Number(env.SESSION_HOURS ?? 8),
    dataDir: env.DATA_DIR?.trim() || '/data',
  };
  if (missing.length) throw new Error(`Variabili mancanti: ${missing.join(', ')}`);
  if (!GUID.test(cfg.clientId)) throw new Error('CLIENT_ID non è un GUID');
  if (!GUID.test(cfg.tenantId)) throw new Error('TENANT_ID non è un GUID');
  if (cfg.sessionSecret.length < 32) throw new Error('SESSION_SECRET troppo corta (minimo 32 caratteri)');
  if (!/^https?:\/\//.test(cfg.baseUrl)) throw new Error('BASE_URL deve iniziare con https://');
  if (!(cfg.sessionHours > 0 && cfg.sessionHours <= 24)) throw new Error('SESSION_HOURS fra 1 e 24');
  return cfg;
}

/**
 * Accesso partner (GDAP) con l'account di servizio del tenant CSP: facoltativo. Senza queste due variabili il portale
 * lavora come prima, solo sul tenant WinTech.
 */
export interface PartnerConfig {
  /** Tenant CSP (dove sta l'account di servizio e le relazioni GDAP). */
  tenantId: string;
  /** Chiave della cache dei token dell'account di servizio (almeno 32 caratteri), distinta da SESSION_SECRET. */
  key: string;
}

export function loadPartnerConfig(env: NodeJS.ProcessEnv = process.env): PartnerConfig | null {
  const tenantId = env.PARTNER_TENANT_ID?.trim() ?? '';
  const key = env.PARTNER_KEY?.trim() ?? '';
  if (!tenantId && !key) return null;
  if (!GUID.test(tenantId)) throw new Error('PARTNER_TENANT_ID non è un GUID');
  if (key.length < 32) throw new Error('PARTNER_KEY troppo corta (minimo 32 caratteri)');
  if (key === env.SESSION_SECRET?.trim()) throw new Error('PARTNER_KEY deve essere diversa da SESSION_SECRET');
  return { tenantId, key };
}
