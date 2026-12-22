import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Store } from './db';
import { onboardingCheck, onboardingImport, onboardingUpdate } from './onboarding';

const T1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const T2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const op = { me: 'op@w.it', admin: false, people: ['op@w.it', 'altro@w.it'] };
let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'g365-onb-'));
  store = new Store(dir);
});
afterEach(() => {
  vi.unstubAllGlobals();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
const microsoft = (tenants: Record<string, string>, status = 400) =>
  vi.stubGlobal('fetch', async (url: string) => {
    const t = tenants[new URL(url).pathname.split('/')[1]!];
    return t ? new Response(JSON.stringify({ issuer: `https://login.microsoftonline.com/${t}/v2.0` })) : new Response('{}', { status });
  });

test('l’anteprima non salva; chi è già collegato via GDAP è escluso', async () => {
  const c = store.addClient('Rosa');
  store.updateClient(c.id, { tenantId: T1, gdapId: 'r', status: 'collegato' });
  microsoft({ 'rosa.it': T1, 'blu.it': T2 });
  const r = await onboardingCheck(store, 'ROSA;ROSA.IT\nBLU;BLU.IT\nBOH;BOH.IT', null);
  expect(r.rows.map((x) => [x.name, x.state, x.tenantId])).toEqual([['Rosa', 'escluso', T1], ['Blu', 'nuovo', T2], ['Boh', 'errore', null]]);
  expect(store.onboarding()).toEqual([]);
});

test('l’importazione non duplica e non tocca chi c’è già; i dati strani si rifiutano', () => {
  expect(onboardingImport(store, [{ name: 'Blu', domain: 'blu.it', tenantId: T2 }], 'a@w.it')).toBe(1);
  onboardingUpdate(store, T2, { note: ' SMS  42 ' }, op);
  expect(onboardingImport(store, [{ name: 'Blu bis', domain: 'blu.it', tenantId: T2 }, { name: 'Rosa', domain: 'rosa.it', tenantId: T1 }], 'a@w.it')).toBe(1);
  expect(store.onboarding().map((i) => [i.name, i.note])).toEqual([['Blu', 'SMS 42'], ['Rosa', '']]);
  expect(() => onboardingImport(store, [{ name: 'X', domain: 'x.it', tenantId: 'boh' }], 'a@w.it')).toThrow('Elenco non valido');
});

test('un operatore prende in carico o segna il tipo, ma assegna ad altri solo un amministratore', () => {
  onboardingImport(store, [{ name: 'Blu', domain: 'blu.it', tenantId: T2 }], 'a@w.it');
  expect(onboardingUpdate(store, T2, { owner: 'op@w.it' }, op).owner).toBe('op@w.it');
  expect(onboardingUpdate(store, T2, { owner: 'cliente' }, op)).toMatchObject({ owner: 'cliente', updatedBy: 'op@w.it' });
  expect(() => onboardingUpdate(store, T2, { owner: 'altro@w.it' }, op)).toThrow('amministratore');
  expect(onboardingUpdate(store, T2, { owner: 'altro@w.it' }, { ...op, admin: true }).owner).toBe('altro@w.it');
  expect(() => onboardingUpdate(store, T2, { owner: 'nessuno@w.it' }, { ...op, admin: true })).toThrow('Utente non valido');
  expect(() => onboardingUpdate(store, T2, { note: 'x'.repeat(201) }, op)).toThrow('200');
});

test('nome e amministratore si correggono; admin@dominio resta quello predefinito', () => {
  onboardingImport(store, [{ name: 'Blu', domain: 'blu.it', tenantId: T2 }], 'a@w.it');
  expect(onboardingUpdate(store, T2, { name: ' Blu  Verdi ', admin: 'IT@Blu.onmicrosoft.com' }, op)).toMatchObject({ name: 'Blu Verdi', admin: 'it@blu.onmicrosoft.com', owner: '', note: '' });
  expect(onboardingUpdate(store, T2, { admin: 'admin@blu.it' }, op).admin).toBe('');
  expect(() => onboardingUpdate(store, T2, { admin: 'admin' }, op)).toThrow('per intero');
  expect(() => onboardingUpdate(store, T2, { name: ' ' }, op)).toThrow('obbligatorio');
});
