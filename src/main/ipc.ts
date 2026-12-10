import { app, ipcMain, nativeTheme, safeStorage } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { AppInfo, Client, Result, Theme, PortalKey } from '@shared/types';
import { Store, toPublic, type ClientRecord } from './db';
import { Auth, AuthError, GRAPH_SCOPES, type LoginResult } from './auth';
import { getOrganization } from './graph';
import { openPortal, portalsFor } from './portals';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerIpc(store: Store, dataDir: string) {
  let auth: Auth | null = null;
  const getAuth = () => {
    const clientId = store.getSetting('clientId');
    if (!clientId) throw new Error('Client ID dell’app non configurato');
    if (!auth || auth.clientId !== clientId) auth = new Auth(clientId, dataDir);
    return auth;
  };

  const pwshPath = path.join(app.getAppPath(), 'resources', 'pwsh', 'pwsh');
  const info = (): AppInfo => ({
    version: app.getVersion(),
    clientId: store.getSetting('clientId') ?? null,
    pwshAvailable: existsSync(pwshPath),
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    dataDir,
  });

  // Ogni handler restituisce Result<T>: niente eccezioni che attraversano l'IPC.
  const handle = <A extends unknown[], T>(channel: string, fn: (...args: A) => T | Promise<T>) =>
    ipcMain.handle(channel, async (_e, ...args): Promise<Result<T>> => {
      try {
        return { ok: true, data: await fn(...(args as A)) };
      } catch (e) {
        const err = e as Error & { code?: string };
        return { ok: false, error: err.message, code: err instanceof AuthError ? err.code : undefined };
      }
    });

  /** Dopo un login riuscito: legge nome e dominio del tenant e segna il cliente come collegato. */
  async function afterLogin(c: ClientRecord, r: LoginResult, consent: boolean): Promise<Client> {
    let updated = store.updateClient(c.id, {
      homeAccountId: r.homeAccountId,
      tenantId: r.tenantId,
      upn: r.upn,
      status: 'collegato',
      loggedAt: new Date().toISOString(),
      lastError: undefined,
      ...(consent ? { consentAt: new Date().toISOString() } : {}),
    });
    try {
      const org = await getOrganization(await getAuth().token(updated, GRAPH_SCOPES));
      updated = store.updateClient(c.id, { tenantName: org.name, tenantDomain: org.initialDomain });
    } catch (e) {
      // Login riuscito ma Graph negato: quasi sempre consenso incompleto
      updated = store.updateClient(c.id, { status: 'da-ricollegare', lastError: `Graph: ${(e as Error).message}` });
    }
    return toPublic(updated);
  }

  async function withAuthErrors<T>(c: ClientRecord, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AuthError && e.code !== 'cancelled') {
        store.updateClient(c.id, { status: c.homeAccountId ? 'da-ricollegare' : 'nuovo', lastError: e.message });
      }
      throw e;
    }
  }

  // ---------- App ----------
  handle('app:info', info);
  handle('app:setClientId', (clientId: string) => {
    const v = clientId.trim();
    if (!GUID.test(v)) throw new Error('Il client ID deve essere un GUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)');
    store.setSetting('clientId', v);
    return info();
  });
  handle('app:getTheme', () => (store.getSetting('theme') as Theme | undefined) ?? 'dark');
  handle('app:setTheme', (theme: Theme) => {
    store.setSetting('theme', theme);
    nativeTheme.themeSource = theme;
    return theme;
  });

  // ---------- Clienti ----------
  handle('clients:list', () => store.listClients().map(toPublic));
  handle('clients:add', (name: string) => {
    const n = name.trim();
    if (!n) throw new Error('Il nome del cliente è obbligatorio');
    return toPublic(store.addClient(n));
  });
  handle('clients:rename', (id: string, name: string) => {
    const n = name.trim();
    if (!n) throw new Error('Il nome del cliente è obbligatorio');
    return toPublic(store.updateClient(id, { name: n }));
  });
  handle('clients:remove', async (id: string) => {
    const c = store.getClient(id);
    if (store.getSetting('clientId')) await getAuth().forget(c);
    store.removeClient(id);
    return true as const;
  });
  handle('clients:consent', async (id: string) => {
    const c = store.getClient(id);
    return withAuthErrors(c, async () => afterLogin(c, await getAuth().consentAndLogin(c), true));
  });
  handle('clients:login', async (id: string) => {
    const c = store.getClient(id);
    return withAuthErrors(c, async () => afterLogin(c, await getAuth().login(c), false));
  });
  handle('clients:verify', async (id: string) => {
    const c = store.getClient(id);
    return withAuthErrors(c, async () => {
      await getAuth().token(c, GRAPH_SCOPES);
      return toPublic(store.updateClient(id, { status: 'collegato', lastError: undefined }));
    });
  });

  // ---------- Portali ----------
  handle('portals:list', (id: string) => portalsFor(store.getClient(id)));
  handle('portals:open', (id: string, key: PortalKey) => {
    openPortal(store.getClient(id), key);
    return true as const;
  });
}
