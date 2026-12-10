import { describe, expect, it } from 'vitest';
import { DEFAULT_THRESHOLDS, evaluate, resolveThresholds } from './mailboxes';
import { evaluateLicenses } from './license-report';
import { evaluateTenant } from './tenant';
import { sampleSnapshot, sampleTenantSnapshot } from './sample';
import type { Acceptance } from './accept';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const AT = '2026-12-01T09:00:00.000Z';
const accept = (...entries: [key: string, fp: string][]) => new Map<string, Acceptance>(entries.map(([key, fp]) => [key, { fp, note: 'Concordato con il titolare', at: AT }]));

describe('accettato con nota — caselle', () => {
  const snap = sampleSnapshot(NOW);
  const open = evaluate(snap, { now: NOW });
  const row = (r: typeof open, id: string) => r.rows.find((x) => x.id === id)!;

  it('ogni segnalazione porta la sua chiave; l’inoltro ha come impronta la destinazione', () => {
    const fwd = row(open, 'u6').issues[0];
    expect(fwd).toMatchObject({ code: 'forward-external', key: 'mailbox:u6:forward-external', fp: 'franco.testa@gmail.com' });
    expect(fwd.accepted).toBeUndefined();
    expect(row(open, 'u2').issues.map((i) => i.key)).toEqual(['mailbox:u2:primary-full', 'mailbox:u2:no-archive-full']);
  });
  it('una segnalazione accettata resta in elenco ma non conta nello stato né nel riepilogo', () => {
    const r = evaluate(snap, { now: NOW, accepted: accept(['mailbox:u6:forward-external', 'franco.testa@gmail.com']) });
    expect(row(open, 'u6').status).toBe('warn');
    expect(row(r, 'u6').status).toBe('info'); // resta «nessuna attività da 120 giorni», che è solo informativa
    expect(row(r, 'u6').issues.find((i) => i.code === 'forward-external')!.accepted).toEqual({ note: 'Concordato con il titolare', at: AT });
    expect(r.summary).toMatchObject({ warn: open.summary.warn - 1, info: open.summary.info + 1, accepted: 1 });
  });
  it('se l’inoltro cambia destinazione l’accettazione non vale più', () => {
    const r = evaluate(snap, { now: NOW, accepted: accept(['mailbox:u6:forward-external', 'altro@esempio.com']) });
    expect(row(r, 'u6').status).toBe('warn');
    expect(row(r, 'u6').issues[0].accepted).toBeUndefined();
  });
  it('accettata una segnalazione su due, lo stato è quello dell’altra; le accettate vanno in fondo', () => {
    const r = evaluate(snap, { now: NOW, accepted: accept(['mailbox:u4:retention-hold', '']) });
    // Dario Galli: Retention Hold (accettato) + archiviazione ferma da 30 giorni
    expect(row(r, 'u4').status).toBe('warn');
    expect(row(r, 'u4').issues.map((i) => [i.code, !!i.accepted])).toEqual([['elc-stale', false], ['retention-hold', true]]);
    const both = evaluate(snap, { now: NOW, accepted: accept(['mailbox:u4:retention-hold', ''], ['mailbox:u4:elc-stale', '']) });
    expect(row(both, 'u4').status).toBe('ok');
  });
  it('un’accettazione di un’altra casella non tocca questa', () => {
    const r = evaluate(snap, { now: NOW, accepted: accept(['mailbox:u1:forward-external', 'franco.testa@gmail.com']) });
    expect(row(r, 'u6').status).toBe('warn');
  });
});

describe('accettato con nota — licenze', () => {
  const snap = sampleTenantSnapshot(NOW);
  const mailboxes = evaluate(sampleSnapshot(NOW), { now: NOW });
  const open = evaluateLicenses(snap, { now: NOW, mailboxes });
  const sku = (r: typeof open, part: string) => r.skus.find((s) => s.part === part)!;

  it('un account disattivato accettato non conta più tra le licenze sprecate', () => {
    const r = evaluateLicenses(snap, { now: NOW, mailboxes, accepted: accept(['user:u7:disabled-licensed', '']) });
    expect(r.users.find((u) => u.id === 'u7')!.status).toBe('ok');
    expect(sku(open, 'O365_BUSINESS_PREMIUM').wasted).toBe(2);
    expect(sku(r, 'O365_BUSINESS_PREMIUM').wasted).toBe(1);
    expect(r.summary).toMatchObject({ wasted: 1, accepted: 1 });
  });
  it('licenze libere: accettate 2, a 3 la segnalazione torna aperta', () => {
    const accepted = accept(['sku:O365_BUSINESS_PREMIUM:sku-available', '2']);
    const r = evaluateLicenses(snap, { now: NOW, mailboxes, accepted });
    expect(sku(r, 'O365_BUSINESS_PREMIUM').issues.find((i) => i.code === 'sku-available')!.accepted).toBeDefined();
    const more = sampleTenantSnapshot(NOW);
    more.graph.skus![0].enabled = 11;
    const r2 = evaluateLicenses(more, { now: NOW, mailboxes, accepted });
    expect(sku(r2, 'O365_BUSINESS_PREMIUM').issues.find((i) => i.code === 'sku-available')!.accepted).toBeUndefined();
  });
  it('due errori di assegnazione sullo stesso utente hanno chiavi distinte', () => {
    const s = sampleTenantSnapshot(NOW);
    s.graph.users!.find((u) => u.id === 'u5')!.licenseErrors.push({ skuId: 'sku-eoa', error: 'DependencyViolation', byGroup: false });
    const keys = evaluateLicenses(s, { now: NOW, mailboxes }).users.find((u) => u.id === 'u5')!.issues.map((i) => i.key);
    expect(keys).toEqual(['user:u5:license-error:sku-pbi', 'user:u5:license-error:sku-eoa']);
  });
  it('una condivisa la cui mancanza di licenza è accettata esce dall’elenco delle condivise da licenziare', () => {
    const accepted = accept(['mailbox:s1:shared-license', '']);
    const r = evaluateLicenses(snap, { now: NOW, mailboxes: evaluate(sampleSnapshot(NOW), { now: NOW, accepted }), accepted });
    expect(open.sharedNeedingLicense).toHaveLength(1);
    expect(r.sharedNeedingLicense).toEqual([]);
  });
});

describe('accettato con nota — controlli del tenant', () => {
  const snap = sampleTenantSnapshot(NOW);
  const open = evaluateTenant(snap, { now: NOW });
  const check = (r: typeof open, id: string) => r.checks.find((c) => c.id === id)!;

  it('un controllo accettato esce dai conteggi ed è contato a parte', () => {
    const r = evaluateTenant(snap, { now: NOW, accepted: accept(['check:smtp-auth', '']) });
    expect(check(r, 'smtp-auth')).toMatchObject({ status: 'warn', accepted: { note: 'Concordato con il titolare', at: AT } });
    expect(r.summary).toEqual({ ...open.summary, warn: open.summary.warn - 1, accepted: 1 });
  });
  it('MFA dei Global Admin: accettata per un amministratore, torna aperta se se ne aggiunge un altro', () => {
    const accepted = accept(['check:admin-mfa', check(open, 'admin-mfa').fp]);
    expect(check(open, 'admin-mfa').fp).toBe('anna.rossi@studioesempio.it');
    expect(check(evaluateTenant(snap, { now: NOW, accepted }), 'admin-mfa').accepted).toBeDefined();
    const worse = sampleTenantSnapshot(NOW);
    worse.graph.mfa!.find((m) => m.id === 'adm')!.registered = false;
    expect(check(evaluateTenant(worse, { now: NOW, accepted }), 'admin-mfa').accepted).toBeUndefined();
  });
  it('l’impronta non dipende da numeri che cambiano da soli (giorni alla scadenza, spazio usato)', () => {
    const later = evaluateTenant(sampleTenantSnapshot(NOW), { now: NOW + 3 * 86_400_000 });
    expect(check(later, 'app-secrets').items).not.toEqual(check(open, 'app-secrets').items);
    expect(check(later, 'app-secrets').fp).toBe(check(open, 'app-secrets').fp);
    const grown = sampleTenantSnapshot(NOW);
    grown.graph.oneDrive![1].used += 1024 ** 3;
    expect(check(evaluateTenant(grown, { now: NOW }), 'onedrive').fp).toBe(check(open, 'onedrive').fp);
  });
  it('DNS: l’impronta cambia se sullo stesso dominio si rompe un altro record', () => {
    const broken = sampleTenantSnapshot(NOW);
    broken.dns[1].mx = { records: [], error: null };
    const r = evaluateTenant(broken, { now: NOW, accepted: accept(['check:dns', check(open, 'dns').fp]) });
    expect(check(r, 'dns').value).toBe(check(open, 'dns').value);
    expect(check(r, 'dns').accepted).toBeUndefined();
  });
  it('controlli in regola e non letti non si accettano', () => {
    const s = sampleTenantSnapshot(NOW);
    s.graph.health = null;
    const r = evaluateTenant(s, { now: NOW, accepted: accept(['check:audit-log', ''], ['check:service-health', '']) });
    expect(check(r, 'audit-log').accepted).toBeUndefined();
    expect(check(r, 'service-health')).toMatchObject({ status: 'nd' });
    expect(check(r, 'service-health').accepted).toBeUndefined();
    expect(r.summary.accepted).toBe(0);
  });
  it('OneDrive e SharePoint mai usati: «non usato», non zero account', () => {
    const s = sampleTenantSnapshot(NOW);
    s.graph.oneDrive = [];
    expect(check(evaluateTenant(s, { now: NOW }), 'onedrive')).toMatchObject({ status: 'ok', value: 'non usato' });
  });
});

describe('soglie per cliente', () => {
  it('senza valori sono quelle predefinite; i valori dati le sostituiscono una per una', () => {
    expect(resolveThresholds(null)).toEqual(DEFAULT_THRESHOLDS);
    expect(resolveThresholds({ warn: 70 })).toEqual({ ...DEFAULT_THRESHOLDS, warn: 70 });
  });
  it('rifiuta valori fuori intervallo, non interi, o attenzione non sotto critico', () => {
    expect(() => resolveThresholds({ warn: 0 })).toThrow('La soglia di attenzione deve essere un numero intero tra 1 e 99');
    expect(() => resolveThresholds({ crit: 80.5 })).toThrow('numero intero');
    expect(() => resolveThresholds({ fillDays: '90' })).toThrow('I giorni della stima di riempimento');
    expect(() => resolveThresholds({ warn: 90, crit: 90 })).toThrow('più bassa di quella critica');
  });
  it('cambiano la valutazione: con «critico da 95%» Bruno Verdi (94%) scende ad attenzione', () => {
    const snap = sampleSnapshot(NOW);
    const strict = evaluate(snap, { now: NOW });
    const loose = evaluate(snap, { now: NOW, thresholds: resolveThresholds({ crit: 95, warn: 85 }) });
    const codes = (r: typeof strict) => r.rows.find((x) => x.id === 'u2')!.issues.map((i) => i.code);
    expect(codes(strict)).toContain('primary-full');
    expect(codes(loose)).toContain('primary-high');
    expect(loose.thresholds.crit).toBe(95);
  });
  it('«inattivo dopo» vale anche per le licenze', () => {
    const snap = sampleTenantSnapshot(NOW);
    const at = (days: number) => evaluateLicenses(snap, { now: NOW, inactiveDays: days }).users.find((u) => u.id === 'u6')!.status;
    expect(at(90)).toBe('warn'); // 120 giorni senza accessi
    expect(at(180)).toBe('ok');
  });
});
