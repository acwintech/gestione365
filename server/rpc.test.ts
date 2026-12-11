import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatch, lookup } from './rpc.ts';

const table = {
  clients: {
    list: (ctx: { who: string }) => [ctx.who],
    boom: () => {
      throw Object.assign(new Error('no'), { code: 'consent-required' });
    },
    nothing: () => undefined,
  },
};

test('chiama il metodo con contesto e argomenti', async () => {
  assert.deepEqual(await dispatch(table, 'clients', 'list', { who: 'a' }, []), { ok: true, data: ['a'] });
  assert.deepEqual(await dispatch(table, 'clients', 'nothing', {}, []), { ok: true, data: null });
});

test('gli errori diventano Result con il codice', async () => {
  assert.deepEqual(await dispatch(table, 'clients', 'boom', {}, []), { ok: false, error: 'no', code: 'consent-required' });
});

test('niente prototipo, nomi strani o argomenti non validi', async () => {
  for (const [g, m] of [['clients', 'constructor'], ['clients', 'toString'], ['__proto__', 'x'], ['clients', 'li-st'], ['nessuno', 'list']]) {
    assert.equal(lookup(table, g!, m!), null, `${g}.${m}`);
  }
  assert.equal((await dispatch(table, 'clients', 'list', {}, 'x')).ok, false);
  assert.equal((await dispatch(table, 'clients', 'list', {}, [1, 2, 3, 4, 5, 6, 7])).ok, false);
});
