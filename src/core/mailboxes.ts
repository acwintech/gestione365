// Regole di valutazione delle caselle. Porting di legacy/Report-M365Mailbox.ps1
// (Get-TenantMailboxReport, sezione «Valutazione»), più i controlli nuovi del piano.
// TypeScript puro: niente Electron, niente rete. Testato in mailboxes.test.ts.
import type { ExoRaw, GraphRaw, MailboxSnapshot, RawMailbox, RawPolicy, RawTag } from './raw';
import { licenseFromCapabilities, licenseFromGraph, type ExchangeLicense } from './licenses';

export type Severity = 'ok' | 'info' | 'warn' | 'crit';
export const SEVERITY_RANK: Record<Severity, number> = { ok: 0, info: 1, warn: 2, crit: 3 };

export interface Issue {
  sev: Exclude<Severity, 'ok'>;
  code: string;
  text: string;
}

export interface Thresholds {
  warn: number; //        % di occupazione per «attenzione»
  crit: number; //        % per «critico»
  elcMaxDays: number; //  il Managed Folder Assistant gira almeno ogni 7 giorni: oltre = anomalia
  inactiveDays: number; // casella utente senza attività
}
export const DEFAULT_THRESHOLDS: Thresholds = { warn: 80, crit: 90, elcMaxDays: 10, inactiveDays: 90 };

const GB = 1024 ** 3;
const MB = 1024 ** 2;
/** Con l'auto-expanding Exchange aggiunge archivi ausiliari fino a 1,5 TB: la % si calcola lì. */
export const AUTO_EXPANDING_LIMIT = 1.5 * 1024 ** 4;
/** Una condivisa senza licenza può arrivare a 50 GB e non può avere archivio. */
const SHARED_FREE_LIMIT = 50 * GB;

export interface TagView {
  name: string;
  type: string;
  action: string;
  days: number | null;
  enabled: boolean;
  found: boolean;
}

export interface PolicyView {
  name: string;
  isDefault: boolean;
  tags: TagView[];
  /** Tag che spostano in archivio tutta la casella (tipo All): automatici. */
  defaultArchive: TagView[];
  /** Tag personali di archivio: valgono solo se l'utente li applica. */
  personalArchive: TagView[];
  unresolved: number;
  mailboxCount: number;
}

export interface Usage {
  bytes: number | null;
  quota: number | null;
  pct: number | null;
}

export interface MailboxRow {
  id: string;
  name: string;
  address: string;
  upn: string;
  type: 'user' | 'shared';
  status: Severity;
  issues: Issue[];
  items: number | null;
  primary: Usage;
  recoverable: Usage;
  archive: (Usage & { items: number | null; autoExpanding: boolean }) | null;
  policy: { label: string; name: string | null; implicit: boolean };
  archiveRule: string;
  elc: {
    state: 'ok' | 'stale' | 'never' | 'nd' | 'none'; // none = senza archivio, non serve
    lastRun: string | null;
    daysAgo: number | null;
    archivedLastRun: number | null;
    error: string | null;
  };
  holds: { retention: boolean; litigation: boolean; elcDisabled: boolean };
  license: ExchangeLicense | null;
  accountEnabled: boolean | null;
  forwarding: { to: string; external: boolean; keepCopy: boolean } | null;
  lastActivity: string | null;
}

export interface MailboxSummary {
  total: number;
  users: number;
  shared: number;
  usedBytes: number;
  archiveBytes: number;
  archives: number;
  crit: number;
  warn: number;
  info: number;
  ok: number;
}

export interface MailboxReport {
  takenAt: string;
  durationMs: number;
  org: ExoRaw['org'];
  rows: MailboxRow[];
  policies: PolicyView[];
  summary: MailboxSummary;
  /** Avvisi sulla raccolta: Graph non disponibile, nomi anonimizzati, tag non letti... */
  notes: string[];
}

// ---------- utilità ----------

/** «nome», «GUID» o «.../tenant/nome» → ultimo segmento (come Get-NameKey dello script). */
export function nameKey(x: string | null | undefined): string | null {
  if (x == null) return null;
  let s = String(x).trim();
  if (/[\\/]/.test(s)) s = s.split(/[\\/]/).pop()!.trim();
  return s || null;
}

export function pct(used: number | null, quota: number | null): number | null {
  if (used == null || quota == null || quota <= 0) return null;
  return Math.round((used / quota) * 1000) / 10;
}

const usage = (bytes: number | null, quota: number | null): Usage => ({ bytes, quota, pct: pct(bytes, quota) });

const domainOf = (addr: string) => addr.replace(/^smtp:/i, '').split('@')[1]?.toLowerCase() ?? '';

// ---------- policy ----------

export function buildPolicies(tags: RawTag[], policies: RawPolicy[]): PolicyView[] {
  const index = new Map<string, RawTag>();
  for (const t of tags) for (const k of t.keys) {
    const key = nameKey(k);
    if (key) index.set(key, t);
  }
  return policies.map((p) => {
    const list: TagView[] = p.links.map((l) => {
      const t = index.get(nameKey(l) ?? '');
      return t
        ? { name: t.name, type: t.type, action: t.action, days: t.days || null, enabled: t.enabled, found: true }
        : { name: l, type: '', action: '', days: null, enabled: false, found: false };
    });
    const arch = list.filter((t) => t.found && t.enabled && t.action === 'MoveToArchive');
    return {
      name: p.name,
      isDefault: p.isDefault,
      tags: list,
      defaultArchive: arch.filter((t) => t.type === 'All'),
      personalArchive: arch.filter((t) => t.type === 'Personal'),
      unresolved: list.filter((t) => !t.found).length,
      mailboxCount: 0,
    };
  });
}

// ---------- valutazione ----------

interface Context {
  exo: ExoRaw;
  graph: GraphRaw;
  policies: Map<string, PolicyView>;
  defaultPolicy: PolicyView | undefined;
  accepted: Set<string>;
  users: Map<string, NonNullable<GraphRaw['users']>[number]>;
  activity: Map<string, string | null> | null;
  t: Thresholds;
  now: number;
}

export function evaluateMailbox(m: RawMailbox, ctx: Context): MailboxRow {
  const { t } = ctx;
  const issues: Issue[] = [];
  const add = (sev: Issue['sev'], code: string, text: string) => issues.push({ sev, code, text });
  const shared = m.type === 'SharedMailbox';

  const primary = usage(m.primaryBytes, m.primaryQuota);
  const recoverable = usage(m.recovBytes, m.recovQuota);
  const p = primary.pct;

  // archivio
  const autoExp = m.autoExpanding || ctx.exo.org.autoExpandingArchive;
  const archive = m.archive
    ? { ...usage(m.archiveBytes, autoExp ? AUTO_EXPANDING_LIMIT : m.archiveQuota), items: m.archiveItems, autoExpanding: autoExp }
    : null;

  // policy: senza policy esplicita vale la predefinita del tenant
  const polName = nameKey(m.retentionPolicy);
  const pol = polName ? ctx.policies.get(polName) : ctx.defaultPolicy;
  const policy = {
    label: polName ?? (ctx.defaultPolicy ? `${ctx.defaultPolicy.name} (predefinita, implicita)` : 'nessuna'),
    name: pol?.name ?? null,
    implicit: !polName && !!ctx.defaultPolicy,
  };
  const defArch = pol?.defaultArchive ?? [];
  const archiveRule = defArch.length
    ? 'archivio ' + defArch.map((x) => (x.days ? `dopo ${x.days} gg` : 'mai')).join(', ')
    : pol?.personalArchive.length
      ? 'solo tag personali'
      : pol
        ? 'nessuna regola di archivio'
        : '';

  // Managed Folder Assistant
  const elc: MailboxRow['elc'] = { state: 'none', lastRun: null, daysAgo: null, archivedLastRun: null, error: null };
  if (m.archive && m.elc) {
    elc.error = m.elc.error;
    elc.archivedLastRun = m.elc.archivedLastRun;
    if (m.elc.error) elc.state = 'nd';
    else if (!m.elc.lastRun) elc.state = 'never';
    else {
      elc.lastRun = m.elc.lastRun;
      elc.daysAgo = Math.floor((ctx.now - Date.parse(m.elc.lastRun)) / 86_400_000);
      elc.state = elc.daysAgo > t.elcMaxDays ? 'stale' : 'ok';
    }
  }

  // licenza: Graph se c'è l'utente, altrimenti (solo condivise) le capability di Exchange
  const gUser = ctx.users.get(m.id);
  let license: ExchangeLicense | null = null;
  if (gUser && ctx.graph.skus) license = licenseFromGraph(gUser, ctx.graph.skus);
  else if (shared && m.capabilities) license = licenseFromCapabilities(m.capabilities, m.primaryQuota);

  // inoltro
  let forwarding: MailboxRow['forwarding'] = null;
  const fwdSmtp = m.forwardingSmtp?.replace(/^smtp:/i, '') || null;
  if (fwdSmtp) forwarding = { to: fwdSmtp, external: !ctx.accepted.has(domainOf(fwdSmtp)), keepCopy: m.deliverAndForward };
  else if (m.forwarding) {
    const to = m.forwarding.smtp || m.forwarding.name;
    const external = /MailContact|MailUser|GuestMailUser/i.test(m.forwarding.type) || (!!m.forwarding.smtp && !ctx.accepted.has(domainOf(m.forwarding.smtp)));
    forwarding = { to, external, keepCopy: m.deliverAndForward };
  }

  const lastActivity = ctx.activity?.get(m.upn.toLowerCase()) ?? null;

  // ---- regole dello script originale ----
  if (p != null) {
    if (p >= t.crit) add('crit', 'primary-full', `Casella principale al ${p}%`);
    else if (p >= t.warn) add('warn', 'primary-high', `Casella principale al ${p}%`);
  }
  if (recoverable.pct != null && recoverable.pct >= t.warn) add('warn', 'recoverable-high', `Elementi ripristinabili al ${recoverable.pct}%`);

  if (!archive) {
    if (p != null && p >= t.warn) add('crit', 'no-archive-full', 'Archivio non attivo con casella quasi piena');
    else if (p != null && p >= 50) add('info', 'no-archive', 'Archivio non attivo');
  } else {
    if (m.elcDisabled) add('crit', 'elc-disabled', "Elaborazione MRM disattivata (ElcProcessingDisabled): l'archiviazione non gira");
    if (m.retentionHold) add('warn', 'retention-hold', 'Retention Hold attivo: archiviazione sospesa');
    if (pol && pol.unresolved) add('warn', 'policy-unresolved', `Policy «${pol.name}»: ${pol.unresolved} tag non letti, la regola di archivio potrebbe essere incompleta`);
    if (!defArch.length) add('info', 'no-archive-rule', `La policy «${policy.label}» non sposta in archivio per anzianità (resta solo l'auto-archiving a soglia)`);
    else if (p != null && p >= t.warn) add('info', 'archive-rule-long', 'Archivio attivo ma casella comunque piena: valutare una regola di archiviazione più breve');
    if (elc.state === 'never' && (m.primaryBytes ?? 0) > 10 * MB) add('warn', 'elc-never', 'Archiviazione mai eseguita su questa casella');
    if (elc.state === 'stale') add('warn', 'elc-stale', `Ultima elaborazione archivio ${elc.daysAgo} giorni fa`);
    const ap = archive.pct;
    if (ap != null) {
      if (ap >= t.crit && !autoExp) add('crit', 'archive-full', `Archivio al ${ap}% senza auto-expanding`);
      else if (ap >= t.warn && !autoExp) add('warn', 'archive-high', `Archivio al ${ap}% senza auto-expanding`);
      else if (ap >= t.warn) add('crit', 'archive-limit', `Archivio auto-expanding al ${ap}% del limite massimo di 1,5 TB`);
    }
  }

  // Condivise: senza licenza max 50 GB e niente archivio.
  if (shared && license && (archive || (m.primaryBytes ?? 0) > SHARED_FREE_LIMIT)) {
    const missing: string[] = [];
    if ((m.primaryBytes ?? 0) > SHARED_FREE_LIMIT && !license.plan2) missing.push('oltre 50 GB serve Exchange Plan 2');
    if (archive && !(license.plan2 || license.archiving)) missing.push("l'archivio richiede Exchange Plan 2 o Exchange Online Archiving");
    if (missing.length) add('crit', 'shared-license', `Condivisa senza licenza adeguata (rilevata: ${license.label}): ${missing.join('; ')}`);
  }

  // ---- controlli nuovi ----
  if (forwarding) {
    if (forwarding.external) add('warn', 'forward-external', `Inoltro automatico verso un indirizzo esterno: ${forwarding.to}`);
    else add('info', 'forward-internal', `Inoltro attivo verso ${forwarding.to}`);
  }
  if (gUser) {
    if (shared && gUser.enabled) add('warn', 'shared-signin', "Condivisa con accesso diretto abilitato: ci si può entrare con la password dell'account");
    if (!shared && !gUser.enabled && gUser.licenses.length) add('warn', 'disabled-licensed', 'Account disattivato con licenza ancora assegnata');
    if (!shared && gUser.enabled && license && !license.plan1 && !license.plan2 && !license.kiosk)
      add('crit', 'user-no-license', 'Casella utente senza licenza Exchange: Exchange la disattiva dopo 30 giorni');
  }
  if (!shared && gUser?.enabled !== false && ctx.activity) {
    const days = lastActivity ? Math.floor((ctx.now - Date.parse(lastActivity)) / 86_400_000) : null;
    if (days != null && days >= t.inactiveDays) add('info', 'inactive', `Nessuna attività da ${days} giorni`);
  }

  let status: Severity = 'ok';
  for (const i of issues) if (SEVERITY_RANK[i.sev] > SEVERITY_RANK[status]) status = i.sev;
  issues.sort((a, b) => SEVERITY_RANK[b.sev] - SEVERITY_RANK[a.sev]);

  return {
    id: m.id,
    name: m.name,
    address: m.address,
    upn: m.upn,
    type: shared ? 'shared' : 'user',
    status,
    issues,
    items: m.items,
    primary,
    recoverable,
    archive,
    policy,
    archiveRule,
    elc,
    holds: { retention: m.retentionHold, litigation: m.litigationHold, elcDisabled: m.elcDisabled },
    license,
    accountEnabled: gUser ? gUser.enabled : null,
    forwarding,
    lastActivity,
  };
}

export function evaluate(snap: MailboxSnapshot, t: Thresholds = DEFAULT_THRESHOLDS, now = Date.now()): MailboxReport {
  const { exo, graph } = snap;
  const list = buildPolicies(exo.tags, exo.policies);
  const policies = new Map(list.map((p) => [p.name, p]));
  const ctx: Context = {
    exo,
    graph,
    policies,
    defaultPolicy: list.find((p) => p.isDefault),
    accepted: new Set(exo.acceptedDomains.map((d) => d.toLowerCase())),
    users: new Map((graph.users ?? []).map((u) => [u.id, u])),
    activity: graph.usage && !graph.concealed ? new Map(graph.usage.map((u) => [u.upn.toLowerCase(), u.lastActivity])) : null,
    t,
    now,
  };
  const rows = exo.mailboxes.map((m) => evaluateMailbox(m, ctx));
  for (const r of rows) {
    const p = r.policy.name ? policies.get(r.policy.name) : undefined;
    if (p) p.mailboxCount++;
  }

  const summary: MailboxSummary = { total: rows.length, users: 0, shared: 0, usedBytes: 0, archiveBytes: 0, archives: 0, crit: 0, warn: 0, info: 0, ok: 0 };
  for (const r of rows) {
    summary[r.type === 'shared' ? 'shared' : 'users']++;
    summary.usedBytes += r.primary.bytes ?? 0;
    if (r.archive) {
      summary.archives++;
      summary.archiveBytes += r.archive.bytes ?? 0;
    }
    summary[r.status]++;
  }

  const notes = [...exo.warnings, ...graph.errors.map((e) => `Graph: ${e}`)];
  if (graph.concealed) notes.push('I report di utilizzo hanno i nomi anonimizzati: l’ultima attività delle caselle non è disponibile. Si disattiva da Admin Center › Impostazioni › Impostazioni organizzazione › Report.');
  if (rows.some((r) => r.elc.state === 'nd')) notes.push('Ultima elaborazione non leggibile su alcune caselle: serve il ruolo Exchange Administrator (con la sola lettura Export-MailboxDiagnosticLogs è negato).');
  if (!graph.users) notes.push('Utenti e licenze da Graph non disponibili: i controlli su licenze e account sono parziali.');

  return { takenAt: snap.takenAt, durationMs: snap.durationMs, org: exo.org, rows, policies: list, summary, notes };
}
