// Un cliente = un tenant. Lo storico (snapshot) è legato al cliente: se un login lo spostasse su un
// altro tenant, o due clienti puntassero allo stesso, i dati di aziende diverse si mescolerebbero.

interface ClientIdentity {
  id: string;
  name: string;
  tenantId?: string;
  tenantDomain?: string;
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
