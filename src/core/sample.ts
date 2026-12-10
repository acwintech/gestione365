// Tenant di ESEMPIO, inventato: copre i casi delle regole. Usato dai test e dall'anteprima nel browser.
// Le policy ricalcano quelle viste sul primo cliente reale: «Default MRM Policy» (archivio dopo 730 gg)
// e una policy personalizzata (archivio dopo 365 gg), con i collegamenti nelle tre forme di Exchange.
import type { ExoRaw, GraphRaw, MailboxSnapshot, RawMailbox } from './raw';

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
