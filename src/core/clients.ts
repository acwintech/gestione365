// Un cliente = un tenant. Lo storico (snapshot) è legato al cliente: se un login lo spostasse su un
// altro tenant, o due clienti puntassero allo stesso, i dati di aziende diverse si mescolerebbero.

interface ClientIdentity {
  id: string;
  name: string;
  tenantId?: string;
  tenantDomain?: string;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/**
 * Tenant scritto a mano per un cliente nuovo (accesso GDAP: l'account partner deve entrare nel tenant del
 * cliente, non nel suo). Accetta l'ID del tenant o un suo dominio; il dominio va poi risolto nell'ID.
 */
export function parseTenantInput(input: string): { tenantId: string } | { domain: string } | { error: string } {
  const v = input
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/^.*@/, '')
    .toLowerCase();
  if (!v) return { error: 'Scrivi l’ID del tenant o un dominio del cliente' };
  if (GUID.test(v)) return { tenantId: v };
  if (DOMAIN.test(v)) return { domain: v };
  return { error: `«${input.trim()}» non è né un ID di tenant né un dominio` };
}

/**
 * Motivo per rifiutare un login appena riuscito, o null se va bene.
 * `upn` e `tenantId` sono quelli dell'account che ha fatto l'accesso.
 */
export function tenantConflict(client: ClientIdentity, tenantId: string, upn: string, all: ClientIdentity[]): string | null {
  const same = (a: string | undefined) => a?.toLowerCase() === tenantId.toLowerCase();
  if (client.tenantId && !same(client.tenantId))
    return `Accesso fatto con ${upn}, che appartiene a un altro tenant. «${client.name}» resta collegato a ${client.tenantDomain ?? client.tenantId}: rifai l’accesso con un amministratore di quel tenant.`;
  const other = all.find((c) => c.id !== client.id && same(c.tenantId));
  if (other) return `Il tenant di ${upn} è già collegato al cliente «${other.name}»: non può essere collegato due volte.`;
  return null;
}
