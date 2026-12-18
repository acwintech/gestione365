// Caselle degli utenti di un cliente: casella nuova con le licenze, utente che se ne va (casella condivisa o
// cancellazione). Le stesse finestre nell'app Mac e nel portale; nel portale togliere un utente è degli amministratori.
import { useEffect, useMemo, useState } from 'react';
import { CircleCheck, LoaderCircle, TriangleAlert, UserMinus, UserPlus } from 'lucide-react';
import type { Client, CreateUserResult, Person, TenantData } from '@shared/types';
import { aliasFrom, SHARED_FREE_LIMIT_BYTES, validAlias } from '@core/admins';
import { api } from '@/lib/api';
import { loadTenant, syncTenant, useTenant } from '@/lib/tenant';
import { useCan } from '@/lib/portal';
import { useMailboxes } from '@/lib/mailboxes';
import { CopyButton, Modal } from '@/components/ui';
import { useToast } from '@/components/toasts';

/** Casella nuova: nome, indirizzo, licenze libere da spuntare. La password la genera l'app e si vede una volta. */
export function NewUserDialog({ client, data, onClose }: { client: Client; data: TenantData; onClose: () => void }) {
  const toast = useToast();
  const domains = data.tenant.domains.filter((d) => d.verified);
  // la posta arriva sul dominio del cliente, non su quello .onmicrosoft.com: quello è il predefinito
  const [domain, setDomain] = useState(domains.find((d) => d.isDefault)?.name ?? domains.find((d) => !d.isInitial)?.name ?? domains[0]?.name ?? client.tenantDomain ?? '');
  const [display, setDisplay] = useState('');
  const [alias, setAlias] = useState('');
  const [aliasTouched, setAliasTouched] = useState(false);
  const shownAlias = aliasTouched ? alias : aliasFrom(display);
  const skus = useMemo(() => data.licenses.skus.filter((k) => !k.free).sort((a, b) => a.name.localeCompare(b.name, 'it')), [data.licenses.skus]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateUserResult | null>(null);
  const exists = (data.people ?? []).some((p) => p.upn.toLowerCase() === `${shownAlias}@${domain}`.toLowerCase());
  const ok = !!display.trim() && validAlias(shownAlias) && !!domain && !exists;

  const toggle = (skuId: string) => {
    const next = new Set(picked);
    if (next.has(skuId)) next.delete(skuId);
    else next.add(skuId);
    setPicked(next);
  };

  const submit = async () => {
    if (!ok || working) return;
    setWorking(true);
    setError(null);
    const names = Object.fromEntries(skus.filter((k) => picked.has(k.skuId)).map((k) => [k.skuId, k.name]));
    const r = await api.tenant.createUser(client.id, { displayName: display.trim(), alias: shownAlias, domain, skuIds: [...picked], names });
    setWorking(false);
    if (!r.ok) return setError(r.error);
    setCreated(r.data);
    toast(r.data.licenseError ? 'err' : 'ok', r.data.licenseError ? `${r.data.upn} creato, ma senza licenza` : `${r.data.upn} creato`);
    void syncTenant(client.id);
  };

  if (created) return <UserCreated result={created} onClose={onClose} />;

  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" autoFocus onClick={onClose}>
            Annulla
          </button>
          <button className="btn btn--primary" disabled={!ok || working} onClick={submit}>
            {working ? <LoaderCircle size={14} className="spin" /> : <UserPlus size={14} />} Crea la casella
          </button>
        </>
      }
    >
      <h2 className="modal__title">Nuova casella</h2>
      <p className="modal__text">
        Un utente nuovo in <b>{client.tenantName ?? client.name}</b>. La casella la crea Microsoft da sola, qualche minuto dopo la licenza.
      </p>
      <label className="field">
        <span className="field__label">Nome e cognome</span>
        <input className="input" value={display} onChange={(e) => setDisplay(e.target.value)} placeholder="es. Mario Rossi" maxLength={120} autoFocus />
      </label>
      <div className="field">
        <span className="field__label">Indirizzo</span>
        <div className="upn-input">
          <input
            className="input mono"
            value={shownAlias}
            onChange={(e) => (setAlias(e.target.value), setAliasTouched(true))}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
            spellCheck={false}
            aria-label="Nome utente"
          />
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
        {shownAlias && !validAlias(shownAlias) && <span className="field__error">Solo lettere, cifre, punto, trattino e trattino basso.</span>}
        {exists && <span className="field__error">Questo indirizzo c’è già nel tenant.</span>}
      </div>

      <div className="field">
        <span className="field__label">Licenze</span>
        {skus.length ? (
          <div className="lic-pick">
            {skus.map((k) => {
              const full = k.available <= 0;
              return (
                <label key={k.skuId} className={`lic-pick__row${full ? ' lic-pick__row--off' : ''}`} title={full ? 'Nessuna licenza libera: comprala prima, poi aggiorna il tenant' : undefined}>
                  <input type="checkbox" checked={picked.has(k.skuId)} disabled={full} onChange={() => toggle(k.skuId)} />
                  <span className="lic-pick__name">{k.name}</span>
                  <span className={`lic-pick__free mono${full ? ' txt-warn' : ''}`}>{`${k.available} ${k.available === 1 ? 'libera' : 'libere'}`}</span>
                </label>
              );
            })}
          </div>
        ) : (
          <span className="field__hint">Nessun abbonamento a pagamento nel tenant.</span>
        )}
        <span className="field__hint">Una licenza appena comprata compare dopo «Aggiorna» nella scheda Licenze. Senza licenza l’utente nasce, ma la casella no.</span>
      </div>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

function UserCreated({ result, onClose }: { result: CreateUserResult; onClose: () => void }) {
  return (
    <Modal
      onClose={onClose}
      footer={
        <button className="btn btn--primary" autoFocus onClick={onClose}>
          Ho salvato la password
        </button>
      }
    >
      <h2 className="modal__title">Casella creata</h2>
      <p className="modal__text">
        {result.licenseError ? (
          <span className="txt-warn">Utente creato, ma le licenze non sono state assegnate: {result.licenseError} Riprova da «Assegna licenze».</span>
        ) : (
          <>
            <CircleCheck size={14} className="ok" style={{ verticalAlign: -2 }} /> La casella sarà pronta entro qualche minuto.
          </>
        )}
      </p>
      <dl className="defs selectable">
        <dt>Account</dt>
        <dd>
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
      </dl>
      <p className="act-warn" style={{ marginTop: 14 }}>
        <TriangleAlert size={13} />
        <span>Password provvisoria: al primo accesso Microsoft chiede di cambiarla. Chiusa questa finestra non si rivede: consegnala ora all’utente.</span>
      </p>
    </Modal>
  );
}

const GB = 1024 ** 3;

/**
 * Utente che se ne va. Casella condivisa: la posta resta, nessuno entra con le sue credenziali, la licenza si libera
 * (salvo archivio o oltre 50 GB). Cancella: utente e casella nel cestino di Microsoft per 30 giorni. Si conferma
 * scrivendo l'indirizzo.
 */
export function RemoveUserDialog({ client, person, onClose }: { client: Client; person: Person; onClose: () => void }) {
  const toast = useToast();
  const row = useMailboxes().reports[client.id]?.rows.find((r) => r.upn.toLowerCase() === person.upn.toLowerCase());
  const [mode, setMode] = useState<'condivisa' | 'cancella'>('condivisa');
  const [typed, setTyped] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmed = typed.trim().toLowerCase() === person.upn.toLowerCase();
  const size = row?.primary.bytes ?? null;
  const keeps = row?.archive ? 'ha l’archivio attivo' : size !== null && size > SHARED_FREE_LIMIT_BYTES ? `supera i 50 GB (${(size / GB).toFixed(1)} GB)` : null;

  const submit = async () => {
    if (!confirmed || working) return;
    setWorking(true);
    setError(null);
    const r = await api.tenant.removeUser(client.id, { userId: person.id, upn: person.upn, mode });
    setWorking(false);
    if (!r.ok) return setError(r.error);
    toast(
      'ok',
      r.data.mode === 'cancella'
        ? `${person.name} cancellato: recuperabile per 30 giorni`
        : r.data.keptBecause
          ? `Casella di ${person.name} condivisa; licenza lasciata perché ${r.data.keptBecause}`
          : `Casella di ${person.name} condivisa, licenza liberata`,
    );
    void syncTenant(client.id);
    onClose();
  };

  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" autoFocus onClick={onClose}>
            Annulla
          </button>
          <button className={`btn ${mode === 'cancella' ? 'btn--danger' : 'btn--warn'}`} disabled={!confirmed || working} onClick={submit}>
            {working ? <LoaderCircle size={14} className="spin" /> : <UserMinus size={14} />} {mode === 'cancella' ? 'Cancella l’utente' : 'Rendi condivisa'}
          </button>
        </>
      }
    >
      <h2 className="modal__title">Rimuovi {person.name}</h2>
      <p className="modal__text mono">{person.upn}</p>
      <div className="segmented segmented--block" role="group" aria-label="Cosa fare" style={{ marginBottom: 12 }}>
        <button aria-pressed={mode === 'condivisa'} onClick={() => setMode('condivisa')}>
          Casella condivisa
        </button>
        <button aria-pressed={mode === 'cancella'} onClick={() => setMode('cancella')}>
          Cancella
        </button>
      </div>
      <p className="field__hint" style={{ margin: '0 0 12px' }}>
        {mode === 'condivisa'
          ? 'La posta resta e i colleghi la possono aprire se gli dai l’accesso; nessuno entra più con le credenziali dell’utente. Accesso bloccato e licenza tolta: la puoi dare a un altro.'
          : 'Utente e casella vanno nel cestino di Microsoft: per 30 giorni si recuperano da Entra › Utenti eliminati, poi spariscono con tutta la posta.'}
      </p>
      {mode === 'condivisa' && keeps && (
        <p className="act-warn">
          <TriangleAlert size={13} />
          <span>La casella {keeps}: da condivisa la licenza le serve ancora, quindi resta assegnata. L’accesso viene bloccato lo stesso.</span>
        </p>
      )}
      {mode === 'condivisa' && !row && <p className="field__hint">Caselle non ancora lette per questo cliente: dimensione e archivio li controlla Exchange al momento.</p>}
      {mode === 'cancella' && (
        <p className="act-warn">
          <TriangleAlert size={13} />
          <span>Dopo 30 giorni la posta non si recupera più. Se serve conservarla, scegli «Casella condivisa».</span>
        </p>
      )}
      <label className="field">
        <span className="field__label">Per confermare scrivi l’indirizzo</span>
        <input className="input mono" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder={person.upn} spellCheck={false} />
      </label>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}

/**
 * «Nuova casella…» fuori dalla scheda Licenze (barra della scheda Caselle): servono utenti, domini e licenze del
 * tenant, quindi è spento finché il tenant non è stato letto. Nel portale solo per operatori e amministratori.
 */
export function NewMailboxButton({ client }: { client: Client }) {
  const canWork = useCan('operator');
  const data = useTenant().data[client.id];
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (canWork && data === undefined) void loadTenant(client.id);
  }, [canWork, client.id, data]);
  if (!canWork) return null;
  const why = client.status !== 'collegato' ? 'Prima ricollega il cliente' : !data?.people ? 'Aggiorna prima la scheda Licenze: servono utenti e licenze del tenant' : undefined;
  return (
    <>
      <button className="btn" disabled={!!why} title={why ?? 'Un utente nuovo con la sua casella e le licenze'} onClick={() => setOpen(true)}>
        <UserPlus size={14} /> Nuova casella…
      </button>
      {open && data && <NewUserDialog client={client} data={data} onClose={() => setOpen(false)} />}
    </>
  );
}
