import { Fragment, useEffect, useState } from 'react';
import { ChevronRight, CircleDashed, Info } from 'lucide-react';
import type { CellStatus, Check, Client, DnsCell, DomainRow, SecureScore } from '@shared/types';
import { CHECK_GROUPS, CHECK_STATUS_LABEL } from '@core/tenant';
import { loadTenant, useTenant } from '@/lib/tenant';
import { useKept } from '@/lib/view-state';
import { Accept } from '@/components/Accept';
import { SevIcon, Stat } from './Mailboxes';
import { TenantNeverSynced, TenantToolbar } from './Licenses';
import { FixButtons } from '@/components/Fix';
import { fixForCheck } from '@core/fixes';

/** Come SevIcon, più il «non letto»: grigio, perché non è un verdetto. */
function StatusIcon({ status, size = 14 }: { status: CellStatus; size?: number }) {
  if (status === 'nd') return <CircleDashed size={size} className="sev-ico sev-ico--nd" />;
  return <SevIcon sev={status} size={size} />;
}

/** Cosa si vede: ciò che è da sistemare o migliorare, i controlli non letti, o tutto. */
type Show = 'open' | 'nd' | 'all';

export function Tenant({ client }: { client: Client }) {
  const data = useTenant().data[client.id];
  const [show, setShow] = useKept<Show>(`ten:${client.id}:show`, 'open');
  useEffect(() => {
    if (data === undefined) void loadTenant(client.id);
  }, [client.id, data]);

  if (data === undefined) return <div className="muted" style={{ padding: 40 }}>Caricamento…</div>;
  if (data === null) return <TenantNeverSynced client={client} />;

  const t = data.tenant;
  const s = t.summary;
  const score = t.secureScore;
  const scoreCheck = t.checks.find((c) => c.id === 'secure-score');
  const total = t.checks.length;
  // DKIM da attivare: il primo dominio di posta con la firma non in regola (il pulsante «Sistema» lo propone)
  const dkimDomain = t.domains.find((d) => d.dns && (d.dns.dkim.status === 'crit' || d.dns.dkim.status === 'warn'))?.name;

  // le accettate con nota non sono più da sistemare: si ritrovano in «Tutti»
  const isOpen = (c: Check) => (c.status === 'crit' || c.status === 'warn') && !c.accepted;
  const open = t.checks.filter(isOpen).length;
  // se non c'è nulla da mostrare il filtro non vale: meglio tutti i controlli che una pagina vuota
  const view: Show = (show === 'open' && !open) || (show === 'nd' && !s.nd) ? 'all' : show;
  const visible = (c: Check) => view === 'all' || (view === 'nd' ? c.status === 'nd' : isOpen(c));
  const dnsOpen = t.domains.some((d) => d.dns && DNS_KEYS.some((k) => d.dns![k].status === 'crit' || d.dns![k].status === 'warn'));

  return (
    <>
      <TenantToolbar client={client} data={data} accepted={s.accepted} report="tenant" />

      <section className="stats" style={{ '--cols': 5 } as React.CSSProperties} aria-label="Riepilogo tenant">
        <Stat
          i={0}
          label="Secure Score"
          value={score ? `${score.pct.toLocaleString('it-IT')}%` : '—'}
          empty={!score}
          tone={scoreCheck?.status === 'warn' ? 'warn' : undefined}
          note={
            score ? (
              <>
                {score.delta == null
                  ? `${Math.round(score.current)} punti su ${Math.round(score.max)}`
                  : score.delta === 0
                    ? `stabile da ${score.deltaDays} giorni`
                    : `${score.delta > 0 ? '+' : ''}${score.delta.toLocaleString('it-IT')} punti in ${score.deltaDays} giorni`}
                {score.history.length >= 2 && <Sparkline history={score.history} />}
              </>
            ) : (
              (scoreCheck?.value ?? 'non disponibile')
            )
          }
        />
        <Stat i={1} label="Da sistemare" value={String(s.crit)} empty={!s.crit} tone={s.crit ? 'crit' : undefined} note="controlli critici" />
        <Stat i={2} label="Da migliorare" value={String(s.warn)} empty={!s.warn} tone={s.warn ? 'warn' : undefined} note={`${s.info} con note informative`} />
        <Stat i={3} label="In regola" value={String(s.ok)} tone={s.ok ? 'ok' : undefined} note={`su ${total} controlli`} />
        <Stat i={4} label="Non letti" value={String(s.nd)} empty={!s.nd} note={s.nd ? 'il motivo è accanto a ognuno' : 'tutti i controlli letti'} />
      </section>

      <div className="filters">
        <div className="segmented" role="group" aria-label="Filtra i controlli">
          {(
            [
              ['open', 'Da sistemare e migliorare', open],
              ...(s.nd ? [['nd', 'Non letti', s.nd] as [Show, string, number]] : []),
              ['all', 'Tutti', total],
            ] as [Show, string, number][]
          ).map(([k, label, n]) => (
            <button key={k} aria-pressed={view === k} onClick={() => setShow(k)} disabled={!n}>
              {label} <span className="seg-count">{n}</span>
            </button>
          ))}
        </div>
      </div>

      {CHECK_GROUPS.map((g) => {
        const checks = t.checks.filter((c) => c.group === g.key && visible(c));
        const domains = g.key === 'posta' && t.domains.length > 0 && (view === 'all' || (view === 'open' && dnsOpen));
        if (!checks.length && !domains) return null;
        // i controlli accettati con nota restano in elenco ma non contano
        const crit = checks.filter((c) => c.status === 'crit' && !c.accepted).length;
        const warn = checks.filter((c) => c.status === 'warn' && !c.accepted).length;
        return (
          <section key={g.key} className="check-group">
            <div className="section-head">
              <h2 className="section-title">{g.title}</h2>
              <span className="mono muted">
                {crit > 0 && <span className="txt-crit">{crit} da sistemare</span>}
                {crit > 0 && warn > 0 && ' · '}
                {warn > 0 && <span className="txt-warn">{warn} da migliorare</span>}
                {!crit && !warn && `${checks.length} ${checks.length === 1 ? 'controllo' : 'controlli'}`}
              </span>
            </div>
            {checks.length > 0 && (
              <ul className="card checks">
                {checks.map((c) => (
                  <CheckRow key={c.id} clientId={client.id} check={c} dkimDomain={dkimDomain} />
                ))}
              </ul>
            )}
            {domains && <Domains domains={t.domains} />}
          </section>
        );
      })}

      {t.notes.length > 0 && (
        <div className="notes" style={{ marginTop: 28 }}>
          {t.notes.map((n) => (
            <div key={n} className="note">
              <Info size={14} /> <span>{n}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** Andamento del Secure Score, dalla rilevazione più vecchia alla più recente. */
function Sparkline({ history }: { history: SecureScore['history'] }) {
  const W = 56;
  const H = 16;
  const t0 = Date.parse(history[0].date);
  const span = Date.parse(history[history.length - 1].date) - t0 || 1;
  const low = Math.min(...history.map((h) => h.pct));
  const range = Math.max(...history.map((h) => h.pct)) - low;
  const points = history.map((h) => {
    const x = ((Date.parse(h.date) - t0) / span) * W;
    const y = range ? H - 1 - ((h.pct - low) / range) * (H - 2) : H / 2;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <svg className="spark" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden>
      <polyline points={points.join(' ')} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CheckRow({ clientId, check: c, dkimDomain }: { clientId: string; check: Check; dkimDomain?: string }) {
  // si accetta solo ciò che è segnalato: non un controllo in regola, né uno non letto
  const acceptable = c.status === 'crit' || c.status === 'warn' || c.status === 'info';
  return (
    <li className={`check check--${c.status}${c.accepted ? ' is-accepted' : ''}`}>
      <StatusIcon status={c.status} size={16} />
      <div className="check__title">
        {c.title}
        <span className="sr-only"> · {c.accepted ? 'Accettato con nota' : CHECK_STATUS_LABEL[c.status]}</span>
      </div>
      <div className="selectable">
        <div className="check__value">{c.value}</div>
        {c.detail && <p className="check__detail">{c.detail}</p>}
        {c.items.length > 0 && <Items items={c.items} />}
        {acceptable && (
          <div className="check__accept">
            <Accept clientId={clientId} item={c} what={`${c.title}: ${c.value}`} />
            {!c.accepted && <FixButtons clientId={clientId} fix={fixForCheck(c.id, { dkimDomain })} />}
          </div>
        )}
      </div>
    </li>
  );
}

const ITEMS_SHOWN = 5;

function Items({ items }: { items: string[] }) {
  const [open, setOpen] = useState(false);
  const extra = items.length - ITEMS_SHOWN;
  return (
    <>
      <ul className="check__items">
        {(open ? items : items.slice(0, ITEMS_SHOWN)).map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ul>
      {extra > 0 && (
        <button className="link-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'mostra meno' : extra === 1 ? 'un altro' : `altri ${extra}`}
        </button>
      )}
    </>
  );
}

const DNS_KEYS = ['mx', 'spf', 'dkim', 'dmarc'] as const;

function DnsValue({ cell }: { cell: DnsCell }) {
  return (
    <span className={`dns-cell dns-cell--${cell.status}`} title={cell.detail ?? undefined}>
      <span className={`dot${cell.status === 'nd' ? '' : ` dot--sev-${cell.status}`}`} />
      <span className="ellipsis">{cell.value}</span>
      <span className="sr-only"> · {CHECK_STATUS_LABEL[cell.status]}</span>
    </span>
  );
}

function Domains({ domains }: { domains: DomainRow[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <h3 className="eyebrow check-group__sub">Domini</h3>
      <div className="ledger-wrap ledger-wrap--scroll">
        <table className="ledger ledger--fixed dns">
          <colgroup>
            <col />
            <col style={{ width: '17%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: '15%' }} />
            <col style={{ width: '15%' }} />
          </colgroup>
          <thead>
            <tr>
              <th>Dominio</th>
              {DNS_KEYS.map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {domains.map((d) => {
              const dns = d.dns;
              const isOpen = open === d.name;
              return (
                <Fragment key={d.name}>
                  {/* il clic sul pulsante risale alla riga: un solo gestore per mouse e tastiera */}
                  <tr className={dns ? (isOpen ? 'is-open' : undefined) : 'is-static'} onClick={dns ? () => setOpen(isOpen ? null : d.name) : undefined}>
                    <td>
                      <div className="who__line">
                        {dns ? (
                          <button className="row-toggle" aria-expanded={isOpen} aria-label={`Dettaglio DNS di ${d.name}`}>
                            <ChevronRight size={14} />
                          </button>
                        ) : (
                          <span className="row-toggle" aria-hidden />
                        )}
                        <span className="who__name ellipsis selectable" title={d.name}>
                          {d.name}
                        </span>
                        {d.isDefault && <span className="tag tag--accent">predefinito</span>}
                        {d.isInitial && <span className="tag">iniziale</span>}
                        {!d.verified && <span className="tag">non verificato</span>}
                      </div>
                      {!dns && (
                        <div className="who__sub dns__skipped" title="Dominio tecnico, non verificato o non usato per la posta">
                          non controllato
                        </div>
                      )}
                    </td>
                    {DNS_KEYS.map((k) => (
                      <td key={k}>{dns ? <DnsValue cell={dns[k]} /> : <span className="muted">—</span>}</td>
                    ))}
                  </tr>
                  {dns && isOpen && (
                    <tr className="dns-detail">
                      <td colSpan={5}>
                        <dl className="selectable">
                          {DNS_KEYS.map((k) => (
                            <Fragment key={k}>
                              <dt>{k}</dt>
                              <dd>
                                <DnsValue cell={dns[k]} />
                                {dns[k].detail && <p className="check__detail">{dns[k].detail}</p>}
                                {dns[k].records.map((r, i) => (
                                  <code key={i}>{r}</code>
                                ))}
                              </dd>
                            </Fragment>
                          ))}
                        </dl>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
