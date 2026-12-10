import type { GraphRaw, GraphSku, GraphUser } from '@core/raw';
// Client Graph. Licenze complete e sicurezza arrivano nella Fase 4.

export class GraphError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function graphGet<T>(token: string, path: string): Promise<T> {
  const r = await fetch(`https://graph.microsoft.com/v1.0${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (!r.ok) {
    const body = (await r.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new GraphError(body?.error?.message ?? r.statusText, r.status);
  }
  return (await r.json()) as T;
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

// ---------- Fase 3: utenti, licenze, utilizzo caselle ----------

/** Tutte le pagine di una collezione (@odata.nextLink). */
async function graphAll<T>(token: string, path: string): Promise<T[]> {
  const out: T[] = [];
  let url: string | undefined = `https://graph.microsoft.com/v1.0${path}`;
  while (url) {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (!r.ok) {
      const body = (await r.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new GraphError(body?.error?.message ?? r.statusText, r.status);
    }
    const page = (await r.json()) as { value: T[]; '@odata.nextLink'?: string };
    out.push(...page.value);
    url = page['@odata.nextLink'];
  }
  return out;
}

/** CSV dei report di Microsoft 365: virgolette doppie, BOM iniziale. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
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

/** Raccoglie da Graph quello che serve alle caselle. Ogni parte fallisce da sola, senza bloccare le altre. */
export async function collectGraph(token: string): Promise<GraphRaw> {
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
    attempt('utenti', async () => {
      type U = { id: string; userPrincipalName: string; accountEnabled: boolean | null; assignedLicenses: { skuId: string; disabledPlans: string[] }[] };
      const list = await graphAll<U>(token, '/users?$select=id,userPrincipalName,accountEnabled,assignedLicenses&$top=999');
      return list.map((u): GraphUser => ({ id: u.id, upn: u.userPrincipalName, enabled: u.accountEnabled !== false, licenses: u.assignedLicenses ?? [] }));
    }),
    attempt('abbonamenti', async () => {
      type S = { skuId: string; skuPartNumber: string; consumedUnits: number; prepaidUnits: { enabled: number }; servicePlans: { servicePlanId: string; servicePlanName: string }[] };
      const list = await graphAll<S>(token, '/subscribedSkus');
      return list.map((s): GraphSku => ({
        skuId: s.skuId,
        part: s.skuPartNumber,
        enabled: s.prepaidUnits?.enabled ?? 0,
        consumed: s.consumedUnits ?? 0,
        plans: s.servicePlans.map((p) => ({ id: p.servicePlanId, name: p.servicePlanName })),
      }));
    }),
    attempt('report di utilizzo', async () => {
      // risponde con un redirect a un CSV firmato: fetch lo segue e non inoltra l'Authorization altrove
      const r = await fetch("https://graph.microsoft.com/v1.0/reports/getMailboxUsageDetail(period='D30')", { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new GraphError(r.statusText, r.status);
      return parseCsv(await r.text()).map((x) => ({ upn: x['User Principal Name'] ?? '', lastActivity: x['Last Activity Date'] || null }));
    }),
    attempt('impostazioni report', async () => (await graphGet<{ displayConcealedNames: boolean }>(token, '/admin/reportSettings')).displayConcealedNames),
  ]);

  // Se l'impostazione non si legge, i nomi senza «@» nel report dicono comunque che sono anonimizzati.
  const hidden = concealed ?? (usage && usage.length ? !usage.some((u) => u.upn.includes('@')) : null);
  return { users, skus, usage, concealed: hidden, errors };
}
