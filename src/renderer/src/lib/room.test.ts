import { expect, test } from 'vitest';
import { roomFor } from './room';

test('le soglie seguono lo spazio reale: a 1200 px con il testo a 1,2 si è già nel compatto', () => {
  expect(roomFor(1440).classes).toEqual([]);
  expect(roomFor(1440 / 1.2).classes).toEqual(['r-mid']);
  expect(roomFor(1200 / 1.2)).toMatchObject({ classes: ['r-mid', 'r-tight'], content: 712, nav: false });
});

test('sul telefono il contenuto prende tutta la larghezza, senza barra laterale', () => {
  expect(roomFor(390)).toMatchObject({ content: 362, nav: true, phone: true });
});
