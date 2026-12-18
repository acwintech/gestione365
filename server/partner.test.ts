import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPartnerConfig } from './config.ts';
import { Store } from './db.ts';
import { partnerKey } from './partner.ts';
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
