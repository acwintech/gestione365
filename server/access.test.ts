import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { csrfOk, csrfToken, normalizeUpn, roleOf } from './access.ts';
import { Store } from './db.ts';

const SECRET = 'k'.repeat(40);

describe('indirizzi', () => {
  it('normalizza e rifiuta ciò che non è un account', () => {
    assert.equal(normalizeUpn('  FZappia@WinTechSrl.it '), 'fzappia@wintechsrl.it');
    assert.equal(normalizeUpn('fzappia'), null);
    assert.equal(normalizeUpn('a@b'), null);
    assert.equal(normalizeUpn('a b@c.it'), null);
    assert.equal(normalizeUpn('<script>@x.it'), null);
  });
});

describe('ruoli e operatori', () => {
  const admins = new Set(['capo@w.it']);
  it('amministratori dal file, operatori dal database, gli altri fuori', () => {
    const s = new Store(':memory:');
    assert.equal(roleOf('Capo@W.it', admins, s), 'admin');
    assert.equal(roleOf('op@w.it', admins, s), null);
    assert.equal(s.addOperator('Op@W.it', 'capo@w.it'), true);
    assert.equal(s.addOperator('op@w.it', 'capo@w.it'), false);
    assert.equal(roleOf('op@w.it', admins, s), 'operator');
    s.touchLogin('op@w.it', new Date('2026-12-11T10:00:00Z'));
    assert.equal(s.operators()[0]!.lastLogin, '2026-12-11T10:00:00.000Z');
    assert.equal(s.removeOperator('OP@w.it'), true);
    assert.equal(s.removeOperator('op@w.it'), false);
    assert.equal(roleOf('op@w.it', admins, s), null);
  });
  it('registro: le ultime operazioni per prime', () => {
    const s = new Store(':memory:');
    s.log('capo@w.it', 'operatore aggiunto', 'a@w.it');
    s.log('capo@w.it', 'operatore rimosso', 'a@w.it');
    assert.deepEqual(s.recentLog(5).map((l) => l.action), ['operatore rimosso', 'operatore aggiunto']);
  });
});

describe('token dei moduli', () => {
  it('vale solo per lo stesso utente e la stessa chiave', () => {
    const t = csrfToken(SECRET, 'oid-1');
    assert.equal(csrfOk(SECRET, 'oid-1', t), true);
    assert.equal(csrfOk(SECRET, 'oid-2', t), false);
    assert.equal(csrfOk('z'.repeat(40), 'oid-1', t), false);
    assert.equal(csrfOk(SECRET, 'oid-1', undefined), false);
    assert.equal(csrfOk(SECRET, 'oid-1', ['x']), false);
  });
});
