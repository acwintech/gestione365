// SQLite locale (node:sqlite, integrato in Electron: nessun modulo nativo da ricompilare).
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Client, ClientStatus, ConsoleLogEntry, Thresholds } from '@shared/types';
import { resolveThresholds } from '@core/mailboxes';
import type { Acceptance } from '@core/accept';
import type { HistoryPoint } from '@core/trend';
import { BASELINE_MIN_AGE_MS } from '@core/changes';
import type { OnboardingItem, OnboardingPatch, OnboardingRow } from '@core/onboarding';
import { snapshotsToPrune, type SnapshotMeta } from '@core/retention';

/** Una riga di storico per ogni casella di uno snapshot delle caselle (JSON1 di SQLite). */
const HISTORY_FROM_SNAPSHOTS = `
  INSERT OR IGNORE INTO mailbox_history (client_id, mailbox_id, taken_at, primary_bytes, archive_bytes)
  SELECT s.client_id, json_extract(m.value, '$.id'), s.taken_at, json_extract(m.value, '$.primaryBytes'), json_extract(m.value, '$.archiveBytes')
  FROM snapshots s, json_each(s.data, '$.exo.mailboxes') m
  WHERE s.kind = 'mailboxes' AND json_extract(m.value, '$.id') IS NOT NULL`;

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
  // v4 — storico compatto delle caselle (trend senza rileggere gli snapshot), segnalazioni accettate con
  // nota, soglie per cliente. Lo storico parte dagli snapshot già salvati.
  `CREATE TABLE mailbox_history (
     client_id     TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
     mailbox_id    TEXT NOT NULL,
     taken_at      TEXT NOT NULL,
     primary_bytes INTEGER,
     archive_bytes INTEGER,
     PRIMARY KEY (client_id, mailbox_id, taken_at)
   ) WITHOUT ROWID;
   CREATE TABLE accepted_issues (
     client_id   TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
     key         TEXT NOT NULL,
     fp          TEXT NOT NULL,
     note        TEXT NOT NULL,
     accepted_at TEXT NOT NULL,
     PRIMARY KEY (client_id, key)
   ) WITHOUT ROWID;
   ALTER TABLE clients ADD COLUMN thresholds TEXT;
   ${HISTORY_FROM_SNAPSHOTS};`,
  // v5 — registro dei comandi della console: cosa è stato eseguito su quale cliente, quando, con che esito
  `CREATE TABLE console_log (
     id        INTEGER PRIMARY KEY AUTOINCREMENT,
     client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
     at        TEXT NOT NULL,
     mode      TEXT NOT NULL,
     command   TEXT NOT NULL,
     ok        INTEGER NOT NULL,
     summary   TEXT NOT NULL,
     action    TEXT
   );
   CREATE INDEX console_log_client ON console_log (client_id, at DESC);`,
  // v6 — quali comandi del registro modificavano (JSON dei cmdlet); NULL = registrato prima, non si sa
  `ALTER TABLE console_log ADD COLUMN writes TEXT;`,
  // v7 — relazione GDAP con cui si entra nel cliente (account partner); NULL = login con un admin del cliente
  `ALTER TABLE clients ADD COLUMN gdap_id TEXT;`,
  // v8 — clienti da portare su GDAP (Accesso partner › Da collegare): chi ha la 2FA dell'amministratore e una nota
  `CREATE TABLE onboarding (
     tenant_id  TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     domain     TEXT NOT NULL,
     owner      TEXT NOT NULL DEFAULT '',
     note       TEXT NOT NULL DEFAULT '',
     added_by   TEXT NOT NULL,
     added_at   TEXT NOT NULL,
     updated_by TEXT,
     updated_at TEXT
   ) WITHOUT ROWID;`,
  // v9 — l'amministratore del cliente quando non è admin@dominio ('' = quello)
  `ALTER TABLE onboarding ADD COLUMN admin TEXT NOT NULL DEFAULT '';`,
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
  /** JSON delle soglie personalizzate, o NULL. */
  thresholds: string | null;
  gdap_id: string | null;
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
    thresholds: r.thresholds ? resolveThresholds(JSON.parse(r.thresholds)) : undefined,
    gdapId: u(r.gdap_id),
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
  gdapId: 'gdap_id',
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

  /** Chiude il database (il portale allo spegnimento: il WAL confluisce nel file). */
  close() {
    this.db.close();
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

  /** Soglie del cliente; null = quelle predefinite. */
  setThresholds(id: string, t: Thresholds | null): ClientRecord {
    this.db.prepare('UPDATE clients SET thresholds = ? WHERE id = ?').run(t ? JSON.stringify(t) : null, id);
    return this.getClient(id);
  }

  /** Salva lo snapshot e, per le caselle, aggiunge le sue rilevazioni allo storico. */
  addSnapshot(clientId: string, kind: SnapshotKind, takenAt: string, durationMs: number, data: unknown): number {
    this.db.exec('BEGIN');
    try {
      const r = this.db
        .prepare('INSERT INTO snapshots (client_id, kind, taken_at, duration_ms, data) VALUES (?, ?, ?, ?, ?)')
        .run(clientId, kind, takenAt, durationMs, JSON.stringify(data));
      const id = Number(r.lastInsertRowid);
      if (kind === 'mailboxes') this.db.prepare(`${HISTORY_FROM_SNAPSHOTS} AND s.id = ?`).run(id);
      this.db.exec('COMMIT');
      this.pruneSnapshots({ clientId });
      return id;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * Cancella gli snapshot che non servono più (regola in core/retention.ts). Lo storico dei trend resta.
   * `clientId` limita la pulizia a un cliente (dopo un aggiornamento); `compact` restituisce lo spazio al disco.
   */
  pruneSnapshots(opts: { clientId?: string; compact?: boolean } = {}): number {
    const rows = (
      opts.clientId
        ? this.db.prepare('SELECT id, client_id AS clientId, kind, taken_at AS takenAt FROM snapshots WHERE client_id = ?').all(opts.clientId)
        : this.db.prepare('SELECT id, client_id AS clientId, kind, taken_at AS takenAt FROM snapshots').all()
    ) as unknown as SnapshotMeta[];
    const ids = snapshotsToPrune(rows);
    if (!ids.length) return 0;
    const del = this.db.prepare('DELETE FROM snapshots WHERE id = ?');
    this.db.exec('BEGIN');
    try {
      for (const id of ids) del.run(id);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    if (opts.compact) this.db.exec('VACUUM');
    return ids.length;
  }

  /** Ultimo snapshot di un tipo per cliente. */
  latestSnapshot<T>(clientId: string, kind: SnapshotKind): { id: number; data: T } | undefined {
    const row = this.db
      .prepare('SELECT id, data FROM snapshots WHERE client_id = ? AND kind = ? ORDER BY taken_at DESC LIMIT 1')
      .get(clientId, kind) as { id: number; data: string } | undefined;
    return row ? { id: row.id, data: JSON.parse(row.data) as T } : undefined;
  }

  /**
   * Lo snapshot con cui confrontare quello corrente per «cosa è cambiato»: l'ultimo di almeno 20 ore
   * prima; se non c'è ancora, il più vecchio disponibile.
   */
  baselineSnapshot<T>(clientId: string, kind: SnapshotKind, current: { id: number; takenAt: string }): T | undefined {
    const limit = new Date(Date.parse(current.takenAt) - BASELINE_MIN_AGE_MS).toISOString();
    const row = (this.db
      .prepare('SELECT data FROM snapshots WHERE client_id = ? AND kind = ? AND taken_at <= ? ORDER BY taken_at DESC LIMIT 1')
      .get(clientId, kind, limit) ??
      this.db
        .prepare('SELECT data FROM snapshots WHERE client_id = ? AND kind = ? AND id <> ? AND taken_at < ? ORDER BY taken_at ASC LIMIT 1')
        .get(clientId, kind, current.id, current.takenAt)) as { data: string } | undefined;
    return row ? (JSON.parse(row.data) as T) : undefined;
  }

  /** Rilevazioni delle caselle di un cliente da `since` in poi, per id della casella, dalla più vecchia. */
  mailboxHistory(clientId: string, since: string): Map<string, HistoryPoint[]> {
    const rows = this.db
      .prepare('SELECT mailbox_id, taken_at, primary_bytes, archive_bytes FROM mailbox_history WHERE client_id = ? AND taken_at >= ? ORDER BY taken_at')
      .all(clientId, since) as unknown as { mailbox_id: string; taken_at: string; primary_bytes: number | null; archive_bytes: number | null }[];
    const out = new Map<string, HistoryPoint[]>();
    for (const r of rows) {
      const point = { t: r.taken_at, primary: r.primary_bytes, archive: r.archive_bytes };
      const list = out.get(r.mailbox_id);
      if (list) list.push(point);
      else out.set(r.mailbox_id, [point]);
    }
    return out;
  }

  /** Segnalazioni accettate con nota di un cliente, per chiave. */
  accepted(clientId: string): Map<string, Acceptance> {
    const rows = this.db.prepare('SELECT key, fp, note, accepted_at FROM accepted_issues WHERE client_id = ?').all(clientId) as unknown as { key: string; fp: string; note: string; accepted_at: string }[];
    return new Map(rows.map((r) => [r.key, { fp: r.fp, note: r.note, at: r.accepted_at }]));
  }

  accept(clientId: string, key: string, fp: string, note: string) {
    this.db
      .prepare('INSERT INTO accepted_issues (client_id, key, fp, note, accepted_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(client_id, key) DO UPDATE SET fp = excluded.fp, note = excluded.note, accepted_at = excluded.accepted_at')
      .run(clientId, key, fp, note, new Date().toISOString());
  }

  unaccept(clientId: string, key: string) {
    this.db.prepare('DELETE FROM accepted_issues WHERE client_id = ? AND key = ?').run(clientId, key);
  }

  /** Registra un comando della console; restituisce l'id della riga, per scriverne poi l'esito. */
  logCommand(clientId: string, e: ConsoleLogEntry): number {
    const r = this.db
      .prepare('INSERT INTO console_log (client_id, at, mode, command, ok, summary, action, writes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(clientId, e.at, e.mode, e.command, e.ok ? 1 : 0, e.summary, e.action, e.writes ? JSON.stringify(e.writes) : null);
    return Number(r.lastInsertRowid);
  }

  /** L'esito di un comando già registrato (che fino a qui risultava interrotto). */
  finishCommand(logId: number, ok: boolean, summary: string) {
    this.db.prepare('UPDATE console_log SET ok = ?, summary = ? WHERE id = ?').run(ok ? 1 : 0, summary, logId);
  }

  /** Ultimi comandi della console di un cliente, dal più recente. */
  consoleLog(clientId: string, limit = 300): ConsoleLogEntry[] {
    const rows = this.db.prepare('SELECT at, mode, command, ok, summary, action, writes FROM console_log WHERE client_id = ? ORDER BY at DESC, id DESC LIMIT ?').all(clientId, limit) as unknown as {
      at: string;
      mode: ConsoleLogEntry['mode'];
      command: string;
      ok: number;
      summary: string;
      action: string | null;
      writes: string | null;
    }[];
    return rows.map((r) => ({ ...r, ok: r.ok === 1, writes: r.writes === null ? null : (JSON.parse(r.writes) as string[]) }));
  }

  getSetting(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  setSetting(key: string, value: string) {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  onboarding(): OnboardingItem[] {
    return this.db
      .prepare('SELECT tenant_id AS tenantId, name, domain, admin, owner, note, added_at AS addedAt, updated_by AS updatedBy, updated_at AS updatedAt FROM onboarding ORDER BY name COLLATE NOCASE')
      .all()
      .map((r) => ({ ...r })) as unknown as OnboardingItem[];
  }

  /** Quanti aggiunti davvero: chi è già in elenco resta com'è, con la sua nota. */
  addOnboarding(rows: OnboardingRow[], by: string): number {
    const at = new Date().toISOString();
    const add = this.db.prepare('INSERT OR IGNORE INTO onboarding (tenant_id, name, domain, added_by, added_at) VALUES (?, ?, ?, ?, ?)');
    this.db.exec('BEGIN');
    try {
      const n = rows.reduce((sum, r) => sum + Number(add.run(r.tenantId, r.name, r.domain, by, at).changes), 0);
      this.db.exec('COMMIT');
      return n;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  updateOnboarding(tenantId: string, v: Required<OnboardingPatch>, by: string) {
    this.db.prepare('UPDATE onboarding SET name = ?, admin = ?, owner = ?, note = ?, updated_by = ?, updated_at = ? WHERE tenant_id = ?').run(v.name, v.admin, v.owner, v.note, by, new Date().toISOString(), tenantId);
  }

  removeOnboarding(tenantId: string) {
    this.db.prepare('DELETE FROM onboarding WHERE tenant_id = ?').run(tenantId);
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
