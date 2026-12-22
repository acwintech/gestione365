// Solo nel portale: quello che fanno gli altri operatori (o un'altra scheda) arriva qui dal server. Un aggiornamento
// lanciato da un collega si vede in corso, e quando finisce i dati si rileggono da soli.
import type { RemoteEvent, RemoteSync } from '@shared/types';
import { api } from './api';
import { CLIENTS_CHANGED, isSyncingMailboxes, loadedReports, loadReport, refreshSummaries, setRemoteMailboxes } from './mailboxes';
import { isSyncingTenant, loadedTenants, loadTenant, refreshTenantSummaries, setRemoteTenant } from './tenant';

const mine = (s: RemoteSync) => (s.kind === 'mailboxes' ? isSyncingMailboxes(s.clientId) : isSyncingTenant(s.clientId));
const mark = (s: RemoteSync, by: string | null) => (s.kind === 'mailboxes' ? setRemoteMailboxes : setRemoteTenant)(s.clientId, by);

// un «Aggiorna tutti» di un collega chiude decine di aggiornamenti: i riepiloghi si rileggono a gruppi
let pending: ReturnType<typeof setTimeout> | undefined;
function summariesSoon() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = undefined;
    void refreshSummaries();
    void refreshTenantSummaries();
    window.dispatchEvent(new Event(CLIENTS_CHANGED));
  }, 1200);
}

/** Dati già aperti da rileggere: quelli mai aperti si leggono alla prima apertura. */
function reload(clientId: string | null, what: 'mailboxes' | 'tenant' | 'both') {
  if (what !== 'tenant') for (const id of loadedReports()) if (!clientId || id === clientId) void loadReport(id);
  // i conti delle licenze dipendono anche dalle caselle
  for (const id of loadedTenants()) if (!clientId || id === clientId) void loadTenant(id);
}

let connected = false;
function onRemote(e: RemoteEvent) {
  switch (e.kind) {
    case 'snapshot':
      setRemoteMailboxes(null, null);
      setRemoteTenant(null, null);
      for (const s of e.running) if (!mine(s)) mark(s, s.by);
      // ricollegati dopo un'interruzione: nel frattempo può essere cambiato qualcosa
      if (connected) (reload(null, 'both'), summariesSoon());
      connected = true;
      break;
    case 'start':
      if (!mine(e.sync)) mark(e.sync, e.sync.by);
      break;
    case 'end':
      if (mine(e.sync)) break;
      mark(e.sync, null);
      if (e.ok) reload(e.sync.clientId, e.sync.kind);
      summariesSoon();
      break;
    case 'changed':
      if (e.what === 'client') reload(e.clientId, 'both');
      if (e.what === 'prices') reload(null, 'tenant');
      summariesSoon();
  }
}

export const listenRemote = (): (() => void) => api.events.onRemote(onRemote);
