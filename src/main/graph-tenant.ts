// Raccolta Graph per Licenze e Tenant. Ogni parte fallisce da sola: finisce in `errors` con il nome
// del campo, e le regole (src/core/tenant.ts) la mostrano come «non letto» con il motivo.
import type { RawAdmin, RawApp, RawCaPolicy, RawCredential, RawMfaUser, RawStorage, TenantGraphRaw } from '@core/raw';
import { GraphError, graphAll, graphBatch, graphCsv, graphGet, listSkus, listUsers, mailboxUsage, namesConcealed } from './graph';

const GLOBAL_ADMIN = '62e90394-69f5-4237-9190-012177145e10'; // roleTemplateId, uguale in ogni tenant
/** Tenant proprietari delle app di Microsoft: non sono «terze parti». */
const MICROSOFT_TENANTS: Record<string, true> = { 'f8cdef31-a31e-4b4a-93e4-5f571e91255a': true, '72f988bf-86f1-41af-91ab-2d7cd011db47': true };
/** Metodi che non sono un secondo fattore. */
const WEAK_METHODS: Record<string, true> = { password: true, email: true };

const bytes = (s: string | undefined) => (s && Number.isFinite(Number(s)) ? Number(s) : 0);

function storageRows(rows: Record<string, string>[], ownerColumns: string[]): RawStorage[] {
  return rows
    .filter((x) => x['Is Deleted'] !== 'True')
    .map((x) => ({
      owner: ownerColumns.map((c) => x[c]).find(Boolean) ?? '—',
      used: bytes(x['Storage Used (Byte)']),
      allocated: bytes(x['Storage Allocated (Byte)']) || null,
      lastActivity: x['Last Activity Date'] || null,
    }));
}

export async function collectTenantGraph(token: string, signal?: AbortSignal): Promise<TenantGraphRaw> {
  const errors: TenantGraphRaw['errors'] = [];
  const attempt = async <T>(part: keyof TenantGraphRaw, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (e) {
      const denied = e instanceof GraphError && e.status === 403;
      errors.push({ part, message: denied ? `${(e as Error).message} — accesso negato: manca un permesso dell’app (ripeti il consenso amministratore) o un ruolo all’account.` : (e as Error).message });
      return null;
    }
  };

  const usersP = attempt('users', () => listUsers(token, signal));

  // signInActivity va chiesto a parte: senza Entra ID P1 Graph rifiuta l'intera richiesta.
  const signInsP = (async (): Promise<Map<string, string | null> | null> => {
    type S = { id: string; signInActivity?: { lastSuccessfulSignInDateTime?: string | null; lastSignInDateTime?: string | null } };
    try {
      const list = await graphAll<S>(token, '/users?$select=id,signInActivity&$top=120', signal);
      return new Map(list.map((u) => [u.id, u.signInActivity?.lastSuccessfulSignInDateTime ?? u.signInActivity?.lastSignInDateTime ?? null]));
    } catch (e) {
      // «tenant doesn't have premium license» è la risposta attesa senza P1: non è un errore da mostrare
      if (!(e instanceof GraphError && /premium|B2C/i.test(e.message))) errors.push({ part: 'signIns', message: (e as Error).message });
      return null;
    }
  })();

  const usageP = attempt('usage', () => mailboxUsage(token, signal));

  const mfaP = attempt('mfa', async (): Promise<RawMfaUser[]> => {
    type R = { id: string; userPrincipalName: string; isMfaRegistered: boolean; methodsRegistered: string[] };
    try {
      const list = await graphAll<R>(token, '/reports/authenticationMethods/userRegistrationDetails?$top=999', signal);
      return list.map((r) => ({ id: r.id, upn: r.userPrincipalName, registered: r.isMfaRegistered, methods: r.methodsRegistered ?? [] }));
    } catch (e) {
      // Ripiego: i metodi di ogni utente attivo, 20 per richiesta.
      const users = (await usersP)?.filter((u) => u.enabled && !u.guest);
      if (!users || signal?.aborted) throw e;
      type M = { value: { '@odata.type': string }[] };
      const res = await graphBatch<M>(token, users.map((u) => `/users/${u.id}/authentication/methods`), signal);
      return users.map((u, i) => {
        const r = res[i];
        if (r instanceof GraphError) throw r;
        const methods = r.value.map((m) => m['@odata.type'].replace('#microsoft.graph.', '').replace(/AuthenticationMethod$/, ''));
        return { id: u.id, upn: u.upn, registered: methods.some((m) => !WEAK_METHODS[m]), methods };
      });
    }
  });

  const [org, users, signIns, skus, subscriptions, usage, reportSetting, domains, securityDefaults, caPolicies, admins, mfa, secureScores, oneDrive, sites, apps, credentials, health] = await Promise.all([
    attempt('org', async () => {
      type O = { displayName: string; onPremisesSyncEnabled: boolean | null; onPremisesLastSyncDateTime: string | null };
      const [o] = (await graphGet<{ value: O[] }>(token, '/organization?$select=displayName,onPremisesSyncEnabled,onPremisesLastSyncDateTime', signal)).value;
      return { name: o.displayName, dirSync: o.onPremisesSyncEnabled === true, lastDirSync: o.onPremisesLastSyncDateTime };
    }),
    usersP,
    signInsP,
    attempt('skus', () => listSkus(token, signal)),
    attempt('subscriptions', async () => {
      type S = { id: string; skuId: string; skuPartNumber: string; totalLicenses: number; status: string; isTrial: boolean; createdDateTime: string | null; nextLifecycleDateTime: string | null };
      const list = await graphAll<S>(token, '/directory/subscriptions', signal);
      return list.map((s) => ({ id: s.id, skuId: s.skuId, part: s.skuPartNumber, total: s.totalLicenses ?? 0, status: s.status, trial: s.isTrial === true, created: s.createdDateTime, next: s.nextLifecycleDateTime }));
    }),
    usageP,
    // il «non letto» di questa impostazione si mostra solo se nemmeno il report aiuta: vedi sotto
    graphGet<{ displayConcealedNames: boolean }>(token, '/admin/reportSettings', signal).then(
      (r) => r.displayConcealedNames,
      (e: Error) => e,
    ),
    attempt('domains', async () => {
      type D = { id: string; isVerified: boolean; isDefault: boolean; isInitial: boolean; supportedServices: string[] };
      const list = await graphAll<D>(token, '/domains', signal);
      return list.map((d) => ({ name: d.id, verified: d.isVerified, isDefault: d.isDefault, isInitial: d.isInitial, email: (d.supportedServices ?? []).includes('Email') }));
    }),
    attempt('securityDefaults', async () => (await graphGet<{ isEnabled: boolean }>(token, '/policies/identitySecurityDefaultsEnforcementPolicy', signal)).isEnabled),
    attempt('caPolicies', async () => {
      type P = {
        id: string;
        displayName: string;
        state: RawCaPolicy['state'];
        conditions: {
          users?: { includeUsers?: string[]; includeRoles?: string[]; excludeUsers?: string[]; excludeGroups?: string[]; excludeRoles?: string[] } | null;
          applications?: { includeApplications?: string[] } | null;
          clientAppTypes?: string[];
        };
        grantControls?: { builtInControls?: string[]; authenticationStrength?: { displayName?: string } | null } | null;
      };
      const list = await graphAll<P>(token, '/identity/conditionalAccess/policies', signal);
      return list.map((p): RawCaPolicy => {
        const u = p.conditions.users;
        return {
          id: p.id,
          name: p.displayName,
          state: p.state,
          allUsers: (u?.includeUsers ?? []).includes('All'),
          includeRoles: u?.includeRoles ?? [],
          exclusions: (u?.excludeUsers?.length ?? 0) + (u?.excludeGroups?.length ?? 0) + (u?.excludeRoles?.length ?? 0),
          allApps: (p.conditions.applications?.includeApplications ?? []).includes('All'),
          clientAppTypes: p.conditions.clientAppTypes ?? [],
          controls: p.grantControls?.builtInControls ?? [],
          authStrength: p.grantControls?.authenticationStrength?.displayName ?? null,
        };
      });
    }),
    attempt('admins', async (): Promise<RawAdmin[]> => {
      // Il ruolo può essere assegnato anche a un gruppo (assegnabile ai ruoli): i suoi membri sono Global Admin
      // a tutti gli effetti e vanno contati e controllati come gli altri.
      type M = { '@odata.type': string; id: string; userPrincipalName?: string; displayName: string | null; accountEnabled?: boolean | null; onPremisesSyncEnabled?: boolean | null; userType?: string | null };
      const fields = 'id,userPrincipalName,displayName,accountEnabled,onPremisesSyncEnabled,userType';
      const toAdmin = (m: M, viaGroup?: string): RawAdmin => ({
        id: m.id,
        upn: m.userPrincipalName ?? m.id,
        name: m.displayName ?? m.userPrincipalName ?? m.id,
        enabled: m.accountEnabled !== false,
        synced: m.onPremisesSyncEnabled === true,
        guest: m.userType === 'Guest' || /#EXT#/i.test(m.userPrincipalName ?? ''),
        ...(viaGroup ? { viaGroup } : {}),
      });
      const members = await graphAll<M>(token, `/directoryRoles(roleTemplateId='${GLOBAL_ADMIN}')/members`, signal);
      const out = new Map<string, RawAdmin>();
      for (const m of members) if (m['@odata.type'] === '#microsoft.graph.user') out.set(m.id, toAdmin(m));
      for (const g of members.filter((m) => m['@odata.type'] === '#microsoft.graph.group')) {
        const users = await graphAll<M>(token, `/groups/${g.id}/transitiveMembers/microsoft.graph.user?$select=${fields}`, signal);
        for (const u of users) if (!out.has(u.id)) out.set(u.id, toAdmin(u, g.displayName ?? g.id));
      }
      // i dettagli degli utenti diretti (userType, accountEnabled) non arrivano dall'elenco dei membri del ruolo
      const direct = [...out.values()].filter((a) => !a.viaGroup);
      // facoltativo: se non riesce restano i dati base (l'ospite si riconosce comunque da #EXT# nell'UPN)
      if (direct.length) {
        try {
          const res = await graphBatch<M>(token, direct.map((a) => `/users/${a.id}?$select=${fields}`), signal);
          res.forEach((r, i) => {
            if (!(r instanceof GraphError)) out.set(direct[i].id, toAdmin(r));
          });
        } catch {
          /* dati base */
        }
      }
      return [...out.values()];
    }),
    mfaP,
    attempt('secureScores', async () => {
      type S = { createdDateTime: string; currentScore: number; maxScore: number };
      const page = await graphGet<{ value: S[] }>(token, '/security/secureScores?$top=30', signal);
      return page.value.map((s) => ({ date: s.createdDateTime, current: s.currentScore, max: s.maxScore })).sort((a, b) => b.date.localeCompare(a.date));
    }),
    attempt('oneDrive', async () => storageRows(await graphCsv(token, "/reports/getOneDriveUsageAccountDetail(period='D7')", signal), ['Owner Principal Name', 'Owner Display Name'])),
    attempt('sites', async () => storageRows(await graphCsv(token, "/reports/getSharePointSiteUsageDetail(period='D7')", signal), ['Site URL', 'Owner Display Name', 'Site Id'])),
    attempt('apps', async (): Promise<RawApp[]> => {
      type G = { clientId: string; consentType: string; principalId: string | null; scope: string | null };
      type SP = { id: string; appId: string; displayName: string | null; appOwnerOrganizationId: string | null; verifiedPublisher?: { displayName?: string | null } | null };
      const grants = await graphAll<G>(token, '/oauth2PermissionGrants?$top=999', signal);
      if (!grants.length) return [];
      const sps = new Map((await graphAll<SP>(token, '/servicePrincipals?$select=id,appId,displayName,appOwnerOrganizationId,verifiedPublisher&$top=999', signal)).map((s) => [s.id, s]));
      const byApp = new Map<string, { sp: SP; admin: Set<string>; user: Set<string>; users: Set<string> }>();
      for (const g of grants) {
        const sp = sps.get(g.clientId);
        if (!sp || (sp.appOwnerOrganizationId && MICROSOFT_TENANTS[sp.appOwnerOrganizationId])) continue;
        const a = byApp.get(sp.id) ?? { sp, admin: new Set<string>(), user: new Set<string>(), users: new Set<string>() };
        byApp.set(sp.id, a);
        const scopes = (g.scope ?? '').split(/\s+/).filter(Boolean);
        if (g.consentType === 'AllPrincipals') for (const s of scopes) a.admin.add(s);
        else {
          for (const s of scopes) a.user.add(s);
          if (g.principalId) a.users.add(g.principalId);
        }
      }
      return [...byApp.values()].map(({ sp, admin, user, users }) => ({
        appId: sp.appId,
        name: sp.displayName ?? sp.appId,
        publisher: sp.verifiedPublisher?.displayName ?? null,
        verified: !!sp.verifiedPublisher?.displayName,
        adminScopes: [...admin].sort(),
        userScopes: [...user].sort(),
        users: users.size,
      }));
    }),
    attempt('credentials', async () => {
      type C = { displayName: string | null; endDateTime: string | null };
      type A = { appId: string; displayName: string | null; passwordCredentials: C[] | null; keyCredentials: C[] | null };
      const list = await graphAll<A>(token, '/applications?$select=appId,displayName,passwordCredentials,keyCredentials&$top=999', signal);
      return list.flatMap((a) => {
        const of = (kind: RawCredential['kind'], creds: C[] | null) =>
          (creds ?? []).flatMap((c): RawCredential[] => (c.endDateTime ? [{ appId: a.appId, app: a.displayName ?? a.appId, kind, name: c.displayName, expires: c.endDateTime }] : []));
        return [...of('secret', a.passwordCredentials), ...of('certificate', a.keyCredentials)];
      });
    }),
    attempt('health', async () => {
      type I = { id: string; title: string; service: string; classification: string; status: string; startDateTime: string | null; isResolved: boolean };
      const list = await graphAll<I>(token, '/admin/serviceAnnouncement/issues?$filter=isResolved eq false', signal);
      return list.filter((i) => !i.isResolved).map((i) => ({ id: i.id, title: i.title, service: i.service, classification: i.classification, status: i.status, started: i.startDateTime }));
    }),
  ]);

  const concealed = namesConcealed(reportSetting instanceof Error ? null : reportSetting, usage);
  if (concealed == null && reportSetting instanceof Error) errors.push({ part: 'concealed', message: reportSetting.message });
  if (users && signIns) for (const u of users) u.lastSignIn = signIns.get(u.id) ?? null;

  return { org, users, signIns: !!signIns, skus, subscriptions, usage, concealed, domains, securityDefaults, caPolicies, admins, mfa, secureScores, oneDrive, sites, apps, credentials, health, errors };
}
