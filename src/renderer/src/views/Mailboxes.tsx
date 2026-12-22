import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleCheck,
  Download,
  FileText,
  Info,
  LoaderCircle,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { Client, MailboxReport, MailboxRow, PolicyView, Severity, Thresholds, Trend } from '@shared/types';
import { api } from '@/lib/api';
import { loadReport, useMailboxes } from '@/lib/mailboxes';
import { useFocusTrap } from '@/lib/focus';
import { useRoom } from '@/lib/room';
import { askedMailbox, mailboxOpened, useKept } from '@/lib/view-state';
import { bytes, day, duration, growth, inDays, onDay, openOnKey, percent, relative, shortDate } from '@/lib/format';
import { CopyButton } from '@/components/ui';
import { ClientSyncButton } from '@/components/ClientSync';
import { Accept, AcceptedCount } from '@/components/Accept';
import { useToast } from '@/components/toasts';
import { FixButtons } from '@/components/Fix';
import { fixForMailboxIssue } from '@core/fixes';
import { NewMailboxButton } from './UserDialogs';

export const SEV_LABEL: Record<Severity, string> = { crit: 'Critico', warn: 'Attenzione', info: 'Info', ok: 'OK' };
const SEV_RANK: Record<Severity, number> = { ok: 0, info: 1, warn: 2, crit: 3 };

export function SevIcon({ sev, size = 14 }: { sev: Severity; size?: number }) {
  if (sev === 'crit') return <CircleAlert size={size} className="sev-ico sev-ico--crit" />;
  if (sev === 'warn') return <TriangleAlert size={size} className="sev-ico sev-ico--warn" />;
  if (sev === 'info') return <Info size={size} className="sev-ico sev-ico--info" />;
  return <CircleCheck size={size} className="sev-ico sev-ico--ok" />;
}

/** Barra di occupazione: ciano sotto la soglia di attenzione, ambra e rosso sopra. */
export function Meter({ pct, warn, crit }: { pct: number | null; warn: number; crit: number }) {
  const tone = pct == null ? 'none' : pct >= crit ? 'crit' : pct >= warn ? 'warn' : 'ok';
  return (
    <span className={`meter meter--${tone}`} aria-hidden>
      <span style={{ width: `${Math.min(100, Math.max(pct ?? 0, pct ? 1.5 : 0))}%` }} />
    </span>
  );
}

type SortKey = 'status' | 'name' | 'primary' | 'archive' | 'policy' | 'growth' | 'elc';
type Filter = 'all' | Exclude<Severity, 'ok'> | 'ok';

export function Mailboxes({ client }: { client: Client }) {
  const { reports } = useMailboxes();
  const report = reports[client.id];
  useEffect(() => {
    if (report === undefined) void loadReport(client.id);
  }, [client.id, report]);

  if (report === undefined) return <div className="muted" style={{ padding: 40 }}>Caricamento…</div>;
  if (report === null) return <NeverSynced client={client} />;
  return <ReportView client={client} report={report} />;
}

function NeverSynced({ client }: { client: Client }) {
  return (
    <div className="upcoming">
      <div>
        <span className="badge">
          <Archive size={12} /> Caselle · mai lette
        </span>
        <h2 className="upcoming__lead">
          Nessun dato, <em>ancora</em>.
        </h2>
        <p>
          L’aggiornamento legge in sola lettura caselle, archivi e policy da Exchange, e insieme licenze e impostazioni
          del tenant. Dura da qualche secondo a qualche minuto, secondo il numero di caselle.
        </p>
        <div className="panel__actions">
          <ClientSyncButton client={client} />
        </div>
        {client.status !== 'collegato' && <p className="muted" style={{ marginTop: 14 }}>Collega prima il cliente dalla Panoramica.</p>}
      </div>
      <ul className="feature-list">
        {[
          ['Occupazione', 'principale ed elementi ripristinabili, sulla quota reale'],
          ['Archivio', 'attivo, dimensione, auto-expanding fino a 1,5 TB'],
          ['Policy di conservazione', 'tutti i tag e la regola che sposta in archivio'],
          ['Ultima elaborazione', 'la prova che l’archiviazione gira davvero'],
          ['Licenze', 'condivise senza la licenza che serve, utenti senza Exchange'],
          ['Sicurezza', 'inoltri esterni, condivise con accesso diretto, account disattivati'],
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

function ReportView({ client, report }: { client: Client; report: MailboxReport }) {
  const toast = useToast();
  const m = useMailboxes();
  const busy = !!m.syncing[client.id] || !!m.remote[client.id];
  const s = report.summary;
  const t = report.thresholds;

  // i filtri restano passando a un'altra scheda e tornando
  const k = `mbx:${client.id}:`;
  const [filter, setFilter] = useKept<Filter>(`${k}filter`, 'all');
  const [kind, setKind] = useKept<'all' | 'user' | 'shared'>(`${k}kind`, 'all');
  const [q, setQ] = useKept(`${k}q`, '');
  const [sort, setSort] = useKept<{ key: SortKey; dir: 1 | -1 }>(`${k}sort`, { key: 'status', dir: -1 });
  // arrivando da «Da guardare» si apre subito quella casella
  const [open, setOpen] = useState<string | null>(() => askedMailbox(client.id));
  useEffect(mailboxOpened, []);
  // con meno spazio le colonne si tolgono, dalla meno urgente: ciò che dicono resta nel dettaglio della casella
  const { content } = useRoom();
  const cols = { elc: content >= 1028, policy: content >= 940, growth: content >= 760, archive: content >= 560, issues: content >= 560 };

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = report.rows.filter(
      (r) =>
        (filter === 'all' || r.status === filter) &&
        (kind === 'all' || r.type === kind) &&
        (!needle || r.name.toLowerCase().includes(needle) || r.address.toLowerCase().includes(needle)),
    );
    const val = (r: MailboxRow): number | string => {
      switch (sort.key) {
        case 'status':
          return SEV_RANK[r.status] * 1000 + (r.primary.pct ?? 0);
        case 'name':
          return r.name.toLowerCase();
        case 'primary':
          return r.primary.pct ?? -1;
        case 'archive':
          return r.archive ? (r.archive.pct ?? 0) : -1;
        case 'policy':
          return (policyName(r) ?? '').toLowerCase();
        case 'growth':
          return r.growth.primary?.perMonth ?? -Infinity;
        case 'elc':
          return r.elc.daysAgo ?? (r.elc.state === 'never' ? 9999 : -1);
      }
    };
    return [...list].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [report, filter, kind, q, sort]);

  const openRow = report.rows.find((r) => r.id === open) ?? null;
  const [exporting, setExporting] = useState<'csv' | 'pdf' | null>(null);
  const exportAs = async (kind: 'csv' | 'pdf') => {
    setExporting(kind);
    try {
      const r = kind === 'pdf' ? await api.mailboxes.exportPdf(client.id) : await api.mailboxes.exportCsv(client.id);
      if (!r.ok) toast('err', r.error);
      else if (r.data) toast('ok', `${kind.toUpperCase()} salvato: ${r.data.split('/').pop()}`);
    } finally {
      setExporting(null);
    }
  };

  const TH_TITLE: Record<SortKey, string> = {
    status: 'Ordina per gravità',
    name: 'Ordina per nome',
    primary: 'Ordina per occupazione',
    archive: 'Ordina per archivio',
    policy: 'Policy di conservazione applicata alla casella',
    growth: 'Crescita al mese della casella principale, dallo storico degli aggiornamenti',
    elc: 'Ultima elaborazione dell’archiviazione',
  };
  const th = (key: SortKey, label: string, cls?: string) => (
    <th className={cls} title={TH_TITLE[key]}>
      <button
        className={`th-sort${sort.key === key ? ' th-sort--on' : ''}`}
        onClick={() => setSort({ key, dir: sort.key === key ? ((-sort.dir) as 1 | -1) : key === 'name' || key === 'policy' ? 1 : -1 })}
      >
        {label}
        {sort.key === key && (sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
      </button>
    </th>
  );

  return (
    <>
      <div className="toolbar">
        <div className="toolbar__info">
          <span className="muted">
            Aggiornato <b className="toolbar__strong">{relative(report.takenAt)}</b> · {shortDate(report.takenAt)} · in {duration(report.durationMs)}
            <AcceptedCount n={s.accepted} />
          </span>
        </div>
        <div className="toolbar__actions">
          <NewMailboxButton client={client} />
          <button className="btn" onClick={() => exportAs('pdf')} disabled={busy || !!exporting} title="Report da consegnare al cliente">
            {exporting === 'pdf' ? <LoaderCircle size={14} className="spin" /> : <FileText size={14} />} Report PDF
          </button>
          <button className="btn" onClick={() => exportAs('csv')} disabled={busy || !!exporting} title="Tutte le colonne, per Excel">
            {exporting === 'csv' ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />} CSV
          </button>
        </div>
      </div>

      {report.notes.length > 0 && (
        <div className="notes">
          {report.notes.map((n) => (
            <div key={n} className="note">
              <Info size={14} /> <span>{n}</span>
            </div>
          ))}
        </div>
      )}

      <section className="stats stats--six" aria-label="Riepilogo caselle">
        <Stat i={0} label="Caselle" value={String(s.total)} note={`${s.users} utente · ${s.shared} condivise`} />
        <Stat i={1} label="Spazio usato" value={bytes(s.usedBytes)} note={s.growthPerMonth == null ? 'caselle principali' : `${growth(s.growthPerMonth)} · caselle principali`} />
        <Stat i={2} label="Archivi" value={String(s.archives)} note={s.archives ? `${bytes(s.archiveBytes)} archiviati` : 'nessuno attivo'} />
        <Stat i={3} label="Critiche" value={String(s.crit)} tone={s.crit ? 'crit' : undefined} note="da sistemare subito" />
        <Stat i={4} label="Attenzione" value={String(s.warn)} tone={s.warn ? 'warn' : undefined} note={`${s.info} con note informative`} />
        <Stat i={5} label="Si riempiono presto" value={String(s.fillSoon)} empty={!s.fillSoon} tone={s.fillSoon ? 'warn' : undefined} note={`di questo passo, entro ${t.fillDays} giorni`} />
      </section>

      <div className="filters">
        <div className="segmented" role="group" aria-label="Filtra per stato">
          {(
            [
              ['all', 'Tutte', s.total],
              ['crit', 'Critiche', s.crit],
              ['warn', 'Attenzione', s.warn],
              ['info', 'Info', s.info],
              ['ok', 'OK', s.ok],
            ] as [Filter, string, number][]
          ).map(([k, label, n]) => (
            <button key={k} aria-pressed={filter === k} onClick={() => setFilter(k)} disabled={k !== 'all' && !n}>
              {k !== 'all' && <span className={`dot dot--sev-${k}`} />}
              {label} <span className="seg-count">{n}</span>
            </button>
          ))}
        </div>
        <div className="segmented" role="group" aria-label="Filtra per tipo">
          {(
            [
              ['all', 'Tutti i tipi'],
              ['user', 'Utente'],
              ['shared', 'Condivise'],
            ] as const
          ).map(([k, label]) => (
            <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {label}
            </button>
          ))}
        </div>
        <label className="search search--inline">
          <Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca casella" />
        </label>
      </div>

      <div className="ledger-wrap ledger-wrap--scroll">
        <table className="ledger ledger--fixed mbx mbx--trend">
          <colgroup>
            <col style={{ width: 42 }} />
            <col />
            <col style={{ width: 152 }} />
            {cols.archive && <col style={{ width: 152 }} />}
            {cols.policy && <col style={{ width: '14%' }} />}
            {cols.growth && <col style={{ width: 132 }} />}
            {cols.elc && <col style={{ width: 100 }} />}
            {cols.issues && <col style={{ width: content >= 760 ? '19%' : '27%' }} />}
          </colgroup>
          <thead>
            <tr>
              {th('status', '!')}
              {th('name', 'Casella')}
              {th('primary', 'Principale')}
              {cols.archive && th('archive', 'Archivio')}
              {cols.policy && th('policy', 'Policy')}
              {cols.growth && th('growth', 'Crescita')}
              {cols.elc && th('elc', 'Elaborato')}
              {cols.issues && <th>Da guardare</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const g = r.growth.primary;
              // le accettate con nota restano nel dettaglio: qui conta ciò che è ancora aperto
              const pending = r.issues.filter((x) => !x.accepted);
              return (
                <tr key={r.id} style={{ '--i': Math.min(i, 12) } as React.CSSProperties} onClick={() => setOpen(r.id)} onKeyDown={(e) => openOnKey(e, () => setOpen(r.id))} tabIndex={0} aria-selected={open === r.id}>
                  <td className="sev-cell" title={SEV_LABEL[r.status]}>
                    <SevIcon sev={r.status} size={16} />
                    <span className="sr-only">{SEV_LABEL[r.status]}</span>
                  </td>
                  <td>
                    <div className="who__line">
                      <span className="who__name ellipsis" title={r.name}>
                        {r.name}
                      </span>
                      {r.type === 'shared' && <span className="tag">condivisa</span>}
                    </div>
                    <div className="who__sub ellipsis" title={r.address}>
                      {r.address}
                    </div>
                    {!cols.issues && pending[0] && <div className={`mbx__why txt-${r.status === 'crit' ? 'crit' : 'warn'}`}>{pending[0].text}</div>}
                  </td>
                  <td>
                    <UsageCell bytes={r.primary.bytes} quota={r.primary.quota} pct={r.primary.pct} t={t} />
                  </td>
                  {cols.archive && (
                    <td>
                      {r.archive ? (
                        <UsageCell bytes={r.archive.bytes} quota={r.archive.quota} pct={r.archive.pct} t={t} auto={r.archive.autoExpanding} />
                      ) : (
                        <span className="muted cell-small">non attivo</span>
                      )}
                    </td>
                  )}
                  {cols.policy && (
                    <td>
                      <PolicyCell row={r} />
                    </td>
                  )}
                  {cols.growth && (
                    <td>
                      {g ? (
                        <>
                          <div className={`growth${g.perMonth > 0 ? '' : ' muted'}`}>{growth(g.perMonth)}</div>
                          {g.daysToFull != null && <div className={`who__sub growth__full${g.daysToFull <= t.fillDays ? ' txt-warn' : ''}`}>piena {inDays(g.daysToFull)}</div>}
                        </>
                      ) : (
                        <span className="muted" title="Serve almeno una settimana di aggiornamenti">
                          —
                        </span>
                      )}
                    </td>
                  )}
                  {cols.elc && (
                    <td className="cell-small">
                      <ElcText row={r} />
                    </td>
                  )}
                  {cols.issues && (
                    <td className="cell-small">
                      {pending.length ? (
                        <span className="issue-line" title={pending.map((x) => x.text).join('\n')}>
                          <span className="clamp2">{pending[0].text}</span>
                          {pending.length > 1 && <span className="more">+{pending.length - 1}</span>}
                        </span>
                      ) : r.issues.length ? (
                        <span className="muted" title={r.issues.map((x) => `${x.text} — ${x.accepted?.note}`).join('\n')}>
                          {r.issues.length === 1 ? '1 accettata' : `${r.issues.length} accettate`} con nota
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={3 + Object.values(cols).filter(Boolean).length} className="muted" style={{ textAlign: 'center', padding: 28 }}>
                  Nessuna casella con questi filtri.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Policies policies={report.policies} autoExpand={report.org.autoExpandingArchive} threshold={report.org.autoArchivingThreshold} />

      {openRow && <Drawer clientId={client.id} row={openRow} thresholds={t} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Indicatore del riepilogo; condiviso con Licenze e Tenant. */
export function Stat({ i, label, value, note, tone, empty, pressed, onClick }: { i: number; label: string; value: string; note?: React.ReactNode; tone?: 'crit' | 'warn' | 'ok'; empty?: boolean; /** il riquadro è anche un filtro */ pressed?: boolean; onClick?: () => void }) {
  const cls = `stat${tone ? ` stat--${tone}` : ''}`;
  const style = { '--i': i } as React.CSSProperties;
  // span: dentro un pulsante non ci stanno blocchi (in app.css sono blocchi lo stesso)
  const body = (
    <>
      <span className="eyebrow">{label}</span>
      <span className={`stat__value${empty ? ' stat__value--empty' : ''}`}>{value}</span>
      {note != null && <span className="stat__note">{note}</span>}
    </>
  );
  if (!onClick)
    return (
      <div className={cls} style={style}>
        {body}
      </div>
    );
  return (
    <button className={`${cls} stat--btn`} style={style} aria-pressed={!!pressed} onClick={onClick} disabled={empty && !pressed}>
      {body}
    </button>
  );
}

/** «9,5 / 100 GB»: l'unità una volta sola quando è la stessa, così sta nella colonna stretta. */
const shortOf = (used: string, quota: string) => (used.split(/\s/)[1] === quota.split(/\s/)[1] ? used.split(/\s/)[0] : used);

function UsageCell({ bytes: b, quota, pct, t, auto }: { bytes: number | null; quota: number | null; pct: number | null; t: Thresholds; auto?: boolean }) {
  return (
    <div className="usage">
      <div className="usage__top">
        <span className="usage__pct">{percent(pct, b != null ? bytes(b) : '—')}</span>
        <span className="usage__of">
          {pct != null && (auto || !quota ? bytes(b) : shortOf(bytes(b), bytes(quota)))}
          {auto ? ' · auto' : quota ? ` / ${bytes(quota)}` : ''}
        </span>
      </div>
      <Meter pct={pct} warn={t.warn} crit={t.crit} />
    </div>
  );
}

function ElcText({ row }: { row: MailboxRow }) {
  const e = row.elc;
  switch (e.state) {
    case 'none':
      return <span className="muted">—</span>;
    case 'nd':
      return (
        <span className="muted" title={e.error ?? undefined}>
          n/d
        </span>
      );
    case 'never':
      return <span className="txt-warn">mai</span>;
    default:
      return (
        <span className={e.state === 'stale' ? 'txt-warn' : undefined} title={shortDate(e.lastRun)}>
          {e.daysAgo === 0 ? 'oggi' : e.daysAgo === 1 ? 'ieri' : `${e.daysAgo} giorni fa`}
        </span>
      );
  }
}

// ───────────── policy ─────────────
const TAG_TYPE: Record<string, string> = {
  All: 'Intera casella',
  Personal: 'Personale',
  Inbox: 'Posta in arrivo',
  SentItems: 'Posta inviata',
  DeletedItems: 'Posta eliminata',
  JunkEmail: 'Posta indesiderata',
  Drafts: 'Bozze',
  Outbox: 'Posta in uscita',
  RecoverableItems: 'Elementi ripristinabili',
  Calendar: 'Calendario',
  Tasks: 'Attività',
  Notes: 'Note',
  Archive: 'Cartella Archivio',
  ConversationHistory: 'Cronologia conversazioni',
  SyncIssues: 'Problemi di sincronizzazione',
  Clutter: 'Posta secondaria',
};
const TAG_ACTION: Record<string, string> = {
  MoveToArchive: 'sposta in archivio',
  DeleteAndAllowRecovery: 'elimina (recuperabile)',
  PermanentlyDelete: 'elimina definitivamente',
  MarkAsPastRetentionLimit: 'segna come scaduto',
};

function Policies({ policies, autoExpand, threshold }: { policies: PolicyView[]; autoExpand: boolean; threshold: number | null }) {
  if (!policies.length) return null;
  const sorted = [...policies].sort((a, b) => b.mailboxCount - a.mailboxCount || Number(b.isDefault) - Number(a.isDefault));
  return (
    <section style={{ marginTop: 40 }}>
      <div className="section-head">
        <h2 className="section-title">Policy di conservazione</h2>
        <span className="muted" style={{ fontSize: 12.5 }}>
          Tenant: auto-expanding {autoExpand ? 'attivo' : 'non attivo'}
          {threshold != null && ` · auto-archiving al ${threshold}%`}
        </span>
      </div>
      <div className="policies">
        {sorted.map((p) => (
          <article key={p.name} className="card policy">
            <header className="policy__head">
              <div className="policy__name">{p.name}</div>
              <div className="policy__meta">
                {p.isDefault && <span className="tag tag--accent">predefinita</span>}
                <span className="mono muted">{p.mailboxCount} {p.mailboxCount === 1 ? 'casella' : 'caselle'}</span>
              </div>
            </header>
            <ul className="policy__tags">
              {p.tags.map((t) => (
                <li key={t.name} className={!t.found ? 'is-missing' : t.action === 'MoveToArchive' && t.enabled ? 'is-archive' : undefined}>
                  {t.found ? (
                    <>
                      <span className="policy__what">
                        <b>{TAG_TYPE[t.type] ?? t.type}</b> · {TAG_ACTION[t.action] ?? t.action}
                      </span>
                      <span className="policy__when mono">{t.days ? `${t.days} gg` : 'mai'}</span>
                      <span className="policy__tagname">{t.name}</span>
                    </>
                  ) : (
                    <span className="txt-warn">Tag «{t.name}» non trovato</span>
                  )}
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}

// ───────────── andamento ─────────────
/** Nome della policy; se è assegnata ma non letta dal tenant resta il nome assegnato. */
const policyName = (r: MailboxRow): string | null => r.policy.name ?? (r.policy.label !== 'nessuna' ? r.policy.label : null);

/** Policy di conservazione: nome (con «predefinita» se non assegnata esplicitamente) e regola di archivio. */
function PolicyCell({ row }: { row: MailboxRow }) {
  const { policy, archiveRule } = row;
  const name = policyName(row);
  if (!name) return <span className="muted cell-small">nessuna</span>;
  const title = [policy.implicit ? `${name} — predefinita del tenant, non assegnata esplicitamente` : name, archiveRule].filter(Boolean).join('\n');
  return (
    <div title={title}>
      <div className="who__line">
        <span className="policy-name ellipsis">{name}</span>
        {policy.implicit && <span className="tag">predef.</span>}
      </div>
      {archiveRule && <div className="who__sub ellipsis">{archiveRule}</div>}
    </div>
  );
}

/** Crescita di una casella o di un archivio: grafico delle rilevazioni e stima di riempimento. */
function TrendBlock({ label, trend: g, quota, fillDays }: { label: string; trend: Trend; quota: number | null; fillDays: number }) {
  const first = g.series[0];
  const last = g.series[g.series.length - 1];
  const soon = g.daysToFull != null && g.daysToFull <= fillDays;

  const W = 448;
  const H = 72;
  const PAD = 5;
  const t0 = Date.parse(first.t);
  const span = Date.parse(last.t) - t0 || 1;
  const max = Math.max(...g.series.map((p) => p.bytes));
  // si parte da zero: una crescita piccola su una casella grande deve sembrare piccola.
  // La quota fa da tetto (tratteggiata) solo se la casella le è abbastanza vicina da leggerci qualcosa.
  const cap = quota != null && max >= quota * 0.25 ? quota : null;
  const top = Math.max(cap ?? 0, max * (cap ? 1 : 1.15)) || 1;
  const y = (b: number) => H - PAD - (b / top) * (H - 2 * PAD);
  const points = g.series.map((p) => `${(((Date.parse(p.t) - t0) / span) * W).toFixed(1)},${y(p.bytes).toFixed(1)}`).join(' ');

  return (
    <div className="trend">
      <div className="trend__head">
        <span>{label}</span>
        <b className={g.perMonth > 0 ? undefined : 'muted'}>{growth(g.perMonth)}</b>
      </div>
      <div className="trend__plot">
        <svg className={`trend__chart${soon ? ' trend__chart--soon' : ''}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${label}: da ${bytes(first.bytes)} a ${bytes(last.bytes)} in ${g.spanDays} giorni`}>
          {cap != null && <line className="trend__cap" x1={0} x2={W} y1={y(cap)} y2={y(cap)} vectorEffect="non-scaling-stroke" />}
          <polygon points={`0,${H} ${points} ${W},${H}`} fill="currentColor" opacity={0.1} />
          <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <circle cx={W} cy={y(last.bytes)} r={3} fill="currentColor" />
        </svg>
        {cap != null && (
          <span className="trend__quota" style={{ top: y(cap) }}>
            quota {bytes(cap)}
          </span>
        )}
      </div>
      <div className="trend__axis">
        <span>
          {day(first.t)} · {bytes(first.bytes)}
        </span>
        <span>
          {day(last.t)} · {bytes(last.bytes)}
        </span>
      </div>
      <p className="trend__note">
        {g.spanDays} giorni di storico ·{' '}
        {g.fullAt && g.daysToFull != null ? (
          <span className={soon ? 'txt-warn' : undefined}>
            piena {onDay('il', g.fullAt)}, {inDays(g.daysToFull)}
          </span>
        ) : (
          'non si riempie di questo passo'
        )}
      </p>
    </div>
  );
}

// ───────────── dettaglio ─────────────
function Drawer({ clientId, row: r, thresholds: t, onClose }: { clientId: string; row: MailboxRow; thresholds: Thresholds; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const box = useRef<HTMLElement>(null);
  useFocusTrap(box);

  const yes = (v: boolean) => (v ? 'Sì' : 'No');
  return createPortal(
    <div className="drawer-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-modal="true" tabIndex={-1} ref={box} aria-label={`Dettaglio ${r.name}`}>
        <header className="drawer__head">
          <div style={{ minWidth: 0 }}>
            <span className="panel__tag">{r.type === 'shared' ? 'casella condivisa' : 'casella utente'}</span>
            <h2 className="drawer__title">{r.name}</h2>
            <div className="drawer__addr mono selectable">
              {r.address} <CopyButton value={r.address} label="Copia indirizzo" />
            </div>
          </div>
          <button className="btn btn--ghost btn--icon" onClick={onClose} aria-label="Chiudi">
            <X size={17} />
          </button>
        </header>

        <div className="drawer__body selectable">
          <div className={`verdict verdict--${r.status}`}>
            <SevIcon sev={r.status} size={16} /> {SEV_LABEL[r.status]}
          </div>
          {r.issues.length > 0 && (
            <ul className="issues">
              {r.issues.map((i) => (
                <li key={i.key} className={i.accepted ? 'is-accepted' : undefined}>
                  <SevIcon sev={i.sev} />
                  <div>
                    {i.text}
                    <Accept clientId={clientId} item={i} what={`${r.name}: ${i.text}`} />
                    {!i.accepted && <FixButtons clientId={clientId} fix={fixForMailboxIssue(i.code, r)} />}
                  </div>
                </li>
              ))}
            </ul>
          )}

          <h3 className="drawer__h">Spazio</h3>
          <div className="drawer__usage">
            <span>Principale</span>
            <UsageCell bytes={r.primary.bytes} quota={r.primary.quota} pct={r.primary.pct} t={t} />
            <span>Ripristinabili</span>
            <UsageCell bytes={r.recoverable.bytes} quota={r.recoverable.quota} pct={r.recoverable.pct} t={t} />
            {r.archive && (
              <>
                <span>Archivio</span>
                <UsageCell bytes={r.archive.bytes} quota={r.archive.quota} pct={r.archive.pct} t={t} auto={r.archive.autoExpanding} />
              </>
            )}
          </div>
          <dl className="defs">
            <dt>Elementi</dt>
            <dd className="mono">{r.items?.toLocaleString('it-IT') ?? '—'}</dd>
            <dt>Archivio</dt>
            <dd>
              {r.archive
                ? ['attivo', r.archive.items != null && `${r.archive.items.toLocaleString('it-IT')} elementi`, r.archive.autoExpanding && 'auto-expanding (fino a 1,5 TB)'].filter(Boolean).join(' · ')
                : 'non attivo'}
            </dd>
          </dl>

          <h3 className="drawer__h">Andamento</h3>
          {r.growth.primary ? (
            <>
              <TrendBlock label="Casella principale" trend={r.growth.primary} quota={r.primary.quota} fillDays={t.fillDays} />
              {r.archive && r.growth.archive && <TrendBlock label="Archivio" trend={r.growth.archive} quota={r.archive.quota} fillDays={t.fillDays} />}
            </>
          ) : (
            <p className="trend__note">Serve almeno una settimana di aggiornamenti per calcolare l’andamento.</p>
          )}

          <h3 className="drawer__h">Archiviazione</h3>
          <dl className="defs">
            <dt>Policy</dt>
            <dd>{r.policy.label}</dd>
            <dt>Regola</dt>
            <dd>{r.archiveRule || '—'}</dd>
            <dt>Ult. elaborazione</dt>
            <dd>
              {r.elc.state === 'none' ? (
                <span className="muted">senza archivio non serve</span>
              ) : r.elc.state === 'nd' ? (
                <span className="muted">non leggibile · {r.elc.error}</span>
              ) : r.elc.state === 'never' ? (
                <span className="txt-warn">mai eseguita</span>
              ) : (
                <>
                  {shortDate(r.elc.lastRun)} <span className="muted">({r.elc.daysAgo} gg fa)</span>
                </>
              )}
            </dd>
            {r.elc.archivedLastRun != null && (
              <>
                <dt>Archiviati</dt>
                <dd>{r.elc.archivedLastRun.toLocaleString('it-IT')} elementi nell’ultimo ciclo</dd>
              </>
            )}
            <dt>Blocchi</dt>
            <dd>
              Retention Hold {yes(r.holds.retention)} · Litigation Hold {yes(r.holds.litigation)} · MRM {r.holds.elcDisabled ? 'disattivato' : 'attivo'}
            </dd>
          </dl>

          <h3 className="drawer__h">Account e licenza</h3>
          <dl className="defs">
            <dt>Account</dt>
            <dd>{r.accountEnabled == null ? '—' : r.accountEnabled ? 'accesso abilitato' : 'accesso bloccato'}</dd>
            <dt>Licenza Exchange</dt>
            <dd>
              {r.license?.label ?? '—'}
              {r.license?.source === 'exchange' && <span className="muted"> (dedotta da Exchange)</span>}
            </dd>
            <dt>Abbonamenti</dt>
            <dd>{r.license?.skus.length ? r.license.skus.join(', ') : '—'}</dd>
            <dt>Inoltro</dt>
            <dd>
              {r.forwarding ? (
                <span className={r.forwarding.external ? 'txt-warn' : undefined}>
                  {r.forwarding.to}
                  {r.forwarding.external ? ' · esterno' : ' · interno'}
                  {r.forwarding.keepCopy ? ' · tiene una copia' : ''}
                </span>
              ) : (
                'nessuno'
              )}
            </dd>
            <dt>Ultima attività</dt>
            <dd>{r.lastActivity ? new Date(r.lastActivity).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }) : '—'}</dd>
          </dl>
        </div>
      </aside>
    </div>,
    document.body,
  );
}
