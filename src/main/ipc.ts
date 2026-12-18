import { app, BrowserWindow, dialog, ipcMain, nativeTheme, safeStorage, shell, type WebContents } from 'electron';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppInfo, Client, ClientSummary, GdapOverview, GdapRequestResult, PartnerStatus, ConsoleClosed, ConsoleMode, ConsoleRunResult, ConsoleStatus, MailboxReport, Result, SyncProgress, TenantData, TenantProgress, TenantReportKind, TenantSummary, Theme, Thresholds, PortalKey } from '@shared/types';
import { DEFAULT_TEXT_SIZE, TEXT_SIZES } from '@shared/types';
import { missingScopes, tokenScopes, validAlias, validEmail, type CreateAdminInput, type InviteAdminInput, type LicenseChange, type WriteKind } from '@core/admins';
import { createInternalAdmin, inviteGlobalAdmin, setUserLicenses, tenantCountry } from './graph-admin';
import type { ExoRaw, ExoTenantRaw, MailboxSnapshot, TenantSnapshot } from '@core/raw';
import { DEFAULT_THRESHOLDS, evaluate, resolveThresholds } from '@core/mailboxes';
import { evaluateTenantData, summarizeTenant } from '@core/tenant';
import { TREND_WINDOW_DAYS } from '@core/trend';
import { NOTE_MAX } from '@core/accept';
import { parseTenantInput, tenantConflict } from '@core/clients';
import { GDAP_GROUP, inviteText, PHASE_LABEL, relationshipProblem } from '@core/gdap';
import { assignGroup, findGdapGroup, getRelationship, groupAssignment, listRelationships, PARTNER_SCOPES, requestRelationship } from './graph-partner';
import { mailboxesCsv } from '@core/csv';
import { mailboxReportHtml } from '@core/report-html';
import { licensesReportHtml, tenantReportHtml } from '@core/report-tenant';
import { htmlToPdf } from './pdf';
import { Store, toPublic, type ClientRecord } from './db';
import { Auth, AuthError, EXO_SCOPES, GRAPH_SCOPES, type LoginResult } from './auth';
import { collectGraph, getOrganization, resolveTenantId } from './graph';
import { collectTenantGraph } from './graph-tenant';
import { checkDomains } from './dns';
import { runScript } from './exchange';
import { appPwshPaths } from './paths';
import { openPortal, openPortalUrl, portalsFor } from './portals';
import { ConsoleError, ConsoleSession } from './console';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Dimensione dell'interfaccia salvata (fattore di zoom); valori fuori elenco tornano al predefinito. */
export function textSize(store: Store): number {
  const v = Number(store.getSetting('textSize'));
  return (TEXT_SIZES as readonly number[]).includes(v) ? v : DEFAULT_TEXT_SIZE;
}

export function registerIpc(store: Store, dataDir: string) {
  let auth: Auth | null = null;
  const getAuth = () => {
    const clientId = store.getSetting('clientId');
    if (!clientId) throw new Error('Client ID dell’app non configurato');
    if (!auth || auth.clientId !== clientId) auth = new Auth(clientId, dataDir);
    return auth;
  };

  const paths = appPwshPaths();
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

  /**
   * Dopo un login riuscito: controlla che il tenant sia quello giusto, poi legge nome e dominio
   * e segna il cliente come collegato.
   */
  async function afterLogin(c: ClientRecord, r: LoginResult, consent: boolean): Promise<Client> {
    const all = store.listClients();
    const conflict = tenantConflict(c, r.tenantId, r.upn, all);
    if (conflict) {
      // Token e cookie appena ottenuti sono di un altro tenant: via entrambi, così né le letture né i
      // portali di questo cliente possono finire lì. L'account resta se è quello di un cliente esistente.
      await getAuth().forget(c, all.some((x) => x.homeAccountId === r.homeAccountId) ? undefined : r.homeAccountId);
      throw new Error(conflict);
    }
    closeConsole(c.id); // la sessione aperta è del login di prima (forse di un altro admin)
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
  handle('app:getTextSize', () => textSize(store));
  handle('app:setTextSize', function (factor: number) {
    if (!(TEXT_SIZES as readonly number[]).includes(factor)) throw new Error('Dimensione non prevista');
    store.setSetting('textSize', String(factor));
    this.setZoomFactor(factor);
    return factor;
  });

  // ---------- Clienti ----------
  handle('clients:list', () => store.listClients().map(toPublic));
  handle('clients:add', async (name: string, tenant?: string) => {
    const n = name.trim();
    if (!n) throw new Error('Il nome del cliente è obbligatorio');
    if (!tenant?.trim()) return toPublic(store.addClient(n));
    // Tenant indicato (accesso GDAP): il login passerà dall'endpoint di quel tenant, così l'account partner
    // entra nel cliente e non nel tenant CSP. Un tenant già collegato non si aggiunge due volte.
    const parsed = parseTenantInput(tenant);
    if ('error' in parsed) throw new Error(parsed.error);
    const tenantId = 'tenantId' in parsed ? parsed.tenantId : await resolveTenantId(parsed.domain);
    const other = store.listClients().find((c) => c.tenantId?.toLowerCase() === tenantId);
    if (other) throw new Error(`Il tenant ${tenantId} è già del cliente «${other.name}»`);
    const c = store.addClient(n);
    return toPublic(store.updateClient(c.id, { tenantId }));
  });
  handle('clients:rename', (id: string, name: string) => {
    const n = name.trim();
    if (!n) throw new Error('Il nome del cliente è obbligatorio');
    return toPublic(store.updateClient(id, { name: n }));
  });
  handle('clients:remove', async (id: string) => {
    const c = store.getClient(id);
    if (store.getSetting('clientId')) {
      // l'account resta se lo usa un altro cliente o se è l'account partner (GDAP)
      const shared = c.homeAccountId === store.getSetting('partnerHomeAccountId') || store.listClients().some((x) => x.id !== c.id && x.homeAccountId === c.homeAccountId);
      await getAuth().forget(c, shared ? undefined : c.homeAccountId);
    }
    store.removeClient(id);
    reports.delete(id);
    closeConsole(id);
    return true as const;
  });
  handle('clients:consent', async (id: string) => {
    const c = store.getClient(id);
    if (c.gdapId && !c.tenantId && setting('partnerHomeAccountId')) return gdapLink(c.gdapId);
    if (viaGdap(c)) return gdapConnect(c, true);
    return withAuthErrors(c, async () => afterLogin(c, await getAuth().consentAndLogin(c), true));
  });
  handle('clients:login', async (id: string) => {
    const c = store.getClient(id);
    if (c.gdapId && !c.tenantId && setting('partnerHomeAccountId')) return gdapLink(c.gdapId);
    if (viaGdap(c)) return gdapConnect(c, false);
    return withAuthErrors(c, async () => afterLogin(c, await getAuth().login(c), false));
  });

  // ---------- Accesso partner (GDAP) ----------
  // Un account partner (tenant CSP) per tutti i clienti con relazione GDAP: niente login per cliente, i token per
  // ogni tenant si chiedono in silenzio. Le relazioni si leggono e si creano con Graph nel tenant CSP.

  const PARTNER_KEYS = ['partnerHomeAccountId', 'partnerUpn', 'partnerTenantId', 'partnerGroupId', 'partnerGroupName', 'partnerError'] as const;
  const setting = (k: (typeof PARTNER_KEYS)[number]) => store.getSetting(k) || null;

  function partnerStatus(): PartnerStatus {
    const id = setting('partnerGroupId');
    return {
      upn: setting('partnerUpn'),
      tenantId: setting('partnerTenantId'),
      group: id ? { id, name: setting('partnerGroupName') ?? GDAP_GROUP } : null,
      error: setting('partnerError'),
    };
  }

  function partnerAccount() {
    const home = setting('partnerHomeAccountId');
    const tenant = setting('partnerTenantId');
    if (!home || !tenant) throw new Error('Collega prima l’account partner: Impostazioni › Accesso partner (GDAP)');
    return { home, tenant, upn: setting('partnerUpn') ?? '' };
  }

  /** Token Graph del partner nel tenant CSP. Un errore resta nello stato, così le Impostazioni lo mostrano. */
  async function partnerGraph(force = false): Promise<string> {
    const p = partnerAccount();
    try {
      const t = await getAuth().partnerToken(p.home, p.tenant, PARTNER_SCOPES, force);
      if (setting('partnerError')) store.setSetting('partnerError', '');
      return t;
    } catch (e) {
      store.setSetting('partnerError', (e as Error).message);
      throw e;
    }
  }

  /** Il cliente si apre con l'account partner (relazione GDAP collegata) invece che con un suo amministratore. */
  const viaGdap = (c: ClientRecord) => !!c.gdapId && !!c.tenantId && !!setting('partnerHomeAccountId') && (c.homeAccountId === setting('partnerHomeAccountId') || !c.homeAccountId);

  /**
   * Accesso a un cliente con l'account partner: token silenzioso nel suo tenant; se manca il consenso dell'app lo dà
   * l'account partner (una finestra, di solito un clic). Poi come dopo un login: nome, dominio, collegato.
   */
  async function gdapConnect(c: ClientRecord, forceConsent: boolean): Promise<Client> {
    const p = partnerAccount();
    const tenant = c.tenantId!;
    const hasRead = (t: string) => (tokenScopes(t) ?? []).some((s) => s.toLowerCase() === 'directory.read.all');
    let consented = false;
    const silent = async () => {
      try {
        return await getAuth().partnerToken(p.home, tenant, GRAPH_SCOPES, true);
      } catch (e) {
        if (e instanceof AuthError && e.code === 'consent-required') return null;
        // AADSTS50020 e simili: l'account partner non entra (gruppo non ancora attivo, relazione chiusa)
        if (e instanceof AuthError)
          throw new AuthError(`L’account partner non entra nel tenant di «${c.name}»: la relazione GDAP è attiva e il gruppo ha i ruoli? (${e.message})`, 'login-required');
        throw e;
      }
    };
    return withAuthErrors(c, async () => {
      let token = forceConsent ? null : await silent();
      if (!token || !hasRead(token)) {
        await getAuth().partnerConsent(tenant, c.name);
        consented = true;
        token = await silent();
        if (!token || !hasRead(token)) throw new AuthError('Consenso dato ma Microsoft non dà ancora i permessi: riprova tra un minuto', 'consent-required');
      }
      const conflict = tenantConflict(c, tenant, p.upn, store.listClients());
      if (conflict) throw new Error(conflict);
      closeConsole(c.id);
      let updated = store.updateClient(c.id, {
        homeAccountId: p.home,
        upn: p.upn,
        status: 'collegato',
        loggedAt: new Date().toISOString(),
        lastError: undefined,
        ...(consented ? { consentAt: new Date().toISOString() } : {}),
      });
      const org = await getOrganization(token);
      updated = store.updateClient(c.id, { tenantName: org.name, tenantDomain: org.initialDomain });
      return toPublic(updated);
    });
  }

  handle('partner:status', () => partnerStatus());

  handle('partner:connect', async () => {
    const auth = getAuth();
    const r = await auth.partnerLogin(PARTNER_SCOPES);
    const prev = setting('partnerHomeAccountId');
    if (prev && prev !== r.homeAccountId) {
      // un altro account partner: i clienti collegati col vecchio vanno ricollegati
      for (const c of store.listClients()) if (c.homeAccountId === prev) store.updateClient(c.id, { status: 'da-ricollegare', lastError: 'Account partner cambiato: ricollega il cliente' });
    }
    store.setSetting('partnerHomeAccountId', r.homeAccountId);
    store.setSetting('partnerUpn', r.upn);
    store.setSetting('partnerTenantId', r.tenantId);
    store.setSetting('partnerError', '');
    try {
      const g = await findGdapGroup(await partnerGraph(true));
      store.setSetting('partnerGroupId', g?.id ?? '');
      store.setSetting('partnerGroupName', g?.name ?? '');
      if (!g) store.setSetting('partnerError', `Nel tenant CSP non c’è il gruppo di sicurezza «${GDAP_GROUP}»: crealo in Entra e mettici l’account partner`);
    } catch (e) {
      store.setSetting('partnerError', (e as Error).message);
    }
    return partnerStatus();
  });

  handle('partner:disconnect', async () => {
    const home = setting('partnerHomeAccountId');
    if (home) {
      for (const c of store.listClients())
        if (c.homeAccountId === home) store.updateClient(c.id, { status: 'da-ricollegare', lastError: 'Account partner scollegato: ricollegalo dalle Impostazioni' });
    }
    await getAuth().forgetPartner(home ?? undefined);
    for (const k of PARTNER_KEYS) store.setSetting(k, '');
    return partnerStatus();
  });

  handle('partner:relationships', async (): Promise<GdapOverview> => {
    const rels = await listRelationships(await partnerGraph());
    const clients = store.listClients();
    const rows = rels.map((r) => {
      const c = clients.find((x) => x.gdapId === r.id) ?? (r.customerTenantId ? clients.find((x) => x.tenantId?.toLowerCase() === r.customerTenantId) : undefined);
      return { ...r, clientId: c?.id ?? null, clientName: c?.name ?? null, problem: relationshipProblem(r) };
    });
    const fresh = new Set(rows.filter((r) => (r.phase === 'attiva' || r.phase === 'in-scadenza') && !r.clientId && r.customerTenantId).map((r) => r.customerTenantId));
    return { rows, newClients: fresh.size, readAt: new Date().toISOString() };
  });

  handle('partner:request', async (input: { name: string; clientId?: string }): Promise<GdapRequestResult> => {
    const name = String(input?.name ?? '').trim();
    let c = input?.clientId ? store.getClient(input.clientId) : null;
    if (!c && !name) throw new Error('Il nome del cliente è obbligatorio');
    const token = await partnerGraph();
    const existing = (await listRelationships(token)).map((r) => r.name);
    if (!c) c = store.addClient(name);
    const target = c;
    const rel = await logged(
      target.id,
      `Graph (tenant CSP): nuova relazione GDAP per «${target.name}»${target.tenantId ? ` (solo tenant ${target.tenantId})` : ''}, 10 ruoli, 730 giorni, estensione automatica`,
      ['POST /tenantRelationships/delegatedAdminRelationships', 'POST …/requests (lockForApproval)'],
      () => requestRelationship(token, target.name, existing, target.tenantId),
      (r) => `Relazione «${r.name}» in attesa del cliente`,
    );
    c = store.updateClient(target.id, { gdapId: rel.id });
    return { relationship: rel, client: toPublic(c), text: inviteText(rel, rel.inviteUrl!) };
  });

  handle('partner:link', (relationshipId: string) => gdapLink(relationshipId));

  /**
   * Collega la relazione GDAP a un cliente dell'app (quello che l'ha richiesta, o quello dello stesso tenant, o uno
   * nuovo): ruoli al gruppo se mancano, poi l'accesso con l'account partner.
   */
  async function gdapLink(relationshipId: string): Promise<Client> {
    if (typeof relationshipId !== 'string' || !relationshipId) throw new Error('Relazione non valida');
    const token = await partnerGraph();
    const rel = await getRelationship(token, relationshipId);
    if (rel.phase !== 'attiva' && rel.phase !== 'in-scadenza')
      throw new Error(`La relazione «${rel.name}» è ${PHASE_LABEL[rel.phase]}: si collega quando il cliente l’ha accettata e Microsoft l’ha attivata`);
    if (!rel.customerTenantId) throw new Error(`La relazione «${rel.name}» non indica il tenant del cliente`);
    if (rel.missingAppRoles.length) throw new Error(relationshipProblem(rel)!);

    let group = partnerStatus().group;
    if (!group) {
      group = await findGdapGroup(token);
      if (!group) throw new Error(`Nel tenant CSP manca il gruppo di sicurezza «${GDAP_GROUP}»: crealo in Entra e mettici l’account partner`);
      store.setSetting('partnerGroupId', group.id);
      store.setSetting('partnerGroupName', group.name);
    }

    const clients = store.listClients();
    let c = clients.find((x) => x.gdapId === rel.id) ?? clients.find((x) => x.tenantId?.toLowerCase() === rel.customerTenantId);
    if (c?.tenantId && c.tenantId.toLowerCase() !== rel.customerTenantId)
      throw new Error(`La relazione «${rel.name}» l’ha accettata il tenant ${rel.customerName ?? rel.customerTenantId}, non quello di «${c.name}»`);
    if (!c) c = store.addClient(rel.customerName ?? rel.name);
    c = store.updateClient(c.id, { gdapId: rel.id, tenantId: rel.customerTenantId });

    const state = await groupAssignment(token, rel.id, group.id);
    if (state === 'assente') {
      const g = group;
      await logged(c.id, `Graph (tenant CSP): ruoli della relazione «${rel.name}» al gruppo ${g.name}`, ['POST …/accessAssignments'], () => assignGroup(token, rel, g.id), () => 'Assegnazione creata');
    }
    if (state === 'errore') throw new Error(`L’assegnazione dei ruoli al gruppo ${group.name} su «${rel.name}» è in errore: guardala in Partner Center`);
    if (state !== 'attiva') {
      store.updateClient(c.id, { lastError: `Ruoli assegnati al gruppo ${group.name}: Microsoft li sta attivando` });
      throw new Error(`Ruoli assegnati al gruppo ${group.name}: Microsoft li sta attivando, di solito in pochi minuti. Poi premi di nuovo «Collega».`);
    }
    return gdapConnect(c, false);
  }
  // ---------- Scritture su Graph (amministratori, licenze) ----------
  // Ognuna ha bisogno di permessi di scrittura: se il consenso del cliente non li comprende, lo si dice
  // prima di toccare il tenant. Tutte vanno nel registro della console, come le modifiche da PowerShell.

  /** Token Graph con i permessi della scrittura; dopo un nuovo consenso quello in cache ha i vecchi: se ne chiede uno fresco. */
  async function writeToken(c: ClientRecord, kind: WriteKind): Promise<string> {
    let token = await withAuthErrors(c, () => getAuth().token(c, GRAPH_SCOPES));
    if (missingScopes(token, kind).length) token = await withAuthErrors(c, () => getAuth().token(c, GRAPH_SCOPES, true));
    const missing = missingScopes(token, kind);
    if (missing.length)
      throw new Error(
        `Il consenso di questo cliente non comprende ancora ${missing.join(' e ')}. Aggiungi i permessi alla registrazione dell’app (docs/registrazione-app-entra.md), poi su questo cliente ⋯ → Ripeti consenso admin.`,
      );
    return token;
  }

  /** Esegue una scrittura registrandola: prima come interrotta, poi con l'esito. */
  async function logged<T>(clientId: string, command: string, writes: string[], fn: () => Promise<T>, summary: (r: T) => string): Promise<T> {
    const logId = store.logCommand(clientId, { at: new Date().toISOString(), mode: 'edit', command, ok: false, summary: 'interrotto', action: null, writes });
    try {
      const r = await fn();
      store.finishCommand(logId, true, summary(r));
      return r;
    } catch (e) {
      store.finishCommand(logId, false, (e as Error).message.slice(0, 500));
      throw e;
    }
  }

  const linked = (id: string) => {
    const c = store.getClient(id);
    if (!c.tenantId || !c.upn) throw new Error('Cliente non ancora collegato');
    return c as ClientRecord & { tenantId: string; upn: string };
  };

  // Un account esterno (es. il nostro) come ospite con il ruolo di Amministratore globale.
  handle('clients:inviteAdmin', async (id: string, input: InviteAdminInput) => {
    const c = linked(id);
    const email = String(input?.email ?? '').trim();
    if (!validEmail(email)) throw new Error('Indirizzo email non valido');
    const clean: InviteAdminInput = { email, displayName: String(input.displayName ?? '').trim() || undefined, sendMail: !!input.sendMail };
    const token = await writeToken(c, 'invite');
    return logged(
      id,
      `Graph: invita ${email} come ospite e assegna il ruolo Amministratore globale${clean.sendMail ? ' (con email d’invito)' : ''}`,
      ['POST /invitations', 'POST /roleManagement/directory/roleAssignments'],
      () => inviteGlobalAdmin(token, c.tenantId, clean, c.upn),
      (r) => `${r.alreadyAdmin ? 'Era già Amministratore globale' : 'Ruolo assegnato'} · ${r.upn ?? r.userId} · invito ${r.status}`,
    );
  });

  // Un account interno dedicato con il ruolo di Amministratore globale: entra anche nell'Admin Center di 365.
  handle('clients:createAdmin', async (id: string, input: CreateAdminInput) => {
    const c = linked(id);
    const alias = String(input?.alias ?? '').trim();
    const domain = String(input?.domain ?? '').trim().toLowerCase();
    const displayName = String(input?.displayName ?? '').trim();
    if (!validAlias(alias)) throw new Error('Nome utente non valido: lettere, cifre, punto, trattino e trattino basso');
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new Error('Dominio non valido');
    if (!displayName) throw new Error('Manca il nome visualizzato');
    const token = await writeToken(c, 'createAdmin');
    const country = await tenantCountry(token);
    // la password non entra nel registro
    return logged(
      id,
      `Graph: crea l’account ${alias}@${domain} e assegna il ruolo Amministratore globale`,
      ['POST /users', 'POST /roleManagement/directory/roleAssignments'],
      () => createInternalAdmin(token, { alias, domain, displayName }, country, c.upn),
      (r) => `${r.alreadyAdmin ? 'Era già Amministratore globale' : 'Account creato, ruolo assegnato'} · ${r.upn}`,
    );
  });

  // Aggiunge e toglie licenze a un utente.
  handle('tenant:setLicenses', async (id: string, change: LicenseChange) => {
    const c = linked(id);
    const isGuid = (s: unknown) => typeof s === 'string' && GUID.test(s);
    const add = (change?.add ?? []).filter(isGuid);
    const remove = (change?.remove ?? []).filter(isGuid);
    if (!isGuid(change?.userId)) throw new Error('Utente non valido');
    if (!add.length && !remove.length) throw new Error('Nessuna modifica');
    const token = await writeToken(c, 'licenses');
    const country = add.length ? await tenantCountry(token) : null;
    const names = (ids: string[]) => ids.map((x) => change.names?.[x] ?? x).join(', ');
    const what = [add.length ? `aggiunge ${names(add)}` : '', remove.length ? `toglie ${names(remove)}` : ''].filter(Boolean).join(', ');
    return logged(
      id,
      `Graph: licenze di ${change.upn ?? change.userId}: ${what}`,
      [`POST /users/${change.userId}/assignLicense`],
      async () => (await setUserLicenses(token, change.userId, add, remove, country), true as const),
      () => 'Licenze aggiornate',
    );
  });

  handle('clients:verify', async (id: string) => {
    const c = store.getClient(id);
    return withAuthErrors(c, async () => {
      await getAuth().token(c, GRAPH_SCOPES);
      return toPublic(store.updateClient(id, { status: 'collegato', lastError: undefined }));
    });
  });
  // All'avvio: rinnova in silenzio l'accesso di ogni cliente collegato. Tiene vivi i token di chi non
  // viene aperto da settimane e dice subito chi va ricollegato.
  handle('clients:renewAll', async () => {
    if (!store.getSetting('clientId')) return store.listClients().map(toPublic);
    // Il giro dura secondi e intanto l'utente può ricollegare o rimuovere un cliente: ognuno si rilegge
    // subito prima del rinnovo e di nuovo prima di scriverne l'esito, che si scrive solo se nel frattempo
    // il cliente non è cambiato (stesso account, nessun nuovo login).
    for (const { id } of store.listClients()) {
      const current = () => store.listClients().find((x) => x.id === id);
      const c = current();
      if (!c?.homeAccountId || c.status === 'nuovo') continue;
      const unchanged = () => {
        const now = current();
        return now && now.homeAccountId === c.homeAccountId && now.loggedAt === c.loggedAt ? now : undefined;
      };
      try {
        let failure: AuthError | undefined;
        try {
          await getAuth().token(c, GRAPH_SCOPES, true);
        } catch (e) {
          // Solo un rifiuto di Microsoft cambia lo stato: senza rete, o per un errore passeggero, resta com'è.
          if (!(e instanceof AuthError)) continue;
          failure = e;
        }
        const now = unchanged();
        if (!now) continue;
        if (failure) store.updateClient(id, { status: 'da-ricollegare', lastError: failure.message });
        else if (now.status !== 'collegato') store.updateClient(id, { status: 'collegato', lastError: undefined });
      } catch (e) {
        // un cliente che dà errore (rimosso a metà giro) non ferma il rinnovo degli altri
        console.error('[renewAll]', id, e);
      }
    }
    return store.listClients().map(toPublic);
  });

  // ---------- Caselle ----------
  const running = new Map<string, AbortController>();
  // Ultimo report valutato per cliente. Dipende dallo snapshot, dallo storico, dalle soglie e dalle
  // accettazioni del cliente: chi cambia una di queste cose lo toglie da qui.
  const reports = new Map<string, { snapId: number; report: MailboxReport }>();

  function latestReport(clientId: string): MailboxReport | null {
    const snap = store.latestSnapshot<MailboxSnapshot>(clientId, 'mailboxes');
    if (!snap) return null;
    const cached = reports.get(clientId);
    if (cached?.snapId === snap.id) return cached.report;
    const { takenAt } = snap.data;
    const report = evaluate(snap.data, {
      thresholds: store.getClient(clientId).thresholds,
      history: store.mailboxHistory(clientId, new Date(Date.parse(takenAt) - TREND_WINDOW_DAYS * 86_400_000).toISOString()),
      accepted: store.accepted(clientId),
      previous: store.baselineSnapshot<MailboxSnapshot>(clientId, 'mailboxes', { id: snap.id, takenAt }),
    });
    reports.set(clientId, { snapId: snap.id, report });
    return report;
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
        runScript<ExoRaw>(paths, 'mailboxes.ps1', exoToken, c.upn, (p) => send(p as Omit<SyncProgress, 'clientId'>), ac.signal),
        collectGraph(graphToken, ac.signal),
      ]);
      send({ phase: 'salvataggio', done: 0, total: 0, current: '' });
      const snap: MailboxSnapshot = { takenAt: new Date().toISOString(), durationMs: Date.now() - started, exo, graph };
      store.addSnapshot(id, 'mailboxes', snap.takenAt, snap.durationMs, snap);
      if (c.status !== 'collegato') store.updateClient(id, { status: 'collegato', lastError: undefined });
      return latestReport(id)!;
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
      if (r) out[c.id] = { ...r.summary, takenAt: r.takenAt, changes: r.changes?.items.filter((x) => x.sev === 'warn').length ?? 0 };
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
    const pdf = await htmlToPdf((fontCss) => mailboxReportHtml({ client: c, report: r, fontCss, thresholds: r.thresholds }), `${c.name} · Report caselle e archiviazione · dati del ${when}`);
    await writeFile(res.filePath, pdf);
    shell.showItemInFolder(res.filePath);
    return res.filePath;
  });

  // ---------- Licenze e tenant ----------
  // Un aggiornamento solo per entrambe le sezioni, separato dalle caselle: Graph + pwsh/tenant.ps1 + DNS.
  // La valutazione si rifà a ogni lettura: dipende anche dai prezzi, dalle accettazioni e dall'ultimo report delle caselle.
  const runningTenant = new Map<string, AbortController>();

  function tenantData(clientId: string): TenantData | null {
    const snap = store.latestSnapshot<TenantSnapshot>(clientId, 'tenant');
    if (!snap) return null;
    return evaluateTenantData(snap.data, {
      prices: store.prices(),
      mailboxes: latestReport(clientId),
      inactiveDays: store.getClient(clientId).thresholds?.inactiveDays,
      accepted: store.accepted(clientId),
      previous: store.baselineSnapshot<TenantSnapshot>(clientId, 'tenant', { id: snap.id, takenAt: snap.data.takenAt }),
      ownAppId: store.getSetting('clientId'),
    });
  }

  handle('tenant:get', (id: string) => tenantData(id));

  handle('tenant:sync', async function (id: string) {
    if (runningTenant.has(id)) throw new Error('Aggiornamento già in corso per questo cliente');
    const c = store.getClient(id);
    const { upn } = c;
    if (!upn || !c.tenantId) throw new Error('Cliente non ancora collegato');
    const sender = this;
    const send = (phase: TenantProgress['phase']) => {
      if (!sender.isDestroyed()) sender.send('tenant:progress', { clientId: id, phase } satisfies TenantProgress);
    };
    const ac = new AbortController();
    runningTenant.set(id, ac);
    const started = Date.now();
    try {
      send('token');
      const graphToken = await withAuthErrors(c, () => getAuth().token(c, GRAPH_SCOPES));
      send('lettura');
      // Exchange è facoltativo: se non risponde (PowerShell mancante, ruolo insufficiente) restano Graph e DNS.
      const exoRun = getAuth()
        .token(c, EXO_SCOPES)
        .then((token) => runScript<ExoTenantRaw>(paths, 'tenant.ps1', token, upn, () => {}, ac.signal))
        .then(
          (exo) => ({ exo, error: null }),
          (e: Error) => ({ exo: null, error: e.message }),
        );
      const [graph, { exo, error: exoError }] = await Promise.all([collectTenantGraph(graphToken, ac.signal), exoRun]);
      if (ac.signal.aborted) throw new Error('Aggiornamento annullato');
      // Niente da nessuna fonte (rete assente): meglio l'errore che sostituire l'ultimo aggiornamento buono con uno vuoto.
      if (!exo && !graph.org && !graph.users && !graph.skus) throw new Error(`Nessun dato letto: ${graph.errors[0]?.message ?? exoError ?? 'errore sconosciuto'}`);

      send('dns');
      const technical = /\.onmicrosoft\.com$/i;
      const domains = graph.domains ? graph.domains.filter((d) => d.verified && d.email).map((d) => d.name) : (exo?.acceptedDomains ?? []);
      const dns = await checkDomains(domains.filter((d) => !technical.test(d)));
      if (ac.signal.aborted) throw new Error('Aggiornamento annullato');

      send('salvataggio');
      const snap: TenantSnapshot = { takenAt: new Date().toISOString(), durationMs: Date.now() - started, graph, exo, exoError, dns };
      store.addSnapshot(id, 'tenant', snap.takenAt, snap.durationMs, snap);
      if (c.status !== 'collegato') store.updateClient(id, { status: 'collegato', lastError: undefined });
      return tenantData(id)!;
    } finally {
      runningTenant.delete(id);
    }
  });

  handle('tenant:cancel', (id: string) => {
    runningTenant.get(id)?.abort();
    return true as const;
  });

  handle('tenant:summaries', () => {
    const out: Record<string, TenantSummary> = {};
    for (const c of store.listClients()) {
      const d = tenantData(c.id);
      if (d) out[c.id] = summarizeTenant(d);
    }
    return out;
  });

  handle('tenant:exportPdf', async function (id: string, report: TenantReportKind) {
    if (report !== 'licenze' && report !== 'tenant') throw new Error('Report non valido');
    const c = store.getClient(id);
    const data = tenantData(id);
    if (!data) throw new Error('Nessun dato da esportare: aggiorna prima licenze e tenant');
    const day = data.takenAt.slice(0, 10);
    const safe = c.name.replace(/[\\/:*?"<>|]/g, '-');
    const label = report === 'licenze' ? 'report licenze' : 'report sicurezza e configurazione';
    const win = BrowserWindow.fromWebContents(this);
    const opts = { defaultPath: path.join(app.getPath('downloads'), `${safe} — ${label} ${day}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] };
    const res = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (res.canceled || !res.filePath) return null;
    const when = new Date(data.takenAt).toLocaleDateString('it-IT');
    const build = report === 'licenze' ? licensesReportHtml : tenantReportHtml;
    const footer = `${c.name} · ${report === 'licenze' ? 'Report licenze' : 'Report sicurezza e configurazione'} · dati del ${when}`;
    const pdf = await htmlToPdf((fontCss) => build({ client: c, data, fontCss }), footer);
    await writeFile(res.filePath, pdf);
    shell.showItemInFolder(res.filePath);
    return res.filePath;
  });

  handle('tenant:setPrice', (part: string, price: number | null) => {
    if (typeof part !== 'string' || !part.trim()) throw new Error('Abbonamento non valido');
    if (price !== null && !(typeof price === 'number' && Number.isFinite(price) && price >= 0)) throw new Error('Il prezzo deve essere un numero, zero o più');
    store.setPrice(part, price);
    return true as const;
  });

  // ---------- Accettato con nota, soglie ----------
  handle('issues:accept', (clientId: string, key: string, fp: string, note: string) => {
    if (typeof key !== 'string' || !key || typeof fp !== 'string') throw new Error('Segnalazione non valida');
    const text = typeof note === 'string' ? note.trim() : '';
    if (!text) throw new Error('Scrivi una nota: serve a ricordare perché la segnalazione è stata accettata');
    if (text.length > NOTE_MAX) throw new Error(`La nota può avere al massimo ${NOTE_MAX} caratteri`);
    store.accept(store.getClient(clientId).id, key, fp, text);
    reports.delete(clientId);
    return true as const;
  });
  handle('issues:unaccept', (clientId: string, key: string) => {
    store.unaccept(clientId, key);
    reports.delete(clientId);
    return true as const;
  });
  handle('clients:setThresholds', (id: string, values: Thresholds | null) => {
    // Valori uguali a quelli predefiniti non sono «soglie personalizzate»: non si salvano.
    const t = values === null ? null : resolveThresholds(values);
    const custom = t && (Object.keys(DEFAULT_THRESHOLDS) as (keyof Thresholds)[]).some((k) => t[k] !== DEFAULT_THRESHOLDS[k]);
    const c = store.setThresholds(store.getClient(id).id, custom ? t : null);
    reports.delete(id);
    return toPublic(c);
  });

  // ---------- Portali ----------
  handle('portals:list', (id: string) => portalsFor(store.getClient(id)));
  handle('portals:open', (id: string, key: PortalKey) => {
    openPortal(store.getClient(id), key);
    return true as const;
  });

  handle('portals:openUrl', (id: string, url: string) => {
    openPortalUrl(store.getClient(id), String(url));
    return true as const;
  });

  // ---------- Console (Fase 6) ----------
  // Una sessione Exchange per cliente. Si apre in sola lettura: la modalità modifica dura EDIT_MS
  // dall'ultima modifica eseguita e la tiene il processo principale, non la vista.
  const EDIT_MS = 10 * 60_000;
  const sessions = new Map<string, ConsoleSession>();
  const starting = new Map<string, Promise<ConsoleSession>>();
  const editUntil = new Map<string, number>();

  const modeOf = (id: string): ConsoleMode => ((editUntil.get(id) ?? 0) > Date.now() ? 'edit' : 'read');
  const consoleStatus = (id: string): ConsoleStatus => {
    const s = sessions.get(id);
    const mode = modeOf(id);
    return {
      state: starting.has(id) ? 'starting' : !s || s.closed ? 'off' : s.busy ? 'busy' : 'ready',
      mode,
      editUntil: mode === 'edit' ? new Date(editUntil.get(id)!).toISOString() : null,
    };
  };

  async function openSession(id: string, sender: WebContents): Promise<ConsoleSession> {
    const live = sessions.get(id);
    if (live && !live.closed) return live;
    const pending = starting.get(id);
    if (pending) return pending;
    const p = (async () => {
      const c = store.getClient(id);
      if (!c.upn || !c.tenantId) throw new Error('Cliente non ancora collegato');
      const token = await withAuthErrors(c, () => getAuth().token(c, EXO_SCOPES));
      const s = new ConsoleSession(paths, token, c.upn, (by) => {
        if (sessions.get(id) === s) sessions.delete(id);
        // chiusa da sola: la vista lo dice, perché le variabili della sessione sono perse
        if (by && !sender.isDestroyed()) sender.send('console:closed', { clientId: id, by } satisfies ConsoleClosed);
      });
      await s.ready;
      sessions.set(id, s);
      return s;
    })();
    starting.set(id, p);
    try {
      return await p;
    } finally {
      starting.delete(id);
    }
  }

  /** Cliente rimosso o ricollegato: la sessione (anche se si sta ancora aprendo) e la modalità modifica non valgono più. */
  function closeConsole(id: string) {
    editUntil.delete(id);
    sessions.get(id)?.close();
    sessions.delete(id);
    void starting.get(id)?.then((s) => s.close(), () => {});
  }

  /** Il token Exchange dura circa un'ora: prima di ogni comando, se MSAL ne ha uno nuovo, la sessione si ricollega. */
  async function freshSession(id: string, sender: WebContents): Promise<ConsoleSession> {
    const s = await openSession(id, sender);
    // prima del rinnovo: un rinnovo finirebbe in coda dietro il comando in corso
    if (s.busy) throw new Error('Un comando è già in esecuzione: aspetta o interrompi');
    const c = store.getClient(id);
    const token = await withAuthErrors(c, () => getAuth().token(c, EXO_SCOPES));
    if (token !== s.token) await s.reconnect(token);
    return s;
  }

  const firstLines = (s: string, n = 12) => s.split('\n').filter((l) => l.trim()).slice(0, n).join('\n').slice(0, 2000);

  handle('console:status', (id: string) => consoleStatus(id));
  handle('console:start', async function (id: string) {
    await openSession(id, this);
    return consoleStatus(id);
  });
  handle('console:setMode', (id: string, mode: ConsoleMode) => {
    if (mode === 'edit') editUntil.set(id, Date.now() + EDIT_MS);
    else editUntil.delete(id);
    return consoleStatus(id);
  });
  handle('console:stop', (id: string) => {
    sessions.get(id)?.close();
    sessions.delete(id);
    return consoleStatus(id);
  });
  handle('console:log', (id: string) => store.consoleLog(id));

  handle('console:run', async function (id: string, text: string, opts?: { confirmed?: boolean; action?: string; width?: number }): Promise<ConsoleRunResult> {
    const command = String(text ?? '').trim();
    if (!command) return { kind: 'invalid', error: 'Comando vuoto' };
    const s = await freshSession(id, this);
    const a = await s.analyze(command);
    if (!a.ok) return { kind: 'invalid', error: a.error ?? 'Comando non valido' };
    if (a.blocked.length) return { kind: 'blocked', commands: a.blocked };
    const mode = modeOf(id);
    if (a.writes.length && mode === 'read') return { kind: 'readonly', writes: a.writes };
    if (a.writes.length && !opts?.confirmed) return { kind: 'confirm', writes: a.writes };
    // Nel registro PRIMA di eseguire, come interrotto: se la sessione cade a metà (interruzione, crash,
    // chiusura dell'app) la riga resta e dice che l'esito non si conosce. L'esito vero la sostituisce dopo.
    const logId = store.logCommand(id, {
      at: new Date().toISOString(),
      mode,
      command,
      ok: false,
      summary: a.writes.length ? 'Interrotto: esito sconosciuto. La modifica può essere avvenuta, anche in parte: controlla sul tenant.' : 'Interrotto: nessun esito.',
      action: typeof opts?.action === 'string' ? opts.action.slice(0, 80) : null,
      writes: a.writes,
    });
    let r;
    try {
      r = await s.run(command, Math.round(Number(opts?.width) || 160));
    } catch (e) {
      if (e instanceof ConsoleError) sessions.delete(id);
      throw e;
    }
    if (a.writes.length) editUntil.set(id, Date.now() + EDIT_MS); // la modalità modifica dura dall'ultima modifica
    store.finishCommand(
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
  });

  app.on('will-quit', () => {
    for (const s of sessions.values()) s.close();
  });
}
