import { useState } from 'react';
import { ArrowUpRight, CircleCheck, LoaderCircle, TriangleAlert, UserPlus } from 'lucide-react';
import type { Client, InviteAdminResult, RawAdmin } from '@shared/types';
import { isAccount, validEmail } from '@core/admins';
import { api } from '@/lib/api';
import { relative } from '@/lib/format';
import { syncTenant, useTenant } from '@/lib/tenant';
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
  const me = localStorage.getItem(EMAIL_KEY) ?? '';
  const admins = d?.admins ?? null;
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

      <div className="panel__actions">
        <button className="btn btn--sm" disabled={client.status !== 'collegato'} title={client.status !== 'collegato' ? 'Prima ricollega il cliente' : undefined} onClick={() => setOpen(true)}>
          <UserPlus size={13} /> Aggiungi amministratore…
        </button>
      </div>
      {open && <InviteAdminDialog client={client} onClose={() => setOpen(false)} />}
    </section>
  );
}

function InviteAdminDialog({ client, onClose }: { client: Client; onClose: () => void }) {
  const toast = useToast();
  const [email, setEmail] = useState(() => localStorage.getItem(EMAIL_KEY) ?? '');
  const [name, setName] = useState('');
  const [sendMail, setSendMail] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<InviteAdminResult | null>(null);
  const ok = validEmail(email);

  const submit = async () => {
    if (!ok || working) return;
    setWorking(true);
    setError(null);
    const r = await api.clients.inviteAdmin(client.id, { email: email.trim(), displayName: name.trim() || undefined, sendMail });
    setWorking(false);
    if (!r.ok) return setError(r.error);
    localStorage.setItem(EMAIL_KEY, email.trim());
    setDone(r.data);
    toast('ok', r.data.alreadyAdmin ? 'Era già Amministratore globale' : `${email.trim()} è Amministratore globale di ${client.name}`);
    void syncTenant(client.id); // l'elenco del pannello si aggiorna da solo
  };

  if (done) {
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
        <h2 className="modal__title">{done.alreadyAdmin ? 'Era già amministratore' : 'Amministratore aggiunto'}</h2>
        <p className="modal__text">
          <CircleCheck size={14} className="ok" style={{ verticalAlign: -2 }} /> <b>{email.trim()}</b> è ospite di {client.tenantName ?? client.name} con il ruolo di Amministratore globale.
        </p>
        <dl className="defs selectable">
          <dt>Account</dt>
          <dd className="mono">{done.upn ?? done.userId}</dd>
          <dt>Invito</dt>
          <dd>{done.status === 'Completed' ? 'già accettato' : 'da accettare al primo accesso'}</dd>
          {done.redeemUrl && (
            <>
              <dt>Accetta</dt>
              <dd>
                <a className="linkish" href={done.redeemUrl} target="_blank" rel="noreferrer">
                  Apri l’invito nel browser <ArrowUpRight size={12} />
                </a>
                <CopyButton value={done.redeemUrl} label="Copia il link d’invito" />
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
          Accedi con l’account della tua organizzazione, nel browser dove sei collegato con quello. Entra e il portale Azure funzionano con l’ospite; l’interfaccia di amministrazione di
          Microsoft 365 non sempre funziona del tutto con gli ospiti.
        </p>
      </Modal>
    );
  }

  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" autoFocus onClick={onClose}>
            Annulla
          </button>
          <button className="btn btn--warn" disabled={!ok || working} onClick={submit}>
            {working ? <LoaderCircle size={14} className="spin" /> : <UserPlus size={14} />} Invita e nomina amministratore
          </button>
        </>
      }
    >
      <h2 className="modal__title">Aggiungi amministratore</h2>
      <p className="modal__text">
        L’account viene invitato in <b>{client.tenantName ?? client.name}</b> come ospite e riceve il ruolo di <b>Amministratore globale</b>. Entri con le credenziali e l’MFA della tua
        organizzazione: nessuna password in più da custodire, nessuna licenza.
      </p>
      <p className="act-warn">
        <TriangleAlert size={13} />
        <span>Amministratore globale vuol dire controllo completo del tenant: utenti, dati, sicurezza e fatturazione. Si toglie da Entra › Ruoli e amministratori.</span>
      </p>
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
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
