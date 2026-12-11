// Backup dei database del portale: una copia coerente al giorno (VACUUM INTO, si può fare col portale acceso)
// in <DATA_DIR>/backup/AAAA-MM-GG/, tenute le ultime KEEP_DAYS. I token nella copia restano cifrati (la chiave
// è nell'env, non nei dati). Sulla VM lo lancia cron: deploy/gestione365-backup.cron.
//   docker exec gestione365 node backup.ts

import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

export const DATABASES = ['portale.db', 'gestione365.db'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface BackupResult {
  dir: string;
  files: { name: string; bytes: number }[];
  removed: string[];
}

export function backup(dataDir: string, now = new Date(), keepDays = 14): BackupResult {
  const root = path.join(dataDir, 'backup');
  const day = now.toISOString().slice(0, 10);
  const dir = path.join(root, day);
  mkdirSync(dir, { recursive: true });
  const files: BackupResult['files'] = [];
  for (const name of DATABASES) {
    const src = path.join(dataDir, name);
    if (!existsSync(src)) continue;
    const dest = path.join(dir, name);
    rmSync(dest, { force: true }); // VACUUM INTO non sovrascrive: il secondo giro dello stesso giorno rifà la copia
    const db = new DatabaseSync(src, { readOnly: true });
    try {
      db.prepare('VACUUM INTO ?').run(dest);
    } finally {
      db.close();
    }
    files.push({ name, bytes: statSync(dest).size });
  }
  // rotazione: solo le cartelle con nome data, più vecchie di keepDays
  const oldest = new Date(now.getTime() - keepDays * 86_400_000).toISOString().slice(0, 10);
  const removed = readdirSync(root)
    .filter((d) => DAY.test(d) && d < oldest)
    .sort();
  for (const d of removed) rmSync(path.join(root, d), { recursive: true, force: true });
  return { dir, files, removed };
}

if (import.meta.main) {
  const dataDir = process.env.DATA_DIR?.trim() || '/data';
  const keep = Number(process.env.BACKUP_KEEP_DAYS ?? 14);
  try {
    const r = backup(dataDir, new Date(), keep > 0 ? keep : 14);
    console.log(JSON.stringify({ t: new Date().toISOString(), event: 'backup_ok', dir: r.dir, files: r.files, removed: r.removed }));
  } catch (e) {
    console.error(JSON.stringify({ t: new Date().toISOString(), event: 'backup_error', message: (e as Error).message }));
    process.exit(1);
  }
}
