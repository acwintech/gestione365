// Database del portale (SQLite, node:sqlite): utenti ammessi e registro delle operazioni.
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

  /** false se non c'era. */
  removeOperator(upn: string): boolean {
    return this.db.prepare('DELETE FROM operatori WHERE upn = ?').run(upn.toLowerCase()).changes > 0;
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
