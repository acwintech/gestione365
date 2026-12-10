import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from './db';
import { DEFAULT_THRESHOLDS } from '@core/mailboxes';
import { sampleSnapshot } from '@core/sample';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const HOUR = 3_600_000;
const GB = 1024 ** 3;

let dir: string;
let store: Store;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'g365-test-'));
  store = new Store(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Salva uno snapshot delle caselle di esempio preso `hoursAgo` ore fa. */
function save(clientId: string, hoursAgo: number, edit?: (s: ReturnType<typeof sampleSnapshot>) => void) {
  const snap = sampleSnapshot(NOW - hoursAgo * HOUR);
  edit?.(snap);
  return { id: store.addSnapshot(clientId, 'mailboxes', snap.takenAt, snap.durationMs, snap), takenAt: snap.takenAt };
}

describe('storico delle caselle', () => {
  it('ogni snapshot delle caselle aggiunge una rilevazione per casella, in ordine di tempo', () => {
    const c = store.addClient('Uno');
    save(c.id, 48, (s) => (s.exo.mailboxes[0].primaryBytes = 6 * GB));
    save(c.id, 0);
    const h = store.mailboxHistory(c.id, new Date(NOW - 72 * HOUR).toISOString());
    expect(h.size).toBe(11);
    expect(h.get('u1')!.map((p) => p.primary)).toEqual([6 * GB, 8 * GB]);
    expect(h.get('u1')![1]).toEqual({ t: new Date(NOW).toISOString(), primary: 8 * GB, archive: 12 * GB });
    expect(h.get('u2')![0].archive).toBeNull(); // senza archivio
  });
  it('`since` taglia le rilevazioni più vecchie; gli snapshot del tenant non entrano nello storico', () => {
    const c = store.addClient('Uno');
    save(c.id, 48);
    save(c.id, 0);
    store.addSnapshot(c.id, 'tenant', new Date(NOW).toISOString(), 5, { graph: {} });
    expect(store.mailboxHistory(c.id, new Date(NOW - HOUR).toISOString()).get('u1')).toHaveLength(1);
  });
  it('lo storico di un cliente non si vede dagli altri e sparisce con lui', () => {
    const a = store.addClient('A');
    const b = store.addClient('B');
    save(a.id, 0);
    expect(store.mailboxHistory(b.id, '2000').size).toBe(0);
    store.removeClient(a.id);
    expect(store.mailboxHistory(a.id, '2000').size).toBe(0);
    expect(store.latestSnapshot(a.id, 'mailboxes')).toBeUndefined();
  });
});

describe('snapshot di confronto', () => {
  const baseline = (clientId: string, current: { id: number; takenAt: string }) => store.baselineSnapshot<{ takenAt: string }>(clientId, 'mailboxes', current)?.takenAt;
  const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

  it('il primo aggiornamento non ha nulla con cui confrontarsi', () => {
    const c = store.addClient('Uno');
    expect(baseline(c.id, save(c.id, 0))).toBeUndefined();
  });
  it('sceglie l’ultimo di almeno 20 ore prima, saltando quelli di pochi minuti fa', () => {
    const c = store.addClient('Uno');
    save(c.id, 72);
    save(c.id, 26);
    save(c.id, 1);
    expect(baseline(c.id, save(c.id, 0))).toBe(at(26));
  });
  it('se sono tutti recenti usa il più vecchio, mai sé stesso', () => {
    const c = store.addClient('Uno');
    save(c.id, 3);
    save(c.id, 1);
    expect(baseline(c.id, save(c.id, 0))).toBe(at(3));
  });
  it('non confronta con gli snapshot di un altro cliente o di un altro tipo', () => {
    const a = store.addClient('A');
    const b = store.addClient('B');
    save(a.id, 48);
    store.addSnapshot(b.id, 'tenant', at(48), 5, { takenAt: at(48) });
    expect(baseline(b.id, save(b.id, 0))).toBeUndefined();
  });
});

describe('accettazioni e soglie', () => {
  it('accetta, sostituisce la nota, riapre; resta legata al cliente', () => {
    const a = store.addClient('A');
    const b = store.addClient('B');
    store.accept(a.id, 'check:smtp-auth', '', 'Serve alla stampante');
    store.accept(a.id, 'check:smtp-auth', '', 'Serve alla stampante e al gestionale');
    expect([...store.accepted(a.id)]).toEqual([['check:smtp-auth', { fp: '', note: 'Serve alla stampante e al gestionale', at: expect.any(String) }]]);
    expect(store.accepted(b.id).size).toBe(0);
    store.unaccept(a.id, 'check:smtp-auth');
    expect(store.accepted(a.id).size).toBe(0);
  });
  it('le accettazioni spariscono con il cliente', () => {
    const a = store.addClient('A');
    store.accept(a.id, 'check:dns', 'x', 'nota');
    store.removeClient(a.id);
    expect(store.accepted(a.id).size).toBe(0);
  });
  it('le soglie del cliente si salvano, si rileggono e si tolgono', () => {
    const c = store.addClient('Uno');
    expect(c.thresholds).toBeUndefined();
    const custom = { ...DEFAULT_THRESHOLDS, warn: 70, crit: 85 };
    expect(store.setThresholds(c.id, custom).thresholds).toEqual(custom);
    expect(new Store(dir).getClient(c.id).thresholds).toEqual(custom);
    expect(store.setThresholds(c.id, null).thresholds).toBeUndefined();
  });
});

describe('registro della console', () => {
  it('un comando resta nel registro come interrotto finché non arriva l’esito', () => {
    const c = store.addClient('Uno');
    const entry = { at: '2026-12-10T10:00:00.000Z', mode: 'edit' as const, command: 'Set-Mailbox a -Type Shared', ok: false, summary: 'Interrotto', action: 'convert-shared', writes: ['Set-Mailbox'] };
    const id = store.logCommand(c.id, entry);
    expect(store.consoleLog(c.id)).toEqual([entry]);
    store.logCommand(c.id, { ...entry, at: '2026-12-10T10:01:00.000Z', mode: 'read', command: 'Get-Mailbox', action: null, writes: [] });
    store.finishCommand(id, true, 'Fatto');
    expect(store.consoleLog(c.id).map((r) => [r.command, r.ok, r.summary, r.writes])).toEqual([
      ['Get-Mailbox', false, 'Interrotto', []],
      ['Set-Mailbox a -Type Shared', true, 'Fatto', ['Set-Mailbox']],
    ]);
  });
});
