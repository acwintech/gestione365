// «Aggiorna tutti»: caselle e licenze/tenant di ogni cliente collegato, pochi clienti alla volta.
// Usa le stesse funzioni dell'aggiornamento singolo: l'avanzamento compare anche nelle schede del cliente.
import { useSyncExternalStore } from 'react';
import type { Client } from '@shared/types';
import { cancelSync, syncMailboxes } from './mailboxes';
import { cancelTenantSync, syncTenant } from './tenant';

/** Clienti aggiornati insieme: ognuno avvia due PowerShell (caselle e tenant). */
const PARALLEL = 2;

export interface SyncAllFailure {
  clientId: string;
  name: string;
  error: string;
}

interface State {
  running: boolean;
  cancelled: boolean;
  total: number;
  done: number;
  /** clienti aggiornati senza errori né annullamenti */
  ok: number;
  /** clienti in corso, per nome */
  active: string[];
  /** saltati perché non collegati (da ricollegare o mai collegati) */
  skipped: string[];
  failures: SyncAllFailure[];
  finishedAt?: string;
}

const IDLE: State = { running: false, cancelled: false, total: 0, done: 0, ok: 0, active: [], skipped: [], failures: [] };
let state: State = IDLE;
const subs = new Set<() => void>();
const set = (fn: (s: State) => State) => {
  state = fn(state);
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const activeIds = new Set<string>();

export function useSyncAll(): State {
  return useSyncExternalStore(subscribe, () => state);
}

const CANCELLED = 'Aggiornamento annullato';

async function syncClient(c: Client): Promise<{ errors: string[]; interrupted: boolean }> {
  // in parallelo: Exchange per le caselle e Graph/Exchange/DNS per il tenant sono indipendenti
  const [m, t] = await Promise.all([syncMailboxes(c.id), syncTenant(c.id)]);
  const errors: string[] = [];
  if (!m.ok && m.error !== CANCELLED) errors.push(`caselle: ${m.error}`);
  if (!t.ok && t.error !== CANCELLED) errors.push(`licenze e tenant: ${t.error}`);
  return { errors, interrupted: (!m.ok && m.error === CANCELLED) || (!t.ok && t.error === CANCELLED) };
}

/**
 * Aggiorna tutti i clienti collegati. `busy(id)` dice se un cliente ha già un aggiornamento in corso
 * (avviato a mano): quello si salta, per non lanciarne un secondo.
 */
export async function syncAll(clients: Client[], busy: (id: string) => boolean) {
  if (state.running) return;
  const ready = clients.filter((c) => c.status === 'collegato' && !busy(c.id));
  const skipped = clients.filter((c) => c.status !== 'collegato').map((c) => c.name);
  set(() => ({ ...IDLE, running: true, total: ready.length, skipped }));

  const queue = [...ready];
  const worker = async () => {
    for (let c = queue.shift(); c && !state.cancelled; c = queue.shift()) {
      const client = c;
      activeIds.add(client.id);
      set((s) => ({ ...s, active: [...s.active, client.name] }));
      let errors: string[];
      let interrupted = false;
      try {
        ({ errors, interrupted } = await syncClient(client));
      } catch (e) {
        errors = [(e as Error).message];
      }
      activeIds.delete(client.id);
      set((s) => ({
        ...s,
        done: s.done + 1,
        ok: s.ok + (errors.length || interrupted ? 0 : 1),
        active: s.active.filter((n) => n !== client.name),
        failures: errors.length ? [...s.failures, { clientId: client.id, name: client.name, error: errors.join(' · ') }] : s.failures,
      }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, ready.length) }, worker));
  set((s) => ({ ...s, running: false, active: [], finishedAt: new Date().toISOString() }));
}

/** Ferma la coda e annulla gli aggiornamenti in corso. */
export function cancelSyncAll() {
  if (!state.running) return;
  set((s) => ({ ...s, cancelled: true }));
  for (const id of activeIds) {
    void cancelSync(id);
    void cancelTenantSync(id);
  }
}

/** Chiude il riepilogo dell'ultimo giro. */
export function dismissSyncAll() {
  if (!state.running) set(() => IDLE);
}
