import { useMemo, useState } from 'react';
import { KeyRound, LoaderCircle, UserMinus } from 'lucide-react';
import type { Client, Person, TenantData } from '@shared/types';
import { api } from '@/lib/api';
import { syncTenant } from '@/lib/tenant';
import { Modal } from '@/components/ui';
import { useToast } from '@/components/toasts';
import { useCan } from '@/lib/portal';
import { RemoveUserDialog } from './UserDialogs';

/**
 * Licenze di un utente: si spuntano quelle da avere, l'app calcola cosa aggiungere e cosa togliere.
 * `userId` null: l'utente si sceglie qui (anche tra chi non ha licenze).
 */
export function LicenseDialog({ client, data, userId, onClose }: { client: Client; data: TenantData; userId: string | null; onClose: () => void }) {
  const toast = useToast();
  const people = useMemo(() => (data.people ?? []).filter((p) => !p.guest).sort((a, b) => a.name.localeCompare(b.name, 'it')), [data.people]);
  const [pickedUpn, setPickedUpn] = useState('');
  const person: Person | undefined = userId ? data.people?.find((p) => p.id === userId) : people.find((p) => p.upn.toLowerCase() === pickedUpn.trim().toLowerCase());
  const skus = useMemo(() => [...data.licenses.skus].sort((a, b) => Number(a.free) - Number(b.free) || a.name.localeCompare(b.name, 'it')), [data.licenses.skus]);
  // spunte: partono da quelle che l'utente ha; si azzerano cambiando utente
  const [checked, setChecked] = useState<{ for: string; ids: Set<string> } | null>(null);
  const has = new Set(person?.licenses ?? []);
  const ids = checked && checked.for === person?.id ? checked.ids : has;
  const add = [...ids].filter((x) => !has.has(x));
  const remove = [...has].filter((x) => !ids.has(x));
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // utente che se ne va: dall'utente della riga; nel portale solo gli amministratori
  const [removing, setRemoving] = useState(false);
  const canRemove = useCan('admin') && !!userId && !!person && !person.guest;

  const toggle = (skuId: string) => {
    if (!person) return;
    const next = new Set(ids);
    if (next.has(skuId)) next.delete(skuId);
    else next.add(skuId);
    setChecked({ for: person.id, ids: next });
  };
  const nameOf = (skuId: string) => skus.find((k) => k.skuId === skuId)?.name ?? skuId;

  const apply = async () => {
    if (!person || working || (!add.length && !remove.length)) return;
    setWorking(true);
    setError(null);
    const names = Object.fromEntries([...add, ...remove].map((x) => [x, nameOf(x)]));
    const r = await api.tenant.setLicenses(client.id, { userId: person.id, upn: person.upn, add, remove, names });
    setWorking(false);
    if (!r.ok) return setError(r.error);
    toast('ok', `Licenze di ${person.name} aggiornate: rileggo il tenant`);
    void syncTenant(client.id);
    onClose();
  };

  if (removing && person) return <RemoveUserDialog client={client} person={person} onClose={onClose} />;

  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          {canRemove && (
            <button className="btn btn--ghost txt-crit" style={{ marginRight: 'auto' }} onClick={() => setRemoving(true)} title="Casella condivisa o cancellazione dell’utente">
              <UserMinus size={14} /> Rimuovi utente…
            </button>
          )}
          <button className="btn btn--ghost" autoFocus onClick={onClose}>
            Annulla
          </button>
          <button className={`btn ${remove.length ? 'btn--warn' : 'btn--primary'}`} disabled={!person || working || (!add.length && !remove.length)} onClick={apply}>
            {working ? <LoaderCircle size={14} className="spin" /> : <KeyRound size={14} />} Applica
          </button>
        </>
      }
    >
      <h2 className="modal__title">{person && userId ? `Licenze di ${person.name}` : 'Assegna licenze'}</h2>
      {userId && person && <p className="modal__text mono">{person.upn}</p>}

      {!userId && (
        <label className="field">
          <span className="field__label">Utente</span>
          <input className="input mono" list={`lic-people-${client.id}`} value={pickedUpn} onChange={(e) => setPickedUpn(e.target.value)} placeholder="nome@dominio.it" spellCheck={false} autoFocus />
          <datalist id={`lic-people-${client.id}`}>
            {people.map((p) => (
              <option key={p.id} value={p.upn}>
                {p.name}
                {p.licenses.length ? '' : ' · senza licenza'}
                {p.enabled ? '' : ' · disattivato'}
              </option>
            ))}
          </datalist>
          {pickedUpn.trim() && !person && <span className="field__hint">Scegli un utente dall’elenco.</span>}
          {person && (
            <span className="field__hint">
              {person.name}
              {person.enabled ? '' : ' · account disattivato'}
            </span>
          )}
        </label>
      )}

      <div className="lic-pick" aria-disabled={!person}>
        {skus.map((k) => {
          const on = ids.has(k.skuId);
          const group = person?.byGroup.includes(k.skuId) ?? false;
          // una licenza in più serve solo per chi non l'ha già
          const full = !has.has(k.skuId) && k.available <= 0;
          const disabled = !person || group || (full && !on);
          return (
            <label key={k.skuId} className={`lic-pick__row${disabled ? ' lic-pick__row--off' : ''}`} title={group ? 'Assegnata da un gruppo: si toglie dal gruppo' : full && !on ? 'Nessuna licenza libera' : undefined}>
              <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggle(k.skuId)} />
              <span className="lic-pick__name">
                {k.name}
                {k.free && <span className="tag">gratuita</span>}
                {group && <span className="tag">dal gruppo</span>}
              </span>
              <span className={`lic-pick__free mono${k.available <= 0 ? ' txt-warn' : ''}`}>{k.free ? '' : `${k.available} ${k.available === 1 ? 'libera' : 'libere'}`}</span>
            </label>
          );
        })}
      </div>

      {(add.length > 0 || remove.length > 0) && (
        <p className="lic-pick__diff">
          {add.length > 0 && (
            <span>
              <b>Aggiunge</b> {add.map(nameOf).join(', ')}
            </span>
          )}
          {remove.length > 0 && (
            <span className="txt-warn">
              <b>Toglie</b> {remove.map(nameOf).join(', ')}
            </span>
          )}
        </p>
      )}
      {remove.length > 0 && <p className="field__hint">Se togli la licenza che dà la casella di posta, la casella resta recuperabile per 30 giorni, poi Microsoft la cancella.</p>}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
