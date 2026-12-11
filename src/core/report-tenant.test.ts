import { describe, expect, it } from 'vitest';
import { evaluate } from './mailboxes';
import { sampleSnapshot, samplePreviousTenantSnapshot, sampleUnlistedTenantSnapshot } from './sample';
import { evaluateTenantData } from './tenant';
import { licensesReportHtml, tenantReportHtml } from './report-tenant';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const client = { name: 'Studio <Esempio> & Soci', tenantDomain: 'studioesempio.onmicrosoft.com' };
const data = (prices?: Record<string, number>) =>
  evaluateTenantData(sampleUnlistedTenantSnapshot(NOW), {
    now: NOW,
    prices,
    mailboxes: evaluate(sampleSnapshot(NOW), { now: NOW }),
    previous: samplePreviousTenantSnapshot(NOW),
  });

describe('report PDF delle licenze', () => {
  const d = data();
  const html = licensesReportHtml({ client, data: d, generatedAt: new Date(NOW) });
  it('documento completo, nome del cliente con i caratteri speciali protetti', () => {
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('Studio &lt;Esempio&gt; &amp; Soci');
    expect(html).not.toContain('<Esempio>');
    expect(html).toContain('Report licenze');
  });
  it('un abbonamento a pagamento per riga e un utente per riga', () => {
    for (const k of d.licenses.skus.filter((x) => !x.free)) expect(html).toContain(k.part);
    for (const u of d.licenses.users) expect(html).toContain(u.upn.replace('@', '@<wbr>'));
  });
  it('senza prezzi niente colonne di spesa; con i prezzi il totale al mese', () => {
    expect(html).not.toContain('<th class="r">Al mese</th>');
    const part = d.licenses.skus.find((x) => !x.free)!.part;
    const priced = licensesReportHtml({ client, data: data({ [part]: 10 }), generatedAt: new Date(NOW) });
    expect(priced).toContain('<th class="r">Al mese</th>');
    expect(priced).toContain('<tfoot>');
  });
});

describe('report PDF del tenant', () => {
  const d = data();
  const html = tenantReportHtml({ client, data: d, generatedAt: new Date(NOW) });
  it('tutti i controlli, ognuno con il suo titolo', () => {
    for (const c of d.tenant.checks) expect(html).toContain(c.title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/’/g, '’'));
  });
  it('i domini di posta con MX, SPF, DKIM e DMARC', () => {
    for (const x of d.tenant.domains.filter((y) => y.dns)) expect(html).toContain(x.name);
    expect(html).toContain('<th>DMARC</th>');
  });
  it('i cambiamenti rispetto all’aggiornamento precedente, se ci sono', () => {
    if (d.changes?.items.some((c) => c.area !== 'caselle')) expect(html).toContain('Cosa è cambiato');
  });
});
