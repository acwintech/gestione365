import { expect, test } from 'vitest';
import { formatRoute, parseRoute, type Route } from './route';
import { returnPath } from '../../../../server/paths';

const ID = '0f0e0d0c-1111-4222-8333-444455556666';
const ROUTES: Route[] = [
  { page: 'tutti' },
  { page: 'gdap' },
  { page: 'gdap', tab: 'da-collegare' },
  { page: 'admin' },
  { page: 'cliente', id: ID, tab: 'panoramica' },
  { page: 'cliente', id: ID, tab: 'caselle' },
];

test('ogni vista ha un indirizzo, e l’indirizzo riporta alla vista', () => {
  for (const r of ROUTES) expect(parseRoute(formatRoute(r))).toEqual(r);
});

test('il server riporta a ogni vista dopo l’accesso, e solo lì', () => {
  for (const r of ROUTES.slice(1)) expect(returnPath(formatRoute(r))).toBe(formatRoute(r));
  for (const bad of ['//evil.example', 'https://evil.example', '/logout', '/clienti/../logout', `/clienti/${ID}/caselle?x=1`, '/\\evil.example', undefined, ['/amministrazione']]) expect(returnPath(bad)).toBeNull();
});

test('i ritorni da Microsoft aprono la vista giusta', () => {
  expect(parseRoute('/', `?cliente=${ID}&consenso=ok`)).toEqual({ page: 'cliente', id: ID, tab: 'panoramica' });
  expect(parseRoute('/', '?partner=collegato')).toEqual({ page: 'gdap' });
});

test('un indirizzo sconosciuto porta al registro, una scheda sconosciuta alla panoramica', () => {
  expect(parseRoute('/boh/x')).toEqual({ page: 'tutti' });
  expect(parseRoute('/clienti/%E0%A4%A')).toEqual({ page: 'tutti' });
  expect(parseRoute(`/clienti/${ID}/boh`)).toEqual({ page: 'cliente', id: ID, tab: 'panoramica' });
});
