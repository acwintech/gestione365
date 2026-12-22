import { useLayoutEffect, useRef, useState } from 'react';
import type { Client } from '@shared/types';
import { useClientLights } from '@/lib/lights';
import { LightDot } from './ui';

/**
 * Nastro in alto: solo i clienti che chiedono qualcosa, cioè accesso da rinnovare o semaforo rosso, col primo motivo.
 * Sta fermo finché ci sta; scorre solo se sono troppi, e si ferma col mouse o col fuoco da tastiera.
 */
export function Ticker({ clients, onOpen }: { clients: Client[]; onOpen: (id: string) => void }) {
  const lights = useClientLights(clients);
  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLSpanElement>(null);
  const [moving, setMoving] = useState(false);
  const relink = (c: Client) => c.status === 'da-ricollegare';
  // prima chi non è più raggiungibile
  const items = clients.filter((c) => relink(c) || lights.get(c.id)?.light === 'crit').sort((a, b) => Number(relink(b)) - Number(relink(a)));
  const key = items.map((c) => c.id + (lights.get(c.id)?.reasons[0] ?? '')).join();

  useLayoutEffect(() => {
    const b = box.current;
    const r = row.current;
    if (!b || !r) return;
    const measure = () => setMoving(r.scrollWidth > b.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(b);
    return () => ro.disconnect();
  }, [key]);

  if (!items.length)
    return (
      <div className="ticker">
        <span className="ticker__calm">{clients.some((c) => c.status === 'collegato') ? 'Nessun cliente da sistemare' : ''}</span>
      </div>
    );

  const list = (copy: boolean) =>
    items.map((c) => {
      const light = lights.get(c.id)!;
      return (
        <button key={c.id} className="ticker__item no-drag" tabIndex={copy ? -1 : undefined} onClick={() => onOpen(c.id)} title={light.reasons.join('\n')}>
          <LightDot light={light} status={c.status} />
          <span>{c.name}</span>
          <span className={`ticker__code ticker__code--${relink(c) ? 'da-ricollegare' : 'crit'}`}>{relink(c) ? 'da ricollegare' : light.reasons[0]}</span>
        </button>
      );
    });

  return (
    <div className={`ticker${moving ? ' ticker--moving' : ''}`} ref={box} aria-label="Clienti da sistemare">
      <div className="ticker__track" style={{ '--ticker-dur': `${Math.max(28, items.length * 9)}s` } as React.CSSProperties}>
        <span className="ticker__row" ref={row}>
          {list(false)}
        </span>
        {/* seconda copia identica: l'animazione scorre di metà larghezza e riparte senza salti */}
        {moving && (
          <span className="ticker__row" aria-hidden>
            {list(true)}
          </span>
        )}
      </div>
    </div>
  );
}
