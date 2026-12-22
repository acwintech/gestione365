import { expect, test } from 'vitest';
import { bytesOf, count } from './format';

const MB = 1024 ** 2;
const GB = 1024 ** 3;

test('usato su quota: un’unità sola, quella della quota', () => {
  expect(bytesOf(47 * GB, 50 * GB)).toBe('47 / 50 GB');
  expect(bytesOf(911 * MB, 100 * GB)).toBe('0,9 / 100 GB');
  expect(bytesOf(9.5 * GB, 100 * GB)).toBe('9,5 / 100 GB');
  expect(bytesOf(110 * GB, 1536 * GB)).toBe('0,11 / 1,5 TB');
  expect(bytesOf(3 * MB, 50 * GB)).toBe('<0,1 / 50 GB');
  expect(bytesOf(0, 50 * GB)).toBe('0 / 50 GB');
});

test('i totali enormi si abbreviano', () => {
  expect([25, 10_000, 1_000_000].map(count)).toEqual(['25', '10.000', '1 Mln']);
});
