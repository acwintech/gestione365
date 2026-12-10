// Client Graph minimo. Le sezioni vere (licenze, utenti, sicurezza) arrivano nelle fasi 3-4.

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
