// L'interfaccia `Api` dell'app (src/shared/types.ts) servita dal portale: gli stessi passi di src/main/ipc.ts,
// con i moduli dell'app riusati tali e quali (database, Graph, DNS, PowerShell Exchange, valutazione in src/core).
// Differenze: i token sono dell'operatore entrato (tokens.ts), non del cliente; i clienti per ora sono solo il
// tenant WinTech (con GDAP arriveranno da Partner Center); le scritture sui tenant e i PDF arrivano dopo.
// Questo file importa da src/: gira solo nella build (vite.server.config.ts), non con `node index.ts`.

import { existsSync } from 'node:fs';
import type { AppInfo, Client, ClientSummary, MailboxReport, SyncProgress, TenantData, TenantProgress, TenantSummary, Thresholds } from '@shared/types';
import type { ExoRaw, ExoTenantRaw, MailboxSnapshot, TenantSnapshot } from '@core/raw';
import { DEFAULT_THRESHOLDS, evaluate, resolveThresholds } from '@core/mailboxes';
import { evaluateTenantData, summarizeTenant } from '@core/tenant';
import { TREND_WINDOW_DAYS } from '@core/trend';
import { NOTE_MAX } from '@core/accept';
import { portalsFor } from '@core/portals';
import { Store as DataStore, toPublic, type ClientRecord } from '../src/main/db';
import { collectGraph, getOrganization } from '../src/main/graph';
import { collectTenantGraph } from '../src/main/graph-tenant';
import { checkDomains } from '../src/main/dns';
import { runScript, type PwshPaths } from '../src/main/exchange';
import { AuthError, EXO_SCOPES, GRAPH_SCOPES, tokenScopes, type Tokens } from './tokens.ts';
import type { SessionUser } from './session.ts';

declare const __APP_VERSION__: string;

export interface Ctx {
  user: SessionUser;
  role: 'admin' | 'operator';
  /** Registro del portale: chi ha fatto cosa. */
  log(action: string, detail?: string): void;
}

/** Avanzamento degli aggiornamenti, inviato a tutti i browser collegati (/api/eventi). */
export type Emit = (event: 'sync' | 'tenant', data: SyncProgress | TenantProgress) => void;

type Handler = (ctx: Ctx, ...args: never[]) => unknown;

const NOT_YET = {
  clients: 'Nel portale i clienti arriveranno da Partner Center, con GDAP: per ora c’è solo il tenant WinTech',
  writes: 'Le modifiche ai tenant dal portale arrivano in una tappa successiva: per ora si fanno dall’app Mac',
  pdf: 'I report PDF dal portale arrivano in una tappa successiva: per ora si fanno dall’app Mac',
  console: 'La Console Exchange nel portale arriva in una tappa successiva: per ora si usa dall’app Mac',
};
const notYet = (msg: string) => () => {
  throw new Error(msg);
};

export const CONSENT_MISSING =
  'Nel tenant l’app Gestione 365 non ha ancora il consenso amministratore, quindi Microsoft non dà i permessi di lettura. ' +
  'Lo concede un Amministratore globale (o Amministratore applicazioni cloud) del tenant: dal pulsante qui accanto, ' +
  'oppure in Entra › Applicazioni aziendali › Gestione 365 › Autorizzazioni › «Concedi il consenso amministratore».';

/** Permessi di lettura che senza consenso amministratore il token non ha (bastano due spie). */
const GRAPH_PROBE = ['Directory.Read.All', 'User.Read.All'];

export function createHandlers(opts: { data: DataStore; tokens: Tokens; tenantId: string; clientId: string; pwsh: PwshPaths; emit: Emit }) {
  const { data, tokens, emit, pwsh } = opts;
  data.setSetting('clientId', opts.clientId); // tenantData lo usa per riconoscere la nostra app tra quelle del tenant

  // Il tenant WinTech è il primo (e per ora unico) cliente del portale.
  if (!data.listClients().some((c) => c.tenantId === opts.tenantId)) {
    const c = data.addClient('WinTech');
    data.updateClient(c.id, { tenantId: opts.tenantId, status: 'collegato' });
  }

  async function graphToken(ctx: Ctx, c: ClientRecord, force = false): Promise<string> {
    const token = await tokens.token(ctx.user, c.tenantId!, GRAPH_SCOPES, force);
    const have = new Set((tokenScopes(token) ?? GRAPH_PROBE).map((s) => s.toLowerCase()));
    if (!GRAPH_PROBE.some((s) => have.has(s.toLowerCase())))
      throw new AuthError(CONSENT_MISSING, 'consent-required');
    return token;
  }

  /**
   * Consenso mancante → stato del cliente, come nell'app Mac: vale per tutti gli operatori. Un accesso scaduto invece
   * è solo di chi ha chiamato (i token sono per utente): torna a lui come errore, il cliente resta com'è.
   */
  async function withAuth<T>(c: ClientRecord, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AuthError && e.code === 'consent-required') data.updateClient(c.id, { status: 'da-ricollegare', lastError: e.message });
      throw e;
    }
  }

  function client(id: unknown): ClientRecord {
    if (typeof id !== 'string') throw new Error('Cliente non valido');
    const c = data.getClient(id);
    if (!c.tenantId) throw new Error('Cliente senza tenant');
    return c;
  }

  // PowerShell pesa ~150 MB a processo: al massimo due insieme nel container.
  let pwshRunning = 0;
  const pwshQueue: (() => void)[] = [];
  async function withPwsh<T>(fn: () => Promise<T>): Promise<T> {
    if (pwshRunning >= 2) await new Promise<void>((r) => pwshQueue.push(r));
    pwshRunning++;
    try {
      return await fn();
    } finally {
      pwshRunning--;
      pwshQueue.shift()?.();
    }
  }

  // ---------- caselle ----------
  const running = new Map<string, AbortController>();
  const reports = new Map<string, { snapId: number; report: MailboxReport }>();

  function latestReport(clientId: string): MailboxReport | null {
    const snap = data.latestSnapshot<MailboxSnapshot>(clientId, 'mailboxes');
    if (!snap) return null;
    const cached = reports.get(clientId);
    if (cached?.snapId === snap.id) return cached.report;
    const { takenAt } = snap.data;
    const report = evaluate(snap.data, {
      thresholds: data.getClient(clientId).thresholds,
      history: data.mailboxHistory(clientId, new Date(Date.parse(takenAt) - TREND_WINDOW_DAYS * 86_400_000).toISOString()),
      accepted: data.accepted(clientId),
      previous: data.baselineSnapshot<MailboxSnapshot>(clientId, 'mailboxes', { id: snap.id, takenAt }),
    });
    reports.set(clientId, { snapId: snap.id, report });
    return report;
  }

  // ---------- licenze e tenant ----------
  const runningTenant = new Map<string, AbortController>();

  function tenantData(clientId: string): TenantData | null {
    const snap = data.latestSnapshot<TenantSnapshot>(clientId, 'tenant');
    if (!snap) return null;
    return evaluateTenantData(snap.data, {
      prices: data.prices(),
      mailboxes: latestReport(clientId),
      inactiveDays: data.getClient(clientId).thresholds?.inactiveDays,
      accepted: data.accepted(clientId),
      previous: data.baselineSnapshot<TenantSnapshot>(clientId, 'tenant', { id: snap.id, takenAt: snap.data.takenAt }),
      ownAppId: data.getSetting('clientId'),
    });
  }

  /** Verifica l'accesso e, la prima volta, legge nome e dominio del tenant. */
  async function verify(ctx: Ctx, c: ClientRecord, force: boolean): Promise<Client> {
    return withAuth(c, async () => {
      const token = await graphToken(ctx, c, force);
      // i permessi ci sono: il consenso è stato dato (dal portale o direttamente in Entra)
      let patch: Partial<ClientRecord> = { status: 'collegato', lastError: undefined, upn: ctx.user.upn, ...(c.consentAt ? {} : { consentAt: new Date().toISOString() }) };
      if (!c.tenantDomain) {
        const org = await getOrganization(token);
        patch = { ...patch, tenantName: org.name, tenantDomain: org.initialDomain };
      }
      return toPublic(data.updateClient(c.id, patch));
    });
  }

  const handlers = {
    app: {
      info: (): AppInfo => ({ version: __APP_VERSION__, clientId: opts.clientId, pwshAvailable: existsSync(pwsh.pwsh), encryptionAvailable: true, dataDir: 'server' }),
    },
    clients: {
      list: () => data.listClients().map(toPublic),
      add: notYet(NOT_YET.clients),
      rename: notYet(NOT_YET.clients),
      remove: notYet(NOT_YET.clients),
      verify: (ctx: Ctx, id: string) => verify(ctx, client(id), true),
      renewAll: async (ctx: Ctx) => {
        for (const c of data.listClients()) {
          if (!c.tenantId) continue;
          await verify(ctx, c, false).catch(() => {}); // l'esito resta nello stato del cliente
        }
        return data.listClients().map(toPublic);
      },
      setThresholds: (ctx: Ctx, id: string, values: Thresholds | null) => {
        const c = client(id);
        const t = values === null ? null : resolveThresholds(values);
        const custom = t && (Object.keys(DEFAULT_THRESHOLDS) as (keyof Thresholds)[]).some((k) => t[k] !== DEFAULT_THRESHOLDS[k]);
        const r = data.setThresholds(c.id, custom ? t : null);
        reports.delete(c.id);
        ctx.log(custom ? 'soglie modificate' : 'soglie predefinite', c.name);
        return toPublic(r);
      },
      inviteAdmin: notYet(NOT_YET.writes),
      createAdmin: notYet(NOT_YET.writes),
    },
    issues: {
      accept: (ctx: Ctx, clientId: string, key: string, fp: string, note: string) => {
        const c = client(clientId);
        if (typeof key !== 'string' || !key || typeof fp !== 'string') throw new Error('Segnalazione non valida');
        const text = typeof note === 'string' ? note.trim() : '';
        if (!text) throw new Error('Scrivi una nota: serve a ricordare perché la segnalazione è stata accettata');
        if (text.length > NOTE_MAX) throw new Error(`La nota può avere al massimo ${NOTE_MAX} caratteri`);
        data.accept(c.id, key, fp, text);
        reports.delete(c.id);
        ctx.log('segnalazione accettata', `${c.name} · ${key}`);
        return true as const;
      },
      unaccept: (ctx: Ctx, clientId: string, key: string) => {
        const c = client(clientId);
        data.unaccept(c.id, String(key));
        reports.delete(c.id);
        ctx.log('accettazione tolta', `${c.name} · ${key}`);
        return true as const;
      },
    },
    portals: {
      list: (_ctx: Ctx, id: string) => portalsFor(client(id)),
    },
    mailboxes: {
      get: (_ctx: Ctx, id: string) => latestReport(client(id).id),
      sync: async (ctx: Ctx, id: string) => {
        const c = client(id);
        if (running.has(c.id)) throw new Error('Aggiornamento già in corso per questo cliente');
        if (!existsSync(pwsh.pwsh)) throw new Error('PowerShell non è installato nel server');
        const send = (p: Omit<SyncProgress, 'clientId'>) => emit('sync', { ...p, clientId: c.id });
        const ac = new AbortController();
        running.set(c.id, ac);
        const started = Date.now();
        try {
          send({ phase: 'token', done: 0, total: 0, current: '' });
          const [exoToken, graphTok] = await withAuth(c, () => Promise.all([tokens.token(ctx.user, c.tenantId!, EXO_SCOPES), graphToken(ctx, c)]));
          const [exo, graph] = await Promise.all([
            withPwsh(() => runScript<ExoRaw>(pwsh, 'mailboxes.ps1', exoToken, ctx.user.upn, (p) => send(p as Omit<SyncProgress, 'clientId'>), ac.signal)),
            collectGraph(graphTok, ac.signal),
          ]);
          send({ phase: 'salvataggio', done: 0, total: 0, current: '' });
          const snap: MailboxSnapshot = { takenAt: new Date().toISOString(), durationMs: Date.now() - started, exo, graph };
          data.addSnapshot(c.id, 'mailboxes', snap.takenAt, snap.durationMs, snap);
          if (c.status !== 'collegato') data.updateClient(c.id, { status: 'collegato', lastError: undefined });
          ctx.log('aggiornamento caselle', `${c.name} · ${Math.round((Date.now() - started) / 1000)} s`);
          return latestReport(c.id)!;
        } catch (e) {
          ctx.log('aggiornamento caselle non riuscito', `${c.name} · ${(e as Error).message.slice(0, 160)}`);
          throw e;
        } finally {
          running.delete(c.id);
        }
      },
      cancel: (_ctx: Ctx, id: string) => {
        running.get(client(id).id)?.abort();
        return true as const;
      },
      summaries: () => {
        const out: Record<string, ClientSummary> = {};
        for (const c of data.listClients()) {
          const r = latestReport(c.id);
          if (r) out[c.id] = { ...r.summary, takenAt: r.takenAt, changes: r.changes?.items.filter((x) => x.sev === 'warn').length ?? 0 };
        }
        return out;
      },
      exportPdf: notYet(NOT_YET.pdf),
    },
    tenant: {
      get: (_ctx: Ctx, id: string) => tenantData(client(id).id),
      sync: async (ctx: Ctx, id: string) => {
        const c = client(id);
        if (runningTenant.has(c.id)) throw new Error('Aggiornamento già in corso per questo cliente');
        const send = (phase: TenantProgress['phase']) => emit('tenant', { clientId: c.id, phase });
        const ac = new AbortController();
        runningTenant.set(c.id, ac);
        const started = Date.now();
        try {
          send('token');
          const graphTok = await withAuth(c, () => graphToken(ctx, c));
          send('lettura');
          // Exchange è facoltativo, come nell'app Mac: se non risponde restano Graph e DNS.
          const exoRun = existsSync(pwsh.pwsh)
            ? tokens
                .token(ctx.user, c.tenantId!, EXO_SCOPES)
                .then((token) => withPwsh(() => runScript<ExoTenantRaw>(pwsh, 'tenant.ps1', token, ctx.user.upn, () => {}, ac.signal)))
                .then(
                  (exo) => ({ exo, error: null }),
                  (e: Error) => ({ exo: null, error: e.message }),
                )
            : Promise.resolve({ exo: null, error: 'PowerShell non è installato nel server' });
          const [graph, { exo, error: exoError }] = await Promise.all([collectTenantGraph(graphTok, ac.signal), exoRun]);
          if (ac.signal.aborted) throw new Error('Aggiornamento annullato');
          if (!exo && !graph.org && !graph.users && !graph.skus) throw new Error(`Nessun dato letto: ${graph.errors[0]?.message ?? exoError ?? 'errore sconosciuto'}`);

          send('dns');
          const technical = /\.onmicrosoft\.com$/i;
          const domains = graph.domains ? graph.domains.filter((d) => d.verified && d.email).map((d) => d.name) : (exo?.acceptedDomains ?? []);
          const dns = await checkDomains(domains.filter((d) => !technical.test(d)));
          if (ac.signal.aborted) throw new Error('Aggiornamento annullato');

          send('salvataggio');
          const snap: TenantSnapshot = { takenAt: new Date().toISOString(), durationMs: Date.now() - started, graph, exo, exoError, dns };
          data.addSnapshot(c.id, 'tenant', snap.takenAt, snap.durationMs, snap);
          if (c.status !== 'collegato') data.updateClient(c.id, { status: 'collegato', lastError: undefined });
          ctx.log('aggiornamento licenze e tenant', `${c.name} · ${Math.round((Date.now() - started) / 1000)} s${exoError ? ' · Exchange: ' + exoError.slice(0, 120) : ''}`);
          return tenantData(c.id)!;
        } catch (e) {
          ctx.log('aggiornamento licenze e tenant non riuscito', `${c.name} · ${(e as Error).message.slice(0, 160)}`);
          throw e;
        } finally {
          runningTenant.delete(c.id);
        }
      },
      cancel: (_ctx: Ctx, id: string) => {
        runningTenant.get(client(id).id)?.abort();
        return true as const;
      },
      summaries: () => {
        const out: Record<string, TenantSummary> = {};
        for (const c of data.listClients()) {
          const d = tenantData(c.id);
          if (d) out[c.id] = summarizeTenant(d);
        }
        return out;
      },
      setPrice: (ctx: Ctx, part: string, price: number | null) => {
        if (typeof part !== 'string' || !part.trim()) throw new Error('Abbonamento non valido');
        if (price !== null && !(typeof price === 'number' && Number.isFinite(price) && price >= 0)) throw new Error('Il prezzo deve essere un numero, zero o più');
        data.setPrice(part, price);
        ctx.log(price === null ? 'prezzo tolto' : 'prezzo impostato', `${part}${price === null ? '' : ` · ${price} €`}`);
        return true as const;
      },
      setLicenses: notYet(NOT_YET.writes),
      exportPdf: notYet(NOT_YET.pdf),
    },
    console: {
      status: notYet(NOT_YET.console),
      start: notYet(NOT_YET.console),
      run: notYet(NOT_YET.console),
      setMode: notYet(NOT_YET.console),
      stop: notYet(NOT_YET.console),
      log: () => [],
    },
  } satisfies Record<string, Record<string, Handler>>;

  /** Dopo un consenso amministratore riuscito: il cliente del tenant risulta collegato col consenso dato. */
  function consentGiven(tenantId: string): void {
    for (const c of data.listClients()) if (c.tenantId === tenantId) data.updateClient(c.id, { consentAt: new Date().toISOString(), status: 'collegato', lastError: undefined });
  }

  /** Consenso rifiutato da Microsoft (di solito: chi l'ha chiesto non è amministratore del tenant): il motivo sul cliente. */
  function consentFailed(tenantId: string, reason: string): void {
    for (const c of data.listClients())
      if (c.tenantId === tenantId)
        data.updateClient(c.id, {
          status: 'da-ricollegare',
          lastError: `Consenso non concesso: ${reason} Un amministratore del tenant può darlo anche in Entra › Applicazioni aziendali › Gestione 365 › Autorizzazioni › «Concedi il consenso amministratore».`,
        });
  }

  return { handlers, consentGiven, consentFailed };
}

export type Handlers = ReturnType<typeof createHandlers>['handlers'];
