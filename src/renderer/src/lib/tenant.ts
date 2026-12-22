// Stato di licenze e tenant condiviso tra le viste: dati per cliente, aggiornamenti in corso, riepiloghi.
// Stessa struttura di lib/mailboxes.ts: fuori da React, così l'avanzamento resta cambiando scheda o cliente.
import { useSyncExternalStore } from 'react';
import type { Result, TenantData, TenantProgress, TenantSummary } from '@shared/types';
import { api } from './api';
import { CLIENTS_CHANGED, loadReport, refreshSummaries } from './mailboxes';

interface State {
  /** undefined = non ancora chiesto, null = mai aggiornato */
  data: Record<string, TenantData | null>;
  progress: Record<string, TenantProgress | undefined>;
  syncing: Record<string, boolean>;
  /** Aggiornamenti lanciati da altri nel portale: chi (lib/remote.ts). */
  remote: Record<string, string>;
  summaries: Record<string, TenantSummary>;
}

let state: State = { data: {}, progress: {}, syncing: {}, remote: {}, summaries: {} };
const subs = new Set<() => void>();
const set = (fn: (s: State) => State) => {
  state = fn(state);
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));

api.events.onTenantProgress((p) => set((s) => ({ ...s, progress: { ...s.progress, [p.clientId]: p } })));

export function useTenant(): State {
  return useSyncExternalStore(subscribe, () => state);
}

export const isSyncingTenant = (id: string) => !!state.syncing[id];
export const loadedTenants = () => Object.keys(state.data);
/** Aggiornamento di un altro operatore: `by` null = finito; `id` null = nessuno in corso. */
export const setRemoteTenant = (id: string | null, by: string | null) =>
  set((s) => {
    if (id === null) return { ...s, remote: {} };
    const { [id]: _gone, ...others } = s.remote;
    return by === null ? { ...s, remote: others, progress: { ...s.progress, [id]: undefined } } : { ...s, remote: { ...others, [id]: by } };
  });

export async function loadTenant(id: string) {
  const wasSyncing = !!state.syncing[id];
  const r = await api.tenant.get(id);
  // se nel frattempo è finito un aggiornamento, i dati appena letti sono già quelli vecchi
  if (r.ok && !(wasSyncing && !state.syncing[id])) set((s) => ({ ...s, data: { ...s.data, [id]: r.data } }));
}

export async function refreshTenantSummaries() {
  const r = await api.tenant.summaries();
  if (r.ok) set((s) => ({ ...s, summaries: r.data }));
}

export async function syncTenant(id: string): Promise<Result<TenantData>> {
  set((s) => ({ ...s, syncing: { ...s.syncing, [id]: true }, progress: { ...s.progress, [id]: undefined } }));
  try {
    const r = await api.tenant.sync(id);
    if (r.ok) set((s) => ({ ...s, data: { ...s.data, [id]: r.data } }));
    // lo stato del cliente può essere cambiato (accesso scaduto, o tornato valido): il registro si ricarica
    window.dispatchEvent(new Event(CLIENTS_CHANGED));
    return r;
  } finally {
    set((s) => ({ ...s, syncing: { ...s.syncing, [id]: false }, progress: { ...s.progress, [id]: undefined } }));
    void refreshTenantSummaries();
  }
}

export const cancelTenantSync = (id: string) => api.tenant.cancel(id);

/** I prezzi valgono per tutti i clienti; qui si ricalcolano i conti di quello aperto e i riepiloghi. */
export async function setSkuPrice(clientId: string, part: string, price: number | null): Promise<Result<true>> {
  const r = await api.tenant.setPrice(part, price);
  if (r.ok) {
    await loadTenant(clientId);
    void refreshTenantSummaries();
  }
  return r;
}

/** Dopo un'accettazione o un cambio di soglie le valutazioni cambiano: si rileggono caselle, tenant e riepiloghi del cliente. */
export async function reloadClient(id: string) {
  await Promise.all([loadReport(id), loadTenant(id), refreshSummaries(), refreshTenantSummaries()]);
}

export const forgetTenant = (id: string) =>
  set((s) => {
    const { [id]: _d, ...data } = s.data;
    const { [id]: _s, ...summaries } = s.summaries;
    return { ...s, data, summaries };
  });

export const TENANT_PHASES: TenantProgress['phase'][] = ['token', 'lettura', 'dns', 'salvataggio'];

const PHASE: Record<TenantProgress['phase'], string> = {
  token: 'Rinnovo dei token…',
  lettura: 'Lettura di Graph ed Exchange…',
  dns: 'Controllo dei DNS…',
  salvataggio: 'Salvataggio…',
};

export function tenantProgressText(p?: TenantProgress): string {
  return p ? PHASE[p.phase] : 'Avvio…';
}
