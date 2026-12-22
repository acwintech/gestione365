import { ArrowDown, ArrowRight, ArrowUp, LoaderCircle, Plus, RefreshCw, Square, X } from 'lucide-react';
import type { Client, Light } from '@shared/types';
import { LightDot, Monogram } from '@/components/ui';
import { bytes, day, growth, openOnKey, relative, shortDate, today } from '@/lib/format';
import { useClientLights } from '@/lib/lights';
import { useMailboxes } from '@/lib/mailboxes';
import { useTenant } from '@/lib/tenant';
import { useRoom } from '@/lib/room';
import { useKept } from '@/lib/view-state';
import { cancelSyncAll, dismissSyncAll, syncAll, useSyncAll } from '@/lib/sync-all';
import { Stat } from './Mailboxes';

interface Props {
  clients: Client[];
  onOpen: (id: string) => void;
  onNew: () => void;
}

type SortKey = 'light' | 'name' | 'mailboxes' | 'space' | 'licenses' | 'tenant' | 'renewal' | 'updated';
/** Un riquadro del riepilogo che filtra la tabella: un colore del semaforo, o l'accesso da rinnovare. */
type Filter = Light | 'relink' | null;
const FILTER_LABEL: Record<NonNullable<Filter>, string> = { crit: 'da sistemare', warn: 'da migliorare', ok: 'in regola', nd: 'senza dati', relink: 'da ricollegare' };
/** Verso del primo clic: i nomi dalla A, le date dalla più vicina o più vecchia, i numeri dal più alto. */
const FIRST_DIR: Record<SortKey, 1 | -1> = { light: 1, name: 1, mailboxes: -1, space: -1, licenses: -1, tenant: -1, renewal: 1, updated: 1 };

/** Prima chi va guardato: rossi, ambra, verdi, e in fondo chi non ha dati. */
const LIGHT_ORDER: Record<Light, number> = { crit: 0, warn: 1, ok: 2, nd: 3 };

export function Overview({ clients, onOpen, onNew }: Props) {
  const mbx = useMailboxes();
  const ten = useTenant();
  const mailboxes = mbx.summaries;
  const tenants = ten.summaries;
  const isBusy = (id: string) => !!mbx.syncing[id] || !!ten.syncing[id] || !!mbx.remote[id] || !!ten.remote[id];
  const lights = useClientLights(clients);
  const [filter, setFilter] = useKept<Filter>('reg:filter', null);
  const [sort, setSort] = useKept<{ key: SortKey; dir: 1 | -1 }>('reg:sort', { key: 'light', dir: 1 });
  const { content } = useRoom();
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

  const count: Record<Light, number> = { crit: 0, warn: 0, ok: 0, nd: 0 };
  for (const l of lights.values()) count[l.light]++;
  const relink = clients.filter((c) => c.status === 'da-ricollegare').length;
  // con meno spazio si toglie lo spazio usato, poi anche licenze, rinnovo e aggiornamento: restano nella scheda
  const roomy = content >= 900;
  const counts = content >= 480; // sul telefono: semaforo, nome e motivo
  const cols = { space: content >= 770, licenses: content >= 600, renewal: content >= 600, updated: content >= 600 };

  /** Il più vecchio tra i due aggiornamenti: è quello che dice quanto ci si può fidare della riga. */
  const oldest = (id: string) => {
    const m = mailboxes[id]?.takenAt;
    const t = tenants[id]?.takenAt;
    return m && t ? (m < t ? m : t) : (m ?? t);
  };
  // prima i critici, a parità gli avvisi
  const pair = (x?: { crit: number; warn: number }) => (x ? x.crit * 10_000 + x.warn : null);
  const value = (c: Client): number | string | null => {
    switch (sort.key) {
      case 'light':
        return LIGHT_ORDER[lights.get(c.id)!.light];
      case 'name':
        return null; // decide il nome, qui sotto
      case 'mailboxes':
        return pair(mailboxes[c.id]);
      case 'space':
        return mailboxes[c.id]?.usedBytes ?? null;
      case 'licenses':
        return tenants[c.id]?.availableLicenses ?? null;
      case 'tenant':
        return pair(tenants[c.id]);
      case 'renewal':
        return tenants[c.id]?.nextRenewal?.date ?? null;
      case 'updated':
        return oldest(c.id) ?? null;
    }
  };
  const byName = (a: Client, b: Client) => a.name.localeCompare(b.name, 'it');
  const matches = (c: Client, f: Filter) => !f || (f === 'relink' ? c.status === 'da-ricollegare' : lights.get(c.id)!.light === f);
  // un filtro rimasto senza clienti (l'ultimo è stato sistemato) non lascia la tabella vuota
  const active = filter && clients.some((c) => matches(c, filter)) ? filter : null;
  const rows = clients
    .filter((c) => matches(c, active))
    .sort((a, b) => {
      if (sort.key === 'name') return byName(a, b) * sort.dir;
      const x = value(a);
      const y = value(b);
      // chi non ha il dato sta in fondo in ogni verso
      if (x === null || y === null) return x === y ? byName(a, b) : x === null ? 1 : -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || byName(a, b);
    });
  const toggle = (f: NonNullable<Filter>) => ({ pressed: active === f, onClick: () => setFilter(active === f ? null : f) });
  const th = (key: SortKey, label: string, title: string, sub?: React.ReactNode, cls?: string) => {
    const on = sort.key === key;
    return (
      <th className={cls} title={title} aria-sort={on ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
        <button className={`th-sort${on ? ' th-sort--on' : ''}`} onClick={() => setSort({ key, dir: on ? ((-sort.dir) as 1 | -1) : FIRST_DIR[key] })}>
          {label}
          {on && (sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
        </button>
        {sub}
      </th>
    );
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">{today()}</div>
          <h1 className="page-title" style={{ marginTop: 10 }}>
            Registro <em>clienti</em>
          </h1>
        </div>
        <SyncAllButton clients={clients} isBusy={isBusy} />
      </header>

      <SyncAllStrip onOpen={onOpen} />

      <section className="stats" style={{ '--cols': 5 } as React.CSSProperties} aria-label="Riepilogo">
        <Stat i={0} label="Da sistemare" value={String(count.crit)} empty={!count.crit} tone={count.crit ? 'crit' : undefined} note="almeno un problema critico" {...toggle('crit')} />
        <Stat i={1} label="Da migliorare" value={String(count.warn)} empty={!count.warn} tone={count.warn ? 'warn' : undefined} note="avvisi o cambiamenti" {...toggle('warn')} />
        <Stat i={2} label="In regola" value={String(count.ok)} empty={!count.ok} tone={count.ok ? 'ok' : undefined} note={`su ${clients.length === 1 ? '1 cliente' : `${clients.length} clienti`}`} {...toggle('ok')} />
        <Stat i={3} label="Senza dati" value={String(count.nd)} empty={!count.nd} note="mai collegati o mai aggiornati" {...toggle('nd')} />
        <Stat i={4} label="Da ricollegare" value={String(relink)} empty={!relink} tone={relink ? 'warn' : undefined} note="accesso da rinnovare" {...toggle('relink')} />
      </section>

      <div className="section-head">
        <h2 className="section-title">{active ? `Tenant ${FILTER_LABEL[active]}` : 'Tutti i tenant'}</h2>
        {active ? (
          <button className="link-btn" onClick={() => setFilter(null)}>
            {rows.length} di {clients.length} · mostra tutti
          </button>
        ) : (
          <span className="muted" style={{ fontSize: 12.5 }}>
            Numeri dell’ultimo aggiornamento di caselle, licenze e tenant
          </span>
        )}
      </div>

      <div className="ledger-wrap ledger-wrap--scroll">
        <table className="ledger ledger--fixed reg">
          <colgroup>
            <col style={{ width: 36 }} />
            <col />
            {counts && <col style={{ width: roomy ? 136 : 92 }} />}
            {cols.space && <col style={{ width: 104 }} />}
            {cols.licenses && <col style={{ width: 88 }} />}
            {counts && <col style={{ width: 84 }} />}
            {cols.renewal && <col style={{ width: 100 }} />}
            {cols.updated && <col style={{ width: 104 }} />}
            <col style={{ width: 26 }} />
          </colgroup>
          <thead>
            <tr>
              {th('light', '!', 'Ordina per semaforo: prima chi va sistemato')}
              {th('name', 'Cliente', 'Sotto il nome, il primo motivo del semaforo')}
              {/* sotto ogni titolo cosa dicono i numeri: si legge senza passare il mouse */}
              {counts && th('mailboxes', 'Caselle', 'Caselle in tutto · critiche / da guardare', <Legend crit="critiche" warn="avvisi" />, 'num')}
              {cols.space && th('space', 'Spazio', 'Spazio usato dalle caselle principali e crescita al mese', <span className="th__sub">usato</span>, 'num')}
              {cols.licenses && th('licenses', 'Licenze', 'Licenze pagate e non assegnate; sotto, quelle assegnate a utenti disattivati o inattivi', <span className="th__sub">libere</span>, 'num')}
              {counts && th('tenant', 'Tenant', 'Controlli del tenant da sistemare / da migliorare', <Legend crit="critici" warn="avvisi" />, 'num')}
              {cols.renewal && th('renewal', 'Rinnovo', 'Prossimo rinnovo o scadenza tra gli abbonamenti a pagamento', <span className="th__sub">prossimo</span>)}
              {cols.updated && th('updated', 'Aggiornato', 'Il più vecchio tra l’aggiornamento delle caselle e quello di licenze e tenant', <span className="th__sub">dati</span>)}
              <th aria-hidden />
            </tr>
          </thead>
          <tbody>
            {rows.map((c, i) => {
              const light = lights.get(c.id)!;
              const m = mailboxes[c.id];
              const t = tenants[c.id];
              const domain = c.tenantDomain?.replace(/\.onmicrosoft\.com$/i, '');
              const renewal = t?.nextRenewal;
              const seenAt = oldest(c.id);
              return (
                <tr key={c.id} style={{ '--i': i } as React.CSSProperties} onClick={() => onOpen(c.id)} onKeyDown={(e) => openOnKey(e, () => onOpen(c.id))} tabIndex={0}>
                  <td>
                    <LightDot light={light} status={c.status} />
                  </td>
                  <td>
                    <div className="who">
                      <Monogram name={c.name} />
                      <div className="reg__id">
                        {/* nome e accesso sulla prima riga: sotto, il motivo ha tutta la larghezza */}
                        <div className="reg__top">
                          <span className="who__name ellipsis" title={c.tenantDomain}>
                            {c.name}
                          </span>
                          {/* niente badge di stato: lo dicono già il pallino e, sotto, il motivo («accesso da rinnovare», «mai collegato») */}
                        </div>
                        {light.reasons.length ? (
                          <div className={`who__sub reg__why reg__why--${light.light}`} title={light.reasons.join('\n')}>
                            <span className="ellipsis">{light.reasons[0]}</span>
                            {light.reasons.length > 1 && <span className="more">+{light.reasons.length - 1}</span>}
                          </div>
                        ) : (
                          <div className="who__sub ellipsis">{domain ?? 'in regola'}</div>
                        )}
                      </div>
                    </div>
                  </td>
                  {counts && (
                    <td className="num">
                      {m ? (
                        <span className="tally" title={`${m.total} caselle: ${m.crit} critiche, ${m.warn} da guardare`}>
                          {content >= 600 && (
                            <>
                              <span className="tally__total">
                                {m.total}
                                {roomy && <span className="tally__unit">{m.total === 1 ? 'casella' : 'caselle'}</span>}
                              </span>
                              <span className="tally__dot">·</span>
                            </>
                          )}
                          <Pair crit={m.crit} warn={m.warn} />
                        </span>
                      ) : (
                        <span className="placeholder-dash">—</span>
                      )}
                    </td>
                  )}
                  {cols.space && (
                    <td className="num">
                      {m ? (
                        <>
                          {bytes(m.usedBytes)}
                          {m.growthPerMonth != null && <div className="who__sub">{growth(m.growthPerMonth)}</div>}
                        </>
                      ) : (
                        <span className="placeholder-dash">—</span>
                      )}
                    </td>
                  )}
                  {cols.licenses && (
                    <td className="num">
                      {t ? (
                        <>
                          <span className={t.availableLicenses ? undefined : 'placeholder-dash'}>{t.availableLicenses}</span>
                          {t.wastedLicenses > 0 && <div className="who__sub txt-warn">{t.wastedLicenses === 1 ? '1 sprecata' : `${t.wastedLicenses} sprecate`}</div>}
                        </>
                      ) : (
                        <span className="placeholder-dash">—</span>
                      )}
                    </td>
                  )}
                  {counts && <td className="num">{t ? <Pair crit={t.crit} warn={t.warn} /> : <span className="placeholder-dash">—</span>}</td>}
                  {cols.renewal && (
                    <td className="cell-small">
                      {renewal ? (
                        <span className={`mono nowrap${renewal.days <= 30 ? ' txt-warn' : ''}`} title={`${renewal.name} · ${renewal.days === 0 ? 'oggi' : renewal.days === 1 ? 'domani' : `tra ${renewal.days} giorni`}`}>
                          {day(renewal.date)}
                        </span>
                      ) : (
                        <span className="placeholder-dash">—</span>
                      )}
                    </td>
                  )}
                  {cols.updated && (
                    <td
                      className={`cell-small${m && t ? '' : ' muted'}`}
                      title={`Caselle: ${m ? shortDate(m.takenAt) : 'mai lette'}\nLicenze e tenant: ${t ? shortDate(t.takenAt) : 'mai letti'}`}
                    >
                      {isBusy(c.id) ? (
                        <span className="reg__busy">
                          <LoaderCircle size={12} className="spin" /> in corso
                        </span>
                      ) : seenAt ? (
                        relative(seenAt)
                      ) : (
                        'mai'
                      )}
                    </td>
                  )}
                  <td>
                    <ArrowRight size={15} className="row-go" />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SyncAllButton({ clients, isBusy }: { clients: Client[]; isBusy: (id: string) => boolean }) {
  const all = useSyncAll();
  const ready = clients.filter((c) => c.status === 'collegato').length;
  if (all.running)
    return (
      <button className="btn" onClick={cancelSyncAll} disabled={all.cancelled} title="Ferma la coda e annulla gli aggiornamenti in corso">
        <LoaderCircle size={14} className="spin" />
        {all.cancelled ? 'Annullamento…' : 'Annulla'}
        {!all.cancelled && <Square size={11} style={{ opacity: 0.6 }} />}
      </button>
    );
  return (
    <button
      className="btn btn--primary"
      onClick={() => void syncAll(clients, isBusy)}
      disabled={!ready}
      title={ready ? `Caselle, licenze e tenant di ${ready === 1 ? '1 cliente collegato' : `${ready} clienti collegati`}, due alla volta` : 'Nessun cliente collegato'}
    >
      <RefreshCw size={14} /> Aggiorna tutti
    </button>
  );
}

/** Avanzamento di «Aggiorna tutti» e, finito il giro, il riepilogo con gli errori. */
function SyncAllStrip({ onOpen }: { onOpen: (id: string) => void }) {
  const all = useSyncAll();
  if (!all.running && !all.finishedAt) return null;
  const pct = all.total ? (all.done / all.total) * 100 : 0;
  const { ok } = all;
  return (
    <section className={`syncall${!all.running && all.failures.length ? ' syncall--warn' : ''}`} aria-live="polite">
      <div className="syncall__row">
        {all.running ? (
          <span className="term">
            <span className="term__caret">&gt;</span> {all.cancelled ? 'Annullamento in corso' : 'Aggiornamento di tutti i clienti'}{' '}
            <b className="mono">
              {all.done}/{all.total}
            </b>
            {all.active.length > 0 && <span className="muted"> · {all.active.join(', ')}</span>}
          </span>
        ) : (
          <span>
            {all.cancelled ? 'Aggiornamento interrotto: ' : 'Aggiornamento finito: '}
            <b>
              {ok} {ok === 1 ? 'cliente aggiornato' : 'clienti aggiornati'}
            </b>
            {all.failures.length > 0 && <span className="txt-warn"> · {all.failures.length} con errori</span>}
            {all.skipped.length > 0 && <span className="muted"> · saltati perché non collegati: {all.skipped.join(', ')}</span>}
          </span>
        )}
        {!all.running && (
          <button className="btn btn--ghost btn--icon btn--sm" onClick={dismissSyncAll} title="Chiudi" aria-label="Chiudi il riepilogo">
            <X size={14} />
          </button>
        )}
      </div>
      {all.running && (
        <span className="progress syncall__bar" aria-hidden>
          <span style={{ width: `${pct}%` }} />
        </span>
      )}
      {all.failures.length > 0 && (
        <ul className="syncall__errors">
          {all.failures.map((f) => (
            <li key={f.clientId}>
              <button className="linkish" onClick={() => onOpen(f.clientId)}>
                {f.name}
              </button>
              <span className="muted">{f.error}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Critici / da attenzionare: lo zero resta, ma spento. */
/** Legenda sotto il titolo di una colonna a coppia: i colori sono gli stessi dei numeri. */
function Legend({ crit, warn }: { crit: string; warn: string }) {
  return (
    <span className="th__sub">
      <span className="th__crit">{crit}</span> / <span className="th__warn">{warn}</span>
    </span>
  );
}

function Pair({ crit, warn }: { crit: number; warn: number }) {
  return (
    <>
      <span className={crit ? 'num--crit' : 'placeholder-dash'}>{crit}</span>
      <span className="reg__sep">/</span>
      <span className={warn ? 'num--warn' : 'placeholder-dash'}>{warn}</span>
    </>
  );
}
