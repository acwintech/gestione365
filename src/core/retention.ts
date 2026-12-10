// Quali snapshot tenere. Ogni aggiornamento salva i dati grezzi completi: senza pulizia il database
// cresce di continuo. Trend e stime NON dipendono dagli snapshot (usano mailbox_history, che resta).
//
// Per ogni cliente e tipo, contando dall'ULTIMO snapshot di quel cliente (non da oggi: un cliente non
// aggiornato da mesi non perde il confronto «cosa è cambiato»):
// - tutto ciò che sta entro RECENT_DAYS dall'ultimo;
// - più vecchio: l'ultimo di ogni mese, come archivio.

export const RETENTION_RECENT_DAYS = 31;

export interface SnapshotMeta {
  id: number;
  clientId: string;
  kind: string;
  takenAt: string;
}

/** Id degli snapshot da cancellare. */
export function snapshotsToPrune(rows: SnapshotMeta[], recentDays = RETENTION_RECENT_DAYS): number[] {
  const groups = new Map<string, SnapshotMeta[]>();
  for (const r of rows) {
    const k = `${r.clientId}\u0000${r.kind}`;
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  const out: number[] = [];
  for (const g of groups.values()) {
    g.sort((a, b) => (a.takenAt < b.takenAt ? 1 : a.takenAt > b.takenAt ? -1 : b.id - a.id)); // dal più recente
    const cutoff = Date.parse(g[0].takenAt) - recentDays * 86_400_000;
    const monthsKept = new Set<string>();
    for (const r of g) {
      if (Date.parse(r.takenAt) >= cutoff) continue;
      const month = r.takenAt.slice(0, 7);
      if (monthsKept.has(month)) out.push(r.id);
      else monthsKept.add(month); // il primo che si incontra è l'ultimo del mese
    }
  }
  return out.sort((a, b) => a - b);
}
