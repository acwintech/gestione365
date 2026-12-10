import { describe, expect, it } from 'vitest';
import { trend } from './trend';
import { evaluate } from './mailboxes';
import { sampleHistory, sampleSnapshot } from './sample';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const DAY = 86_400_000;
const GB = 1024 ** 3;
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
/** Rilevazioni: [giorni fa, GB]. */
const pts = (...p: [number, number | null][]) => p.map(([d, gb]) => ({ t: at(d), bytes: gb == null ? null : gb * GB }));

describe('trend', () => {
  it('crescita costante: GB al mese e giorni al riempimento', () => {
    const t = trend(pts([60, 40], [30, 43], [0, 46]), 50 * GB, NOW)!;
    expect(t.perMonth).toBe(3 * GB);
    expect(t.daysToFull).toBe(40);
    expect(t.fullAt).toBe(new Date(NOW + 40 * DAY).toISOString());
    expect(t.spanDays).toBe(60);
    expect(t.series).toHaveLength(3);
  });
  it('usa la retta su tutte le rilevazioni, non solo la prima e l’ultima', () => {
    // un picco isolato a metà non raddoppia la stima
    const steady = trend(pts([90, 10], [60, 11], [30, 12], [0, 13]), 50 * GB, NOW)!;
    const spike = trend(pts([90, 10], [60, 11], [30, 20], [0, 13]), 50 * GB, NOW)!;
    expect(steady.perMonth).toBe(1 * GB);
    expect(spike.perMonth / GB).toBeCloseTo(1.8, 5);
  });
  it('meno di due rilevazioni o meno di una settimana: nessun trend', () => {
    expect(trend(pts([0, 10]), 50 * GB, NOW)).toBeNull();
    expect(trend(pts([6, 10], [0, 12]), 50 * GB, NOW)).toBeNull();
    expect(trend(pts([7, 10], [0, 12]), 50 * GB, NOW)).not.toBeNull();
    expect(trend(pts([30, null], [0, 12]), 50 * GB, NOW)).toBeNull();
  });
  it('casella ferma o che si svuota: nessuna stima di riempimento', () => {
    expect(trend(pts([30, 10], [0, 10]), 50 * GB, NOW)).toMatchObject({ perMonth: 0, daysToFull: null, fullAt: null });
    expect(trend(pts([30, 12], [0, 10]), 50 * GB, NOW)).toMatchObject({ perMonth: -2 * GB, daysToFull: null });
  });
  it('quota ignota, o riempimento oltre cinque anni: crescita sì, stima no', () => {
    expect(trend(pts([30, 10], [0, 11]), null, NOW)).toMatchObject({ perMonth: 1 * GB, daysToFull: null });
    expect(trend(pts([30, 10], [0, 10.1]), 100 * GB, NOW)!.daysToFull).toBeNull();
  });
  it('già oltre la quota: piena da subito', () => {
    expect(trend(pts([30, 49], [0, 51]), 50 * GB, NOW)!.daysToFull).toBe(0);
  });
  it('ignora le rilevazioni più vecchie di sei mesi e quelle successive al momento valutato', () => {
    // un anno fa era a 40 GB, poi è stata svuotata: conta solo la crescita recente
    const t = trend(pts([365, 40], [60, 10], [0, 12], [-5, 30]), 50 * GB, NOW)!;
    expect(t.perMonth).toBe(1 * GB);
    expect(t.series).toHaveLength(2);
  });
  it('per il grafico restano le ultime 30 rilevazioni', () => {
    const many = Array.from({ length: 45 }, (_, i): [number, number] => [44 - i, 10 + i * 0.1]);
    const t = trend(pts(...many), 50 * GB, NOW)!;
    expect(t.series).toHaveLength(30);
    expect(t.series[29].t).toBe(at(0));
  });
});

describe('caselle con lo storico (tenant di esempio)', () => {
  const snap = sampleSnapshot(NOW);
  const report = evaluate(snap, { now: NOW, history: sampleHistory(snap) });
  const row = (id: string) => report.rows.find((r) => r.id === id)!;

  it('Carla Neri cresce di 3 GB al mese e si riempie tra 75 giorni: segnalata', () => {
    expect(row('u3').growth.primary).toMatchObject({ perMonth: 3 * GB, daysToFull: 75, spanDays: 150 });
    const issue = row('u3').issues.find((i) => i.code === 'fill-soon')!;
    expect(issue.sev).toBe('warn');
    expect(issue.text).toContain('tra 75 giorni');
    expect(issue.text).toContain('3 GB al mese');
  });
  it('una casella già critica non riceve anche la stima; una lontana dal riempirsi nemmeno', () => {
    // Bruno Verdi è al 94%: lo dice già «primary-full»
    expect(row('u2').growth.primary!.daysToFull).toBe(60);
    expect(row('u2').issues.map((i) => i.code)).not.toContain('fill-soon');
    expect(row('u1').growth.primary!.daysToFull).toBeNull(); // 42 GB liberi a 0,2 GB al mese: oltre cinque anni
    expect(row('u1').status).toBe('ok');
  });
  it('archivio: crescita calcolata, stima solo senza auto-expanding ed entro la soglia', () => {
    // «Studio»: archivio 80 GB su 100, +2 GB al mese → 300 giorni: oltre i 90 della soglia
    expect(row('s2').growth.archive).toMatchObject({ perMonth: 2 * GB, daysToFull: 300 });
    expect(row('s2').issues.map((i) => i.code)).not.toContain('archive-fill-soon');
    const wide = evaluate(snap, { now: NOW, history: sampleHistory(snap), thresholds: { ...report.thresholds, fillDays: 365 } });
    expect(wide.rows.find((r) => r.id === 's2')!.issues.map((i) => i.code)).toContain('archive-fill-soon');
    expect(row('u2').growth.archive).toBeNull(); // senza archivio
  });
  it('riepilogo: crescita complessiva e caselle che si riempiono presto', () => {
    expect(report.summary.fillSoon).toBe(1);
    expect(report.summary.growthPerMonth! / GB).toBeCloseTo(6.3, 5);
  });
  it('senza storico: nessuna crescita, nessuna stima, stessi stati di prima', () => {
    const bare = evaluate(snap, { now: NOW });
    expect(bare.rows.every((r) => r.growth.primary === null && r.growth.archive === null)).toBe(true);
    expect(bare.summary).toMatchObject({ growthPerMonth: null, fillSoon: 0 });
    expect(bare.rows.map((r) => r.status)).toEqual(report.rows.map((r) => r.status));
  });
  it('la rilevazione dello snapshot non viene contata due volte se è già nello storico', () => {
    const history = sampleHistory(snap);
    for (const m of snap.exo.mailboxes) history.get(m.id)!.push({ t: snap.takenAt, primary: m.primaryBytes, archive: m.archiveBytes });
    const again = evaluate(snap, { now: NOW, history });
    expect(again.rows.find((r) => r.id === 'u3')!.growth.primary!.series).toHaveLength(6);
  });
});
