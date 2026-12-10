import { describe, expect, it } from 'vitest';
import { evaluate } from './mailboxes';
import { sampleSnapshot } from './sample';
import { mailboxesCsv } from './csv';
import { mailboxReportHtml } from './report-html';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const report = () => evaluate(sampleSnapshot(NOW), undefined, NOW);

describe('CSV', () => {
  const csv = mailboxesCsv(report());
  const lines = csv.replace(/^﻿/, '').trim().split('\r\n');
  it('BOM, separatore «;», una riga per casella più l’intestazione', () => {
    expect(csv.startsWith('﻿')).toBe(true);
    expect(lines).toHaveLength(12);
    expect(lines[0].split(';')[0]).toBe('Stato');
  });
  it('virgola decimale e virgolette dove servono', () => {
    const bruno = lines.find((l) => l.includes('Bruno Verdi'))!;
    expect(bruno).toContain(';47,00;50,00;94,0;');
    const ivo = lines.find((l) => l.includes('Ivo Bassi'))!;
    expect(ivo.split(';')[0]).toBe('Critico');
  });
});

describe('report HTML per il PDF', () => {
  const html = mailboxReportHtml({
    client: { name: 'Studio <Esempio> & Soci', tenantDomain: 'studioesempio.onmicrosoft.com' },
    report: report(),
    generatedAt: new Date(NOW),
  });
  it('fa l’escape dei dati', () => {
    expect(html).toContain('Studio &lt;Esempio&gt; &amp; Soci');
    expect(html).not.toContain('<Esempio>');
  });
  it('verdetto, «Da sistemare» con tutte le caselle critiche e in attenzione, dettaglio completo', () => {
    expect(html).toContain('4 caselle da sistemare subito');
    expect(html.match(/class="fix__item"/g)).toHaveLength(9);
    expect(html.match(/<tr class="(has-notes)?">/g)).toHaveLength(11);
    expect(html).toContain('Policy con tag rotto');
  });
  it('tutto in regola: niente sezione «Da sistemare»', () => {
    const s = sampleSnapshot(NOW);
    s.exo.mailboxes = s.exo.mailboxes.filter((m) => m.id === 'u1' || m.id === 's3');
    const h = mailboxReportHtml({ client: { name: 'X' }, report: evaluate(s, undefined, NOW) });
    expect(h).toContain('Tutte le 2 caselle sono in regola');
    expect(h).not.toContain('Da sistemare</h2>');
  });
});
