import { useEffect, useMemo, useState } from 'react';
import { FileText, Info, KeyRound, LoaderCircle, PencilLine, RefreshCw, Search, Square, UserPlus } from 'lucide-react';
import type { Client, SkuRow, SubscriptionView, TenantData, TenantReportKind } from '@shared/types';
import { api } from '@/lib/api';
import { cancelTenantSync, loadTenant, setSkuPrice, syncTenant, TENANT_PHASES, tenantProgressText, useTenant } from '@/lib/tenant';
import { duration, euro, relative, shortDate } from '@/lib/format';
import { useToast } from '@/components/toasts';
import { Accept, AcceptedCount } from '@/components/Accept';
import { Meter, SEV_LABEL, SevIcon, Stat } from './Mailboxes';
import { FixButtons } from '@/components/Fix';
import { fixForLicenseIssue } from '@core/fixes';
import { LicenseDialog } from './LicenseDialog';
import { NewUserDialog } from './UserDialogs';
import { useCan } from '@/lib/portal';
import { LIST_PRICES_NOTE } from '@core/list-prices';

/** Pulsante «Aggiorna» di Licenze e Tenant: è un solo aggiornamento per le due sezioni. */
export function TenantSyncButton({ client }: { client: Client }) {
  const toast = useToast();
  const { syncing } = useTenant();
  const disabled = client.status !== 'collegato';
  const run = async () => {
    const r = await syncTenant(client.id);
    if (r.ok) toast('ok', `Licenze e tenant aggiornati in ${duration(r.data.durationMs)}`);
    else if (r.error !== 'Aggiornamento annullato') toast('err', r.error);
  };
  if (syncing[client.id])
    return (
      <button className="btn" onClick={() => void cancelTenantSync(client.id)} title="Annulla l’aggiornamento">
        <LoaderCircle size={14} className="spin" />
        Annulla
        <Square size={11} style={{ opacity: 0.6 }} />
      </button>
    );
  return (
    <button className="btn btn--primary" onClick={run} disabled={disabled} title={disabled ? 'Collega prima il cliente' : 'Legge licenze, impostazioni e DNS del tenant'}>
      <RefreshCw size={14} /> Aggiorna
    </button>
  );
}

/** Riga «aggiornato X fa» o avanzamento, con il pulsante; condivisa con la scheda Tenant. */
export function TenantToolbar({ client, data, accepted, report }: { client: Client; data: TenantData; accepted: number; report: TenantReportKind }) {
  const { syncing, progress } = useTenant();
  const p = progress[client.id];
  const toast = useToast();
  const [exporting, setExporting] = useState(false);
  const exportPdf = async () => {
    setExporting(true);
    const r = await api.tenant.exportPdf(client.id, report);
    setExporting(false);
    if (!r.ok) toast('err', r.error);
    else if (r.data) toast('ok', `Report salvato: ${r.data.split('/').pop()}`);
  };
  return (
    <div className="toolbar">
      <div className="toolbar__info">
        {syncing[client.id] ? (
          <>
            <span className="term">
              <span className="term__caret">&gt;</span> {tenantProgressText(p)}
            </span>
            <span className="progress" aria-hidden>
              <span style={{ width: `${p ? ((TENANT_PHASES.indexOf(p.phase) + 1) / (TENANT_PHASES.length + 1)) * 100 : 0}%` }} />
            </span>
          </>
        ) : (
          <span className="muted">
            Aggiornato <b className="toolbar__strong">{relative(data.takenAt)}</b> · {shortDate(data.takenAt)} · in {duration(data.durationMs)}
            <AcceptedCount n={accepted} />
          </span>
        )}
      </div>
      <div className="toolbar__actions">
        <button className="btn" onClick={exportPdf} disabled={!!syncing[client.id] || exporting} title="Report da consegnare al cliente">
          {exporting ? <LoaderCircle size={14} className="spin" /> : <FileText size={14} />} Report PDF
        </button>
        <TenantSyncButton client={client} />
      </div>
    </div>
  );
}

/** Stato vuoto di Licenze e Tenant: nessun aggiornamento salvato. */
export function TenantNeverSynced({ client }: { client: Client }) {
  const { syncing, progress } = useTenant();
  return (
    <div className="upcoming">
      <div>
        <span className="badge">
          <KeyRound size={12} /> Licenze e tenant · mai letti
        </span>
        <h2 className="upcoming__lead">
          Nessun dato, <em>ancora</em>.
        </h2>
        <p>
          L’aggiornamento legge in sola lettura abbonamenti, utenti e impostazioni da Graph, la configurazione della
          posta da Exchange e i record DNS dei domini. È uno solo per Licenze e Tenant, separato da quello delle caselle.
        </p>
        <div className="panel__actions">
          <TenantSyncButton client={client} />
        </div>
        {client.status !== 'collegato' && <p className="muted" style={{ marginTop: 14 }}>Collega prima il cliente dalla Panoramica.</p>}
        {syncing[client.id] && <p className="mono muted" style={{ marginTop: 14 }}>&gt; {tenantProgressText(progress[client.id])}</p>}
      </div>
      <ul className="feature-list">
        {[
          ['Abbonamenti', 'totali, assegnate, libere, rinnovo'],
          ['Licenze sprecate', 'utenti disattivati o senza accessi da 90 giorni'],
          ['Spesa', 'con i prezzi che inserisci: spesa e spreco al mese'],
          ['Identità', 'Security Defaults o accesso condizionale, Global Admin, MFA'],
          ['DNS della posta', 'MX, SPF, DKIM, DMARC per ogni dominio'],
          ['Secure Score', 'valore attuale e variazione'],
        ].map(([b, s], i) => (
          <li key={b} style={{ '--i': i } as React.CSSProperties}>
            <span className="n">{String(i + 1).padStart(2, '0')}</span>
            <b>{b}</b>
            <span>{s}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Licenses({ client }: { client: Client }) {
  const data = useTenant().data[client.id];
  // a ogni apertura: i conti dipendono dai prezzi (comuni a tutti i clienti) e dall'ultimo aggiornamento delle caselle
  useEffect(() => {
    void loadTenant(client.id);
  }, [client.id]);

  if (data === undefined) return <div className="muted" style={{ padding: 40 }}>Caricamento…</div>;
  if (data === null) return <TenantNeverSynced client={client} />;

  const lic = data.licenses;
  const s = lic.summary;
  const paid = lic.skus.filter((k) => !k.free);
  const free = lic.skus.filter((k) => k.free);
  const critical = paid.filter((k) => k.status === 'crit').length;
  const priceNote = s.monthly == null ? 'prezzi da inserire, colonna «Prezzo» sotto' : s.unpriced > 0 ? `${s.unpriced} ${s.unpriced === 1 ? 'abbonamento' : 'abbonamenti'} senza prezzo` : null;

  return (
    <>
      <TenantToolbar client={client} data={data} accepted={s.accepted} report="licenze" />

      <section className="stats stats--lic" aria-label="Riepilogo licenze">
        <Stat
          i={0}
          label="Abbonamenti"
          value={String(s.subscriptions)}
          tone={critical ? 'crit' : undefined}
          note={critical ? `${critical} da sistemare subito` : `a pagamento${free.length ? ` · ${free.length} ${free.length === 1 ? 'gratuito' : 'gratuiti'}` : ''}`}
        />
        <Stat i={1} label="Licenze" value={`${s.assigned}/${s.total}`} note="assegnate su totali" />
        <Stat i={2} label="Libere" value={String(s.available)} empty={!s.available} note="pagate e non assegnate" />
        <Stat i={3} label="Sprecate" value={String(s.wasted)} empty={!s.wasted} tone={s.wasted ? 'warn' : undefined} note="utenti disattivati o inattivi" />
        <Stat i={4} label="Spesa al mese" value={euro(s.monthly)} empty={s.monthly == null} note={priceNote ?? 'tutti gli abbonamenti'} />
        <Stat i={5} label="Spreco al mese" value={euro(s.monthlyWaste)} empty={s.monthlyWaste == null} tone={s.monthlyWaste ? 'warn' : undefined} note={priceNote ?? 'libere e sprecate'} />
      </section>

      <div className="section-head">
        <h2 className="section-title">Abbonamenti</h2>
        <span className="muted" style={{ fontSize: 12.5 }}>
          Prezzi in € al mese per licenza, uguali per tutti i clienti: <span className="price-legend">in grigio</span> il listino Microsoft, modificabile a mano
        </span>
      </div>
      <div className="ledger-wrap ledger-wrap--scroll">
        <table className="ledger ledger--fixed ledger--static mbx lic lic--skus">
          <colgroup>
            <col style={{ width: 42 }} />
            <col />
            <col style={{ width: 128 }} />
            <col style={{ width: 60 }} />
            <col style={{ width: 148 }} />
            <col style={{ width: 104 }} />
            <col style={{ width: 106 }} />
            <col style={{ width: 106 }} />
          </colgroup>
          <thead>
            <tr>
              <th>!</th>
              <th>Abbonamento</th>
              <th>Assegnate</th>
              <th className="num">Libere</th>
              <th title="Prossimo rinnovo o scadenza: Microsoft non dice quale dei due">Rinnovo</th>
              <th className="num" title="€ al mese per licenza">
                Prezzo
              </th>
              <th className="num" title="Spesa al mese">
                Spesa
              </th>
              <th className="num" title="Costo al mese di libere e sprecate">
                Spreco
              </th>
            </tr>
          </thead>
          <tbody>
            {paid.map((k) => (
              <SkuRows key={k.skuId} clientId={client.id} sku={k} />
            ))}
            {free.length > 0 && (
              <tr className="ledger__group">
                <td colSpan={8}>Gratuiti e di prova</td>
              </tr>
            )}
            {free.map((k) => (
              <SkuRows key={k.skuId} clientId={client.id} sku={k} />
            ))}
            {!lic.skus.length && (
              <tr>
                <td colSpan={8} className="muted" style={{ textAlign: 'center', padding: 28 }}>
                  Nessun abbonamento letto.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Users client={client} data={data} />

      {lic.sharedNeedingLicense.length > 0 && (
        <section style={{ marginTop: 40 }}>
          <div className="section-head">
            <h2 className="section-title">Condivise che richiedono una licenza</h2>
            <span className="muted" style={{ fontSize: 12.5 }}>
              Dall’ultimo aggiornamento delle caselle
            </span>
          </div>
          <div className="ledger-wrap ledger-wrap--scroll">
            <table className="ledger ledger--fixed ledger--static mbx lic">
              <colgroup>
                <col style={{ width: 42 }} />
                <col style={{ width: '32%' }} />
                <col />
              </colgroup>
              <tbody className="selectable">
                {lic.sharedNeedingLicense.map((m) => (
                  <tr key={m.address}>
                    <td className="sev-cell">
                      <SevIcon sev="warn" size={16} />
                    </td>
                    <td>
                      <div className="who__name ellipsis" title={m.name}>
                        {m.name}
                      </div>
                      <div className="who__sub ellipsis" title={m.address}>
                        {m.address}
                      </div>
                    </td>
                    <td className="cell-small">{m.text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {lic.notes.length > 0 && (
        <div className="notes" style={{ marginTop: 28 }}>
          {lic.notes.map((n) => (
            <div key={n} className="note">
              <Info size={14} /> <span>{n}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** Ciò che non va su un abbonamento o un utente (`owner`); le segnalazioni accettate con nota restano, attenuate. */
function IssueLines({ clientId, owner, issues, userId }: { clientId: string; owner: string; issues: SkuRow['issues']; userId?: string }) {
  return (
    <ul className="row-issues selectable">
      {issues.map((i) => (
        <li key={i.key} className={i.accepted ? 'is-accepted' : `row-issues__i--${i.sev}`}>
          {i.text}
          <Accept clientId={clientId} item={i} what={`${owner}: ${i.text}`} />
          {!i.accepted && <FixButtons clientId={clientId} fix={fixForLicenseIssue(i.code, userId)} />}
        </li>
      ))}
    </ul>
  );
}

/** Un abbonamento: la riga dei numeri e, sotto, quello che non va. */
function SkuRows({ clientId, sku: k }: { clientId: string; sku: SkuRow }) {
  // pieno non è un problema: la barra si accende solo se le assegnate superano le disponibili
  const alarm = k.assigned > k.total ? 0 : Infinity;
  return (
    <>
      <tr className={k.issues.length ? 'has-issues' : undefined}>
        <td className="sev-cell" title={SEV_LABEL[k.status]}>
          <SevIcon sev={k.status} size={16} />
          <span className="sr-only">{SEV_LABEL[k.status]}</span>
        </td>
        <td>
          <div className="who__name clamp2" title={k.name}>
            {k.name}
          </div>
          <div className="who__sub ellipsis selectable">{k.part}</div>
        </td>
        <td>
          <div className="usage">
            <div className="usage__top">
              <span className="usage__pct">{k.assigned.toLocaleString('it-IT')}</span>
              <span className="usage__of">/ {k.total.toLocaleString('it-IT')}</span>
            </div>
            <Meter pct={k.total ? (k.assigned / k.total) * 100 : null} warn={alarm} crit={alarm} />
          </div>
        </td>
        <td className={`num${k.available ? '' : ' placeholder-dash'}`}>{k.available.toLocaleString('it-IT')}</td>
        <td className="cell-small">
          <Renewal subs={k.subscriptions} />
        </td>
        {k.free ? (
          <td colSpan={3} />
        ) : (
          <>
            <td>
              <PriceInput clientId={clientId} sku={k} />
            </td>
            <td className={`num${k.monthly == null ? ' placeholder-dash' : ''}`}>{euro(k.monthly)}</td>
            <td className={`num${k.monthlyWaste ? ' num--warn' : ' placeholder-dash'}`}>{euro(k.monthlyWaste)}</td>
          </>
        )}
      </tr>
      {k.issues.length > 0 && (
        <tr className="issues-row">
          <td />
          <td colSpan={7}>
            <IssueLines clientId={clientId} owner={k.name} issues={k.issues} />
          </td>
        </tr>
      )}
    </>
  );
}

function Renewal({ subs }: { subs: SubscriptionView[] }) {
  const first = subs[0];
  if (!first?.next || first.daysLeft == null) return <span className="muted">—</span>;
  const day = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const d = first.daysLeft;
  return (
    <div title={subs.map((x) => `${x.total} licenze${x.trial ? ' in prova' : ''}${x.next ? ` · ${day(x.next)}` : ''}`).join('\n')}>
      <div className="who__line renewal">
        <span className="mono">{day(first.next)}</span>
        {first.trial && <span className="tag">prova</span>}
        {subs.length > 1 && <span className="more">+{subs.length - 1}</span>}
      </div>
      <div className={`who__sub${d <= 30 ? ' txt-warn' : ''}`}>{d < 0 ? `scaduto da ${-d} giorni` : d === 0 ? 'oggi' : d === 1 ? 'domani' : `tra ${d} giorni`}</div>
    </div>
  );
}

/** Prezzo al mese per licenza: si salva con Invio o uscendo dal campo; vuoto = nessun prezzo. */
function PriceInput({ clientId, sku }: { clientId: string; sku: SkuRow }) {
  const toast = useToast();
  const shown = sku.price == null ? '' : sku.price.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
  const [text, setText] = useState(shown);
  const [saving, setSaving] = useState(false);
  useEffect(() => setText(shown), [shown]);

  const save = async () => {
    const typed = text.trim().replace(',', '.');
    const price = typed === '' ? null : Math.round(Number(typed) * 100) / 100;
    if (price != null && !(price >= 0 && Number.isFinite(price))) {
      toast('err', `Prezzo non valido: «${text.trim()}»`);
      setText(shown);
      return;
    }
    if (price === sku.price) return setText(shown);
    setSaving(true);
    const r = await setSkuPrice(clientId, sku.part, price);
    setSaving(false);
    if (!r.ok) {
      toast('err', r.error);
      setText(shown);
    }
  };

  const list = sku.priceSource === 'list';
  return (
    <label className={`price${list ? ' price--list' : ''}`} title={list ? `${LIST_PRICES_NOTE}. Scrivi un prezzo per sostituirlo in tutti i clienti.` : sku.priceSource === 'manual' ? 'Inserito a mano, vale per tutti i clienti. Cancellalo per tornare al listino.' : undefined}>
      <input
        value={text}
        inputMode="decimal"
        placeholder="—"
        aria-label={`Prezzo al mese per licenza di ${sku.name}, in euro`}
        disabled={saving}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          else if (e.key === 'Escape') setText(shown);
        }}
      />
      <span aria-hidden>€</span>
    </label>
  );
}

function Users({ client, data }: { client: Client; data: TenantData }) {
  const clientId = client.id;
  const report = data.licenses;
  // null = si sceglie l'utente nel dialogo; stringa = l'utente della riga
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [creating, setCreating] = useState(false);
  // nel portale licenze e caselle nuove sono degli operatori; chi è in sola lettura non vede i tasti
  const canWork = useCan('operator');
  const canEdit = client.status === 'collegato' && !!data.people;
  const editTitle = !data.people ? 'Aggiorna il tenant per avere l’elenco degli utenti' : client.status !== 'collegato' ? 'Prima ricollega il cliente' : undefined;
  const flagged = useMemo(() => report.users.filter((u) => u.status !== 'ok'), [report]);
  const [onlyFlagged, setOnlyFlagged] = useState(flagged.length > 0);
  const [q, setQ] = useState('');
  const showFlagged = onlyFlagged && flagged.length > 0;
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = showFlagged ? flagged : report.users;
    return needle ? list.filter((u) => u.name.toLowerCase().includes(needle) || u.upn.toLowerCase().includes(needle)) : list;
  }, [report, flagged, showFlagged, q]);
  const seen = report.activity !== 'none';

  return (
    <section style={{ marginTop: 40 }}>
      <div className="section-head">
        <h2 className="section-title">Utenti con licenza</h2>
        {canWork && (
          <div className="panel__actions" style={{ margin: 0 }}>
            <button className="btn btn--sm" disabled={!canEdit} title={editTitle ?? 'Un utente nuovo con la sua casella e le licenze'} onClick={() => setCreating(true)}>
              <UserPlus size={13} /> Nuova casella…
            </button>
            <button className="btn btn--sm" disabled={!canEdit} title={editTitle} onClick={() => setEditing(null)}>
              <KeyRound size={13} /> Assegna licenze…
            </button>
          </div>
        )}
      </div>
      {editing !== undefined && <LicenseDialog client={client} data={data} userId={editing} onClose={() => setEditing(undefined)} />}
      {creating && <NewUserDialog client={client} data={data} onClose={() => setCreating(false)} />}
      <div className="filters">
        <div className="segmented" role="group" aria-label="Filtra gli utenti">
          <button aria-pressed={showFlagged} onClick={() => setOnlyFlagged(true)} disabled={!flagged.length}>
            Da guardare <span className="seg-count">{flagged.length}</span>
          </button>
          <button aria-pressed={!showFlagged} onClick={() => setOnlyFlagged(false)}>
            Tutti <span className="seg-count">{report.users.length}</span>
          </button>
        </div>
        <label className="search search--inline">
          <Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca per nome o UPN" aria-label="Cerca per nome o UPN" />
        </label>
      </div>

      <div className="ledger-wrap ledger-wrap--scroll">
        <table className="ledger ledger--fixed ledger--static mbx lic lic--users">
          <colgroup>
            <col style={{ width: 42 }} />
            <col style={{ width: '24%' }} />
            <col style={{ width: '19%' }} />
            {seen && <col style={{ width: 130 }} />}
            <col />
            <col style={{ width: 100 }} />
            <col style={{ width: 52 }} />
          </colgroup>
          <thead>
            <tr>
              <th>!</th>
              <th>Utente</th>
              <th>Licenze</th>
              {seen && <th className="th-wrap">{report.activity === 'signin' ? 'Ultimo accesso' : 'Ultima attività casella'}</th>}
              <th>Cosa non va</th>
              <th className="num" title="Costo al mese delle licenze con un prezzo">
                Al mese
              </th>
              <th>
                <span className="sr-only">Modifica</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => {
              const inactive = u.issues.some((i) => !i.accepted && (i.code === 'inactive-licensed' || i.code === 'never-signed-in'));
              return (
                <tr key={u.id}>
                  <td className="sev-cell" title={SEV_LABEL[u.status]}>
                    <SevIcon sev={u.status} size={16} />
                    <span className="sr-only">{SEV_LABEL[u.status]}</span>
                  </td>
                  <td>
                    <div className="who__line">
                      <span className="who__name ellipsis" title={u.name}>
                        {u.name}
                      </span>
                      {!u.enabled && <span className="tag">{u.shared ? 'accesso diretto disattivato' : 'account disattivato'}</span>}
                      {u.guest && <span className="tag">ospite</span>}
                      {u.shared && <span className="tag">condivisa</span>}
                    </div>
                    <div className="who__sub ellipsis selectable" title={u.upn}>
                      {u.upn}
                    </div>
                  </td>
                  <td className="cell-small">
                    <span className="clamp2" title={u.skus.map((k) => k.name).join('\n')}>
                      {u.skus.map((k, j) => (
                        <span key={k.skuId} className={k.free ? 'muted' : undefined}>
                          {j > 0 && ', '}
                          {k.name}
                        </span>
                      ))}
                    </span>
                  </td>
                  {seen && (
                    <td className="cell-small">
                      <span className={inactive ? 'txt-warn' : u.lastSeen ? undefined : 'muted'} title={u.lastSeen ? shortDate(u.lastSeen) : undefined}>
                        {u.lastSeen ? relative(u.lastSeen) : 'mai'}
                      </span>
                    </td>
                  )}
                  <td>{u.issues.length ? <IssueLines clientId={clientId} owner={u.name} issues={u.issues} userId={u.id} /> : <span className="muted">—</span>}</td>
                  <td className={`num${u.monthly == null ? ' placeholder-dash' : ''}`}>{euro(u.monthly)}</td>
                  <td className="row-edit">
                    {canWork && (
                      <button className="btn btn--ghost btn--sm btn--icon" disabled={!canEdit} title={editTitle ?? `Licenze di ${u.name}`} aria-label={`Licenze di ${u.name}`} onClick={() => setEditing(u.id)}>
                        <PencilLine size={14} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={seen ? 7 : 6} className="muted" style={{ textAlign: 'center', padding: 28 }}>
                  {report.users.length ? 'Nessun utente con questi filtri.' : 'Nessun utente con licenza.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
