// Clienti da portare su GDAP in blocco: l'elenco incollato o letto da un CSV, i casi da guardare a mano prima di
// importare, chi ha la 2FA dell'amministratore, a che punto è ognuno. TypeScript puro: il tenant dei domini lo risolve
// main/onboarding.ts. Password e codici qui non esistono: si scrivono solo nelle pagine Microsoft.
import { parseTenantInput } from './clients';
import type { GdapPhase } from './gdap';

/** Chi ha la 2FA dell'account amministratore, quando non è un utente preciso (allora c'è il suo UPN). '' = non si sa. */
export const OWNER_KINDS = ['', 'collega', 'cliente', 'configurare'] as const;
export const OWNER_LABEL: Record<(typeof OWNER_KINDS)[number], string> = {
  '': 'Non si sa',
  collega: 'Un collega',
  cliente: 'Il cliente',
  configurare: 'Da configurare',
};
export const isOwnerKind = (v: string): v is (typeof OWNER_KINDS)[number] => (OWNER_KINDS as readonly string[]).includes(v);

export const ONBOARDING_NOTE_MAX = 200;
export const ONBOARDING_MAX = 500;

export interface OnboardingItem {
  tenantId: string;
  name: string;
  /** Il dominio dell'elenco. */
  domain: string;
  /** L'amministratore con cui si accetta, se non è admin@dominio ('' = quello). È un promemoria: l'invito vale per il tenant. */
  admin: string;
  /** Uno di OWNER_KINDS o l'UPN di chi ha la 2FA. */
  owner: string;
  note: string;
  addedAt: string;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface OnboardingList {
  items: OnboardingItem[];
  /** Chi sta guardando, come compare in `people`. */
  me: string;
  /** A chi si può assegnare un cliente (nel portale amministratori e operatori). */
  people: string[];
}

export interface OnboardingRow {
  name: string;
  domain: string;
  tenantId: string;
}

/**
 * Una riga dell'anteprima. nuovo: si importa; dubbio: si sceglie a mano; escluso: già collegato o già in elenco;
 * errore: il dominio non è di nessun tenant.
 */
export interface OnboardingCandidate {
  name: string;
  domain: string;
  tenantId: string | null;
  state: 'nuovo' | 'dubbio' | 'escluso' | 'errore';
  why: string | null;
}

export const adminAccount = (i: Pick<OnboardingItem, 'domain' | 'admin'>) => i.admin || `admin@${i.domain}`;

/** Quello che si cambia di un cliente in elenco. */
export type OnboardingPatch = Partial<Pick<OnboardingItem, 'name' | 'admin' | 'owner' | 'note'>>;

export interface ListEntry {
  name: string;
  domain: string;
}

/** «D'ALBA DOTT. MARIO» → «D'Alba Dott. Mario»; un nome già in maiuscole e minuscole resta com'è. */
export function tidyName(raw: string): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (s !== s.toUpperCase()) return s;
  return s
    .split(' ')
    .map((w, i) => {
      const bare = w.replace(/[()]/g, '');
      if (/^(SRL|SRLS|SPA|SNC|SAS|SAAS)$/.test(bare) || /^([A-Z]\.)+[A-Z]?\.?$/.test(bare)) return w;
      if (i > 0 && /^(E|ED|VON|DEL|DELLA)$/.test(w)) return w.toLowerCase();
      // dopo un apostrofo o un trattino di nuovo maiuscola, dopo un punto no («Dott.ssa»)
      return w.toLowerCase().replace(/(^|['’\-(])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
    })
    .join(' ');
}

/** Le righe «nome;dominio» (anche con virgole o tabulazioni). L'intestazione e le righe vuote si saltano. */
export function parseClientList(text: string): { entries: ListEntry[]; skipped: string[] } {
  const entries: ListEntry[] = [];
  const skipped: string[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let first = true;
  for (const line of lines) {
    const sep = line.includes('\t') ? '\t' : line.includes(';') ? ';' : ',';
    const cells = line.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"').trim());
    if (!cells.some(Boolean)) continue;
    // il dominio è l'ultima cella che lo è davvero: nel nome può esserci un punto
    let at = -1;
    let domain = '';
    cells.forEach((c, i) => {
      const p = parseTenantInput(c);
      if ('domain' in p) [at, domain] = [i, p.domain];
    });
    const name = tidyName(cells.find((c, i) => i !== at && c) ?? '');
    if (at >= 0) entries.push({ name: (name || domain.split('.')[0]!).slice(0, 80), domain });
    else if (!first) skipped.push(line.trim().slice(0, 120));
    first = false;
  }
  return { entries, skipped };
}

const TITLES = new Set(['dott', 'dottssa', 'dottsa', 'ssa', 'sa', 'prof', 'notaio', 'notai', 'studio', 'notarile', 'st', 'not', 'associato', 'associati', 'ass', 'ti']);
/** Lo stesso studio scritto in modi diversi: parole senza titoli né ordine. */
function sameKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !TITLES.has(w))
    .sort()
    .join(' ');
}

export interface CandidateContext {
  /** Dominio → ID del tenant, o null se il dominio non è di nessun tenant. */
  tenants: ReadonlyMap<string, string | null>;
  /** Clienti già collegati via GDAP: tenant → nome. */
  linked: ReadonlyMap<string, string>;
  /** Tenant già in elenco. */
  listed: ReadonlySet<string>;
  partnerTenantId?: string | null;
}

/** L'anteprima: una riga per tenant (doppi uniti), con quelli da escludere e quelli da guardare. */
export function buildCandidates(entries: readonly ListEntry[], ctx: CandidateContext): OnboardingCandidate[] {
  const out = new Map<string, OnboardingCandidate & { others: string[] }>();
  for (const e of entries) {
    const tenantId = ctx.tenants.get(e.domain) ?? null;
    const key = tenantId ?? e.domain;
    const seen = out.get(key);
    if (seen) {
      if (e.name !== seen.name && !seen.others.includes(e.name)) seen.others.push(e.name);
      continue;
    }
    const linked = tenantId ? ctx.linked.get(tenantId) : undefined;
    const [state, why]: [OnboardingCandidate['state'], string | null] = !tenantId
      ? ['errore', 'il dominio non risulta di un tenant Microsoft 365']
      : tenantId === ctx.partnerTenantId
        ? ['escluso', 'è il tenant partner']
        : linked !== undefined
          ? ['escluso', `già collegato: ${linked}`]
          : ctx.listed.has(tenantId)
            ? ['escluso', 'già in elenco']
            : ['nuovo', null];
    out.set(key, { ...e, tenantId, state, why, others: [] });
  }
  // lo stesso studio su più tenant: di solito uno è quello buono e gli altri sono prove vecchie
  const byName = new Map<string, number>();
  for (const c of out.values()) if (c.tenantId) byName.set(sameKey(c.name), (byName.get(sameKey(c.name)) ?? 0) + 1);
  return [...out.values()].map(({ others, ...c }) => {
    const n = byName.get(sameKey(c.name)) ?? 0;
    if (c.state === 'nuovo' && n > 1 && sameKey(c.name)) return { ...c, state: 'dubbio', why: `stesso nome su ${n} tenant: scegli quelli giusti` };
    if (c.state === 'nuovo' && others.length) return { ...c, why: `unito a: ${others.join(', ')}` };
    return c;
  });
}

export type OnboardingStage = 'richiedere' | 'attesa' | 'attivazione' | 'pronto' | 'collegato';
export const STAGE_LABEL: Record<OnboardingStage, string> = {
  richiedere: 'da richiedere',
  attesa: 'in attesa',
  attivazione: 'in attivazione',
  pronto: 'da collegare',
  collegato: 'collegato',
};

/**
 * A che punto è un cliente, dalla sua relazione principale (relationGroups): niente si segna a mano, l'accettazione si
 * vede da Partner Center. Una relazione chiusa, in bozza o senza i ruoli dell'app va richiesta di nuovo.
 */
export function onboardingStage(rel: { phase: GdapPhase; missingAppRoles: string[] } | undefined, linked: boolean): OnboardingStage {
  if (linked) return 'collegato';
  if (!rel || rel.phase === 'chiusa' || rel.phase === 'bozza') return 'richiedere';
  if (rel.phase === 'in-attesa') return 'attesa';
  if (rel.phase === 'attivazione') return 'attivazione';
  return rel.missingAppRoles.length ? 'richiedere' : 'pronto';
}
