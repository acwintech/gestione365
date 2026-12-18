import { describe, expect, it } from 'vitest';
import { aoboUrl, isPortalUrl, portalsFor } from './portals';

const TID = 'fdb877dc-0000-4000-8000-000000000001';
const gdap = { tenantId: TID, tenantDomain: 'cliente.onmicrosoft.com', gdapId: 'rel-1' };

describe('aoboUrl', () => {
  it('cliente con accesso diretto: indirizzi invariati', () => {
    const url = 'https://entra.microsoft.com/#view/Microsoft_AAD_ConditionalAccess/ConditionalAccessBlade/~/Policies';
    expect(aoboUrl(url, { tenantId: TID, tenantDomain: 'cliente.onmicrosoft.com' })).toBe(url);
  });
  it('GDAP: ogni portale nel formato di Partner Center, senza perdere la pagina dove si può', () => {
    expect(aoboUrl('https://entra.microsoft.com/#view/Microsoft_AAD_IAM/TenantOverview.ReactView', gdap)).toBe(
      'https://entra.microsoft.com/cliente.onmicrosoft.com/#view/Microsoft_AAD_IAM/TenantOverview.ReactView',
    );
    expect(aoboUrl('https://intune.microsoft.com/', gdap)).toBe('https://intune.microsoft.com/cliente.onmicrosoft.com/');
    expect(aoboUrl('https://admin.exchange.microsoft.com/#/mailboxes', gdap)).toBe('https://admin.exchange.microsoft.com/?delegatedOrg=cliente.onmicrosoft.com#/mailboxes');
    expect(aoboUrl('https://admin.teams.microsoft.com/', gdap)).toBe('https://admin.teams.microsoft.com/?delegatedOrg=cliente.onmicrosoft.com');
    expect(aoboUrl('https://security.microsoft.com/quarantine', gdap)).toBe(`https://security.microsoft.com/quarantine?tid=${TID}`);
    expect(aoboUrl('https://purview.microsoft.com/', gdap)).toBe(`https://purview.microsoft.com/?tid=${TID}`);
    expect(aoboUrl('https://admin.microsoft.com/#/users', gdap)).toBe(`https://admin.cloud.microsoft/Partner/BeginClientSession.aspx?CTID=${TID}&CSDEST=o365admincenter`);
    expect(aoboUrl('https://cliente-admin.sharepoint.com/', gdap)).toBe(`https://admin.cloud.microsoft/Partner/BeginClientSession.aspx?CTID=${TID}&CSDEST=SharePoint`);
  });
  it('un tenant già nel percorso non si raddoppia', () => {
    expect(aoboUrl('https://portal.azure.com/cliente.onmicrosoft.com', gdap)).toBe('https://portal.azure.com/cliente.onmicrosoft.com');
  });
  it('i portali del cliente GDAP restano indirizzi ammessi', () => {
    for (const p of portalsFor(gdap)) if (p.url) expect(isPortalUrl(p.url), p.url).toBe(true);
  });
});
