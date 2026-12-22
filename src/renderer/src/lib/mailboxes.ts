// Stato delle caselle condiviso tra le viste: report per cliente, aggiornamenti in corso, riepiloghi.
// Fuori da React, così l'avanzamento resta anche passando a un altro cliente e tornando.
import { useSyncExternalStore } from 'react';
import type { ClientSummary, MailboxReport, Result, SyncProgress } from '@shared/types';
import { api } from './api';

interface State {
  /** undefined = non ancora chiesto, null = mai aggiornato */
  reports: Record<string, MailboxReport | null>;
  progress: Record<string, SyncProgress | undefined>;
  syncing: Record<string, boolean>;
  /** Aggiornamenti lanciati da altri nel portale: chi (lib/remote.ts). */
  remote: Record<string, string>;
  summaries: Record<string, ClientSummary>;
}

let state: State = { reports: {}, progress: {}, syncing: {}, remote: {}, summaries: {} };
const subs = new Set<() => void>();
const set = (fn: (s: State) => State) => {
  state = fn(state);
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));

api.events.onSyncProgress((p) => set((s) => ({ ...s, progress: { ...s.progress, [p.clientId]: p } })));

export function useMailboxes(): State {
  return useSyncExternalStore(subscribe, () => state);
}

export const isSyncingMailboxes = (id: string) => !!state.syncing[id];
export const loadedReports = () => Object.keys(state.reports);
/** Aggiornamento di un altro operatore: `by` null = finito; `id` null = nessuno in corso. */
export const setRemoteMailboxes = (id: string | null, by: string | null) =>
  set((s) => {
    if (id === null) return { ...s, remote: {} };
    const { [id]: _gone, ...others } = s.remote;
    return by === null ? { ...s, remote: others, progress: { ...s.progress, [id]: undefined } } : { ...s, remote: { ...others, [id]: by } };
  });

export const CLIENTS_CHANGED = 'g365:clients-changed';

export async function loadReport(id: string) {
  const r = await api.mailboxes.get(id);
  if (r.ok) set((s) => ({ ...s, reports: { ...s.reports, [id]: r.data } }));
}

export async function refreshSummaries() {
  const r = await api.mailboxes.summaries();
  if (r.ok) set((s) => ({ ...s, summaries: r.data }));
}

export async function syncMailboxes(id: string): Promise<Result<MailboxReport>> {
  set((s) => ({ ...s, syncing: { ...s.syncing, [id]: true }, progress: { ...s.progress, [id]: undefined } }));
  try {
    const r = await api.mailboxes.sync(id);
    if (r.ok) set((s) => ({ ...s, reports: { ...s.reports, [id]: r.data } }));
    // lo stato del cliente può essere cambiato (accesso scaduto, o tornato valido): il registro si ricarica
    window.dispatchEvent(new Event(CLIENTS_CHANGED));
    return r;
  } finally {
    set((s) => ({ ...s, syncing: { ...s.syncing, [id]: false }, progress: { ...s.progress, [id]: undefined } }));
    void refreshSummaries();
  }
}

const planned = new Map<string, ReturnType<typeof setTimeout>>();
/**
 * Le caselle si rileggono da sole dopo una modifica. Ogni modifica nuova rimanda: più modifiche di fila, una lettura
 * sola alla fine. `busy`: non ancora (la Console sta lavorando).
 */
export function syncMailboxesSoon(id: string, seconds: number, busy: () => boolean = () => false, done?: (r: Result<MailboxReport>) => void) {
  clearTimeout(planned.get(id));
  const go = () => {
    if (busy() || state.syncing[id] || state.remote[id]) return void planned.set(id, setTimeout(go, 5000));
    planned.delete(id);
    void syncMailboxes(id).then((r) => done?.(r));
  };
  planned.set(id, setTimeout(go, seconds * 1000));
}

export const cancelSync = (id: string) => api.mailboxes.cancel(id);

export const forgetClient = (id: string) =>
  set((s) => {
    const { [id]: _r, ...reports } = s.reports;
    const { [id]: _s, ...summaries } = s.summaries;
    return { ...s, reports, summaries };
  });

const PHASE: Record<SyncProgress['phase'], string> = {
  token: 'Rinnovo dei token',
  connessione: 'Connessione a Exchange',
  configurazione: 'Policy e configurazione',
  caselle: 'Lettura caselle',
  salvataggio: 'Salvataggio',
};

export function progressText(p?: SyncProgress): string {
  if (!p) return 'Avvio…';
  if (p.phase === 'caselle' && p.total) return `${PHASE.caselle} ${p.done}/${p.total}`;
  return PHASE[p.phase] + '…';
}
