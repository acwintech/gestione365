import { describe, expect, it } from 'vitest';
import { GDAP_ROLES, inviteUrl, relationGroups, relationshipBody, relationshipName, relationshipProblem, requestExpiry, toRelationship, type RawRelationship } from './gdap';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const ALL = GDAP_ROLES.map((r) => ({ roleDefinitionId: r.id }));
const raw = (over: Partial<RawRelationship> = {}): RawRelationship => ({
  id: 'c7bc8ed6-ce11-405a-8345-2b1c576e5db8-f7a6a8f5-d3eb-47c0-9f7b-011e730424bd',
  displayName: 'notaiosteca-wintech',
  status: 'active',
  autoExtendDuration: 'P180D',
  endDateTime: '2028-12-17T12:00:00Z',
  customer: { tenantId: 'FDB877DC-BFC3-452A-B599-67B21458317C', displayName: 'STECA dott.ssa Valentina' },
  accessDetails: { unifiedRoles: ALL },
  ...over,
});

describe('modello GDAP', () => {
  it('10 ruoli, 5 per l’app, nessun Amministratore globale', () => {
    expect(GDAP_ROLES).toHaveLength(10);
    expect(GDAP_ROLES.filter((r) => r.app)).toHaveLength(5);
    expect(GDAP_ROLES.map((r) => r.id)).not.toContain('62e90394-69f5-4237-9190-012177145e10');
  });
  it('il corpo della richiesta ha durata, estensione e tutti i ruoli; il cliente solo se indicato', () => {
    const b = relationshipBody('rossi-wintech');
    expect(b).toMatchObject({ displayName: 'rossi-wintech', duration: 'P730D', autoExtendDuration: 'P180D' });
    expect(b.accessDetails.unifiedRoles).toHaveLength(10);
    expect(b).not.toHaveProperty('customer');
    expect(relationshipBody('x', 'abc')).toMatchObject({ customer: { tenantId: 'abc' } });
  });
});

describe('nome della relazione', () => {
  it('<nomecliente>-wintech senza accenti, spazi e simboli', () => {
    expect(relationshipName('Studio Notarile Pérez & C.', [])).toBe('studionotarileperezc-wintech');
  });
  it('unico fra quelle esistenti, maiuscole comprese', () => {
    expect(relationshipName('Steca', ['STECA-wintech', 'steca-wintech-2'])).toBe('steca-wintech-3');
  });
  it('resta entro 50 caratteri anche con un nome lungo e un suffisso', () => {
    const n = relationshipName('a'.repeat(80), ['a'.repeat(40) + '-wintech']);
    expect(n.length).toBeLessThanOrEqual(50);
    expect(n.endsWith('-wintech-2')).toBe(true);
  });
  it('un nome fatto solo di simboli diventa «cliente»', () => {
    expect(relationshipName('***', [])).toBe('cliente-wintech');
  });
});

describe('relazione letta da Graph', () => {
  it('attiva, con il modello completo: nessun problema', () => {
    const r = toRelationship(raw(), NOW);
    expect(r).toMatchObject({ phase: 'attiva', customerTenantId: 'fdb877dc-bfc3-452a-b599-67b21458317c', autoExtend: true, missingAppRoles: [], extraRoles: [], inviteUrl: null, daysLeft: null });
    expect(relationshipProblem(r)).toBeNull();
  });
  it('in attesa del cliente: c’è il link da mandare', () => {
    const r = toRelationship(raw({ status: 'approvalPending', customer: null }), NOW);
    expect(r.phase).toBe('in-attesa');
    expect(r.inviteUrl).toBe(inviteUrl(r.id));
    expect(r.customerTenantId).toBeNull();
  });
  it('in attesa con Amministratore globale dentro: il link non si propone; la richiesta scade dopo 90 giorni', () => {
    const r = toRelationship(raw({ status: 'approvalPending', customer: null, createdDateTime: '2026-12-17T10:00:00Z', accessDetails: { unifiedRoles: [...ALL, { roleDefinitionId: '62e90394-69f5-4237-9190-012177145e10' }] } }), NOW);
    expect(r.inviteUrl).toBeNull();
    expect(requestExpiry(r)).toBe('2027-03-17T10:00:00.000Z');
    expect(requestExpiry(toRelationship(raw(), NOW))).toBeNull();
  });
  it('bozza: niente link (il cliente non la può accettare), si dice come completarla', () => {
    const r = toRelationship(raw({ status: 'created', customer: null }), NOW);
    expect(r.phase).toBe('bozza');
    expect(r.inviteUrl).toBeNull();
    expect(relationshipProblem(r)).toMatch(/Richiedi relazione GDAP/);
  });
  it('la prova di ieri: solo Amministratore globale, senza estensione, scade tra un anno', () => {
    const r = toRelationship(raw({ autoExtendDuration: 'PT0S', endDateTime: '2027-12-17T12:00:00Z', accessDetails: { unifiedRoles: [{ roleDefinitionId: '62e90394-69f5-4237-9190-012177145e10' }] } }), NOW);
    expect(r.autoExtend).toBe(false);
    expect(r.extraRoles).toEqual(['Amministratore globale']);
    expect(r.missingAppRoles).toHaveLength(5);
    expect(r.daysLeft).toBe(364);
    expect(relationshipProblem(r)).toContain('Mancano ruoli');
  });
  it('senza estensione e a meno di 30 giorni dalla fine: avviso di scadenza', () => {
    const r = toRelationship(raw({ autoExtendDuration: 'P0D', endDateTime: '2027-01-05T12:00:00Z' }), NOW);
    expect(r.daysLeft).toBe(18);
    expect(relationshipProblem(r)).toBe('Scade tra 18 giorni e non si rinnova da sola');
  });
  it('terminata: chiusa, serve una relazione nuova', () => {
    const r = toRelationship(raw({ status: 'terminated' }), NOW);
    expect(r.phase).toBe('chiusa');
    expect(relationshipProblem(r)).toContain('chiusa');
  });
});

describe('relationGroups', () => {
  const T = 'fdb877dc-bfc3-452a-b599-67b21458317c';
  const row = (id: string, phase: string, tenant: string | null, missing: string[] = [], endAt: string | null = null) =>
    ({ id, phase, customerTenantId: tenant, missingAppRoles: missing, endAt, createdAt: null }) as Parameters<typeof relationGroups>[0][number];
  it('una riga per cliente: la nuova in attesa davanti, la vecchia senza ruoli da chiudere, le chiuse a parte', () => {
    const g = relationGroups([row('vecchia', 'attiva', T, ['Lettore globale']), row('chiusa', 'chiusa', T), row('nuova', 'in-attesa', T), row('altro', 'in-attesa', null)]);
    expect(g).toHaveLength(2);
    const c = g.find((x) => x.main.customerTenantId === T)!;
    expect(c.main.id).toBe('nuova');
    expect(c.old.map((r) => r.id)).toEqual(['vecchia']);
    expect(c.closed.map((r) => r.id)).toEqual(['chiusa']);
  });
  it('attiva con i ruoli giusti batte tutto; fra due attive vince quella che scade dopo', () => {
    const g = relationGroups([row('a', 'attiva', T, [], '2027-01-01T00:00:00Z'), row('b', 'attiva', T, [], '2028-01-01T00:00:00Z'), row('c', 'in-attesa', T)]);
    expect(g[0].main.id).toBe('b');
    expect(g[0].old.map((r) => r.id)).toEqual(['a', 'c']);
  });
});
