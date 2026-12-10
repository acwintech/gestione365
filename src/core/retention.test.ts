import { describe, expect, it } from 'vitest';
import { snapshotsToPrune, type SnapshotMeta } from './retention';

let n = 0;
const s = (takenAt: string, clientId = 'a', kind = 'mailboxes'): SnapshotMeta => ({ id: ++n, clientId, kind, takenAt });

describe('snapshotsToPrune', () => {
  it('tiene tutto nell’ultimo mese', () => {
    const rows = [s('2026-12-10T10:00:00Z'), s('2026-12-01T10:00:00Z'), s('2026-11-12T10:00:00Z')];
    expect(snapshotsToPrune(rows)).toEqual([]);
  });

  it('prima dell’ultimo mese tiene solo l’ultimo di ogni mese', () => {
    const keep = [s('2026-12-10T10:00:00Z'), s('2026-10-30T09:00:00Z'), s('2026-09-15T09:00:00Z')];
    const drop = [s('2026-10-01T09:00:00Z'), s('2026-10-20T09:00:00Z'), s('2026-09-02T09:00:00Z')];
    expect(snapshotsToPrune([...keep, ...drop])).toEqual(drop.map((r) => r.id).sort((a, b) => a - b));
  });

  it('conta dall’ultimo snapshot del cliente, non da oggi', () => {
    // cliente fermo da mesi: gli ultimi giorni prima dell'ultimo aggiornamento restano tutti
    const rows = [s('2025-03-20T10:00:00Z'), s('2025-03-19T10:00:00Z'), s('2025-03-01T10:00:00Z')];
    expect(snapshotsToPrune(rows)).toEqual([]);
  });

  it('ogni cliente e ogni tipo per conto suo', () => {
    const a = [s('2026-12-10T10:00:00Z', 'a'), s('2026-06-01T10:00:00Z', 'a'), s('2026-06-20T10:00:00Z', 'a')];
    const b = [s('2026-06-25T10:00:00Z', 'b')];
    const t = [s('2026-12-10T10:00:00Z', 'a', 'tenant'), s('2026-06-05T10:00:00Z', 'a', 'tenant')];
    expect(snapshotsToPrune([...a, ...b, ...t])).toEqual([a[1].id]);
  });
});
