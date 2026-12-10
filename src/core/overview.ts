// Semaforo della panoramica multi-cliente: una risposta sola per cliente, con i motivi.
// TypeScript puro, testato in overview.test.ts.
import type { TenantSummary } from './tenant';

const DAY = 86_400_000;
/** Dati più vecchi di così non dicono più come sta il cliente. */
export const STALE_DAYS = 14;

/** nd = niente da giudicare: cliente mai collegato o mai aggiornato. */
export type Light = 'crit' | 'warn' | 'ok' | 'nd';

export interface ClientLight {
  light: Light;
  /** Perché, dal più grave. Vuoto se è tutto in regola. */
  reasons: string[];
}

/** Ciò che il semaforo guarda del riepilogo delle caselle. */
interface MailboxFigures {
  takenAt: string;
  crit: number;
  warn: number;
  /** Cambiamenti da guardare rispetto all'aggiornamento precedente. */
  changes: number;
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function clientLight(
  status: 'nuovo' | 'collegato' | 'da-ricollegare',
  mailboxes: MailboxFigures | undefined,
  tenant: TenantSummary | undefined,
  now = Date.now(),
): ClientLight {
  if (status === 'nuovo') return { light: 'nd', reasons: ['mai collegato'] };
  const crit: string[] = [];
  const warn: string[] = [];

  if (status === 'da-ricollegare') warn.push('accesso da rinnovare');
  if (mailboxes?.crit) crit.push(n(mailboxes.crit, 'casella critica', 'caselle critiche'));
  if (tenant?.crit) crit.push(n(tenant.crit, 'controllo del tenant da sistemare', 'controlli del tenant da sistemare'));
  if (tenant?.licenseCrit) crit.push(n(tenant.licenseCrit, 'problema critico sulle licenze', 'problemi critici sulle licenze'));
  if (mailboxes?.warn) warn.push(n(mailboxes.warn, 'casella da attenzionare', 'caselle da attenzionare'));
  if (tenant?.warn) warn.push(n(tenant.warn, 'controllo del tenant da migliorare', 'controlli del tenant da migliorare'));
  if (tenant?.licenseWarn) warn.push(n(tenant.licenseWarn, 'segnalazione sulle licenze', 'segnalazioni sulle licenze'));
  const changes = (mailboxes?.changes ?? 0) + (tenant?.changes ?? 0);
  if (changes) warn.push(n(changes, 'cambiamento da guardare', 'cambiamenti da guardare'));

  if (!mailboxes && !tenant) {
    return warn.length ? { light: 'warn', reasons: [...warn, 'mai aggiornato'] } : { light: 'nd', reasons: ['mai aggiornato'] };
  }
  const age = (iso: string) => Math.floor((now - Date.parse(iso)) / DAY);
  if (!mailboxes) warn.push('caselle mai lette');
  else if (age(mailboxes.takenAt) > STALE_DAYS) warn.push(`caselle non aggiornate da ${age(mailboxes.takenAt)} giorni`);
  if (!tenant) warn.push('licenze e tenant mai letti');
  else if (age(tenant.takenAt) > STALE_DAYS) warn.push(`tenant non aggiornato da ${age(tenant.takenAt)} giorni`);

  return { light: crit.length ? 'crit' : warn.length ? 'warn' : 'ok', reasons: [...crit, ...warn] };
}
