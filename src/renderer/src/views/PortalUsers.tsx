import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Link2, LogIn, ShieldCheck, TriangleAlert, Unlink, UserMinus } from 'lucide-react';
import type { GdapMember, PartnerStatus } from '@shared/types';
import { memberProblem } from '@core/gdap';
import { Modal } from '@/components/ui';
import { useToast } from '@/components/toasts';
import { api } from '@/lib/api';
import { dateTime, relative } from '@/lib/format';
import { disconnectPartner } from '@/lib/partner';
import { PORTAL_ROLES, portalUsers, ROLE_HINT, ROLE_LABEL, type PortalRole, type UsersView } from '@/lib/portal';

type Tab = 'utenti' | 'partner' | 'registro';
const TABS: [Tab, string][] = [
  ['utenti', 'Utenti e ruoli'],
  ['partner', 'Account partner'],
  ['registro', 'Registro'],
];

/**
 * Solo nel portale web, solo per gli amministratori: il pannello amministrativo. Chi può entrare e con che ruolo,
 * l'account di servizio del tenant CSP (GDAP) con cui il portale lavora sui clienti, il registro di chi ha fatto cosa.
 */
export function PortalUsersDialog({ me, onClose }: { me: string; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>('utenti');
  const [view, setView] = useState<UsersView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void portalUsers.list().then((r) => (r.ok ? setView(r.data) : setError(r.error)));
  }, []);

  return (
    <Modal
      className="modal--wide pa"
      onClose={onClose}
      footer={
        <button className="btn" onClick={onClose}>
          Chiudi
        </button>
      }
    >
      <h2 className="modal__title">Pannello amministrativo</h2>
      <div className="tabs pa__tabs" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" className="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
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
      {tab === 'registro' && (view ? <LogTab view={view} /> : !error && <p className="muted">Caricamento…</p>)}
    </Modal>
  );
}

function RoleSelect({ value, onChange, disabled, label }: { value: PortalRole; onChange: (r: PortalRole) => void; disabled?: boolean; label: string }) {
  return (
    <select className="input pa__role" value={value} onChange={(e) => onChange(e.target.value as PortalRole)} disabled={disabled} aria-label={label} title={ROLE_HINT[value]}>
      {PORTAL_ROLES.map((r) => (
        <option key={r} value={r}>
          {ROLE_LABEL[r]}
        </option>
      ))}
    </select>
  );
}

function UsersTab({ me, view, onView }: { me: string; view: UsersView; onView: (v: UsersView) => void }) {
  const toast = useToast();
  const [upn, setUpn] = useState('');
  const [role, setRole] = useState<PortalRole>('operator');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);

  // «Togli» chiede conferma con un secondo clic; dopo qualche secondo torna com'era
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(null), 4000);
    return () => clearTimeout(t);
  }, [confirm]);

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
      <p className="modal__text">
        Per entrare servono due cose: essere <strong>assegnati in Entra</strong> (Applicazioni aziendali → Gestione 365 → Utenti e gruppi) ed essere{' '}
        <strong>in questo elenco</strong>. Il ruolo dice cosa si può fare; chi viene tolto perde l’accesso subito.
      </p>

      <label className="field">
        <span className="field__label">Aggiungi un utente</span>
        <div className="pu-add">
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
          />
          <RoleSelect value={role} onChange={setRole} label="Ruolo del nuovo utente" />
          <button className="btn btn--primary" onClick={add} disabled={!upn.trim() || busy}>
            Aggiungi
          </button>
        </div>
        <span className="field__hint">
          {ROLE_LABEL[role]}: {ROLE_HINT[role]}.
        </span>
      </label>

      <span className="field__label">Possono entrare · {view.admins.length + view.operators.length}</span>
      <ul className="admins pu-list">
        {view.admins.map((a) => (
          <li key={a}>
            <div className="admins__who">
              <span className="admins__name ellipsis selectable">{a}</span>
              <span className="who__sub">dal file di configurazione · non si toglie da qui</span>
            </div>
            <div className="admins__tags">
              {a === me.toLowerCase() && <span className="tag tag--accent">tu</span>}
              <span className="tag">amministratore</span>
            </div>
          </li>
        ))}
        {view.operators.map((o) => (
          <li key={o.upn}>
            <div className="admins__who">
              <span className="admins__name ellipsis selectable">{o.upn}</span>
              <span className="who__sub ellipsis" title={`Aggiunto da ${o.addedBy} il ${dateTime(o.addedAt)}`}>
                {o.lastLogin ? `ultimo accesso ${relative(o.lastLogin)}` : 'mai entrato'} · aggiunto da {o.addedBy}
              </span>
            </div>
            <div className="admins__tags">
              {o.upn === me.toLowerCase() && <span className="tag tag--accent">tu</span>}
              <RoleSelect value={o.role} onChange={(r) => void change(o.upn, r)} disabled={busy} label={`Ruolo di ${o.upn}`} />
              <button
                className={`btn btn--sm ${confirm === o.upn ? 'btn--danger' : 'btn--ghost'} pu-remove`}
                onClick={() => remove(o.upn)}
                disabled={busy}
                aria-label={confirm === o.upn ? `Conferma: togli l’accesso a ${o.upn}` : `Togli l’accesso a ${o.upn}`}
              >
                <UserMinus size={14} /> {confirm === o.upn ? 'Conferma' : 'Togli'}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function PartnerTab() {
  const toast = useToast();
  const [status, setStatus] = useState<PartnerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    void api.partner.status().then((r) => (r.ok ? setStatus(r.data) : setError(r.error)));
  }, []);

  if (error) return <p className="admins__advice"><TriangleAlert size={13} /> {error}</p>;
  if (!status) return <p className="muted">Caricamento…</p>;
  const configured = !!status.tenantId;

  return (
    <>
      <p className="modal__text">
        Con GDAP il portale lavora sui clienti con un <strong>account di servizio</strong> del tenant CSP, uguale per tutti gli utenti: chi ha fatto cosa lo dice il registro
        del portale. L’account deve stare nel gruppo <span className="mono">GDAP-Gestione365</span> ed essere Agente amministratore in Partner Center.
      </p>

      {!configured ? (
        <p className="admins__advice">
          <TriangleAlert size={13} /> {status.error ?? 'Accesso partner non configurato sul server'}
        </p>
      ) : (
        <>
          <ol className="steps pa__steps">
            <li>
              <b>Account di servizio</b>
              <p>
                {status.upn ? (
                  <>
                    <span className="mono">{status.upn}</span>
                    {status.linkedAt && ` · collegato ${relative(status.linkedAt)}${status.linkedBy ? ` da ${status.linkedBy}` : ''}`}
                    {status.renewedAt && ` · accesso rinnovato ${relative(status.renewedAt)}`}
                    {status.relink && (
                      <span className="txt-crit" style={{ display: 'block', marginTop: 6 }}>
                        <TriangleAlert size={13} style={{ verticalAlign: -2 }} /> {status.relink}: «Ricollega» qui sotto.
                      </span>
                    )}
                  </>
                ) : (
                  'Non collegato. Si entra con l’account di servizio (password e verifica in due passaggi sul dispositivo aziendale): i suoi token restano cifrati sul server, la tua sessione non cambia.'
                )}
              </p>
            </li>
            <li>
              <b>Consenso partner</b>
              <p>
                Una volta sola: il permesso per leggere e creare le relazioni GDAP nel tenant CSP. Lo accetta un Amministratore globale del tenant CSP. Se la pagina Accesso
                partner dice «manca il consenso partner», si rifà da qui.
              </p>
            </li>
          </ol>
          <div className="panel__actions">
            <a className={`btn ${status.upn ? '' : 'btn--primary'}`} href="/partner/collega">
              <LogIn size={14} /> {status.upn ? 'Ricollega' : 'Collega l’account di servizio'}
            </a>
            <a className="btn" href="/partner/consenso">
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
          {status.group && (
            <p className="muted" style={{ fontSize: 12.5, marginTop: 14 }}>
              <Link2 size={12} /> Ruoli delle relazioni al gruppo <b>{status.group.name}</b>
            </p>
          )}
          {status.upn && status.group && status.tenantId && <GroupMembers status={status} group={status.group} tenantId={status.tenantId} />}
        </>
      )}
    </>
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
    <section className="pa__members">
      <h3 className="pu-log-label">Chi apre i portali dei clienti</h3>
      <p className="modal__text" style={{ fontSize: 13 }}>
        I link ai portali Microsoft (Entra, Exchange, Defender…) aprono il cliente con l’account con cui sei entrato <b>nel browser</b>: deve essere un utente del tenant
        partner che sta in <span className="mono">{group.name}</span>. L’account wintechsrl.it non basta. Ognuno indica il suo dall’icona con la chiave in basso a
        sinistra; chi non ce l’ha lavora dal portale.
      </p>
      {error && (
        <p className="admins__advice">
          <TriangleAlert size={13} /> {error}
        </p>
      )}
      {!members && !error && <p className="muted">Caricamento…</p>}
      {members && (
        <ul className="admins pu-list">
          {members.map((m) => {
            const problem = memberProblem(m);
            return (
              <li key={m.id}>
                <div className="admins__who">
                  <span className="admins__name ellipsis selectable">{m.name}</span>
                  <span className="who__sub ellipsis selectable">{m.upn || (m.group ? 'gruppo' : '')}</span>
                  {problem && <span className="who__sub txt-warn">{problem}</span>}
                </div>
                <div className="admins__tags">
                  {m.upn.toLowerCase() === service && <span className="tag">account di servizio</span>}
                  {m.portalUser && (
                    <span className="tag" title="L’utente del portale che l’ha indicato come suo account partner">
                      {m.portalUser}
                    </span>
                  )}
                  {m.group && <span className="tag">gruppo</span>}
                  {problem ? <span className="tag tag--warn">non vale</span> : m.upn.toLowerCase() !== service && <span className="tag tag--accent">portali</span>}
                </div>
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
      <div className="panel__actions">
        <a className="btn" href={entra} target="_blank" rel="noopener noreferrer" title="Entra del tenant partner: si entra con un account amministratore di wintechonlineit">
          <ArrowUpRight size={14} /> Gestisci i membri in Entra
        </a>
      </div>
    </section>
  );
}

function LogTab({ view }: { view: UsersView }) {
  const [q, setQ] = useState('');
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? view.log.filter((l) => `${l.who} ${l.action} ${l.detail}`.toLowerCase().includes(s)) : view.log;
  }, [q, view.log]);
  return (
    <>
      <p className="modal__text">Chi ha fatto cosa nel portale: accessi, aggiornamenti, clienti, relazioni GDAP, consensi, utenti e ruoli. Le ultime {view.log.length} voci.</p>
      <input className="input pa__filter" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filtra per utente, azione o cliente" aria-label="Filtra il registro" />
      {rows.length ? (
        <ul className="pu-log pa__log">
          {rows.map((l, i) => (
            <li key={i}>
              <span className="pu-log__when mono">{dateTime(l.at)}</span>
              <span className="pu-log__what">
                <span className="mono">{l.who}</span> · {l.action}
                {l.detail && (
                  <>
                    {' '}
                    <span className="mono muted">{l.detail}</span>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{q ? 'Nessuna voce corrisponde.' : 'Ancora nulla.'}</p>
      )}
    </>
  );
}
