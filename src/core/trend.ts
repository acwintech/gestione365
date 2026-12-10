// Trend di occupazione di una casella dallo storico degli aggiornamenti: crescita al mese e stima di
// quando si riempie. TypeScript puro, testato in trend.test.ts.

const DAY = 86_400_000;
/** Si guardano gli ultimi sei mesi: una crescita di due anni fa non dice cosa succede adesso. */
export const TREND_WINDOW_DAYS = 180;
/** Sotto una settimana di storico la pendenza è rumore (un allegato grande, una pulizia). */
export const TREND_MIN_SPAN_DAYS = 7;
/** Oltre cinque anni la stima non serve a nessuno. */
const FORECAST_MAX_DAYS = 5 * 365;
const SERIES_MAX_POINTS = 30;

/** Una rilevazione di una casella (tabella mailbox_history). */
export interface HistoryPoint {
  t: string;
  primary: number | null;
  archive: number | null;
}
/** Rilevazioni per id della casella, dalla più vecchia. */
export type MailboxHistory = ReadonlyMap<string, HistoryPoint[]>;

export interface Trend {
  /** Byte al mese (30 giorni); negativo se la casella si sta svuotando. */
  perMonth: number;
  /** Giorni al riempimento di questo passo. null = non cresce, quota ignota o stima oltre cinque anni. */
  daysToFull: number | null;
  fullAt: string | null;
  /** Giorni di storico su cui è calcolato. */
  spanDays: number;
  /** Le ultime rilevazioni, per il grafico. */
  series: { t: string; bytes: number }[];
}

/**
 * Retta ai minimi quadrati sulle rilevazioni degli ultimi sei mesi fino ad `at`.
 * null = storico insufficiente (meno di due rilevazioni o meno di una settimana).
 */
export function trend(points: { t: string; bytes: number | null }[], quota: number | null, at: number): Trend | null {
  const pts: { x: number; t: string; bytes: number }[] = [];
  for (const p of points) {
    const ms = Date.parse(p.t);
    if (p.bytes != null && ms <= at && ms >= at - TREND_WINDOW_DAYS * DAY) pts.push({ x: ms / DAY, t: p.t, bytes: p.bytes });
  }
  pts.sort((a, b) => a.x - b.x);
  if (pts.length < 2) return null;
  const span = pts[pts.length - 1].x - pts[0].x;
  if (span < TREND_MIN_SPAN_DAYS) return null;

  const meanX = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const meanY = pts.reduce((s, p) => s + p.bytes, 0) / pts.length;
  let sxy = 0;
  let sxx = 0;
  for (const p of pts) {
    sxy += (p.x - meanX) * (p.bytes - meanY);
    sxx += (p.x - meanX) ** 2;
  }
  const perDay = sxy / sxx;

  const last = pts[pts.length - 1];
  let daysToFull: number | null = null;
  if (perDay > 0 && quota != null && quota > 0) {
    const days = Math.max(0, Math.ceil((quota - last.bytes) / perDay));
    if (days <= FORECAST_MAX_DAYS) daysToFull = days;
  }
  return {
    perMonth: Math.round(perDay * 30),
    daysToFull,
    fullAt: daysToFull == null ? null : new Date(Date.parse(last.t) + daysToFull * DAY).toISOString(),
    spanDays: Math.round(span),
    series: pts.slice(-SERIES_MAX_POINTS).map(({ t, bytes }) => ({ t, bytes })),
  };
}
