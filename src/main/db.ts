// SQLite locale (node:sqlite, integrato in Electron: nessun modulo nativo da ricompilare).
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Client, ClientStatus } from '@shared/types';

// Ogni voce porta lo schema alla versione successiva. Non modificare quelle già rilasciate.
const MIGRATIONS: string[] = [
  `CREATE TABLE clients (
     id              TEXT PRIMARY KEY,
     name            TEXT NOT NULL,
     partition       TEXT NOT NULL UNIQUE,
     status          TEXT NOT NULL DEFAULT 'nuovo',
     home_account_id TEXT,
     tenant_id       TEXT,
     tenant_name     TEXT,
     tenant_domain   TEXT,
     upn             TEXT,
     created_at      TEXT NOT NULL,
     logged_at       TEXT,
     consent_at      TEXT,
     last_error      TEXT
   );
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // v2 — snapshot grezzi di ogni aggiornamento (caselle ora, licenze/tenant poi): base dello storico
  `CREATE TABLE snapshots (
     id          INTEGER PRIMARY KEY AUTOINCREMENT,
     client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
     kind        TEXT NOT NULL,
     taken_at    TEXT NOT NULL,
     duration_ms INTEGER NOT NULL,
     data        TEXT NOT NULL
   );
   CREATE INDEX snapshots_latest ON snapshots (client_id, kind, taken_at DESC);`,
  // v3 — prezzo al mese per licenza, per abbonamento (skuPartNumber): un listino unico per tutti i clienti
  `CREATE TABLE sku_prices (part TEXT PRIMARY KEY, price REAL NOT NULL);`,
];

export type SnapshotKind = 'mailboxes' | 'tenant';

interface ClientRow {
  id: string;
  name: string;
  partition: string;
  status: ClientStatus;
  home_account_id: string | null;
  tenant_id: string | null;
  tenant_name: string | null;
  tenant_domain: string | null;
  upn: string | null;
  created_at: string;
  logged_at: string | null;
  consent_at: string | null;
  last_error: string | null;
}

/** Dati interni del cliente: in più rispetto a Client, partizione e account MSAL. */
export interface ClientRecord extends Client {
  partition: string;
  homeAccountId?: string;
}

const u = <T>(v: T | null): T | undefined => (v === null ? undefined : v);

function toRecord(r: ClientRow): ClientRecord {
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    createdAt: r.created_at,
    partition: r.partition,
    homeAccountId: u(r.home_account_id),
    tenantId: u(r.tenant_id),
    tenantName: u(r.tenant_name),
    tenantDomain: u(r.tenant_domain),
    upn: u(r.upn),
    loggedAt: u(r.logged_at),
    consentAt: u(r.consent_at),
    lastError: u(r.last_error),
  };
}

/** Toglie i campi interni prima di mandarli all'interfaccia. */
export function toPublic(c: ClientRecord): Client {
  const { partition: _p, homeAccountId: _h, ...pub } = c;
  return pub;
}

const COLUMNS: Record<string, string> = {
  name: 'name',
  status: 'status',
  homeAccountId: 'home_account_id',
  tenantId: 'tenant_id',
  tenantName: 'tenant_name',
  tenantDomain: 'tenant_domain',
  upn: 'upn',
  loggedAt: 'logged_at',
  consentAt: 'consent_at',
  lastError: 'last_error',
};

export class Store {
  private db: DatabaseSync;

  constructor(dataDir: string) {
    this.db = new DatabaseSync(path.join(dataDir, 'gestione365.db'));
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate() {
    const { user_version: v } = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let i = v; i < MIGRATIONS.length; i++) {
      this.db.exec('BEGIN');
      try {
        this.db.exec(MIGRATIONS[i]);
        this.db.exec(`PRAGMA user_version = ${i + 1}`);
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    }
  }

  listClients(): ClientRecord[] {
    const rows = this.db.prepare('SELECT * FROM clients ORDER BY name COLLATE NOCASE').all() as unknown as ClientRow[];
    return rows.map(toRecord);
  }

  getClient(id: string): ClientRecord {
    const row = this.db.prepare('SELECT * FROM clients WHERE id = ?').get(id) as unknown as ClientRow | undefined;
    if (!row) throw new Error('Cliente non trovato');
    return toRecord(row);
  }

  addClient(name: string): ClientRecord {
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO clients (id, name, partition, created_at) VALUES (?, ?, ?, ?)')
      .run(id, name, `persist:tenant-${id}`, new Date().toISOString());
    return this.getClient(id);
  }

  updateClient(id: string, patch: Partial<Omit<ClientRecord, 'id' | 'partition' | 'createdAt'>>): ClientRecord {
    const sets: string[] = [];
    const values: (string | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      const col = COLUMNS[k];
      if (!col) continue;
      sets.push(`${col} = ?`);
      values.push(v === undefined ? null : String(v));
    }
    if (sets.length) this.db.prepare(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    return this.getClient(id);
  }

  removeClient(id: string) {
    this.db.prepare('DELETE FROM clients WHERE id = ?').run(id);
  }

  addSnapshot(clientId: string, kind: SnapshotKind, takenAt: string, durationMs: number, data: unknown): number {
    const r = this.db
      .prepare('INSERT INTO snapshots (client_id, kind, taken_at, duration_ms, data) VALUES (?, ?, ?, ?, ?)')
      .run(clientId, kind, takenAt, durationMs, JSON.stringify(data));
    return Number(r.lastInsertRowid);
  }

  /** Ultimo snapshot di un tipo per cliente. */
  latestSnapshot<T>(clientId: string, kind: SnapshotKind): { id: number; data: T } | undefined {
    const row = this.db
      .prepare('SELECT id, data FROM snapshots WHERE client_id = ? AND kind = ? ORDER BY taken_at DESC LIMIT 1')
      .get(clientId, kind) as { id: number; data: string } | undefined;
    return row ? { id: row.id, data: JSON.parse(row.data) as T } : undefined;
  }

  getSetting(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  setSetting(key: string, value: string) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  prices(): Record<string, number> {
    const rows = this.db.prepare('SELECT part, price FROM sku_prices').all() as unknown as { part: string; price: number }[];
    return Object.fromEntries(rows.map((r) => [r.part, r.price]));
  }

  setPrice(part: string, price: number | null) {
    if (price == null) this.db.prepare('DELETE FROM sku_prices WHERE part = ?').run(part);
    else this.db.prepare('INSERT INTO sku_prices (part, price) VALUES (?, ?) ON CONFLICT(part) DO UPDATE SET price = excluded.price').run(part, price);
  }
}
