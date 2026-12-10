// «Cosa è cambiato»: confronto tra due aggiornamenti dello stesso cliente.
// Si confrontano i dati grezzi, non le valutazioni: un nuovo Global Admin o un nuovo inoltro vanno visti
// anche se nessuna regola li segnala. Una parte non letta in uno dei due aggiornamenti non si confronta
// (altrimenti un permesso negato sembrerebbe «tutto rimosso»).
// TypeScript puro, testato in changes.test.ts.
import type { MailboxSnapshot, RawMailbox, TenantSnapshot } from './raw';
import { skuName } from './licenses';
import { dnsHost, spfRecords } from './dns';

export interface Change {
  /** warn = da guardare (tocca la sicurezza o la consegna della posta); info = per conoscenza. */
  sev: 'info' | 'warn';
  area: 'caselle' | 'licenze' | 'tenant';
  text: string;
}

export interface ChangeSet {
  /** Data dell'aggiornamento con cui si confronta. */
  since: string;
  items: Change[];
}

/**
 * Con quale aggiornamento confrontare: l'ultimo di almeno 20 ore prima, così due aggiornamenti a
 * pochi minuti di distanza non nascondono ciò che è cambiato da ieri.
 */
export const BASELINE_MIN_AGE_MS = 20 * 3_600_000;

/** Elementi presenti in uno solo dei due elenchi, e coppie presenti in entrambi. */
function match<T>(prev: T[], cur: T[], id: (x: T) => string) {
  const before = new Map(prev.map((x) => [id(x), x]));
  const after = new Map(cur.map((x) => [id(x), x]));
  return {
    added: cur.filter((x) => !before.has(id(x))),
    removed: prev.filter((x) => !after.has(id(x))),
    kept: cur.flatMap((x) => {
      const old = before.get(id(x));
      return old ? [[old, x] as const] : [];
    }),
  };
}

const forwardTo = (m: RawMailbox) => m.forwardingSmtp?.replace(/^smtp:/i, '') || m.forwarding?.smtp || m.forwarding?.name || null;
const lastSegment = (s: string | null) => s?.split(/[\\/]/).pop()?.trim() || null;

export function mailboxChanges(prev: MailboxSnapshot, cur: MailboxSnapshot): Change[] {
  const out: Change[] = [];
  const add = (sev: Change['sev'], text: string) => out.push({ sev, area: 'caselle', text });
  const { added, removed, kept } = match(prev.exo.mailboxes, cur.exo.mailboxes, (m) => m.id);

  for (const m of added) add('info', `Nuova casella: ${m.name} (${m.address})`);
  for (const m of removed) add('info', `Casella non più presente: ${m.name} (${m.address})`);
  for (const [a, b] of kept) {
    const from = forwardTo(a);
    const to = forwardTo(b);
    if (to && !from) add('warn', `Nuovo inoltro su ${b.name}: verso ${to}`);
    else if (to && from && to.toLowerCase() !== from.toLowerCase()) add('warn', `Inoltro di ${b.name} cambiato: da ${from} a ${to}`);
    else if (!to && from) add('info', `Inoltro tolto da ${b.name} (era verso ${from})`);

    if (a.type !== b.type) add('info', `${b.name} è diventata una casella ${b.type === 'SharedMailbox' ? 'condivisa' : 'utente'}`);
    if (a.archive !== b.archive) add('info', `Archivio ${b.archive ? 'attivato' : 'disattivato'} su ${b.name}`);
    if (a.litigationHold !== b.litigationHold) add('info', `Litigation Hold ${b.litigationHold ? 'attivato' : 'tolto'} su ${b.name}`);
    if (a.retentionHold !== b.retentionHold) add('info', `Retention Hold ${b.retentionHold ? 'attivato' : 'tolto'} su ${b.name}`);
    if (a.elcDisabled !== b.elcDisabled) add(b.elcDisabled ? 'warn' : 'info', `Elaborazione dell’archiviazione ${b.elcDisabled ? 'disattivata' : 'riattivata'} su ${b.name}`);
    const polA = lastSegment(a.retentionPolicy);
    const polB = lastSegment(b.retentionPolicy);
    if (polA !== polB) add('info', `Policy di conservazione di ${b.name}: da ${polA ?? 'predefinita'} a ${polB ?? 'predefinita'}`);
  }
  return out;
}

export function tenantChanges(prev: TenantSnapshot, cur: TenantSnapshot): Change[] {
  const out: Change[] = [];
  const add = (sev: Change['sev'], area: Change['area'], text: string) => out.push({ sev, area, text });
  const a = prev.graph;
  const b = cur.graph;

  // ---- identità ----
  if (a.admins && b.admins) {
    const { added, removed } = match(a.admins, b.admins, (x) => x.id);
    for (const x of added) add('warn', 'tenant', `Nuovo Global Admin: ${x.upn}`);
    for (const x of removed) add('info', 'tenant', `Non è più Global Admin: ${x.upn}`);
  }
  if (a.securityDefaults != null && b.securityDefaults != null && a.securityDefaults !== b.securityDefaults)
    add(b.securityDefaults ? 'info' : 'warn', 'tenant', `Security Defaults ${b.securityDefaults ? 'attivati' : 'disattivati'}`);
  if (a.caPolicies && b.caPolicies) {
    const { added, removed, kept } = match(a.caPolicies, b.caPolicies, (x) => x.id);
    for (const x of added) add('info', 'tenant', `Nuova policy di accesso condizionale: ${x.name}${x.state === 'enabled' ? '' : ' (non attiva)'}`);
    for (const x of removed) add('warn', 'tenant', `Policy di accesso condizionale eliminata: ${x.name}`);
    for (const [x, y] of kept) {
      if (x.state === y.state) continue;
      if (y.state === 'enabled') add('info', 'tenant', `Policy di accesso condizionale attivata: ${y.name}`);
      else if (x.state === 'enabled') add('warn', 'tenant', `Policy di accesso condizionale non più attiva: ${y.name}`);
    }
  }
  if (a.mfa && b.mfa) {
    for (const [x, y] of match(a.mfa, b.mfa, (m) => m.id).kept) {
      if (x.registered && !y.registered) add('warn', 'tenant', `${y.upn} non ha più metodi MFA registrati`);
      else if (!x.registered && y.registered) add('info', 'tenant', `${y.upn} ha registrato la MFA`);
    }
  }
  if (a.apps && b.apps) {
    const scopes = (x: (typeof b.apps)[number]) => [...x.adminScopes, ...x.userScopes];
    const { added, removed, kept } = match(a.apps, b.apps, (x) => x.appId);
    for (const x of added) add('warn', 'tenant', `Nuova app di terze parti: ${x.name} (${scopes(x).join(', ') || 'nessun permesso'})`);
    for (const x of removed) add('info', 'tenant', `App di terze parti rimossa: ${x.name}`);
    for (const [x, y] of kept) {
      const had = new Set(scopes(x));
      const gained = [...new Set(scopes(y))].filter((s) => !had.has(s));
      if (gained.length) add('warn', 'tenant', `${y.name} ha ricevuto nuovi permessi: ${gained.join(', ')}`);
    }
  }
  if (a.domains && b.domains) {
    const { added, removed } = match(a.domains, b.domains, (d) => d.name.toLowerCase());
    for (const d of added) add('info', 'tenant', `Nuovo dominio: ${d.name}`);
    for (const d of removed) add('info', 'tenant', `Dominio rimosso: ${d.name}`);
  }

  // ---- utenti e licenze ----
  const names = new Map((b.skus ?? a.skus ?? []).map((s) => [s.skuId, skuName(s.part)]));
  const sku = (id: string) => names.get(id) ?? id;
  if (a.users && b.users) {
    const { added, removed, kept } = match(a.users, b.users, (u) => u.id);
    for (const u of added) add('info', 'tenant', `Nuovo ${u.guest ? 'ospite' : 'utente'}: ${u.name} (${u.upn})`);
    for (const u of removed) add('info', 'tenant', `Utente eliminato: ${u.name} (${u.upn})`);
    for (const [x, y] of kept) {
      if (x.enabled !== y.enabled) add('info', 'tenant', `Account ${y.enabled ? 'riattivato' : 'disattivato'}: ${y.name}`);
      const had = new Set(x.licenses.map((l) => l.skuId));
      const has = new Set(y.licenses.map((l) => l.skuId));
      const gained = [...has].filter((s) => !had.has(s)).map(sku);
      const lost = [...had].filter((s) => !has.has(s)).map(sku);
      if (gained.length) add('info', 'licenze', `${y.name}: assegnata ${gained.join(', ')}`);
      if (lost.length) add('info', 'licenze', `${y.name}: tolta ${lost.join(', ')}`);
    }
  }
  if (a.skus && b.skus) {
    const { added, removed, kept } = match(a.skus, b.skus, (s) => s.skuId);
    for (const s of added) add('info', 'licenze', `Nuovo abbonamento: ${skuName(s.part)} (${s.enabled + s.warning} licenze)`);
    for (const s of removed) add('warn', 'licenze', `Abbonamento non più presente: ${skuName(s.part)}`);
    for (const [x, y] of kept) {
      const before = x.enabled + x.warning;
      const after = y.enabled + y.warning;
      if (before !== after) add('info', 'licenze', `${skuName(y.part)}: licenze da ${before} a ${after}`);
      if (x.status !== y.status) add(y.status === 'Enabled' ? 'info' : 'warn', 'licenze', `${skuName(y.part)}: stato da ${x.status} a ${y.status}`);
    }
  }

  // ---- posta (Exchange) ----
  const ea = prev.exo;
  const eb = cur.exo;
  if (ea && eb) {
    if (ea.smtpAuthDisabled != null && eb.smtpAuthDisabled != null && ea.smtpAuthDisabled !== eb.smtpAuthDisabled)
      add(eb.smtpAuthDisabled ? 'info' : 'warn', 'tenant', `SMTP AUTH ${eb.smtpAuthDisabled ? 'disattivato' : 'riattivato'} per il tenant`);
    if (ea.unifiedAudit != null && eb.unifiedAudit != null && ea.unifiedAudit !== eb.unifiedAudit)
      add(eb.unifiedAudit ? 'info' : 'warn', 'tenant', `Audit log unificato ${eb.unifiedAudit ? 'attivato' : 'disattivato'}`);
    if (ea.outboundSpam && eb.outboundSpam) {
      for (const [x, y] of match(ea.outboundSpam, eb.outboundSpam, (p) => p.name).kept) {
        if (x.autoForwarding !== y.autoForwarding)
          add(y.autoForwarding === 'On' ? 'warn' : 'info', 'tenant', `Inoltro automatico esterno (policy «${y.name}»): da ${x.autoForwarding} a ${y.autoForwarding}`);
      }
    }
    if (ea.dkim && eb.dkim) {
      for (const [x, y] of match(ea.dkim, eb.dkim, (d) => d.domain.toLowerCase()).kept) {
        if (x.enabled !== y.enabled) add(y.enabled ? 'info' : 'warn', 'tenant', `Firma DKIM ${y.enabled ? 'attivata' : 'disattivata'} per ${y.domain}`);
      }
    }
  }

  // ---- DNS ----
  const same = (x: string[], y: string[]) => x.length === y.length && x.slice().sort().join('\n') === y.slice().sort().join('\n');
  for (const [x, y] of match(prev.dns, cur.dns, (d) => d.domain.toLowerCase()).kept) {
    const changed: string[] = [];
    if (!x.mx.error && !y.mx.error && !same(x.mx.records.map((r) => dnsHost(r.exchange)), y.mx.records.map((r) => dnsHost(r.exchange)))) changed.push('MX');
    if (!x.txt.error && !y.txt.error && !same(spfRecords(x.txt.records), spfRecords(y.txt.records))) changed.push('SPF');
    if (!x.dmarc.error && !y.dmarc.error && !same(x.dmarc.records, y.dmarc.records)) changed.push('DMARC');
    const cnames = (d: typeof x) => [...d.dkim.selector1.records, ...d.dkim.selector2.records].map(dnsHost);
    if (!x.dkim.selector1.error && !x.dkim.selector2.error && !y.dkim.selector1.error && !y.dkim.selector2.error && !same(cnames(x), cnames(y))) changed.push('DKIM');
    if (changed.length) add('warn', 'tenant', `DNS di ${y.domain}: ${changed.join(', ')} ${changed.length === 1 ? 'cambiato' : 'cambiati'}`);
  }

  return out;
}
