// Semaforo dei clienti: lo stesso calcolo per il registro e per la barra laterale.
import { useMemo } from 'react';
import type { Client, ClientLight } from '@shared/types';
import { clientLight } from '@core/overview';
import { useMailboxes } from './mailboxes';
import { useTenant } from './tenant';

/** Il semaforo di ogni cliente, per id, dai riepiloghi dell'ultimo aggiornamento di caselle e tenant. */
export function useClientLights(clients: Client[]): Map<string, ClientLight> {
  const mailboxes = useMailboxes().summaries;
  const tenant = useTenant().summaries;
  return useMemo(() => new Map(clients.map((c) => [c.id, clientLight(c.status, mailboxes[c.id], tenant[c.id])])), [clients, mailboxes, tenant]);
}
