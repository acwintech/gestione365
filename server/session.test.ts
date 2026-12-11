import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cookie, parseCookies, sign, verify } from './session.ts';
import { loadConfig } from './config.ts';

const SECRET = 'x'.repeat(40);
const NOW = 1_800_000_000_000;

describe('cookie firmati', () => {
  it('rilegge il valore finché non scade', () => {
    const t = sign(SECRET, { upn: 'a@b.it' }, 60_000, NOW);
    assert.deepEqual(verify(SECRET, t, NOW + 59_000), { upn: 'a@b.it' });
    assert.equal(verify(SECRET, t, NOW + 60_000), null);
  });
  it('rifiuta un valore modificato o firmato con un\'altra chiave', () => {
    const t = sign(SECRET, { upn: 'a@b.it' }, 60_000, NOW);
    const [, firma] = t.split('.');
    const altro = Buffer.from(JSON.stringify({ v: { upn: 'admin@b.it' }, exp: NOW + 60_000 })).toString('base64url');
    assert.equal(verify(SECRET, `${altro}.${firma}`, NOW), null);
    assert.equal(verify('y'.repeat(40), t, NOW), null);
    assert.equal(verify(SECRET, 'spazzatura', NOW), null);
    assert.equal(verify(SECRET, undefined, NOW), null);
  });
  it('legge i cookie dell\'intestazione e li scrive HttpOnly, SameSite=Lax', () => {
    assert.deepEqual(parseCookies('a=1; g365_session=x.y%3D; rotto'), { a: '1', g365_session: 'x.y=' });
    const c = cookie('g365_session', 'v', { secure: true, maxAgeSec: 60 });
    assert.match(c, /HttpOnly/);
    assert.match(c, /SameSite=Lax/);
    assert.match(c, /Secure/);
    assert.match(c, /Max-Age=60/);
  });
});

describe('configurazione', () => {
  const base = {
    BASE_URL: 'https://gestione365.example.it/',
    CLIENT_ID: '11111111-2222-3333-4444-555555555555',
    CLIENT_SECRET: 's',
    TENANT_ID: '66666666-7777-8888-9999-000000000000',
    SESSION_SECRET: SECRET,
    ADMIN_USERS: 'Mario.Rossi@Example.it, luca@example.it',
  };
  it('normalizza indirizzo e utenti ammessi', () => {
    const c = loadConfig(base);
    assert.equal(c.baseUrl, 'https://gestione365.example.it');
    assert.deepEqual([...c.adminUsers], ['mario.rossi@example.it', 'luca@example.it']);
    assert.equal(c.dataDir, '/data');
  });
  it('non parte se manca qualcosa o se la chiave è corta', () => {
    assert.throws(() => loadConfig({ ...base, CLIENT_SECRET: '' }), /CLIENT_SECRET/);
    assert.throws(() => loadConfig({ ...base, SESSION_SECRET: 'corta' }), /SESSION_SECRET/);
    assert.throws(() => loadConfig({ ...base, TENANT_ID: 'wintech' }), /TENANT_ID/);
    assert.throws(() => loadConfig({ ...base, ADMIN_USERS: '' }), /ADMIN_USERS/);
  });
});
