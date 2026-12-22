import { useEffect, useState } from 'react';
import { ArrowUpRight, CircleCheck, Info, LoaderCircle, LogIn, TriangleAlert, UserPlus } from 'lucide-react';
import type { AdminAccess, Client, CreateAdminResult, InviteAdminResult, RawAdmin } from '@shared/types';
import { isAccount, validAlias, validEmail } from '@core/admins';
import { GDAP_NO_GLOBAL_ADMIN } from '@core/gdap';
import { isPortal, useCan } from '@/lib/portal';
import { api, isMock } from '@/lib/api';
import { relative } from '@/lib/format';
import { changeDone, useTenant } from '@/lib/tenant';
import { CopyButton, Modal } from '@/components/ui';
import { useToast } from '@/components/toasts';

/** L'ultimo indirizzo invitato: si ripropone per il cliente successivo. */
const EMAIL_KEY = 'g365.adminEmail';

const isGuest = (a: RawAdmin) => a.guest ?? /#EXT#/i.test(a.upn);

/** Pannello della Panoramica: chi è Amministratore globale, e l'invito di un nostro account. */
export function AdminsPanel({ client }: { client: Client }) {
  const { data, syncing } = useTenant();
  const d = data[client.id];
  const [open, setOpen] = useState(false);
  // un Amministratore globale nel tenant del cliente: nel portale solo gli amministratori
  const canAdd = useCan('admin');
  // portale, cliente GDAP: si entra un momento con un amministratore del cliente e si crea l'account interno
  const canBorrow = useCan('operator') && !!client.gdapId && (isPortal || isMock);
  const [signIn, setSignIn] = useState(false);
  const [access, setAccess] = useState<AdminAccess | null>(null);
  useEffect(() => {
    if (!canBorrow) return;
    let live = true;
    void api.clients.adminAccess(client.id).then((r) => live && r.ok && setAccess(r.data)); // al ritorno da Microsoft
    return () => {
      live = false;
      setAccess(null);
    };
  }, [canBorrow, client.id]);
  const me = localStorage.getItem(EMAIL_KEY) ?? '';
  const admins = d?.admins ?? null;
  const unconfirmed = new Set(d?.pending.filter((c) => c.action.kind === 'admin' && !c.late).map((c) => c.userId));
  const active = admins?.filter((a) => a.enabled) ?? [];
  const sorted = admins ? [...admins].sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.name || a.upn).localeCompare(b.name || b.upn, 'it')) : [];

  return (
    <section className="card panel">
      <div className="panel__head">
        <div>
          <span className="panel__tag">{d ? `tenant / ${relative(d.takenAt)}` : 'tenant / mai letto'}</span>
          <h2 className="section-title">Amministratori globali</h2>
        </div>
        {syncing[client.id] && <LoaderCircle size={15} className="spin muted" aria-label="Aggiornamento del tenant in corso" />}
      </div>

      {d === undefined && <p className="muted">Caricamento…</p>}
      {d === null && <p className="admins__empty">Aggiorna il tenant (scheda Tenant) per vedere chi è amministratore.</p>}
      {d && !admins && <p className="admins__empty">Non letti nell’ultimo aggiornamento del tenant: manca il permesso o Graph non ha risposto.</p>}
      {admins && !admins.length && <p className="admins__empty">Nessun Amministratore globale trovato.</p>}
      {admins && admins.length > 0 && (
        <ul className="admins">
          {sorted.map((a) => (
            <li key={a.id} className={a.enabled ? undefined : 'admins--off'}>
              <div className="admins__who">
                <span className="admins__name ellipsis" title={a.name || a.upn}>
                  {a.name || a.upn}
                </span>
                <span className="who__sub ellipsis selectable" title={a.upn}>
                  {a.upn}
                </span>
              </div>
              <div className="admins__tags">
                {client.upn && a.upn.toLowerCase() === client.upn.toLowerCase() && <span className="tag tag--accent">collegato</span>}
                {me && isAccount(a, me) && <span className="tag tag--accent">tu</span>}
                {unconfirmed.has(a.id) && (
                  <span className="tag tag--wait" title="Fatto. Microsoft non lo mostra ancora: di solito bastano pochi minuti, il controllo è automatico">
                    in conferma
                  </span>
                )}
                {isGuest(a) && <span className="tag">ospite</span>}
                {a.synced && <span className="tag">da AD</span>}
                {a.viaGroup && (
                  <span className="tag" title={`Ha il ruolo dal gruppo ${a.viaGroup}`}>
                    gruppo
                  </span>
                )}
                {!a.enabled && <span className="tag">disattivato</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {admins && (active.length < 2 || active.length > 4) && (
        <p className="admins__advice">
          <TriangleAlert size={13} /> {active.length < 2 ? `${active.length === 1 ? 'Uno solo attivo' : 'Nessuno attivo'}: ne servono almeno 2.` : `${active.length} attivi: Microsoft ne consiglia da 2 a 4.`}
        </p>
      )}

      {canBorrow ? (
        <div className="panel__actions">
          <button className="btn btn--sm" disabled={client.status !== 'collegato'} title={client.status !== 'collegato' ? 'Prima collega il cliente' : undefined} onClick={() => setSignIn(true)}>
            <UserPlus size={13} /> Aggiungi amministratore…
          </button>
        </div>
      ) : client.gdapId ? (
        <p className="muted admins__gdap">
          <Info size={13} /> {isPortal ? 'Un altro Amministratore globale lo aggiunge un operatore del portale.' : GDAP_NO_GLOBAL_ADMIN}
        </p>
      ) : (
        canAdd && (
          <div className="panel__actions">
            <button className="btn btn--sm" disabled={client.status !== 'collegato'} title={client.status !== 'collegato' ? 'Prima ricollega il cliente' : undefined} onClick={() => setOpen(true)}>
              <UserPlus size={13} /> Aggiungi amministratore…
            </button>
          </div>
        )
      )}
      {open && <InviteAdminDialog client={client} onClose={() => setOpen(false)} />}
      {signIn && (
        <SignInDialog
          client={client}
          onClose={() => setSignIn(false)}
          onDone={(a) => {
            setSignIn(false);
            setAccess(a);
          }}
        />
      )}
      {access && (
        <InviteAdminDialog
          client={client}
          access={access}
          onClose={() => {
            setAccess(null);
            void api.clients.adminAccessEnd(client.id);
          }}
        />
      )}
    </section>
  );
}

/** Cliente GDAP, primo passo: l'accesso Microsoft con un suo amministratore. Nel portale si lascia la pagina e si torna. */
function SignInDialog({ client, onClose, onDone }: { client: Client; onClose: () => void; onDone: (a: AdminAccess | null) => void }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setWorking(true);
    const r = await api.clients.adminLogin(client.id);
    if (!r.ok) {
      setWorking(false);
      return setError(r.error);
    }
    const a = await api.clients.adminAccess(client.id);
    onDone(a.ok ? a.data : null);
  };
  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            Annulla
          </button>
          <button className="btn btn--primary" autoFocus onClick={() => void go()} disabled={working}>
            {working ? <LoaderCircle size={14} className="spin" /> : <LogIn size={14} />} Entra con Microsoft
          </button>
        </>
      }
    >
      <h2 className="modal__title">Aggiungi amministratore</h2>
      <p className="modal__text">
        Con GDAP non si nominano Amministratori globali: serve l’accesso di uno che c’è già in <b>{client.tenantName ?? client.name}</b>.
      </p>
      <ol className="steps">
        <li>
          <b>Entra con un Amministratore globale del cliente</b>
          <p>Con la sua password e la sua 2FA, nella pagina di Microsoft.</p>
        </li>
        <li>
          <b>Crea l’account nuovo</b>
          <p>Torni qui e scegli il nome. La password la vedi una volta sola.</p>
        </li>
      </ol>
      <p className="field__hint" style={{ margin: '12px 0' }}>
        Il portale usa l’accesso solo per creare l’account: non lo salva e dopo 10 minuti lo dimentica. Il cliente resta collegato via GDAP.
      </p>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

type Kind = 'internal' | 'guest';

/** L'ultimo nome utente e nome visualizzato scelti per l'account interno: si ripropongono al cliente successivo. */
const ALIAS_KEY = 'g365.adminAlias';
const DISPLAY_KEY = 'g365.adminDisplayName';

/** `access`: accesso temporaneo con un amministratore del cliente (GDAP). Allora si crea solo l'account interno. */
function InviteAdminDialog({ client, access, onClose }: { client: Client; access?: AdminAccess; onClose: () => void }) {
  const toast = useToast();
  const domains = useTenant().data[client.id]?.tenant.domains.filter((d) => d.verified) ?? [];
  const initial = domains.find((d) => d.isInitial)?.name ?? client.tenantDomain ?? '';
  const [kind, setKind] = useState<Kind>('internal');
  // ospite
  const [email, setEmail] = useState(() => localStorage.getItem(EMAIL_KEY) ?? '');
  const [name, setName] = useState('');
  const [sendMail, setSendMail] = useState(false);
  // interno
  const [alias, setAlias] = useState(() => localStorage.getItem(ALIAS_KEY) ?? 'supporto.it');
  const [domain, setDomain] = useState(initial);
  const [display, setDisplay] = useState(() => localStorage.getItem(DISPLAY_KEY) ?? 'Supporto IT');

  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invited, setInvited] = useState<InviteAdminResult | null>(null);
  const [created, setCreated] = useState<CreateAdminResult | null>(null);
  const ok = kind === 'guest' ? validEmail(email) : validAlias(alias) && !!domain && !!display.trim();

  const submit = async () => {
    if (!ok || working) return;
    setWorking(true);
    setError(null);
    if (kind === 'guest') {
      const r = await api.clients.inviteAdmin(client.id, { email: email.trim(), displayName: name.trim() || undefined, sendMail });
      setWorking(false);
      if (!r.ok) return setError(r.error);
      localStorage.setItem(EMAIL_KEY, email.trim());
      setInvited(r.data);
      toast('ok', r.data.alreadyAdmin ? 'Era già Amministratore globale' : `${email.trim()} è Amministratore globale di ${client.name}`);
    } else {
      const r = await api.clients.createAdmin(client.id, { alias: alias.trim(), domain, displayName: display.trim() });
      setWorking(false);
      if (!r.ok) return setError(r.error);
      localStorage.setItem(ALIAS_KEY, alias.trim());
      localStorage.setItem(DISPLAY_KEY, display.trim());
      setCreated(r.data);
      toast('ok', `${r.data.upn} creato, Amministratore globale di ${client.name}`);
    }
    void changeDone(client.id); // nell'elenco compare subito
  };

  if (created) return <CreatedDialog result={created} borrowed={access?.upn} onClose={onClose} />;
  if (invited) return <InvitedDialog client={client} email={email.trim()} result={invited} onClose={onClose} />;

  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" autoFocus onClick={onClose}>
            Annulla
          </button>
          <button className="btn btn--warn" disabled={!ok || working} onClick={submit}>
            {working ? <LoaderCircle size={14} className="spin" /> : <UserPlus size={14} />} {kind === 'guest' ? 'Invita e nomina amministratore' : 'Crea e nomina amministratore'}
          </button>
        </>
      }
    >
      <h2 className="modal__title">Aggiungi amministratore</h2>
      <p className="modal__text">
        In <b>{client.tenantName ?? client.name}</b>, con il ruolo di <b>Amministratore globale</b>.
      </p>
      {access ? (
        <p className="admins__as">
          <CircleCheck size={13} className="ok" />
          <span>
            Con l’accesso di <span className="mono">{access.upn}</span>, valido fino alle {new Date(access.expiresAt).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
          </span>
        </p>
      ) : (
        <div className="segmented segmented--block" role="group" aria-label="Tipo di account" style={{ marginBottom: 12 }}>
          <button aria-pressed={kind === 'internal'} onClick={() => (setKind('internal'), setError(null))}>
            Account interno
          </button>
          <button aria-pressed={kind === 'guest'} onClick={() => (setKind('guest'), setError(null))}>
            Ospite (il tuo account)
          </button>
        </div>
      )}
      <p className="field__hint" style={{ margin: '0 0 14px' }}>
        {kind === 'internal'
          ? 'Un utente del tenant del cliente, senza licenza: funziona ovunque, Admin Center di Microsoft 365 compreso. La password la genera l’app e la vedi una volta sola.'
          : 'Il tuo account aziendale invitato come ospite: entri con la tua password e la tua MFA. Va bene per Entra e Azure; l’Admin Center di Microsoft 365 e le licenze con gli ospiti non funzionano.'}
      </p>
      <p className="act-warn">
        <TriangleAlert size={13} />
        <span>Amministratore globale vuol dire controllo completo del tenant: utenti, dati, sicurezza e fatturazione. Si toglie da Entra › Ruoli e amministratori.</span>
      </p>

      {kind === 'internal' ? (
        <>
          <div className="field">
            <span className="field__label">Nome utente</span>
            <div className="upn-input">
              <input className="input mono" value={alias} onChange={(e) => setAlias(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} spellCheck={false} aria-label="Nome utente" />
              <span className="upn-input__at">@</span>
              {domains.length ? (
                <select className="input mono" value={domain} onChange={(e) => setDomain(e.target.value)} aria-label="Dominio">
                  {domains.map((d) => (
                    <option key={d.name} value={d.name}>
                      {d.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input className="input mono" value={domain} onChange={(e) => setDomain(e.target.value.trim())} spellCheck={false} aria-label="Dominio" />
              )}
            </div>
            {alias && !validAlias(alias) && <span className="field__error">Solo lettere, cifre, punto, trattino e trattino basso.</span>}
            <span className="field__hint">Meglio il dominio .onmicrosoft.com: non dipende dal DNS del cliente e non riceve posta.</span>
          </div>
          <label className="field">
            <span className="field__label">Nome visualizzato</span>
            <input className="input" value={display} onChange={(e) => setDisplay(e.target.value)} maxLength={120} />
          </label>
        </>
      ) : (
        <>
          <label className="field">
            <span className="field__label">Email dell’account da invitare</span>
            <input className="input mono" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder="nome@tuaditta.it" spellCheck={false} />
          </label>
          <label className="field">
            <span className="field__label">Nome visualizzato (facoltativo)</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="es. Mario Rossi (supporto IT)" maxLength={120} />
          </label>
          <label className="field field--check">
            <input type="checkbox" checked={sendMail} onChange={(e) => setSendMail(e.target.checked)} />
            <span className="check-label">Manda anche l’email d’invito di Microsoft</span>
          </label>
          <span className="field__hint" style={{ marginTop: -8, marginBottom: 12 }}>
            Senza email l’invito si accetta al primo accesso, dal link che compare alla fine.
          </span>
        </>
      )}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

function CreatedDialog({ result, borrowed, onClose }: { result: CreateAdminResult; borrowed?: string; onClose: () => void }) {
  return (
    <Modal
      onClose={onClose}
      footer={
        <button className="btn btn--primary" autoFocus onClick={onClose}>
          Ho salvato la password
        </button>
      }
    >
      <h2 className="modal__title">Account creato</h2>
      <p className="modal__text">
        <CircleCheck size={14} className="ok" style={{ verticalAlign: -2 }} /> {result.alreadyAdmin ? 'Era già' : 'Ora è'} Amministratore globale.
      </p>
      <dl className="defs selectable">
        <dt>Account</dt>
        <dd>
          {/* a capo dopo la @, non a metà del dominio */}
          <span className="mono upn">
            {result.upn.split('@')[0]}@<wbr />
            {result.upn.split('@')[1]}
          </span>
          <CopyButton value={result.upn} label="Copia l’account" />
        </dd>
        <dt>Password</dt>
        <dd>
          <span className="mono secret">{result.password}</span>
          <CopyButton value={result.password} label="Copia la password" />
        </dd>
        <dt>Entra</dt>
        <dd>
          <a className="linkish" href="https://admin.microsoft.com" target="_blank" rel="noreferrer">
            Admin Center di Microsoft 365 <ArrowUpRight size={12} />
          </a>
        </dd>
      </dl>
      <p className="act-warn" style={{ marginTop: 14 }}>
        <TriangleAlert size={13} />
        <span>Salvala ora nel gestore delle password: l’app non la conserva e chiuso questo dialogo non si rivede.</span>
      </p>
      <p className="field__hint" style={{ marginBottom: 12 }}>
        Al primo accesso Microsoft chiede di registrare l’MFA. Usa una finestra privata o un altro profilo del browser, così non si mescola con il tuo account.
        {borrowed && (
          <>
            {' '}
            Nel browser può essere rimasto aperto <span className="mono">{borrowed}</span>: esci da quell’account su myaccount.microsoft.com.
          </>
        )}
      </p>
    </Modal>
  );
}

function InvitedDialog({ client, email, result, onClose }: { client: Client; email: string; result: InviteAdminResult; onClose: () => void }) {
  const portal = `https://portal.azure.com/${client.tenantDomain ?? client.tenantId ?? ''}`;
  return (
    <Modal
      onClose={onClose}
      footer={
        <button className="btn btn--primary" autoFocus onClick={onClose}>
          Fatto
        </button>
      }
    >
      <h2 className="modal__title">{result.alreadyAdmin ? 'Era già amministratore' : 'Amministratore aggiunto'}</h2>
      <p className="modal__text">
        <CircleCheck size={14} className="ok" style={{ verticalAlign: -2 }} /> <b>{email}</b> è ospite di {client.tenantName ?? client.name} con il ruolo di Amministratore globale.
      </p>
      <dl className="defs selectable">
        <dt>Account</dt>
        <dd className="mono">{result.upn ?? result.userId}</dd>
        <dt>Invito</dt>
        <dd>{result.status === 'Completed' ? 'già accettato' : 'da accettare al primo accesso'}</dd>
        {result.redeemUrl && (
          <>
            <dt>Accetta</dt>
            <dd>
              <a className="linkish" href={result.redeemUrl} target="_blank" rel="noreferrer">
                Apri l’invito nel browser <ArrowUpRight size={12} />
              </a>
              <CopyButton value={result.redeemUrl} label="Copia il link d’invito" />
            </dd>
          </>
        )}
        <dt>Entra</dt>
        <dd>
          <a className="linkish" href={portal} target="_blank" rel="noreferrer">
            Portale Azure del cliente <ArrowUpRight size={12} />
          </a>
        </dd>
      </dl>
      <p className="field__hint" style={{ marginBottom: 12 }}>
        Accedi con l’account della tua organizzazione, poi foto profilo › Cambia directory. Entra e Azure funzionano con l’ospite; l’Admin Center di Microsoft 365 no.
      </p>
    </Modal>
  );
}
