// API di Partner Center (non Graph): consenso dell'app nel tenant di un cliente GDAP, senza finestre.
// POST https://api.partnercenter.microsoft.com/v1/customers/{tenant}/applicationconsents con applicationId e i
// permessi per risorsa (Graph, Exchange), separati da virgola. Così è documentato (control-panel-vendor-apis);
// quali ruoli GDAP servano la documentazione non lo dice: per ora è una PROVA, e chi chiama ripiega sulla finestra
// di consenso se Microsoft rifiuta. Token: account partner/di servizio con lo scope di Partner Center sotto.
// Niente Electron: lo usa anche il portale.

export const PARTNER_CENTER_SCOPES = ['https://api.partnercenter.microsoft.com/user_impersonation'];

const GRAPH_APP = '00000003-0000-0000-c000-000000000000';
const EXCHANGE_APP = '00000002-0000-0ff1-ce00-000000000000';

/** I permessi delegati della registrazione (docs/registrazione-app-entra.md, §2): vanno tenuti allineati. */
export const APP_GRAPH_PERMISSIONS = [
  'User.Read.All',
  'Directory.Read.All',
  'Organization.Read.All',
  'Reports.Read.All',
  'ReportSettings.Read.All',
  'Policy.Read.All',
  'AuditLog.Read.All',
  'SecurityEvents.Read.All',
  'UserAuthenticationMethod.Read.All',
  'ServiceHealth.Read.All',
  'DeviceManagementManagedDevices.Read.All',
  'IdentityRiskyUser.Read.All',
  'User.Invite.All',
  'RoleManagement.ReadWrite.Directory',
  'User.ReadWrite.All',
  'LicenseAssignment.ReadWrite.All',
];
export const APP_EXCHANGE_PERMISSIONS = ['Exchange.Manage'];

export function consentBody(clientId: string) {
  return {
    applicationId: clientId,
    applicationGrants: [
      { enterpriseApplicationId: GRAPH_APP, scope: APP_GRAPH_PERMISSIONS.join(',') },
      { enterpriseApplicationId: EXCHANGE_APP, scope: APP_EXCHANGE_PERMISSIONS.join(',') },
    ],
  };
}

export type ConsentOutcome = 'creato' | 'esisteva';

/** Dà il consenso dell'app nel tenant del cliente. Errore con il motivo di Microsoft se non riesce. */
export async function grantAppConsent(token: string, customerTenantId: string, clientId: string, signal?: AbortSignal): Promise<ConsentOutcome> {
  const r = await fetch(`https://api.partnercenter.microsoft.com/v1/customers/${encodeURIComponent(customerTenantId)}/applicationconsents`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(consentBody(clientId)),
    signal,
  });
  if (r.ok) return 'creato';
  const text = (await r.text().catch(() => '')).slice(0, 400);
  // un consenso già presente: Partner Center risponde con un conflitto (codice e testo non documentati)
  if (r.status === 409 || /already exist/i.test(text)) return 'esisteva';
  let detail = text;
  try {
    const j = JSON.parse(text) as { description?: string; message?: string; code?: number | string };
    detail = j.description ?? j.message ?? text;
  } catch {
    // testo semplice
  }
  throw new Error(`Partner Center ha rifiutato il consenso (${r.status}${detail ? `: ${detail}` : ''})`);
}
