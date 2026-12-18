// Database del portale (SQLite, node:sqlite): utenti ammessi, registro delle operazioni e cache dei token
// Microsoft di ogni utente (cifrata da tokens.ts: qui c'è solo testo cifrato).
// Sulla VM il file sta in /data/portale.db (volume /srv/stack/gestione365/data).

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export interface Operator {
  upn: string;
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

export interface ServiceAccountRow {
  upn: string;
  homeAccountId: string;
  tenantId: string;
  /** Cache MSAL cifrata. */
  data: string;
  linkedBy: string;
  linkedAt: string;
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
  }

  operators(): Operator[] {
    return this.db
      .prepare('SELECT upn, aggiunto_da, aggiunto_il, ultimo_accesso FROM operatori ORDER BY upn')
      .all()
      .map((r) => ({
        upn: String(r.upn),
        addedBy: String(r.aggiunto_da),
        addedAt: String(r.aggiunto_il),
        lastLogin: r.ultimo_accesso == null ? null : String(r.ultimo_accesso),
      }));
  }

  isOperator(upn: string): boolean {
    return this.db.prepare('SELECT 1 FROM operatori WHERE upn = ?').get(upn.toLowerCase()) !== undefined;
  }

  /** false se c'era già. */
  addOperator(upn: string, by: string, now = new Date()): boolean {
    const r = this.db
      .prepare('INSERT OR IGNORE INTO operatori (upn, aggiunto_da, aggiunto_il) VALUES (?, ?, ?)')
      .run(upn.toLowerCase(), by.toLowerCase(), now.toISOString());
    return r.changes > 0;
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
    };
  }

  /** Nuovo collegamento dell'account di servizio (sostituisce quello di prima). */
  linkServiceAccount(a: Omit<ServiceAccountRow, 'linkedAt'>, now = new Date()): void {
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

  recentLog(limit = 20): LogEntry[] {
    return this.db
      .prepare('SELECT quando, chi, azione, dettaglio FROM registro ORDER BY id DESC LIMIT ?')
      .all(limit)
      .map((r) => ({ at: String(r.quando), who: String(r.chi), action: String(r.azione), detail: String(r.dettaglio) }));
  }
}
