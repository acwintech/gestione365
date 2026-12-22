// Gli indirizzi delle pagine dell'interfaccia (src/renderer/src/lib/route.ts): il server risponde a tutti con la stessa
// pagina, e dopo l'accesso riporta a quello chiesto. Solo questi: da qui non si esce verso altri siti.

export const PAGE_PATHS = ['/', '/clienti/:id', '/clienti/:id/:scheda', '/accesso-partner', '/accesso-partner/da-collegare', '/amministrazione'];

const PAGE = /^\/(clienti\/[0-9a-f-]{36}(\/[a-z]{1,20})?|accesso-partner(\/da-collegare)?|amministrazione)$/;

/** L'indirizzo a cui tornare dopo l'accesso, se è una pagina dell'interfaccia; altrimenti null (si va all'inizio). */
export function returnPath(v: unknown): string | null {
  return typeof v === 'string' && PAGE.test(v) ? v : null;
}
