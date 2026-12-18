import { describe, expect, it } from 'vitest';
import { cleanCreateUser } from './user-flow';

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
