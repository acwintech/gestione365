import { describe, expect, it } from 'vitest';
import { evaluateLicenses, isFreeSku, type LicenseOptions } from './license-report';
import { evaluate } from './mailboxes';
import { sampleSnapshot, sampleTenantSnapshot, sampleUnlistedTenantSnapshot } from './sample';
import type { TenantSnapshot } from './raw';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const mailboxes = evaluate(sampleSnapshot(NOW), { now: NOW });
const report = (s: TenantSnapshot = sampleTenantSnapshot(NOW), opts: LicenseOptions = { mailboxes }) => evaluateLicenses(s, { now: NOW, ...opts });
const sku = (part: string, r = report()) => r.skus.find((s) => s.part === part)!;
const user = (id: string, r = report()) => r.users.find((u) => u.id === id)!;
const codes = (x: { issues: { code: string }[] }) => x.issues.map((i) => i.code);

describe('abbonamenti (tenant di esempio)', () => {
  it('totali, assegnate e libere; il nome è quello leggibile', () => {
    expect(sku('O365_BUSINESS_PREMIUM')).toMatchObject({ name: 'Microsoft 365 Business Standard', total: 10, assigned: 8, available: 2, free: false });
    expect(sku('EXCHANGEENTERPRISE')).toMatchObject({ total: 2, assigned: 2, available: 0, status: 'info' }); // rinnovo tra 21 giorni
  });
  it('un abbonamento in tolleranza è critico e le sue licenze contano ancora come utilizzabili', () => {
    const v = sku('VISIOCLIENT');
    expect(v).toMatchObject({ total: 1, assigned: 1, available: 0, warning: 1, status: 'crit' });
    expect(codes(v)).toEqual(['sku-grace']);
  });
  it('licenze sospese e assegnate oltre il disponibile sono critiche', () => {
    const s = sampleTenantSnapshot(NOW);
    Object.assign(s.graph.skus![1], { enabled: 1, suspended: 1, status: 'Suspended' });
    expect(codes(sku('EXCHANGEENTERPRISE', report(s)))).toEqual(['sku-suspended', 'sku-over', 'sku-renewal']);
  });
  it('gratuiti e prove non entrano nei conti; la prova in scadenza si segnala', () => {
    expect(sku('FLOW_FREE').free).toBe(true);
    const pbi = sku('POWER_BI_PRO');
    expect(pbi.free).toBe(true);
    expect(codes(pbi)).toEqual(['trial-ending']);
    expect(report().summary).toMatchObject({ subscriptions: 4, total: 14, assigned: 11, available: 3 });
  });
  it('isFreeSku: per numero di unità o per nome', () => {
    expect(isFreeSku('QUALCOSA', 10_000)).toBe(true);
    expect(isFreeSku('POWERAPPS_VIRAL', 25)).toBe(true);
    expect(isFreeSku('Microsoft_Teams_Exploratory_Dept', 25)).toBe(true);
    expect(isFreeSku('SPB', 25)).toBe(false);
  });
  it('le date di rinnovo ordinano gli abbonamenti dello stesso prodotto dal più vicino', () => {
    const s = sampleTenantSnapshot(NOW);
    s.graph.subscriptions!.push({ id: 'sub-x', skuId: 'sku-std', part: 'O365_BUSINESS_PREMIUM', total: 3, status: 'Enabled', trial: false, created: null, next: new Date(NOW + 5 * 86_400_000).toISOString() });
    const row = sku('O365_BUSINESS_PREMIUM', report(s));
    expect(row.subscriptions.map((x) => x.daysLeft)).toEqual([5, 95]);
    expect(codes(row)).toContain('sku-renewal');
  });
});

describe('licenze sprecate', () => {
  it('account disattivato, utente inattivo, doppia casella, assegnazione in errore', () => {
    expect(codes(user('u7'))).toEqual(['disabled-licensed']);
    expect(codes(user('u6'))).toEqual(['inactive-licensed']);
    expect(user('u6').daysInactive).toBe(120);
    expect(codes(user('u8'))).toEqual(['duplicate-exchange']);
    expect(user('u5')).toMatchObject({ status: 'crit' });
    expect(user('u5').issues[0].text).toContain('licenze esaurite');
    expect(user('u1').status).toBe('ok');
  });
  it('contano sull’abbonamento: 2 libere + 2 sprecate', () => {
    const std = sku('O365_BUSINESS_PREMIUM');
    expect(std.wasted).toBe(2);
    expect(codes(std)).toEqual(['sku-wasted', 'sku-available']);
    expect(report().summary.wasted).toBe(2);
  });
  it('una condivisa con licenza non è uno spreco, ma senza il report delle caselle non si distingue', () => {
    expect(user('s2')).toMatchObject({ shared: true, status: 'ok' });
    const blind = report(undefined, { mailboxes: null });
    expect(codes(user('s2', blind))).toEqual(['disabled-licensed']);
    expect(blind.notes.some((n) => n.includes('Caselle mai aggiornate'))).toBe(true);
  });
  it('un piano Exchange disattivato nell’assegnazione non fa «doppia casella»', () => {
    const s = sampleTenantSnapshot(NOW);
    s.graph.users!.find((u) => u.id === 'u8')!.licenses[1].disabledPlans = ['p-exo1'];
    expect(user('u8', report(s)).status).toBe('ok');
  });
  it('mai entrato: solo se l’account non è appena stato creato', () => {
    const s = sampleTenantSnapshot(NOW);
    const u3 = s.graph.users!.find((u) => u.id === 'u3')!;
    u3.lastSignIn = null;
    expect(codes(user('u3', report(s)))).toEqual(['never-signed-in']);
    u3.created = new Date(NOW - 10 * 86_400_000).toISOString();
    expect(user('u3', report(s)).status).toBe('ok');
  });
  it('senza Entra ID P1 l’inattività viene dalla casella, e chi non ha dati non si segnala', () => {
    const s = sampleTenantSnapshot(NOW);
    s.graph.signIns = false;
    for (const u of s.graph.users!) delete u.lastSignIn;
    const r = report(s);
    expect(r.activity).toBe('mailbox');
    expect(user('u6', r).issues[0].text).toBe('Nessuna attività nella casella da 120 giorni');
    expect(user('u3', r).status).toBe('ok');
    s.graph.concealed = true;
    expect(report(s).activity).toBe('none');
    expect(user('u6', report(s)).status).toBe('ok');
  });
  it('riporta le condivise che richiedono una licenza dall’ultimo report delle caselle', () => {
    expect(report().sharedNeedingLicense.map((x) => x.name)).toEqual(['Segreteria']);
  });
});

describe('prezzi', () => {
  it('senza prezzi i conti in euro restano vuoti', () => {
    expect(report(sampleUnlistedTenantSnapshot(NOW)).summary).toMatchObject({ monthly: null, monthlyWaste: null, unpriced: 4 });
  });
  it('spesa e spreco al mese sugli abbonamenti con prezzo', () => {
    const r = report(undefined, { mailboxes, prices: { O365_BUSINESS_PREMIUM: 10, EXCHANGEENTERPRISE: 8 } });
    expect(sku('O365_BUSINESS_PREMIUM', r)).toMatchObject({ price: 10, monthly: 100, monthlyWaste: 40 });
    expect(r.summary).toMatchObject({ monthly: 116, monthlyWaste: 40, unpriced: 2 });
    expect(user('u8', r).monthly).toBe(18);
    expect(sku('O365_BUSINESS_PREMIUM', r).issues.map((i) => i.text)).toContain('2 licenze pagate e non assegnate (20,00 € al mese)');
  });
  it('senza prezzo a mano vale il listino integrato; quello a mano lo sostituisce', () => {
    const s = sampleTenantSnapshot(NOW);
    s.graph.skus!.find((k) => k.part === 'O365_BUSINESS_PREMIUM')!.part = 'SPE_E3';
    expect(report(s).skus.find((k) => k.part === 'SPE_E3')).toMatchObject({ price: 37.78, priceSource: 'list' });
    expect(report(s, { prices: { SPE_E3: 30 } }).skus.find((k) => k.part === 'SPE_E3')).toMatchObject({ price: 30, priceSource: 'manual' });
    expect(sku('O365_BUSINESS_PREMIUM')).toMatchObject({ price: 12.13, priceSource: 'list' });
    expect(sku('ALTRO_O365_BUSINESS_PREMIUM', report(sampleUnlistedTenantSnapshot(NOW)))).toMatchObject({ price: null, priceSource: null });
  });
});

describe('dati mancanti', () => {
  it('senza utenti e abbonamenti il report è vuoto ma dice perché', () => {
    const s = sampleTenantSnapshot(NOW);
    Object.assign(s.graph, { users: null, skus: null, subscriptions: null });
    const r = report(s);
    expect(r.skus).toEqual([]);
    expect(r.users).toEqual([]);
    expect(r.notes).toHaveLength(3);
  });
});

describe('assegnazioni in errore', () => {
  it('ActiveWithError: licenza attiva con un servizio in errore è un avviso, non «non assegnata»', () => {
    const s = sampleTenantSnapshot(NOW);
    const u = s.graph.users!.find((x) => x.id === 'u5')!;
    u.licenseErrors = [{ skuId: 'sku-pbi', error: 'MutuallyExclusiveViolation', byGroup: false, active: true }];
    const r = report(s);
    expect(codes(user('u5', r))).toContain('license-partial');
    expect(codes(user('u5', r))).not.toContain('license-error');
    expect(user('u5', r).issues.find((i) => i.code === 'license-partial')!.sev).toBe('warn');
  });
  it('Error (o aggiornamenti vecchi senza lo stato) resta critico', () => {
    expect(codes(user('u5'))).toContain('license-error');
  });
});
