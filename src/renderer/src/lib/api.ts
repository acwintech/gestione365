import type { Api, AppInfo, Client, ClientSummary, GdapRow, PartnerStatus, ConsoleLogEntry, ConsoleStatus, ConsoleTable, MailboxReport, Portal, PortalKey, Result, SyncProgress, TenantData, TenantProgress, TenantSummary, Theme } from '@shared/types';
import type { MailboxSnapshot, TenantSnapshot } from '@core/raw';
import type { AdminAccess } from '@core/admins';
import { NOTE_MAX, type Acceptance } from '@core/accept';
import { evaluate, resolveThresholds } from '@core/mailboxes';
import { applyPending, PendingChanges, type PendingChange } from '@core/pending';
import { evaluateTenantData, summarizeTenant } from '@core/tenant';
import { inviteText, relationshipName, relationshipProblem, toRelationship, GDAP_ROLES, type RawRelationship } from '@core/gdap';
import { buildCandidates, parseClientList, type OnboardingItem } from '@core/onboarding';
import { sampleHistory, samplePreviousSnapshot, samplePreviousTenantSnapshot, sampleSnapshot, sampleTenantSnapshot } from '@core/sample';

import { isPortal } from './portal';
import { createPortalApi } from './portal-api';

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
  let textSize = 1.1;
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
  const adminAccess = new Map<string, AdminAccess>();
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

  // «accettato con nota», per cliente: si parte con l'inoltro di Franco Testa già accettato
  const accepted = new Map<string, Map<string, Acceptance>>([
    ['a', new Map([['mailbox:u6:forward-external', { fp: 'franco.testa@gmail.com', note: 'Inoltro concordato con il titolare', at: iso(60 * 24 * 12) }]])],
  ]);

  // caselle: due clienti già aggiornati con il tenant di esempio, gli altri mai.
  // Di quei due c'è anche com'era un mese prima: da lì vengono lo storico (crescita) e «cosa è cambiato».
  const snaps = new Map<string, MailboxSnapshot>();
  const previous = new Map<string, MailboxSnapshot>();
  const sampleFor = (c: Client, minutesAgo: number, only?: string[], make = sampleSnapshot) => {
    const s = make(now - minutesAgo * 60_000, c.tenantDomain!.replace('.onmicrosoft.com', '.it'));
    if (only) s.exo.mailboxes = s.exo.mailboxes.filter((m) => only.includes(m.id));
    return s;
  };
  snaps.set('a', sampleFor(find('a'), 95));
  previous.set('a', sampleFor(find('a'), 95, undefined, samplePreviousSnapshot));
  snaps.set('c', sampleFor(find('c'), 60 * 26, ['u1', 'u3', 'u6', 's3', 's2']));
  previous.set('c', sampleFor(find('c'), 60 * 26, ['u1', 'u3', 'u6', 's3', 's2'], samplePreviousSnapshot));
  const reportOf = (id: string): MailboxReport | null => {
    const snap = snaps.get(id);
    if (!snap) return null;
    const prev = previous.get(id);
    return evaluate(snap, { thresholds: clients.find((c) => c.id === id)?.thresholds, history: prev && sampleHistory(snap), accepted: accepted.get(id), previous: prev });
  };
  const listeners = new Set<(p: SyncProgress) => void>();
  const running = new Set<string>();

  // licenze e tenant: gli stessi due clienti già aggiornati; prezzi d'esempio, uguali per tutti
  const tenantSnaps = new Map<string, TenantSnapshot>();
  const tenantPrevious = new Map<string, TenantSnapshot>();
  const sampleTenantFor = (c: Client, minutesAgo: number, make = sampleTenantSnapshot) => make(Date.now() - minutesAgo * 60_000, c.tenantDomain!.replace('.onmicrosoft.com', '.it'));
  tenantSnaps.set('a', sampleTenantFor(find('a'), 80));
  tenantPrevious.set('a', sampleTenantFor(find('a'), 80, samplePreviousTenantSnapshot));
  tenantSnaps.set('c', sampleTenantFor(find('c'), 60 * 30));
  tenantPrevious.set('c', sampleTenantFor(find('c'), 60 * 30, samplePreviousTenantSnapshot));
  // modifiche: «Microsoft» (finto) le mostra dopo 20 secondi, come succede davvero
  const pending = new PendingChanges();
  const done = new Map<string, PendingChange[]>();
  const justDone = (id: string, change: Pick<PendingChange, 'userId' | 'label' | 'action'>) => {
    pending.add(id, { ...change, by: '' });
    done.set(id, [...(done.get(id) ?? []), { ...change, by: '', id: crypto.randomUUID(), at: new Date().toISOString() }]);
  };
  const microsoft = (id: string, s: TenantSnapshot): TenantSnapshot => {
    const seen = (done.get(id) ?? []).filter((c) => Date.now() - Date.parse(c.at) > 20_000);
    return { ...s, graph: seen.reduce((g, c) => applyPending(g, [c]), s.graph) };
  };
  const prices: Record<string, number> = { O365_BUSINESS_PREMIUM: 11.7, EXCHANGEENTERPRISE: 7.5 };
  const tenantOf = (id: string): TenantData | null => {
    const snap = tenantSnaps.get(id);
    if (!snap) return null;
    return evaluateTenantData(snap, {
      prices,
      mailboxes: reportOf(id),
      accepted: accepted.get(id),
      previous: tenantPrevious.get(id),
      inactiveDays: clients.find((c) => c.id === id)?.thresholds?.inactiveDays,
      pending: pending.list(id),
    });
  };
  const tenantListeners = new Set<(p: TenantProgress) => void>();
  const tenantRunning = new Set<string>();

  // accesso partner (GDAP): un account collegato e qualche relazione in stati diversi
  let partner: PartnerStatus = { upn: 'operatore@wintechpartner.onmicrosoft.com', tenantId: '0b7e1f00-0000-4000-8000-00000000c5b0', group: { id: 'g1', name: 'GDAP-Gestione365' }, error: null };
  const allRoles = GDAP_ROLES.map((r) => ({ roleDefinitionId: r.id }));
  const relId = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444-0b7e1f00-0000-4000-8000-00000000c5b0`;
  let rels: RawRelationship[] = [
    { id: relId(1), displayName: 'studioferri-wintech', status: 'active', autoExtendDuration: 'P180D', endDateTime: iso(-60 * 24 * 600), createdDateTime: iso(60 * 24 * 30), customer: { tenantId: clients[0].tenantId, displayName: clients[0].tenantName }, accessDetails: { unifiedRoles: allRoles } },
    { id: relId(2), displayName: 'farmaciacentrale-wintech', status: 'active', autoExtendDuration: 'P180D', endDateTime: iso(-60 * 24 * 700), createdDateTime: iso(60 * 24 * 3), customer: { tenantId: '9d3e7a11-5b2c-4f60-8e4d-2a1b3c4d5e6f', displayName: 'Farmacia Centrale' }, accessDetails: { unifiedRoles: allRoles } },
    { id: relId(3), displayName: 'studiobianchi-wintech', status: 'approvalPending', autoExtendDuration: 'P180D', createdDateTime: iso(60 * 5), customer: null, accessDetails: { unifiedRoles: allRoles } },
    { id: relId(4), displayName: 'wintechadmin', status: 'active', autoExtendDuration: 'PT0S', endDateTime: iso(-60 * 24 * 20), createdDateTime: iso(60 * 24 * 345), customer: { tenantId: '4a5b6c7d-0000-4000-8000-0000000000aa', displayName: 'Notaio Verdi' }, accessDetails: { unifiedRoles: [{ roleDefinitionId: '62e90394-69f5-4237-9190-012177145e10' }] } },
    // fatta a mano in Partner Center, con Amministratore globale: niente invito, scade da sola
    { id: relId(6), displayName: 'prova-partner', status: 'approvalPending', autoExtendDuration: 'P180D', createdDateTime: iso(60 * 24 * 5), customer: null, accessDetails: { unifiedRoles: [...allRoles, { roleDefinitionId: '62e90394-69f5-4237-9190-012177145e10' }] } },
    // la prova di prima con Farmacia Centrale, chiusa: nella pagina è una nota sotto la relazione buona
    { id: relId(5), displayName: 'farmaciacentrale-prova', status: 'terminated', autoExtendDuration: 'PT0S', endDateTime: iso(60 * 24 * 40), createdDateTime: iso(60 * 24 * 400), customer: { tenantId: '9d3e7a11-5b2c-4f60-8e4d-2a1b3c4d5e6f', displayName: 'Farmacia Centrale' }, accessDetails: { unifiedRoles: [{ roleDefinitionId: '62e90394-69f5-4237-9190-012177145e10' }] } },
  ];
  // clienti da portare su GDAP: studi inventati, uno per ogni situazione
  const tid = (n: number) => `${String(n).padStart(8, 'e')}-0000-4000-8000-00000000d0ca`;
  const ME = 'andrea@esempio.it';
  const COLLEAGUES = ['giulia@esempio.it', 'marco@esempio.it'];
  const todoSeed: [name: string, domain: string, owner: string, note: string, status: string | null][] = [
    ['Studio Notarile Alba Marina', 'studioalbamarina.onmicrosoft.com', '', '', null],
    ['Betulla Dott. Ugo', 'notaiobetulla.onmicrosoft.com', ME, '', null],
    ['Cedro e Frassino Notai Associati', 'cedrofrassino.onmicrosoft.com', '', '', null],
    ['Dalia Dott.ssa Irene', 'studiodalia.it', 'configurare', 'Al primo accesso chiede di registrare la 2FA', null],
    ['Edera Dott. Paolo', 'notaioedera.onmicrosoft.com', ME, 'Authenticator sul mio telefono', 'approvalPending'],
    ['Felce Dott.ssa Nora', 'notaiofelce.onmicrosoft.com', COLLEAGUES[0]!, 'SMS al numero che finisce con 42', 'approvalPending'],
    ['Ginepro Dott. Leo', 'notaioginepro.onmicrosoft.com', 'cliente', 'Codice sul telefono dello studio', 'approvalPending'],
    ['Iris - Lavanda Studio Associato', 'irislavanda.onmicrosoft.com', 'collega', '', 'approvalPending'],
    ['Mirto Dott. Dario', 'notaiomirto.onmicrosoft.com', ME, '', 'active'],
    ['Olmo Dott.ssa Teresa', 'studioolmo.it', COLLEAGUES[1]!, '', 'active'],
  ];
  let todo: OnboardingItem[] = todoSeed.map(([name, domain, owner, note], n) => ({ tenantId: tid(n), name, domain, admin: '', owner, note, addedAt: iso(60 * 24), updatedBy: null, updatedAt: null }));
  todoSeed.forEach(([name, domain, , , status], n) => {
    if (status)
      rels.push({ id: relId(50 + n), displayName: `${domain.split('.')[0]}-wintech`, status, autoExtendDuration: 'P180D', endDateTime: status === 'active' ? iso(-60 * 24 * 729) : null, createdDateTime: iso(60 * 20), customer: { tenantId: tid(n), displayName: name }, accessDetails: { unifiedRoles: allRoles } });
  });
  /** Un tenant finto ma stabile per dominio: nell'anteprima nessun dominio esce dal browser. */
  const fakeTenant = (domain: string) => {
    let h = 7;
    for (const ch of domain) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `${h.toString(16).padStart(8, '0')}-0000-4000-8000-0000000000ff`;
  };
  // lo Studio Ferri è già passato a GDAP: nell'intestazione il badge «GDAP»
  clients[0].gdapId ??= relId(1);
  const gdapRows = (): GdapRow[] =>
    rels.map((raw) => {
      const r = toRelationship(raw);
      const c = clients.find((x) => x.gdapId === r.id) ?? clients.find((x) => r.customerTenantId && x.tenantId === r.customerTenantId);
      return { ...r, clientId: c?.id ?? null, clientName: c?.name ?? null, problem: relationshipProblem(r) };
    });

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
      getTextSize: async () => ok(textSize),
      setTextSize: async (f) => {
        textSize = f;
        return ok(f);
      },
    },
    clients: {
      list: async () => (await wait(120), ok(clients.map((c) => ({ ...c })))),
      add: async (name, tenant) => {
        const id = tenant?.trim().toLowerCase();
        const c: Client = { id: crypto.randomUUID(), name, status: 'nuovo', createdAt: new Date().toISOString(), ...(id ? { tenantId: id } : {}) };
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
      renewAll: async () => (await wait(400), ok(clients.map((c) => ({ ...c })))),
      inviteAdmin: async (id, input) => {
        await wait(900);
        const upn = `${input.email.replace('@', '_')}#EXT#@esempio.onmicrosoft.com`;
        const userId = crypto.randomUUID();
        justDone(id, { userId, label: `${input.email} come Amministratore globale`, action: { kind: 'admin', name: input.displayName ?? input.email, upn, guest: true } });
        return ok({ userId, upn, status: 'PendingAcceptance', redeemUrl: 'https://login.microsoftonline.com/redeem?rd=esempio', alreadyAdmin: false });
      },
      createAdmin: async (id, input) => {
        await wait(900);
        adminAccess.delete(id);
        const userId = crypto.randomUUID();
        const upn = `${input.alias}@${input.domain}`;
        justDone(id, { userId, label: `${upn} come Amministratore globale`, action: { kind: 'admin', name: input.displayName, upn, guest: false } });
        return ok({ userId, upn, password: 'Esempio#Password-2026', alreadyAdmin: false });
      },
      adminLogin: async (id) => {
        await wait(900);
        adminAccess.set(id, { upn: `titolare@${find(id).tenantDomain ?? 'cliente.it'}`, expiresAt: iso(-10) });
        return ok(true as const);
      },
      adminAccess: async (id) => ok(adminAccess.get(id) ?? null),
      adminAccessEnd: async (id) => (adminAccess.delete(id), ok(true as const)),
      setThresholds: async (id, values) => {
        const c = find(id);
        try {
          c.thresholds = values ? resolveThresholds(values) : undefined;
        } catch (e) {
          return { ok: false, error: (e as Error).message };
        }
        return ok({ ...c });
      },
    },
    issues: {
      accept: async (clientId, key, fp, note) => {
        await wait(150);
        const text = note.trim();
        if (!text || text.length > NOTE_MAX) return { ok: false, error: `La nota è obbligatoria, al massimo ${NOTE_MAX} caratteri` };
        const map = accepted.get(clientId) ?? new Map<string, Acceptance>();
        accepted.set(clientId, map.set(key, { fp, note: text, at: new Date().toISOString() }));
        return ok(true as const);
      },
      unaccept: async (clientId, key) => (await wait(150), accepted.get(clientId)?.delete(key), ok(true as const)),
    },
    portals: {
      list: async (id) => ok(portals(find(id))),
      open: async () => ok(true as const),
      openUrl: async () => ok(true as const),
    },
    console: mockConsole(),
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
          if (r && clients.some((c) => c.id === id)) out[id] = { ...r.summary, takenAt: r.takenAt, changes: r.changes?.items.filter((c) => c.sev === 'warn').length ?? 0 };
        }
        return ok(out);
      },
      exportCsv: async () => (await wait(300), ok('~/Downloads/esempio — caselle.csv')),
      exportPdf: async () => (await wait(900), ok('~/Downloads/esempio — report caselle.pdf')),
    },
    tenant: {
      exportPdf: async (_id, report) => (await wait(900), ok(`~/Downloads/esempio — report ${report}.pdf`)),
      get: async (id) => (await wait(150), ok(tenantOf(id))),
      sync: async (id, quick) => {
        const c = find(id);
        if (c.status !== 'collegato') return { ok: false, error: 'Cliente non ancora collegato' };
        if (quick) await wait(1500);
        else tenantRunning.add(id);
        for (const [phase, ms] of [['token', 500], ['lettura', 1800], ['dns', 1000], ['salvataggio', 300]] as const) {
          if (quick) break;
          if (!tenantRunning.has(id)) return { ok: false, error: 'Aggiornamento annullato' };
          tenantListeners.forEach((l) => l({ clientId: id, phase }));
          await wait(ms);
        }
        if (!quick && !tenantRunning.delete(id)) return { ok: false, error: 'Aggiornamento annullato' };
        const snap = microsoft(id, sampleTenantFor(c, 0));
        pending.settle(id, snap.graph);
        tenantSnaps.set(id, { ...snap, durationMs: 3600 });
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
      setLicenses: async (id, change) => {
        await wait(700);
        justDone(id, { userId: change.userId, label: `licenze di ${change.upn ?? change.userId}`, action: { kind: 'licenses', add: change.add, remove: change.remove } });
        return ok(true as const);
      },
      createUser: async (id, input) => {
        await wait(1200);
        const userId = crypto.randomUUID();
        const upn = `${input.alias}@${input.domain}`;
        justDone(id, { userId, label: `utente nuovo ${upn}`, action: { kind: 'user', name: input.displayName, upn, skuIds: input.skuIds } });
        return ok({ userId, upn, password: 'Prova-7xK#mQ2vR9tLp4Wz', licenseError: null });
      },
      createShared: async (_id, input) => (await wait(1500), ok({ address: `${input.alias}@${input.domain}`, granted: input.members, failed: [], signInBlocked: true })),
      removeUser: async (id, input) => {
        await wait(1500);
        const gone = input.mode === 'cancella';
        justDone(id, { userId: input.userId, label: gone ? `${input.upn} cancellato` : `casella di ${input.upn} condivisa`, action: gone ? { kind: 'deleted' } : { kind: 'shared', keepLicenses: false } });
        return ok({ mode: input.mode, licensesRemoved: gone ? 0 : 1, keptBecause: null });
      },
    },
    partner: {
      status: async () => (await wait(), ok({ ...partner })),
      connect: async () => {
        await wait(900);
        partner = { upn: 'operatore@wintechpartner.onmicrosoft.com', tenantId: '0b7e1f00-0000-4000-8000-00000000c5b0', group: { id: 'g1', name: 'GDAP-Gestione365' }, error: null };
        return ok({ ...partner });
      },
      myAccount: async () => ok({ upn: 'andrea@wintechpartner.onmicrosoft.com', ok: true, problem: null }),
      setMyAccount: async (upn) => (await wait(400), ok({ upn, ok: !!upn && upn.endsWith('@wintechpartner.onmicrosoft.com'), problem: upn && !upn.endsWith('@wintechpartner.onmicrosoft.com') ? 'non è nel gruppo GDAP-Gestione365' : null })),
      members: async () => {
        await wait(400);
        return ok([
          { id: 'm1', name: 'Account di servizio Gestione 365', upn: 'gestione365@wintechpartner.onmicrosoft.com', enabled: true, guest: false, group: false },
          { id: 'm2', name: 'Andrea (partner)', upn: 'andrea@wintechpartner.onmicrosoft.com', enabled: true, guest: false, group: false },
          { id: 'm3', name: 'Mario Ospite', upn: 'mario_wintech.it#EXT#@wintechpartner.onmicrosoft.com', enabled: true, guest: true, group: false },
        ]);
      },
      disconnect: async () => {
        partner = { upn: null, tenantId: null, group: null, error: null };
        return ok({ ...partner });
      },
      relationships: async () => {
        await wait(600);
        if (!partner.upn) return { ok: false, error: 'Collega prima l’account partner: Impostazioni › Accesso partner (GDAP)' };
        const rows = gdapRows();
        const fresh = new Set(rows.filter((r) => r.phase === 'attiva' && !r.clientId && r.customerTenantId && !r.missingAppRoles.length).map((r) => r.customerTenantId));
        return ok({ rows, newClients: fresh.size, readAt: new Date().toISOString() });
      },
      request: async ({ name, clientId: cid, tenantId }) => {
        await wait(900);
        let c = cid ? clients.find((x) => x.id === cid) : tenantId ? clients.find((x) => x.tenantId === tenantId) : undefined;
        if (!c) {
          c = { id: crypto.randomUUID(), name, status: 'nuovo', createdAt: new Date().toISOString(), ...(tenantId ? { tenantId } : {}) };
          clients = [...clients, c];
        }
        const raw: RawRelationship = { id: relId(rels.length + 1), displayName: relationshipName(c.name, rels.map((r) => r.displayName)), status: 'approvalPending', autoExtendDuration: 'P180D', createdDateTime: new Date().toISOString(), customer: tenantId ? { tenantId, displayName: name } : null, accessDetails: { unifiedRoles: allRoles } };
        rels = [raw, ...rels];
        c.gdapId = raw.id;
        const rel = toRelationship(raw);
        return ok({ relationship: rel, client: { ...c }, text: inviteText(rel, rel.inviteUrl!) });
      },
      link: async (id) => {
        await wait(1200);
        const r = toRelationship(rels.find((x) => x.id === id)!);
        if (r.phase !== 'attiva') return { ok: false, error: `La relazione «${r.name}» non è ancora attiva` };
        if (r.missingAppRoles.length) return { ok: false, error: relationshipProblem(r)! };
        let c = clients.find((x) => x.gdapId === id) ?? clients.find((x) => x.tenantId === r.customerTenantId);
        if (!c) {
          c = { id: crypto.randomUUID(), name: r.customerName ?? r.name, status: 'nuovo', createdAt: new Date().toISOString() };
          clients = [...clients, c];
        }
        Object.assign(c, { gdapId: id, tenantId: r.customerTenantId, tenantName: r.customerName, tenantDomain: `${r.name.replace('-wintech', '')}.onmicrosoft.com`, upn: partner.upn, status: 'collegato', loggedAt: new Date().toISOString(), lastError: undefined });
        return ok({ ...c });
      },
    },
    onboarding: {
      list: async () => (await wait(150), ok({ items: todo.map((t) => ({ ...t })), me: ME, people: [ME, ...COLLEAGUES] })),
      check: async (text) => {
        await wait(900);
        const { entries, skipped } = parseClientList(text);
        if (!entries.length) return { ok: false, error: 'Nessun cliente trovato: serve una riga per cliente, «nome;dominio»' };
        const known = new Map([...todo.map((t) => [t.domain, t.tenantId] as const), ...clients.flatMap((c) => (c.tenantDomain && c.tenantId ? [[c.tenantDomain, c.tenantId] as const] : []))]);
        const tenants = new Map(entries.map((e) => [e.domain, e.domain.startsWith('sbagliato') ? null : (known.get(e.domain) ?? fakeTenant(e.domain))]));
        const linked = new Map(clients.flatMap((c) => (c.gdapId && c.tenantId && c.status === 'collegato' ? [[c.tenantId, c.name] as const] : [])));
        return ok({ rows: buildCandidates(entries, { tenants, linked, listed: new Set(todo.map((t) => t.tenantId)) }), skipped });
      },
      import: async (rows) => {
        await wait(400);
        const fresh = rows.filter((r) => !todo.some((t) => t.tenantId === r.tenantId));
        todo = [...todo, ...fresh.map((r) => ({ ...r, admin: '', owner: '', note: '', addedAt: new Date().toISOString(), updatedBy: null, updatedAt: null }))];
        return ok(fresh.length);
      },
      update: async (id, patch) => {
        await wait(150);
        todo = todo.map((t) => (t.tenantId === id ? { ...t, ...patch } : t));
        return ok(todo.find((t) => t.tenantId === id)!);
      },
      remove: async (id) => ((todo = todo.filter((t) => t.tenantId !== id)), ok(true as const)),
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
      // la console finta non si chiude mai da sola
      onConsoleClosed: () => () => {},
      onRemote: () => () => {},
    },
  };
}

// App Mac: l'IPC di Electron. Portale web: il server (portal-api.ts). Anteprima nel browser: dati finti.
export const api: Api = window.api ?? (isPortal ? createPortalApi() : createMockApi());
export const isMock = !window.api && !isPortal;

/** Console finta per l'anteprima nel browser: niente PowerShell, risposte di esempio. */
function mockConsole(): Api['console'] {
  const state = new Map<string, { on: boolean; editUntil: number }>();
  const log = new Map<string, ConsoleLogEntry[]>();
  const READ = /^(Get|Test|Search|Find|Measure|Select|Where|Sort|Format|Group|Compare|Resolve|ConvertTo|ConvertFrom|ForEach|Out|Write)-/i;
  const st = (id: string): ConsoleStatus => {
    const s = state.get(id) ?? { on: false, editUntil: 0 };
    const edit = s.editUntil > Date.now();
    return { state: s.on ? 'ready' : 'off', mode: edit ? 'edit' : 'read', editUntil: edit ? new Date(s.editUntil).toISOString() : null };
  };
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const width = (w?: number) => Math.min(400, Math.max(60, Math.round(w ?? 160)));
  // testo impaginato come farebbe Out-String -Width: colonne che stanno nella larghezza data
  const mockText = (w: number) => {
    const head = ['DisplayName', 'PrimarySmtpAddress', 'RecipientTypeDetails', 'ArchiveStatus'];
    const rows = [['Anna Rossi', 'anna.rossi@studioesempio.it', 'UserMailbox', 'Active'], ['Segreteria', 'segreteria@studioesempio.it', 'SharedMailbox', 'None']];
    const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
    const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join(' ').slice(0, w).trimEnd();
    return [line(head), line(widths.map((n) => '-'.repeat(n))), ...rows.map(line)].join('\n');
  };
  const ok = <T,>(data: T): Result<T> => ({ ok: true, data });
  return {
    status: async (id) => ok(st(id)),
    start: async (id) => {
      await pause(900);
      state.set(id, { on: true, editUntil: state.get(id)?.editUntil ?? 0 });
      return ok(st(id));
    },
    setMode: async (id, mode) => {
      const s = state.get(id) ?? { on: false, editUntil: 0 };
      state.set(id, { ...s, editUntil: mode === 'edit' ? Date.now() + 600_000 : 0 });
      return ok(st(id));
    },
    stop: async (id) => {
      state.set(id, { on: false, editUntil: state.get(id)?.editUntil ?? 0 });
      return ok(st(id));
    },
    log: async (id) => ok(log.get(id) ?? []),
    run: async (id, text, opts) => {
      await pause(400);
      const names = [...text.matchAll(/\b([A-Za-z]+-[A-Za-z0-9]+)\b/g)].map((m) => m[1]);
      const writes = [...new Set(names.filter((n) => !READ.test(n)))];
      if (/Disconnect-ExchangeOnline|Connect-ExchangeOnline/i.test(text)) return ok({ kind: 'blocked', commands: ['Disconnect-ExchangeOnline'] });
      if (writes.length && st(id).mode === 'read') return ok({ kind: 'readonly', writes });
      if (writes.length && !opts?.confirmed) return ok({ kind: 'confirm', writes });
      const people = ['Anna Rossi', 'Bruno Verdi', 'Segreteria', 'Amministrazione', 'Carla Neri', 'Davide Conti', 'Protocollo', 'Elena Galli'];
      const wide = width(opts?.width);
      let output = '';
      let table: ConsoleTable | null = null;
      if (writes.length) output = '';
      else if (/Format-(Table|List)|Out-String/i.test(text)) output = mockText(wide);
      else if (/-Identity/i.test(text))
        table = {
          columns: ['DisplayName', 'Alias', 'ProhibitSendQuota'],
          rows: [['Anna Rossi', 'anna.rossi', '49.5 GB (53,150,220,032 bytes)']],
          total: 1,
          props: [
            ['DisplayName', 'Anna Rossi'],
            ['PrimarySmtpAddress', 'anna.rossi@studioesempio.it'],
            ['RecipientTypeDetails', 'UserMailbox'],
            ['ArchiveStatus', 'Active'],
            ['RetentionPolicy', 'Default MRM Policy'],
            ['ForwardingSmtpAddress', ''],
            ['EmailAddresses', 'SMTP:anna.rossi@studioesempio.it, smtp:anna@studioesempio.onmicrosoft.com, SPO:SPO_8f3c2a1e-77b4-4d0a-9a51-2b1f0c9e6d10@SPO_5e0d1c2b-3a4f-4e6d-8c7b-9a0f1e2d3c4b'],
            ['ProhibitSendQuota', '49.5 GB (53,150,220,032 bytes)'],
            ['LitigationHoldEnabled', 'False'],
          ],
        };
      else
        table = {
          columns: ['DisplayName', 'Alias', 'ProhibitSendQuota'],
          rows: people.map((p) => [p, p.toLowerCase().replace(/ /g, '.'), p === 'Segreteria' ? '50 GB (53,687,091,200 bytes)' : '49.5 GB (53,150,220,032 bytes)']),
          total: people.length,
          props: null,
        };
      const entry: ConsoleLogEntry = { at: new Date().toISOString(), mode: st(id).mode, command: text, ok: true, summary: table ? `${table.total} oggetti` : (output.split('\n')[0] ?? ''), action: opts?.action ?? null, writes };
      log.set(id, [entry, ...(log.get(id) ?? [])]);
      return ok({ kind: 'done', ok: true, output, table, errors: [], warnings: /Get-Mailbox/i.test(text) && table && table.total > 1 ? ['Per impostazione predefinita vengono restituiti solo i primi 1000 elementi.'] : [], truncated: false, ms: 380, writes });
    },
  };
}
