import { ArrowRight, Plus } from 'lucide-react';
import type { Client } from '@shared/types';
import { Monogram, StatusBadge } from '@/components/ui';
import { bytes, relative, today } from '@/lib/format';
import { useMailboxes } from '@/lib/mailboxes';

interface Props {
  clients: Client[];
  onOpen: (id: string) => void;
  onNew: () => void;
}

export function Overview({ clients, onOpen, onNew }: Props) {
  const { summaries } = useMailboxes();
  if (!clients.length) {
    return (
      <div className="page">
        <div className="empty">
          <div>
            <h1 className="empty__title">Il registro è vuoto.</h1>
            <p>
              Aggiungi il primo cliente: al primo collegamento un suo Global Admin approva l’app, poi resti collegato e
              passi da un tenant all’altro con un clic.
            </p>
            <button className="btn btn--primary" onClick={onNew}>
              <Plus size={15} /> Aggiungi un cliente
            </button>
          </div>
        </div>
      </div>
    );
  }

  const linked = clients.filter((c) => c.status === 'collegato').length;
  const relink = clients.filter((c) => c.status === 'da-ricollegare').length;
  const fresh = clients.filter((c) => c.status === 'nuovo').length;
  // Prima chi va sistemato, poi gli altri in ordine alfabetico
  const order = { 'da-ricollegare': 0, nuovo: 1, collegato: 2 } as const;
  const crit = (id: string) => summaries[id]?.crit ?? -1;
  const rows = [...clients].sort((a, b) => order[a.status] - order[b.status] || crit(b.id) - crit(a.id) || a.name.localeCompare(b.name, 'it'));
  const totalCrit = Object.entries(summaries).reduce((n, [id, s]) => n + (clients.some((c) => c.id === id) ? s.crit : 0), 0);
  const synced = clients.filter((c) => summaries[c.id]).length;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">{today()}</div>
          <h1 className="page-title" style={{ marginTop: 10 }}>
            Registro <em>clienti</em>
          </h1>
        </div>
      </header>

      <section className="stats" style={{ '--cols': 5 } as React.CSSProperties} aria-label="Riepilogo">
        <div className="stat" style={{ '--i': 0 } as React.CSSProperties}>
          <div className="eyebrow">Clienti</div>
          <div className="stat__value">{clients.length}</div>
        </div>
        <div className="stat stat--ok" style={{ '--i': 1 } as React.CSSProperties}>
          <div className="eyebrow">Collegati</div>
          <div className="stat__value">{linked}</div>
        </div>
        <div className={`stat${relink ? ' stat--warn' : ''}`} style={{ '--i': 2 } as React.CSSProperties}>
          <div className="eyebrow">Da ricollegare</div>
          <div className={`stat__value${relink ? '' : ' stat__value--empty'}`}>{relink}</div>
        </div>
        <div className="stat" style={{ '--i': 3 } as React.CSSProperties}>
          <div className="eyebrow">Mai collegati</div>
          <div className={`stat__value${fresh ? '' : ' stat__value--empty'}`}>{fresh}</div>
        </div>
        <div className={`stat${totalCrit ? ' stat--crit' : ''}`} style={{ '--i': 4 } as React.CSSProperties}>
          <div className="eyebrow">Caselle critiche</div>
          <div className={`stat__value${synced ? '' : ' stat__value--empty'}`}>{synced ? totalCrit : '—'}</div>
          <div className="stat__note">{synced ? `su ${synced} ${synced === 1 ? 'cliente aggiornato' : 'clienti aggiornati'}` : 'nessun cliente aggiornato'}</div>
        </div>
      </section>

      <div className="section-head">
        <h2 className="section-title">Tutti i tenant</h2>
        <span className="muted" style={{ fontSize: 12.5 }}>
          Numeri dell’ultimo aggiornamento delle caselle di ogni cliente
        </span>
      </div>

      <div className="ledger-wrap">
      <table className="ledger ledger--fixed">
        <colgroup>
          <col />
          <col style={{ width: 142 }} />
          <col style={{ width: 74 }} />
          <col style={{ width: 96 }} />
          <col style={{ width: 78 }} />
          <col style={{ width: 92 }} />
          <col style={{ width: 120 }} />
          <col style={{ width: 36 }} />
        </colgroup>
        <thead>
          <tr>
            <th>Cliente</th>
            <th>Stato</th>
            <th className="num">Caselle</th>
            <th className="num">Spazio</th>
            <th className="num">Critiche</th>
            <th className="num">Attenzione</th>
            <th>Aggiornato</th>
            <th aria-hidden />
          </tr>
        </thead>
        <tbody>
          {rows.map((c, i) => (
            <tr key={c.id} style={{ '--i': i } as React.CSSProperties} onClick={() => onOpen(c.id)}>
              <td>
                <div className="who">
                  <Monogram name={c.name} />
                  <div style={{ minWidth: 0 }}>
                    <div className="who__name ellipsis">{c.name}</div>
                    <div className="who__sub ellipsis" title={c.tenantDomain}>
                      {c.tenantDomain ? c.tenantDomain.replace(/\.onmicrosoft\.com$/i, '') : 'da collegare'}
                    </div>
                  </div>
                </div>
              </td>
              <td>
                <StatusBadge status={c.status} />
              </td>
              <SummaryCells id={c.id} />
              <td style={{ width: 28 }}>
                <ArrowRight size={15} className="row-go" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}

function SummaryCells({ id }: { id: string }) {
  const s = useMailboxes().summaries[id];
  if (!s)
    return (
      <>
        <td className="num placeholder-dash">—</td>
        <td className="num placeholder-dash">—</td>
        <td className="num placeholder-dash">—</td>
        <td className="num placeholder-dash">—</td>
        <td className="muted">mai</td>
      </>
    );
  return (
    <>
      <td className="num">{s.total}</td>
      <td className="num">{bytes(s.usedBytes)}</td>
      <td className={`num${s.crit ? ' num--crit' : ' placeholder-dash'}`}>{s.crit}</td>
      <td className={`num${s.warn ? ' num--warn' : ' placeholder-dash'}`}>{s.warn}</td>
      <td className="muted">{relative(s.takenAt)}</td>
    </>
  );
}
