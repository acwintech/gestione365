import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { allowed, csrfOk, csrfToken, normalizeUpn, roleOf, rpcNeeds } from './access.ts';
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
  it('registro a pagine: la seconda pagina riparte dove finisce la prima', () => {
    const s = new Store(':memory:');
    for (let i = 1; i <= 5; i++) s.log('capo@w.it', `azione ${i}`);
    assert.deepEqual(s.recentLog(2).map((l) => l.action), ['azione 5', 'azione 4']);
    assert.deepEqual(s.recentLog(2, 2).map((l) => l.action), ['azione 3', 'azione 2']);
    assert.deepEqual(s.recentLog(2, 4).map((l) => l.action), ['azione 1']);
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

describe('ruoli del portale', () => {
  const admins = new Set(['capo@w.it']);
  it('ogni utente del database ha il suo ruolo, gli amministratori del file restano tali', () => {
    const s = new Store(':memory:');
    s.addOperator('let@w.it', 'capo@w.it', new Date(), 'reader');
    s.addOperator('op@w.it', 'capo@w.it');
    assert.equal(roleOf('let@w.it', admins, s), 'reader');
    assert.equal(roleOf('op@w.it', admins, s), 'operator');
    assert.equal(s.setRole('Op@W.it', 'admin'), true);
    assert.equal(roleOf('op@w.it', admins, s), 'admin');
    assert.equal(s.setRole('nessuno@w.it', 'admin'), false);
    assert.deepEqual(s.operators().map((o) => [o.upn, o.role]), [['let@w.it', 'reader'], ['op@w.it', 'admin']]);
  });
  it('un valore sconosciuto nel database vale sola lettura', () => {
    const s = new Store(':memory:');
    s.addOperator('x@w.it', 'capo@w.it');
    s.db.prepare("UPDATE operatori SET ruolo = 'boh'").run();
    assert.equal(roleOf('x@w.it', admins, s), 'reader');
  });
  it('chi può fare cosa', () => {
    assert.equal(rpcNeeds('mailboxes', 'sync'), 'reader');
    assert.equal(rpcNeeds('clients', 'add'), 'operator');
    assert.equal(rpcNeeds('clients', 'remove'), 'admin');
    assert.equal(rpcNeeds('clients', 'login'), 'operator');
    // i membri del gruppo GDAP li vedono gli amministratori; il proprio account partner lo indica chiunque
    assert.equal(rpcNeeds('partner', 'members'), 'admin');
    assert.equal(rpcNeeds('partner', 'setMyAccount'), 'reader');
    assert.equal(rpcNeeds('onboarding', 'import'), 'admin');
    assert.equal(rpcNeeds('onboarding', 'update'), 'operator');
    assert.equal(rpcNeeds('tenant', 'createUser'), 'operator');
    assert.equal(rpcNeeds('tenant', 'removeUser'), 'admin'); // collegare un cliente GDAP può dare il consenso nel suo tenant
    // Console: chiunque vede stato e registro, i comandi sono degli operatori; amministratori globali solo agli amministratori
    assert.equal(rpcNeeds('console', 'status'), 'reader');
    assert.equal(rpcNeeds('console', 'log'), 'reader');
    assert.equal(rpcNeeds('console', 'run'), 'operator');
    assert.equal(rpcNeeds('clients', 'createAdmin'), 'operator');
    assert.equal(rpcNeeds('clients', 'adminAccess'), 'operator');
    assert.equal(rpcNeeds('clients', 'inviteAdmin'), 'admin');
    assert.equal(rpcNeeds('tenant', 'exportPdf'), 'reader');
    assert.equal(rpcNeeds('constructor', 'x'), 'reader');
    assert.ok(allowed('admin', 'operator'));
    assert.ok(allowed('operator', 'operator'));
    assert.ok(!allowed('reader', 'operator'));
    assert.ok(!allowed('operator', 'admin'));
  });
});
