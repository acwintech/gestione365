// L'interfaccia `Api` dell'app (src/shared/types.ts) servita dal portale: gli stessi passi di src/main/ipc.ts,
// con i moduli dell'app riusati tali e quali (database, Graph, DNS, PowerShell Exchange, valutazione in src/core).
// Differenze: sul tenant WinTech i token sono dell'operatore entrato (tokens.ts); sugli altri clienti (GDAP) sono
// dell'account di servizio del tenant CSP (partner.ts), uguale per tutti gli operatori. I PDF li stampa Chromium nel
// container (pdf.ts) e vanno al browser in base64; la Console tiene le sessioni PowerShell sul server.
// Questo file importa da src/: gira solo nella build (vite.server.config.ts), non con `node index.ts`.

import { existsSync } from 'node:fs';
import type { AppInfo, Client, ClientSummary, ConsoleMode, ConsoleRunResult, ConsoleStatus, TenantReportKind, GdapMember, GdapOverview, MyPartnerAccount, GdapRequestResult, MailboxReport, PartnerStatus, SyncProgress, TenantData, TenantProgress, TenantSummary, Thresholds, ConsoleClosed, RemoteEvent, RemoteSync } from '@shared/types';
import { parseTenantInput } from '@core/clients';
import { GDAP_GROUP, GDAP_NO_GLOBAL_ADMIN, memberProblem } from '@core/gdap';
import type { ExoRaw, ExoTenantRaw, MailboxSnapshot, TenantSnapshot } from '@core/raw';
import { DEFAULT_THRESHOLDS, evaluate, resolveThresholds } from '@core/mailboxes';
import { evaluateTenantData, summarizeTenant } from '@core/tenant';
import { PendingChanges, type PendingChange } from '@core/pending';
import { TREND_WINDOW_DAYS } from '@core/trend';
import { NOTE_MAX } from '@core/accept';
import { portalsFor } from '@core/portals';
import { Store as DataStore, toPublic, type ClientRecord } from '../src/main/db';
import { collectGraph, getOrganization, resolveTenantId } from '../src/main/graph';
import { onboardingCheck, onboardingImport, onboardingUpdate } from '../src/main/onboarding';
import type { OnboardingItem, OnboardingList, OnboardingPatch, OnboardingRow } from '@core/onboarding';
import { gdapOverview, firstAccess, gdapPrepareLink, gdapRequest, loggedWrite } from '../src/main/gdap-flow';
import { findGdapGroup, groupMembers } from '../src/main/graph-partner';
import { grantAppConsent, PARTNER_CENTER_SCOPES, type ConsentOutcome } from '../src/main/partner-center';
import type { ServiceAccount } from './partner.ts';
import type { UserRole } from './db.ts';
import { collectTenantGraph } from '../src/main/graph-tenant';
import { checkDomains } from '../src/main/dns';
import { runScript, withFreshToken, type ExoAccount, type PwshPaths } from '../src/main/exchange';
import { ConsoleError, ConsoleSession } from '../src/main/console';
import { mailboxReportHtml } from '@core/report-html';
import { licensesReportHtml, tenantReportHtml } from '@core/report-tenant';
import type { PdfPrinter } from './pdf.ts';
import { missingScopes, validAlias, validEmail, type AdminAccess, type AdminAccessOutcome, type CreateAdminInput, type InviteAdminInput, type CreateSharedInput, type CreateSharedResult, type CreateUserInput, type CreateUserResult, type LicenseChange, type RemoveUserInput, type RemoveUserResult, type WriteKind } from '@core/admins';
import { createInternalAdmin, inviteGlobalAdmin, isGlobalAdmin, setUserLicenses, tenantCountry } from '../src/main/graph-admin';
import { createdChange, recentExo, removedChange, userCreate, userRemove, type SharedMailboxRaw, sharedCreate, type NewSharedRaw } from '../src/main/user-flow';
import { AuthError, EXO_SCOPES, GRAPH_SCOPES, tokenScopes, tokenTenant, type Tokens } from './tokens.ts';
import type { SessionUser } from './session.ts';

declare const __APP_VERSION__: string;

export interface Ctx {
  user: SessionUser;
  role: UserRole;
  /** Registro del portale: chi ha fatto cosa. */
  log(action: string, detail?: string): void;
}

/**
 * Eventi per i browser collegati (/api/eventi): avanzamento degli aggiornamenti, dati cambiati, Console chiusa. A tutti,
 * o solo a un utente (`to`), o a tutti tranne uno (`except`).
 */
export type Emit = (event: 'sync' | 'tenant' | 'dati' | 'console', data: SyncProgress | TenantProgress | RemoteEvent | ConsoleClosed, only?: { to?: string; except?: string }) => void;

type Handler = (ctx: Ctx, ...args: never[]) => unknown;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Partner Center dice che il consenso c'è già, ma i permessi mancano: lo può completare solo un amministratore. */
export const CONSENT_PARTIAL =
  'L’app Gestione 365 è già nel tenant, ma senza tutti i permessi, e Partner Center non li può aggiungere. Serve il consenso ' +
  'di un amministratore: pulsante «Consenso amministratore» sulla scheda del cliente, oppure Entra › Applicazioni aziendali › ' +
  'Gestione 365 › Autorizzazioni › «Concedi il consenso amministratore». Se è appena stato dato, riprova tra un minuto.';
export const CONSENT_MISSING =
  'Nel tenant l’app Gestione 365 non ha ancora il consenso amministratore, quindi Microsoft non dà i permessi di lettura. ' +
  'Lo concede un Amministratore globale (o Amministratore applicazioni cloud) del tenant: dal pulsante qui accanto, ' +
  'oppure in Entra › Applicazioni aziendali › Gestione 365 › Autorizzazioni › «Concedi il consenso amministratore».';

/** Permessi di lettura che senza consenso amministratore il token non ha (bastano due spie). */
const GRAPH_PROBE = ['Directory.Read.All', 'User.Read.All'];

/** Nome di file senza i caratteri che i sistemi non accettano. */
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, '-');

export function createHandlers(opts: { data: DataStore; tokens: Tokens; service: ServiceAccount | null; tenantId: string; clientId: string; pwsh: PwshPaths; emit: Emit; pdf: PdfPrinter; /** Amministratori e operatori del portale: a chi si assegna un cliente da collegare. */ people?: () => string[] }) {
  const { data, tokens, emit, pwsh, service } = opts;
  const people = () => [...new Set((opts.people?.() ?? []).map((u) => u.toLowerCase()))].sort();
  data.setSetting('clientId', opts.clientId); // tenantData lo usa per riconoscere la nostra app tra quelle del tenant

  // Il tenant WinTech è il primo (e per ora unico) cliente del portale.
  if (!data.listClients().some((c) => c.tenantId === opts.tenantId)) {
    const c = data.addClient('WinTech');
    data.updateClient(c.id, { tenantId: opts.tenantId, status: 'collegato' });
  }

  /** Il tenant WinTech si legge con l'operatore entrato; ogni altro cliente con l'account di servizio (GDAP). */
  // il tenant WinTech si apre con l'account di chi è entrato; con una relazione GDAP anche lui con l'account di servizio
  const homeTenant = (c: ClientRecord) => c.tenantId?.toLowerCase() === opts.tenantId.toLowerCase();
  const viaService = (c: ClientRecord) => !homeTenant(c) || !!c.gdapId;

  function needService(): ServiceAccount {
    if (!service) throw new Error('Accesso partner non configurato sul server: mancano PARTNER_TENANT_ID e PARTNER_KEY');
    return service;
  }

  function tokenFor(ctx: Ctx, c: ClientRecord, scopes: string[], force = false): Promise<string> {
    return viaService(c) ? needService().token(c.tenantId!, scopes, force) : tokens.token(ctx.user, c.tenantId!, scopes, force);
  }

  /** Il token Exchange nuovo, chiesto quando Exchange rifiuta quello in uso (withFreshToken). */
  const renewExo = (ctx: Ctx, c: ClientRecord) => () => withAuth(c, () => tokenFor(ctx, c, EXO_SCOPES, true));

  /** L'account con cui PowerShell si collega a Exchange: quello dei token. */
  const exoUpn = (ctx: Ctx, c: ClientRecord) => (viaService(c) ? (needService().status()?.upn ?? '') : ctx.user.upn);
  /**
   * Per PowerShell: con l'account di servizio anche il tenant del cliente, se no Exchange instrada sul tenant partner
   * (ExoAccount). Vale pure per WinTech quando si apre via GDAP: l'account è comunque di un altro tenant.
   */
  const exoAccount = (ctx: Ctx, c: ClientRecord): ExoAccount => ({
    upn: exoUpn(ctx, c),
    ...(viaService(c) ? { org: c.tenantDomain || c.tenantId } : {}),
  });

  async function graphToken(ctx: Ctx, c: ClientRecord, force = false): Promise<string> {
    const canRead = (t: string) => {
      const have = new Set((tokenScopes(t) ?? GRAPH_PROBE).map((s) => s.toLowerCase()));
      return GRAPH_PROBE.some((s) => have.has(s.toLowerCase()));
    };
    let token = await tokenFor(ctx, c, GRAPH_SCOPES, force);
    // quello in cache può essere di prima del consenso (dura circa un'ora): se ne chiede uno nuovo prima di dire che manca
    if (!force && !canRead(token)) token = await tokenFor(ctx, c, GRAPH_SCOPES, true);
    if (!canRead(token))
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

  /** Il cliente; con `anyTenant` anche senza tenant (richiesta GDAP non ancora accettata): per rinominarlo o toglierlo. */
  function client(id: unknown, anyTenant = false): ClientRecord {
    if (typeof id !== 'string') throw new Error('Cliente non valido');
    const c = data.getClient(id);
    if (!c.tenantId && !anyTenant) throw new Error('Cliente senza tenant');
    return c;
  }

  // Quello che gli altri operatori devono sapere: aggiornamenti in corso, dati cambiati.
  const syncs = new Map<string, RemoteSync>();
  const changed = (what: 'client' | 'prices' | 'clients', clientId: string | null = null) => emit('dati', { kind: 'changed', what, clientId });
  /** Un aggiornamento visto da tutti: inizio e fine, comunque finisca. */
  async function announced<T>(ctx: Ctx, clientId: string, kind: RemoteSync['kind'], fn: () => Promise<T>): Promise<T> {
    const sync: RemoteSync = { clientId, kind, by: ctx.user.name || ctx.user.upn };
    const key = `${kind}|${clientId}`;
    let ok = false;
    syncs.set(key, sync);
    emit('dati', { kind: 'start', sync });
    try {
      const r = await fn();
      ok = true;
      return r;
    } finally {
      syncs.delete(key);
      emit('dati', { kind: 'end', sync, ok });
    }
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

  /** Il cliente su cui aggiungere un Amministratore globale: con GDAP no (vedi clients.inviteAdmin). */
  function adminTarget(id: unknown): ClientRecord {
    const c = client(id);
    if (viaService(c)) throw new Error(GDAP_NO_GLOBAL_ADMIN);
    if (c.status !== 'collegato') throw new Error('Prima ricollega il cliente');
    return c;
  }

  // ---------- accesso temporaneo con un amministratore del cliente ----------
  // Con GDAP non si nominano amministratori globali: chi ne deve creare uno entra un momento con un amministratore del
  // cliente. Il token è di chi l'ha chiesto e di quel cliente, sta solo in memoria (mai su disco né nei log), vale al
  // massimo ADMIN_ACCESS_MS e si butta dopo l'uso.
  const ADMIN_ACCESS_MS = 10 * 60_000;
  const adminTokens = new Map<string, AdminAccess & { token: string }>();
  const adminKey = (ctx: Ctx, c: ClientRecord) => `${ctx.user.oid}|${c.id}`;
  function adminAccessOf(ctx: Ctx, c: ClientRecord): (AdminAccess & { token: string }) | null {
    for (const [k, v] of adminTokens) if (Date.parse(v.expiresAt) <= Date.now()) adminTokens.delete(k);
    return adminTokens.get(adminKey(ctx, c)) ?? null;
  }

  /** Ritorno da Microsoft (/auth/callback): vale solo un Amministratore globale di quel tenant. */
  async function adminSignedIn(ctx: Ctx, clientId: string, token: string, upn: string): Promise<AdminAccessOutcome> {
    const c = client(clientId);
    const refuse = (o: AdminAccessOutcome) => (ctx.log('accesso con un amministratore del cliente rifiutato', `${c.name} · ${upn} · ${o}`), o);
    if (!c.tenantId || tokenTenant(token) !== c.tenantId.toLowerCase()) return refuse('tenant');
    if (missingScopes(token, 'createAdmin').length) return refuse('permessi');
    // un account partner (GDAP) nel tenant del cliente non ha un utente suo: /me non risponde, e non è comunque quello giusto
    if (!(await isGlobalAdmin(token).catch(() => false))) return refuse('ruolo');
    const expiresAt = new Date(Date.now() + ADMIN_ACCESS_MS).toISOString();
    adminTokens.set(adminKey(ctx, c), { token, upn, expiresAt });
    setTimeout(() => adminAccessOf(ctx, c), ADMIN_ACCESS_MS + 1000).unref();
    ctx.log('accesso con un amministratore del cliente', `${c.name} · ${upn}`);
    return 'ok';
  }
  /** Uscita dal portale: via anche gli accessi temporanei. */
  function forgetAdminAccess(oid: string): void {
    for (const k of adminTokens.keys()) if (k.startsWith(`${oid}|`)) adminTokens.delete(k);
  }

  // ---------- Console ----------
  // Ogni sessione è un PowerShell collegato a Exchange (~150 MB): nel container al massimo CONSOLE_MAX aperte, chiuse
  // dopo CONSOLE_IDLE_MS senza comandi. Per aprirne una oltre il limite si chiude quella ferma da più tempo.
  const CONSOLE_MAX = 2;
  const CONSOLE_IDLE_MS = 10 * 60_000;
  const EDIT_MS = 10 * 60_000;
  const consoles = new Map<string, ConsoleSession>();
  const consoleStarting = new Map<string, Promise<ConsoleSession>>();
  const consoleUsed = new Map<string, number>();
  /** Chi vede la sessione: tutti se è dell'account di servizio, solo l'utente se è la sua. */
  const consoleSeen = new Map<string, { clientId: string; to?: string }>();
  const editUntil = new Map<string, number>();
  /** La sessione è dell'account con cui si collega: l'account di servizio per i clienti GDAP, l'utente sul tenant WinTech. */
  const consoleKey = (ctx: Ctx, c: ClientRecord) => `${c.id}|${exoUpn(ctx, c).toLowerCase()}`;
  const editKey = (ctx: Ctx, c: ClientRecord) => `${c.id}|${ctx.user.upn.toLowerCase()}`;
  const modeOf = (ctx: Ctx, c: ClientRecord): ConsoleMode => ((editUntil.get(editKey(ctx, c)) ?? 0) > Date.now() ? 'edit' : 'read');

  /** Sessione chiusa senza che chi guarda l'abbia chiesto: la vista lo dice, perché le variabili sono perse. */
  function sayClosed(k: string, by: ConsoleClosed['by'], extra: { who?: string; except?: string } = {}) {
    const seen = consoleSeen.get(k);
    if (!seen) return;
    consoleSeen.delete(k);
    emit(
      'console',
      { clientId: seen.clientId, by, ...(by === 'idle' ? { minutes: CONSOLE_IDLE_MS / 60_000 } : {}), ...(extra.who ? { who: extra.who } : {}) },
      { ...(seen.to ? { to: seen.to } : {}), ...(extra.except ? { except: extra.except } : {}) },
    );
  }

  function consoleStatus(ctx: Ctx, c: ClientRecord): ConsoleStatus {
    const k = consoleKey(ctx, c);
    const s = consoles.get(k);
    const mode = modeOf(ctx, c);
    return {
      state: consoleStarting.has(k) ? 'starting' : !s || s.closed ? 'off' : s.busy ? 'busy' : 'ready',
      mode,
      editUntil: mode === 'edit' ? new Date(editUntil.get(editKey(ctx, c))!).toISOString() : null,
    };
  }

  /** Posto per una sessione nuova: si chiude la più ferma tra quelle senza comandi in corso. */
  function makeRoom() {
    for (const [k, s] of consoles) if (s.closed) consoles.delete(k);
    if (consoles.size + consoleStarting.size < CONSOLE_MAX) return;
    const idle = [...consoles].filter(([, s]) => !s.busy).sort((a, b) => (consoleUsed.get(a[0]) ?? 0) - (consoleUsed.get(b[0]) ?? 0));
    if (!idle.length) throw new Error(`Già ${CONSOLE_MAX} Console al lavoro su altri clienti: riprova tra poco`);
    const [k, s] = idle[0]!;
    s.close();
    consoles.delete(k);
    sayClosed(k, 'room');
  }

  async function openConsole(ctx: Ctx, c: ClientRecord): Promise<ConsoleSession> {
    const k = consoleKey(ctx, c);
    const live = consoles.get(k);
    if (live && !live.closed) return live;
    const pending = consoleStarting.get(k);
    if (pending) return pending;
    makeRoom();
    const p = (async () => {
      const token = await withAuth(c, () => tokenFor(ctx, c, EXO_SCOPES));
      const open = async (t: string) => {
        const s = new ConsoleSession(
          pwsh,
          t,
          exoAccount(ctx, c),
          (by) => {
            if (consoles.get(k) === s) consoles.delete(k);
            if (by) sayClosed(k, by);
          },
          CONSOLE_IDLE_MS,
        );
        await s.ready;
        return s;
      };
      const s = await withFreshToken(token, renewExo(ctx, c), open, c.consentAt);
      consoles.set(k, s);
      consoleSeen.set(k, { clientId: c.id, ...(viaService(c) ? {} : { to: ctx.user.upn }) });
      consoleUsed.set(k, Date.now());
      return s;
    })();
    consoleStarting.set(k, p);
    try {
      return await p;
    } finally {
      consoleStarting.delete(k);
    }
  }

  const firstLines = (s: string, n = 12) => s.split('\n').filter((l) => l.trim()).slice(0, n).join('\n').slice(0, 2000);

  async function runConsole(ctx: Ctx, c: ClientRecord, text: string, opts?: { confirmed?: boolean; action?: string; width?: number }): Promise<ConsoleRunResult> {
    const command = String(text ?? '').trim();
    if (!command) return { kind: 'invalid', error: 'Comando vuoto' };
    if (command.length > 8000) return { kind: 'invalid', error: 'Comando troppo lungo' };
    const k = consoleKey(ctx, c);
    const s = await openConsole(ctx, c);
    if (s.busy) throw new Error('Un comando è già in esecuzione su questo cliente: aspetta o interrompi');
    // il token Exchange dura circa un'ora: quando sta per scadere la sessione si ricollega
    const token = await withAuth(c, () => tokenFor(ctx, c, EXO_SCOPES));
    await s.refreshToken(token);
    consoleUsed.set(k, Date.now());
    const a = await s.analyze(command);
    if (!a.ok) return { kind: 'invalid', error: a.error ?? 'Comando non valido' };
    if (a.blocked.length) return { kind: 'blocked', commands: a.blocked };
    const mode = modeOf(ctx, c);
    if (a.writes.length && mode === 'read') return { kind: 'readonly', writes: a.writes };
    if (a.writes.length && !opts?.confirmed) return { kind: 'confirm', writes: a.writes };
    // nel registro PRIMA di eseguire, come interrotto: se la sessione cade a metà la riga resta
    const logId = data.logCommand(c.id, {
      at: new Date().toISOString(),
      mode,
      command: `${command}  # ${ctx.user.upn}`,
      ok: false,
      summary: a.writes.length ? 'Interrotto: esito sconosciuto. La modifica può essere avvenuta, anche in parte: controlla sul tenant.' : 'Interrotto: nessun esito.',
      action: typeof opts?.action === 'string' ? opts.action.slice(0, 80) : null,
      writes: a.writes,
    });
    let r;
    try {
      r = await s.run(command, Math.min(400, Math.max(40, Math.round(Number(opts?.width) || 160))));
    } catch (e) {
      if (e instanceof ConsoleError) consoles.delete(k);
      throw e;
    } finally {
      consoleUsed.set(k, Date.now());
    }
    if (a.writes.length) {
      editUntil.set(editKey(ctx, c), Date.now() + EDIT_MS); // la modalità modifica dura dall'ultima modifica
      ctx.log(r.ok ? 'console: modifica' : 'console: modifica non riuscita', `${c.name} · ${command.slice(0, 200)}`);
    }
    data.finishCommand(
      logId,
      r.ok,
      firstLines(
        r.errors.length
          ? r.errors.join('\n')
          : r.table
            ? [`${r.table.total} ${r.table.total === 1 ? 'oggetto' : 'oggetti'}`, r.table.columns.join(' · '), ...r.table.rows.slice(0, 5).map((x) => x.join(' · '))].join('\n')
            : r.output,
      ),
    );
    return { kind: 'done', ...r, writes: a.writes };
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

  /** Modifiche appena fatte che Microsoft non mostra ancora: si vedono subito, a tutti gli operatori. */
  const pending = new PendingChanges();
  function justDone(ctx: Ctx, clientId: string, change: Omit<PendingChange, 'id' | 'at' | 'by' | 'late'>): void {
    pending.add(clientId, { ...change, by: ctx.user.upn });
    changed('client', clientId);
  }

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
      pending: pending.list(clientId),
    });
  }

  /**
   * Token Graph per una scrittura, con i permessi che servono: dopo un consenso nuovo quello in cache ha i vecchi, e se
   * ne chiede uno fresco. Il cliente dev'essere collegato.
   */
  async function writeToken(ctx: Ctx, c: ClientRecord, kind: WriteKind): Promise<string> {
    if (c.status !== 'collegato') throw new Error('Prima collega il cliente');
    return withAuth(c, async () => {
      let token = await graphToken(ctx, c);
      if (missingScopes(token, kind).length) token = await graphToken(ctx, c, true);
      const missing = missingScopes(token, kind);
      if (missing.length)
        throw new Error(`Il consenso di questo cliente non comprende ancora ${missing.join(' e ')}: va ridato da un amministratore del tenant (⋯ → Ripeti consenso admin).`);
      return token;
    });
  }

  /** Verifica l'accesso e, la prima volta, legge nome e dominio del tenant. */
  async function verify(ctx: Ctx, c: ClientRecord, force: boolean): Promise<Client> {
    return withAuth(c, async () => {
      const token = await graphToken(ctx, c, force);
      // i permessi ci sono: il consenso è stato dato (dal portale o direttamente in Entra)
      let patch: Partial<ClientRecord> = {
        status: 'collegato',
        lastError: undefined,
        // l'account con cui si apre: per i clienti GDAP quello di servizio; WinTech lo apre ogni utente col suo
        ...(viaService(c) ? { upn: exoUpn(ctx, c) } : {}),
        ...(force ? { loggedAt: new Date().toISOString() } : {}),
        ...(c.consentAt ? {} : { consentAt: new Date().toISOString() }),
      };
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
      // Un cliente GDAP a mano: nome e tenant (dominio o ID). Si collega poi con l'account di servizio.
      add: async (ctx: Ctx, name: string, tenant?: string) => {
        needService();
        const clean = String(name ?? '').trim();
        if (!clean) throw new Error('Il nome del cliente è obbligatorio');
        const tenantId = await tenantOf(String(tenant ?? ''));
        const c = data.addClient(clean);
        ctx.log('cliente aggiunto', `${clean} · ${tenantId}`);
        const added = toPublic(data.updateClient(c.id, { tenantId }));
        changed('clients');
        return added;
      },
      rename: (ctx: Ctx, id: string, name: string) => {
        const c = client(id, true);
        const clean = String(name ?? '').trim();
        if (!clean) throw new Error('Il nome del cliente è obbligatorio');
        ctx.log('cliente rinominato', `${c.name} → ${clean}`);
        const renamed = toPublic(data.updateClient(c.id, { name: clean }));
        changed('clients');
        return renamed;
      },
      remove: (ctx: Ctx, id: string) => {
        admin(ctx);
        const c = client(id, true);
        if (homeTenant(c)) throw new Error('Il tenant WinTech resta sempre nel portale');
        data.removeClient(c.id);
        reports.delete(c.id);
        ctx.log('cliente rimosso', c.name);
        changed('clients');
        return true as const;
      },
      login: async (ctx: Ctx, id: string) => {
        const c = client(id, true);
        // relazione richiesta e non ancora collegata: ruoli al gruppo, poi l'accesso (come «Collega» in Accesso partner)
        if (c.gdapId && (!c.tenantId || c.status !== 'collegato')) return linkGdap(ctx, c.gdapId);
        if (!c.tenantId) throw new Error('Cliente senza tenant');
        if (!viaService(c)) throw Object.assign(new Error('Serve un nuovo accesso al portale'), { code: 'relogin' });
        return connectGdap(ctx, c);
      },
      verify: (ctx: Ctx, id: string) => verify(ctx, client(id), true),
      renewAll: async (ctx: Ctx) => {
        for (const c of data.listClients()) {
          if (!c.tenantId || c.status === 'nuovo') continue; // mai collegati: resta la guida al collegamento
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
        changed('client', c.id);
        return toPublic(r);
      },
      // Un Amministratore globale nel tenant del cliente, come nell'app Mac. Con GDAP non si può: i 10 ruoli del modello
      // non comprendono Amministratore ruoli con privilegi (scelta voluta, PIANO.md), e un invito a metà lascerebbe un
      // ospite senza ruolo. Si rifiuta prima di scrivere.
      inviteAdmin: async (ctx: Ctx, id: string, input: InviteAdminInput) => {
        const c = adminTarget(id);
        const email = String(input?.email ?? '').trim();
        if (!validEmail(email)) throw new Error('Indirizzo email non valido');
        const clean: InviteAdminInput = { email, displayName: String(input.displayName ?? '').trim() || undefined, sendMail: !!input.sendMail };
        const token = await writeToken(ctx, c, 'invite');
        const r = await loggedWrite(
          data,
          c.id,
          `Graph: invita ${email} come ospite e assegna il ruolo Amministratore globale${clean.sendMail ? ' (con email d’invito)' : ''} · ${ctx.user.upn}`,
          ['POST /invitations', 'POST /roleManagement/directory/roleAssignments'],
          () => inviteGlobalAdmin(token, c.tenantId!, clean, exoUpn(ctx, c)),
          (x) => `${x.alreadyAdmin ? 'Era già Amministratore globale' : 'Ruolo assegnato'} · ${x.upn ?? x.userId} · invito ${x.status}`,
        );
        ctx.log('amministratore globale invitato', `${c.name} · ${email}`);
        justDone(ctx, c.id, { userId: r.userId, label: `${email} come Amministratore globale`, action: { kind: 'admin', name: clean.displayName ?? email, upn: r.upn ?? email, guest: true } });
        return r;
      },
      createAdmin: async (ctx: Ctx, id: string, input: CreateAdminInput) => {
        const c = client(id);
        const gdap = viaService(c);
        if (!gdap) {
          admin(ctx); // con i poteri di chi è entrato: solo gli amministratori del portale
          adminTarget(id);
        }
        const alias = String(input?.alias ?? '').trim();
        const domain = String(input?.domain ?? '').trim().toLowerCase();
        const displayName = String(input?.displayName ?? '').trim();
        if (!validAlias(alias)) throw new Error('Nome utente non valido: lettere, cifre, punto, trattino e trattino basso');
        if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new Error('Dominio non valido');
        if (!displayName) throw new Error('Manca il nome visualizzato');
        const access = gdap ? adminAccessOf(ctx, c) : null;
        if (gdap && !access) throw new Error('L’accesso con l’amministratore del cliente è scaduto: chiudi e rientra');
        // si toglie subito (un doppio clic non crea due account) e si rimette solo se la creazione non riesce
        if (access) adminTokens.delete(adminKey(ctx, c));
        const as = access?.upn ?? exoUpn(ctx, c);
        const token = access?.token ?? (await writeToken(ctx, c, 'createAdmin'));
        const country = await tenantCountry(token);
        // la password torna solo a chi l'ha chiesta: non entra nei registri
        const r = await loggedWrite(
          data,
          c.id,
          `Graph: crea l’account ${alias}@${domain} e assegna il ruolo Amministratore globale · ${ctx.user.upn}${access ? ` con ${as}` : ''}`,
          ['POST /users', 'POST /roleManagement/directory/roleAssignments'],
          () => createInternalAdmin(token, { alias, domain, displayName }, country, as),
          (x) => `${x.alreadyAdmin ? 'Era già Amministratore globale' : 'Account creato, ruolo assegnato'} · ${x.upn}`,
        ).catch((e: unknown) => {
          if (access) adminTokens.set(adminKey(ctx, c), access);
          throw e;
        });
        ctx.log('amministratore globale creato', `${c.name} · ${alias}@${domain}`);
        justDone(ctx, c.id, { userId: r.userId, label: `${r.upn} come Amministratore globale`, action: { kind: 'admin', name: displayName, upn: r.upn, guest: false } });
        return r;
      },
      // l'accesso temporaneo lo apre la pagina /accesso-cliente (index.ts); qui se c'è, e come si chiude
      adminAccess: (ctx: Ctx, id: string): AdminAccess | null => {
        const a = adminAccessOf(ctx, client(id));
        return a && { upn: a.upn, expiresAt: a.expiresAt };
      },
      adminAccessEnd: (ctx: Ctx, id: string): true => {
        adminTokens.delete(adminKey(ctx, client(id)));
        return true;
      },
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
        changed('client', c.id);
        return true as const;
      },
      unaccept: (ctx: Ctx, clientId: string, key: string) => {
        const c = client(clientId);
        data.unaccept(c.id, String(key));
        reports.delete(c.id);
        ctx.log('accettazione tolta', `${c.name} · ${key}`);
        changed('client', c.id);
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
        return announced(ctx, c.id, 'mailboxes', async () => {
          const ac = new AbortController();
          running.set(c.id, ac);
          const started = Date.now();
          try {
            send({ phase: 'token', done: 0, total: 0, current: '' });
            const [exoToken, graphTok] = await withAuth(c, () => Promise.all([tokenFor(ctx, c, EXO_SCOPES), graphToken(ctx, c)]));
            const [exo, graph] = await Promise.all([
              withFreshToken(
                exoToken,
                renewExo(ctx, c),
                (t) => withPwsh(() => runScript<ExoRaw>(pwsh, 'mailboxes.ps1', t, exoAccount(ctx, c), (p) => send(p as Omit<SyncProgress, 'clientId'>), ac.signal)),
                c.consentAt,
              ),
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
        });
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
      exportPdf: async (ctx: Ctx, id: string) => {
        const c = client(id, true);
        const r = latestReport(c.id);
        if (!r) throw new Error('Nessun dato da esportare: aggiorna prima le caselle');
        const when = new Date(r.takenAt).toLocaleDateString('it-IT');
        const pdf = await opts.pdf.print((fontCss) => mailboxReportHtml({ client: c, report: r, fontCss, thresholds: r.thresholds }), `${c.name} · Report caselle e archiviazione · dati del ${when}`);
        ctx.log('PDF caselle', c.name);
        return { name: `${safeName(c.name)} — report caselle ${r.takenAt.slice(0, 10)}.pdf`, pdf: pdf.toString('base64') };
      },
    },
    tenant: {
      get: (_ctx: Ctx, id: string) => tenantData(client(id).id),
      sync: async (ctx: Ctx, id: string, quick?: boolean) => {
        const c = client(id);
        if (runningTenant.has(c.id)) throw new Error('Aggiornamento già in corso per questo cliente');
        const send = (phase: TenantProgress['phase']) => emit('tenant', { clientId: c.id, phase });
        return announced(ctx, c.id, 'tenant', async () => {
          const ac = new AbortController();
          runningTenant.set(c.id, ac);
          const started = Date.now();
          try {
            send('token');
            const graphTok = await withAuth(c, () => graphToken(ctx, c));
            send('lettura');
            // Exchange è facoltativo, come nell'app Mac: se non risponde restano Graph e DNS.
            const before = quick === true ? recentExo(data, c.id) : null;
            const exoRun = before
              ? Promise.resolve({ exo: before.exo, error: null })
              : existsSync(pwsh.pwsh)
              ? tokenFor(ctx, c, EXO_SCOPES)
                  .then((token) =>
                    withFreshToken(
                      token,
                      renewExo(ctx, c),
                      (t) => withPwsh(() => runScript<ExoTenantRaw>(pwsh, 'tenant.ps1', t, exoAccount(ctx, c), () => {}, ac.signal)),
                      c.consentAt,
                    ),
                  )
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
            const dns = before?.dns ?? await checkDomains(domains.filter((d) => !technical.test(d)));
            if (ac.signal.aborted) throw new Error('Aggiornamento annullato');

            send('salvataggio');
            const snap: TenantSnapshot = { takenAt: new Date().toISOString(), durationMs: Date.now() - started, graph, exo, exoError, dns };
            data.addSnapshot(c.id, 'tenant', snap.takenAt, snap.durationMs, snap);
            pending.settle(c.id, graph);
            if (c.status !== 'collegato') data.updateClient(c.id, { status: 'collegato', lastError: undefined });
            // le riletture di conferma non vanno nel registro: la modifica c'è già
            if (quick !== true) ctx.log('aggiornamento licenze e tenant', `${c.name} · ${Math.round((Date.now() - started) / 1000)} s${exoError ? ' · Exchange: ' + exoError.slice(0, 120) : ''}`);
            return tenantData(c.id)!;
          } catch (e) {
            if (quick !== true) ctx.log('aggiornamento licenze e tenant non riuscito', `${c.name} · ${(e as Error).message.slice(0, 160)}`);
            throw e;
          } finally {
            runningTenant.delete(c.id);
          }
        });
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
        changed('prices');
        ctx.log(price === null ? 'prezzo tolto' : 'prezzo impostato', `${part}${price === null ? '' : ` · ${price} €`}`);
        return true as const;
      },
      // Aggiunge e toglie licenze a un utente: nel registro del cliente e in quello del portale.
      setLicenses: async (ctx: Ctx, id: string, change: LicenseChange) => {
        const c = client(id);
        const isGuid = (s: unknown) => typeof s === 'string' && GUID.test(s);
        const add = (change?.add ?? []).filter(isGuid);
        const remove = (change?.remove ?? []).filter(isGuid);
        if (!isGuid(change?.userId)) throw new Error('Utente non valido');
        if (!add.length && !remove.length) throw new Error('Nessuna modifica');
        const token = await writeToken(ctx, c, 'licenses');
        const country = add.length ? await tenantCountry(token) : null;
        const names = (ids: string[]) => ids.map((x) => change.names?.[x] ?? x).join(', ');
        const what = [add.length ? `aggiunge ${names(add)}` : '', remove.length ? `toglie ${names(remove)}` : ''].filter(Boolean).join(', ');
        const who = change.upn ?? change.userId;
        await loggedWrite(
          data,
          c.id,
          `Graph: licenze di ${who}: ${what} · ${ctx.user.upn}`,
          [`POST /users/${change.userId}/assignLicense`],
          async () => (await setUserLicenses(token, change.userId, add, remove, country), true as const),
          () => 'Licenze aggiornate',
        );
        ctx.log('licenze modificate', `${c.name} · ${who}: ${what}`);
        justDone(ctx, c.id, { userId: change.userId, label: `licenze di ${who}`, action: { kind: 'licenses', add, remove } });
        return true as const;
      },
      // Casella nuova: la password torna solo a chi l'ha chiesta, mai nei registri.
      createUser: async (ctx: Ctx, id: string, input: CreateUserInput): Promise<CreateUserResult> => {
        const c = client(id);
        const token = await writeToken(ctx, c, 'createUser');
        const r = await userCreate(data, c.id, token, input, exoUpn(ctx, c), ctx.user.upn);
        ctx.log('casella creata', `${c.name} · ${r.upn}${r.licenseError ? ' · licenze non assegnate' : ''}`);
        justDone(ctx, c.id, createdChange(input, r));
        return r;
      },
      createShared: async (ctx: Ctx, id: string, input: CreateSharedInput): Promise<CreateSharedResult> => {
        const c = client(id);
        const token = await writeToken(ctx, c, 'createShared');
        const r = await sharedCreate(
          data,
          c.id,
          token,
          input,
          async (env) => {
            if (!existsSync(pwsh.pwsh)) throw new Error('PowerShell non è installato nel server');
            const exo = await withAuth(c, () => tokenFor(ctx, c, EXO_SCOPES));
            return withPwsh(() => runScript<NewSharedRaw>(pwsh, 'new-shared-mailbox.ps1', exo, exoAccount(ctx, c), () => {}, new AbortController().signal, env));
          },
          ctx.user.upn,
        );
        ctx.log('casella condivisa creata', `${c.name} · ${r.address}${r.granted.length ? ` · accesso a ${r.granted.join(', ')}` : ''}`);
        return r;
      },
      // Utente che se ne va: casella condivisa (Exchange, poi Graph) o cancellazione. Solo amministratori del portale.
      removeUser: async (ctx: Ctx, id: string, input: RemoveUserInput): Promise<RemoveUserResult> => {
        admin(ctx);
        const c = client(id);
        const token = await writeToken(ctx, c, 'removeUser');
        const toShared = async (upn: string) => {
          if (!existsSync(pwsh.pwsh)) throw new Error('PowerShell non è installato nel server');
          const exo = await withAuth(c, () => tokenFor(ctx, c, EXO_SCOPES));
          return withPwsh(() => runScript<SharedMailboxRaw>(pwsh, 'shared-mailbox.ps1', exo, exoAccount(ctx, c), () => {}, new AbortController().signal, { TARGET_UPN: upn }));
        };
        const r = await userRemove(data, c.id, token, input, exoUpn(ctx, c), toShared, ctx.user.upn);
        ctx.log(r.mode === 'cancella' ? 'utente cancellato' : 'casella resa condivisa', `${c.name} · ${input.upn}`);
        justDone(ctx, c.id, removedChange(input, r));
        return r;
      },
      exportPdf: async (ctx: Ctx, id: string, report: TenantReportKind) => {
        if (report !== 'licenze' && report !== 'tenant') throw new Error('Report non valido');
        const c = client(id, true);
        const d = tenantData(c.id);
        if (!d) throw new Error('Nessun dato da esportare: aggiorna prima licenze e tenant');
        const when = new Date(d.takenAt).toLocaleDateString('it-IT');
        const label = report === 'licenze' ? 'Report licenze' : 'Report sicurezza e configurazione';
        const build = report === 'licenze' ? licensesReportHtml : tenantReportHtml;
        const pdf = await opts.pdf.print((fontCss) => build({ client: c, data: d, fontCss }), `${c.name} · ${label} · dati del ${when}`);
        ctx.log(`PDF ${report === 'licenze' ? 'licenze' : 'tenant'}`, c.name);
        return { name: `${safeName(c.name)} — ${label.toLowerCase()} ${d.takenAt.slice(0, 10)}.pdf`, pdf: pdf.toString('base64') };
      },
    },
    partner: {
      status: (): PartnerStatus => partnerStatus(),
      // il collegamento passa dalle pagine Microsoft: /partner/collega (index.ts)
      connect: () => {
        throw new Error('L’account di servizio si collega dalla pagina «Accesso partner»');
      },
      disconnect: (ctx: Ctx) => {
        admin(ctx);
        needService().unlink();
        saveGroup(null);
        for (const c of data.listClients()) if (viaService(c) && c.status === 'collegato') data.updateClient(c.id, { status: 'da-ricollegare', lastError: 'Account di servizio scollegato' });
        ctx.log('account di servizio scollegato');
        return partnerStatus();
      },
      members: async (ctx: Ctx): Promise<GdapMember[]> => {
        admin(ctx);
        const byPartner = new Map(Object.entries(partnerAccounts()).map(([portal, partner]) => [partner, portal]));
        return (await members(true)).map((m) => ({ ...m, portalUser: byPartner.get(m.upn.toLowerCase()) ?? null }));
      },
      myAccount: async (ctx: Ctx): Promise<MyPartnerAccount> => checkAccount(partnerAccounts()[ctx.user.upn.toLowerCase()] ?? null),
      // ognuno il suo: il server controlla solo che stia nel gruppo; nel gruppo lo mette un amministratore, in Entra
      setMyAccount: async (ctx: Ctx, raw: string | null): Promise<MyPartnerAccount> => {
        const upn = String(raw ?? '').trim().toLowerCase();
        if (upn && !/^[^@\s]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(upn)) throw new Error('Scrivi l’account per intero, es. nome@wintechonlineit.onmicrosoft.com');
        if (upn && upn === service?.status()?.upn.toLowerCase()) throw new Error('Questo è l’account di servizio del portale, non un account personale');
        const all = partnerAccounts();
        if (upn) all[ctx.user.upn.toLowerCase()] = upn;
        else delete all[ctx.user.upn.toLowerCase()];
        data.setSetting('partnerAccounts', JSON.stringify(all));
        ctx.log(upn ? 'account partner indicato' : 'account partner tolto', upn || undefined);
        return checkAccount(upn || null, true);
      },
      relationships: async (): Promise<GdapOverview> => {
        const token = await partnerGraph();
        if (!savedGroup()) saveGroup(await findGdapGroup(token)); // la prima volta, o dopo «Scollega»
        return gdapOverview(token, data.listClients());
      },
      // Nuova relazione e link per il cliente: l'account di servizio è Agente amministratore in Partner Center.
      request: async (ctx: Ctx, input: { name?: string; clientId?: string; tenantId?: string }): Promise<GdapRequestResult> => {
        const r = await gdapRequest(await partnerGraph(), data, input ?? {}, ctx.user.upn);
        ctx.log('richiesta GDAP', `${r.client.name} · ${r.relationship.name}`);
        return { ...r, client: toPublic(r.client) };
      },
      // Collega una relazione attiva: ruoli al gruppo se mancano, cliente nel portale, accesso con l'account di servizio.
      link: (ctx: Ctx, relationshipId: string): Promise<Client> => linkGdap(ctx, relationshipId),
    },
    // Clienti da portare su GDAP: l'elenco di lavoro (chi ha la 2FA, nota). Le richieste passano da partner.request.
    onboarding: {
      list: (ctx: Ctx): OnboardingList => ({ items: data.onboarding(), me: ctx.user.upn.toLowerCase(), people: people() }),
      check: (ctx: Ctx, text: string) => {
        admin(ctx);
        return onboardingCheck(data, text, service?.tenantId ?? null);
      },
      import: (ctx: Ctx, rows: OnboardingRow[]): number => {
        admin(ctx);
        const n = onboardingImport(data, rows, ctx.user.upn.toLowerCase());
        ctx.log('clienti da collegare importati', String(n));
        return n;
      },
      update: (ctx: Ctx, tenantId: string, patch: OnboardingPatch): OnboardingItem =>
        onboardingUpdate(data, tenantId, patch, { me: ctx.user.upn.toLowerCase(), admin: ctx.role === 'admin', people: people() }),
      remove: (ctx: Ctx, tenantId: string): true => {
        admin(ctx);
        const item = data.onboarding().find((i) => i.tenantId === tenantId);
        data.removeOnboarding(String(tenantId));
        if (item) ctx.log('tolto dai clienti da collegare', item.name);
        return true;
      },
    },
    // Console Exchange, come nell'app Mac (src/main/ipc.ts): una sessione PowerShell per cliente e per account, condivisa
    // da chi lavora sullo stesso cliente; la modalità modifica è di ciascun utente. Nel registro del cliente ogni comando,
    // in quello del portale le modifiche con chi le ha fatte.
    console: {
      status: (ctx: Ctx, id: string) => consoleStatus(ctx, client(id)),
      start: async (ctx: Ctx, id: string) => {
        const c = client(id);
        await openConsole(ctx, c);
        return consoleStatus(ctx, c);
      },
      setMode: (ctx: Ctx, id: string, mode: ConsoleMode) => {
        const c = client(id);
        if (mode === 'edit') editUntil.set(editKey(ctx, c), Date.now() + EDIT_MS);
        else editUntil.delete(editKey(ctx, c));
        return consoleStatus(ctx, c);
      },
      stop: (ctx: Ctx, id: string) => {
        const c = client(id);
        const k = consoleKey(ctx, c);
        consoles.get(k)?.close();
        consoles.delete(k);
        sayClosed(k, 'stopped', { who: ctx.user.name || ctx.user.upn, except: ctx.user.upn });
        return consoleStatus(ctx, c);
      },
      log: (_ctx: Ctx, id: string) => data.consoleLog(client(id).id),
      run: (ctx: Ctx, id: string, text: string, opts?: { confirmed?: boolean; action?: string; width?: number }) => runConsole(ctx, client(id), text, opts),
    },
  } satisfies Record<string, Record<string, Handler>>;

  // ---------- accesso partner ----------
  // Il gruppo che riceve i ruoli delle relazioni: nel database, così resta dopo un riavvio del server.
  /** Account partner indicati dagli utenti del portale: upn del portale → upn nel tenant partner. */
  function partnerAccounts(): Record<string, string> {
    try {
      return JSON.parse(data.getSetting('partnerAccounts') || '{}') as Record<string, string>;
    } catch {
      return {};
    }
  }

  // membri del gruppo GDAP: letti al più ogni 5 minuti (servono a ogni apertura del portale)
  let memberCache: { at: number; list: GdapMember[] } | null = null;
  async function members(fresh = false): Promise<GdapMember[]> {
    if (!fresh && memberCache && Date.now() - memberCache.at < 5 * 60_000) return memberCache.list;
    const token = await partnerGraph();
    const group = savedGroup() ?? (await findGdapGroup(token));
    if (!group) throw new Error(`Gruppo «${GDAP_GROUP}» non trovato nel tenant CSP`);
    if (!savedGroup()) saveGroup(group);
    memberCache = { at: Date.now(), list: await groupMembers(token, group.id) };
    return memberCache.list;
  }

  async function checkAccount(upn: string | null, fresh = false): Promise<MyPartnerAccount> {
    if (!upn) return { upn: null, ok: false, problem: null };
    try {
      const m = (await members(fresh)).find((x) => x.upn.toLowerCase() === upn);
      if (!m) return { upn, ok: false, problem: `non è nel gruppo ${savedGroup()?.name ?? GDAP_GROUP}: lo aggiunge un amministratore in Entra del tenant partner` };
      const problem = memberProblem(m);
      return { upn, ok: !problem, problem };
    } catch (e) {
      return { upn, ok: false, problem: `non verificato: ${(e as Error).message}` };
    }
  }

  function savedGroup(): { id: string; name: string } | null {
    const id = data.getSetting('partnerGroupId');
    return id ? { id, name: data.getSetting('partnerGroupName') || GDAP_GROUP } : null;
  }
  function saveGroup(g: { id: string; name: string } | null): void {
    data.setSetting('partnerGroupId', g?.id ?? '');
    data.setSetting('partnerGroupName', g?.name ?? '');
  }

  function admin(ctx: Ctx): void {
    if (ctx.role !== 'admin') throw new Error('Solo gli amministratori del portale');
  }

  /**
   * Token Graph dell'account di servizio nel tenant CSP, per le relazioni. Il permesso non è nella registrazione:
   * lo concede una volta un Amministratore globale del tenant CSP con «Consenso partner» (/partner/consenso).
   */
  async function partnerGraph(): Promise<string> {
    const s = needService();
    const has = (t: string) => (tokenScopes(t) ?? []).some((x) => x.toLowerCase() === 'delegatedadminrelationship.readwrite.all');
    let token = await s.token(s.tenantId, GRAPH_SCOPES);
    if (!has(token)) token = await s.token(s.tenantId, GRAPH_SCOPES, true); // dopo un consenso appena dato
    if (!has(token))
      throw new Error(
        'Manca il consenso partner: l’app non ha ancora il permesso per le relazioni GDAP nel tenant CSP. Lo dà una volta un Amministratore globale del tenant CSP, dal pulsante «Consenso partner» di questa pagina.',
      );
    return token;
  }

  /**
   * Accesso a un cliente GDAP con l'account di servizio. Se nel suo tenant manca il consenso dell'app si PROVA a darlo
   * senza finestre con l'API di Partner Center; se Microsoft rifiuta, resta il consenso dalla pagina Microsoft
   * («Consenso» sulla scheda del cliente) e il motivo va nel registro.
   */
  async function linkGdap(ctx: Ctx, relationshipId: string): Promise<Client> {
    const { client: c, group: g, activated } = await gdapPrepareLink(await partnerGraph(), data, relationshipId, savedGroup(), ctx.user.upn);
    saveGroup(g);
    // nel registro l'esito vero: la relazione può essere a posto e l'accesso no (di solito manca il consenso)
    try {
      const linked = await firstAccess(activated, () => connectGdap(ctx, c));
      ctx.log('relazione GDAP collegata', c.name);
      changed('clients');
      return linked;
    } catch (e) {
      ctx.log('collegamento GDAP non riuscito', `${c.name} · ${(e as Error).message.slice(0, 200)}`);
      throw e;
    }
  }

  /** Accesso di prova con l'account di servizio: Graph, poi Exchange (il suo consenso può mancare anche se Graph c'è). */
  function openGdap(ctx: Ctx, c: ClientRecord): Promise<Client> {
    return withAuth(c, async () => {
      const linked = await verify(ctx, c, true);
      try {
        await tokenFor(ctx, c, EXO_SCOPES, true);
      } catch (e) {
        // solo il consenso: un tenant senza Exchange Online si collega lo stesso, lo dirà l'aggiornamento
        if (e instanceof AuthError && e.code === 'consent-required') throw e;
      }
      return linked;
    });
  }

  /** Collegamento fermo sul consenso: il motivo resta anche sulla scheda del cliente. */
  function consentStuck(c: ClientRecord, message: string): AuthError {
    data.updateClient(c.id, { status: 'da-ricollegare', lastError: message });
    return new AuthError(message, 'consent-required');
  }

  async function connectGdap(ctx: Ctx, c: ClientRecord): Promise<Client> {
    try {
      return await openGdap(ctx, c);
    } catch (e) {
      if (!(e instanceof AuthError && e.code === 'consent-required')) throw e;
      const s = needService();
      const why = (err: unknown) => (err as Error).message.slice(0, 200);
      let token: string;
      try {
        token = await s.token(s.tenantId, PARTNER_CENTER_SCOPES);
      } catch (err) {
        ctx.log('consenso via Partner Center non provato', `${c.name} · ${why(err)}`);
        throw e;
      }
      let outcome: ConsentOutcome;
      try {
        outcome = await loggedWrite(
          data,
          c.id,
          `Partner Center: consenso dell’app nel tenant ${c.tenantId} senza finestre (prova) · ${ctx.user.upn}`,
          ['POST /v1/customers/{tenant}/applicationconsents'],
          () => grantAppConsent(token, c.tenantId!, opts.clientId),
          (o) => (o === 'creato' ? 'Consenso creato' : 'Consenso già presente'),
        );
        ctx.log('consenso via Partner Center', `${c.name} · ${outcome}`);
      } catch (err) {
        ctx.log('consenso via Partner Center non riuscito', `${c.name} · ${why(err)}`);
        throw consentStuck(c, `${e.message} (Prova senza finestre non riuscita: ${why(err)})`);
      }
      // L'app c'è già nel tenant, con meno permessi (es. WinTech, dove serve al login del portale): Partner Center non
      // li aggiunge, e aspettare non cambia nulla.
      if (outcome === 'esisteva') throw consentStuck(c, CONSENT_PARTIAL);
      // Microsoft rende attivi i permessi in qualche secondo
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 5000));
        try {
          return await openGdap(ctx, c);
        } catch (err) {
          if (!(err instanceof AuthError && err.code === 'consent-required')) throw err;
        }
      }
      throw consentStuck(c, 'Consenso dato via Partner Center, ma Microsoft non dà ancora i permessi: riprova tra un minuto con «Ricollega»');
    }
  }

  function partnerStatus(): PartnerStatus {
    if (!service) return { upn: null, tenantId: null, group: null, error: 'Accesso partner non configurato sul server (PARTNER_TENANT_ID, PARTNER_KEY)' };
    const s = service.status();
    return {
      upn: s?.upn ?? null,
      tenantId: s?.tenantId ?? service.tenantId,
      group: savedGroup(),
      error: null,
      linkedBy: s?.linkedBy ?? null,
      linkedAt: s?.linkedAt ?? null,
      renewedAt: s?.renewedAt ?? null,
      relink: service.relink(),
    };
  }

  async function tenantOf(input: string): Promise<string> {
    const t = parseTenantInput(input);
    if ('error' in t) throw new Error(t.error);
    const id = 'tenantId' in t ? t.tenantId : await resolveTenantId(t.domain);
    const other = data.listClients().find((c) => c.tenantId?.toLowerCase() === id.toLowerCase());
    if (other) throw new Error(`Il tenant ${id} è già del cliente «${other.name}»`);
    return id;
  }

  const clientsOf = (tenantId: string) => data.listClients().filter((c) => c.tenantId?.toLowerCase() === tenantId.toLowerCase());

  /**
   * Dopo un consenso amministratore riuscito. Dove entra l'account di servizio si prova subito l'accesso: il consenso da
   * solo non basta (relazione non accettata, ruoli non ancora attivi), e «collegato» va detto solo se è vero.
   */
  async function consentGiven(ctx: Ctx, tenantId: string): Promise<void> {
    for (const c of clientsOf(tenantId)) {
      const consentAt = new Date().toISOString();
      if (!viaService(c)) {
        data.updateClient(c.id, { consentAt, status: 'collegato', lastError: undefined });
        continue;
      }
      const before = data.updateClient(c.id, { consentAt });
      try {
        await openGdap(ctx, before);
      } catch (e) {
        const lag = e instanceof AuthError && e.code === 'consent-required';
        data.updateClient(c.id, {
          // richiesta GDAP non ancora collegata: resta la sua guida
          status: before.status === 'nuovo' && before.gdapId ? 'nuovo' : 'da-ricollegare',
          lastError: lag ? 'Consenso dato: Microsoft lo rende attivo in qualche minuto, poi «Ricollega».' : (e as Error).message,
        });
      }
    }
  }

  /**
   * Consenso rifiutato da Microsoft o annullato: il motivo sul cliente. Uno già collegato resta collegato: il consenso di
   * prima vale ancora.
   */
  function consentFailed(tenantId: string, reason: string): void {
    for (const c of clientsOf(tenantId)) {
      if (c.status === 'collegato') continue;
      data.updateClient(c.id, {
        status: 'da-ricollegare',
        lastError: `Consenso non concesso: ${reason} Un amministratore del tenant può darlo anche in Entra › Applicazioni aziendali › Gestione 365 › Autorizzazioni › «Concedi il consenso amministratore».`,
      });
    }
  }

  return {
    handlers,
    consentGiven,
    consentFailed, adminSignedIn, forgetAdminAccess,
    /** Gli aggiornamenti in corso, per chi si collega adesso. */
    running: () => [...syncs.values()],
    /** Spegnimento: annulla gli aggiornamenti (letture, si rilanciano). */
    stopUpdates: () => {
      for (const ac of [...running.values(), ...runningTenant.values()]) ac.abort();
    },
    /** Spegnimento: chiude le sessioni della Console. */
    closeConsoles: () => {
      for (const s of consoles.values()) s.close();
    },
  };
}

export type Handlers = ReturnType<typeof createHandlers>['handlers'];
