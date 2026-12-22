// Filtri e ordinamenti delle viste, tenuti fuori da React: cambiando scheda o cliente e tornando si ritrovano.
// Valgono finché la pagina è aperta.
import { useCallback, useState } from 'react';

const kept = new Map<string, unknown>();

/** Come useState, ma il valore sopravvive alla vista. La chiave comprende il cliente, se il filtro è del cliente. */
export function useKept<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial));
  const set = useCallback(
    (v: T) => {
      kept.set(key, v);
      setValue(v);
    },
    [key],
  );
  return [value, set];
}

// La casella da aprire arrivando nella scheda Caselle (da «Da guardare»): vale una volta.
let mailbox: { clientId: string; id: string } | null = null;
export const askMailbox = (clientId: string, id: string) => void (mailbox = { clientId, id });
export const askedMailbox = (clientId: string) => (mailbox?.clientId === clientId ? mailbox.id : null);
export const mailboxOpened = () => void (mailbox = null);
