// Accesso partner (GDAP) condiviso tra le viste: l'account partner, le relazioni lette dal tenant CSP, i collegamenti
// in corso. Fuori da React, come lib/tenant.ts: un collegamento resta in corso anche cambiando pagina.
import { useSyncExternalStore } from 'react';
import type { Client, GdapOverview, GdapRequestResult, GdapRow, PartnerStatus, Result } from '@shared/types';
import { relationGroups } from '@core/gdap';
import { api } from './api';
import { CLIENTS_CHANGED } from './mailboxes';

interface State {
  /** undefined = non ancora chiesto */
  status: PartnerStatus | undefined;
  overview: GdapOverview | null;
  loading: boolean;
  /** Errore dell'ultima lettura delle relazioni. */
  error: string | null;
  /** Relazioni in collegamento. */
  linking: Record<string, boolean>;
  connecting: boolean;
}

let state: State = { status: undefined, overview: null, loading: false, error: null, linking: {}, connecting: false };
const subs = new Set<() => void>();
const set = (fn: (s: State) => State) => {
  state = fn(state);
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const clientsChanged = () => window.dispatchEvent(new Event(CLIENTS_CHANGED));

export function usePartner(): State {
  return useSyncExternalStore(subscribe, () => state);
}

export async function loadPartner(): Promise<void> {
  const r = await api.partner.status();
  if (r.ok) set((s) => ({ ...s, status: r.data }));
  if (r.ok && r.data.upn) await loadRelationships();
}

export async function loadRelationships(): Promise<void> {
  if (state.loading) return;
  set((s) => ({ ...s, loading: true }));
  const r = await api.partner.relationships();
  set((s) => ({ ...s, loading: false, overview: r.ok ? r.data : s.overview, error: r.ok ? null : r.error }));
  // un errore di accesso cambia lo stato dell'account partner
  if (!r.ok) {
    const st = await api.partner.status();
    if (st.ok) set((s) => ({ ...s, status: st.data }));
  }
}

export async function connectPartner(): Promise<Result<PartnerStatus>> {
  set((s) => ({ ...s, connecting: true }));
  try {
    const r = await api.partner.connect();
    if (r.ok) {
      set((s) => ({ ...s, status: r.data }));
      if (r.data.upn) await loadRelationships();
    }
    return r;
  } finally {
    set((s) => ({ ...s, connecting: false }));
  }
}

export async function disconnectPartner(): Promise<Result<PartnerStatus>> {
  const r = await api.partner.disconnect();
  if (r.ok) set((s) => ({ ...s, status: r.data, overview: null, error: null }));
  clientsChanged();
  return r;
}

export async function requestRelationship(input: { name: string; clientId?: string; tenantId?: string }): Promise<Result<GdapRequestResult>> {
  const r = await api.partner.request(input);
  clientsChanged();
  if (r.ok) void loadRelationships();
  return r;
}

export async function linkRelationship(id: string): Promise<Result<Client>> {
  set((s) => ({ ...s, linking: { ...s.linking, [id]: true } }));
  try {
    const r = await api.partner.link(id);
    clientsChanged();
    return r;
  } finally {
    set((s) => ({ ...s, linking: { ...s.linking, [id]: false } }));
  }
}

/** Quante cose chiedono attenzione nella pagina GDAP: clienti nuovi da collegare e relazioni con un problema. */
export function attentionCount(o: GdapOverview | null): number {
  if (!o) return 0;
  // per cliente, come la pagina: relazione principale con un problema, o una vecchia da chiudere accanto a quella attiva
  const live = (r: GdapRow) => r.phase === 'attiva' || r.phase === 'in-scadenza';
  return (
    o.newClients +
    relationGroups(o.rows).filter((g) => (g.main.problem && (g.main.phase !== 'chiusa' || g.main.clientId)) || (live(g.main) && g.old.some(live))).length
  );
}
