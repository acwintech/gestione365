import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { backup } from './backup.ts';

test('copia i database e tiene solo gli ultimi giorni', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'g365-backup-'));
  try {
    const db = new DatabaseSync(path.join(dir, 'portale.db'));
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('ciao');"); // aperto: come il portale acceso
    for (const d of ['2026-11-01', '2026-11-27', 'altro']) mkdirSync(path.join(dir, 'backup', d), { recursive: true });

    const now = new Date('2026-12-11T03:30:00Z');
    const r = backup(dir, now, 14);
    backup(dir, now, 14); // due volte lo stesso giorno: rifà la copia senza errori
    db.close();

    assert.deepEqual(r.files.map((f) => f.name), ['portale.db']); // gestione365.db non c'è ancora: si salta
    const copy = new DatabaseSync(path.join(dir, 'backup', '2026-12-11', 'portale.db'), { readOnly: true });
    assert.deepEqual({ ...copy.prepare('SELECT x FROM t').get() }, { x: 'ciao' });
    copy.close();
    assert.deepEqual(r.removed, ['2026-11-01']);
    assert.ok(existsSync(path.join(dir, 'backup', '2026-11-27')));
    assert.ok(existsSync(path.join(dir, 'backup', 'altro'))); // non è una data: non si tocca
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
