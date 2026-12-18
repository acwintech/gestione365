import { describe, expect, it } from 'vitest';
import { cleanCreateShared, cleanCreateUser, sharedEnv } from './user-flow';

describe('cleanCreateUser', () => {
  const ok = { displayName: ' Mario Rossi ', alias: ' mario.rossi ', domain: 'Studio.IT', skuIds: [] as string[] };
  it('ripulisce nome, alias e dominio; tiene solo licenze valide, senza doppioni', () => {
    const sku = '05e9a617-0261-4cee-bb44-138d3ef5d965';
    expect(cleanCreateUser({ ...ok, skuIds: [sku, sku, 'non-un-id'] })).toMatchObject({ displayName: 'Mario Rossi', alias: 'mario.rossi', domain: 'studio.it', skuIds: [sku] });
  });
  it('rifiuta quello che Microsoft non accetterebbe', () => {
    expect(() => cleanCreateUser({ ...ok, displayName: ' ' })).toThrow(/nome visualizzato/);
    expect(() => cleanCreateUser({ ...ok, alias: 'mario rossi' })).toThrow(/Nome utente/);
    expect(() => cleanCreateUser({ ...ok, domain: 'studio' })).toThrow(/Dominio/);
  });
});

describe('cleanCreateShared', () => {
  it('ripulisce i dati e le persone (minuscole, senza doppioni né indirizzi rotti)', () => {
    const r = cleanCreateShared({ displayName: ' Segreteria ', alias: 'segreteria', domain: 'Studio.it', members: ['Mario@studio.it', 'mario@studio.it', 'non valido', 'a,b@studio.it'] });
    expect(r).toEqual({ displayName: 'Segreteria', alias: 'segreteria', domain: 'studio.it', members: ['mario@studio.it'] });
    expect(sharedEnv(r)).toEqual({ SHARED_NAME: 'Segreteria', SHARED_ALIAS: 'segreteria', SHARED_ADDRESS: 'segreteria@studio.it', SHARED_MEMBERS: 'mario@studio.it' });
  });
});
