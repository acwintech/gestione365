// Solo nel portale web, solo per gli amministratori: la pagina «Amministrazione». Chi può entrare e con che ruolo,
// l'account di servizio del tenant CSP (GDAP) e chi apre i portali Microsoft dei clienti, il registro di chi ha fatto
// cosa. Era una finestra sopra l'app: cresciuta, è diventata una pagina.
import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, LoaderCircle, LogIn, Search, ShieldCheck, TriangleAlert, Unlink, UserMinus, UserPlus } from 'lucide-react';
import type { GdapMember, PartnerStatus } from '@shared/types';
import { memberProblem } from '@core/gdap';
import { useToast } from '@/components/toasts';
import { api } from '@/lib/api';
import { dateTime, relative } from '@/lib/format';
import { disconnectPartner } from '@/lib/partner';
import { LOG_PAGE, PORTAL_ROLES, portalUsers, ROLE_HINT, ROLE_LABEL, type PortalLogEntry, type PortalRole, type UsersView } from '@/lib/portal';

type Tab = 'utenti' | 'partner' | 'registro';
const TABS: [Tab, string][] = [
  ['utenti', 'Utenti e ruoli'],
  ['partner', 'Account partner'],
  ['registro', 'Registro'],
];

export function AdminPage({ me }: { me: string }) {
  const [tab, setTab] = useState<Tab>('utenti');
  const [view, setView] = useState<UsersView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void portalUsers.list().then((r) => (r.ok ? setView(r.data) : setError(r.error)));
  }, []);

  return (
    <div className="page adm">
      <header className="page-head">
        <div>
          <div className="eyebrow">Portale · solo amministratori</div>
          <h1 className="page-title" style={{ marginTop: 10 }}>
            Ammini<em>strazione</em>
          </h1>
        </div>
      </header>

      <div className="tabs" role="tablist">
        {TABS.map(([k, label], i) => (
          <button key={k} role="tab" className="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
            <span className="tab__num">0{i + 1}</span>
            {label}
          </button>
        ))}
      </div>

      {error && (
        <p className="admins__advice">
          <TriangleAlert size={13} /> {error}
        </p>
      )}
      {tab === 'utenti' && (view ? <UsersTab me={me} view={view} onView={setView} /> : !error && <p className="muted">Caricamento…</p>)}
      {tab === 'partner' && <PartnerTab />}
      {tab === 'registro' && (view ? <LogTab first={view.log} /> : !error && <p className="muted">Caricamento…</p>)}
    </div>
  );
}

function RoleSelect({ value, onChange, disabled, label }: { value: PortalRole; onChange: (r: PortalRole) => void; disabled?: boolean; label: string }) {
  return (
    <select className="input adm__role" value={value} onChange={(e) => onChange(e.target.value as PortalRole)} disabled={disabled} aria-label={label} title={ROLE_HINT[value]}>
      {PORTAL_ROLES.map((r) => (
        <option key={r} value={r}>
          {ROLE_LABEL[r]}
        </option>
      ))}
    </select>
  );
}

// ───────────── utenti e ruoli ─────────────

type RoleFilter = 'tutti' | PortalRole;
const ROLE_FILTERS: [RoleFilter, string][] = [
  ['tutti', 'Tutti'],
  ['admin', 'Amministratori'],
  ['operator', 'Operatori'],
  ['reader', 'Sola lettura'],
];

interface UserRow {
  upn: string;
  role: PortalRole;
  /** Dal file di configurazione: non si tocca da qui. */
  fixed: boolean;
  lastLogin: string | null;
  addedBy: string | null;
  addedAt: string | null;
}

function UsersTab({ me, view, onView }: { me: string; view: UsersView; onView: (v: UsersView) => void }) {
  const toast = useToast();
  const [upn, setUpn] = useState('');
  const [role, setRole] = useState<PortalRole>('operator');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [filter, setFilter] = useState<RoleFilter>('tutti');
  const [q, setQ] = useState('');
  const self = me.toLowerCase();

  // «Togli» chiede conferma con un secondo clic; dopo qualche secondo torna com'era
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(null), 4000);
    return () => clearTimeout(t);
  }, [confirm]);

  const all: UserRow[] = useMemo(
    () => [
      ...view.admins.map((a) => ({ upn: a, role: 'admin' as const, fixed: true, lastLogin: null, addedBy: null, addedAt: null })),
      ...view.operators.map((o) => ({ upn: o.upn, role: o.role, fixed: false, lastLogin: o.lastLogin, addedBy: o.addedBy, addedAt: o.addedAt })),
    ],
    [view],
  );
  const count = (f: RoleFilter) => (f === 'tutti' ? all.length : all.filter((u) => u.role === f).length);
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return all.filter((u) => (filter === 'tutti' || u.role === filter) && (!n || u.upn.includes(n)));
  }, [all, filter, q]);

  const add = async () => {
    const v = upn.trim();
    if (!v || busy) return;
    setBusy(true);
    const r = await portalUsers.add(v, role);
    setBusy(false);
    if (!r.ok) return toast('err', r.error);
    onView(r.data);
    setUpn('');
    toast('ok', `${v.toLowerCase()} aggiunto come ${ROLE_LABEL[role]}. Se non l’hai già fatto, assegnalo anche in Entra.`);
  };

  const change = async (u: string, r: PortalRole) => {
    setBusy(true);
    const res = await portalUsers.setRole(u, r);
    setBusy(false);
    if (!res.ok) return toast('err', res.error);
    onView(res.data);
    toast('ok', `${u}: ${ROLE_LABEL[r]}`);
  };

  const remove = async (u: string) => {
    if (confirm !== u) return setConfirm(u);
    setConfirm(null);
    setBusy(true);
    const r = await portalUsers.remove(u);
    setBusy(false);
    if (!r.ok) return toast('err', r.error);
    onView(r.data);
    toast('ok', `${u} non ha più accesso al portale.`);
  };

  return (
    <>
      <section className="card panel adm__add">
        <div>
          <span className="panel__tag">nuovo accesso</span>
          <p className="adm__lead">
            Per entrare servono due cose: essere <b>assegnati in Entra</b> (Applicazioni aziendali › Gestione 365 › Utenti e gruppi) ed essere <b>in questo elenco</b>.
            Chi viene tolto perde l’accesso subito.
          </p>
        </div>
        <div className="adm__add-form">
          <input
            className="input mono"
            type="email"
            value={upn}
            onChange={(e) => setUpn(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
            placeholder="nome@wintechsrl.it"
            maxLength={254}
            autoComplete="off"
            spellCheck={false}
            aria-label="Account del nuovo utente"
          />
          <RoleSelect value={role} onChange={setRole} label="Ruolo del nuovo utente" />
          <button className="btn btn--primary" onClick={add} disabled={!upn.trim() || busy}>
            <UserPlus size={14} /> Aggiungi
          </button>
          <span className="field__hint adm__add-hint">
            {ROLE_LABEL[role]}: {ROLE_HINT[role]}.
          </span>
        </div>
      </section>

      <div className="filters">
        <div className="segmented" role="group" aria-label="Filtra per ruolo">
          {ROLE_FILTERS.map(([f, label]) => (
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} disabled={f !== 'tutti' && !count(f)}>
              {label} <span className="seg-count">{count(f)}</span>
            </button>
          ))}
        </div>
        <label className="search search--inline">
          <Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca utente" aria-label="Cerca utente" />
        </label>
      </div>

      <div className="ledger-wrap ledger-wrap--scroll">
        <table className="ledger ledger--fixed ledger--static adm__table">
          <colgroup>
            <col />
            <col style={{ width: 168 }} />
            <col style={{ width: 120 }} />
          </colgroup>
          <thead>
            <tr>
              <th>Utente</th>
              <th>Ruolo</th>
              <th aria-label="Azioni" />
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.upn}>
                <td>
                  <div className="who__line">
                    <span className="who__name ellipsis selectable" title={u.upn}>
                      {u.upn}
                    </span>
                    {u.upn === self && <span className="tag tag--accent">tu</span>}
                  </div>
                  <div
                    className="who__sub ellipsis"
                    title={u.fixed ? undefined : [u.lastLogin && `Ultimo accesso il ${dateTime(u.lastLogin)}`, `Aggiunto da ${u.addedBy} il ${dateTime(u.addedAt!)}`].filter(Boolean).join(' · ')}
                  >
                    {u.fixed ? 'dal file di configurazione: non si cambia da qui' : u.lastLogin ? `ultimo accesso ${relative(u.lastLogin)}` : 'mai entrato'}
                  </div>
                </td>
                <td>
                  {u.fixed ? (
                    <span className="tag">{ROLE_LABEL.admin}</span>
                  ) : (
                    <RoleSelect value={u.role} onChange={(r) => void change(u.upn, r)} disabled={busy} label={`Ruolo di ${u.upn}`} />
                  )}
                </td>
                <td className="adm__act">
                  {!u.fixed && (
                    <button
                      className={`btn btn--sm ${confirm === u.upn ? 'btn--danger' : 'btn--ghost'}`}
                      onClick={() => remove(u.upn)}
                      disabled={busy}
                      aria-label={confirm === u.upn ? `Conferma: togli l’accesso a ${u.upn}` : `Togli l’accesso a ${u.upn}`}
                    >
                      <UserMinus size={14} /> {confirm === u.upn ? 'Conferma' : 'Togli'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={3} className="muted">
                  Nessun utente corrisponde.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ───────────── account partner ─────────────

function PartnerTab() {
  const toast = useToast();
  const [status, setStatus] = useState<PartnerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    void api.partner.status().then((r) => (r.ok ? setStatus(r.data) : setError(r.error)));
  }, []);

  if (error)
    return (
      <p className="admins__advice">
        <TriangleAlert size={13} /> {error}
      </p>
    );
  if (!status) return <p className="muted">Caricamento…</p>;
  if (!status.tenantId)
    return (
      <p className="admins__advice">
        <TriangleAlert size={13} /> {status.error ?? 'Accesso partner non configurato sul server'}
      </p>
    );

  return (
    <div className="adm__grid">
      <section className="card panel">
        <div className="panel__head">
          <div>
            <span className="panel__tag">tenant CSP</span>
            <h2 className="section-title">Account di servizio</h2>
          </div>
          {status.upn ? (
            <span className={`badge ${status.relink ? 'badge--da-ricollegare' : 'badge--collegato'}`}>
              <span className="dot" /> {status.relink ? 'da ricollegare' : 'collegato'}
            </span>
          ) : (
            <span className="badge">non collegato</span>
          )}
        </div>
        <p className="adm__lead">
          Il portale lavora sui clienti GDAP con questo account, uguale per tutti: chi ha fatto cosa lo dice il registro. Sta nel gruppo dei ruoli ed è Agente
          amministratore in Partner Center.
        </p>
        {status.relink && (
          <p className="admins__advice">
            <TriangleAlert size={13} /> {status.relink}: «Ricollega».
          </p>
        )}
        <dl className="defs adm__defs">
          <dt>Account</dt>
          <dd className="mono selectable">
            {status.upn ?? 'non collegato'}
          </dd>
          <dt>Collegato</dt>
          <dd title={status.linkedAt ? dateTime(status.linkedAt) : undefined}>
            {status.linkedAt ? `${relative(status.linkedAt)}${status.linkedBy ? ` da ${status.linkedBy}` : ''}` : '—'}
          </dd>
          <dt>Accesso rinnovato</dt>
          <dd title="Il server lo rinnova da solo ogni 12 ore, così Microsoft non lo fa scadere">{status.renewedAt ? relative(status.renewedAt) : '—'}</dd>
          <dt>Gruppo dei ruoli</dt>
          <dd className="mono">{status.group?.name ?? '—'}</dd>
        </dl>
        <div className="panel__actions">
          <a
            className={`btn ${status.upn ? '' : 'btn--primary'}`}
            href="/partner/collega"
            title="Si entra con l’account di servizio (password e verifica sul dispositivo aziendale): i token restano cifrati sul server, la tua sessione non cambia"
          >
            <LogIn size={14} /> {status.upn ? 'Ricollega' : 'Collega l’account'}
          </a>
          <a
            className="btn"
            href="/partner/consenso"
            title="Una volta sola: il permesso per leggere e creare le relazioni GDAP. Lo accetta un Amministratore globale del tenant CSP; si rifà se Accesso partner dice «manca il consenso partner»"
          >
            <ShieldCheck size={14} /> Consenso partner
          </a>
          {status.upn && (
            <button
              className={`btn ${confirm ? 'btn--danger' : 'btn--ghost'}`}
              onClick={async () => {
                if (!confirm) return setConfirm(true);
                const r = await disconnectPartner();
                setConfirm(false);
                if (r.ok) setStatus(r.data);
                toast(r.ok ? 'ok' : 'err', r.ok ? 'Account di servizio scollegato: i clienti GDAP vanno ricollegati' : r.error);
              }}
            >
              <Unlink size={14} /> {confirm ? 'Conferma: scollega' : 'Scollega'}
            </button>
          )}
        </div>
      </section>

      {status.upn && status.group ? (
        <GroupMembers status={status} group={status.group} tenantId={status.tenantId} />
      ) : (
        <section className="card panel">
          <span className="panel__tag">gruppo GDAP</span>
          <h2 className="section-title">Chi apre i portali dei clienti</h2>
          <p className="adm__lead">I membri del gruppo si leggono dopo aver collegato l’account di servizio.</p>
        </section>
      )}
    </div>
  );
}

/**
 * Chi sta nel gruppo GDAP: sono le persone che aprono i portali Microsoft dei clienti per conto loro (i link del
 * portale), entrando nel browser con quell'account. I membri si cambiano in Entra del tenant partner.
 */
function GroupMembers({ status, group, tenantId }: { status: PartnerStatus; group: { id: string; name: string }; tenantId: string }) {
  const [members, setMembers] = useState<GdapMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.partner.members().then((r) => (r.ok ? setMembers(r.data) : setError(r.error)));
  }, []);
  const service = status.upn?.toLowerCase();
  const people = members?.filter((m) => m.upn.toLowerCase() !== service && !memberProblem(m)).length ?? 0;
  const entra = `https://entra.microsoft.com/${tenantId}/#view/Microsoft_AAD_IAM/GroupDetailsMenuBlade/~/Members/groupId/${group.id}`;

  return (
    <section className="card panel">
      <div className="panel__head">
        <div>
          <span className="panel__tag mono">{group.name}</span>
          <h2 className="section-title">Chi apre i portali dei clienti</h2>
        </div>
        <a className="btn btn--sm" href={entra} target="_blank" rel="noopener noreferrer" title="Entra del tenant partner: si entra con un suo amministratore">
          <ArrowUpRight size={13} /> Membri in Entra
        </a>
      </div>
      <p className="adm__lead">
        I link ai portali Microsoft aprono il cliente con l’account con cui si è entrati <b>nel browser</b>: un utente del tenant partner che sta in questo gruppo (quello
        wintechsrl.it non basta). Ognuno indica il suo dalla chiave in basso a sinistra; chi non ce l’ha lavora dal portale.
      </p>
      {error && (
        <p className="admins__advice">
          <TriangleAlert size={13} /> {error}
        </p>
      )}
      {!members && !error && (
        <p className="muted">
          <LoaderCircle size={13} className="spin" /> Lettura del gruppo…
        </p>
      )}
      {members && (
        <ul className="adm__members">
          {members.map((m) => {
            const problem = memberProblem(m);
            const isService = m.upn.toLowerCase() === service;
            return (
              <li key={m.id}>
                <div className="adm__member">
                  <span className="who__name ellipsis">{m.name}</span>
                  <span className="who__sub mono ellipsis selectable">{m.upn || (m.group ? 'gruppo' : '')}</span>
                  {problem && <span className="who__sub txt-warn">{problem}</span>}
                  {m.portalUser && (
                    <span className="who__sub ellipsis" title="L’utente del portale che l’ha indicato come suo account partner">
                      nel portale: <span className="mono">{m.portalUser}</span>
                    </span>
                  )}
                </div>
                {isService ? (
                  <span className="tag">servizio</span>
                ) : problem ? (
                  <span className="tag tag--warn">non vale</span>
                ) : m.group ? (
                  <span className="tag">gruppo</span>
                ) : (
                  <span className="tag tag--accent">portali</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {members && !people && (
        <p className="admins__advice">
          <TriangleAlert size={13} /> Nel gruppo c’è solo l’account di servizio: nessuno può aprire i portali dei clienti dal browser.
        </p>
      )}
    </section>
  );
}

// ───────────── registro ─────────────

type Period = 'oggi' | '7' | '30' | 'tutto';
const PERIODS: [Period, string][] = [
  ['oggi', 'Oggi'],
  ['7', '7 giorni'],
  ['30', '30 giorni'],
  ['tutto', 'Tutto'],
];

function LogTab({ first }: { first: PortalLogEntry[] }) {
  const toast = useToast();
  const [entries, setEntries] = useState<PortalLogEntry[]>(first);
  const [more, setMore] = useState(first.length >= LOG_PAGE);
  const [loading, setLoading] = useState(false);
  const [period, setPeriod] = useState<Period>('tutto');
  const [who, setWho] = useState('');
  const [q, setQ] = useState('');

  const people = useMemo(() => [...new Set(entries.map((l) => l.who))].sort(), [entries]);
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const since = period === 'oggi' ? today.getTime() : period === 'tutto' ? 0 : Date.now() - Number(period) * 86_400_000;
    return entries.filter((l) => (!who || l.who === who) && Date.parse(l.at) >= since && (!n || `${l.action} ${l.detail} ${l.who}`.toLowerCase().includes(n)));
  }, [entries, period, who, q]);

  const loadMore = async () => {
    setLoading(true);
    const r = await portalUsers.log(entries.length);
    setLoading(false);
    if (!r.ok) return toast('err', r.error);
    setEntries([...entries, ...r.data]);
    setMore(r.data.length >= LOG_PAGE);
  };

  return (
    <>
      <div className="filters">
        <div className="segmented" role="group" aria-label="Periodo">
          {PERIODS.map(([p, label]) => (
            <button key={p} aria-pressed={period === p} onClick={() => setPeriod(p)}>
              {label}
            </button>
          ))}
        </div>
        <select className="input adm__who" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Utente">
          <option value="">Tutti gli utenti</option>
          {people.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <label className="search search--inline">
          <Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca azione o cliente" aria-label="Cerca nel registro" />
        </label>
        <span className="muted adm__count">{rows.length === entries.length ? `${entries.length} voci` : `${rows.length} su ${entries.length}`}</span>
      </div>

      <div className="ledger-wrap ledger-wrap--scroll">
        <table className="ledger ledger--fixed ledger--static adm__table adm__log">
          <colgroup>
            <col style={{ width: 168 }} />
            <col style={{ width: '24%' }} />
            <col style={{ width: '20%' }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Quando</th>
              <th>Chi</th>
              <th>Azione</th>
              <th>Dettaglio</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((l, i) => (
              <tr key={`${l.at}-${i}`}>
                <td className="mono cell-small nowrap" title={dateTime(l.at)}>
                  {dateTime(l.at)}
                </td>
                <td className="mono cell-small">
                  <div className="ellipsis" title={l.who}>
                    {l.who}
                  </div>
                </td>
                <td>
                  <div className="clamp2" title={l.action}>
                    {l.action}
                  </div>
                </td>
                <td className="mono cell-small adm__detail">
                  {l.detail ? (
                    <div className="clamp2" title={l.detail}>
                      {l.detail}
                    </div>
                  ) : (
                    <span className="placeholder-dash">—</span>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={4} className="muted">
                  {entries.length ? 'Nessuna voce corrisponde.' : 'Ancora nulla.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {more && (
        <div className="adm__more">
          <button className="btn" onClick={loadMore} disabled={loading}>
            {loading && <LoaderCircle size={14} className="spin" />} Carica voci più vecchie
          </button>
        </div>
      )}
    </>
  );
}
