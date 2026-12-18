import { useEffect, useMemo, useState } from 'react';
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
  RefreshCw,
  Search,
  Square,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { Client, MailboxReport, MailboxRow, PolicyView, Severity, Thresholds, Trend } from '@shared/types';
import { api } from '@/lib/api';
import { cancelSync, loadReport, progressText, syncMailboxes, useMailboxes } from '@/lib/mailboxes';
import { bytes, day, duration, growth, inDays, onDay, openOnKey, percent, relative, shortDate } from '@/lib/format';
import { CopyButton } from '@/components/ui';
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

/** Pulsante «Aggiorna» con avanzamento; condiviso con la Panoramica. */
export function SyncButton({ client, compact }: { client: Client; compact?: boolean }) {
  const toast = useToast();
  const { syncing } = useMailboxes();
  const busy = !!syncing[client.id];
  const disabled = client.status !== 'collegato';
  const run = async () => {
    const r = await syncMailboxes(client.id);
    if (r.ok) toast('ok', `Caselle aggiornate: ${r.data.summary.total} lette in ${duration(r.data.durationMs)}`);
    else if (r.error !== 'Aggiornamento annullato') toast('err', r.error);
  };
  if (busy)
    return (
      <button className="btn" onClick={() => void cancelSync(client.id)} title="Annulla l’aggiornamento">
        <LoaderCircle size={14} className="spin" />
        Annulla
        {!compact && <Square size={11} style={{ opacity: 0.6 }} />}
      </button>
    );
  return (
    <button className="btn btn--primary" onClick={run} disabled={disabled} title={disabled ? 'Collega prima il cliente' : 'Legge caselle e licenze dal tenant'}>
      <RefreshCw size={14} /> Aggiorna caselle
    </button>
  );
}

type SortKey = 'status' | 'name' | 'primary' | 'archive' | 'policy' | 'growth' | 'elc';
type Filter = 'all' | Exclude<Severity, 'ok'> | 'ok';

export function Mailboxes({ client }: { client: Client }) {
  const { reports, syncing, progress } = useMailboxes();
  const report = reports[client.id];
  useEffect(() => {
    if (report === undefined) void loadReport(client.id);
  }, [client.id, report]);

  if (report === undefined) return <div className="muted" style={{ padding: 40 }}>Caricamento…</div>;
  if (report === null) return <NeverSynced client={client} syncing={!!syncing[client.id]} progressLabel={progressText(progress[client.id])} />;
  return <ReportView client={client} report={report} />;
}

function NeverSynced({ client, syncing, progressLabel }: { client: Client; syncing: boolean; progressLabel: string }) {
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
          L’aggiornamento legge in sola lettura caselle, archivi e policy da Exchange, e utenti e licenze da Graph. Dura
          da qualche secondo a qualche minuto, secondo il numero di caselle.
        </p>
        <div className="panel__actions">
          <SyncButton client={client} />
        </div>
        {client.status !== 'collegato' && <p className="muted" style={{ marginTop: 14 }}>Collega prima il cliente dalla Panoramica.</p>}
        {syncing && <p className="mono muted" style={{ marginTop: 14 }}>&gt; {progressLabel}</p>}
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
  const { syncing, progress } = useMailboxes();
  const busy = !!syncing[client.id];
  const p = progress[client.id];
  const s = report.summary;
  const t = report.thresholds;

  const [filter, setFilter] = useState<Filter>('all');
  const [kind, setKind] = useState<'all' | 'user' | 'shared'>('all');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'status', dir: -1 });
  const [open, setOpen] = useState<string | null>(null);
  // finestra stretta: «Elaborato» lascia spazio alla policy (resta nel dettaglio della casella)
  const wide = useMedia('(min-width: 1400px)');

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
        onClick={() => setSort((x) => ({ key, dir: x.key === key ? ((-x.dir) as 1 | -1) : key === 'name' || key === 'policy' ? 1 : -1 }))}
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
          {busy ? (
            <span className="term">
              <span className="term__caret">&gt;</span> {progressText(p)}
              {p?.phase === 'caselle' && p.current && <span className="muted"> · {p.current}</span>}
            </span>
          ) : (
            <span className="muted">
              Aggiornato <b className="toolbar__strong">{relative(report.takenAt)}</b> · {shortDate(report.takenAt)} · in {duration(report.durationMs)}
              <AcceptedCount n={s.accepted} />
            </span>
          )}
          {busy && p?.phase === 'caselle' && p.total > 0 && (
            <span className="progress" aria-hidden>
              <span style={{ width: `${(p.done / p.total) * 100}%` }} />
            </span>
          )}
        </div>
        <div className="toolbar__actions">
          <NewMailboxButton client={client} />
          <button className="btn" onClick={() => exportAs('pdf')} disabled={busy || !!exporting} title="Report da consegnare al cliente">
            {exporting === 'pdf' ? <LoaderCircle size={14} className="spin" /> : <FileText size={14} />} Report PDF
          </button>
          <button className="btn" onClick={() => exportAs('csv')} disabled={busy || !!exporting} title="Tutte le colonne, per Excel">
            {exporting === 'csv' ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />} CSV
          </button>
          <SyncButton client={client} />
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
            <col style={{ width: 46 }} />
            <col />
            <col style={{ width: '13%' }} />
            <col style={{ width: '13%' }} />
            <col style={{ width: '14%' }} />
            <col style={{ width: 140 }} />
            {wide && <col style={{ width: 92 }} />}
            <col style={{ width: '15%' }} />
          </colgroup>
          <thead>
            <tr>
              {th('status', '!')}
              {th('name', 'Casella')}
              {th('primary', 'Principale')}
              {th('archive', 'Archivio')}
              {th('policy', 'Policy')}
              {th('growth', 'Crescita')}
              {wide && th('elc', 'Elaborato')}
              <th>Da guardare</th>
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
                  </td>
                  <td>
                    <UsageCell bytes={r.primary.bytes} quota={r.primary.quota} pct={r.primary.pct} t={t} />
                  </td>
                  <td>
                    {r.archive ? (
                      <UsageCell bytes={r.archive.bytes} quota={r.archive.quota} pct={r.archive.pct} t={t} auto={r.archive.autoExpanding} />
                    ) : (
                      <span className="muted cell-small">non attivo</span>
                    )}
                  </td>
                  <td>
                    <PolicyCell row={r} />
                  </td>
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
                  {wide && (
                    <td className="cell-small">
                      <ElcText row={r} />
                    </td>
                  )}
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
                </tr>
              );
            })}
            {!rows.length && (
              <tr>
                <td colSpan={wide ? 8 : 7} className="muted" style={{ textAlign: 'center', padding: 28 }}>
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
export function Stat({ i, label, value, note, tone, empty }: { i: number; label: string; value: string; note?: React.ReactNode; tone?: 'crit' | 'warn' | 'ok'; empty?: boolean }) {
  return (
    <div className={`stat${tone ? ` stat--${tone}` : ''}`} style={{ '--i': i } as React.CSSProperties}>
      <div className="eyebrow">{label}</div>
      <div className={`stat__value${empty ? ' stat__value--empty' : ''}`}>{value}</div>
      {note != null && <div className="stat__note">{note}</div>}
    </div>
  );
}

function UsageCell({ bytes: b, quota, pct, t, auto }: { bytes: number | null; quota: number | null; pct: number | null; t: Thresholds; auto?: boolean }) {
  return (
    <div className="usage">
      <div className="usage__top">
        <span className="usage__pct">{percent(pct, b != null ? bytes(b) : '—')}</span>
        <span className="usage__of">
          {pct != null && bytes(b)}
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
function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const f = () => setOn(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [query]);
  return on;
}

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

  const yes = (v: boolean) => (v ? 'Sì' : 'No');
  return createPortal(
    <div className="drawer-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-label={`Dettaglio ${r.name}`}>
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
