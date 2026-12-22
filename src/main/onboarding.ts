// L'elenco «Da collegare» (clienti da portare su GDAP), comune all'app Mac (ipc.ts) e al portale (server/handlers.ts).
// Qui solo l'elenco: le richieste e i collegamenti sono quelli di gdap-flow.ts. Niente Electron.
import { parseTenantInput } from '@core/clients';
import { buildCandidates, isOwnerKind, ONBOARDING_MAX, ONBOARDING_NOTE_MAX, parseClientList, type OnboardingCandidate, type OnboardingItem, type OnboardingPatch, type OnboardingRow } from '@core/onboarding';
import type { Store } from './db';
import { resolveTenantId } from './graph';

const UPN = /^[a-z0-9._%+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Chi chiede: come si chiama fra `people`, se può assegnare agli altri. */
export interface OnboardingUser {
  me: string;
  admin: boolean;
  people: string[];
}

/** Domini → tenant, pochi alla volta. Un dominio sconosciuto è null; se Microsoft non risponde ci si ferma. */
async function resolveAll(domains: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const queue = [...domains];
  const worker = async () => {
    for (let d = queue.shift(); d; d = queue.shift()) {
      try {
        out.set(d, await resolveTenantId(d, AbortSignal.timeout(15_000)));
      } catch (e) {
        if (!/non risulta/.test((e as Error).message)) throw new Error('Microsoft non risponde: riprova tra poco');
        out.set(d, null);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}

/** L'anteprima di un elenco: non salva nulla. */
export async function onboardingCheck(store: Store, text: string, partnerTenantId: string | null): Promise<{ rows: OnboardingCandidate[]; skipped: string[] }> {
  const { entries, skipped } = parseClientList(String(text ?? ''));
  if (!entries.length) throw new Error('Nessun cliente trovato: serve una riga per cliente, «nome;dominio»');
  if (entries.length > ONBOARDING_MAX) throw new Error(`Al massimo ${ONBOARDING_MAX} clienti alla volta`);
  const tenants = await resolveAll([...new Set(entries.map((e) => e.domain))]);
  const linked = new Map(store.listClients().flatMap((c) => (c.tenantId && c.gdapId && c.status === 'collegato' ? [[c.tenantId.toLowerCase(), c.name] as const] : [])));
  const listed = new Set(store.onboarding().map((i) => i.tenantId));
  return { rows: buildCandidates(entries, { tenants, linked, listed, partnerTenantId: partnerTenantId?.toLowerCase() }), skipped };
}

/** Mette in elenco i clienti scelti nell'anteprima; restituisce quanti sono nuovi. */
export function onboardingImport(store: Store, rows: OnboardingRow[], by: string): number {
  if (!Array.isArray(rows) || !rows.length || rows.length > ONBOARDING_MAX) throw new Error('Nessun cliente da importare');
  const clean = rows.map((r) => {
    const name = String(r?.name ?? '').trim();
    const d = parseTenantInput(String(r?.domain ?? ''));
    const tenantId = String(r?.tenantId ?? '').toLowerCase();
    if (!name || name.length > 80 || !('domain' in d) || !GUID.test(tenantId)) throw new Error('Elenco non valido: rifai il controllo');
    return { name, domain: d.domain, tenantId };
  });
  return store.addOnboarding(clean, by);
}

/** Nome, amministratore, chi ha la 2FA e nota. A un altro utente lo assegna solo un amministratore; «ce l'ho io» lo dice chiunque lavori. */
export function onboardingUpdate(store: Store, tenantId: string, patch: OnboardingPatch, user: OnboardingUser): OnboardingItem {
  const item = store.onboarding().find((i) => i.tenantId === String(tenantId).toLowerCase());
  if (!item) throw new Error('Questo cliente non è più in elenco: ricarica la pagina');
  const next = { name: item.name, admin: item.admin, owner: item.owner, note: item.note };
  if (patch?.name !== undefined) {
    next.name = String(patch.name).replace(/\s+/g, ' ').trim();
    if (!next.name || next.name.length > 80) throw new Error('Il nome è obbligatorio, al massimo 80 caratteri');
  }
  if (patch?.admin !== undefined) {
    const admin = String(patch.admin).trim().toLowerCase();
    if (admin && (admin.length > 254 || !UPN.test(admin))) throw new Error('Scrivi l’indirizzo per intero, es. admin@studio.onmicrosoft.com');
    next.admin = admin === `admin@${item.domain}` ? '' : admin;
  }
  if (patch?.owner !== undefined) {
    const owner = String(patch.owner).toLowerCase();
    if (!isOwnerKind(owner) && !user.people.includes(owner)) throw new Error('Utente non valido');
    if (!user.admin && !isOwnerKind(owner) && owner !== user.me && owner !== item.owner) throw new Error('A un altro utente lo assegna un amministratore');
    next.owner = owner;
  }
  if (patch?.note !== undefined) {
    next.note = String(patch.note).replace(/\s+/g, ' ').trim();
    if (next.note.length > ONBOARDING_NOTE_MAX) throw new Error(`La nota può avere al massimo ${ONBOARDING_NOTE_MAX} caratteri`);
  }
  store.updateOnboarding(item.tenantId, next, user.me);
  return store.onboarding().find((i) => i.tenantId === item.tenantId)!;
}
