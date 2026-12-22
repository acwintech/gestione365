import assert from 'node:assert/strict';
import test from 'node:test';
import { ConfidentialClientApplication, InteractionRequiredAuthError } from '@azure/msal-node';
import { loadPartnerConfig } from './config.ts';
import { Store } from './db.ts';
import { partnerKey, relinkNotice, ServiceAccount, serviceTokenError } from './partner.ts';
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

test('il token di un cliente si riusa dalla cache, senza chiederne uno nuovo a ogni chiamata', async (t) => {
  const CUSTOMER = 'a7517aea-0000-4000-8000-000000000009';
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  let asked = 0;
  // Microsoft finto: ogni richiesta dà un token diverso, del tenant a cui è rivolta
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const tid = /microsoftonline\.com\/([0-9a-f-]{36})/.exec(url)?.[1] ?? T;
    const base = `https://login.microsoftonline.com/${tid}`;
    const body = url.includes('/oauth2/v2.0/token')
      ? { token_type: 'Bearer', scope: 'https://outlook.office365.com/.default', expires_in: 3600, access_token: `x.${b64({ tid, n: ++asked })}.x`, refresh_token: 'r', id_token: `${b64({ alg: 'none' })}.${b64({ tid: T, oid: 'oid', sub: 's', preferred_username: 'servizio@csp.test', iss: `https://login.microsoftonline.com/${T}/v2.0`, aud: 'app' })}.x`, client_info: b64({ uid: 'oid', utid: T }) }
      : url.includes('discovery/instance')
        ? { tenant_discovery_endpoint: `${base}/v2.0/.well-known/openid-configuration`, metadata: [{ preferred_network: 'login.microsoftonline.com', preferred_cache: 'login.windows.net', aliases: ['login.microsoftonline.com', 'login.windows.net'] }] }
        : { authorization_endpoint: `${base}/oauth2/v2.0/authorize`, token_endpoint: `${base}/oauth2/v2.0/token`, issuer: `${base}/v2.0`, jwks_uri: `${base}/discovery/v2.0/keys` };
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  });
  const cfg = { clientId: 'app', clientSecret: 'segreto' } as ConstructorParameters<typeof ServiceAccount>[0];
  const service = new ServiceAccount(cfg, { tenantId: T, key: 'k'.repeat(40) }, new Store(':memory:'));
  const app = new ConfidentialClientApplication({ auth: { clientId: 'app', clientSecret: 'segreto', authority: `https://login.microsoftonline.com/${T}` } });
  const scopes = ['https://outlook.office365.com/.default'];
  const login = await app.acquireTokenByCode({ code: 'c', scopes, redirectUri: 'http://localhost' });
  service.saveLink(app, login!.account!, 'admin@wintech.test');

  asked = 0;
  const first = await service.token(CUSTOMER, scopes);
  assert.equal(await service.token(CUSTOMER, scopes), first);
  assert.equal(asked, 1); // una richiesta in tutto
  assert.notEqual(await service.token(CUSTOMER, scopes, true), first); // «forza» ne chiede davvero uno nuovo
  assert.equal(asked, 2);
  assert.notEqual(await service.token(T, scopes), first); // e il tenant CSP ha il suo
});
