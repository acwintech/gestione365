// Solo nel portale: l'account del tenant partner di chi è entrato. Con quello, nel browser, si aprono i portali
// Microsoft dei clienti GDAP; senza, i link a quei portali restano spenti e si lavora dal portale.
import { useEffect, useState } from 'react';
import { CircleCheck, KeyRound, LoaderCircle, TriangleAlert } from 'lucide-react';
import { loadMyAccount, saveMyAccount, showMyAccount, usePartner } from '@/lib/partner';
import { isPortal } from '@/lib/portal';
import { Modal } from './ui';
import { useToast } from './toasts';

/** Icona con la chiave nel riquadro utente: ambra finché l'account non c'è o non vale. */
export function MyPartnerButton() {
  const { mine, mineOpen } = usePartner();
  useEffect(() => {
    if (mine === undefined) void loadMyAccount();
  }, [mine]);
  const ok = !!mine?.ok;
  return (
    <>
      <button
        className={`btn btn--ghost btn--icon my-partner${ok ? '' : ' my-partner--missing'}`}
        onClick={() => showMyAccount()}
        title={ok ? `Account partner: ${mine!.upn} · portali dei clienti abilitati` : 'Indica il tuo account partner per aprire i portali Microsoft dei clienti'}
        aria-label="Il tuo account partner"
      >
        <KeyRound size={16} />
      </button>
      {mineOpen && <MyPartnerDialog onClose={() => showMyAccount(false)} />}
    </>
  );
}

/** Avviso nelle pagine dei clienti GDAP: senza un account partner valido i portali Microsoft non si aprono. */
export function MyPartnerNotice() {
  const { mine } = usePartner();
  useEffect(() => {
    if (isPortal && mine === undefined) void loadMyAccount();
  }, [mine]);
  if (!isPortal || mine === undefined || mine.ok) return null;
  return (
    <div className="alert my-partner__notice" role="status">
      <KeyRound size={18} />
      <div>
        <b>{mine.upn ? 'Il tuo account partner non vale per i portali' : 'Indica il tuo account partner per abilitare i link ai portali'}</b>
        {mine.upn
          ? `${mine.upn}: ${mine.problem ?? 'non verificato'}.`
          : 'I portali Microsoft di questo cliente (Entra, Exchange, Defender…) si aprono con il tuo account del tenant partner che sta nel gruppo GDAP. Senza, lavori dal portale e i link restano spenti.'}
      </div>
      <button className="btn btn--primary" onClick={() => showMyAccount()}>
        <KeyRound size={14} /> {mine.upn ? 'Cambia account' : 'Indica account partner'}
      </button>
    </div>
  );
}

function MyPartnerDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const { mine, status } = usePartner();
  const [upn, setUpn] = useState(mine?.upn ?? '');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (value: string | null) => {
    // gli errori di battitura e l'account di servizio si fermano qui, prima del server
    if (value && !/^[^@\s]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value)) return setError('Scrivi l’account per intero, es. nome@wintechonlineit.onmicrosoft.com');
    if (value && status?.upn && value.toLowerCase() === status.upn.toLowerCase()) return setError('Questo è l’account di servizio del portale: serve il tuo account personale');
    setWorking(true);
    setError(null);
    const r = await saveMyAccount(value);
    setWorking(false);
    if (!r.ok) return setError(r.error);
    if (!value) return toast('ok', 'Account partner tolto: i link ai portali dei clienti GDAP sono spenti');
    toast(r.data.ok ? 'ok' : 'err', r.data.ok ? 'Account partner verificato: portali dei clienti abilitati' : `Salvato, ma non vale ancora: ${r.data.problem}`);
  };

  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          {mine?.upn && (
            <button className="btn btn--ghost" style={{ marginRight: 'auto' }} disabled={working} onClick={() => (setUpn(''), save(null))}>
              Togli
            </button>
          )}
          <button className="btn btn--ghost" onClick={onClose}>
            Chiudi
          </button>
          <button className="btn btn--primary" disabled={working || !upn.trim() || upn.trim().toLowerCase() === mine?.upn} onClick={() => save(upn.trim())}>
            {working ? <LoaderCircle size={14} className="spin" /> : <KeyRound size={14} />} Verifica e salva
          </button>
        </>
      }
    >
      <h2 className="modal__title">Il tuo account partner</h2>
      <p className="modal__text">
        I link ai portali Microsoft dei clienti GDAP (Entra, Exchange, Defender…) aprono il cliente con l’account con cui sei entrato in Microsoft <b>nel browser</b>. Deve
        essere un tuo utente del tenant partner (…@wintechonlineit.onmicrosoft.com) che sta nel gruppo GDAP: l’account wintechsrl.it non basta.
      </p>
      <label className="field">
        <span className="field__label">Account del tenant partner</span>
        <input
          className="input mono"
          value={upn}
          onChange={(e) => setUpn(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && upn.trim() && save(upn.trim())}
          placeholder="nome@wintechonlineit.onmicrosoft.com"
          spellCheck={false}
          autoFocus
        />
      </label>
      {mine?.upn &&
        (mine.ok ? (
          <p className="my-partner__state ok">
            <CircleCheck size={14} /> {mine.upn} sta nel gruppo GDAP: i portali dei clienti si aprono. Nel browser entra con questo account.
          </p>
        ) : (
          <p className="my-partner__state txt-warn">
            <TriangleAlert size={14} /> {mine.upn}: {mine.problem}
          </p>
        ))}
      <p className="field__hint">Non hai un account partner? Lavori dal portale come sempre; per averlo chiedi a un amministratore.</p>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
