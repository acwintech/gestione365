import assert from 'node:assert/strict';
import test from 'node:test';
import { cacheKey, decrypt, encrypt, tokenScopes, tokenTenant } from './tokens.ts';

test('la cache cifrata torna uguale solo con la stessa chiave', () => {
  const k = cacheKey('x'.repeat(40));
  const blob = encrypt(k, '{"refresh":"segreto"}');
  assert.ok(!blob.includes('segreto'));
  assert.equal(decrypt(k, blob), '{"refresh":"segreto"}');
  assert.throws(() => decrypt(cacheKey('y'.repeat(40)), blob));
  const [v, iv, tag, data] = blob.split('.');
  const flipped = Buffer.from(data!, 'base64url');
  flipped[0]! ^= 1;
  assert.throws(() => decrypt(k, [v, iv, tag, flipped.toString('base64url')].join('.')));
});

test('legge i permessi del token', () => {
  const t = (p: object) => `x.${Buffer.from(JSON.stringify(p)).toString('base64url')}.y`;
  assert.deepEqual(tokenScopes(t({ scp: 'User.Read Directory.Read.All' })), ['User.Read', 'Directory.Read.All']);
  assert.deepEqual(tokenScopes(t({ roles: [] })), []);
  assert.equal(tokenScopes('rotto'), null);
});

test('legge il tenant del token', () => {
  const t = (p: object) => `x.${Buffer.from(JSON.stringify(p)).toString('base64url')}.y`;
  assert.equal(tokenTenant(t({ tid: 'ABC-1' })), 'abc-1');
  assert.equal(tokenTenant(t({})), null);
  assert.equal(tokenTenant('rotto'), null);
});
