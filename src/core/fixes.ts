// «Sistema»: per ogni segnalazione, l'azione guidata della console già compilata (Exchange) oppure la
// pagina del portale Microsoft dove si corregge (licenze, utenti, accesso condizionale: tutto ciò che
// passa da Graph, dove l'app è in sola lettura).
//
// I percorsi dei portali dopo il «#» li decide Microsoft e possono cambiare: nel caso peggiore il link
// apre la pagina iniziale del portale, già autenticata sul cliente.

export interface Fix {
  /** Azione della console con i parametri già compilati. */
  action?: { id: string; params: Record<string, string> };
  /** Pagina del portale da aprire. */
  portal?: { url: string; label: string };
}

export const PORTAL = {
  userLicenses: (id: string) => `https://admin.microsoft.com/#/users/:/UserDetails/${encodeURIComponent(id)}/LicensesAndApps`,
  entraUser: (id: string) => `https://entra.microsoft.com/#view/Microsoft_AAD_UsersAndTenants/UserProfileMenuBlade/~/overview/userId/${encodeURIComponent(id)}`,
  licenses: 'https://admin.microsoft.com/#/licenses',
  subscriptions: 'https://admin.microsoft.com/#/subscriptions',
  serviceHealth: 'https://admin.microsoft.com/#/servicehealth',
  reportSettings: 'https://admin.microsoft.com/#/Settings/Services/:/Settings/L1/Reports',
  conditionalAccess: 'https://entra.microsoft.com/#view/Microsoft_AAD_ConditionalAccess/ConditionalAccessBlade/~/Policies',
  entraOverview: 'https://entra.microsoft.com/#view/Microsoft_AAD_IAM/TenantOverview.ReactView',
  roles: 'https://entra.microsoft.com/#view/Microsoft_AAD_IAM/RolesManagementMenuBlade/~/AllRoles',
  mfaRegistration: 'https://entra.microsoft.com/#view/Microsoft_AAD_IAM/AuthenticationMethodsMenuBlade/~/UserRegistrationDetails',
  enterpriseApps: 'https://entra.microsoft.com/#view/Microsoft_AAD_IAM/StartboardApplicationsMenuBlade/~/AppAppsPreview',
  appRegistrations: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  secureScore: 'https://security.microsoft.com/securescore',
  dkim: 'https://security.microsoft.com/authentication?viewid=DKIM',
  audit: 'https://purview.microsoft.com/audit/auditsearch',
  mailboxes: 'https://admin.exchange.microsoft.com/#/mailboxes',
} as const;

/** Una casella del report caselle: l'id è quello di Entra (ExternalDirectoryObjectId) quando c'è. */
export interface FixMailbox {
  id: string;
  address: string;
  /** L'archivio c'è già (MailboxRow.archive non nullo). */
  archive?: unknown;
}

const isGuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const act = (id: string, params: Record<string, string> = {}): Fix => ({ action: { id, params } });

/** Segnalazione di una casella (codici di core/mailboxes.ts). */
export function fixForMailboxIssue(code: string, m: FixMailbox): Fix | null {
  const mailbox = m.address;
  const userPage = (label: string): Fix | null => (isGuid(m.id) ? { portal: { url: PORTAL.userLicenses(m.id), label } } : { portal: { url: PORTAL.licenses, label } });
  switch (code) {
    case 'no-archive':
    case 'no-archive-full':
      return act('enable-archive', { mailbox });
    case 'primary-full':
    case 'primary-high':
    case 'fill-soon':
      // con l'archivio già attivo il rimedio è far girare l'archiviazione (o rivedere la policy)
      return m.archive ? act('start-mfa', { mailbox }) : act('enable-archive', { mailbox });
    case 'archive-full':
    case 'archive-high':
    case 'archive-fill-soon':
      return act('enable-autoexpanding', { mailbox });
    case 'elc-disabled':
      return act('enable-elc', { mailbox });
    case 'retention-hold':
      return act('disable-retention-hold', { mailbox });
    case 'elc-never':
    case 'elc-stale':
      return act('start-mfa', { mailbox });
    case 'no-archive-rule':
    case 'archive-rule-long':
    case 'policy-unresolved':
      return act('set-retention-policy', { mailbox });
    case 'forward-external':
    case 'forward-internal':
      return act('remove-forwarding', { mailbox });
    case 'shared-signin':
      return isGuid(m.id) ? { portal: { url: PORTAL.entraUser(m.id), label: 'Blocca l’accesso in Entra' } } : null;
    case 'shared-license':
    case 'user-no-license':
      return userPage('Licenze dell’utente');
    case 'disabled-licensed':
    case 'inactive':
      return userPage('Licenze dell’utente');
    default:
      return null;
  }
}

/** Segnalazione di un utente o di un abbonamento (codici di core/license-report.ts). */
export function fixForLicenseIssue(code: string, userId?: string): Fix | null {
  if (code.startsWith('sku-') || code === 'trial-ending') {
    return code === 'sku-renewal' || code === 'sku-grace' || code === 'sku-suspended' || code === 'trial-ending'
      ? { portal: { url: PORTAL.subscriptions, label: 'Abbonamenti' } }
      : { portal: { url: PORTAL.licenses, label: 'Licenze' } };
  }
  if (userId && isGuid(userId)) return { portal: { url: PORTAL.userLicenses(userId), label: 'Licenze dell’utente' } };
  return { portal: { url: PORTAL.licenses, label: 'Licenze' } };
}

/** Controllo del tenant (id di core/tenant.ts). `domain`: per DKIM, il primo dominio da sistemare. */
export function fixForCheck(id: string, opts: { dkimDomain?: string } = {}): Fix | null {
  switch (id) {
    case 'smtp-auth':
      return act('disable-smtp-auth');
    case 'auto-forward':
      return act('block-auto-forward');
    case 'audit-log':
      return { ...act('enable-audit'), portal: { url: PORTAL.audit, label: 'Audit in Purview' } };
    case 'auto-archiving':
      return act('auto-archiving-threshold');
    case 'dns':
      // SPF, DMARC e MX si correggono dal provider DNS del cliente, non da Microsoft: niente pulsante
      return opts.dkimDomain ? { ...act('enable-dkim', { domain: opts.dkimDomain }), portal: { url: PORTAL.dkim, label: 'DKIM in Defender' } } : null;
    case 'baseline':
      return { portal: { url: PORTAL.entraOverview, label: 'Entra ID' } };
    case 'mfa-policy':
    case 'legacy-auth':
    case 'ca-report-only':
      return { portal: { url: PORTAL.conditionalAccess, label: 'Accesso condizionale' } };
    case 'global-admins':
    case 'admin-mfa':
      return { portal: { url: PORTAL.roles, label: 'Ruoli in Entra' } };
    case 'users-mfa':
      return { portal: { url: PORTAL.mfaRegistration, label: 'Registrazione MFA' } };
    case 'secure-score':
      return { portal: { url: PORTAL.secureScore, label: 'Secure Score' } };
    case 'oauth-apps':
      return { portal: { url: PORTAL.enterpriseApps, label: 'App aziendali' } };
    case 'app-secrets':
      return { portal: { url: PORTAL.appRegistrations, label: 'Registrazioni app' } };
    case 'concealed-names':
      return { portal: { url: PORTAL.reportSettings, label: 'Impostazioni dei report' } };
    case 'service-health':
      return { portal: { url: PORTAL.serviceHealth, label: 'Integrità del servizio' } };
    default:
      return null;
  }
}
