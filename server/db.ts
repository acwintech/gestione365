// Database del portale (SQLite, node:sqlite): utenti ammessi, registro delle operazioni e cache dei token
// Microsoft di ogni utente (cifrata da tokens.ts: qui c'è solo testo cifrato).
// Sulla VM il file sta in /data/portale.db (volume /srv/stack/gestione365/data).

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

/** Ruolo di un utente del portale. Gli amministratori del file di configurazione sono sempre «admin». */
export type UserRole = 'admin' | 'operator' | 'reader';
export const USER_ROLES: readonly UserRole[] = ['reader', 'operator', 'admin'];

export interface Operator {
  upn: string;
  role: UserRole;
  addedBy: string;
  addedAt: string;
  lastLogin: string | null;
}

export interface LogEntry {
  at: string;
  who: string;
  action: string;
  detail: string;
}

/** Un valore del database che non è un ruolo noto vale il ruolo più basso: meglio un permesso in meno. */
function asRole(v: unknown): UserRole {
  return v === 'admin' || v === 'operator' || v === 'reader' ? v : 'reader';
}

export interface ServiceAccountRow {
  upn: string;
  homeAccountId: string;
  tenantId: string;
  /** Cache MSAL cifrata. */
  data: string;
  linkedBy: string;
  linkedAt: string;
  /** Ultimo cambio della cache: collegamento o refresh token rinnovato da MSAL. */
  renewedAt: string;
}

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS operatori (
        upn TEXT PRIMARY KEY,
        aggiunto_da TEXT NOT NULL,
        aggiunto_il TEXT NOT NULL,
        ultimo_accesso TEXT
      );
      CREATE TABLE IF NOT EXISTS registro (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quando TEXT NOT NULL,
        chi TEXT NOT NULL,
        azione TEXT NOT NULL,
        dettaglio TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS token_cache (
        oid TEXT PRIMARY KEY,
        upn TEXT NOT NULL,
        dati TEXT NOT NULL,
        aggiornato_il TEXT NOT NULL
      );
      -- (ruolo degli utenti: colonna aggiunta qui sotto se il database è di prima)
      -- l'account di servizio del tenant CSP (GDAP): una riga sola, cache MSAL cifrata con PARTNER_KEY
      CREATE TABLE IF NOT EXISTS account_servizio (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        upn TEXT NOT NULL,
        home_account_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        dati TEXT NOT NULL,
        collegato_da TEXT NOT NULL,
        collegato_il TEXT NOT NULL,
        aggiornato_il TEXT NOT NULL
      );
    `);
    const cols = this.db.prepare('PRAGMA table_info(operatori)').all().map((r) => String(r.name));
    if (!cols.includes('ruolo')) this.db.exec("ALTER TABLE operatori ADD COLUMN ruolo TEXT NOT NULL DEFAULT 'operator'");
  }

  close(): void {
    this.db.close();
  }

  operators(): Operator[] {
    return this.db
      .prepare('SELECT upn, ruolo, aggiunto_da, aggiunto_il, ultimo_accesso FROM operatori ORDER BY upn')
      .all()
      .map((r) => ({
        upn: String(r.upn),
        role: asRole(r.ruolo),
        addedBy: String(r.aggiunto_da),
        addedAt: String(r.aggiunto_il),
        lastLogin: r.ultimo_accesso == null ? null : String(r.ultimo_accesso),
      }));
  }

  isOperator(upn: string): boolean {
    return this.db.prepare('SELECT 1 FROM operatori WHERE upn = ?').get(upn.toLowerCase()) !== undefined;
  }

  /** Ruolo di un utente nel database, null se non c'è. */
  userRole(upn: string): UserRole | null {
    const r = this.db.prepare('SELECT ruolo FROM operatori WHERE upn = ?').get(upn.toLowerCase());
    return r ? asRole(r.ruolo) : null;
  }

  /** false se c'era già. */
  addOperator(upn: string, by: string, now = new Date(), role: UserRole = 'operator'): boolean {
    const r = this.db
      .prepare('INSERT OR IGNORE INTO operatori (upn, ruolo, aggiunto_da, aggiunto_il) VALUES (?, ?, ?, ?)')
      .run(upn.toLowerCase(), role, by.toLowerCase(), now.toISOString());
    return r.changes > 0;
  }

  /** false se l'utente non c'è. */
  setRole(upn: string, role: UserRole): boolean {
    return this.db.prepare('UPDATE operatori SET ruolo = ? WHERE upn = ?').run(role, upn.toLowerCase()).changes > 0;
  }

  /** false se non c'era. Con l'accesso se ne vanno anche i suoi token Microsoft. */
  removeOperator(upn: string): boolean {
    this.db.prepare('DELETE FROM token_cache WHERE upn = ?').run(upn.toLowerCase());
    return this.db.prepare('DELETE FROM operatori WHERE upn = ?').run(upn.toLowerCase()).changes > 0;
  }

  /** Cache dei token di un utente, già cifrata. */
  tokenCache(oid: string): string | null {
    const r = this.db.prepare('SELECT dati FROM token_cache WHERE oid = ?').get(oid);
    return r ? String(r.dati) : null;
  }

  saveTokenCache(oid: string, upn: string, data: string, now = new Date()): void {
    this.db
      .prepare('INSERT INTO token_cache (oid, upn, dati, aggiornato_il) VALUES (?, ?, ?, ?) ON CONFLICT(oid) DO UPDATE SET upn = excluded.upn, dati = excluded.dati, aggiornato_il = excluded.aggiornato_il')
      .run(oid, upn.toLowerCase(), data, now.toISOString());
  }

  deleteTokenCache(oid: string): void {
    this.db.prepare('DELETE FROM token_cache WHERE oid = ?').run(oid);
  }

  serviceAccount(): ServiceAccountRow | null {
    const r = this.db.prepare('SELECT * FROM account_servizio WHERE id = 1').get();
    if (!r) return null;
    return {
      upn: String(r.upn),
      homeAccountId: String(r.home_account_id),
      tenantId: String(r.tenant_id),
      data: String(r.dati),
      linkedBy: String(r.collegato_da),
      linkedAt: String(r.collegato_il),
      renewedAt: String(r.aggiornato_il),
    };
  }

  /** Nuovo collegamento dell'account di servizio (sostituisce quello di prima). */
  linkServiceAccount(a: Omit<ServiceAccountRow, 'linkedAt' | 'renewedAt'>, now = new Date()): void {
    this.db.prepare('DELETE FROM account_servizio').run();
    this.db
      .prepare('INSERT INTO account_servizio (id, upn, home_account_id, tenant_id, dati, collegato_da, collegato_il, aggiornato_il) VALUES (1, ?, ?, ?, ?, ?, ?, ?)')
      .run(a.upn.toLowerCase(), a.homeAccountId, a.tenantId, a.data, a.linkedBy.toLowerCase(), now.toISOString(), now.toISOString());
  }

  /** La cache dei token cambiata da MSAL (refresh token ruotato). */
  saveServiceCache(data: string, now = new Date()): void {
    this.db.prepare('UPDATE account_servizio SET dati = ?, aggiornato_il = ? WHERE id = 1').run(data, now.toISOString());
  }

  unlinkServiceAccount(): void {
    this.db.prepare('DELETE FROM account_servizio').run();
  }

  touchLogin(upn: string, now = new Date()): void {
    this.db.prepare('UPDATE operatori SET ultimo_accesso = ? WHERE upn = ?').run(now.toISOString(), upn.toLowerCase());
  }

  log(who: string, action: string, detail = '', now = new Date()): void {
    this.db
      .prepare('INSERT INTO registro (quando, chi, azione, dettaglio) VALUES (?, ?, ?, ?)')
      .run(now.toISOString(), who.toLowerCase(), action, detail);
  }

  /** Le voci più recenti, dalla `offset`-esima (la pagina Amministrazione le carica a blocchi). */
  recentLog(limit = 20, offset = 0): LogEntry[] {
    return this.db
      .prepare('SELECT quando, chi, azione, dettaglio FROM registro ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(limit, offset)
      .map((r) => ({ at: String(r.quando), who: String(r.chi), action: String(r.azione), detail: String(r.dettaglio) }));
  }
}
