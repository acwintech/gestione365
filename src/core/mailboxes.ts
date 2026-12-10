// Regole di valutazione delle caselle. Porting di legacy/Report-M365Mailbox.ps1
// (Get-TenantMailboxReport, sezione «Valutazione»), più i controlli nuovi del piano.
// TypeScript puro: niente Electron, niente rete. Testato in mailboxes.test.ts.
import type { ExoRaw, GraphRaw, MailboxSnapshot, RawMailbox, RawPolicy, RawTag } from './raw';
import { licenseFromCapabilities, licenseFromGraph, type ExchangeLicense } from './licenses';
import { acceptanceFor, type Accepted, type AcceptedIssues } from './accept';
import { trend, type MailboxHistory, type Trend } from './trend';
import { mailboxChanges, type ChangeSet } from './changes';
import { SEVERITY_RANK, type Severity } from './severity';

export { SEVERITY_RANK, type Severity };

/**
 * Tutti i codici delle segnalazioni di una casella. Chi ne dipende altrove (es. «Sistema» in fixes.ts) li
 * prende da qui: un codice rinominato o nuovo diventa un errore di compilazione, non un pulsante che sparisce.
 */
export const MAILBOX_ISSUE_CODES = [
  'primary-full',
  'primary-high',
  'recoverable-high',
  'fill-soon',
  'no-archive-full',
  'no-archive',
  'elc-disabled',
  'retention-hold',
  'policy-unresolved',
  'no-archive-rule',
  'archive-rule-long',
  'elc-never',
  'elc-stale',
  'archive-full',
  'archive-high',
  'archive-limit',
  'archive-fill-soon',
  'shared-license',
  'forward-external',
  'forward-internal',
  'shared-signin',
  'disabled-licensed',
  'user-no-license',
  'inactive',
] as const;
export type MailboxIssueCode = (typeof MAILBOX_ISSUE_CODES)[number];

/** `C`: i codici possibili per chi la produce (caselle, licenze). */
export interface Issue<C extends string = string> {
  sev: Exclude<Severity, 'ok'>;
  code: C;
  text: string;
  /** Chiave stabile della segnalazione, per accettarla: «mailbox:<id>:<codice>». */
  key: string;
  /** Impronta del fatto segnalato: se cambia, un'accettazione precedente non vale più. */
  fp: string;
  /** Accettata con nota: resta in elenco ma non conta nello stato. */
  accepted?: Accepted;
}

export interface IssueList<C extends string = string> {
  issues: Issue<C>[];
  /** `fp`: il fatto accettato, se può cambiare; `sub`: distingue più segnalazioni con lo stesso codice. */
  add: (sev: Issue['sev'], code: C, text: string, fp?: string, sub?: string) => void;
}

/** Raccoglie le segnalazioni di una riga (casella, utente, abbonamento) e vi applica le accettazioni. */
export function issueList<C extends string>(prefix: string, accepted: AcceptedIssues | undefined): IssueList<C> {
  const issues: Issue<C>[] = [];
  const add: IssueList<C>['add'] = (sev, code, text, fp = '', sub = '') => {
    const key = `${prefix}:${code}${sub && `:${sub}`}`;
    issues.push({ sev, code, text, key, fp, accepted: acceptanceFor(accepted, key, fp) });
  };
  return { issues, add };
}

/** Ordina dalla più grave (le accettate in fondo) e restituisce lo stato: la più grave ancora aperta. */
export function settle(issues: Issue[]): Severity {
  issues.sort((a, b) => Number(!!a.accepted) - Number(!!b.accepted) || SEVERITY_RANK[b.sev] - SEVERITY_RANK[a.sev]);
  return issues.find((i) => !i.accepted)?.sev ?? 'ok';
}

export interface Thresholds {
  warn: number; //        % di occupazione per «attenzione»
  crit: number; //        % per «critico»
  elcMaxDays: number; //  il Managed Folder Assistant gira almeno ogni 7 giorni: oltre = anomalia
  inactiveDays: number; // casella o utente senza attività
  fillDays: number; //    «si riempie presto»: stima di riempimento entro questi giorni
}
export const DEFAULT_THRESHOLDS: Thresholds = { warn: 80, crit: 90, elcMaxDays: 10, inactiveDays: 90, fillDays: 90 };

const THRESHOLD_LIMITS: Record<keyof Thresholds, [min: number, max: number, label: string]> = {
  warn: [1, 99, 'La soglia di attenzione'],
  crit: [2, 100, 'La soglia critica'],
  elcMaxDays: [7, 365, 'I giorni senza archiviazione'],
  inactiveDays: [7, 730, 'I giorni di inattività'],
  fillDays: [7, 730, 'I giorni della stima di riempimento'],
};

/**
 * Soglie di un cliente: i valori dati sopra quelli predefiniti (così una soglia aggiunta in futuro
 * vale anche per chi ha già le sue). Lancia un errore leggibile se un valore non è accettabile.
 */
export function resolveThresholds(custom: Partial<Record<keyof Thresholds, unknown>> | null | undefined): Thresholds {
  const t = { ...DEFAULT_THRESHOLDS };
  for (const k of Object.keys(THRESHOLD_LIMITS) as (keyof Thresholds)[]) {
    const v = custom?.[k];
    if (v === undefined || v === null) continue;
    const [min, max, label] = THRESHOLD_LIMITS[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`${label} deve essere un numero intero tra ${min} e ${max}`);
    t[k] = v;
  }
  if (t.warn >= t.crit) throw new Error('La soglia di attenzione deve essere più bassa di quella critica');
  return t;
}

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
  issues: Issue<MailboxIssueCode>[];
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
  /** Crescita dallo storico degli aggiornamenti. null = storico insufficiente (meno di una settimana). */
  growth: { primary: Trend | null; archive: Trend | null };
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
  /** Segnalazioni accettate con nota (non contano negli stati qui sopra). */
  accepted: number;
  /** Crescita complessiva delle caselle principali, in byte al mese. null = storico insufficiente. */
  growthPerMonth: number | null;
  /** Caselle o archivi che di questo passo si riempiono entro `fillDays`. */
  fillSoon: number;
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
  /** Soglie con cui è stato valutato (quelle del cliente). */
  thresholds: Thresholds;
  /** Cosa è cambiato rispetto a un aggiornamento precedente. null = non c'è con cosa confrontare. */
  changes: ChangeSet | null;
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
  /** Domini accettati del tenant: un inoltro verso altri è esterno. */
  domains: Set<string>;
  users: Map<string, NonNullable<GraphRaw['users']>[number]>;
  activity: Map<string, string | null> | null;
  t: Thresholds;
  now: number;
  takenAt: string;
  history: MailboxHistory | undefined;
  accepted: AcceptedIssues | undefined;
}

const gbText = (b: number) => `${(b / GB).toLocaleString('it-IT', { maximumFractionDigits: 1 })} GB`;

export function evaluateMailbox(m: RawMailbox, ctx: Context): MailboxRow {
  const { t } = ctx;
  const { issues, add } = issueList<MailboxIssueCode>(`mailbox:${m.id}`, ctx.accepted);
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
  if (fwdSmtp) forwarding = { to: fwdSmtp, external: !ctx.domains.has(domainOf(fwdSmtp)), keepCopy: m.deliverAndForward };
  else if (m.forwarding) {
    const to = m.forwarding.smtp || m.forwarding.name;
    const external = /MailContact|MailUser|GuestMailUser/i.test(m.forwarding.type) || (!!m.forwarding.smtp && !ctx.domains.has(domainOf(m.forwarding.smtp)));
    forwarding = { to, external, keepCopy: m.deliverAndForward };
  }

  const lastActivity = ctx.activity?.get(m.upn.toLowerCase()) ?? null;

  // crescita: lo storico più la rilevazione di questo aggiornamento, se non c'è già
  const past = ctx.history?.get(m.id) ?? [];
  const points = past.some((h) => h.t === ctx.takenAt) ? past : [...past, { t: ctx.takenAt, primary: m.primaryBytes, archive: m.archiveBytes }];
  const at = Date.parse(ctx.takenAt);
  const growth: MailboxRow['growth'] = {
    primary: trend(points.map((h) => ({ t: h.t, bytes: h.primary })), m.primaryQuota, at),
    archive: archive ? trend(points.map((h) => ({ t: h.t, bytes: h.archive })), archive.quota, at) : null,
  };
  /** «tra 75 giorni (23/02/2027): cresce di 3 GB al mese» */
  const forecast = (g: Trend) => `tra ${g.daysToFull} giorni (${new Date(g.fullAt!).toLocaleDateString('it-IT')}): cresce di ${gbText(g.perMonth)} al mese`;

  // ---- regole dello script originale ----
  if (p != null) {
    if (p >= t.crit) add('crit', 'primary-full', `Casella principale al ${p}%`);
    else if (p >= t.warn) add('warn', 'primary-high', `Casella principale al ${p}%`);
  }
  if (recoverable.pct != null && recoverable.pct >= t.warn) add('warn', 'recoverable-high', `Elementi ripristinabili al ${recoverable.pct}%`);
  // sopra la soglia critica lo dice già «primary-full»: la stima serve prima
  const gp = growth.primary;
  if (gp?.daysToFull != null && gp.daysToFull <= t.fillDays && (p ?? 0) < t.crit) add('warn', 'fill-soon', `Di questo passo la casella si riempie ${forecast(gp)}`);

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
    const ga = growth.archive;
    if (!autoExp && ga?.daysToFull != null && ga.daysToFull <= t.fillDays && (ap ?? 0) < t.crit) add('warn', 'archive-fill-soon', `Di questo passo l’archivio si riempie ${forecast(ga)}`);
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
    if (forwarding.external) add('warn', 'forward-external', `Inoltro automatico verso un indirizzo esterno: ${forwarding.to}`, forwarding.to.toLowerCase());
    else add('info', 'forward-internal', `Inoltro attivo verso ${forwarding.to}`, forwarding.to.toLowerCase());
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

  const status = settle(issues);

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
    growth,
  };
}

export interface EvaluateOptions {
  thresholds?: Thresholds;
  now?: number;
  /** Rilevazioni precedenti delle caselle: senza, niente crescita né stima di riempimento. */
  history?: MailboxHistory;
  accepted?: AcceptedIssues;
  /** Aggiornamento con cui confrontare per «cosa è cambiato». */
  previous?: MailboxSnapshot | null;
}

export function evaluate(snap: MailboxSnapshot, opts: EvaluateOptions = {}): MailboxReport {
  const { exo, graph } = snap;
  const t = opts.thresholds ?? DEFAULT_THRESHOLDS;
  const list = buildPolicies(exo.tags, exo.policies);
  const policies = new Map(list.map((p) => [p.name, p]));
  const ctx: Context = {
    exo,
    graph,
    policies,
    defaultPolicy: list.find((p) => p.isDefault),
    domains: new Set(exo.acceptedDomains.map((d) => d.toLowerCase())),
    users: new Map((graph.users ?? []).map((u) => [u.id, u])),
    activity: graph.usage && !graph.concealed ? new Map(graph.usage.map((u) => [u.upn.toLowerCase(), u.lastActivity])) : null,
    t,
    now: opts.now ?? Date.now(),
    takenAt: snap.takenAt,
    history: opts.history,
    accepted: opts.accepted,
  };
  const rows = exo.mailboxes.map((m) => evaluateMailbox(m, ctx));
  for (const r of rows) {
    const p = r.policy.name ? policies.get(r.policy.name) : undefined;
    if (p) p.mailboxCount++;
  }

  const summary: MailboxSummary = { total: rows.length, users: 0, shared: 0, usedBytes: 0, archiveBytes: 0, archives: 0, crit: 0, warn: 0, info: 0, ok: 0, accepted: 0, growthPerMonth: null, fillSoon: 0 };
  for (const r of rows) {
    summary[r.type === 'shared' ? 'shared' : 'users']++;
    summary.usedBytes += r.primary.bytes ?? 0;
    if (r.archive) {
      summary.archives++;
      summary.archiveBytes += r.archive.bytes ?? 0;
    }
    summary[r.status]++;
    summary.accepted += r.issues.filter((i) => i.accepted).length;
    if (r.growth.primary) summary.growthPerMonth = (summary.growthPerMonth ?? 0) + r.growth.primary.perMonth;
    if (r.issues.some((i) => !i.accepted && (i.code === 'fill-soon' || i.code === 'archive-fill-soon'))) summary.fillSoon++;
  }

  const notes = [...exo.warnings, ...graph.errors.map((e) => `Graph: ${e}`)];
  if (graph.concealed) notes.push('I report di utilizzo hanno i nomi anonimizzati: l’ultima attività delle caselle non è disponibile. Si disattiva da Admin Center › Impostazioni › Impostazioni organizzazione › Report.');
  if (rows.some((r) => r.elc.state === 'nd')) notes.push('Ultima elaborazione non leggibile su alcune caselle: serve il ruolo Exchange Administrator (con la sola lettura Export-MailboxDiagnosticLogs è negato).');
  if (!graph.users) notes.push('Utenti e licenze da Graph non disponibili: i controlli su licenze e account sono parziali.');

  const changes = opts.previous ? { since: opts.previous.takenAt, items: mailboxChanges(opts.previous, snap) } : null;
  return { takenAt: snap.takenAt, durationMs: snap.durationMs, org: exo.org, rows, policies: list, summary, notes, thresholds: t, changes };
}
