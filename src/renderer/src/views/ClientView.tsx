import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Ellipsis, Handshake, Info, KeyRound, LoaderCircle, LogIn, Pencil, RefreshCw, ShieldCheck, SlidersHorizontal, Trash2, TriangleAlert } from 'lucide-react';
import type { ChangeSet, Client, GdapRow, Portal } from '@shared/types';
import { api } from '@/lib/api';
import { isPortal, useCan } from '@/lib/portal';
import type { AppState, Busy } from '@/lib/store';
import { bytes, dateTime, day, growth, onDay, relative } from '@/lib/format';
import { loadReport, useMailboxes } from '@/lib/mailboxes';
import { firstRead, loadTenant, refreshTenantSummaries, useTenant } from '@/lib/tenant';
import type { TabKey } from '@/lib/route';
import { askMailbox } from '@/lib/view-state';
import { Mailboxes, SEV_LABEL, SevIcon } from './Mailboxes';
import { ClientSyncButton, ClientSyncStrip, PendingStrip } from '@/components/ClientSync';
import { Licenses } from './Licenses';
import { Tenant } from './Tenant';
import { Console } from './Console';
import { AdminsPanel } from './Admins';
import { CopyButton, CopyTextButton, Menu, Monogram, StatusBadge } from '@/components/ui';
import { loadRelationships, usePartner } from '@/lib/partner';
import { inviteText, PHASE_LABEL } from '@core/gdap';
import { useToast } from '@/components/toasts';
import { MyPartnerNotice } from '@/components/MyPartnerAccount';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'panoramica', label: 'Panoramica' },
  { key: 'caselle', label: 'Caselle' },
  { key: 'licenze', label: 'Licenze' },
  { key: 'tenant', label: 'Tenant' },
  { key: 'console', label: 'Console' },
  { key: 'portali', label: 'Portali' },
];

interface Props {
  client: Client;
  state: AppState;
  tab: TabKey;
  onTab: (t: TabKey) => void;
  onRename: () => void;
  onRemove: () => void;
  onThresholds: () => void;
  /** Richiesta di relazione GDAP per questo cliente. */
  onGdapRequest: () => void;
}

export function ClientView({ client, state, tab, onTab, onRename, onRemove, onThresholds, onGdapRequest }: Props) {
  const busy = state.busy[client.id];
  const canWork = useCan('operator');
  // relazione GDAP chiusa o rimasta in bozza: se ne può chiedere (o completare) una sullo stesso cliente
  const gdapRow = usePartner().overview?.rows.find((r) => r.id === client.gdapId);
  const gdapPhase = gdapRow?.phase;
  const canRemove = useCan('admin');
  // con poco spazio le schede scorrono: quella aperta si porta in vista
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = tabs.current?.querySelector<HTMLElement>('[aria-selected=true]');
    if (tabs.current && on) tabs.current.scrollLeft = on.offsetLeft - (tabs.current.clientWidth - on.offsetWidth) / 2;
  }, [tab]);
  const linked = client.status === 'collegato';
  // collegato e mai letto (appena collegato, o dopo il consenso): la prima lettura parte da sola
  const toast = useToast();
  const report = useMailboxes().reports[client.id];
  const tenant = useTenant().data[client.id];
  const never = linked && report === null && tenant === null;
  useEffect(() => {
    if (never) void firstRead(client.id).then((err) => err && toast('err', err));
  }, [never, client.id, toast]);

  return (
    <div className="page" key={client.id}>
      <header className="page-head">
        <div className="page-head__id">
          <Monogram name={client.name} size="lg" />
          <div style={{ minWidth: 0 }}>
            <h1 className="page-title">{client.name}</h1>
            <div className="page-meta">
              <StatusBadge status={client.status} />
              <AccessBadge client={client} row={gdapRow} />
              {client.thresholds && (
                <span className="tag tag--accent" title="Questo cliente è valutato con soglie sue: si cambiano da ⋯ › Soglie…">
                  soglie personalizzate
                </span>
              )}
              {client.tenantDomain && (
                <>
                  <span className="mono selectable">{client.tenantDomain}</span>
                  <span className="sep" />
                </>
              )}
              <span>{client.loggedAt ? `accesso ${relative(client.loggedAt)}` : 'mai collegato'}</span>
            </div>
          </div>
        </div>
        <div className="page-actions">
          {linked && <ClientSyncButton client={client} />}
          {/* cliente GDAP in attesa: il collegamento sta nella guida, che sa se la relazione è già accettata */}
          {!linked && !(client.gdapId && client.status === 'nuovo') && <ConnectButton client={client} busy={busy} state={state} />}
          <Menu
            trigger={(toggle) => (
              <button className="btn btn--icon" onClick={toggle} aria-label="Altre azioni" title="Altre azioni">
                <Ellipsis size={16} />
              </button>
            )}
          >
            {(close) => (
              <>
                {linked && (
                  <button onClick={() => (close(), state.verify(client.id))} disabled={!!busy}>
                    <RefreshCw size={14} /> Verifica connessione
                  </button>
                )}
                {canWork && (
                  <>
                    <button onClick={() => (close(), state.login(client.id))} disabled={!!busy}>
                      <LogIn size={14} /> Accedi di nuovo
                    </button>
                    <button onClick={() => (close(), state.consent(client.id))} disabled={!!busy}>
                      <ShieldCheck size={14} /> Ripeti consenso admin
                    </button>
                  </>
                )}
                {canWork && (!client.gdapId || gdapPhase === 'chiusa' || gdapPhase === 'bozza') && (
                  <button onClick={() => (close(), onGdapRequest())} title="Crea la relazione GDAP e il link da mandare al cliente">
                    <Handshake size={14} /> Richiedi relazione GDAP…
                  </button>
                )}
                {canWork && (
                  <>
                    <hr />
                    <button onClick={() => (close(), onThresholds())}>
                      <SlidersHorizontal size={14} /> Soglie…
                    </button>
                  </>
                )}
                {/* nel portale: rinomina per gli operatori, rimuovi per gli amministratori (il server lo ricontrolla) */}
                {canWork && (
                  <button onClick={() => (close(), onRename())}>
                    <Pencil size={14} /> Rinomina
                  </button>
                )}
                {canRemove && (
                  <button className="danger" onClick={() => (close(), onRemove())}>
                    <Trash2 size={14} /> Rimuovi cliente
                  </button>
                )}
              </>
            )}
          </Menu>
        </div>
      </header>

      <div className="tabs" role="tablist" ref={tabs}>
        {TABS.map((t, i) => (
          <button key={t.key} role="tab" className="tab" aria-selected={tab === t.key} onClick={() => onTab(t.key)}>
            <span className="tab__num">0{i + 1}</span>
            {t.label}
          </button>
        ))}
      </div>

      <ClientSyncStrip client={client} />
      <PendingStrip client={client} />

      <div key={tab} style={{ animation: 'fade .3s var(--ease) both' }}>
        {tab === 'panoramica' && <Summary client={client} busy={busy} state={state} onTab={onTab} />}
        {tab === 'caselle' && <Mailboxes client={client} />}
        {tab === 'licenze' && <Licenses client={client} />}
        {tab === 'tenant' && <Tenant client={client} />}
        {tab === 'console' && <Console client={client} />}
        {tab === 'portali' && <Portals client={client} />}
      </div>
    </div>
  );
}

/** Nel portale il login è dell'operatore: se il cliente non va, quasi sempre manca il consenso nel tenant, non l'accesso. */
const needsConsent = (c: Client) => isPortal && !c.consentAt;

function ConnectButton({ client, busy, state }: { client: Client; busy?: Busy; state: AppState }) {
  const canWork = useCan('operator');
  if (!canWork) return <span className="muted">Lo collega un operatore del portale</span>;
  const isNew = client.status === 'nuovo';
  // un cliente GDAP si collega con l'account partner (login silenzioso, ed eventuale consenso, li fa il main/server)
  const consent = !client.gdapId && (isNew || needsConsent(client));
  const working = busy === 'consent' || busy === 'login';
  return (
    <button className="btn btn--primary" disabled={!!busy} onClick={() => (consent ? state.consent(client.id) : state.login(client.id))}>
      {working ? <LoaderCircle size={15} className="spin" /> : <KeyRound size={15} />}
      {working ? 'In attesa dell’accesso…' : isNew ? 'Collega' : consent ? 'Consenso amministratore' : 'Ricollega'}
    </button>
  );
}

// ───────────── Panoramica ─────────────
function Summary({ client, busy, state, onTab }: { client: Client; busy?: Busy; state: AppState; onTab: (t: TabKey) => void }) {
  const canWork = useCan('operator');
  const { reports } = useMailboxes();
  const report = reports[client.id];
  useEffect(() => {
    if (report === undefined && client.status !== 'nuovo') void loadReport(client.id);
  }, [client.id, client.status, report]);
  const { summaries, data } = useTenant();
  const tenant = summaries[client.id];
  const tenantData = data[client.id];
  useEffect(() => {
    if (tenantData === undefined && client.status !== 'nuovo') void loadTenant(client.id);
  }, [client.id, client.status, tenantData]);
  const reportAt = report?.takenAt;
  useEffect(() => {
    // il riepilogo delle licenze dipende anche dalle caselle (le condivise): si rilegge quando cambiano
    if (client.status !== 'nuovo') void refreshTenantSummaries();
  }, [client.id, client.status, reportAt]);
  if (client.status === 'nuovo') return client.gdapId ? <GdapGuide client={client} busy={busy} state={state} /> : <ConnectGuide client={client} busy={busy} state={state} />;
  const s = report?.summary;
  // tutto ciò che è da guardare, come il semaforo: caselle, controlli del tenant, licenze
  const crit = (s?.crit ?? 0) + (tenant?.crit ?? 0) + (tenant?.licenseCrit ?? 0);
  const warn = (s?.warn ?? 0) + (tenant?.warn ?? 0) + (tenant?.licenseWarn ?? 0);
  const wasted = tenant?.wastedLicenses ?? 0;
  const stats: [string, string | null, string, string?][] = [
    ['Caselle', s ? String(s.total) : null, s ? `${s.users} utente · ${s.shared} condivise` : 'utente e condivise'],
    ['Spazio usato', s ? bytes(s.usedBytes) : null, s?.growthPerMonth == null ? 'caselle principali' : `${growth(s.growthPerMonth)} · caselle principali`],
    ['Archivi', s ? String(s.archives) : null, s?.archives ? `${bytes(s.archiveBytes)} archiviati` : 'attivi'],
    [
      'Licenze libere',
      tenant ? String(tenant.availableLicenses) : null,
      !tenant ? 'licenze mai lette' : wasted > 0 ? `${wasted} ${wasted === 1 ? 'assegnata' : 'assegnate'} a utenti inattivi` : 'pagate e non assegnate',
      wasted > 0 ? 'warn' : undefined,
    ],
    ['Da guardare', s || tenant ? String(crit + warn) : null, s || tenant ? `${crit} da sistemare · ${warn} da migliorare` : 'caselle, tenant e licenze', crit ? 'crit' : warn ? 'warn' : undefined],
  ];

  return (
    <>
      {client.status === 'da-ricollegare' && (
        <div className="alert" role="alert">
          <TriangleAlert size={18} />
          <div>
            <b>{needsConsent(client) ? 'Serve il consenso amministratore' : 'Il collegamento va rinnovato'}</b>
            {client.lastError ?? 'L’accesso non è più valido.'}
          </div>
          <div className="panel__actions" style={{ margin: 0 }}>
            {/* GDAP: «Ricollega» prova in silenzio; se l'app è già nel tenant con meno permessi serve la pagina Microsoft */}
            {isPortal && client.gdapId && canWork && (
              <button
                className="btn"
                onClick={() => state.consent(client.id)}
                disabled={!!busy}
                title="Su Microsoft entra con il tuo account partner (gruppo GDAP) o con un amministratore del cliente"
              >
                <ShieldCheck size={15} /> Consenso amministratore
              </button>
            )}
            <ConnectButton client={client} busy={busy} state={state} />
          </div>
        </div>
      )}

      <section className="stats" style={{ '--cols': 5 } as React.CSSProperties} aria-label="Indicatori">
        {stats.map(([label, value, note, tone], i) => (
          <div className={`stat${tone ? ` stat--${tone}` : ''}`} key={label} style={{ '--i': i } as React.CSSProperties}>
            <div className="eyebrow">{label}</div>
            <div className={`stat__value${value == null ? ' stat__value--empty' : ''}`}>{value ?? '—'}</div>
            <div className="stat__note">{note}</div>
          </div>
        ))}
      </section>

      <div className="grid-overview">
        <Attention client={client} onTab={onTab} />
        <Changes mailboxes={report ? report.changes : report} tenant={tenantData ? tenantData.changes : tenantData} />

        <AdminsPanel client={client} />

        <section className="card panel">
          <div className="panel__head">
            <div>
              <span className="panel__tag">sys / connessione</span>
              <h2 className="section-title">Connessione</h2>
            </div>
            <StatusBadge status={client.status} />
          </div>
          <dl className="defs selectable">
            <dt>Organizzazione</dt>
            <dd>{client.tenantName ?? '—'}</dd>
            <dt>Dominio iniziale</dt>
            <dd className="mono">{client.tenantDomain ?? '—'}</dd>
            <dt>Tenant ID</dt>
            <dd>
              <span className="mono">{client.tenantId ?? '—'}</span>
              {client.tenantId && <CopyButton value={client.tenantId} label="Copia tenant ID" />}
            </dd>
            <dt>Account</dt>
            <dd className="mono">{client.upn ?? '—'}</dd>
            <dt>Ultimo accesso</dt>
            <dd>{dateTime(client.loggedAt)}</dd>
            <dt>Consenso admin</dt>
            <dd>{client.consentAt ? dateTime(client.consentAt) : <span className="muted">dato prima di questa app</span>}</dd>
          </dl>
          <div className="panel__actions">
            <button className="btn btn--sm" onClick={() => state.verify(client.id)} disabled={!!busy}>
              <RefreshCw size={13} className={busy === 'verify' ? 'spin' : undefined} /> Verifica connessione
            </button>
            {canWork && (
              <button className="btn btn--sm" onClick={() => state.login(client.id)} disabled={!!busy}>
                <LogIn size={13} /> Accedi di nuovo
              </button>
            )}
          </div>
        </section>
      </div>
    </>
  );
}

/** Pannello «Da guardare»: licenze e controlli del tenant in una riga, poi le caselle critiche e in attenzione. */
function Attention({ client, onTab }: { client: Client; onTab: (t: TabKey) => void }) {
  const { reports } = useMailboxes();
  const report = reports[client.id];
  const tenant = useTenant().summaries[client.id];
  const flagged = report ? report.rows.filter((r) => r.status === 'crit' || r.status === 'warn').sort((a, b) => (a.status === b.status ? 0 : a.status === 'crit' ? -1 : 1)) : [];

  return (
    <section className="card panel">
      <div className="panel__head">
        <div>
          <span className="panel__tag">{report ? `caselle / ${relative(report.takenAt)}` : 'caselle / mai lette'}</span>
          <h2 className="section-title">Da guardare</h2>
        </div>
      </div>
      {tenant && (
        <div className="tenant-lines">
          <AreaLine label="Licenze" crit={tenant.licenseCrit} warn={tenant.licenseWarn} onClick={() => onTab('licenze')} />
          <AreaLine label="Tenant" crit={tenant.crit} warn={tenant.warn} onClick={() => onTab('tenant')} />
        </div>
      )}
      {report === undefined && <p className="muted">Caricamento…</p>}
      {report === null && (
        <>
          <p className="muted" style={{ fontSize: 13, margin: '0 0 16px' }}>
            Le caselle di questo cliente non sono ancora state lette. Il primo aggiornamento dice cosa va bene, cosa va
            guardato e cosa sta per riempirsi.
          </p>
          <ClientSyncButton client={client} />
        </>
      )}
      {report && !flagged.length && (
        <p className="all-good">
          <SevIcon sev="ok" size={16} /> Nessuna casella critica o in attenzione su {report.summary.total}.
        </p>
      )}
      {report && flagged.length > 0 && (
        <ul className="flagged">
          {flagged.slice(0, 6).map((r) => (
            <li key={r.id}>
              <button onClick={() => (askMailbox(client.id, r.id), onTab('caselle'))} title={`Apri ${r.name}`}>
                <SevIcon sev={r.status} />
                <span className="flagged__name ellipsis">{r.name}</span>
                <span className="flagged__why ellipsis" title={r.issues[0]?.text}>
                  {r.issues[0]?.text ?? SEV_LABEL[r.status]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {report && (
        <div className="panel__actions">
          <button className="btn btn--sm" onClick={() => onTab('caselle')}>
            {flagged.length > 6 ? `Altre ${flagged.length - 6} caselle da guardare` : 'Tutte le caselle'} <ArrowRight size={13} />
          </button>
        </div>
      )}
    </section>
  );
}

/** Licenze o Tenant in una riga, con i numeri del semaforo: porta alla scheda. */
function AreaLine({ label, crit, warn, onClick }: { label: string; crit: number; warn: number; onClick: () => void }) {
  return (
    <button className="tenant-line" onClick={onClick}>
      <SevIcon sev={crit ? 'crit' : warn ? 'warn' : 'ok'} />
      <span>
        {label}: {crit || warn ? [crit > 0 && <b key="c">{crit} da sistemare</b>, crit > 0 && warn > 0 && ' · ', warn > 0 && `${warn} da migliorare`] : 'in regola'}
      </span>
      <ArrowRight size={13} />
    </button>
  );
}

const CHANGES_SHOWN = 8;

/**
 * Pannello «Cosa è cambiato»: caselle da una parte, licenze e tenant dall'altra, rispetto all'aggiornamento precedente.
 * undefined = dati non ancora caricati; null = non c'è un aggiornamento con cui confrontare.
 */
function Changes({ mailboxes, tenant }: { mailboxes: ChangeSet | null | undefined; tenant: ChangeSet | null | undefined }) {
  const [all, setAll] = useState(false);
  // prima ciò che va guardato; dentro ogni gruppo l'ordine in cui arrivano
  const items = useMemo(() => [...(mailboxes?.items ?? []), ...(tenant?.items ?? [])].sort((a, b) => Number(a.sev === 'info') - Number(b.sev === 'info')), [mailboxes, tenant]);
  const toWatch = items.filter((c) => c.sev === 'warn').length;
  const extra = items.length - CHANGES_SHOWN;
  // la data più lontana delle due: «nessun cambiamento dal…» deve valere per entrambe
  const since = mailboxes && tenant ? (mailboxes.since < tenant.since ? mailboxes.since : tenant.since) : (mailboxes ?? tenant)?.since;
  const head = !since
    ? 'nessun confronto'
    : mailboxes && tenant && day(mailboxes.since) === day(tenant.since)
      ? `rispetto ${onDay('al', since)}`
      : [mailboxes && `caselle ${onDay('dal', mailboxes.since)}`, tenant && `licenze e tenant ${onDay('dal', tenant.since)}`].filter(Boolean).join(' · ');

  return (
    <section className="card panel">
      <div className="panel__head">
        <div>
          <span className="panel__tag">{head}</span>
          <h2 className="section-title">Cosa è cambiato</h2>
        </div>
        {toWatch > 0 && <span className="mono txt-warn">{toWatch} da guardare</span>}
      </div>
      {!since &&
        (mailboxes === undefined || tenant === undefined ? (
          <p className="muted">Caricamento…</p>
        ) : (
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>
            Serve un secondo aggiornamento, a distanza di almeno un giorno, per vedere cosa cambia.
          </p>
        ))}
      {since && !items.length && mailboxes !== undefined && tenant !== undefined && (
        <p className="all-good">
          <SevIcon sev="ok" size={16} /> Nessun cambiamento {onDay('dal', since)}.
        </p>
      )}
      {items.length > 0 && (
        <>
          <ul className="changes selectable">
            {(all ? items : items.slice(0, CHANGES_SHOWN)).map((c) => (
              <li key={c.area + c.text} className={`changes__i changes__i--${c.sev}`}>
                {c.sev === 'warn' ? <SevIcon sev="warn" /> : <span className="dot" />}
                <span>
                  {c.sev === 'warn' && <span className="sr-only">Da guardare: </span>}
                  {c.text}
                </span>
                <span className="tag">{c.area}</span>
              </li>
            ))}
          </ul>
          {extra > 0 && (
            <button className="link-btn" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'mostra meno' : extra === 1 ? 'un altro' : `altri ${extra}`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function ConnectGuide({ client, busy, state }: { client: Client; busy?: Busy; state: AppState }) {
  const working = busy === 'consent' || busy === 'login';
  const canWork = useCan('operator');
  return (
    <div className="grid-2">
      <section>
        <h2 className="section-title" style={{ fontSize: 26 }}>
          Collega {client.name}
        </h2>
        <ol className="steps">
          <li>
            <b>Consenso amministratore</b>
            <p>
              Si apre la pagina Microsoft del cliente: entra con un suo <b>Global Admin</b> e approva l’app «Gestione
              365». Serve solo la prima volta, e concede in sola lettura i permessi che l’app usa.
            </p>
          </li>
          <li>
            <b>Accesso</b>
            <p>
              Subito dopo l’app ti fa accedere con lo stesso account. Da lì resti collegato: i token si rinnovano da
              soli e i portali Microsoft si aprono già autenticati.
            </p>
          </li>
          <li>
            <b>Pronto</b>
            <p>Il cliente compare nel registro con il pallino verde. Per cambiare tenant basta un clic nella barra a sinistra.</p>
          </li>
        </ol>
        <div className="panel__actions">
          <button className="btn btn--primary" onClick={() => state.consent(client.id)} disabled={!!busy || !canWork}>
            {working ? <LoaderCircle size={15} className="spin" /> : <ShieldCheck size={15} />}
            {working ? 'In attesa dell’accesso…' : 'Collega con consenso amministratore'}
          </button>
          <button className="btn" onClick={() => state.login(client.id)} disabled={!!busy || !canWork}>
            <LogIn size={15} /> Consenso già dato: accedi
          </button>
        </div>
      </section>

      <aside className="card panel" style={{ alignSelf: 'start' }}>
        <div className="panel__head">
          <div>
            <span className="panel__tag">info / consenso</span>
            <h2 className="section-title" style={{ fontSize: 18 }}>
              Cosa vedrà il cliente
            </h2>
          </div>
        </div>
        <p className="muted" style={{ fontSize: 13, margin: 0 }}>
          Nella schermata di consenso compare «Gestione 365 — <i>non verificato</i>»: è normale per un’app registrata in
          un tenant aziendale fuori dal programma partner Microsoft, e non blocca nulla.
        </p>
        <p className="muted" style={{ fontSize: 13, margin: '12px 0 0' }}>
          Il cliente può revocare l’accesso quando vuole da Entra → Applicazioni aziendali.
        </p>
      </aside>
    </div>
  );
}

/** Cliente con la relazione GDAP richiesta: si aspetta che la accetti, poi si collega con l'account partner. */
function GdapGuide({ client, busy, state }: { client: Client; busy?: Busy; state: AppState }) {
  const partner = usePartner();
  const row = partner.overview?.rows.find((r) => r.id === client.gdapId);
  const canWork = useCan('operator');
  const ready = row?.phase === 'attiva' || row?.phase === 'in-scadenza';
  const working = busy === 'consent' || busy === 'login';
  useEffect(() => {
    void loadRelationships();
  }, [client.id]);
  return (
    <div className="grid-2">
      <section>
        <h2 className="section-title" style={{ fontSize: 26 }}>
          Collega {client.name} via GDAP
        </h2>
        <ol className="steps">
          <li>
            <b>Il cliente accetta</b>
            <p>
              Un suo Amministratore globale apre il link della relazione <span className="mono">{row?.name ?? 'GDAP'}</span> e la approva in Microsoft 365. Il link vale una
              volta sola: mandalo solo a lui.
            </p>
          </li>
          <li>
            <b>Collega</b>
            <p>
              {isPortal
                ? 'Il portale assegna i ruoli della relazione al gruppo degli operatori e dà il consenso dell’app con l’account di servizio, senza finestre.'
                : 'L’app assegna i ruoli della relazione al gruppo degli operatori e dà il consenso dell’app con l’account partner: al massimo una finestra Microsoft con «Accetto».'}
            </p>
          </li>
          <li>
            <b>Pronto</b>
            <p>Da lì il cliente si apre con {isPortal ? 'l’account di servizio' : 'l’account partner'}, senza account nel suo tenant.</p>
          </li>
        </ol>
        <div className="panel__actions">
          <button className="btn btn--primary" onClick={() => state.login(client.id)} disabled={!!busy || !canWork || (!!row && !ready)}>
            {working ? <LoaderCircle size={15} className="spin" /> : <Handshake size={15} />}
            {working ? 'Collegamento…' : 'Collega via GDAP'}
          </button>
          <button className="btn" onClick={() => void loadRelationships()} disabled={partner.loading}>
            <RefreshCw size={14} className={partner.loading ? 'spin' : undefined} /> Controlla lo stato
          </button>
        </div>
      </section>

      <aside className="card panel" style={{ alignSelf: 'start' }}>
        <div className="panel__head">
          <div>
            <span className="panel__tag">gdap / relazione</span>
            <h2 className="section-title" style={{ fontSize: 18 }}>
              {row ? PHASE_LABEL[row.phase] : partner.status?.upn ? 'Stato non letto' : 'Account partner non collegato'}
            </h2>
          </div>
        </div>
        {row?.inviteUrl && (row.phase === 'in-attesa' || row.phase === 'bozza') && (
          <>
            <p className="muted" style={{ fontSize: 13, margin: '0 0 10px' }}>
              Il cliente non l’ha ancora accettata. Link da mandare:
            </p>
            <div className="mono selectable gdap__link">{row.inviteUrl}</div>
            <div className="panel__actions">
              <CopyTextButton value={row.inviteUrl} label="Copia link" />
              <CopyTextButton value={inviteText(row, row.inviteUrl)} label="Copia testo della mail" />
            </div>
          </>
        )}
        {row?.problem && <p className="txt-crit" style={{ fontSize: 13, margin: 0 }}>{row.problem}</p>}
        {ready && !row?.problem && <p className="muted" style={{ fontSize: 13, margin: 0 }}>Accettata da {row?.customerName ?? 'il cliente'}: premi «Collega via GDAP».</p>}
        {!partner.status?.upn && <p className="muted" style={{ fontSize: 13, margin: 0 }}>Collega l’account partner dalla pagina «Accesso partner» nella barra a sinistra.</p>}
      </aside>
    </div>
  );
}

// ───────────── Portali ─────────────
function Portals({ client }: { client: Client }) {
  const toast = useToast();
  const [portals, setPortals] = useState<Portal[]>([]);
  useEffect(() => {
    void api.portals.list(client.id).then((r) => r.ok && setPortals(r.data));
  }, [client.id, client.tenantDomain]);

  return (
    <>
      {client.gdapId && <MyPartnerNotice />}
      <p className="portals-note">
        <Info size={14} />
        {client.gdapId
          ? isPortal
            ? 'Cliente GDAP: i portali si aprono per conto del cliente, con l’account partner con cui sei entrato in Microsoft nel browser.'
            : 'Cliente GDAP: i portali si aprono per conto del cliente, con l’account partner delle Impostazioni.'
          : client.status === 'collegato'
          ? `Si aprono in una finestra già autenticata come ${client.upn}, separata dagli altri clienti.`
          : 'Il cliente non è collegato: il portale ti chiederà di accedere, e l’accesso resterà in questa sessione.'}
      </p>
      <div className="portals">
        {portals.map((p, i) => (
          <button
            key={p.key}
            className="portal"
            style={{ '--i': i } as React.CSSProperties}
            disabled={!p.url}
            title={p.url ? `Apri ${p.name}` : 'Disponibile dopo il collegamento (serve il dominio del tenant)'}
            onClick={async () => {
              const r = await api.portals.open(client.id, p.key);
              if (!r.ok) toast('err', r.error);
            }}
          >
            <ArrowUpRight size={17} className="portal__go" />
            <span className="portal__name">{p.name}</span>
            <span className="portal__desc">{p.description}</span>
            <span className="portal__url">{p.url ? new URL(p.url).host : 'non disponibile'}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/**
 * Come si entra nel cliente: con GDAP (l'account partner, nessuna password del cliente) o con un suo amministratore.
 * Con GDAP il dettaglio della relazione (nome, stato, scadenza) è nel suggerimento.
 */
function AccessBadge({ client, row }: { client: Client; row?: GdapRow }) {
  if (!client.gdapId)
    return (
      <span className="badge badge--access" title="Si entra con un account amministratore del cliente, non con la relazione GDAP">
        accesso diretto
      </span>
    );
  const active = row?.phase === 'attiva';
  const detail = row
    ? [
        `Relazione GDAP «${row.name}»: ${PHASE_LABEL[row.phase]}`,
        row.autoExtend ? 'si rinnova da sola' : row.endAt ? `scade il ${new Date(row.endAt).toLocaleDateString('it-IT')}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : 'Relazione GDAP: stato non ancora letto (pagina Accesso partner)';
  return (
    <span className={`badge badge--gdap${row && !active ? ' badge--gdap-off' : ''}`} title={`Si entra con l’account partner, senza credenziali del cliente.\n${detail}`}>
      <Handshake size={12} /> GDAP{row && !active ? ` · ${row.phase === 'in-attesa' ? 'in attesa' : PHASE_LABEL[row.phase]}` : ''}
    </span>
  );
}
