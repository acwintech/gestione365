import assert from 'node:assert/strict';
import test from 'node:test';
import { InteractionRequiredAuthError } from '@azure/msal-node';
import { loadPartnerConfig } from './config.ts';
import { Store } from './db.ts';
import { partnerKey, relinkNotice, serviceTokenError } from './partner.ts';
import { cacheKey, decrypt, encrypt } from './tokens.ts';

const T = '0b7e1f00-0000-4000-8000-00000000c5b0';

test('accesso partner facoltativo, ma se c’è va configurato bene', () => {
  assert.equal(loadPartnerConfig({}), null);
  assert.deepEqual(loadPartnerConfig({ PARTNER_TENANT_ID: T, PARTNER_KEY: 'k'.repeat(40) }), { tenantId: T, key: 'k'.repeat(40) });
  assert.throws(() => loadPartnerConfig({ PARTNER_TENANT_ID: T }), /PARTNER_KEY/);
  assert.throws(() => loadPartnerConfig({ PARTNER_KEY: 'k'.repeat(40) }), /PARTNER_TENANT_ID/);
  assert.throws(() => loadPartnerConfig({ PARTNER_TENANT_ID: T, PARTNER_KEY: 'k'.repeat(40), SESSION_SECRET: 'k'.repeat(40) }), /diversa/);
});

test('la chiave dell’account di servizio non è quella delle sessioni', () => {
  const secret = 's'.repeat(40);
  const blob = encrypt(partnerKey(secret), 'refresh');
  assert.equal(decrypt(partnerKey(secret), blob), 'refresh');
  assert.throws(() => decrypt(cacheKey(secret), blob));
});

test('una sola riga per l’account di servizio', () => {
  const s = new Store(':memory:');
  assert.equal(s.serviceAccount(), null);
  s.linkServiceAccount({ upn: 'Servizio@Csp.onmicrosoft.com', homeAccountId: 'h1', tenantId: T, data: 'x', linkedBy: 'Admin@wintech.it' });
  s.linkServiceAccount({ upn: 'altro@csp.onmicrosoft.com', homeAccountId: 'h2', tenantId: T, data: 'y', linkedBy: 'admin@wintech.it' });
  assert.equal(s.serviceAccount()?.upn, 'altro@csp.onmicrosoft.com');
  s.saveServiceCache('z');
  assert.equal(s.serviceAccount()?.data, 'z');
  s.unlinkServiceAccount();
  assert.equal(s.serviceAccount(), null);
});

test('account di servizio: quando va ricollegato', () => {
  const now = Date.parse('2027-03-01T00:00:00Z');
  const ago = (d: number) => new Date(now - d * 86_400_000).toISOString();
  assert.equal(relinkNotice(ago(1), null, now), null); // rinnovato ieri: a posto
  assert.equal(relinkNotice(ago(59), null, now), null);
  assert.match(relinkNotice(ago(70), null, now)!, /da 70 giorni.*tra 20/);
  assert.match(relinkNotice(ago(95), null, now)!, /probabilmente scaduto/);
  // un rinnovo fallito vale subito, anche se il rinnovo precedente è recente
  assert.match(relinkNotice(ago(1), { at: ago(0), message: 'AADSTS50173' }, now)!, /va ricollegato.*AADSTS50173/);
  assert.equal(relinkNotice(null, null, now), null);
});

test('rifiuti di Microsoft al token: ognuno con il suo rimedio', () => {
  const err = (m: string) => Object.assign(new Error(m), { errorCode: 'invalid_grant', errorMessage: m });
  assert.equal(serviceTokenError(err('AADSTS65001: no consent'))?.code, 'consent-required');
  assert.match(serviceTokenError(err('AADSTS50105: not assigned'))!.message, /assegnazione obbligatoria/);
  assert.match(serviceTokenError(err('AADSTS50020: user account'))!.message, /relazione GDAP/);
  assert.match(serviceTokenError(new InteractionRequiredAuthError('interaction_required', 'c', 'AADSTS50173: revoked'))!.message, /ricollegare.*AADSTS50173/);
  assert.equal(serviceTokenError(new Error('getaddrinfo ENOTFOUND')), null);
});
