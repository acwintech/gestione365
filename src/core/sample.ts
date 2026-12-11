// Tenant di ESEMPIO, inventato: copre i casi delle regole. Usato dai test e dall'anteprima nel browser.
// Le policy ricalcano quelle viste sul primo cliente reale: «Default MRM Policy» (archivio dopo 730 gg)
// e una policy personalizzata (archivio dopo 365 gg), con i collegamenti nelle tre forme di Exchange.
import type { DirUser, DnsRaw, ExoRaw, GraphRaw, MailboxSnapshot, RawMailbox, TenantSnapshot } from './raw';
import type { HistoryPoint } from './trend';
import { LIST_PRICES } from './list-prices';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const day = 86_400_000;

export const SAMPLE_SKUS: NonNullable<GraphRaw['skus']> = [
  {
    skuId: 'sku-std',
    part: 'O365_BUSINESS_PREMIUM',
    enabled: 10,
    consumed: 9,
    plans: [
      { id: 'p-exo1', name: 'EXCHANGE_S_STANDARD' },
      { id: 'p-teams', name: 'TEAMS1' },
    ],
  },
  { skuId: 'sku-exo2', part: 'EXCHANGEENTERPRISE', enabled: 2, consumed: 2, plans: [{ id: 'p-exo2', name: 'EXCHANGE_S_ENTERPRISE' }] },
  { skuId: 'sku-eoa', part: 'EXCHANGEARCHIVE_ADDON', enabled: 1, consumed: 0, plans: [{ id: 'p-eoa', name: 'EXCHANGE_S_ARCHIVE_ADDON' }] },
];

function mbx(p: Partial<RawMailbox> & Pick<RawMailbox, 'id' | 'name' | 'address'>): RawMailbox {
  return {
    upn: p.address,
    type: 'UserMailbox',
    items: 12_000,
    primaryBytes: 8 * GB,
    primaryQuota: 50 * GB,
    recovBytes: 200 * MB,
    recovQuota: 30 * GB,
    archive: false,
    archiveBytes: null,
    archiveItems: null,
    archiveQuota: null,
    autoExpanding: false,
    retentionPolicy: null,
    retentionHold: false,
    elcDisabled: false,
    litigationHold: false,
    forwardingSmtp: null,
    forwarding: null,
    deliverAndForward: false,
    capabilities: null,
    elc: null,
    statsError: null,
    ...p,
  };
}

export function sampleSnapshot(now = Date.now(), domain = 'studioesempio.it'): MailboxSnapshot {
  const ago = (d: number) => new Date(now - d * day).toISOString();
  const a = (local: string) => `${local}@${domain}`;
  const ok = (d: number, n = 120) => ({ lastRun: ago(d), archivedLastRun: n, error: null });

  const exo: ExoRaw = {
    pwsh: '7.7.1',
    module: '3.11.1',
    culture: 'it-IT',
    org: { autoExpandingArchive: false, autoArchivingThreshold: 90 },
    acceptedDomains: [domain, 'studioesempio.onmicrosoft.com'],
    tags: [
      { name: 'Default 2 year move to archive', keys: ['Default 2 year move to archive', 'Default 2 year move to archive', 'g-1', 'CN=Default 2 year move to archive,CN=Retention Policy Tag Container'], type: 'All', action: 'MoveToArchive', days: 730, enabled: true },
      { name: 'Archivia dopo 1 anno', keys: ['Archivia dopo 1 anno', 'Archivia dopo 1 anno', 'g-2', 'CN=Archivia dopo 1 anno'], type: 'All', action: 'MoveToArchive', days: 365, enabled: true },
      { name: 'Personal never move to archive', keys: ['Personal never move to archive', 'Personal never move to archive', 'g-3', ''], type: 'Personal', action: 'MoveToArchive', days: null, enabled: false },
      { name: 'Deleted Items', keys: ['Deleted Items', 'Deleted Items', 'g-4', ''], type: 'DeletedItems', action: 'DeleteAndAllowRecovery', days: 30, enabled: true },
      { name: 'Never Delete', keys: ['Never Delete', 'Never Delete', 'g-5', ''], type: 'Personal', action: 'DeleteAndAllowRecovery', days: null, enabled: false },
    ],
    policies: [
      // collegamenti in forma di percorso, come arrivano via REST
      { name: 'Default MRM Policy', isDefault: true, links: ['studioesempio.onmicrosoft.com/Default 2 year move to archive', 'g-3', 'Deleted Items', 'Never Delete'] },
      { name: 'Retention Policy Standard', isDefault: false, links: ['Archivia dopo 1 anno', 'g-4'] },
      { name: 'Policy con tag rotto', isDefault: false, links: ['Archivia dopo 1 anno', 'tag-che-non-esiste'] },
    ],
    mailboxes: [
      // 1. tutto in regola, policy implicita, archivio che gira
      mbx({ id: 'u1', name: 'Anna Rossi', address: a('anna.rossi'), archive: true, archiveBytes: 12 * GB, archiveItems: 40_000, archiveQuota: 100 * GB, elc: ok(2) }),
      // 2. casella piena senza archivio → critico
      mbx({ id: 'u2', name: 'Bruno Verdi', address: a('bruno.verdi'), primaryBytes: 47 * GB }),
      // 3. 85% con archivio e policy personalizzata
      mbx({ id: 'u3', name: 'Carla Neri', address: a('carla.neri'), primaryBytes: 42.5 * GB, archive: true, archiveBytes: 30 * GB, archiveQuota: 100 * GB, retentionPolicy: 'Retention Policy Standard', elc: ok(1) }),
      // 4. archiviazione ferma da 30 giorni + Retention Hold
      mbx({ id: 'u4', name: 'Dario Galli', address: a('dario.galli'), archive: true, archiveBytes: 5 * GB, archiveQuota: 100 * GB, retentionHold: true, elc: ok(30, 0) }),
      // 5. ElcProcessingDisabled
      mbx({ id: 'u5', name: 'Elena Fabbri', address: a('elena.fabbri'), archive: true, archiveBytes: 2 * GB, archiveQuota: 100 * GB, elcDisabled: true, elc: ok(3) }),
      // 6. inoltro esterno
      mbx({ id: 'u6', name: 'Franco Testa', address: a('franco.testa'), forwardingSmtp: 'smtp:franco.testa@gmail.com', deliverAndForward: true }),
      // 7. account disattivato ma con licenza
      mbx({ id: 'u7', name: 'Giulia Marchi (ex)', address: a('giulia.marchi'), primaryBytes: 3 * GB }),
      // 8. condivisa con archivio ma senza licenza → critico; accesso diretto abilitato
      mbx({ id: 's1', name: 'Segreteria', address: a('segreteria'), type: 'SharedMailbox', primaryBytes: 30 * GB, archive: true, archiveBytes: 8 * GB, archiveQuota: 50 * GB, capabilities: [], elc: ok(4) }),
      // 9. condivisa con Exchange Plan 2: archivio lecito, archivio mai elaborato
      mbx({ id: 's2', name: 'Studio (archivio storico)', address: a('studio'), type: 'SharedMailbox', primaryBytes: 60 * GB, primaryQuota: 100 * GB, archive: true, archiveBytes: 80 * GB, archiveQuota: 100 * GB, capabilities: ['BPOS_S_Enterprise'], elc: { lastRun: null, archivedLastRun: null, error: null } }),
      // 10. archivio quasi pieno senza auto-expanding; ultima elaborazione non leggibile
      mbx({ id: 'u8', name: 'Ivo Bassi', address: a('ivo.bassi'), primaryQuota: 100 * GB, archive: true, archiveBytes: 95 * GB, archiveQuota: 100 * GB, retentionPolicy: 'Policy con tag rotto', elc: { lastRun: null, archivedLastRun: null, error: 'Accesso negato' } }),
      // 11. condivisa piccola, senza licenza: in regola
      mbx({ id: 's3', name: 'Info', address: a('info'), type: 'SharedMailbox', primaryBytes: 1 * GB, capabilities: [] }),
    ],
    warnings: [],
  };

  const lic = (skuId: string) => ({ skuId, disabledPlans: [] });
  const graph: GraphRaw = {
    users: [
      { id: 'u1', upn: a('anna.rossi'), enabled: true, licenses: [lic('sku-std')] },
      { id: 'u2', upn: a('bruno.verdi'), enabled: true, licenses: [lic('sku-std')] },
      { id: 'u3', upn: a('carla.neri'), enabled: true, licenses: [lic('sku-std')] },
      { id: 'u4', upn: a('dario.galli'), enabled: true, licenses: [lic('sku-std')] },
      { id: 'u5', upn: a('elena.fabbri'), enabled: true, licenses: [lic('sku-std')] },
      { id: 'u6', upn: a('franco.testa'), enabled: true, licenses: [lic('sku-std')] },
      { id: 'u7', upn: a('giulia.marchi'), enabled: false, licenses: [lic('sku-std')] },
      { id: 'u8', upn: a('ivo.bassi'), enabled: true, licenses: [lic('sku-exo2')] },
      { id: 's1', upn: a('segreteria'), enabled: true, licenses: [] },
      { id: 's2', upn: a('studio'), enabled: false, licenses: [lic('sku-exo2')] },
      { id: 's3', upn: a('info'), enabled: false, licenses: [] },
    ],
    skus: SAMPLE_SKUS,
    usage: [
      { upn: a('anna.rossi'), lastActivity: ago(0) },
      { upn: a('bruno.verdi'), lastActivity: ago(1) },
      { upn: a('franco.testa'), lastActivity: ago(120) },
    ],
    concealed: false,
    errors: [],
  };

  return { takenAt: ago(0), durationMs: 41_000, exo, graph };
}

/** Crescita inventata delle caselle di esempio, in GB al mese: [principale, archivio]. Chi manca è quasi ferma. */
const SAMPLE_GROWTH: Record<string, [number, number]> = {
  u1: [0.2, 0.5],
  u2: [1.5, 0],
  u3: [3, 1], // 42,5 GB su 50, +3 GB al mese: piena tra 75 giorni
  u6: [0.4, 0],
  u8: [0.3, 0.8],
  s1: [0.5, 0.3],
  s2: [0.2, 2],
};

/**
 * Storico di esempio per uno snapshot: cinque rilevazioni mensili precedenti, coerenti con i valori attuali.
 * La rilevazione dello snapshot stesso non c'è: la aggiunge `evaluate`.
 */
export function sampleHistory(snap: MailboxSnapshot): Map<string, HistoryPoint[]> {
  const at = Date.parse(snap.takenAt);
  const back = (bytes: number | null, perMonth: number, months: number) => (bytes == null ? null : Math.max(0, Math.round(bytes - perMonth * months * GB)));
  return new Map(
    snap.exo.mailboxes.map((m) => {
      const [primary, archive] = SAMPLE_GROWTH[m.id] ?? [0.05, 0.05];
      return [m.id, [5, 4, 3, 2, 1].map((months) => ({ t: new Date(at - months * 30 * day).toISOString(), primary: back(m.primaryBytes, primary, months), archive: back(m.archiveBytes, archive, months) }))];
    }),
  );
}

/** Com'era il tenant di esempio un mese prima: senza l'inoltro di Franco Testa, senza la casella Info, senza Retention Hold. */
export function samplePreviousSnapshot(now = Date.now(), domain = 'studioesempio.it'): MailboxSnapshot {
  const s = sampleSnapshot(now - 30 * day, domain);
  s.exo.mailboxes = s.exo.mailboxes.filter((m) => m.id !== 's3');
  for (const m of s.exo.mailboxes) {
    if (m.id === 'u6') Object.assign(m, { forwardingSmtp: null, deliverAndForward: false });
    if (m.id === 'u4') m.retentionHold = false;
  }
  return s;
}

/**
 * Lo stesso tenant visto dalla sezione Licenze e Tenant: stessi utenti (stessi id delle caselle),
 * con un caso per ogni regola. Due domini: quello principale in regola, uno vecchio con il DNS trascurato.
 */
/** Come sampleTenantSnapshot, ma senza abbonamenti che hanno un prezzo nel listino integrato (per i test «senza prezzi»). */
export function sampleUnlistedTenantSnapshot(now = Date.now()): TenantSnapshot {
  const s = sampleTenantSnapshot(now);
  const rename = (x: { part: string }): void => {
    if (x.part in LIST_PRICES) x.part = `ALTRO_${x.part}`;
  };
  s.graph.skus?.forEach(rename);
  s.graph.subscriptions?.forEach(rename);
  return s;
}

export function sampleTenantSnapshot(now = Date.now(), domain = 'studioesempio.it'): TenantSnapshot {
  const ago = (d: number) => new Date(now - d * day).toISOString();
  const a = (local: string) => `${local}@${domain}`;
  const tenant = domain.split('.')[0]; // studioesempio.it → studioesempio.onmicrosoft.com, studioesempio.sharepoint.com
  const initial = `${tenant}.onmicrosoft.com`;
  const old = `vecchio-${domain}`;
  const lic = (...skuIds: string[]) => skuIds.map((skuId) => ({ skuId, disabledPlans: [] }));
  const user = (id: string, name: string, local: string, signIn: number | null, licenses: DirUser['licenses'], extra: Partial<DirUser> = {}): DirUser => ({
    id,
    name,
    upn: a(local),
    enabled: true,
    guest: false,
    created: ago(900),
    synced: false,
    licenseErrors: [],
    lastSignIn: signIn == null ? null : ago(signIn),
    licenses,
    ...extra,
  });
  const answer = <T>(...records: T[]) => ({ records, error: null });

  const dns: DnsRaw[] = [
    {
      domain,
      mx: answer({ exchange: `${domain.replace(/\./g, '-')}.mail.protection.outlook.com`, priority: 0 }),
      txt: answer('MS=ms12345678', 'v=spf1 include:spf.protection.outlook.com -all'),
      dmarc: answer(`v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}`),
      dkim: {
        selector1: answer(`selector1-${domain.replace(/\./g, '-')}._domainkey.${initial}`),
        selector2: answer(`selector2-${domain.replace(/\./g, '-')}._domainkey.${initial}`),
      },
      spfWalk: { lookups: 3, hosts: ['spf.protection.outlook.com'] },
    },
    {
      domain: old,
      mx: answer({ exchange: 'mx.provider-esterno.example', priority: 10 }),
      txt: answer('v=spf1 include:spf.protection.outlook.com ~all', 'v=spf1 a mx ?all'),
      dmarc: answer('v=DMARC1; p=none'),
      dkim: { selector1: answer<string>(), selector2: answer<string>() },
      spfWalk: null,
    },
  ];

  return {
    takenAt: ago(0),
    durationMs: 9_400,
    graph: {
      org: { name: 'Studio Esempio S.r.l.', dirSync: false, lastDirSync: null },
      users: [
        user('adm', 'Amministratore', 'admin', 0, []),
        user('u1', 'Anna Rossi', 'anna.rossi', 0, lic('sku-std', 'sku-flow')),
        user('u2', 'Bruno Verdi', 'bruno.verdi', 1, lic('sku-std', 'sku-flow')),
        user('u3', 'Carla Neri', 'carla.neri', 2, lic('sku-std')),
        user('u4', 'Dario Galli', 'dario.galli', 6, lic('sku-std', 'sku-visio')),
        // assegnazione da gruppo in errore
        user('u5', 'Elena Fabbri', 'elena.fabbri', 3, lic('sku-std'), { licenseErrors: [{ skuId: 'sku-pbi', error: 'CountViolation', byGroup: true }] }),
        // nessun accesso da 120 giorni
        user('u6', 'Franco Testa', 'franco.testa', 120, lic('sku-std')),
        // disattivato con licenza
        user('u7', 'Giulia Marchi (ex)', 'giulia.marchi', 200, lic('sku-std'), { enabled: false }),
        // due abbonamenti con la casella
        user('u8', 'Ivo Bassi', 'ivo.bassi', 0, lic('sku-exo2', 'sku-std')),
        user('s1', 'Segreteria', 'segreteria', null, []),
        // condivisa con Exchange Plan 2: disattivata, ma la licenza serve alla casella
        user('s2', 'Studio (archivio storico)', 'studio', null, lic('sku-exo2'), { enabled: false }),
        user('s3', 'Info', 'info', null, [], { enabled: false }),
        user('g1', 'Consulente esterno', 'x', 12, lic('sku-pbi'), { upn: `consulente_esterno.example#EXT#@${initial}`, guest: true }),
      ],
      signIns: true,
      skus: [
        { ...SAMPLE_SKUS[0], enabled: 10, consumed: 8, warning: 0, suspended: 0, status: 'Enabled' },
        { ...SAMPLE_SKUS[1], enabled: 2, consumed: 2, warning: 0, suspended: 0, status: 'Enabled' },
        { ...SAMPLE_SKUS[2], enabled: 1, consumed: 0, warning: 0, suspended: 0, status: 'Enabled' },
        { skuId: 'sku-visio', part: 'VISIOCLIENT', enabled: 0, consumed: 1, warning: 1, suspended: 0, status: 'Warning', plans: [{ id: 'p-visio', name: 'VISIO_CLIENT_SUBSCRIPTION' }] },
        { skuId: 'sku-pbi', part: 'POWER_BI_PRO', enabled: 5, consumed: 1, warning: 0, suspended: 0, status: 'Enabled', plans: [{ id: 'p-pbi', name: 'BI_AZURE_P2' }] },
        { skuId: 'sku-flow', part: 'FLOW_FREE', enabled: 10_000, consumed: 2, warning: 0, suspended: 0, status: 'Enabled', plans: [{ id: 'p-flow', name: 'FLOW_P2_VIRAL' }] },
      ],
      subscriptions: [
        { id: 'sub-1', skuId: 'sku-std', part: 'O365_BUSINESS_PREMIUM', total: 10, status: 'Enabled', trial: false, created: ago(700), next: ago(-95) },
        { id: 'sub-2', skuId: 'sku-exo2', part: 'EXCHANGEENTERPRISE', total: 2, status: 'Enabled', trial: false, created: ago(400), next: ago(-21) },
        { id: 'sub-3', skuId: 'sku-eoa', part: 'EXCHANGEARCHIVE_ADDON', total: 1, status: 'Enabled', trial: false, created: ago(400), next: ago(-200) },
        { id: 'sub-4', skuId: 'sku-visio', part: 'VISIOCLIENT', total: 1, status: 'Warning', trial: false, created: ago(380), next: ago(-18) },
        { id: 'sub-5', skuId: 'sku-pbi', part: 'POWER_BI_PRO', total: 5, status: 'Enabled', trial: true, created: ago(18), next: ago(-12) },
      ],
      usage: [
        { upn: a('anna.rossi'), lastActivity: ago(0) },
        { upn: a('bruno.verdi'), lastActivity: ago(1) },
        { upn: a('franco.testa'), lastActivity: ago(120) },
      ],
      concealed: false,
      domains: [
        { name: domain, verified: true, isDefault: true, isInitial: false, email: true },
        { name: old, verified: true, isDefault: false, isInitial: false, email: true },
        { name: initial, verified: true, isDefault: false, isInitial: true, email: true },
      ],
      securityDefaults: false,
      caPolicies: [
        { id: 'ca-1', name: 'MFA per tutti', state: 'enabled', allUsers: true, includeRoles: [], exclusions: 1, allApps: true, clientAppTypes: ['all'], controls: ['mfa'], authStrength: null },
        { id: 'ca-2', name: 'Blocca autenticazione legacy', state: 'enabledForReportingButNotEnforced', allUsers: true, includeRoles: [], exclusions: 0, allApps: true, clientAppTypes: ['exchangeActiveSync', 'other'], controls: ['block'], authStrength: null },
        { id: 'ca-3', name: 'Accesso solo dall’Italia', state: 'disabled', allUsers: true, includeRoles: [], exclusions: 0, allApps: true, clientAppTypes: ['all'], controls: ['block'], authStrength: null },
      ],
      admins: [
        { id: 'adm', upn: a('admin'), name: 'Amministratore', enabled: true, synced: false },
        { id: 'u1', upn: a('anna.rossi'), name: 'Anna Rossi', enabled: true, synced: false },
      ],
      mfa: [
        { id: 'adm', upn: a('admin'), registered: true, methods: ['microsoftAuthenticatorPush', 'fido2SecurityKey'] },
        { id: 'u1', upn: a('anna.rossi'), registered: false, methods: [] },
        { id: 'u2', upn: a('bruno.verdi'), registered: true, methods: ['microsoftAuthenticatorPush'] },
        { id: 'u3', upn: a('carla.neri'), registered: true, methods: ['mobilePhone'] },
        { id: 'u4', upn: a('dario.galli'), registered: false, methods: [] },
        { id: 'u5', upn: a('elena.fabbri'), registered: true, methods: ['softwareOneTimePasscode'] },
        { id: 'u6', upn: a('franco.testa'), registered: false, methods: [] },
        { id: 'u8', upn: a('ivo.bassi'), registered: true, methods: ['microsoftAuthenticatorPush'] },
      ],
      secureScores: [
        { date: ago(1), current: 310, max: 532 },
        { date: ago(15), current: 318, max: 532 },
        { date: ago(31), current: 301, max: 532 },
      ],
      oneDrive: [
        { owner: a('anna.rossi'), used: 412 * GB, allocated: 1024 * GB, lastActivity: ago(0) },
        { owner: a('carla.neri'), used: 948 * GB, allocated: 1024 * GB, lastActivity: ago(2) },
        { owner: a('bruno.verdi'), used: 37 * GB, allocated: 1024 * GB, lastActivity: ago(1) },
        { owner: a('giulia.marchi'), used: 88 * GB, allocated: 1024 * GB, lastActivity: ago(200) },
      ],
      sites: [
        { owner: `https://${tenant}.sharepoint.com/sites/Pratiche`, used: 210 * GB, allocated: 25_600 * GB, lastActivity: ago(0) },
        { owner: `https://${tenant}.sharepoint.com/sites/Amministrazione`, used: 64 * GB, allocated: 25_600 * GB, lastActivity: ago(1) },
        { owner: `https://${tenant}.sharepoint.com`, used: 3 * GB, allocated: 25_600 * GB, lastActivity: ago(40) },
      ],
      apps: [
        { appId: 'app-1', name: 'Backup Cloud Pro', publisher: 'Backup Cloud S.p.A.', verified: true, adminScopes: ['Mail.ReadWrite', 'Files.ReadWrite.All', 'User.Read'], userScopes: [], users: 0 },
        { appId: 'app-2', name: 'PDF Merger Free', publisher: null, verified: false, adminScopes: [], userScopes: ['Mail.Read', 'offline_access'], users: 2 },
        { appId: 'app-3', name: 'Gestionale Studio', publisher: 'Software Legale S.r.l.', verified: true, adminScopes: ['User.Read', 'Calendars.ReadWrite'], userScopes: [], users: 0 },
      ],
      credentials: [
        { appId: 'reg-1', app: 'Scanner — invio posta', kind: 'secret', name: 'scanner-2025', expires: ago(-12) },
        { appId: 'reg-2', app: 'Vecchio connettore CRM', kind: 'certificate', name: null, expires: ago(140) },
        { appId: 'reg-3', app: 'Gestionale Studio', kind: 'secret', name: 'prod', expires: ago(-400) },
      ],
      health: [{ id: 'EX1234567', title: 'Ritardi nella consegna dei messaggi verso alcuni destinatari esterni', service: 'Exchange Online', classification: 'advisory', status: 'serviceDegradation', started: ago(1) }],
      errors: [],
    },
    exo: {
      pwsh: '7.7.1',
      module: '3.11.1',
      org: { autoExpandingArchive: false, autoArchivingThreshold: 90 },
      acceptedDomains: [domain, old, initial],
      smtpAuthDisabled: false,
      outboundSpam: [{ name: 'Default', isDefault: true, autoForwarding: 'Automatic' }],
      unifiedAudit: true,
      dkim: [
        { domain, enabled: true, status: 'Valid', selector1: `selector1-${domain.replace(/\./g, '-')}._domainkey.${initial}`, selector2: `selector2-${domain.replace(/\./g, '-')}._domainkey.${initial}` },
        { domain: old, enabled: false, status: 'CnameMissing', selector1: `selector1-${old.replace(/\./g, '-')}._domainkey.${initial}`, selector2: `selector2-${old.replace(/\./g, '-')}._domainkey.${initial}` },
      ],
      policies: [
        { name: 'Default MRM Policy', isDefault: true, mailboxes: 8 },
        { name: 'Retention Policy Standard', isDefault: false, mailboxes: 1 },
        { name: 'Policy con tag rotto', isDefault: false, mailboxes: 1 },
      ],
      warnings: [],
    },
    exoError: null,
    dns,
  };
}

/**
 * Com'era un mese prima: un solo Global Admin, senza l'app «PDF Merger Free» e l'ospite, due licenze in meno,
 * SMTP AUTH disattivato, Giulia Marchi ancora attiva.
 */
export function samplePreviousTenantSnapshot(now = Date.now(), domain = 'studioesempio.it'): TenantSnapshot {
  const s = sampleTenantSnapshot(now - 30 * day, domain);
  const g = s.graph;
  g.admins = g.admins!.filter((a) => a.id === 'adm');
  g.apps = g.apps!.filter((a) => a.appId !== 'app-2');
  g.users = g.users!.filter((u) => u.id !== 'g1');
  g.users.find((u) => u.id === 'u7')!.enabled = true;
  g.skus![0].enabled = 8;
  s.exo!.smtpAuthDisabled = true;
  return s;
}
