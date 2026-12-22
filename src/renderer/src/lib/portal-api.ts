// L'interfaccia `Api` nel portale web: quasi tutto va al server (server/handlers.ts, POST /api/rpc/<gruppo>/<metodo>).
// Restano nel browser solo le cose del browser: tema e dimensione del testo (localStorage), login e consenso
// (redirect), portali Microsoft (nuova scheda), CSV (download), avanzamento degli aggiornamenti (EventSource).

import type { Api, Client, ConsoleClosed, RemoteEvent, MailboxReport, MyPartnerAccount, Portal, Result, SyncProgress, TenantProgress, Theme } from '@shared/types';
import { mailboxesCsv } from '@core/csv';
import { aoboUrl, isPortalUrl } from '@core/portals';
import { NO_PARTNER_ACCOUNT } from '@core/gdap';
import { applyZoom, PORTAL_DEFAULT_TEXT_SIZE, PORTAL_TEXT_SIZES, rpc, stored } from './portal';

const ok = <T>(data: T): Result<T> => ({ ok: true, data });
const fail = <T>(error: string): Result<T> => ({ ok: false, error });

/** Va alla pagina indicata; la promessa non si risolve (la pagina se ne va), così l'interfaccia resta «in corso». */
const leave = <T>(url: string): Promise<Result<T>> => {
  window.location.href = url;
  return new Promise(() => {});
};

function download(name: string, content: string | Uint8Array<ArrayBuffer>, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Un PDF fatto dal server (Chromium nel container): arriva in base64 e si scarica col suo nome. */
async function pdfDownload(group: 'mailboxes' | 'tenant', args: unknown[]): Promise<Result<string | null>> {
  const r = await rpc<{ name: string; pdf: string }>(group, 'exportPdf', args);
  if (!r.ok) return r;
  download(r.data.name, Uint8Array.from(atob(r.data.pdf), (ch) => ch.charCodeAt(0)), 'application/pdf');
  return ok(r.data.name);
}

/** Avanzamento dagli aggiornamenti: una sola connessione, aperta al primo ascoltatore. */
function progressEvents() {
  const sync = new Set<(p: SyncProgress) => void>();
  const tenant = new Set<(p: TenantProgress) => void>();
  const closed = new Set<(p: ConsoleClosed) => void>();
  const remote = new Set<(e: RemoteEvent) => void>();
  let source: EventSource | null = null;
  const ensure = () => {
    if (source) return;
    source = new EventSource('/api/eventi');
    source.addEventListener('console', (e) => closed.forEach((cb) => cb(JSON.parse((e as MessageEvent).data) as ConsoleClosed)));
    source.addEventListener('dati', (e) => remote.forEach((cb) => cb(JSON.parse((e as MessageEvent).data) as RemoteEvent)));
    source.addEventListener('sync', (e) => sync.forEach((cb) => cb(JSON.parse((e as MessageEvent).data) as SyncProgress)));
    source.addEventListener('tenant', (e) => tenant.forEach((cb) => cb(JSON.parse((e as MessageEvent).data) as TenantProgress)));
  };
  return {
    onSync(cb: (p: SyncProgress) => void) {
      ensure();
      sync.add(cb);
      return () => void sync.delete(cb);
    },
    onTenant(cb: (p: TenantProgress) => void) {
      ensure();
      tenant.add(cb);
      return () => void tenant.delete(cb);
    },
    onClosed(cb: (p: ConsoleClosed) => void) {
      ensure();
      closed.add(cb);
      return () => void closed.delete(cb);
    },
    onRemote(cb: (e: RemoteEvent) => void) {
      ensure();
      remote.add(cb);
      return () => void remote.delete(cb);
    },
  };
}

export function createPortalApi(): Api {
  let theme = (stored.get('theme') as Theme | null) ?? 'system';
  // sul telefono si parte da 1: ingrandito, lo spazio non basterebbe (stessa regola in server/public/theme.js)
  const initial = window.innerWidth < 640 ? 1 : PORTAL_DEFAULT_TEXT_SIZE;
  const size = Number(stored.get('textSize')) || initial;
  let textSize = (PORTAL_TEXT_SIZES as readonly number[]).includes(size) ? size : initial;
  applyZoom(textSize);

  const portals = new Map<string, Portal[]>(); // per aprire un portale senza aspettare la rete (blocco dei popup)
  const known = new Map<string, Client>(); // clienti dall'ultimo elenco: i link dei clienti GDAP vanno «per conto del cliente»
  // il mio account partner: senza, i portali Microsoft dei clienti GDAP non si aprono (si saprebbe solo dopo il login)
  let mine: MyPartnerAccount | null = null;
  const loadMine = async () => {
    const r = await rpc<MyPartnerAccount>('partner', 'myAccount', []);
    if (r.ok) mine = r.data;
    return r;
  };
  void loadMine();
  const blocked = (id: string) => !!known.get(id)?.gdapId && !mine?.ok;
  const events = progressEvents();
  const call = <T>(group: string, method: string) => (...args: unknown[]) => rpc<T>(group, method, args) as Promise<Result<T>>;

  return {
    app: {
      info: call('app', 'info'),
      setClientId: async () => fail('Nel portale il client ID è nella configurazione del server'),
      getTheme: async () => ok(theme),
      setTheme: async (t) => {
        theme = t;
        stored.set('theme', t);
        return ok(t);
      },
      getTextSize: async () => ok(textSize),
      setTextSize: async (f) => {
        textSize = f;
        stored.set('textSize', String(f));
        applyZoom(f);
        return ok(f);
      },
    },
    clients: {
      list: async () => {
        const r = await rpc<Client[]>('clients', 'list', []);
        if (r.ok) for (const c of r.data) known.set(c.id, c);
        return r;
      },
      add: call('clients', 'add'),
      rename: call('clients', 'rename'),
      remove: call('clients', 'remove'),
      // consenso amministratore nel tenant e nuovo accesso: pagine Microsoft, poi si torna al portale
      // il server sceglie il tenant: WinTech, o quello del cliente GDAP (consenso dato dall'account di servizio)
      consent: (id) => leave(`/consenso?cliente=${encodeURIComponent(id)}`),
      // un cliente GDAP si ricollega in silenzio con l'account di servizio; il tenant WinTech con un nuovo accesso
      login: async (id) => {
        const r = await call<Client>('clients', 'login')(id);
        return !r.ok && r.code === 'relogin' ? leave('/login') : r;
      },
      verify: call('clients', 'verify'),
      renewAll: call('clients', 'renewAll'),
      setThresholds: call('clients', 'setThresholds'),
      inviteAdmin: call('clients', 'inviteAdmin'),
      createAdmin: call('clients', 'createAdmin'),
      adminLogin: (id) => leave(`/accesso-cliente?cliente=${encodeURIComponent(id)}`),
      adminAccess: call('clients', 'adminAccess'),
      adminAccessEnd: call('clients', 'adminAccessEnd'),
    },
    issues: {
      accept: call('issues', 'accept'),
      unaccept: call('issues', 'unaccept'),
    },
    portals: {
      list: async (id) => {
        const r = await rpc<Portal[]>('portals', 'list', [id]);
        if (r.ok) portals.set(id, r.data);
        return r;
      },
      // nel browser un portale si apre in una nuova scheda, con l'account Microsoft di chi è entrato
      open: async (id, key) => {
        if (blocked(id)) return fail(NO_PARTNER_ACCOUNT);
        const url = portals.get(id)?.find((p) => p.key === key)?.url;
        if (!url) return fail('Portale non disponibile per questo cliente');
        window.open(url, '_blank', 'noopener');
        return ok(true as const);
      },
      openUrl: async (id, url) => {
        if (!isPortalUrl(url)) return fail('Indirizzo non valido');
        if (blocked(id)) return fail(NO_PARTNER_ACCOUNT);
        const c = known.get(id);
        window.open(c ? aoboUrl(url, c) : url, '_blank', 'noopener');
        return ok(true as const);
      },
    },
    mailboxes: {
      get: call('mailboxes', 'get'),
      sync: call('mailboxes', 'sync'),
      cancel: call('mailboxes', 'cancel'),
      summaries: call('mailboxes', 'summaries'),
      exportCsv: async (id) => {
        const [r, cs] = await Promise.all([rpc<MailboxReport | null>('mailboxes', 'get', [id]), rpc<Client[]>('clients', 'list')]);
        if (!r.ok) return r;
        if (!r.data) return fail('Nessun dato da esportare: aggiorna prima le caselle');
        const name = (cs.ok ? cs.data.find((c) => c.id === id)?.name : null) ?? 'cliente';
        const file = `${name.replace(/[\\/:*?"<>|]/g, '-')} — caselle ${r.data.takenAt.slice(0, 10)}.csv`;
        download(file, mailboxesCsv(r.data), 'text/csv;charset=utf-8');
        return ok(file);
      },
      exportPdf: (id) => pdfDownload('mailboxes', [id]),
    },
    tenant: {
      get: call('tenant', 'get'),
      sync: call('tenant', 'sync'),
      cancel: call('tenant', 'cancel'),
      summaries: call('tenant', 'summaries'),
      setPrice: call('tenant', 'setPrice'),
      setLicenses: call('tenant', 'setLicenses'),
      createUser: call('tenant', 'createUser'),
      createShared: call('tenant', 'createShared'),
      removeUser: call('tenant', 'removeUser'),
      exportPdf: (id, report) => pdfDownload('tenant', [id, report]),
    },
    console: {
      status: call('console', 'status'),
      start: call('console', 'start'),
      run: call('console', 'run'),
      setMode: call('console', 'setMode'),
      stop: call('console', 'stop'),
      log: call('console', 'log'),
    },
    partner: {
      status: call('partner', 'status'),
      // l'account di servizio si collega con le pagine Microsoft: si lascia il portale e si torna qui
      connect: () => leave('/partner/collega'),
      disconnect: call('partner', 'disconnect'),
      relationships: call('partner', 'relationships'),
      request: call('partner', 'request'),
      link: call('partner', 'link'),
      members: call('partner', 'members'),
      myAccount: loadMine,
      setMyAccount: async (upn) => {
        const r = await rpc<MyPartnerAccount>('partner', 'setMyAccount', [upn]);
        if (r.ok) mine = r.data;
        return r;
      },
    },
    onboarding: {
      list: call('onboarding', 'list'),
      check: call('onboarding', 'check'),
      import: call('onboarding', 'import'),
      update: call('onboarding', 'update'),
      remove: call('onboarding', 'remove'),
    },
    events: {
      onSyncProgress: events.onSync,
      onTenantProgress: events.onTenant,
      onConsoleClosed: events.onClosed,
      onRemote: events.onRemote,
    },
  };
}
