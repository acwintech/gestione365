// Lettura dei record DNS della posta (MX, SPF, DKIM, DMARC) e verdetto per dominio.
// TypeScript puro: le ricerche le fa src/main/dns.ts, qui si valuta soltanto. Testato in dns.test.ts.
import type { DnsRaw, ExoTenantRaw } from './raw';
import { SEVERITY_RANK, type Severity } from './severity';

/** nd = non letto (errore del resolver): non è un verdetto. */
export type CellStatus = Severity | 'nd';

export interface DnsCell {
  status: CellStatus;
  /** Verdetto breve per la tabella: «Microsoft 365», «-all», «p=reject», «assente». */
  value: string;
  /** Il problema in una frase, leggibile fuori dalla tabella: «DMARC in sola osservazione (p=none)». null se in regola o non letto. */
  issue: string | null;
  detail: string | null;
  records: string[];
}

export interface DomainDns {
  mx: DnsCell;
  spf: DnsCell;
  dkim: DnsCell;
  dmarc: DnsCell;
  status: CellStatus;
}

export const dnsHost = (s: string) => s.trim().toLowerCase().replace(/\.$/, '');
const cell = (status: CellStatus, value: string, detail: string | null = null, records: string[] = [], issue: string | null = null): DnsCell => ({ status, value, issue, detail, records });
const unread = (error: string) => cell('nd', 'non letto', `Il DNS non ha risposto (${error}): riprova più tardi.`);

const isM365Mx = (h: string) => /\.mail\.protection\.outlook\.com$|\.mx\.microsoft$/.test(dnsHost(h));
export const SPF_M365 = 'spf.protection.outlook.com';
export const SPF_MAX_LOOKUPS = 10;

export interface SpfInfo {
  /** Qualificatore di `all`: - respinge, ~ contrassegna, ? neutro, + accetta chiunque. null = manca. */
  all: '+' | '-' | '~' | '?' | null;
  redirect: string | null;
  includes: string[];
  /** Meccanismi di QUESTO record che richiedono una ricerca DNS (include, a, mx, ptr, exists, redirect). */
  lookups: number;
}

export const spfRecords = (txt: string[]) => txt.filter((t) => /^v=spf1(\s|$)/i.test(t.trim()));

export function parseSpf(record: string): SpfInfo {
  const info: SpfInfo = { all: null, redirect: null, includes: [], lookups: 0 };
  for (const raw of record.trim().split(/\s+/).slice(1)) {
    const t = raw.toLowerCase();
    if (t.startsWith('redirect=')) {
      info.redirect = dnsHost(t.slice(9));
      info.lookups++;
      continue;
    }
    const m = /^([+\-~?])?(all|include|a|mx|ptr|exists)(?=$|[:/])(?::([^/]+))?/.exec(t);
    if (!m) continue; // ip4, ip6, exp=...: nessuna ricerca
    if (m[2] === 'all') info.all = (m[1] ?? '+') as SpfInfo['all'];
    else {
      info.lookups++;
      if (m[2] === 'include' && m[3]) info.includes.push(dnsHost(m[3]));
    }
  }
  return info;
}

export interface DmarcInfo {
  p: string | null;
  sp: string | null;
  pct: number | null;
  rua: boolean;
}

export function parseDmarc(record: string): DmarcInfo {
  const tags = new Map<string, string>();
  for (const part of record.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) tags.set(part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim());
  }
  const pct = tags.has('pct') ? Number(tags.get('pct')) : null;
  return {
    p: tags.get('p')?.toLowerCase() ?? null,
    sp: tags.get('sp')?.toLowerCase() ?? null,
    pct: pct != null && Number.isFinite(pct) ? pct : null,
    rua: !!tags.get('rua'),
  };
}

type DkimConfig = NonNullable<ExoTenantRaw['dkim']>[number];

/**
 * Verdetto DNS di un dominio.
 * `dkim`: la configurazione DKIM di Exchange per il dominio; null = Exchange non la elenca;
 * undefined = Exchange non letto (si giudicano solo i CNAME).
 */
export function evaluateDns(d: DnsRaw, dkim: DkimConfig | null | undefined): DomainDns {
  // MX
  let mx: DnsCell;
  const mxHosts = d.mx.records.slice().sort((a, b) => a.priority - b.priority).map((r) => dnsHost(r.exchange));
  const m365 = mxHosts.filter(isM365Mx).length;
  if (d.mx.error) mx = unread(d.mx.error);
  else if (!mxHosts.length) mx = cell('crit', 'assente', 'Nessun record MX: il dominio non riceve posta.', [], 'MX assente: il dominio non riceve posta');
  else if (m365 === mxHosts.length) mx = cell('ok', 'Microsoft 365', null, mxHosts);
  else
    mx = cell(
      'info',
      m365 ? 'misto' : 'altro servizio',
      `La posta arriva a ${mxHosts.filter((h) => !isM365Mx(h))[0]}: filtro o provider esterno. SPF e DKIM vanno valutati anche su quel servizio.`,
      mxHosts,
      'posta ricevuta da un altro servizio',
    );

  // SPF
  let spf: DnsCell;
  const spfs = spfRecords(d.txt.records);
  if (d.txt.error) spf = unread(d.txt.error);
  else if (!spfs.length) spf = cell('crit', 'assente', 'Nessun record SPF: chiunque può spedire a nome del dominio e i messaggi veri finiscono più facilmente nello spam.', [], 'SPF assente');
  else if (spfs.length > 1) spf = cell('crit', `${spfs.length} record`, 'Più record SPF sullo stesso dominio: per chi riceve è un errore e vale come se non ce ne fosse nessuno. Vanno uniti in uno solo.', spfs, `${spfs.length} record SPF: vale come nessuno`);
  else {
    const s = parseSpf(spfs[0]);
    const value = s.all ? `${s.all}all` : s.redirect ? 'redirect' : 'senza all';
    const lookups = d.spfWalk?.lookups ?? s.lookups;
    // I nomi raggiunti seguendo include e redirect; senza, si guardano i soli include diretti
    // (e con un redirect non si giudica: l'include può stare nel record di destinazione).
    const reached = d.spfWalk?.hosts ?? (s.redirect ? null : s.includes);
    if (s.all === '+') spf = cell('crit', value, '«+all» autorizza qualsiasi server a spedire a nome del dominio.', spfs, 'SPF che autorizza chiunque (+all)');
    else if (s.all === '?') spf = cell('warn', value, '«?all» è neutro: non protegge dallo spoofing. Meglio «-all» (o «~all» con DMARC attivo).', spfs, 'SPF neutro (?all)');
    else if (!s.all && !s.redirect) spf = cell('warn', value, 'Il record non termina con «all»: i server non elencati non vengono respinti.', spfs, 'SPF senza «all» finale');
    else if (lookups > SPF_MAX_LOOKUPS) spf = cell('warn', value, `Il record richiede ${lookups} ricerche DNS: oltre le ${SPF_MAX_LOOKUPS} ammesse la verifica fallisce. Vanno tolti degli include.`, spfs, `SPF con troppe ricerche DNS (${lookups})`);
    else if (m365 && reached && !reached.includes(SPF_M365)) spf = cell('warn', value, `La posta passa da Microsoft 365 ma manca «include:${SPF_M365}».`, spfs, 'SPF senza Microsoft 365');
    else spf = cell('ok', value, null, spfs);
  }

  // DKIM
  let dk: DnsCell;
  const s1 = d.dkim.selector1;
  const s2 = d.dkim.selector2;
  const cnames = [...s1.records, ...s2.records].map(dnsHost);
  if (s1.error || s2.error) dk = unread(s1.error ?? s2.error ?? '');
  else if (dkim === undefined) {
    dk = s1.records.length && s2.records.length ? cell('ok', 'CNAME presenti', 'Exchange non letto: non si sa se la firma è attiva.', cnames) : cell('warn', 'CNAME assenti', 'Mancano i CNAME selector1/selector2._domainkey: la firma DKIM non è configurata.', cnames, 'DKIM non configurato');
  } else if (!dkim || !dkim.enabled) {
    dk = cell('warn', 'non attivo', 'La firma DKIM non è attiva in Exchange per questo dominio: si attiva da Defender › Criteri › Autenticazione posta › DKIM.', cnames, 'DKIM non attivo');
  } else {
    const expected = [dkim.selector1, dkim.selector2].filter((x): x is string => !!x).map(dnsHost);
    const missing = expected.filter((e) => !cnames.includes(e));
    if (!cnames.length) dk = cell('warn', 'CNAME assenti', 'DKIM è attivo in Exchange ma i CNAME non sono più nel DNS: la firma smetterà di essere valida.', cnames, 'DKIM attivo ma CNAME spariti dal DNS');
    else if (missing.length) dk = cell('warn', 'CNAME diversi', `I CNAME nel DNS non puntano a quelli di Exchange (atteso: ${missing.join(', ')}).`, cnames, 'CNAME di DKIM diversi da quelli di Exchange');
    else dk = cell('ok', 'attivo', null, cnames);
  }

  // DMARC
  let dmarc: DnsCell;
  const dms = d.dmarc.records.filter((t) => /^v=DMARC1(\s*;|\s*$)/i.test(t.trim()));
  if (d.dmarc.error) dmarc = unread(d.dmarc.error);
  else if (!dms.length) dmarc = cell('warn', 'assente', 'Nessun record DMARC: chi riceve non sa cosa fare dei messaggi che falliscono SPF e DKIM.', [], 'DMARC assente');
  else if (dms.length > 1) dmarc = cell('warn', `${dms.length} record`, 'Più record DMARC: vengono ignorati tutti. Ne va lasciato uno.', dms, `${dms.length} record DMARC: vengono ignorati`);
  else {
    const m = parseDmarc(dms[0]);
    const value = `p=${m.p ?? '?'}`;
    if (m.p === 'none') dmarc = cell('warn', value, '«p=none» è solo monitoraggio: i messaggi falsi vengono comunque consegnati.', dms, 'DMARC in sola osservazione (p=none)');
    else if (m.p !== 'quarantine' && m.p !== 'reject') dmarc = cell('warn', value, 'Policy DMARC mancante o non valida.', dms, 'DMARC senza una policy valida');
    else if (m.pct != null && m.pct < 100) dmarc = cell('info', value, `La policy si applica solo al ${m.pct}% dei messaggi (pct=${m.pct}).`, dms, `DMARC applicato solo al ${m.pct}% dei messaggi`);
    else if (!m.rua) dmarc = cell('info', value, 'Manca «rua»: nessuno riceve i report su chi spedisce a nome del dominio.', dms, 'DMARC senza indirizzo per i report (rua)');
    else dmarc = cell('ok', value, null, dms);
  }

  const cells = [mx, spf, dk, dmarc];
  let status: CellStatus = cells.every((c) => c.status === 'nd') ? 'nd' : 'ok';
  for (const c of cells) if (c.status !== 'nd' && status !== 'nd' && SEVERITY_RANK[c.status] > SEVERITY_RANK[status]) status = c.status;
  return { mx, spf, dkim: dk, dmarc, status };
}
