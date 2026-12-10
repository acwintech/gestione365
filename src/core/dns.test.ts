import { describe, expect, it } from 'vitest';
import { evaluateDns, parseDmarc, parseSpf } from './dns';
import type { DnsRaw } from './raw';

const ok = <T>(...records: T[]) => ({ records, error: null });
const S1 = 'selector1-esempio-it._domainkey.esempio.onmicrosoft.com';
const S2 = 'selector2-esempio-it._domainkey.esempio.onmicrosoft.com';
const DKIM = { domain: 'esempio.it', enabled: true, status: 'Valid', selector1: S1, selector2: S2 };

/** Dominio in regola su Microsoft 365; ogni test ne cambia un pezzo. */
function dns(over: Partial<DnsRaw> = {}): DnsRaw {
  return {
    domain: 'esempio.it',
    mx: ok({ exchange: 'esempio-it.mail.protection.outlook.com', priority: 0 }),
    txt: ok('MS=ms1', 'v=spf1 include:spf.protection.outlook.com -all'),
    dmarc: ok('v=DMARC1; p=reject; rua=mailto:d@esempio.it'),
    dkim: { selector1: ok(`${S1}.`), selector2: ok(S2.toUpperCase()) },
    spfWalk: { lookups: 2, hosts: ['spf.protection.outlook.com'] },
    ...over,
  };
}

describe('parseSpf', () => {
  it('conta solo i meccanismi che richiedono una ricerca DNS', () => {
    const s = parseSpf('v=spf1 ip4:1.2.3.4 ip6:2001:db8::/32 a mx:posta.esempio.it include:_spf.google.com include:SPF.Protection.Outlook.com. exists:%{i}.x ~all');
    expect(s.lookups).toBe(5);
    expect(s.includes).toEqual(['_spf.google.com', 'spf.protection.outlook.com']);
    expect(s.all).toBe('~');
  });
  it('«all» senza qualificatore vale +all; redirect conta come ricerca', () => {
    expect(parseSpf('v=spf1 all').all).toBe('+');
    expect(parseSpf('v=spf1 redirect=_spf.esempio.it')).toEqual({ all: null, redirect: '_spf.esempio.it', includes: [], lookups: 1 });
  });
  it('non scambia «a» con l’inizio di altri termini', () => {
    expect(parseSpf('v=spf1 a/24 -all').lookups).toBe(1);
    expect(parseSpf('v=spf1 exp=spiegazione.esempio.it -all').lookups).toBe(0);
  });
});

describe('parseDmarc', () => {
  it('legge policy, percentuale e rua anche con spazi e maiuscole', () => {
    expect(parseDmarc('v=DMARC1;  P = Quarantine ; pct=50; rua=mailto:a@b.it')).toEqual({ p: 'quarantine', sp: null, pct: 50, rua: true });
    expect(parseDmarc('v=DMARC1; p=none')).toEqual({ p: 'none', sp: null, pct: null, rua: false });
  });
});

describe('verdetto DNS di un dominio', () => {
  it('dominio in regola: tutto OK, anche con CNAME in maiuscolo o con il punto finale', () => {
    const r = evaluateDns(dns(), DKIM);
    expect([r.mx.status, r.spf.status, r.dkim.status, r.dmarc.status, r.status]).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect([r.mx.value, r.spf.value, r.dkim.value, r.dmarc.value]).toEqual(['Microsoft 365', '-all', 'attivo', 'p=reject']);
  });

  it('SPF: assente e doppio sono critici', () => {
    expect(evaluateDns(dns({ txt: ok('MS=ms1') }), DKIM).spf).toMatchObject({ status: 'crit', value: 'assente' });
    const two = evaluateDns(dns({ txt: ok('v=spf1 include:spf.protection.outlook.com -all', 'v=spf1 a -all') }), DKIM);
    expect(two.spf).toMatchObject({ status: 'crit', value: '2 record' });
    expect(two.status).toBe('crit');
  });
  it('SPF: +all critico, ?all e senza all da attenzionare, ~all accettato', () => {
    const spf = (record: string) => evaluateDns(dns({ txt: ok(record) }), DKIM).spf.status;
    expect(spf('v=spf1 include:spf.protection.outlook.com +all')).toBe('crit');
    expect(spf('v=spf1 include:spf.protection.outlook.com ?all')).toBe('warn');
    expect(spf('v=spf1 include:spf.protection.outlook.com')).toBe('warn');
    expect(spf('v=spf1 include:spf.protection.outlook.com ~all')).toBe('ok');
  });
  it('SPF: oltre 10 ricerche DNS la verifica fallisce', () => {
    expect(evaluateDns(dns({ spfWalk: { lookups: 10, hosts: ['spf.protection.outlook.com'] } }), DKIM).spf.status).toBe('ok');
    const r = evaluateDns(dns({ spfWalk: { lookups: 11, hosts: ['spf.protection.outlook.com'] } }), DKIM).spf;
    expect(r.status).toBe('warn');
    expect(r.detail).toContain('11 ricerche');
  });
  it('SPF: con MX su Microsoft 365 deve includere spf.protection.outlook.com, anche dentro un altro include', () => {
    const spf = (record: string, spfWalk: DnsRaw['spfWalk']) => evaluateDns(dns({ txt: ok(record), spfWalk }), DKIM).spf.status;
    expect(spf('v=spf1 include:_spf.altro.example -all', { lookups: 1, hosts: ['_spf.altro.example'] })).toBe('warn');
    expect(spf('v=spf1 include:_spf.esempio.it -all', { lookups: 2, hosts: ['_spf.esempio.it', 'spf.protection.outlook.com'] })).toBe('ok');
    // include non seguiti (DNS in errore): si guardano quelli diretti, e con un redirect non si giudica
    expect(spf('v=spf1 include:_spf.altro.example -all', null)).toBe('warn');
    expect(spf('v=spf1 include:spf.protection.outlook.com -all', null)).toBe('ok');
    expect(spf('v=spf1 redirect=_spf.esempio.it', null)).toBe('ok');
  });

  it('MX verso un altro servizio è un’informazione, e non pretende l’include di Microsoft', () => {
    const r = evaluateDns(dns({ mx: ok({ exchange: 'mx.filtro.example', priority: 10 }), txt: ok('v=spf1 include:filtro.example -all') }), DKIM);
    expect(r.mx).toMatchObject({ status: 'info', value: 'altro servizio' });
    expect(r.spf.status).toBe('ok');
  });
  it('MX assente è critico', () => {
    expect(evaluateDns(dns({ mx: ok() }), DKIM).mx.status).toBe('crit');
  });

  it('DKIM: non attivo in Exchange, CNAME spariti, CNAME che puntano altrove', () => {
    expect(evaluateDns(dns(), { ...DKIM, enabled: false }).dkim).toMatchObject({ status: 'warn', value: 'non attivo' });
    expect(evaluateDns(dns(), null).dkim.value).toBe('non attivo');
    expect(evaluateDns(dns({ dkim: { selector1: ok(), selector2: ok() } }), DKIM).dkim).toMatchObject({ status: 'warn', value: 'CNAME assenti' });
    expect(evaluateDns(dns({ dkim: { selector1: ok(S1), selector2: ok('selector2.altro.example') } }), DKIM).dkim).toMatchObject({ status: 'warn', value: 'CNAME diversi' });
  });
  it('DKIM senza Exchange: si giudicano solo i CNAME', () => {
    expect(evaluateDns(dns(), undefined).dkim).toMatchObject({ status: 'ok', value: 'CNAME presenti' });
    expect(evaluateDns(dns({ dkim: { selector1: ok(S1), selector2: ok() } }), undefined).dkim.status).toBe('warn');
  });

  it('DMARC: assente e p=none da attenzionare; pct parziale e rua mancante sono informazioni', () => {
    const dmarc = (...records: string[]) => evaluateDns(dns({ dmarc: ok(...records) }), DKIM).dmarc;
    expect(dmarc()).toMatchObject({ status: 'warn', value: 'assente' });
    expect(dmarc('v=DMARC1; p=none; rua=mailto:a@b.it')).toMatchObject({ status: 'warn', value: 'p=none' });
    expect(dmarc('v=DMARC1; p=quarantine; pct=20; rua=mailto:a@b.it').status).toBe('info');
    expect(dmarc('v=DMARC1; p=reject').status).toBe('info');
    expect(dmarc('v=DMARC1; p=reject; rua=mailto:a@b.it', 'v=DMARC1; p=none').status).toBe('warn');
  });

  it('un errore del resolver è «non letto», non un problema del dominio', () => {
    const r = evaluateDns(dns({ txt: { records: [], error: 'ETIMEOUT' } }), DKIM);
    expect(r.spf).toMatchObject({ status: 'nd', value: 'non letto' });
    expect(r.status).toBe('ok');
    const down = { records: [], error: 'ESERVFAIL' };
    expect(evaluateDns({ domain: 'x.it', mx: down, txt: down, dmarc: down, dkim: { selector1: down, selector2: down }, spfWalk: null }, DKIM).status).toBe('nd');
  });
});
