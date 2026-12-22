// Dove siamo nell'interfaccia: pagina, cliente, scheda. Nel portale è anche l'indirizzo del browser, così F5 resta dov'è,
// Indietro torna alla vista di prima e un link si può mandare a un collega. Nell'app Mac resta solo in memoria.
// Gli stessi indirizzi sono in server/paths.ts, che dopo l'accesso ci riporta.
import { useSyncExternalStore } from 'react';

export const TAB_KEYS = ['panoramica', 'caselle', 'licenze', 'tenant', 'console', 'portali'] as const;
export type TabKey = (typeof TAB_KEYS)[number];
export type Route = { page: 'tutti' } | { page: 'gdap'; tab?: 'da-collegare' } | { page: 'admin' } | { page: 'cliente'; id: string; tab: TabKey };

const HOME: Route = { page: 'tutti' };
const isTab = (v: string | undefined): v is TabKey => (TAB_KEYS as readonly string[]).includes(v ?? '');

export function formatRoute(r: Route): string {
  if (r.page === 'gdap') return r.tab ? `/accesso-partner/${r.tab}` : '/accesso-partner';
  if (r.page === 'admin') return '/amministrazione';
  if (r.page === 'cliente') return `/clienti/${encodeURIComponent(r.id)}${r.tab === 'panoramica' ? '' : `/${r.tab}`}`;
  return '/';
}

/** Dall'indirizzo; con i parametri dei ritorni da Microsoft (`/?cliente=…&consenso=…`, `/?partner=…`). Sconosciuto = registro. */
export function parseRoute(pathname: string, search = ''): Route {
  const q = new URLSearchParams(search);
  const back = q.get('cliente');
  if (back) return { page: 'cliente', id: back, tab: 'panoramica' };
  if (q.has('partner')) return { page: 'gdap' };
  const [, first, id, tab] = pathname.split('/');
  if (first === 'accesso-partner') return id === 'da-collegare' ? { page: 'gdap', tab: id } : { page: 'gdap' };
  if (first === 'amministrazione') return { page: 'admin' };
  if (first === 'clienti' && id) {
    try {
      return { page: 'cliente', id: decodeURIComponent(id), tab: isTab(tab) ? tab : 'panoramica' };
    } catch {
      return HOME;
    }
  }
  return HOME;
}

// come isPortal in lib/portal.ts, qui senza importarlo: questo file si prova anche fuori dal browser
const inUrl = import.meta.env?.VITE_PORTAL === '1' && typeof window !== 'undefined';
let current: Route = inUrl ? parseRoute(window.location.pathname, window.location.search) : HOME;
const subs = new Set<() => void>();
const publish = (r: Route) => {
  current = r;
  subs.forEach((f) => f());
};
if (inUrl) window.addEventListener('popstate', () => publish(parseRoute(window.location.pathname, window.location.search)));

/** Va a una vista. `replace`: senza lasciare traccia in Indietro (un indirizzo che non vale più). */
export function navigate(to: Route, replace = false): void {
  const url = formatRoute(to);
  if (url === formatRoute(current)) return;
  if (inUrl) window.history[replace ? 'replaceState' : 'pushState'](null, '', url);
  publish(to);
}

/** Toglie dall'indirizzo i parametri di un ritorno da Microsoft, quando il loro esito è stato detto. */
export function settleUrl(): void {
  if (inUrl) window.history.replaceState(null, '', formatRoute(current));
}

export function useRoute(): Route {
  return useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => current);
}
