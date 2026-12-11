// Regole della sezione Licenze: abbonamenti (totali, assegnate, libere, rinnovo) e licenze sprecate.
// TypeScript puro: niente Electron, niente rete. Testato in license-report.test.ts.
import { LIST_PRICES } from './list-prices';
import type { TenantSnapshot } from './raw';
import { SEVERITY_RANK, issueList, settle, type Issue, type IssueList, type MailboxReport, type Severity } from './mailboxes';
import { EXO_PLANS, skuName } from './licenses';
import type { AcceptedIssues } from './accept';

const DAY = 86_400_000;

/** Tutti i codici delle segnalazioni di utenti e abbonamenti (vedi MAILBOX_ISSUE_CODES in mailboxes.ts). */
export const LICENSE_ISSUE_CODES = [
  'sku-suspended',
  'sku-grace',
  'sku-over',
  'trial-ending',
  'sku-renewal',
  'sku-available',
  'sku-wasted',
  'license-partial',
  'license-error',
  'disabled-licensed',
  'inactive-licensed',
  'never-signed-in',
  'duplicate-exchange',
  'guest-licensed',
] as const;
export type LicenseIssueCode = (typeof LICENSE_ISSUE_CODES)[number];

export interface SubscriptionView {
  status: string;
  trial: boolean;
  total: number;
  /** Prossimo rinnovo o scadenza: Microsoft non dice quale dei due. */
  next: string | null;
  daysLeft: number | null;
}

export interface SkuRow {
  skuId: string;
  part: string;
  name: string;
  /** Licenze utilizzabili: attive più quelle in tolleranza. */
  total: number;
  assigned: number;
  available: number;
  /** In periodo di tolleranza (abbonamento scaduto) e già sospese. */
  warning: number;
  suspended: number;
  /** Abbonamento gratuito o di prova «virale»: non entra nei conti. */
  free: boolean;
  status: Severity;
  issues: Issue<LicenseIssueCode>[];
  subscriptions: SubscriptionView[];
  /** Assegnate a utenti disattivati o inattivi. */
  wasted: number;
  /** Prezzo al mese per licenza, inserito a mano. */
  price: number | null;
  /** Da dove viene il prezzo: inserito a mano o listino integrato (core/list-prices.ts). */
  priceSource: 'manual' | 'list' | null;
  monthly: number | null;
  /** Costo al mese di libere + sprecate. */
  monthlyWaste: number | null;
}

export interface LicensedUser {
  id: string;
  name: string;
  upn: string;
  enabled: boolean;
  guest: boolean;
  /** È l'account di una casella condivisa: la licenza serve alla casella, non a una persona. */
  shared: boolean;
  skus: { skuId: string; name: string; free: boolean }[];
  lastSeen: string | null;
  daysInactive: number | null;
  status: Severity;
  issues: Issue<LicenseIssueCode>[];
  monthly: number | null;
}

export interface LicenseSummary {
  /** Abbonamenti a pagamento. */
  subscriptions: number;
  total: number;
  assigned: number;
  available: number;
  /** Licenze assegnate a utenti disattivati o inattivi. */
  wasted: number;
  users: number;
  monthly: number | null;
  monthlyWaste: number | null;
  /** Abbonamenti a pagamento senza prezzo: i conti sono parziali. */
  unpriced: number;
  crit: number;
  warn: number;
  info: number;
  /** Segnalazioni accettate con nota. */
  accepted: number;
}

export interface LicenseReport {
  skus: SkuRow[];
  users: LicensedUser[];
  summary: LicenseSummary;
  /** Da dove viene «ultimo accesso»: Entra (P1), report delle caselle, oppure niente. */
  activity: 'signin' | 'mailbox' | 'none';
  /** Condivise che richiedono una licenza e non ce l'hanno (dall'ultimo aggiornamento delle caselle). */
  sharedNeedingLicense: { name: string; address: string; text: string }[];
  notes: string[];
}

export interface LicenseOptions {
  /** Prezzo al mese per licenza, per skuPartNumber. */
  prices?: Record<string, number>;
  /** Ultimo report delle caselle, se c'è: distingue le condivise e segnala quelle senza licenza. */
  mailboxes?: MailboxReport | null;
  inactiveDays?: number;
  now?: number;
  /** Segnalazioni accettate con nota: non contano negli stati né tra le licenze sprecate. */
  accepted?: AcceptedIssues;
}

const FREE_PART = /(^|_)(FREE|VIRAL|EXPLORATORY)(_|$)|^(WINDOWS_STORE|STREAM|POWER_BI_STANDARD|MICROSOFT_BUSINESS_CENTER|RIGHTSMANAGEMENT_ADHOC|POWERAPPS_DEV)$/i;
/** Gli abbonamenti gratuiti arrivano con 10.000 o più unità, o hanno un nome che lo dice. */
export const isFreeSku = (part: string, units: number) => units >= 10_000 || FREE_PART.test(part);

const bySeverity = <T extends { status: Severity; name: string }>(a: T, b: T) => SEVERITY_RANK[b.status] - SEVERITY_RANK[a.status] || a.name.localeCompare(b.name, 'it');
const euro = (n: number) => `${n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

/** Errori di assegnazione di Entra (licenseAssignmentState.error), detti in chiaro. */
const ASSIGNMENT_ERROR: Record<string, string> = {
  CountViolation: 'licenze esaurite',
  MutuallyExclusiveViolation: 'in conflitto con un’altra licenza dell’utente',
  DependencyViolation: 'manca una licenza da cui dipende',
  ProhibitedInUsageLocationViolation: 'non disponibile nel paese dell’utente',
  UniquenessViolation: 'indirizzo già usato da un altro utente',
};

export function evaluateLicenses(snap: TenantSnapshot, opts: LicenseOptions = {}): LicenseReport {
  const { graph } = snap;
  const now = opts.now ?? Date.now();
  const inactiveDays = opts.inactiveDays ?? 90;
  const prices = opts.prices ?? {};
  const notes: string[] = [];
  const daysSince = (iso: string | null | undefined) => (iso ? Math.floor((now - Date.parse(iso)) / DAY) : null);

  // ---- abbonamenti ----
  const subsBySku = new Map<string, SubscriptionView[]>();
  for (const s of graph.subscriptions ?? []) {
    if (s.status === 'Deleted') continue;
    const left = s.next ? Math.ceil((Date.parse(s.next) - now) / DAY) : null;
    const list = subsBySku.get(s.skuId) ?? [];
    list.push({ status: s.status, trial: s.trial, total: s.total, next: s.next, daysLeft: left });
    subsBySku.set(s.skuId, list);
  }

  const skuIssues = new Map<string, IssueList<LicenseIssueCode>>();
  const skus: SkuRow[] = (graph.skus ?? []).map((s) => {
    const list = issueList<LicenseIssueCode>(`sku:${s.part}`, opts.accepted);
    const { issues, add } = list;
    const total = s.enabled + s.warning;
    // il prezzo inserito a mano vince sul listino integrato
    const price = prices[s.part] ?? LIST_PRICES[s.part] ?? null;
    const priceSource = prices[s.part] != null ? 'manual' : LIST_PRICES[s.part] != null ? 'list' : null;
    const subscriptions = (subsBySku.get(s.skuId) ?? []).sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));
    if (s.suspended > 0 || s.status === 'Suspended' || s.status === 'LockedOut')
      add('crit', 'sku-suspended', `Abbonamento sospeso${s.suspended ? ` (${s.suspended} licenze)` : ''}: è scaduto e chi le usa sta perdendo l'accesso`);
    if (s.warning > 0 || s.status === 'Warning')
      add('crit', 'sku-grace', `Abbonamento scaduto, in periodo di tolleranza${s.warning ? ` (${s.warning} licenze)` : ''}: va rinnovato prima che venga sospeso`);
    if (s.consumed > total && total > 0) add('crit', 'sku-over', `${s.consumed} licenze assegnate su ${total} disponibili`);
    const soon = subscriptions.find((x) => x.status === 'Enabled' && x.daysLeft != null && x.daysLeft >= 0 && x.daysLeft <= 30);
    if (soon) {
      // l'impronta è la data: accettato questo rinnovo, il prossimo torna a farsi vedere
      const when = `tra ${soon.daysLeft} giorni (${new Date(soon.next!).toLocaleDateString('it-IT')})`;
      if (soon.trial) add('warn', 'trial-ending', `Prova gratuita in scadenza ${when}`, soon.next!);
      else add('info', 'sku-renewal', `Rinnovo o scadenza ${when}`, soon.next!);
    }
    skuIssues.set(s.skuId, list);
    return {
      skuId: s.skuId,
      part: s.part,
      name: skuName(s.part),
      total,
      assigned: s.consumed,
      available: Math.max(0, total - s.consumed),
      warning: s.warning,
      suspended: s.suspended,
      free: isFreeSku(s.part, s.enabled) || (subscriptions.length > 0 && subscriptions.every((x) => x.trial)),
      status: 'ok',
      issues,
      subscriptions,
      wasted: 0,
      price,
      priceSource,
      monthly: price != null ? price * total : null,
      monthlyWaste: null,
    };
  });
  const skuById = new Map(skus.map((s) => [s.skuId, s]));
  const rawSku = new Map((graph.skus ?? []).map((s) => [s.skuId, s]));

  // ---- utenti ----
  const mailboxActivity = graph.usage && !graph.concealed ? new Map(graph.usage.map((u) => [u.upn.toLowerCase(), u.lastActivity])) : null;
  const activity: LicenseReport['activity'] = graph.signIns ? 'signin' : mailboxActivity ? 'mailbox' : 'none';
  const sharedIds = new Set(opts.mailboxes?.rows.filter((r) => r.type === 'shared').map((r) => r.id));

  const users: LicensedUser[] = [];
  for (const u of graph.users ?? []) {
    if (!u.licenses.length) continue;
    const { issues, add } = issueList<LicenseIssueCode>(`user:${u.id}`, opts.accepted);
    const assigned = u.licenses.map((l) => skuById.get(l.skuId)).filter((s): s is SkuRow => !!s);
    const paid = assigned.filter((s) => !s.free);
    const shared = sharedIds.has(u.id);
    const lastSeen = activity === 'signin' ? (u.lastSignIn ?? null) : (mailboxActivity?.get(u.upn.toLowerCase()) ?? null);
    const days = daysSince(lastSeen);

    for (const e of u.licenseErrors) {
      const what = `${skuById.get(e.skuId)?.name ?? e.skuId}${e.byGroup ? ', da gruppo' : ''}`;
      const why = ASSIGNMENT_ERROR[e.error] ?? e.error;
      // ActiveWithError: la licenza è assegnata e funziona, solo alcuni servizi hanno un problema
      if (e.active) add('warn', 'license-partial', `Licenza attiva ma con un errore su alcuni servizi (${what}): ${why}`, e.error, e.skuId);
      else add('crit', 'license-error', `Licenza non assegnata (${what}): ${why}`, e.error, e.skuId);
    }

    // licenza che non lavora per nessuno; se accettata con nota non conta tra le sprecate
    let wasteful = false;
    if (paid.length && !shared) {
      if (!u.enabled) add('warn', 'disabled-licensed', 'Account disattivato con licenza ancora assegnata');
      else if (days != null && days >= inactiveDays) add('warn', 'inactive-licensed', `${activity === 'signin' ? 'Nessun accesso' : 'Nessuna attività nella casella'} da ${days} giorni`);
      else if (activity === 'signin' && !lastSeen && (daysSince(u.created) ?? 0) >= inactiveDays) add('warn', 'never-signed-in', `Nessun accesso registrato: account creato ${daysSince(u.created)} giorni fa`);
      const waste = issues.find((i) => i.code === 'disabled-licensed' || i.code === 'inactive-licensed' || i.code === 'never-signed-in');
      wasteful = !!waste && !waste.accepted;
    }

    // due abbonamenti che danno entrambi una casella Exchange: ne basta uno
    const withMailbox = u.licenses.filter((l) => {
      const plans = rawSku.get(l.skuId)?.plans ?? [];
      return plans.some((p) => !l.disabledPlans.includes(p.id) && ['plan1', 'plan2', 'kiosk'].includes(EXO_PLANS[p.name as keyof typeof EXO_PLANS]));
    });
    if (withMailbox.length > 1)
      add('warn', 'duplicate-exchange', `Due abbonamenti con la casella Exchange (${withMailbox.map((l) => skuById.get(l.skuId)?.name ?? l.skuId).join(' + ')}): ne basta uno`);
    if (u.guest && paid.length) add('info', 'guest-licensed', 'Utente ospite con una licenza a pagamento');

    if (wasteful) for (const s of paid) s.wasted++;
    const status = settle(issues);
    const priced = paid.filter((s) => s.price != null);
    users.push({
      id: u.id,
      name: u.name,
      upn: u.upn,
      enabled: u.enabled,
      guest: u.guest,
      shared,
      skus: assigned.map((s) => ({ skuId: s.skuId, name: s.name, free: s.free })),
      lastSeen,
      daysInactive: days,
      status,
      issues,
      monthly: priced.length ? priced.reduce((t, s) => t + s.price!, 0) : null,
    });
  }

  // ---- libere e sprecate, ora che gli utenti sono contati ----
  for (const s of skus) {
    const { issues, add } = skuIssues.get(s.skuId)!;
    if (!s.free) {
      const unused = s.available + s.wasted;
      s.monthlyWaste = s.price != null ? s.price * unused : null;
      const cost = (n: number) => (s.price != null ? ` (${euro(s.price * n)} al mese)` : '');
      // l'impronta è il numero: accettate 2 licenze libere, a 5 la segnalazione torna
      if (s.available > 0) add('info', 'sku-available', `${s.available} licenze pagate e non assegnate${cost(s.available)}`, String(s.available));
      if (s.wasted > 0) add('warn', 'sku-wasted', `${s.wasted} assegnate a utenti disattivati o inattivi${cost(s.wasted)}`, String(s.wasted));
    }
    s.status = settle(issues);
  }
  skus.sort((a, b) => Number(a.free) - Number(b.free) || bySeverity(a, b));
  users.sort(bySeverity);

  const paidSkus = skus.filter((s) => !s.free);
  const pricedSkus = paidSkus.filter((s) => s.price != null);
  const summary: LicenseSummary = {
    subscriptions: paidSkus.length,
    total: paidSkus.reduce((t, s) => t + s.total, 0),
    assigned: paidSkus.reduce((t, s) => t + s.assigned, 0),
    available: paidSkus.reduce((t, s) => t + s.available, 0),
    wasted: paidSkus.reduce((t, s) => t + s.wasted, 0),
    users: users.length,
    monthly: pricedSkus.length ? pricedSkus.reduce((t, s) => t + s.monthly!, 0) : null,
    monthlyWaste: pricedSkus.length ? pricedSkus.reduce((t, s) => t + s.monthlyWaste!, 0) : null,
    unpriced: paidSkus.length - pricedSkus.length,
    crit: 0,
    warn: 0,
    info: 0,
    accepted: 0,
  };
  for (const r of [...skus, ...users]) {
    if (r.status !== 'ok') summary[r.status]++;
    summary.accepted += r.issues.filter((i) => i.accepted).length;
  }

  if (!graph.skus) notes.push('Abbonamenti non letti da Graph: ripeti il consenso amministratore se il problema resta.');
  if (!graph.users) notes.push('Utenti non letti da Graph: mancano i controlli sulle licenze assegnate.');
  if (!graph.subscriptions) notes.push('Date di rinnovo non disponibili per questo tenant.');
  if (activity === 'mailbox') notes.push('Il tenant non ha Entra ID P1: l’ultimo accesso non è disponibile e l’inattività è stimata dall’ultima attività della casella.');
  if (activity === 'none') notes.push('Nessun dato di attività (niente Entra ID P1 e report di utilizzo anonimizzati o non letti): gli utenti inattivi non si possono riconoscere.');
  if (!opts.mailboxes) notes.push('Caselle mai aggiornate: una condivisa con licenza può comparire qui come account disattivato. Aggiorna le caselle per distinguerle.');

  const sharedNeedingLicense = (opts.mailboxes?.rows ?? []).flatMap((r) => {
    const i = r.issues.find((x) => x.code === 'shared-license' && !x.accepted);
    return i ? [{ name: r.name, address: r.address, text: i.text }] : [];
  });

  return { skus, users, summary, activity, sharedNeedingLicense, notes };
}
