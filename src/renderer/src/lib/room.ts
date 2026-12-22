// Quanto spazio c'è davvero: la larghezza della finestra divisa per la dimensione del testo. Nel portale il testo si
// ingrandisce con lo zoom CSS, che le media query non vedono: a 1440 px con il testo a 1,2 lo spazio è quello di 1200.
// Per questo le soglie dell'impaginazione stanno qui, come classi sull'<html> (r-mid, r-tight, r-nav, r-phone: ognuna
// comprende le precedenti), e le tabelle scelgono le colonne con `useRoom()`.
import { useSyncExternalStore } from 'react';

const MID = 1280;
const TIGHT = 1121;
/** Sotto, la barra laterale esce dallo schermo e si apre col pulsante. */
const NAV = 960;
const PHONE = 640;

export interface Room {
  /** larghezza utile del contenuto della pagina, in px CSS */
  content: number;
  nav: boolean;
  phone: boolean;
}

/** `width`: la finestra in px CSS, zoom già tolto. Barra laterale e margini sono quelli di app.css (.r-*). */
export function roomFor(width: number): Room & { classes: string[] } {
  const mid = width < MID;
  const tight = width < TIGHT;
  const nav = width < NAV;
  const phone = width < PHONE;
  const sidebar = nav ? 0 : tight ? 240 : 284;
  const pad = phone ? 14 : tight ? 24 : mid ? 30 : 44;
  return {
    content: Math.floor(width - sidebar - 2 * pad),
    nav,
    phone,
    classes: [mid && 'r-mid', tight && 'r-tight', nav && 'r-nav', phone && 'r-phone'].filter((c): c is string => !!c),
  };
}

export const ZOOM_CHANGED = 'g365:zoom';
const zoom = () => Number(document.documentElement.style.getPropertyValue('--zoom')) || 1;

let room: Room = { content: 1112, nav: false, phone: false };
const subs = new Set<() => void>();
function measure() {
  const { classes, ...next } = roomFor(window.innerWidth / zoom());
  const root = document.documentElement.classList;
  for (const c of ['r-mid', 'r-tight', 'r-nav', 'r-phone']) root.toggle(c, classes.includes(c));
  if (next.content === room.content && next.nav === room.nav && next.phone === room.phone) return;
  room = next;
  subs.forEach((f) => f());
}
if (typeof window !== 'undefined') {
  measure();
  window.addEventListener('resize', measure);
  window.addEventListener(ZOOM_CHANGED, measure);
}

export function useRoom(): Room {
  return useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => room);
}
