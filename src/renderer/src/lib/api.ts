import type { Api, AppInfo, Client, Portal, PortalKey, Result, Theme } from '@shared/types';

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
  let theme: Theme = 'dark';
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
  };
}

export const api: Api = window.api ?? createMockApi();
export const isMock = !window.api;
