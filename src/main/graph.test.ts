import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphError, graphAll, graphBatch, graphFetch, parseCsv } from './graph';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
/** fetch finto che risponde in sequenza e registra le chiamate. */
function stubFetch(...responses: (() => Response)[]) {
  const fn = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error('fetch chiamato più volte del previsto');
    return next();
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('graphFetch', () => {
  it('ritenta quando Graph chiede di rallentare (429) e poi restituisce la risposta', async () => {
    const fetch = stubFetch(
      () => json({}, 429, { 'Retry-After': '0' }),
      () => json({}, 503, { 'Retry-After': '0' }),
      () => json({ ok: 1 }),
    );
    const r = await graphFetch('t', '/users');
    expect(await r.json()).toEqual({ ok: 1 });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[0][0]).toBe('https://graph.microsoft.com/v1.0/users');
  });
  it('dopo 4 tentativi si arrende con l’errore di Graph', async () => {
    const busy = () => json({ error: { message: 'Too many requests' } }, 429, { 'Retry-After': '0' });
    const fetch = stubFetch(busy, busy, busy, busy);
    await expect(graphFetch('t', '/users')).rejects.toMatchObject({ message: 'Too many requests', status: 429 });
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it('un errore che non passa da solo (403) non si ritenta', async () => {
    const fetch = stubFetch(() => json({ error: { message: 'Insufficient privileges' } }, 403));
    const err = await graphFetch('t', '/users').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GraphError);
    expect(err).toMatchObject({ message: 'Insufficient privileges', status: 403 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('l’annullamento interrompe l’attesa tra un tentativo e l’altro', async () => {
    // L'annullamento arriva mentre Graph risponde «riprova tra 30 secondi»: l'attesa non deve nemmeno partire.
    const ac = new AbortController();
    const fetch = stubFetch(() => {
      ac.abort();
      return json({}, 429, { 'Retry-After': '30' });
    });
    const pending = graphFetch('t', '/users', { signal: ac.signal });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('graphAll', () => {
  it('segue @odata.nextLink fino in fondo', async () => {
    const fetch = stubFetch(
      () => json({ value: [1, 2], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?$skiptoken=x' }),
      () => json({ value: [3] }),
    );
    expect(await graphAll<number>('t', '/users?$top=2')).toEqual([1, 2, 3]);
    expect(fetch.mock.calls[1][0]).toBe('https://graph.microsoft.com/v1.0/users?$skiptoken=x');
  });
});

describe('graphBatch', () => {
  it('divide in gruppi da 20, ritenta le sole richieste rallentate e lascia l’errore al suo posto', async () => {
    const paths = Array.from({ length: 22 }, (_, i) => `/users/${i}/authentication/methods`);
    const ids = (init?: RequestInit) => {
      const body: { requests: { id: string }[] } = JSON.parse(String(init?.body));
      return body.requests.map((r) => r.id);
    };
    let call = 0;
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      call++;
      const responses = ids(init).map((id) => {
        if (id === '3' && call === 1) return { id, status: 429, headers: { 'Retry-After': '0' } };
        if (id === '5') return { id, status: 404, body: { error: { message: 'Utente non trovato' } } };
        return { id, status: 200, body: { n: Number(id) } };
      });
      return json({ responses: responses.reverse() }); // l'ordine delle risposte non è garantito
    });
    vi.stubGlobal('fetch', fetch);

    const out = await graphBatch<{ n: number }>('t', paths);
    expect(fetch.mock.calls.map((c) => ids(c[1]).length)).toEqual([20, 1, 2]);
    expect(out).toHaveLength(22);
    expect(out[3]).toEqual({ n: 3 });
    expect(out[21]).toEqual({ n: 21 });
    expect(out[5]).toBeInstanceOf(GraphError);
    expect(out[5]).toMatchObject({ message: 'Utente non trovato', status: 404 });
  });
});

describe('parseCsv', () => {
  it('BOM, virgolette, virgole e a capo dentro i campi', () => {
    expect(parseCsv('\uFEFFNome,Nota\r\n"Rossi, Anna","dice ""ciao""\nsu due righe"\r\n\r\nVerdi,\r\n')).toEqual([
      { Nome: 'Rossi, Anna', Nota: 'dice "ciao"\nsu due righe' },
      { Nome: 'Verdi', Nota: '' },
    ]);
  });
});
