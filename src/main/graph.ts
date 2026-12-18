// Client Graph. Tutta la rete passa da graphFetch: ritenta da solo quando Graph chiede di rallentare
// (429) o è momentaneamente indisponibile (503/504), e si ferma se l'aggiornamento viene annullato.
// Qui anche la raccolta che serve alle caselle; quella di Licenze e Tenant è in graph-tenant.ts.
import { setTimeout as sleep } from 'node:timers/promises';
import type { DirSku, DirUser, GraphRaw } from '@core/raw';

export class GraphError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const ROOT = 'https://graph.microsoft.com/v1.0';
const MAX_TRIES = 4;
const MAX_WAIT_MS = 30_000;

interface FetchOptions {
  signal?: AbortSignal;
  /** Corpo JSON: la richiesta diventa POST (o il metodo indicato). */
  body?: unknown;
  method?: 'POST' | 'PATCH' | 'DELETE';
}

/** `path` relativo a /v1.0, oppure un URL completo (@odata.nextLink). Lancia GraphError se la risposta non è 2xx. */
export async function graphFetch(token: string, path: string, { signal, body, method }: FetchOptions = {}): Promise<Response> {
  const url = path.startsWith('https://') ? path : ROOT + path;
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, {
      // il metodo indicato vale sempre (DELETE non ha corpo); se no GET senza corpo, POST con
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    if (r.ok) return r;
    if ((r.status === 429 || r.status === 503 || r.status === 504) && attempt < MAX_TRIES) {
      await r.body?.cancel();
      await sleep(retryDelay(r.headers.get('Retry-After'), attempt), undefined, { signal });
      continue;
    }
    // Alcune API (stato del servizio) rispondono 403 con il messaggio vuoto: resta almeno il codice.
    const err = (await r.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    throw new GraphError(err?.error?.message || err?.error?.code || r.statusText || `Errore ${r.status}`, r.status);
  }
}

/** Attesa prima di ritentare: quella chiesta da Graph (Retry-After, secondi), altrimenti 1, 2, 4 s. Mai oltre 30 s. */
function retryDelay(retryAfter: string | null | undefined, attempt: number): number {
  const seconds = retryAfter == null || retryAfter === '' ? NaN : Number(retryAfter);
  return Math.min(Number.isFinite(seconds) ? seconds * 1000 : 1000 * 2 ** (attempt - 1), MAX_WAIT_MS);
}

export async function graphGet<T>(token: string, path: string, signal?: AbortSignal): Promise<T> {
  return (await (await graphFetch(token, path, { signal })).json()) as T;
}

/** Tutte le pagine di una collezione (@odata.nextLink). */
export async function graphAll<T>(token: string, path: string, signal?: AbortSignal): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = path;
  while (next) {
    const page: { value: T[]; '@odata.nextLink'?: string } = await graphGet(token, next, signal);
    out.push(...page.value);
    next = page['@odata.nextLink'];
  }
  return out;
}

/**
 * Report di utilizzo: Graph risponde con un redirect a un CSV firmato; fetch lo segue e non inoltra
 * l'Authorization fuori da graph.microsoft.com.
 */
export async function graphCsv(token: string, path: string, signal?: AbortSignal): Promise<Record<string, string>[]> {
  return parseCsv(await (await graphFetch(token, path, { signal })).text());
}

/**
 * Tante GET in poche richieste ($batch, 20 per volta). Il risultato è allineato a `paths`:
 * il corpo della risposta, oppure il GraphError di quella singola richiesta.
 */
export async function graphBatch<T>(token: string, paths: string[], signal?: AbortSignal): Promise<(T | GraphError)[]> {
  type BatchResponse = { id: string; status: number; headers?: Record<string, string>; body?: { error?: { message?: string } } };
  const out = new Array<T | GraphError>(paths.length);
  for (let start = 0; start < paths.length; start += 20) {
    let pending = paths.slice(start, start + 20).map((_, i) => start + i);
    for (let attempt = 1; pending.length; attempt++) {
      const res = await graphFetch(token, '/$batch', { signal, body: { requests: pending.map((i) => ({ id: String(i), method: 'GET', url: paths[i] })) } });
      const { responses } = (await res.json()) as { responses: BatchResponse[] };
      const again: number[] = [];
      let wait = 0;
      for (const r of responses) {
        const i = Number(r.id);
        if (r.status >= 200 && r.status < 300) out[i] = r.body as T;
        else if (r.status === 429 && attempt < MAX_TRIES) {
          again.push(i);
          wait = Math.max(wait, retryDelay(r.headers?.['Retry-After'] ?? r.headers?.['retry-after'], attempt));
        } else out[i] = new GraphError(r.body?.error?.message || `Errore ${r.status}`, r.status);
      }
      pending = again;
      if (pending.length) await sleep(wait, undefined, { signal });
    }
  }
  return out;
}

/**
 * ID del tenant che possiede un dominio, dalla configurazione OpenID pubblica di Entra (nessun token).
 * Lancia un errore leggibile se il dominio non è di un tenant Microsoft 365.
 */
export async function resolveTenantId(domain: string, signal?: AbortSignal): Promise<string> {
  const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(domain)}/v2.0/.well-known/openid-configuration`, { signal });
  const body = (await res.json().catch(() => ({}))) as { issuer?: string };
  const id = body.issuer?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
  if (!res.ok || !id) throw new Error(`«${domain}» non risulta il dominio di un tenant Microsoft 365`);
  return id.toLowerCase();
}

export interface OrgInfo {
  name: string;
  initialDomain?: string;
}

export async function getOrganization(token: string): Promise<OrgInfo> {
  const res = await graphGet<{ value: { displayName: string; verifiedDomains: { name: string; isInitial: boolean }[] }[] }>(
    token,
    '/organization?$select=displayName,verifiedDomains',
  );
  const org = res.value[0];
  return { name: org.displayName, initialDomain: org.verifiedDomains.find((d) => d.isInitial)?.name };
}

/** CSV dei report di Microsoft 365: virgolette doppie, BOM iniziale. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell), (cell = '');
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  const [head, ...body] = rows;
  return head ? body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? '']))) : [];
}

// ---------- letture condivise tra caselle e tenant ----------

export async function listUsers(token: string, signal?: AbortSignal): Promise<DirUser[]> {
  type U = {
    id: string;
    userPrincipalName: string;
    displayName: string | null;
    accountEnabled: boolean | null;
    userType: string | null;
    createdDateTime: string | null;
    onPremisesSyncEnabled: boolean | null;
    assignedLicenses: { skuId: string; disabledPlans: string[] }[] | null;
    licenseAssignmentStates: { skuId: string; state: string; error: string; assignedByGroup: string | null }[] | null;
  };
  const select = 'id,userPrincipalName,displayName,accountEnabled,userType,createdDateTime,onPremisesSyncEnabled,assignedLicenses,licenseAssignmentStates';
  const list = await graphAll<U>(token, `/users?$select=${select}&$top=999`, signal);
  return list.map((u) => ({
    id: u.id,
    upn: u.userPrincipalName,
    name: u.displayName ?? u.userPrincipalName,
    enabled: u.accountEnabled !== false,
    guest: u.userType === 'Guest',
    created: u.createdDateTime,
    synced: u.onPremisesSyncEnabled === true,
    licenses: u.assignedLicenses ?? [],
    groupLicenses: [...new Set((u.licenseAssignmentStates ?? []).filter((s) => s.assignedByGroup).map((s) => s.skuId))],
    licenseErrors: (u.licenseAssignmentStates ?? []).filter((s) => s.state === 'Error' || s.state === 'ActiveWithError').map((s) => ({ skuId: s.skuId, error: s.error, byGroup: !!s.assignedByGroup, active: s.state === 'ActiveWithError' })),
  }));
}

export async function listSkus(token: string, signal?: AbortSignal): Promise<DirSku[]> {
  type S = {
    skuId: string;
    skuPartNumber: string;
    capabilityStatus: string;
    consumedUnits: number;
    prepaidUnits: { enabled: number; warning: number; suspended: number } | null;
    servicePlans: { servicePlanId: string; servicePlanName: string }[];
  };
  const list = await graphAll<S>(token, '/subscribedSkus', signal);
  return list.map((s) => ({
    skuId: s.skuId,
    part: s.skuPartNumber,
    enabled: s.prepaidUnits?.enabled ?? 0,
    warning: s.prepaidUnits?.warning ?? 0,
    suspended: s.prepaidUnits?.suspended ?? 0,
    status: s.capabilityStatus,
    consumed: s.consumedUnits ?? 0,
    plans: s.servicePlans.map((p) => ({ id: p.servicePlanId, name: p.servicePlanName })),
  }));
}

/** Ultima attività di ogni casella (report di utilizzo a 30 giorni). */
export async function mailboxUsage(token: string, signal?: AbortSignal): Promise<NonNullable<GraphRaw['usage']>> {
  const rows = await graphCsv(token, "/reports/getMailboxUsageDetail(period='D30')", signal);
  return rows.map((x) => ({ upn: x['User Principal Name'] ?? '', lastActivity: x['Last Activity Date'] || null }));
}

/**
 * I report nascondono i nomi? Se l'impostazione non si legge, lo dicono i nomi stessi:
 * senza «@» nel report sono anonimizzati.
 */
export function namesConcealed(setting: boolean | null, usage: GraphRaw['usage']): boolean | null {
  return setting ?? (usage && usage.length ? !usage.some((u) => u.upn.includes('@')) : null);
}

/** Raccoglie da Graph quello che serve alle caselle. Ogni parte fallisce da sola, senza bloccare le altre. */
export async function collectGraph(token: string, signal?: AbortSignal): Promise<GraphRaw> {
  const errors: string[] = [];
  const attempt = async <T>(what: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (e) {
      errors.push(`${what}: ${(e as Error).message}`);
      return null;
    }
  };

  const [users, skus, usage, concealed] = await Promise.all([
    // lo snapshot delle caselle tiene solo ciò che le sue regole usano
    attempt('utenti', async () => (await listUsers(token, signal)).map(({ id, upn, enabled, licenses }) => ({ id, upn, enabled, licenses }))),
    attempt('abbonamenti', () => listSkus(token, signal)),
    attempt('report di utilizzo', () => mailboxUsage(token, signal)),
    attempt('impostazioni report', async () => (await graphGet<{ displayConcealedNames: boolean }>(token, '/admin/reportSettings', signal)).displayConcealedNames),
  ]);

  return { users, skus, usage, concealed: namesConcealed(concealed, usage), errors };
}
