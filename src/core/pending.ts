// Modifiche appena fatte dall'app che Microsoft non mostra ancora. Entra è «coerente alla lunga»: un utente o un ruolo
// nuovo può mancare dalle letture per qualche minuto, e rileggere subito salverebbe il dato vecchio come buono. Finché
// una lettura non la conferma, la modifica si applica sopra l'ultimo aggiornamento; dopo PENDING_MS non si dà più per
// buona e si segnala. TypeScript puro, in memoria: comune all'app Mac (ipc.ts) e al portale (handlers.ts).
import type { TenantGraphRaw } from './raw';

export type PendingAction =
  | { kind: 'admin'; name: string; upn: string; guest: boolean }
  | { kind: 'user'; name: string; upn: string; skuIds: string[] }
  | { kind: 'licenses'; add: string[]; remove: string[] }
  /** casella resa condivisa: accesso bloccato e, salvo eccezioni, senza licenze */
  | { kind: 'shared'; keepLicenses: boolean }
  | { kind: 'deleted' };

export interface PendingChange {
  id: string;
  at: string;
  /** Chi l'ha fatta (portale); vuoto nell'app Mac. */
  by: string;
  userId: string;
  /** Per chi legge: «mario@… è Amministratore globale». */
  label: string;
  action: PendingAction;
  /** Oltre il tempo ragionevole: non si applica più, si avvisa. */
  late?: boolean;
}

/** Per quanto una modifica non confermata si mostra come fatta, e per quanto dopo si ricorda che non risulta. */
export const PENDING_MS = 10 * 60_000;
const LATE_MS = 60 * 60_000;

/** La lettura mostra già la modifica? Una parte non letta (null) non conferma niente. */
export function isConfirmed(c: PendingChange, g: TenantGraphRaw): boolean {
  if (c.action.kind === 'admin') return !!g.admins?.some((a) => a.id === c.userId);
  if (!g.users) return false;
  const u = g.users.find((x) => x.id === c.userId);
  const has = new Set(u?.licenses.map((l) => l.skuId));
  const byGroup = new Set(u?.groupLicenses ?? []);
  switch (c.action.kind) {
    case 'user':
      return !!u && c.action.skuIds.every((s) => has.has(s));
    case 'licenses':
      return !!u && c.action.add.every((s) => has.has(s)) && c.action.remove.every((s) => !has.has(s) || byGroup.has(s));
    case 'shared':
      return !!u && !u.enabled && (c.action.keepLicenses || [...has].every((s) => byGroup.has(s)));
    case 'deleted':
      return !u;
  }
}

/** I dati letti con sopra le modifiche non ancora confermate. L'originale non si tocca. */
export function applyPending(g: TenantGraphRaw, changes: readonly PendingChange[]): TenantGraphRaw {
  const todo = changes.filter((c) => !c.late && !isConfirmed(c, g));
  if (!todo.length) return g;
  let { users, admins, skus } = g;
  const count = (skuId: string, by: number) => {
    skus = skus?.map((s) => (s.skuId === skuId ? { ...s, consumed: Math.max(0, s.consumed + by) } : s)) ?? null;
  };
  const setLicenses = (userId: string, add: string[], remove: string[]) => {
    users =
      users?.map((u) => {
        if (u.id !== userId) return u;
        const byGroup = new Set(u.groupLicenses ?? []);
        const gone = u.licenses.filter((l) => remove.includes(l.skuId) && !byGroup.has(l.skuId));
        const fresh = add.filter((s) => !u.licenses.some((l) => l.skuId === s));
        gone.forEach((l) => count(l.skuId, -1));
        fresh.forEach((s) => count(s, 1));
        return { ...u, licenses: [...u.licenses.filter((l) => !gone.includes(l)), ...fresh.map((skuId) => ({ skuId, disabledPlans: [] }))] };
      }) ?? null;
  };
  const addUser = (c: PendingChange, a: { name: string; upn: string; guest?: boolean }) => {
    if (users && !users.some((u) => u.id === c.userId))
      users = [...users, { id: c.userId, upn: a.upn, name: a.name, enabled: true, guest: !!a.guest, created: c.at, synced: false, licenses: [], licenseErrors: [] }];
  };
  for (const c of todo) {
    const a = c.action;
    if (a.kind === 'admin') {
      addUser(c, a);
      if (admins && !admins.some((x) => x.id === c.userId)) admins = [...admins, { id: c.userId, upn: a.upn, name: a.name, enabled: true, synced: false, guest: a.guest }];
    } else if (a.kind === 'user') {
      addUser(c, a);
      setLicenses(c.userId, a.skuIds, []);
    } else if (a.kind === 'licenses') setLicenses(c.userId, a.add, a.remove);
    else {
      const all = users?.find((u) => u.id === c.userId)?.licenses.map((l) => l.skuId) ?? [];
      if (a.kind === 'deleted' || !a.keepLicenses) setLicenses(c.userId, [], all);
      users = (a.kind === 'deleted' ? users?.filter((u) => u.id !== c.userId) : users?.map((u) => (u.id === c.userId ? { ...u, enabled: false } : u))) ?? null;
    }
  }
  return { ...g, users, admins, skus };
}

let seq = 0;

/** Le modifiche in attesa di conferma, per cliente. */
export class PendingChanges {
  private readonly byClient = new Map<string, PendingChange[]>();

  add(clientId: string, change: Omit<PendingChange, 'id' | 'at' | 'late'>, now = Date.now()): void {
    const a = change.action;
    let list = this.list(clientId, now);
    // la modifica nuova vince su quelle prima dello stesso utente: licenza data e poi tolta, utente cancellato
    if (a.kind === 'deleted' || a.kind === 'shared') list = list.filter((c) => c.userId !== change.userId || (a.kind === 'shared' && c.action.kind === 'admin'));
    if (a.kind === 'licenses') {
      const touched = new Set([...a.add, ...a.remove]);
      const keep = (s: string) => !touched.has(s);
      list = list.flatMap((c) => {
        if (c.userId !== change.userId) return [c];
        if (c.action.kind === 'user') return [{ ...c, action: { ...c.action, skuIds: c.action.skuIds.filter(keep) } }];
        if (c.action.kind !== 'licenses') return [c];
        const action = { ...c.action, add: c.action.add.filter(keep), remove: c.action.remove.filter(keep) };
        return action.add.length || action.remove.length ? [{ ...c, action }] : [];
      });
    }
    this.byClient.set(clientId, [...list, { ...change, id: `p${++seq}`, at: new Date(now).toISOString() }]);
  }

  list(clientId: string, now = Date.now()): PendingChange[] {
    const age = (c: PendingChange) => now - Date.parse(c.at);
    return (this.byClient.get(clientId) ?? []).filter((c) => age(c) < LATE_MS).map((c) => (age(c) >= PENDING_MS ? { ...c, late: true } : c));
  }

  /** Dopo una lettura: quelle che ora si vedono non sono più in attesa. */
  settle(clientId: string, g: TenantGraphRaw, now = Date.now()): void {
    const left = this.list(clientId, now).filter((c) => !isConfirmed(c, g));
    if (left.length) this.byClient.set(clientId, left);
    else this.byClient.delete(clientId);
  }

  forget(clientId: string): void {
    this.byClient.delete(clientId);
  }
}

/**
 * Rilettura per confermare una modifica di Entra: impostazioni di Exchange e DNS non c'entrano, si riprendono
 * dall'aggiornamento di prima se è recente. Così non serve PowerShell e bastano pochi secondi.
 */
export const REUSE_EXO_MS = 60 * 60_000;
