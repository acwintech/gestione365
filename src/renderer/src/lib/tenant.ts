// Stato di licenze e tenant condiviso tra le viste: dati per cliente, aggiornamenti in corso, riepiloghi.
// Stessa struttura di lib/mailboxes.ts: fuori da React, così l'avanzamento resta cambiando scheda o cliente.
import { useSyncExternalStore } from 'react';
import type { Result, TenantData, TenantProgress, TenantSummary } from '@shared/types';
import { api } from './api';
import { CLIENTS_CHANGED, isSyncingMailboxes, loadReport, refreshSummaries, syncMailboxes } from './mailboxes';
import { fetchMe, isPortal } from './portal';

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

/** Riletture di conferma in corso: non si mostrano come un aggiornamento, ma il server ne fa una per volta. */
const quiet = new Map<string, Promise<unknown>>();

export const isSyncingTenant = (id: string) => !!state.syncing[id] || quiet.has(id);
export const loadedTenants = () => Object.keys(state.data);
/** Aggiornamento di un altro operatore: `by` null = finito; `id` null = nessuno in corso. */
export const setRemoteTenant = (id: string | null, by: string | null) =>
  set((s) => {
    if (id === null) return { ...s, remote: {} };
    const { [id]: _gone, ...others } = s.remote;
    return by === null ? { ...s, remote: others, progress: { ...s.progress, [id]: undefined } } : { ...s, remote: { ...others, [id]: by } };
  });

export async function loadTenant(id: string) {
  const wasSyncing = isSyncingTenant(id);
  const r = await api.tenant.get(id);
  // se nel frattempo è finito un aggiornamento, i dati appena letti sono già quelli vecchi
  if (r.ok && !(wasSyncing && !isSyncingTenant(id))) set((s) => ({ ...s, data: { ...s.data, [id]: r.data } }));
  // pagina ricaricata con una modifica ancora da confermare: chi l'ha fatta riprende i controlli (i colleghi li ricevono)
  const open = r.ok && !following.has(id) ? r.data?.pending.filter((c) => !c.late) : null;
  if (open?.length && !following.has(id)) {
    const me = isPortal ? ((await fetchMe())?.upn ?? null) : '';
    if (open.some((c) => c.by === me)) follow(id);
  }
}

// ---------- dopo una modifica ----------
// Microsoft ci mette da pochi secondi a qualche minuto a mostrare un utente, un ruolo o una licenza nuovi. La modifica
// si vede subito (la aggiunge il server, core/pending.ts); intanto si rilegge in sottofondo, sempre più di rado, finché
// la lettura la conferma. L'ultimo controllo cade dopo PENDING_MS: se ancora non risulta, il server la dà per `late`.
const CHECKS_S = [5, 15, 30, 60, 120, 180, 240];
const following = new Map<string, ReturnType<typeof setTimeout>>();

function follow(id: string, step = 0) {
  clearTimeout(following.get(id));
  if (step >= CHECKS_S.length) return void following.delete(id);
  const again = async () => {
    if (isSyncingTenant(id) || state.remote[id]) return void following.set(id, setTimeout(() => void again(), 4000));
    const run = api.tenant.sync(id, true);
    quiet.set(id, run);
    const mine = following.get(id);
    const r = await run.finally(() => quiet.delete(id));
    if (r.ok) set((s) => ({ ...s, data: { ...s.data, [id]: r.data } }));
    void refreshTenantSummaries();
    if (following.get(id) !== mine) return; // nel frattempo un'altra modifica: ha ricominciato lei
    if (r.ok && !r.data.pending.some((c) => !c.late)) following.delete(id);
    else follow(id, step + 1);
  };
  following.set(id, setTimeout(() => void again(), CHECKS_S[step]! * 1000));
}

/** Dopo una modifica riuscita su utenti, licenze o amministratori: si vede subito, poi si controlla da soli. */
export async function changeDone(id: string) {
  follow(id);
  await loadTenant(id);
  void refreshTenantSummaries();
}

const firstTried = new Set<string>();
/** Cliente appena collegato, mai letto: la prima lettura parte da sola. Una volta: se non riesce, resta «Aggiorna». */
export async function firstRead(id: string): Promise<string | null> {
  if (firstTried.has(id) || isSyncingTenant(id) || isSyncingMailboxes(id) || state.remote[id]) return null;
  firstTried.add(id);
  const [m, t] = await Promise.all([syncMailboxes(id), syncTenant(id)]);
  return [m.ok ? '' : `Caselle: ${m.error}`, t.ok ? '' : `Licenze e tenant: ${t.error}`].filter(Boolean).join(' · ') || null;
}

export async function refreshTenantSummaries() {
  const r = await api.tenant.summaries();
  if (r.ok) set((s) => ({ ...s, summaries: r.data }));
}

export async function syncTenant(id: string): Promise<Result<TenantData>> {
  set((s) => ({ ...s, syncing: { ...s.syncing, [id]: true }, progress: { ...s.progress, [id]: undefined } }));
  try {
    await quiet.get(id)?.catch(() => {}); // una rilettura di conferma in corso: si aspetta, poi si legge tutto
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
