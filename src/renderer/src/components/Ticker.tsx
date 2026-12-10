import type { Client, ClientStatus } from '@shared/types';
import { StatusDot } from './ui';
import { relative } from '@/lib/format';

const CODE: Record<ClientStatus, string> = { collegato: 'online', 'da-ricollegare': 'ricollega', nuovo: 'nuovo' };

/** Nastro scorrevole con lo stato di tutti i clienti, come le quotazioni. Si ferma al passaggio del mouse. */
export function Ticker({ clients, onOpen }: { clients: Client[]; onOpen: (id: string) => void }) {
  if (!clients.length) return <div className="ticker" />;
  // chi va sistemato per primo
  const order = { 'da-ricollegare': 0, nuovo: 1, collegato: 2 } as const;
  const items = [...clients].sort((a, b) => order[a.status] - order[b.status]);
  const dur = Math.max(28, items.length * 7);

  const row = (key: string) =>
    items.map((c) => (
      <span key={`${key}-${c.id}`} className="ticker__item no-drag" role="button" style={{ cursor: 'pointer' }} onClick={() => onOpen(c.id)}>
        <StatusDot status={c.status} />
        <span>{c.name}</span>
        <span className={`ticker__code ticker__code--${c.status}`}>{CODE[c.status]}</span>
        {c.loggedAt && <span className="ticker__time">{relative(c.loggedAt)}</span>}
      </span>
    ));

  return (
    <div className="ticker" aria-label="Stato dei clienti">
      {/* due copie identiche: l'animazione scorre di metà larghezza e riparte senza salti */}
      <div className="ticker__track" style={{ '--ticker-dur': `${dur}s` } as React.CSSProperties}>
        {row('a')}
        <span aria-hidden style={{ display: 'contents' }}>
          {row('b')}
        </span>
      </div>
    </div>
  );
}
