import { useEffect, useState } from 'react';
import { TriangleAlert, UserMinus } from 'lucide-react';
import { Modal } from '@/components/ui';
import { useToast } from '@/components/toasts';
import { dateTime, relative } from '@/lib/format';
import { portalUsers, type UsersView } from '@/lib/portal';

/**
 * Solo nel portale web, solo per gli amministratori: chi può entrare.
 * Amministratori fissi (file di configurazione), operatori aggiunti e tolti da qui.
 */
export function PortalUsersDialog({ me, onClose }: { me: string; onClose: () => void }) {
  const toast = useToast();
  const [view, setView] = useState<UsersView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [upn, setUpn] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);

  useEffect(() => {
    void portalUsers.list().then((r) => (r.ok ? setView(r.data) : setError(r.error)));
  }, []);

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
    const r = await portalUsers.add(v);
    setBusy(false);
    if (!r.ok) return toast('err', r.error);
    setView(r.data);
    setUpn('');
    toast('ok', `${v.toLowerCase()} aggiunto. Se non l’hai già fatto, assegnalo anche in Entra.`);
  };

  const remove = async (u: string) => {
    if (confirm !== u) return setConfirm(u);
    setConfirm(null);
    setBusy(true);
    const r = await portalUsers.remove(u);
    setBusy(false);
    if (!r.ok) return toast('err', r.error);
    setView(r.data);
    toast('ok', `${u} non ha più accesso al portale.`);
  };

  return (
    <Modal
      className="modal--wide"
      onClose={onClose}
      footer={
        <button className="btn" onClick={onClose}>
          Chiudi
        </button>
      }
    >
      <h2 className="modal__title">Utenti ammessi</h2>
      <p className="modal__text">
        Per entrare servono due cose: essere <strong>assegnati in Entra</strong> (Applicazioni aziendali → Gestione 365 → Utenti e gruppi) ed essere{' '}
        <strong>in questo elenco</strong>. Chi viene tolto da qui perde l’accesso subito.
      </p>

      <label className="field">
        <span className="field__label">Aggiungi un operatore</span>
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
            disabled={!view}
          />
          <button className="btn btn--primary" onClick={add} disabled={!upn.trim() || busy || !view}>
            Aggiungi
          </button>
        </div>
      </label>

      {error && (
        <p className="admins__advice">
          <TriangleAlert size={13} /> {error}
        </p>
      )}
      {!view && !error && <p className="muted">Caricamento…</p>}

      {view && (
        <>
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
                  <span className="tag">operatore</span>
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

          <span className="field__label pu-log-label">Ultime operazioni</span>
          {view.log.length ? (
            <ul className="pu-log">
              {view.log.map((l, i) => (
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
            <p className="muted">Ancora nulla.</p>
          )}
        </>
      )}
    </Modal>
  );
}
