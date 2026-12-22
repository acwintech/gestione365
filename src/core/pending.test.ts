import { describe, expect, it } from 'vitest';
import { applyPending, isConfirmed, PENDING_MS, PendingChanges } from './pending';
import { sampleTenantSnapshot } from './sample';
import { evaluateTenantData } from './tenant';

const NOW = Date.parse('2026-12-22T15:15:50Z');
const snap = sampleTenantSnapshot(NOW, 'studioferri.it');
const g = snap.graph;
const admin = { by: 'op@x.it', userId: 'nuovo', label: 'x', action: { kind: 'admin' as const, name: 'Supporto', upn: 'supporto@x.it', guest: false } };
const withAdmin = { ...g, admins: [...g.admins!, { id: 'nuovo', upn: 'supporto@x.it', name: 'Supporto', enabled: true, synced: false }] };
const user = g.users!.find((u) => u.licenses.length && !u.groupLicenses?.length)!;
const sku = user.licenses[0]!.skuId;
const free = g.skus!.find((s) => !user.licenses.some((l) => l.skuId === s.skuId))!.skuId;
const consumed = (x: typeof g, id: string) => x.skus!.find((s) => s.skuId === id)!.consumed;

describe('modifiche non ancora confermate', () => {
  it('una lettura vecchia non cancella l’amministratore appena creato; quella buona toglie l’attesa', () => {
    const p = new PendingChanges();
    p.add('c', admin, NOW);
    p.settle('c', g, NOW + 25_000); // com'è successo: riletto dopo 25 s, Microsoft dava ancora i vecchi
    const seen = evaluateTenantData(snap, { pending: p.list('c', NOW + 25_000) });
    expect(seen.admins!.map((a) => a.id)).toContain('nuovo');
    expect(seen.people!.map((a) => a.id)).toContain('nuovo');
    expect(seen.pending).toHaveLength(1);
    p.settle('c', withAdmin, NOW + 140_000);
    expect(p.list('c', NOW + 140_000)).toEqual([]);
    expect(applyPending(withAdmin, [{ ...admin, id: '1', at: '' }]).admins).toHaveLength(withAdmin.admins.length); // niente doppi
  });

  it('dopo dieci minuti non si dà più per fatta, ma si segnala', () => {
    const p = new PendingChanges();
    p.add('c', admin, NOW);
    const late = p.list('c', NOW + PENDING_MS + 1);
    expect(late).toMatchObject([{ late: true }]);
    const d = evaluateTenantData(snap, { pending: late });
    expect(d.admins!.map((a) => a.id)).not.toContain('nuovo');
    expect(d.pending).toHaveLength(1);
  });

  it('licenze: utente e conteggio insieme, senza toccare l’originale', () => {
    const p = new PendingChanges();
    p.add('c', { by: '', userId: user.id, label: '', action: { kind: 'licenses', add: [free], remove: [sku] } }, NOW);
    const out = applyPending(g, p.list('c', NOW));
    const lic = out.users!.find((u) => u.id === user.id)!.licenses.map((l) => l.skuId);
    expect(lic).toContain(free);
    expect(lic).not.toContain(sku);
    expect(consumed(out, free)).toBe(consumed(g, free) + 1);
    expect(consumed(out, sku)).toBe(consumed(g, sku) - 1);
    expect(user.licenses[0]!.skuId).toBe(sku);
    expect(isConfirmed(p.list('c', NOW)[0]!, out)).toBe(true);
  });

  it('una modifica opposta vince su quella prima: licenza data e poi tolta', () => {
    const p = new PendingChanges();
    p.add('c', { by: '', userId: user.id, label: '', action: { kind: 'licenses', add: [free], remove: [] } }, NOW);
    p.add('c', { by: '', userId: user.id, label: '', action: { kind: 'licenses', add: [], remove: [free] } }, NOW + 1000);
    expect(p.list('c', NOW + 2000)).toHaveLength(1);
    p.settle('c', g, NOW + 3000);
    expect(p.list('c', NOW + 3000)).toEqual([]);
  });

  it('utente cancellato o con la casella condivisa', () => {
    const gone = applyPending(g, [{ id: '1', at: '', by: '', userId: user.id, label: '', action: { kind: 'deleted' } }]);
    expect(gone.users!.some((u) => u.id === user.id)).toBe(false);
    expect(consumed(gone, sku)).toBe(consumed(g, sku) - 1);
    const shared = applyPending(g, [{ id: '1', at: '', by: '', userId: user.id, label: '', action: { kind: 'shared', keepLicenses: false } }]);
    expect(shared.users!.find((u) => u.id === user.id)).toMatchObject({ enabled: false, licenses: [] });
  });

  it('una parte non letta non conferma e non si inventa', () => {
    const blind = { ...g, users: null, admins: null };
    expect(isConfirmed({ ...admin, id: '1', at: '' }, blind)).toBe(false);
    expect(isConfirmed({ id: '1', at: '', by: '', userId: 'x', label: '', action: { kind: 'deleted' } }, blind)).toBe(false);
    expect(applyPending(blind, [{ ...admin, id: '1', at: '' }]).admins).toBeNull();
  });
});
