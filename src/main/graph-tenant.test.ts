import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectTenantGraph } from './graph-tenant';

type Route = unknown | (() => Response);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const denied = (message = 'Forbidden') => () => json({ error: { message } }, 403);

/** Graph finto: la prima chiave contenuta nell'URL decide la risposta; il resto è 403. */
function stubGraph(routes: Record<string, Route>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = decodeURIComponent(String(input));
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k));
    const route = key ? routes[key] : denied();
    if (typeof route === 'function') return route(init) as Response;
    return typeof route === 'string' ? new Response(route) : json(route);
  });
  return calls;
}

const list = (...value: unknown[]) => ({ value });
const USERS = list(
  { id: 'u1', userPrincipalName: 'anna@x.it', displayName: 'Anna', accountEnabled: true, userType: 'Member', createdDateTime: '2024-01-01T00:00:00Z', onPremisesSyncEnabled: null, assignedLicenses: [{ skuId: 's1', disabledPlans: [] }], licenseAssignmentStates: [{ skuId: 's1', state: 'Active', error: 'None', assignedByGroup: null }, { skuId: 's2', state: 'Error', error: 'CountViolation', assignedByGroup: 'g1' }] },
  { id: 'u2', userPrincipalName: 'bruno@x.it', displayName: null, accountEnabled: true, userType: 'Member', createdDateTime: null, onPremisesSyncEnabled: true, assignedLicenses: null, licenseAssignmentStates: null },
  { id: 'u3', userPrincipalName: 'ex@x.it', displayName: 'Ex', accountEnabled: false, userType: 'Member', createdDateTime: null, onPremisesSyncEnabled: null, assignedLicenses: [], licenseAssignmentStates: [] },
  { id: 'g1', userPrincipalName: 'ospite_y.it#EXT#@x.onmicrosoft.com', displayName: 'Ospite', accountEnabled: true, userType: 'Guest', createdDateTime: null, onPremisesSyncEnabled: null, assignedLicenses: [], licenseAssignmentStates: [] },
);

afterEach(() => vi.unstubAllGlobals());

describe('collectTenantGraph', () => {
  it('con tutto negato non lancia: ogni parte è null e dice perché', async () => {
    stubGraph({});
    const g = await collectTenantGraph('t');
    expect(g).toMatchObject({ org: null, users: null, signIns: false, skus: null, domains: null, caPolicies: null, admins: null, mfa: null, apps: null, health: null, concealed: null });
    expect(g.errors.map((e) => e.part).sort()).toEqual(
      ['admins', 'apps', 'caPolicies', 'concealed', 'credentials', 'domains', 'health', 'mfa', 'oneDrive', 'org', 'secureScores', 'securityDefaults', 'signIns', 'sites', 'skus', 'subscriptions', 'usage', 'users'].sort(),
    );
    expect(g.errors.find((e) => e.part === 'health')!.message).toContain('ripeti il consenso amministratore');
  });

  it('tenant senza Entra ID P1: niente ultimo accesso (senza errore) e MFA letta utente per utente', async () => {
    const calls = stubGraph({
      '/users?$select=id,signInActivity': denied("Neither tenant is B2C or tenant doesn't have premium license"),
      '/users?$select=id,userPrincipalName': USERS,
      '/reports/authenticationMethods/userRegistrationDetails': denied('Tenant is not licensed for this feature'),
      '/$batch': (init: RequestInit) => {
        const body: { requests: { id: string; url: string }[] } = JSON.parse(String(init.body));
        return json({
          responses: body.requests.map((r) => ({
            id: r.id,
            status: 200,
            body: list(
              { '@odata.type': '#microsoft.graph.passwordAuthenticationMethod' },
              ...(r.url.includes('/u1/') ? [{ '@odata.type': '#microsoft.graph.microsoftAuthenticatorAuthenticationMethod' }] : [{ '@odata.type': '#microsoft.graph.emailAuthenticationMethod' }]),
            ),
          })),
        });
      },
    });
    const g = await collectTenantGraph('t');
    expect(g.signIns).toBe(false);
    expect(g.errors.map((e) => e.part)).not.toContain('signIns');
    expect(g.errors.map((e) => e.part)).not.toContain('mfa');
    // solo gli account attivi e non ospiti; password ed email non sono un secondo fattore
    expect(g.mfa).toEqual([
      { id: 'u1', upn: 'anna@x.it', registered: true, methods: ['password', 'microsoftAuthenticator'] },
      { id: 'u2', upn: 'bruno@x.it', registered: false, methods: ['password', 'email'] },
    ]);
    expect(calls.filter((c) => c.endsWith('/$batch'))).toHaveLength(1);
    expect(g.users![0]).not.toHaveProperty('lastSignIn');
    expect(g.users![0].licenseErrors).toEqual([{ skuId: 's2', error: 'CountViolation', byGroup: true, active: false }]);
    expect(g.users!.map((u) => [u.name, u.enabled, u.guest, u.synced])).toEqual([
      ['Anna', true, false, false],
      ['bruno@x.it', true, false, true],
      ['Ex', false, false, false],
      ['Ospite', true, true, false],
    ]);
  });

  it('traduce le risposte di Graph nei dati grezzi', async () => {
    stubGraph({
      '/organization': list({ displayName: 'X S.r.l.', onPremisesSyncEnabled: true, onPremisesLastSyncDateTime: '2026-12-10T08:00:00Z' }),
      '/users?$select=id,signInActivity': list({ id: 'u1', signInActivity: { lastSuccessfulSignInDateTime: '2026-12-01T00:00:00Z', lastSignInDateTime: '2026-12-09T00:00:00Z' } }, { id: 'u2', signInActivity: { lastSignInDateTime: '2026-11-01T00:00:00Z' } }, { id: 'u3' }),
      '/users?$select=id,userPrincipalName': USERS,
      '/subscribedSkus': list({ skuId: 's1', skuPartNumber: 'SPB', capabilityStatus: 'Warning', consumedUnits: 3, prepaidUnits: { enabled: 0, warning: 5, suspended: 0 }, servicePlans: [{ servicePlanId: 'p1', servicePlanName: 'EXCHANGE_S_STANDARD' }] }),
      '/directory/subscriptions': list({ id: 'sub', skuId: 's1', skuPartNumber: 'SPB', totalLicenses: 5, status: 'Warning', isTrial: false, createdDateTime: null, nextLifecycleDateTime: '2027-01-01T00:00:00Z' }),
      '/reports/getMailboxUsageDetail': 'User Principal Name,Last Activity Date\r\nA1B2C3,2026-12-09\r\n',
      '/reports/getOneDriveUsageAccountDetail': 'Owner Principal Name,Is Deleted,Storage Used (Byte),Storage Allocated (Byte),Last Activity Date\r\nanna@x.it,False,1000,5000,2026-12-09\r\nvia@x.it,True,9,9,\r\n',
      '/reports/getSharePointSiteUsageDetail': 'Site Id,Site URL,Owner Display Name,Is Deleted,Storage Used (Byte),Storage Allocated (Byte),Last Activity Date\r\nid-1,,Pratiche,False,700,,\r\n',
      '/domains': list({ id: 'x.it', isVerified: true, isDefault: true, isInitial: false, supportedServices: ['Email', 'Intune'] }, { id: 'x.onmicrosoft.com', isVerified: true, isDefault: false, isInitial: true, supportedServices: [] }),
      '/policies/identitySecurityDefaultsEnforcementPolicy': { isEnabled: false },
      '/identity/conditionalAccess/policies': list({
        id: 'ca',
        displayName: 'MFA admin',
        state: 'enabled',
        conditions: { users: { includeUsers: [], includeRoles: ['r1'], excludeUsers: ['a'], excludeGroups: ['b', 'c'] }, applications: { includeApplications: ['All'] }, clientAppTypes: ['all'] },
        grantControls: { builtInControls: [], authenticationStrength: { displayName: 'MFA' } },
      }),
      '/directoryRoles': list(
        { '@odata.type': '#microsoft.graph.user', id: 'u1', userPrincipalName: 'anna@x.it', displayName: 'Anna', accountEnabled: true, onPremisesSyncEnabled: null },
        { '@odata.type': '#microsoft.graph.servicePrincipal', id: 'sp' },
        { '@odata.type': '#microsoft.graph.group', id: 'grp', displayName: 'Amministratori' },
      ),
      // i membri del gruppo con il ruolo: uno è già admin diretto, uno è nuovo, uno è un ospite
      '/groups/grp/transitiveMembers': list(
        { id: 'u1', userPrincipalName: 'anna@x.it', displayName: 'Anna', accountEnabled: true, onPremisesSyncEnabled: null, userType: 'Member' },
        { id: 'u2', userPrincipalName: 'bruno@x.it', displayName: null, accountEnabled: true, onPremisesSyncEnabled: true, userType: 'Member' },
        { id: 'g1', userPrincipalName: 'ospite_y.it#EXT#@x.onmicrosoft.com', displayName: 'Ospite', accountEnabled: true, onPremisesSyncEnabled: null, userType: 'Guest' },
      ),
      '/reports/authenticationMethods/userRegistrationDetails': list({ id: 'u1', userPrincipalName: 'anna@x.it', isMfaRegistered: true, methodsRegistered: ['mobilePhone'] }),
      '/security/secureScores': list({ createdDateTime: '2026-12-01T00:00:00Z', currentScore: 10, maxScore: 100 }, { createdDateTime: '2026-12-09T00:00:00Z', currentScore: 20, maxScore: 100 }),
      '/oauth2PermissionGrants': list(
        { clientId: 'sp-ms', consentType: 'AllPrincipals', principalId: null, scope: 'Mail.ReadWrite' },
        { clientId: 'sp-1', consentType: 'AllPrincipals', principalId: null, scope: ' User.Read  Mail.Read ' },
        { clientId: 'sp-1', consentType: 'Principal', principalId: 'u1', scope: 'Files.Read.All' },
        { clientId: 'sp-1', consentType: 'Principal', principalId: 'u2', scope: 'Files.Read.All offline_access' },
        { clientId: 'sp-sparito', consentType: 'Principal', principalId: 'u1', scope: 'Mail.Send' },
      ),
      '/servicePrincipals': list({ id: 'sp-ms', appId: 'a-ms', displayName: 'Office', appOwnerOrganizationId: 'f8cdef31-a31e-4b4a-93e4-5f571e91255a' }, { id: 'sp-1', appId: 'a-1', displayName: 'Backup', appOwnerOrganizationId: 'altro', verifiedPublisher: { displayName: 'Backup S.p.A.' } }),
      '/applications': list({ appId: 'r1', displayName: 'Scanner', passwordCredentials: [{ displayName: 'k', endDateTime: '2027-01-01T00:00:00Z' }, { displayName: 'senza fine', endDateTime: null }], keyCredentials: [{ displayName: null, endDateTime: '2026-06-01T00:00:00Z' }] }),
      '/admin/serviceAnnouncement/issues': list({ id: 'EX1', title: 'Ritardi', service: 'Exchange Online', classification: 'advisory', status: 'serviceDegradation', startDateTime: null, isResolved: false }, { id: 'EX0', title: 'Chiuso', service: 'Exchange Online', classification: 'incident', status: 'serviceRestored', startDateTime: null, isResolved: true }),
    });
    const g = await collectTenantGraph('t');

    // manca solo /admin/reportSettings, ma il report con nomi senza «@» dice già che sono anonimizzati
    expect(g.errors).toEqual([]);
    expect(g.concealed).toBe(true);
    expect(g.org).toEqual({ name: 'X S.r.l.', dirSync: true, lastDirSync: '2026-12-10T08:00:00Z' });
    expect(g.signIns).toBe(true);
    expect(g.users!.map((u) => u.lastSignIn)).toEqual(['2026-12-01T00:00:00Z', '2026-11-01T00:00:00Z', null, null]);
    expect(g.skus).toEqual([{ skuId: 's1', part: 'SPB', enabled: 0, warning: 5, suspended: 0, status: 'Warning', consumed: 3, plans: [{ id: 'p1', name: 'EXCHANGE_S_STANDARD' }] }]);
    expect(g.subscriptions![0]).toMatchObject({ part: 'SPB', total: 5, trial: false, next: '2027-01-01T00:00:00Z' });
    expect(g.domains).toEqual([
      { name: 'x.it', verified: true, isDefault: true, isInitial: false, email: true },
      { name: 'x.onmicrosoft.com', verified: true, isDefault: false, isInitial: true, email: false },
    ]);
    expect(g.securityDefaults).toBe(false);
    expect(g.caPolicies).toEqual([{ id: 'ca', name: 'MFA admin', state: 'enabled', allUsers: false, includeRoles: ['r1'], exclusions: 3, allApps: true, clientAppTypes: ['all'], controls: [], authStrength: 'MFA' }]);
    expect(g.admins).toEqual([
      { id: 'u1', upn: 'anna@x.it', name: 'Anna', enabled: true, synced: false, guest: false },
      { id: 'u2', upn: 'bruno@x.it', name: 'bruno@x.it', enabled: true, synced: true, guest: false, viaGroup: 'Amministratori' },
      { id: 'g1', upn: 'ospite_y.it#EXT#@x.onmicrosoft.com', name: 'Ospite', enabled: true, synced: false, guest: true, viaGroup: 'Amministratori' },
    ]);
    expect(g.mfa).toEqual([{ id: 'u1', upn: 'anna@x.it', registered: true, methods: ['mobilePhone'] }]);
    expect(g.secureScores!.map((s) => s.current)).toEqual([20, 10]);
    expect(g.oneDrive).toEqual([{ owner: 'anna@x.it', used: 1000, allocated: 5000, lastActivity: '2026-12-09' }]);
    expect(g.sites).toEqual([{ owner: 'Pratiche', used: 700, allocated: null, lastActivity: null }]);
    expect(g.apps).toEqual([{ appId: 'a-1', name: 'Backup', publisher: 'Backup S.p.A.', verified: true, adminScopes: ['Mail.Read', 'User.Read'], userScopes: ['Files.Read.All', 'offline_access'], users: 2 }]);
    expect(g.credentials).toEqual([
      { appId: 'r1', app: 'Scanner', kind: 'secret', name: 'k', expires: '2027-01-01T00:00:00Z' },
      { appId: 'r1', app: 'Scanner', kind: 'certificate', name: null, expires: '2026-06-01T00:00:00Z' },
    ]);
    expect(g.health).toEqual([{ id: 'EX1', title: 'Ritardi', service: 'Exchange Online', classification: 'advisory', status: 'serviceDegradation', started: null }]);
  });
});
