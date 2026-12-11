// Chiamate dell'interfaccia al server: POST /api/rpc/<gruppo>/<metodo> con { args: [...] }, risposta Result<T>
// come l'IPC dell'app Mac ({ ok, data } oppure { ok: false, error, code }). Niente eccezioni verso il browser.

export type Result = { ok: true; data: unknown } | { ok: false; error: string; code?: string };
type Fn = (ctx: never, ...args: never[]) => unknown;
export type HandlerTable = Record<string, Record<string, Fn>>;

const NAME = /^[a-zA-Z]{1,40}$/;
const MAX_ARGS = 6;

/** Il metodo, solo se è davvero uno degli handler (niente prototipo, niente nomi strani). */
export function lookup(table: HandlerTable, group: string, method: string): Fn | null {
  if (!NAME.test(group) || !NAME.test(method)) return null;
  if (!Object.hasOwn(table, group)) return null;
  const g = table[group]!;
  if (!Object.hasOwn(g, method)) return null;
  const fn = g[method];
  return typeof fn === 'function' ? fn : null;
}

export async function dispatch<C>(table: HandlerTable, group: string, method: string, ctx: C, args: unknown): Promise<Result> {
  const fn = lookup(table, group, method);
  if (!fn) return { ok: false, error: `Funzione non disponibile nel portale: ${group}.${method}` };
  if (!Array.isArray(args) || args.length > MAX_ARGS) return { ok: false, error: 'Richiesta non valida' };
  try {
    return { ok: true, data: (await (fn as (c: C, ...a: unknown[]) => unknown)(ctx, ...args)) ?? null };
  } catch (e) {
    const err = e as Error & { code?: unknown };
    return { ok: false, error: err instanceof Error ? err.message : 'Errore imprevisto', ...(typeof err.code === 'string' ? { code: err.code } : {}) };
  }
}
