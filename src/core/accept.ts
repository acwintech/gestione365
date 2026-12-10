// «Accettato con nota»: una segnalazione conosciuta e voluta (un inoltro esterno concordato, un solo
// Global Admin per scelta) resta visibile ma non conta più nello stato e nel semaforo.
// L'accettazione vale per il FATTO accettato: ogni segnalazione porta un'impronta (`fp`) di ciò che è
// stato visto — la destinazione dell'inoltro, l'elenco degli amministratori — e se cambia torna aperta.

/** Come è salvata: chiave della segnalazione → impronta accettata, nota e data. */
export interface Acceptance {
  fp: string;
  note: string;
  at: string;
}
export type AcceptedIssues = ReadonlyMap<string, Acceptance>;

/** Come compare su una segnalazione accettata. */
export interface Accepted {
  note: string;
  at: string;
}

export const NOTE_MAX = 300;

export function acceptanceFor(accepted: AcceptedIssues | undefined, key: string, fp: string): Accepted | undefined {
  const a = accepted?.get(key);
  return a && a.fp === fp ? { note: a.note, at: a.at } : undefined;
}
