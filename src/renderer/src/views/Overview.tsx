import { ArrowRight, Plus } from 'lucide-react';
import type { Client } from '@shared/types';
import { Monogram, StatusBadge } from '@/components/ui';
import { relative, today } from '@/lib/format';

interface Props {
  clients: Client[];
  onOpen: (id: string) => void;
  onNew: () => void;
}

export function Overview({ clients, onOpen, onNew }: Props) {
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
  const rows = [...clients].sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name, 'it'));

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

      <section className="stats" aria-label="Riepilogo">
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
      </section>

      <div className="section-head">
        <h2 className="section-title">Tutti i tenant</h2>
        <span className="muted" style={{ fontSize: 12.5 }}>
          Caselle e licenze compariranno dopo la prima sincronizzazione
        </span>
      </div>

      <div className="ledger-wrap">
      <table className="ledger ledger--fixed">
        <colgroup>
          <col />
          <col style={{ width: 142 }} />
          <col style={{ width: '25%' }} />
          <col style={{ width: 108 }} />
          <col style={{ width: 82 }} />
          <col style={{ width: 86 }} />
          <col style={{ width: 36 }} />
        </colgroup>
        <thead>
          <tr>
            <th>Cliente</th>
            <th>Stato</th>
            <th>Account</th>
            <th>Ultimo accesso</th>
            <th className="num" title="Caselle critiche — disponibile con la sincronizzazione">Critiche</th>
            <th className="num" title="Licenze libere — disponibile con la sincronizzazione">Lic. libere</th>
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
              <td className="mono muted ellipsis" title={c.upn}>{c.upn ?? '—'}</td>
              <td className="muted">{relative(c.loggedAt)}</td>
              <td className="num placeholder-dash">—</td>
              <td className="num placeholder-dash">—</td>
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
