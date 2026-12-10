import { describe, expect, it } from 'vitest';
import { mailboxChanges, tenantChanges } from './changes';
import { clientLight } from './overview';
import { evaluate } from './mailboxes';
import { evaluateTenantData, summarizeTenant, type TenantSummary } from './tenant';
import { samplePreviousSnapshot, samplePreviousTenantSnapshot, sampleSnapshot, sampleTenantSnapshot } from './sample';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const DAY = 86_400_000;
const texts = (c: { sev: string; text: string }[]) => c.map((x) => `${x.sev}: ${x.text}`);

describe('cosa è cambiato — caselle', () => {
  it('nuova casella, nuovo inoltro (da guardare), Retention Hold', () => {
    expect(texts(mailboxChanges(samplePreviousSnapshot(NOW), sampleSnapshot(NOW)))).toEqual([
      'info: Nuova casella: Info (info@studioesempio.it)',
      'info: Retention Hold attivato su Dario Galli',
      'warn: Nuovo inoltro su Franco Testa: verso franco.testa@gmail.com',
    ]);
  });
  it('nessuna differenza tra due aggiornamenti uguali, anche se crescono solo i byte', () => {
    const later = sampleSnapshot(NOW);
    for (const m of later.exo.mailboxes) m.primaryBytes = (m.primaryBytes ?? 0) + 1024 ** 3;
    expect(mailboxChanges(sampleSnapshot(NOW - DAY), later)).toEqual([]);
  });
  it('inoltro cambiato o tolto, casella diventata condivisa, archivio attivato, policy cambiata, casella rimossa', () => {
    const before = sampleSnapshot(NOW - DAY);
    const after = sampleSnapshot(NOW);
    const m = (id: string) => after.exo.mailboxes.find((x) => x.id === id)!;
    m('u6').forwardingSmtp = 'smtp:Altro@Esempio.com';
    Object.assign(m('u2'), { type: 'SharedMailbox', archive: true });
    m('u3').retentionPolicy = null;
    before.exo.mailboxes.find((x) => x.id === 'u1')!.forwarding = { name: 'Segreteria', smtp: 'segreteria@studioesempio.it', type: 'SharedMailbox' };
    after.exo.mailboxes = after.exo.mailboxes.filter((x) => x.id !== 's3');
    expect(texts(mailboxChanges(before, after))).toEqual([
      'info: Casella non più presente: Info (info@studioesempio.it)',
      'info: Inoltro tolto da Anna Rossi (era verso segreteria@studioesempio.it)',
      'info: Bruno Verdi è diventata una casella condivisa',
      'info: Archivio attivato su Bruno Verdi',
      'info: Policy di conservazione di Carla Neri: da Retention Policy Standard a predefinita',
      'warn: Inoltro di Franco Testa cambiato: da franco.testa@gmail.com a Altro@Esempio.com',
    ]);
  });
  it('lo stesso inoltro scritto con maiuscole diverse non è un cambiamento', () => {
    const after = sampleSnapshot(NOW);
    after.exo.mailboxes.find((x) => x.id === 'u6')!.forwardingSmtp = 'SMTP:Franco.Testa@Gmail.com';
    expect(mailboxChanges(sampleSnapshot(NOW - DAY), after)).toEqual([]);
  });
  it('il report porta i cambiamenti e la data del confronto; senza precedente è null', () => {
    const prev = samplePreviousSnapshot(NOW);
    const r = evaluate(sampleSnapshot(NOW), { now: NOW, previous: prev });
    expect(r.changes).toMatchObject({ since: prev.takenAt });
    expect(r.changes!.items).toHaveLength(3);
    expect(evaluate(sampleSnapshot(NOW), { now: NOW }).changes).toBeNull();
  });
});

describe('cosa è cambiato — tenant', () => {
  it('nuovo Global Admin, nuova app, SMTP AUTH riattivato (da guardare); utenti e licenze (per conoscenza)', () => {
    expect(texts(tenantChanges(samplePreviousTenantSnapshot(NOW), sampleTenantSnapshot(NOW)))).toEqual([
      'warn: Nuovo Global Admin: anna.rossi@studioesempio.it',
      'warn: Nuova app di terze parti: PDF Merger Free (Mail.Read, offline_access)',
      'info: Nuovo ospite: Consulente esterno (consulente_esterno.example#EXT#@studioesempio.onmicrosoft.com)',
      'info: Account disattivato: Giulia Marchi (ex)',
      'info: Microsoft 365 Business Standard: licenze da 8 a 10',
      'warn: SMTP AUTH riattivato per il tenant',
    ]);
  });
  it('due aggiornamenti uguali: niente', () => {
    expect(tenantChanges(sampleTenantSnapshot(NOW - DAY), sampleTenantSnapshot(NOW))).toEqual([]);
  });
  it('una parte non letta in uno dei due aggiornamenti non si confronta', () => {
    const before = sampleTenantSnapshot(NOW - DAY);
    const after = sampleTenantSnapshot(NOW);
    Object.assign(after.graph, { admins: null, apps: null, users: null, caPolicies: null });
    after.exo = null;
    after.dns[1].txt = { records: [], error: 'ETIMEOUT' };
    expect(tenantChanges(before, after)).toEqual([]);
    expect(tenantChanges(after, before)).toEqual([]);
  });
  it('sicurezza: Security Defaults spenti, policy disattivata o eliminata, MFA persa, permessi nuovi a un’app, abbonamento scaduto', () => {
    const before = sampleTenantSnapshot(NOW - DAY);
    const after = sampleTenantSnapshot(NOW);
    before.graph.securityDefaults = true;
    after.graph.caPolicies![0].state = 'disabled';
    after.graph.caPolicies = after.graph.caPolicies!.filter((p) => p.id !== 'ca-3');
    after.graph.mfa!.find((m) => m.id === 'u2')!.registered = false;
    after.graph.apps![2].adminScopes.push('Mail.ReadWrite');
    Object.assign(after.graph.skus![1], { enabled: 0, warning: 2, status: 'Warning' });
    after.graph.users!.find((u) => u.id === 'u3')!.licenses.push({ skuId: 'sku-eoa', disabledPlans: [] });
    expect(texts(tenantChanges(before, after))).toEqual([
      'warn: Security Defaults disattivati',
      'warn: Policy di accesso condizionale eliminata: Accesso solo dall’Italia',
      'warn: Policy di accesso condizionale non più attiva: MFA per tutti',
      'warn: bruno.verdi@studioesempio.it non ha più metodi MFA registrati',
      'warn: Gestionale Studio ha ricevuto nuovi permessi: Mail.ReadWrite',
      'info: Carla Neri: assegnata Exchange Online Archiving for Exchange Online',
      'warn: Exchange Online (Plan 2): stato da Enabled a Warning',
    ]);
  });
  it('DNS: un record SPF o DMARC cambiato è da guardare; lo stesso MX in maiuscolo no', () => {
    const before = sampleTenantSnapshot(NOW - DAY);
    const after = sampleTenantSnapshot(NOW);
    after.dns[0].txt.records = ['MS=ms12345678', 'v=spf1 include:spf.protection.outlook.com include:altro.example -all'];
    after.dns[0].dmarc.records = ['v=DMARC1; p=none'];
    after.dns[0].mx.records = after.dns[0].mx.records.map((r) => ({ ...r, exchange: `${r.exchange.toUpperCase()}.` }));
    after.dns[1].txt.records = [...after.dns[1].txt.records, 'verifica-qualcosa=1']; // un TXT che non è SPF
    expect(texts(tenantChanges(before, after))).toEqual(['warn: DNS di studioesempio.it: SPF, DMARC cambiati']);
  });
  it('il riepilogo conta i cambiamenti da guardare e trova il prossimo rinnovo', () => {
    const d = evaluateTenantData(sampleTenantSnapshot(NOW), { now: NOW, previous: samplePreviousTenantSnapshot(NOW) });
    expect(d.changes!.items).toHaveLength(6);
    // Visio scade tra 18 giorni; Power BI (12 giorni) è una prova gratuita e non conta
    expect(summarizeTenant(d)).toMatchObject({ changes: 3, nextRenewal: { name: 'Visio Plan 2', days: 18 }, licenseCrit: 2, nd: 0, accepted: 0 });
  });
});

describe('semaforo del cliente', () => {
  const fresh = new Date(NOW - DAY).toISOString();
  const boxes = (over: Partial<{ takenAt: string; crit: number; warn: number; changes: number }> = {}) => ({ takenAt: fresh, crit: 0, warn: 0, changes: 0, ...over });
  const tenant = (over: Partial<TenantSummary> = {}): TenantSummary => ({ takenAt: fresh, availableLicenses: 0, wastedLicenses: 0, monthlyWaste: null, crit: 0, warn: 0, nd: 0, licenseCrit: 0, licenseWarn: 0, accepted: 0, changes: 0, nextRenewal: null, ...over });
  const light = (...a: Parameters<typeof clientLight>) => clientLight(a[0], a[1], a[2], NOW);

  it('verde solo con caselle e tenant letti di recente e nulla da segnalare', () => {
    expect(light('collegato', boxes(), tenant())).toEqual({ light: 'ok', reasons: [] });
  });
  it('rosso se c’è un critico da qualsiasi parte; i motivi vanno dal più grave', () => {
    expect(light('collegato', boxes({ crit: 2, warn: 1 }), tenant({ warn: 3 }))).toEqual({
      light: 'crit',
      reasons: ['2 caselle critiche', '1 casella da attenzionare', '3 controlli del tenant da migliorare'],
    });
    expect(light('collegato', boxes(), tenant({ crit: 1 })).light).toBe('crit');
    expect(light('collegato', boxes(), tenant({ licenseCrit: 1 })).light).toBe('crit');
  });
  it('ambra: avvisi, cambiamenti da guardare, accesso da rinnovare, dati vecchi o letti a metà', () => {
    expect(light('collegato', boxes({ warn: 1 }), tenant()).light).toBe('warn');
    expect(light('collegato', boxes({ changes: 1 }), tenant({ changes: 2 })).reasons).toEqual(['3 cambiamenti da guardare']);
    expect(light('da-ricollegare', boxes(), tenant())).toEqual({ light: 'warn', reasons: ['accesso da rinnovare'] });
    expect(light('collegato', boxes({ takenAt: new Date(NOW - 20 * DAY).toISOString() }), tenant()).reasons).toEqual(['caselle non aggiornate da 20 giorni']);
    expect(light('collegato', boxes({ takenAt: new Date(NOW - 14 * DAY).toISOString() }), tenant()).light).toBe('ok');
    expect(light('collegato', boxes(), undefined).reasons).toEqual(['licenze e tenant mai letti']);
    expect(light('collegato', undefined, tenant()).reasons).toEqual(['caselle mai lette']);
  });
  it('grigio: mai collegato o mai aggiornato', () => {
    expect(light('nuovo', undefined, undefined)).toEqual({ light: 'nd', reasons: ['mai collegato'] });
    expect(light('collegato', undefined, undefined)).toEqual({ light: 'nd', reasons: ['mai aggiornato'] });
    expect(light('da-ricollegare', undefined, undefined)).toEqual({ light: 'warn', reasons: ['accesso da rinnovare', 'mai aggiornato'] });
  });
});
