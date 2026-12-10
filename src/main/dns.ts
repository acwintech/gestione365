// Ricerche DNS della posta, fatte direttamente dall'app (nessuna API).
// Si interrogano resolver pubblici, non quello di sistema: cache locali, VPN e DNS interni dell'ufficio
// possono dare risposte diverse da quelle che vede chi riceve la posta. Il resolver di sistema resta
// come ripiego se quelli pubblici non sono raggiungibili (reti che bloccano il DNS verso l'esterno).
import { Resolver } from 'node:dns/promises';
import type { DnsAnswer, DnsRaw } from '@core/raw';
import { parseSpf, spfRecords } from '@core/dns';

/** Le tre ricerche che servono: così i test passano un DNS finto. */
export interface DnsLookup {
  resolveMx(host: string): Promise<{ exchange: string; priority: number }[]>;
  resolveTxt(host: string): Promise<string[][]>;
  resolveCname(host: string): Promise<string[]>;
}

/** Il nome o il record non esiste: è una risposta valida, non un errore. */
const ABSENT: Record<string, true> = { ENODATA: true, ENOTFOUND: true, ENONAME: true };
const PUBLIC_SERVERS = ['1.1.1.1', '8.8.8.8'];
/** Oltre questo numero non serve contare ancora: il limite è 10. */
const SPF_COUNT_CAP = 30;

export function publicLookup(): DnsLookup {
  const pub = new Resolver({ timeout: 3000, tries: 2 });
  pub.setServers(PUBLIC_SERVERS);
  const sys = new Resolver({ timeout: 3000, tries: 2 });
  const ask = <T>(fn: (r: Resolver) => Promise<T>) => fn(pub).catch((e: NodeJS.ErrnoException) => (ABSENT[e.code ?? ''] ? Promise.reject(e) : fn(sys)));
  return {
    resolveMx: (h) => ask((r) => r.resolveMx(h)),
    resolveTxt: (h) => ask((r) => r.resolveTxt(h)),
    resolveCname: (h) => ask((r) => r.resolveCname(h)),
  };
}

async function answer<T>(query: Promise<T[]>): Promise<DnsAnswer<T>> {
  try {
    return { records: await query, error: null };
  } catch (e) {
    const code = e instanceof Error && 'code' in e && typeof e.code === 'string' ? e.code : 'errore';
    return { records: [], error: ABSENT[code] ? null : code };
  }
}

/** Un record TXT lungo arriva a pezzi da 255 caratteri: vanno riuniti. */
const txt = (dns: DnsLookup, host: string) => answer(dns.resolveTxt(host).then((rows) => rows.map((chunks) => chunks.join(''))));

/**
 * Segue l'SPF di `domain` attraverso include e redirect: ricerche DNS totali che la verifica richiede
 * e nomi raggiunti. null = un include non si è letto.
 */
async function walkSpf(dns: DnsLookup, domain: string, record: string): Promise<DnsRaw['spfWalk']> {
  let total = 0;
  const seen = new Set([domain.toLowerCase()]); // un include che torna al dominio stesso non si segue
  const walk = async (rec: string): Promise<boolean> => {
    const s = parseSpf(rec);
    total += s.lookups;
    for (const host of s.redirect ? [...s.includes, s.redirect] : s.includes) {
      if (seen.has(host) || total > SPF_COUNT_CAP) continue;
      seen.add(host);
      const nested = await txt(dns, host);
      if (nested.error) return false;
      const [spf] = spfRecords(nested.records);
      if (spf && !(await walk(spf))) return false;
    }
    return true;
  };
  if (!(await walk(record))) return null;
  seen.delete(domain.toLowerCase());
  return { lookups: total, hosts: [...seen] };
}

export async function checkDomain(dns: DnsLookup, domain: string): Promise<DnsRaw> {
  const [mx, root, dmarc, selector1, selector2] = await Promise.all([
    answer(dns.resolveMx(domain)),
    txt(dns, domain),
    txt(dns, `_dmarc.${domain}`),
    answer(dns.resolveCname(`selector1._domainkey.${domain}`)),
    answer(dns.resolveCname(`selector2._domainkey.${domain}`)),
  ]);
  const spf = spfRecords(root.records);
  return { domain, mx, txt: root, dmarc, dkim: { selector1, selector2 }, spfWalk: spf.length === 1 ? await walkSpf(dns, domain, spf[0]) : null };
}

export function checkDomains(domains: string[], dns: DnsLookup = publicLookup()): Promise<DnsRaw[]> {
  return Promise.all(domains.map((d) => checkDomain(dns, d)));
}
