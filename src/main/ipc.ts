import { app, BrowserWindow, dialog, ipcMain, nativeTheme, safeStorage, shell, type WebContents } from 'electron';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppInfo, Client, ClientSummary, MailboxReport, Result, SyncProgress, Theme, PortalKey } from '@shared/types';
import type { MailboxSnapshot } from '@core/raw';
import { evaluate } from '@core/mailboxes';
import { mailboxesCsv } from '@core/csv';
import { mailboxReportHtml } from '@core/report-html';
import { htmlToPdf } from './pdf';
import { Store, toPublic, type ClientRecord } from './db';
import { Auth, AuthError, EXO_SCOPES, GRAPH_SCOPES, type LoginResult } from './auth';
import { collectGraph, getOrganization } from './graph';
import { pwshPaths, runMailboxScript } from './exchange';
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

  const paths = pwshPaths(app.getAppPath());
  const pwshPath = paths.pwsh;
  const info = (): AppInfo => ({
    version: app.getVersion(),
    clientId: store.getSetting('clientId') ?? null,
    pwshAvailable: existsSync(pwshPath),
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    dataDir,
  });

  // Ogni handler restituisce Result<T>: niente eccezioni che attraversano l'IPC.
  // `this` è il WebContents che ha chiamato (per gli eventi di avanzamento e i dialoghi).
  const handle = <A extends unknown[], T>(channel: string, fn: (this: WebContents, ...args: A) => T | Promise<T>) =>
    ipcMain.handle(channel, async (e, ...args): Promise<Result<T>> => {
      try {
        return { ok: true, data: await fn.call(e.sender, ...(args as A)) };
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
  handle('app:getTheme', () => (store.getSetting('theme') as Theme | undefined) ?? 'system');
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

  // ---------- Caselle ----------
  const running = new Map<string, AbortController>();
  const reports = new Map<number, MailboxReport>(); // per id dello snapshot: si valuta una volta sola

  function latestReport(clientId: string): MailboxReport | null {
    const snap = store.latestSnapshot<MailboxSnapshot>(clientId, 'mailboxes');
    if (!snap) return null;
    let r = reports.get(snap.id);
    if (!r) reports.set(snap.id, (r = evaluate(snap.data)));
    return r;
  }

  handle('mailboxes:get', (id: string) => latestReport(id));

  handle('mailboxes:sync', async function (id: string) {
    if (running.has(id)) throw new Error('Aggiornamento già in corso per questo cliente');
    const c = store.getClient(id);
    if (!c.upn || !c.tenantId) throw new Error('Cliente non ancora collegato');
    const sender = this;
    const send = (p: Omit<SyncProgress, 'clientId'>) => {
      if (!sender.isDestroyed()) sender.send('sync:progress', { ...p, clientId: id } satisfies SyncProgress);
    };
    const ac = new AbortController();
    running.set(id, ac);
    const started = Date.now();
    try {
      send({ phase: 'token', done: 0, total: 0, current: '' });
      const [exoToken, graphToken] = await withAuthErrors(c, () => Promise.all([getAuth().token(c, EXO_SCOPES), getAuth().token(c, GRAPH_SCOPES)]));
      const [exo, graph] = await Promise.all([
        runMailboxScript(paths, exoToken, c.upn, (p) => send(p as Omit<SyncProgress, 'clientId'>), ac.signal),
        collectGraph(graphToken),
      ]);
      send({ phase: 'salvataggio', done: 0, total: 0, current: '' });
      const snap: MailboxSnapshot = { takenAt: new Date().toISOString(), durationMs: Date.now() - started, exo, graph };
      const snapId = store.addSnapshot(id, 'mailboxes', snap.takenAt, snap.durationMs, snap);
      const report = evaluate(snap);
      reports.set(snapId, report);
      if (c.status !== 'collegato') store.updateClient(id, { status: 'collegato', lastError: undefined });
      return report;
    } finally {
      running.delete(id);
    }
  });

  handle('mailboxes:cancel', (id: string) => {
    running.get(id)?.abort();
    return true as const;
  });

  handle('mailboxes:summaries', () => {
    const out: Record<string, ClientSummary> = {};
    for (const c of store.listClients()) {
      const r = latestReport(c.id);
      if (r) out[c.id] = { ...r.summary, takenAt: r.takenAt };
    }
    return out;
  });

  handle('mailboxes:exportCsv', async function (id: string) {
    const c = store.getClient(id);
    const r = latestReport(id);
    if (!r) throw new Error('Nessun dato da esportare: aggiorna prima le caselle');
    const day = r.takenAt.slice(0, 10);
    const safe = c.name.replace(/[\\/:*?"<>|]/g, '-');
    const win = BrowserWindow.fromWebContents(this);
    const opts = { defaultPath: path.join(app.getPath('downloads'), `${safe} — caselle ${day}.csv`), filters: [{ name: 'CSV', extensions: ['csv'] }] };
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return null;
    await writeFile(res.filePath, mailboxesCsv(r), 'utf8');
    return res.filePath;
  });

  handle('mailboxes:exportPdf', async function (id: string) {
    const c = store.getClient(id);
    const r = latestReport(id);
    if (!r) throw new Error('Nessun dato da esportare: aggiorna prima le caselle');
    const day = r.takenAt.slice(0, 10);
    const safe = c.name.replace(/[\\/:*?"<>|]/g, '-');
    const win = BrowserWindow.fromWebContents(this);
    const opts = { defaultPath: path.join(app.getPath('downloads'), `${safe} — report caselle ${day}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] };
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return null;
    const when = new Date(r.takenAt).toLocaleDateString('it-IT');
    const pdf = await htmlToPdf((fontCss) => mailboxReportHtml({ client: c, report: r, fontCss }), `${c.name} · Report caselle e archiviazione · dati del ${when}`);
    await writeFile(res.filePath, pdf);
    shell.showItemInFolder(res.filePath);
    return res.filePath;
  });

  // ---------- Portali ----------
  handle('portals:list', (id: string) => portalsFor(store.getClient(id)));
  handle('portals:open', (id: string, key: PortalKey) => {
    openPortal(store.getClient(id), key);
    return true as const;
  });
}
