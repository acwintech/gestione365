// «Accettato con nota»: la stessa azione per le segnalazioni delle caselle, delle licenze e per i controlli del tenant.
import { useState } from 'react';
import type { Accepted } from '@shared/types';
import { NOTE_MAX } from '@core/accept';
import { api } from '@/lib/api';
import { onDay } from '@/lib/format';
import { useCan } from '@/lib/portal';
import { reloadClient } from '@/lib/tenant';
import { Modal } from './ui';
import { useToast } from './toasts';

interface Props {
  clientId: string;
  /** Una segnalazione (Issue) o un controllo del tenant (Check). */
  item: { key: string; fp: string; accepted?: Accepted };
  /** Che cosa si sta accettando: compare nel dialogo. */
  what: string;
}

/** Quante segnalazioni sono accettate con nota: si accoda alla riga «Aggiornato…» delle tre viste. */
export function AcceptedCount({ n }: { n: number }) {
  if (!n) return null;
  return <> · {n === 1 ? '1 segnalazione accettata' : `${n} segnalazioni accettate`} con nota</>;
}

/** Su una segnalazione aperta «Accetta…» (chiede la nota); su una accettata la nota, la data e «Riapri». */
export function Accept({ clientId, item, what }: Props) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // nel portale accettare è degli operatori: chi è in sola lettura vede la nota, non i tasti
  const canWork = useCan('operator');

  if (!item.accepted)
    return !canWork ? null : (
      <>
        <button className="accept__btn" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
          Accetta…
        </button>
        {open && <AcceptDialog clientId={clientId} item={item} what={what} onClose={() => setOpen(false)} />}
      </>
    );

  const reopen = async () => {
    setBusy(true);
    const r = await api.issues.unaccept(clientId, item.key);
    if (r.ok) {
      await reloadClient(clientId);
      toast('ok', 'Segnalazione riaperta');
    } else toast('err', r.error);
    setBusy(false);
  };
  return (
    <span className="accept">
      Accettato {onDay('il', item.accepted.at)} — {item.accepted.note}
      {canWork && (
        <button className="accept__btn" onClick={reopen} disabled={busy}>
          Riapri
        </button>
      )}
    </span>
  );
}

function AcceptDialog({ clientId, item, what, onClose }: Props & { onClose: () => void }) {
  const toast = useToast();
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = note.trim();

  const submit = async () => {
    if (!text || saving) return;
    setSaving(true);
    const r = await api.issues.accept(clientId, item.key, item.fp, text);
    if (!r.ok) {
      setError(r.error);
      setSaving(false);
      return;
    }
    await reloadClient(clientId);
    toast('ok', 'Segnalazione accettata');
    onClose();
  };

  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            Annulla
          </button>
          <button className="btn btn--primary" onClick={submit} disabled={!text || saving}>
            Accetta <span className="kbd">⌘↵</span>
          </button>
        </>
      }
    >
      <h2 className="modal__title">Accetta con nota</h2>
      <p className="modal__text">{what}</p>
      <label className="field">
        <span className="field__label accept__label">
          Nota
          <span aria-hidden>
            {note.length}/{NOTE_MAX}
          </span>
        </span>
        <textarea
          className="input input--area"
          autoFocus
          rows={3}
          maxLength={NOTE_MAX}
          value={note}
          aria-label={`Nota, obbligatoria, al massimo ${NOTE_MAX} caratteri`}
          placeholder="Perché va bene così: chi l’ha deciso, fino a quando"
          onChange={(e) => (setNote(e.target.value), setError(null))}
          onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && submit()}
        />
        <span className="field__hint">Resta in elenco ma non conta più negli stati né nel semaforo. Se ciò che è segnalato cambia, torna aperta da sola.</span>
        {error && <div className="field__error">{error}</div>}
      </label>
    </Modal>
  );
}
