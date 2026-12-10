import { useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight, Ellipsis, Info, KeyRound, LoaderCircle, LogIn, Pencil, RefreshCw, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import type { Client, Portal } from '@shared/types';
import { api } from '@/lib/api';
import type { AppState, Busy } from '@/lib/store';
import { bytes, dateTime, relative } from '@/lib/format';
import { loadReport, useMailboxes } from '@/lib/mailboxes';
import { Mailboxes, SEV_LABEL, SevIcon, SyncButton } from './Mailboxes';
import { CopyButton, Menu, Monogram, StatusBadge } from '@/components/ui';
import { useToast } from '@/components/toasts';

const TABS = [
  { key: 'panoramica', label: 'Panoramica' },
  { key: 'caselle', label: 'Caselle' },
  { key: 'licenze', label: 'Licenze' },
  { key: 'tenant', label: 'Tenant' },
  { key: 'portali', label: 'Portali' },
] as const;
export type TabKey = (typeof TABS)[number]['key'];

interface Props {
  client: Client;
  state: AppState;
  tab: TabKey;
  onTab: (t: TabKey) => void;
  onRename: () => void;
  onRemove: () => void;
}

export function ClientView({ client, state, tab, onTab, onRename, onRemove }: Props) {
  const busy = state.busy[client.id];
  const linked = client.status === 'collegato';

  return (
    <div className="page" key={client.id}>
      <header className="page-head">
        <div className="page-head__id">
          <Monogram name={client.name} size="lg" />
          <div style={{ minWidth: 0 }}>
            <h1 className="page-title">{client.name}</h1>
            <div className="page-meta">
              <StatusBadge status={client.status} />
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
          {linked && (
            <button className="btn" onClick={() => state.verify(client.id)} disabled={!!busy}>
              <RefreshCw size={14} className={busy === 'verify' ? 'spin' : undefined} /> Verifica
            </button>
          )}
          {!linked && <ConnectButton client={client} busy={busy} state={state} />}
          <Menu
            trigger={(toggle) => (
              <button className="btn btn--icon" onClick={toggle} aria-label="Altre azioni" title="Altre azioni">
                <Ellipsis size={16} />
              </button>
            )}
          >
            {(close) => (
              <>
                <button onClick={() => (close(), state.login(client.id))} disabled={!!busy}>
                  <LogIn size={14} /> Accedi di nuovo
                </button>
                <button onClick={() => (close(), state.consent(client.id))} disabled={!!busy}>
                  <ShieldCheck size={14} /> Ripeti consenso admin
                </button>
                <hr />
                <button onClick={() => (close(), onRename())}>
                  <Pencil size={14} /> Rinomina
                </button>
                <button className="danger" onClick={() => (close(), onRemove())}>
                  <Trash2 size={14} /> Rimuovi cliente
                </button>
              </>
            )}
          </Menu>
        </div>
      </header>

      <div className="tabs" role="tablist">
        {TABS.map((t, i) => (
          <button key={t.key} role="tab" className="tab" aria-selected={tab === t.key} onClick={() => onTab(t.key)}>
            <span className="tab__num">0{i + 1}</span>
            {t.label}
          </button>
        ))}
      </div>

      <div key={tab} style={{ animation: 'fade .3s var(--ease) both' }}>
        {tab === 'panoramica' && <Summary client={client} busy={busy} state={state} onTab={onTab} />}
        {tab === 'caselle' && <Mailboxes client={client} />}
        {tab === 'licenze' && <Upcoming {...UPCOMING.licenze} />}
        {tab === 'tenant' && <Upcoming {...UPCOMING.tenant} />}
        {tab === 'portali' && <Portals client={client} />}
      </div>
    </div>
  );
}

function ConnectButton({ client, busy, state }: { client: Client; busy?: Busy; state: AppState }) {
  const isNew = client.status === 'nuovo';
  const working = busy === 'consent' || busy === 'login';
  return (
    <button className="btn btn--primary" disabled={!!busy} onClick={() => (isNew ? state.consent(client.id) : state.login(client.id))}>
      {working ? <LoaderCircle size={15} className="spin" /> : <KeyRound size={15} />}
      {working ? 'In attesa dell’accesso…' : isNew ? 'Collega' : 'Ricollega'}
    </button>
  );
}

// ───────────── Panoramica ─────────────
function Summary({ client, busy, state, onTab }: { client: Client; busy?: Busy; state: AppState; onTab: (t: TabKey) => void }) {
  const { reports } = useMailboxes();
  const report = reports[client.id];
  useEffect(() => {
    if (report === undefined && client.status !== 'nuovo') void loadReport(client.id);
  }, [client.id, client.status, report]);
  if (client.status === 'nuovo') return <ConnectGuide client={client} busy={busy} state={state} />;
  const s = report?.summary;
  const attention = s ? s.crit + s.warn : 0;
  const stats: [string, string | null, string, string?][] = [
    ['Caselle', s ? String(s.total) : null, s ? `${s.users} utente · ${s.shared} condivise` : 'utente e condivise'],
    ['Spazio usato', s ? bytes(s.usedBytes) : null, 'caselle principali'],
    ['Archivi', s ? String(s.archives) : null, s?.archives ? `${bytes(s.archiveBytes)} archiviati` : 'attivi'],
    ['Licenze libere', null, 'con la sezione Licenze'],
    ['Da guardare', s ? String(attention) : null, s ? `${s.crit} critiche · ${s.warn} attenzione` : 'critici e avvisi', s?.crit ? 'crit' : attention ? 'warn' : undefined],
  ];

  return (
    <>
      {client.status === 'da-ricollegare' && (
        <div className="alert" role="alert">
          <TriangleAlert size={18} />
          <div>
            <b>Il collegamento va rinnovato</b>
            {client.lastError ?? 'L’accesso non è più valido.'}
          </div>
          <ConnectButton client={client} busy={busy} state={state} />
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

      <div className="grid-2">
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
            <button className="btn btn--sm" onClick={() => state.login(client.id)} disabled={!!busy}>
              <LogIn size={13} /> Accedi di nuovo
            </button>
          </div>
        </section>

        <Attention client={client} onTab={onTab} />
      </div>
    </>
  );
}

/** Pannello «Da guardare»: le caselle critiche e in attenzione dell'ultimo aggiornamento. */
function Attention({ client, onTab }: { client: Client; onTab: (t: TabKey) => void }) {
  const { reports } = useMailboxes();
  const report = reports[client.id];
  const flagged = report ? report.rows.filter((r) => r.status === 'crit' || r.status === 'warn').sort((a, b) => (a.status === b.status ? 0 : a.status === 'crit' ? -1 : 1)) : [];

  return (
    <section className="card panel">
      <div className="panel__head">
        <div>
          <span className="panel__tag">{report ? `caselle / ${relative(report.takenAt)}` : 'caselle / mai lette'}</span>
          <h2 className="section-title">Da guardare</h2>
        </div>
        {report && <SyncButton client={client} compact />}
      </div>
      {report === undefined && <p className="muted">Caricamento…</p>}
      {report === null && (
        <>
          <p className="muted" style={{ fontSize: 13, margin: '0 0 16px' }}>
            Le caselle di questo cliente non sono ancora state lette. Il primo aggiornamento dice cosa va bene, cosa va
            guardato e cosa sta per riempirsi.
          </p>
          <SyncButton client={client} />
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
              <button onClick={() => onTab('caselle')}>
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
            {flagged.length > 6 ? `Tutte le ${flagged.length} da guardare` : 'Tutte le caselle'} <ArrowRight size={13} />
          </button>
        </div>
      )}
    </section>
  );
}

function ConnectGuide({ client, busy, state }: { client: Client; busy?: Busy; state: AppState }) {
  const working = busy === 'consent' || busy === 'login';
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
          <button className="btn btn--primary" onClick={() => state.consent(client.id)} disabled={!!busy}>
            {working ? <LoaderCircle size={15} className="spin" /> : <ShieldCheck size={15} />}
            {working ? 'In attesa dell’accesso…' : 'Collega con consenso amministratore'}
          </button>
          <button className="btn" onClick={() => state.login(client.id)} disabled={!!busy}>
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

// ───────────── In arrivo ─────────────
const UPCOMING = {
  licenze: {
    phase: 'Fase 4',
    lead: (
      <>
        Licenze: cosa paghi, cosa <em>usi</em>.
      </>
    ),
    text: 'Abbonamenti con il nome leggibile, posti liberi e licenze che stanno lavorando per nessuno.',
    items: [
      ['Abbonamenti', 'totali, assegnate, libere, rinnovo'],
      ['Utenti disattivati', 'con licenza ancora assegnata'],
      ['Utenti inattivi', 'nessun accesso da 90 giorni'],
      ['Condivise', 'che richiedono una licenza e non ce l’hanno'],
    ],
  },
  tenant: {
    phase: 'Fase 4',
    lead: (
      <>
        Il tenant, controllato <em>riga per riga</em>.
      </>
    ),
    text: 'Le impostazioni che contano per sicurezza e posta, con un verdetto per ognuna.',
    items: [
      ['Identità', 'Security Defaults o accesso condizionale, admin globali, MFA'],
      ['DNS della posta', 'MX, SPF, DKIM, DMARC per ogni dominio'],
      ['Posta', 'SMTP AUTH, inoltro automatico esterno, audit log'],
      ['Secure Score', 'valore attuale e variazione'],
      ['Report', 'se i nomi nei report Microsoft sono anonimizzati'],
    ],
  },
} as const;

function Upcoming({ phase, lead, text, items }: { phase: string; lead: React.ReactNode; text: string; items: readonly (readonly [string, string])[] }) {
  return (
    <div className="upcoming">
      <div>
        <span className="badge">
          <Info size={12} /> In arrivo · {phase}
        </span>
        <h2 className="upcoming__lead">{lead}</h2>
        <p>{text}</p>
      </div>
      <ul className="feature-list">
        {items.map(([b, s], i) => (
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

// ───────────── Portali ─────────────
function Portals({ client }: { client: Client }) {
  const toast = useToast();
  const [portals, setPortals] = useState<Portal[]>([]);
  useEffect(() => {
    void api.portals.list(client.id).then((r) => r.ok && setPortals(r.data));
  }, [client.id, client.tenantDomain]);

  return (
    <>
      <p className="portals-note">
        <Info size={14} />
        {client.status === 'collegato'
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
