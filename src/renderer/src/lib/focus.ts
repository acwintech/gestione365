// Fuoco da tastiera nelle finestre e nei pannelli sopra la pagina: entra all'apertura, ci resta girando con Tab e torna
// a chi le ha aperte. Se ce n'è più d'una (l'accettazione sopra il dettaglio di una casella) comanda l'ultima.
import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const stack: HTMLElement[] = [];
const inside = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.getClientRects().length > 0);

function onTab(e: KeyboardEvent) {
  const top = stack.at(-1);
  if (e.key !== 'Tab' || !top) return;
  const list = inside(top);
  const active = document.activeElement;
  const first = list[0] ?? top;
  const last = list.at(-1) ?? top;
  if (!top.contains(active)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  } else if (e.shiftKey && (active === first || active === top)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

/** `box` deve avere tabIndex -1: prende il fuoco se dentro non lo ha già preso nessuno (autoFocus). */
export function useFocusTrap(box: RefObject<HTMLElement | null>): void {
  // chi aveva il fuoco prima dell'apertura (letto al primo render, prima di autoFocus)
  const opener = useRef(document.activeElement);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!stack.length) window.addEventListener('keydown', onTab);
    stack.push(el);
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    return () => {
      stack.splice(stack.indexOf(el), 1);
      if (!stack.length) window.removeEventListener('keydown', onTab);
      // solo a finestra davvero tolta (StrictMode ripete gli effetti con la finestra ancora aperta)
      if (!el.isConnected && opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus();
    };
  }, [box]);
}
