import { describe, expect, it } from 'vitest';
import { checkDomain, type DnsLookup } from './dns';

const fail = (code: string) => Promise.reject(Object.assign(new Error(code), { code }));

/** DNS finto: TXT, MX e CNAME per nome; un valore stringa è il codice d'errore da restituire. */
function fakeDns(zone: { txt?: Record<string, string[][] | string>; mx?: Record<string, { exchange: string; priority: number }[] | string>; cname?: Record<string, string[] | string> }) {
  const asked: string[] = [];
  const get = <T>(kind: string, table: Record<string, T[] | string> | undefined, host: string): Promise<T[]> => {
    asked.push(`${kind} ${host}`);
    const v = table?.[host];
    return typeof v === 'string' ? fail(v) : v ? Promise.resolve(v) : fail('ENOTFOUND');
  };
  const dns: DnsLookup = {
    resolveTxt: (h) => get('TXT', zone.txt, h),
    resolveMx: (h) => get('MX', zone.mx, h),
    resolveCname: (h) => get('CNAME', zone.cname, h),
  };
  return { dns, asked };
}

describe('checkDomain', () => {
  it('raccoglie MX, SPF, DMARC e i due CNAME di DKIM; riunisce i TXT arrivati a pezzi', async () => {
    const { dns } = fakeDns({
      mx: { 'esempio.it': [{ exchange: 'esempio-it.mail.protection.outlook.com', priority: 0 }] },
      txt: {
        'esempio.it': [['MS=ms1'], ['v=spf1 include:spf.protection', '.outlook.com -all']],
        '_dmarc.esempio.it': [['v=DMARC1; p=reject']],
        'spf.protection.outlook.com': [['v=spf1 ip4:40.92.0.0/15 -all']],
      },
      cname: { 'selector1._domainkey.esempio.it': ['selector1-esempio-it._domainkey.esempio.onmicrosoft.com'] },
    });
    expect(await checkDomain(dns, 'esempio.it')).toEqual({
      domain: 'esempio.it',
      mx: { records: [{ exchange: 'esempio-it.mail.protection.outlook.com', priority: 0 }], error: null },
      txt: { records: ['MS=ms1', 'v=spf1 include:spf.protection.outlook.com -all'], error: null },
      dmarc: { records: ['v=DMARC1; p=reject'], error: null },
      dkim: { selector1: { records: ['selector1-esempio-it._domainkey.esempio.onmicrosoft.com'], error: null }, selector2: { records: [], error: null } },
      spfWalk: { lookups: 1, hosts: ['spf.protection.outlook.com'] },
    });
  });

  it('un record che non esiste è una risposta vuota; un resolver che non risponde è un errore', async () => {
    const { dns } = fakeDns({ mx: { 'x.it': 'ETIMEOUT' }, txt: { 'x.it': 'ENODATA', '_dmarc.x.it': 'ESERVFAIL' } });
    const r = await checkDomain(dns, 'x.it');
    expect(r.mx).toEqual({ records: [], error: 'ETIMEOUT' });
    expect(r.txt).toEqual({ records: [], error: null });
    expect(r.dmarc).toEqual({ records: [], error: 'ESERVFAIL' });
    expect(r.dkim.selector1).toEqual({ records: [], error: null });
    expect(r.spfWalk).toBeNull();
  });

  it('conta le ricerche dell’SPF seguendo include e redirect annidati, una volta sola per nome', async () => {
    const { dns, asked } = fakeDns({
      txt: {
        'esempio.it': [['v=spf1 mx include:a.example include:b.example -all']], // 3
        'a.example': [['v=spf1 include:c.example include:b.example ip4:1.2.3.4 -all']], // +2
        'b.example': [['v=spf1 redirect=c.example']], // +1
        'c.example': [['v=spf1 a include:esempio.it -all']], // +2, e il ciclo verso esempio.it non si segue
      },
    });
    const r = await checkDomain(dns, 'esempio.it');
    expect(r.spfWalk).toEqual({ lookups: 8, hosts: ['a.example', 'c.example', 'b.example'] });
    expect(asked.filter((a) => a === 'TXT c.example')).toHaveLength(1);
  });

  it('se un include non si legge il conteggio non è disponibile; con due record SPF non si conta', async () => {
    const broken = fakeDns({ txt: { 'esempio.it': [['v=spf1 include:giu.example -all']], 'giu.example': 'ETIMEOUT' } });
    expect((await checkDomain(broken.dns, 'esempio.it')).spfWalk).toBeNull();
    const two = fakeDns({ txt: { 'esempio.it': [['v=spf1 a -all'], ['v=spf1 mx -all']] } });
    expect((await checkDomain(two.dns, 'esempio.it')).spfWalk).toBeNull();
  });
});
