import type { Api, AppInfo, Client, ClientSummary, MailboxReport, Portal, PortalKey, Result, SyncProgress, TenantData, TenantProgress, TenantSummary, Theme } from '@shared/types';
import type { MailboxSnapshot, TenantSnapshot } from '@core/raw';
import { evaluate } from '@core/mailboxes';
import { evaluateTenantData, summarizeTenant } from '@core/tenant';
import { sampleSnapshot, sampleTenantSnapshot } from '@core/sample';

declare global {
  interface Window {
    api?: Api;
  }
}

/**
 * Fuori da Electron (anteprima nel browser con `vite`) l'interfaccia usa dati finti,
 * così si può lavorare sul design senza tenant. Clienti di fantasia.
 */
function createMockApi(): Api {
  const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
  const ok = <T>(data: T): Result<T> => ({ ok: true, data });
  let theme: Theme = 'system';
  let clientId: string | null = '11111111-2222-3333-4444-555555555555';
  const now = Date.now();
  const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
  let clients: Client[] = [
    { id: 'a', name: 'Studio Legale Ferri', status: 'collegato', createdAt: iso(9000), tenantId: '6f1c2a90-1d0e-4c55-9b1a-3f0e2d7c8a11', tenantName: 'Studio Legale Ferri & Associati', tenantDomain: 'studioferri.onmicrosoft.com', upn: 'admin@studioferri.onmicrosoft.com', loggedAt: iso(42), consentAt: iso(8000) },
    { id: 'b', name: 'Officine Brandi', status: 'da-ricollegare', createdAt: iso(20000), tenantId: '0b9e44d2-7a3f-4e1c-8d26-51c0aa93e7f4', tenantName: 'Officine Meccaniche Brandi S.p.A.', tenantDomain: 'brandispa.onmicrosoft.com', upn: 'it.admin@brandispa.it', loggedAt: iso(60 * 24 * 95), consentAt: iso(60 * 24 * 300), lastError: 'Sessione scaduta: ricollega il cliente' },
    { id: 'c', name: 'Farmacia Corsini', status: 'collegato', createdAt: iso(5000), tenantId: 'c3d5e7f9-1a2b-4c6d-8e0f-a1b2c3d4e5f6', tenantName: 'Farmacia Corsini', tenantDomain: 'farmaciacorsini.onmicrosoft.com', upn: 'admin@farmaciacorsini.onmicrosoft.com', loggedAt: iso(60 * 5), consentAt: iso(4000) },
    { id: 'd', name: 'Cantina Valdera', status: 'nuovo', createdAt: iso(3) },
    { id: 'e', name: 'Geom. Lupi', status: 'collegato', createdAt: iso(12000), tenantId: 'aa12bb34-cc56-4d78-9e90-f1a2b3c4d5e6', tenantName: 'Studio Tecnico Lupi', tenantDomain: 'studiolupi.onmicrosoft.com', upn: 'admin@studiolupi.onmicrosoft.com', loggedAt: iso(60 * 26), consentAt: iso(11000) },
  ];
  const info = (): AppInfo => ({ version: '0.0.1', clientId, pwshAvailable: true, encryptionAvailable: true, dataDir: '~/Library/Application Support/Gestione 365' });
  const find = (id: string) => clients.find((c) => c.id === id)!;
  const connect = async (id: string, consent: boolean) => {
    await wait(1400);
    const c = find(id);
    Object.assign(c, {
      status: 'collegato',
      tenantId: c.tenantId ?? crypto.randomUUID(),
      tenantName: c.tenantName ?? c.name,
      tenantDomain: c.tenantDomain ?? `${c.name.toLowerCase().replace(/[^a-z]/g, '')}.onmicrosoft.com`,
      upn: c.upn ?? `admin@${c.name.toLowerCase().replace(/[^a-z]/g, '')}.onmicrosoft.com`,
      loggedAt: new Date().toISOString(),
      lastError: undefined,
      ...(consent ? { consentAt: new Date().toISOString() } : {}),
    } satisfies Partial<Client>);
    return ok({ ...c });
  };
  const portals = (c: Client): Portal[] => {
    const p = c.tenantDomain?.replace('.onmicrosoft.com', '');
    const all: [PortalKey, string, string, string | null][] = [
      ['admin', 'Microsoft 365', 'Interfaccia di amministrazione: utenti, licenze, fatturazione', 'https://admin.microsoft.com/'],
      ['exchange', 'Exchange', 'Caselle, flussi di posta, policy di conservazione', 'https://admin.exchange.microsoft.com/'],
      ['entra', 'Entra ID', 'Identità, accesso condizionale, app aziendali', 'https://entra.microsoft.com/'],
      ['defender', 'Defender', 'Sicurezza, quarantena, criteri anti-phishing', 'https://security.microsoft.com/'],
      ['purview', 'Purview', 'Conservazione, audit, eDiscovery', 'https://purview.microsoft.com/'],
      ['teams', 'Teams', 'Criteri di riunione, telefonia, app', 'https://admin.teams.microsoft.com/'],
      ['sharepoint', 'SharePoint', 'Siti, condivisione esterna, spazio di archiviazione', p ? `https://${p}-admin.sharepoint.com/` : null],
      ['intune', 'Intune', 'Dispositivi, conformità, distribuzione app', 'https://intune.microsoft.com/'],
    ];
    return all.map(([key, name, description, url]) => ({ key, name, description, url }));
  };

  // caselle: due clienti già aggiornati con il tenant di esempio, gli altri mai
  const snaps = new Map<string, MailboxSnapshot>();
  const sampleFor = (c: Client, minutesAgo: number, only?: string[]) => {
    const s = sampleSnapshot(now - minutesAgo * 60_000, c.tenantDomain!.replace('.onmicrosoft.com', '.it'));
    if (only) s.exo.mailboxes = s.exo.mailboxes.filter((m) => only.includes(m.id));
    return s;
  };
  snaps.set('a', sampleFor(find('a'), 95));
  snaps.set('c', sampleFor(find('c'), 60 * 26, ['u1', 'u3', 'u6', 's3', 's2']));
  const reportOf = (id: string): MailboxReport | null => (snaps.has(id) ? evaluate(snaps.get(id)!) : null);
  const listeners = new Set<(p: SyncProgress) => void>();
  const running = new Set<string>();

  // licenze e tenant: gli stessi due clienti già aggiornati; prezzi d'esempio, uguali per tutti
  const tenantSnaps = new Map<string, TenantSnapshot>();
  const sampleTenantFor = (c: Client, minutesAgo: number) => sampleTenantSnapshot(Date.now() - minutesAgo * 60_000, c.tenantDomain!.replace('.onmicrosoft.com', '.it'));
  tenantSnaps.set('a', sampleTenantFor(find('a'), 80));
  tenantSnaps.set('c', sampleTenantFor(find('c'), 60 * 30));
  const prices: Record<string, number> = { O365_BUSINESS_PREMIUM: 11.7, EXCHANGEENTERPRISE: 7.5 };
  const tenantOf = (id: string): TenantData | null => (tenantSnaps.has(id) ? evaluateTenantData(tenantSnaps.get(id)!, { prices, mailboxes: reportOf(id) }) : null);
  const tenantListeners = new Set<(p: TenantProgress) => void>();
  const tenantRunning = new Set<string>();

  return {
    app: {
      info: async () => ok(info()),
      setClientId: async (v) => {
        clientId = v;
        return ok(info());
      },
      getTheme: async () => ok(theme),
      setTheme: async (t) => {
        theme = t;
        return ok(t);
      },
    },
    clients: {
      list: async () => (await wait(120), ok(clients.map((c) => ({ ...c })))),
      add: async (name) => {
        const c: Client = { id: crypto.randomUUID(), name, status: 'nuovo', createdAt: new Date().toISOString() };
        clients = [...clients, c];
        return ok(c);
      },
      rename: async (id, name) => {
        find(id).name = name;
        return ok({ ...find(id) });
      },
      remove: async (id) => {
        clients = clients.filter((c) => c.id !== id);
        return ok(true as const);
      },
      consent: (id) => connect(id, true),
      login: (id) => connect(id, false),
      verify: async (id) => (await wait(600), ok({ ...find(id) })),
    },
    portals: {
      list: async (id) => ok(portals(find(id))),
      open: async () => ok(true as const),
    },
    mailboxes: {
      get: async (id) => (await wait(150), ok(reportOf(id))),
      sync: async (id) => {
        const c = find(id);
        if (c.status !== 'collegato') return { ok: false, error: 'Cliente non ancora collegato' };
        running.add(id);
        const emit = (p: Omit<SyncProgress, 'clientId'>) => listeners.forEach((l) => l({ ...p, clientId: id }));
        const prev = snaps.get(id) ?? sampleFor(c, 0);
        emit({ phase: 'token', done: 0, total: 0, current: '' });
        await wait(500);
        emit({ phase: 'connessione', done: 0, total: 0, current: '' });
        await wait(900);
        emit({ phase: 'configurazione', done: 0, total: 0, current: '' });
        await wait(500);
        const list = prev.exo.mailboxes;
        for (let i = 0; i < list.length; i++) {
          if (!running.has(id)) return { ok: false, error: 'Aggiornamento annullato' };
          emit({ phase: 'caselle', done: i + 1, total: list.length, current: list[i].address });
          await wait(260);
        }
        running.delete(id);
        snaps.set(id, { ...prev, takenAt: new Date().toISOString(), durationMs: 5200 });
        return ok(reportOf(id)!);
      },
      cancel: async (id) => (running.delete(id), ok(true as const)),
      summaries: async () => {
        const out: Record<string, ClientSummary> = {};
        for (const id of snaps.keys()) {
          const r = reportOf(id);
          if (r && clients.some((c) => c.id === id)) out[id] = { ...r.summary, takenAt: r.takenAt };
        }
        return ok(out);
      },
      exportCsv: async () => (await wait(300), ok('~/Downloads/esempio — caselle.csv')),
      exportPdf: async () => (await wait(900), ok('~/Downloads/esempio — report caselle.pdf')),
    },
    tenant: {
      get: async (id) => (await wait(150), ok(tenantOf(id))),
      sync: async (id) => {
        const c = find(id);
        if (c.status !== 'collegato') return { ok: false, error: 'Cliente non ancora collegato' };
        tenantRunning.add(id);
        for (const [phase, ms] of [['token', 500], ['lettura', 1800], ['dns', 1000], ['salvataggio', 300]] as const) {
          if (!tenantRunning.has(id)) return { ok: false, error: 'Aggiornamento annullato' };
          tenantListeners.forEach((l) => l({ clientId: id, phase }));
          await wait(ms);
        }
        if (!tenantRunning.delete(id)) return { ok: false, error: 'Aggiornamento annullato' };
        tenantSnaps.set(id, { ...sampleTenantFor(c, 0), durationMs: 3600 });
        return ok(tenantOf(id)!);
      },
      cancel: async (id) => (tenantRunning.delete(id), ok(true as const)),
      summaries: async () => {
        const out: Record<string, TenantSummary> = {};
        for (const id of tenantSnaps.keys()) {
          const d = tenantOf(id);
          if (d && clients.some((c) => c.id === id)) out[id] = summarizeTenant(d);
        }
        return ok(out);
      },
      setPrice: async (part, price) => {
        if (price == null) delete prices[part];
        else prices[part] = price;
        return ok(true as const);
      },
    },
    events: {
      onSyncProgress(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      onTenantProgress(cb) {
        tenantListeners.add(cb);
        return () => tenantListeners.delete(cb);
      },
    },
  };
}

export const api: Api = window.api ?? createMockApi();
export const isMock = !window.api;
