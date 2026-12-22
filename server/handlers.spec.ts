// Il flusso «Collega» dei clienti GDAP (handlers.ts) con Microsoft finto: token, Partner Center e relazioni.
// Gira con vitest dalla radice (npm test): handlers.ts importa da src/ con gli alias, node --test non li conosce.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GDAP_ROLES } from '@core/gdap';
import { Store as DataStore } from '../src/main/db';
import { CONSENT_PARTIAL, createHandlers, type Ctx, type Emit } from './handlers';
import { EXO_ROLES_PENDING } from '../src/main/exchange';
import type { ServiceAccount } from './partner';
import { AuthError, type Tokens } from './tokens';
import { sampleTenantSnapshot } from '../src/core/sample';

const HOME = '11111111-0000-4000-8000-000000000001'; // il tenant del portale (WinTech)
const CSP = '22222222-0000-4000-8000-000000000002';
const OTHER = '33333333-0000-4000-8000-000000000003';
const jwt = (scp: string) => `x.${Buffer.from(JSON.stringify({ scp })).toString('base64url')}.x`;
const FULL = 'User.Read User.Read.All Directory.Read.All';

let dir: string;
let data: DataStore;
let log: [string, string | undefined][];
let ctx: Ctx;
/** Cosa risponde Microsoft: permessi Graph nel tenant del cliente (in cache e nuovi), Exchange, Partner Center. */
let ms: { cached: string; fresh: string; exo: Error | null; consent: () => Response; roles: string; assign?: () => void; entry?: Error | null };
let calls: { scope: string; force: boolean }[];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'g365-'));
  data = new DataStore(dir);
  log = [];
  calls = [];
  ctx = { user: { oid: 'o', tid: HOME, upn: 'op@wintech.test', name: 'Op' } as Ctx['user'], role: 'admin', log: (a, d) => void log.push([a, d]) };
  ms = { cached: FULL, fresh: FULL, exo: null, consent: () => json({}, 201), roles: 'active' };
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
    if (url.includes('/applicationconsents')) return ms.consent();
    if (url.includes('/accessAssignments')) return init?.method === 'POST' ? (ms.assign?.(), json({}, 201)) : json({ value: ms.roles === 'assente' ? [] : [{ id: 'a', status: ms.roles, accessContainer: { accessContainerId: 'g1' } }] });
    if (url.includes('/delegatedAdminRelationships/')) {
      const tenantId = url.includes('rel-home') ? HOME : OTHER;
      return json({ id: tenantId === HOME ? 'rel-home' : 'rel-other', displayName: 'prova-wintech', status: 'active', customer: { tenantId, displayName: 'Prova' }, accessDetails: { unifiedRoles: GDAP_ROLES.map((r) => ({ roleDefinitionId: r.id })) } });
    }
    if (url.includes('/groups')) return json({ value: [{ id: 'g1', displayName: 'GDAP-Gestione365', securityEnabled: true }] });
    if (url.includes('/organization')) return json({ value: [{ id: 'x', displayName: 'Prova', verifiedDomains: [{ name: 'prova.onmicrosoft.com', isInitial: true }] }] });
    throw new Error(`fetch non previsto: ${url}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

function portal(pwsh = '/nessuno', emit: Emit = () => {}) {
  const service = {
    tenantId: CSP,
    status: () => ({ upn: 'servizio@csp.test', tenantId: CSP, linkedBy: '', linkedAt: '', renewedAt: '' }),
    relink: () => null,
    token: async (tenant: string, scopes: string[], force = false) => {
      if (tenant === CSP) return jwt('DelegatedAdminRelationship.ReadWrite.All Directory.Read.All');
      calls.push({ scope: scopes[0]!, force });
      if (scopes[0]!.includes('outlook')) {
        if (ms.exo) throw ms.exo;
        return jwt('Exchange.Manage');
      }
      if (ms.entry) throw ms.entry;
      return jwt(force ? ms.fresh : ms.cached);
    },
  } as unknown as ServiceAccount;
  const tokens = { token: async () => jwt(FULL) } as unknown as Tokens;
  return createHandlers({ data, tokens, service, tenantId: HOME, clientId: 'app', pwsh: { pwsh, modules: '', scripts: '' }, emit, pdf: {} as never });
}
const home = () => data.listClients().find((c) => c.tenantId === HOME)!;

test('app già nel tenant con meno permessi: lo dice subito, senza attese né «riprova tra un minuto»', async () => {
  ms.cached = ms.fresh = 'User.Read';
  ms.consent = () => json({ description: 'Permission entry already exists.' }, 409);
  const { handlers } = portal();
  const started = Date.now();
  await expect(handlers.partner.link(ctx, 'rel-home')).rejects.toMatchObject({ message: CONSENT_PARTIAL, code: 'consent-required' });
  expect(Date.now() - started).toBeLessThan(2000);
  expect(home()).toMatchObject({ status: 'da-ricollegare', lastError: CONSENT_PARTIAL });
  // nel registro non risulta collegata
  expect(log.map((l) => l[0])).toEqual(['consenso via Partner Center', 'collegamento GDAP non riuscito']);
});

test('consenso creato da Partner Center: si aspetta che Microsoft lo attivi, poi collegato', async () => {
  vi.useFakeTimers();
  ms.cached = ms.fresh = 'User.Read';
  ms.consent = () => (setTimeout(() => (ms.fresh = FULL), 7000), json({}, 201));
  const { handlers } = portal();
  const linked = handlers.partner.link(ctx, 'rel-other');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await linked).toMatchObject({ status: 'collegato', tenantDomain: 'prova.onmicrosoft.com', upn: 'servizio@csp.test' });
  expect(log.map((l) => l[0])).toEqual(['consenso via Partner Center', 'relazione GDAP collegata']);
});

test('primo «Collega»: dà i ruoli al gruppo, aspetta che Microsoft li attivi e collega senza un secondo clic', async () => {
  vi.useFakeTimers();
  let assigned = 0;
  ms.roles = 'assente';
  ms.entry = new AuthError('L’account di servizio non entra nel tenant del cliente', 'login-required');
  ms.assign = () => {
    assigned++;
    ms.roles = 'pending';
    setTimeout(() => (ms.roles = 'active'), 60_000);
    setTimeout(() => (ms.entry = null), 72_000); // attivi, ma l'accesso arriva qualche secondo dopo
  };
  const { handlers } = portal();
  const linked = handlers.partner.link(ctx, 'rel-other');
  await vi.advanceTimersByTimeAsync(100_000);
  expect(await linked).toMatchObject({ status: 'collegato', tenantDomain: 'prova.onmicrosoft.com' });
  expect((await linked).lastError).toBeFalsy();
  expect(assigned).toBe(1);
  expect(log.map((l) => l[0])).toEqual(['relazione GDAP collegata']);
});

test('ruoli mai attivati: dopo due minuti lo dice e il motivo resta sul cliente', async () => {
  vi.useFakeTimers();
  ms.roles = 'pending';
  const { handlers } = portal();
  const failed = expect(handlers.partner.link(ctx, 'rel-other')).rejects.toThrow('più del solito');
  await vi.advanceTimersByTimeAsync(130_000);
  await failed;
  expect(data.listClients().find((c) => c.tenantId === OTHER)?.lastError).toContain('più del solito');
});

test('ruoli già attivi e accesso rifiutato: errore subito, senza attese', async () => {
  ms.entry = new AuthError('L’account di servizio non entra nel tenant del cliente', 'login-required');
  const { handlers } = portal();
  await expect(handlers.partner.link(ctx, 'rel-other')).rejects.toThrow('non entra nel tenant');
});

test('manca solo il consenso per Exchange: il cliente non risulta collegato', async () => {
  ms.exo = new AuthError('manca', 'consent-required');
  ms.consent = () => json({ description: 'already exists' }, 409);
  const { handlers } = portal();
  await expect(handlers.partner.link(ctx, 'rel-other')).rejects.toThrow(CONSENT_PARTIAL);
  expect(data.listClients().find((c) => c.tenantId === OTHER)?.status).toBe('da-ricollegare');
});

test('un altro errore di Exchange (tenant senza Exchange Online) non ferma il collegamento', async () => {
  ms.exo = new Error('AADSTS650052');
  const { handlers } = portal();
  expect(await handlers.partner.link(ctx, 'rel-other')).toMatchObject({ status: 'collegato' });
});

test('consenso dato in Entra: il token vecchio in cache non tiene il cliente fermo', async () => {
  const { handlers } = portal();
  data.updateClient(home().id, { gdapId: 'rel-home', status: 'da-ricollegare', lastError: 'x' });
  ms.cached = 'User.Read';
  const list = await handlers.clients.renewAll(ctx);
  expect(list.find((c) => c.tenantId === HOME)).toMatchObject({ status: 'collegato' });
  expect(calls.map((c) => c.force)).toEqual([false, true]);
});

test('ritorno dal consenso: collegato solo se l’account di servizio entra davvero', async () => {
  const p = portal();
  data.updateClient(home().id, { gdapId: 'rel-home', status: 'da-ricollegare' });
  ms.cached = ms.fresh = 'User.Read';
  await p.consentGiven(ctx, HOME);
  expect(home()).toMatchObject({ status: 'da-ricollegare', lastError: expect.stringContaining('Consenso dato') });
  ms.fresh = FULL;
  await p.consentGiven(ctx, HOME);
  expect(home()).toMatchObject({ status: 'collegato', upn: 'servizio@csp.test' });
  expect(home().lastError).toBeFalsy();
});

test('consenso annullato: chi era collegato resta collegato', () => {
  const p = portal();
  data.updateClient(home().id, { status: 'collegato' });
  p.consentFailed(HOME, 'Annullato.');
  expect(home().status).toBe('collegato');
  data.updateClient(home().id, { status: 'da-ricollegare' });
  p.consentFailed(HOME, 'Annullato.');
  expect(home().lastError).toContain('Annullato.');
});

test('Exchange su WinTech via GDAP: la sessione va sul tenant del cliente, non su quello partner', async () => {
  const out = path.join(dir, 'org.txt');
  const fake = path.join(dir, 'pwsh.sh'); // al posto di PowerShell: scrive il tenant ricevuto
  writeFileSync(fake, `#!/bin/sh\nprintf '%s' "$EXO_ORG" > '${out}.tmp' && mv '${out}.tmp' '${out}'\nexit 1\n`, { mode: 0o755 });
  const { handlers } = portal(fake);
  data.updateClient(home().id, { gdapId: 'rel-home', status: 'collegato', tenantDomain: 'wintech.onmicrosoft.com' });
  await expect(handlers.mailboxes.sync(ctx, home().id)).rejects.toThrow();
  await vi.waitFor(() => expect(existsSync(out)).toBe(true), 3000);
  expect(readFileSync(out, 'utf8')).toBe('wintech.onmicrosoft.com');
});

test('cliente appena collegato e rifiutato da Exchange: token nuovo, una sola ripetizione, poi lo si spiega', async () => {
  const runs = path.join(dir, 'runs.txt');
  const fake = path.join(dir, 'pwsh.sh'); // al posto di PowerShell: Exchange che rifiuta sempre
  writeFileSync(fake, `#!/bin/sh\nread t\necho x >> '${runs}'\necho '@@result {"ok":false,"error":"UnAuthorized"}'\n`, { mode: 0o755 });
  const { handlers } = portal(fake);
  vi.stubGlobal('fetch', async () => json({ value: [] }));
  data.updateClient(home().id, { gdapId: 'rel-home', status: 'collegato', consentAt: new Date().toISOString() });
  await expect(handlers.mailboxes.sync(ctx, home().id)).rejects.toThrow(EXO_ROLES_PENDING);
  expect(calls.filter((c) => c.scope.includes('outlook')).map((c) => c.force)).toEqual([false, true]);
  expect(readFileSync(runs, 'utf8')).toBe('x\nx\n');
});

test('un aggiornamento si annuncia a tutti, all’inizio e alla fine, e lo spegnimento lo annulla', async () => {
  const sent: [string, unknown][] = [];
  const { handlers, running, stopUpdates } = portal('/nessuno', (event, d) => void sent.push([event, d]));
  const c = data.updateClient(data.addClient('Prova').id, { tenantId: HOME, status: 'collegato' });
  // Microsoft non risponde: l'aggiornamento resta in corso finché non lo si ferma
  vi.stubGlobal('fetch', (_: unknown, { signal }: RequestInit = {}) => new Promise((_ok, no) => {
    const stop = () => no(new DOMException('fermato', 'AbortError'));
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop);
  }));
  const sync = Promise.resolve(handlers.tenant.sync(ctx, c.id)).catch((e: Error) => e);
  const mine = { clientId: c.id, kind: 'tenant', by: 'Op' };
  await vi.waitFor(() => expect(running()).toEqual([mine]));
  stopUpdates();
  expect(await sync).toBeInstanceOf(Error);
  expect(running()).toEqual([]);
  expect(sent.filter(([e]) => e === 'dati').map(([, d]) => d)).toEqual([
    { kind: 'start', sync: mine },
    { kind: 'end', sync: mine, ok: false },
  ]);
});

// ---------- amministratore globale su un cliente GDAP, con l'accesso temporaneo di un suo amministratore ----------
const adminJwt = (tid: string, scp = 'User.ReadWrite.All RoleManagement.ReadWrite.Directory Directory.Read.All') => `x.${Buffer.from(JSON.stringify({ tid, scp })).toString('base64url')}.x`;
const GA = '62e90394-69f5-4237-9190-012177145e10';
const NEW_ADMIN = { alias: 'wintech.admin', domain: 'prova.onmicrosoft.com', displayName: 'WinTech' };

/** Graph nel tenant del cliente: i ruoli di chi è entrato e la creazione dell'utente. */
function graphAdmin(opts: { role?: string; exists?: () => boolean } = {}) {
  const posts: { url: string; auth: string }[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = decodeURIComponent(String(input));
    const auth = String(new Headers(init?.headers).get('authorization'));
    if (url.includes('/me/transitiveMemberOf')) return json({ value: [{ '@odata.type': '#microsoft.graph.directoryRole', roleTemplateId: opts.role ?? GA }] });
    if (url.includes('/organization')) return json({ value: [{ countryLetterCode: 'IT' }] });
    if (url.includes('/roleAssignments') && init?.method !== 'POST') return json({ value: [] });
    posts.push({ url, auth });
    if (url.endsWith('/users') && opts.exists?.()) return json({ error: { code: 'Request_BadRequest', message: 'Another object with the same value already exists' } }, 400);
    return json({ id: 'u1', userPrincipalName: 'wintech.admin@prova.onmicrosoft.com' }, 201);
  });
  return posts;
}
function gdapClient() {
  const c = data.addClient('Prova');
  return data.updateClient(c.id, { tenantId: OTHER, gdapId: 'rel-other', status: 'collegato' });
}

test('amministratore su GDAP: un operatore lo crea con l’accesso di un amministratore del cliente, una volta sola', async () => {
  const { handlers, adminSignedIn } = portal();
  ctx.role = 'operator';
  const c = gdapClient();
  const posts = graphAdmin();
  await expect(handlers.clients.createAdmin(ctx, c.id, NEW_ADMIN)).rejects.toThrow('scaduto');
  const token = adminJwt(OTHER);
  expect(await adminSignedIn(ctx, c.id, token, 'titolare@prova.it')).toBe('ok');
  expect(handlers.clients.adminAccess(ctx, c.id)).toMatchObject({ upn: 'titolare@prova.it' });
  expect(JSON.stringify(handlers.clients.adminAccess(ctx, c.id))).not.toContain(token);
  // un altro utente del portale non lo vede né lo usa
  const other: Ctx = { ...ctx, user: { ...ctx.user, oid: 'altro' } };
  expect(handlers.clients.adminAccess(other, c.id)).toBeNull();
  await expect(handlers.clients.createAdmin(other, c.id, NEW_ADMIN)).rejects.toThrow('scaduto');

  const r = await handlers.clients.createAdmin(ctx, c.id, NEW_ADMIN);
  expect(r.upn).toBe('wintech.admin@prova.onmicrosoft.com');
  expect(posts.every((p) => p.auth === `Bearer ${token}`)).toBe(true); // mai con l'account di servizio
  expect(handlers.clients.adminAccess(ctx, c.id)).toBeNull();
  await expect(handlers.clients.createAdmin(ctx, c.id, NEW_ADMIN)).rejects.toThrow('scaduto');
  // nei registri chi, dove e con quale account; mai password o token
  const written = JSON.stringify([data.consoleLog(c.id), log]);
  expect(written).toContain('titolare@prova.it');
  expect(written).not.toContain(r.password);
  expect(written).not.toContain(token);
  expect(data.getClient(c.id)).toMatchObject({ gdapId: 'rel-other', status: 'collegato' });
});

test('amministratore su GDAP: rifiutati un altro tenant, i permessi mancanti e chi non è Amministratore globale', async () => {
  const { adminSignedIn, handlers } = portal();
  const c = gdapClient();
  graphAdmin();
  expect(await adminSignedIn(ctx, c.id, adminJwt(HOME), 'x@y.it')).toBe('tenant');
  expect(await adminSignedIn(ctx, c.id, adminJwt(OTHER, 'User.Read'), 'x@y.it')).toBe('permessi');
  graphAdmin({ role: 'fe930be7-5e62-47db-91af-98c3a49a38b1' });
  expect(await adminSignedIn(ctx, c.id, adminJwt(OTHER), 'x@y.it')).toBe('ruolo');
  expect(handlers.clients.adminAccess(ctx, c.id)).toBeNull();
});

test('amministratore su GDAP: un nome già usato si corregge senza rientrare; dopo 10 minuti o all’uscita si rientra', async () => {
  const { adminSignedIn, handlers, forgetAdminAccess } = portal();
  const c = gdapClient();
  let taken = true;
  graphAdmin({ exists: () => taken });
  await adminSignedIn(ctx, c.id, adminJwt(OTHER), 'titolare@prova.it');
  await expect(handlers.clients.createAdmin(ctx, c.id, NEW_ADMIN)).rejects.toThrow('Esiste già');
  taken = false;
  expect((await handlers.clients.createAdmin(ctx, c.id, NEW_ADMIN)).userId).toBe('u1');
  await adminSignedIn(ctx, c.id, adminJwt(OTHER), 'titolare@prova.it');
  forgetAdminAccess(ctx.user.oid);
  expect(handlers.clients.adminAccess(ctx, c.id)).toBeNull();
  await adminSignedIn(ctx, c.id, adminJwt(OTHER), 'titolare@prova.it');
  vi.useFakeTimers({ now: Date.now() + 10 * 60_000 + 1 });
  expect(handlers.clients.adminAccess(ctx, c.id)).toBeNull();
});

test('sul tenant WinTech, senza GDAP, un operatore non crea amministratori', async () => {
  const { handlers } = portal();
  ctx.role = 'operator';
  await expect(handlers.clients.createAdmin(ctx, home().id, NEW_ADMIN)).rejects.toThrow('Solo gli amministratori');
});

test('modifica appena fatta: si vede subito, resta dopo una lettura vecchia e la rilettura non usa Exchange', async () => {
  const events: unknown[] = [];
  const { handlers, adminSignedIn } = portal('/nessuno', (_e, d) => void events.push(d));
  const c = gdapClient();
  const before = sampleTenantSnapshot(Date.now() - 60_000, 'prova.it');
  data.addSnapshot(c.id, 'tenant', before.takenAt, 1, before);
  graphAdmin();
  await adminSignedIn(ctx, c.id, adminJwt(OTHER), 'titolare@prova.it');
  await handlers.clients.createAdmin(ctx, c.id, NEW_ADMIN);
  const seen = () => handlers.tenant.get(ctx, c.id)!;
  expect(seen().admins!.map((a) => a.id)).toContain('u1');
  expect(events).toContainEqual({ kind: 'changed', what: 'client', clientId: c.id }); // anche ai colleghi

  // Microsoft risponde ancora con l'elenco di prima
  let admins: unknown[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = decodeURIComponent(String(input));
    if (url.includes('/organization')) return json({ value: [{ displayName: 'Prova' }] });
    if (url.includes('/directoryRoles')) return json({ value: admins });
    return json({ error: { code: 'x', message: 'non letto' } }, 400);
  });
  log.length = 0;
  const stale = await handlers.tenant.sync(ctx, c.id, true);
  expect(stale.pending).toHaveLength(1);
  const saved = data.latestSnapshot<typeof before>(c.id, 'tenant')!.data;
  expect(saved).toMatchObject({ exoError: null, dns: before.dns });
  expect(saved.exo).toEqual(before.exo);
  expect(log).toEqual([]);

  admins = [{ '@odata.type': '#microsoft.graph.user', id: 'u1', userPrincipalName: 'wintech.admin@prova.onmicrosoft.com', displayName: 'WinTech', accountEnabled: true }];
  const fresh = await handlers.tenant.sync(ctx, c.id, true);
  expect(fresh.pending).toEqual([]);
  expect(fresh.admins!.map((a) => a.id)).toEqual(['u1']);
});
