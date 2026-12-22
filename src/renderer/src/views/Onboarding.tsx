// «Accesso partner › Da collegare»: i clienti da portare su GDAP, importati da un elenco. Per ognuno chi ha la 2FA
// dell'amministratore, il link da aprire e a che punto è (letto dalle relazioni, non segnato a mano).
import { useMemo, useRef, useState } from 'react';
import { FileUp, Link2, LoaderCircle, Pencil, Search, Send, Trash2, TriangleAlert } from 'lucide-react';
import type { GdapRow } from '@shared/types';
import { adminAccount, isOwnerKind, ONBOARDING_NOTE_MAX, OWNER_LABEL, STAGE_LABEL, type OnboardingCandidate, type OnboardingItem, type OnboardingList, type OnboardingStage } from '@core/onboarding';
import { CopyButton, CopyTextButton, Modal, Monogram } from '@/components/ui';
import { useToast } from '@/components/toasts';
import { api } from '@/lib/api';
import { LINK_WAIT, requestMany } from '@/lib/partner';
import { useRoom } from '@/lib/room';
import { Stat } from './Mailboxes';

export interface OnboardingEntry {
  item: OnboardingItem;
  stage: OnboardingStage;
  rel?: GdapRow;
  clientId: string | null;
}

export interface Bulk {
  done: number;
  total: number;
  errors: string[];
}

const STAGES: OnboardingStage[] = ['richiedere', 'attesa', 'attivazione', 'pronto', 'collegato'];
const TONE: Record<OnboardingStage, string> = { richiedere: 'idle', attesa: 'idle', attivazione: 'idle', pronto: 'warn', collegato: 'ok' };
type StageFilter = 'tutti' | 'richiedere' | 'attesa' | 'pronto' | 'collegato';
const FILTERS: [StageFilter, string][] = [
  ['tutti', 'Tutti'],
  ['richiedere', 'Da richiedere'],
  ['attesa', 'In attesa'],
  ['pronto', 'Pronti'],
  ['collegato', 'Collegati'],
];
const inFilter = (s: OnboardingStage, f: StageFilter) => f === 'tutti' || s === f || (f === 'attesa' && s === 'attivazione');
const person = (upn: string) => upn.split('@')[0]!;

interface Props {
  entries: OnboardingEntry[];
  list: OnboardingList;
  /** Le relazioni sono state lette: finché non lo sono lo stato non si sa e non si chiede nulla. */
  ready: boolean;
  canWork: boolean;
  isAdmin: boolean;
  linking: Record<string, boolean>;
  bulk: Bulk | null;
  onChanged: () => void;
  onInvite: (r: GdapRow) => void;
  onLink: (r: GdapRow) => void;
  onLinkMany: (list: GdapRow[]) => void;
  onOpen: (id: string) => void;
}

export function OnboardingTab({ entries, list, ready, canWork, isAdmin, linking, bulk, onChanged, onInvite, onLink, onLinkMany, onOpen }: Props) {
  const toast = useToast();
  const { content } = useRoom();
  const [stage, setStage] = useState<StageFilter>('tutti');
  const [owner, setOwner] = useState('*');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<OnboardingEntry | null>(null);
  const [confirm, setConfirm] = useState<OnboardingEntry[] | null>(null);

  const count = (f: StageFilter) => entries.filter((e) => inFilter(e.stage, f)).length;
  const needle = q.trim().toLowerCase();
  const visible = entries
    .filter((e) => inFilter(e.stage, stage) && (owner === '*' || e.item.owner === owner))
    .filter((e) => !needle || [e.item.name, e.item.domain, e.item.admin, e.item.note].some((t) => t.toLowerCase().includes(needle)))
    .sort((a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || a.item.name.localeCompare(b.item.name, 'it'));
  const canPick = (e: OnboardingEntry) => ready && isAdmin && e.stage === 'richiedere';
  const pickable = visible.filter(canPick);
  // solo quelli che si vedono: una scelta nascosta da un filtro non deve creare richieste
  const chosen = pickable.filter((e) => picked.has(e.item.tenantId));
  const readyToLink = entries.filter((e) => e.stage === 'pronto' && e.rel).map((e) => e.rel!);
  const linkingAll = !!bulk && bulk.done < bulk.total;
  const others = list.people.filter((p) => p !== list.me);

  const toggle = (id: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const save = async (id: string, patch: { owner?: string; note?: string }) => {
    const r = await api.onboarding.update(id, patch);
    if (!r.ok) toast('err', r.error);
    onChanged();
  };
  const remove = async (e: OnboardingEntry) => {
    if (!window.confirm(`Togliere «${e.item.name}» dall’elenco da collegare? Relazione e cliente, se ci sono, restano.`)) return;
    const r = await api.onboarding.remove(e.item.tenantId);
    if (!r.ok) toast('err', r.error);
    onChanged();
  };

  return (
    <>
      <section className="stats" style={{ '--cols': 4 } as React.CSSProperties} aria-label="Avanzamento">
        <Stat i={0} label="Da richiedere" value={String(count('richiedere'))} empty={!count('richiedere')} note="nessuna relazione valida" />
        <Stat i={1} label="In attesa" value={String(count('attesa'))} empty={!count('attesa')} note="link pronto, da accettare" />
        <Stat i={2} label="Pronti" value={String(count('pronto'))} empty={!count('pronto')} tone={count('pronto') ? 'warn' : undefined} note="accettati, da collegare" />
        <Stat i={3} label="Collegati" value={String(count('collegato'))} empty={!count('collegato')} tone={count('collegato') ? 'ok' : undefined} note={`su ${entries.length} in elenco`} />
      </section>

      <div className="notes">
        <div className="note">
          <TriangleAlert size={15} />
          {/* due righe volute: cosa fare, cosa non fare */}
          <span>
            <span className="onb__line">
              Apri il link in una <b>finestra anonima</b>, entra con l’amministratore indicato, controlla il nome del cliente e approva.
            </span>
            <span className="onb__line">
              <b>Password e codici non si scrivono qui</b>, nemmeno nelle note.
            </span>
          </span>
        </div>
      </div>

      {readyToLink.length > 0 && canWork && (
        <div className="syncall syncall--warn onb__bulk">
          <div className="syncall__row">
            <span>
              <b>{readyToLink.length === 1 ? '1 cliente' : `${readyToLink.length} clienti`}</b> {readyToLink.length === 1 ? 'ha' : 'hanno'} accettato: manca solo il collegamento
            </span>
            <button className="btn btn--primary btn--sm" onClick={() => onLinkMany(readyToLink)} disabled={linkingAll}>
              {linkingAll ? <LoaderCircle size={13} className="spin" /> : <Link2 size={13} />} {linkingAll ? `${bulk!.done}/${bulk!.total}` : 'Collega i pronti'}
            </button>
          </div>
          <BulkErrors bulk={bulk} />
        </div>
      )}

      <div className="filters">
        <div className="segmented" role="group" aria-label="Filtra per stato">
          {FILTERS.map(([f, label]) => (
            <button key={f} aria-pressed={stage === f} onClick={() => setStage(f)} disabled={f !== 'tutti' && f !== stage && !count(f)}>
              {label} <span className="seg-count">{count(f)}</span>
            </button>
          ))}
        </div>
        <select className="input onb__filter" value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Filtra per chi ha la 2FA">
          <option value="*">2FA: tutti</option>
          <option value={list.me}>2FA: i miei</option>
          <option value="">2FA: non si sa</option>
          <option value="configurare">2FA: da configurare</option>
          <option value="collega">2FA: un collega</option>
          <option value="cliente">2FA: il cliente</option>
          {others.map((p) => (
            <option key={p} value={p}>
              2FA: {person(p)}
            </option>
          ))}
        </select>
        <label className="search search--inline">
          <Search size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca nome, dominio, nota" aria-label="Cerca cliente, dominio o nota" />
        </label>
      </div>

      {chosen.length > 0 && (
        <div className="syncall onb__bulk">
          <div className="syncall__row">
            <span>
              <b>{chosen.length === 1 ? '1 cliente scelto' : `${chosen.length} clienti scelti`}</b>
            </span>
            <span className="panel__actions" style={{ margin: 0 }}>
              <button className="btn btn--sm btn--ghost" onClick={() => setPicked(new Set())}>
                Annulla scelta
              </button>
              <button className="btn btn--sm btn--primary" onClick={() => setConfirm(chosen)}>
                <Send size={13} /> {chosen.length === 1 ? 'Crea la richiesta' : `Crea ${chosen.length} richieste`}
              </button>
            </span>
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <p className="muted">Nessun cliente con questi filtri.</p>
      ) : (
        <div className="ledger-wrap ledger-wrap--scroll">
          <table className={`ledger ledger--fixed gdap onb${isAdmin ? ' onb--pick' : ''}`}>
            <colgroup>
              {isAdmin && <col style={{ width: 42 }} />}
              <col />
              <col style={{ width: content > 1000 ? 270 : 196 }} />
              <col style={{ width: 142 }} />
              <col style={{ width: 184 }} />
            </colgroup>
            <thead>
              <tr>
                {isAdmin && (
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Scegli tutti quelli da richiedere"
                      title="Scegli tutti quelli da richiedere"
                      disabled={!pickable.length}
                      checked={pickable.length > 0 && chosen.length === pickable.length}
                      onChange={() => setPicked(chosen.length === pickable.length ? new Set() : new Set(pickable.map((e) => e.item.tenantId)))}
                    />
                  </th>
                )}
                <th>Cliente e amministratore</th>
                <th>Chi ha la 2FA</th>
                <th>Stato</th>
                <th aria-hidden />
              </tr>
            </thead>
            <tbody>
              {visible.map((e, i) => {
                const { item, rel } = e;
                const account = adminAccount(item);
                return (
                  <tr key={item.tenantId} style={{ '--i': Math.min(i, 12) } as React.CSSProperties}>
                    {isAdmin && (
                      <td>
                        {e.stage === 'richiedere' && (
                          <input type="checkbox" checked={picked.has(item.tenantId)} disabled={!canPick(e)} onChange={() => toggle(item.tenantId)} aria-label={`Scegli ${item.name}`} />
                        )}
                      </td>
                    )}
                    <td>
                      <div className="who">
                        <Monogram name={item.name} />
                        <div className="reg__id">
                          <div className="reg__top">
                            {e.clientId ? (
                              <button className="linkish who__name ellipsis" title={item.name} onClick={() => onOpen(e.clientId!)}>
                                {item.name}
                              </button>
                            ) : (
                              <span className="who__name ellipsis" title={item.name}>
                                {item.name}
                              </span>
                            )}
                            {canWork && (
                              <button className="copy" onClick={() => setEditing(e)} title="Modifica nome e amministratore" aria-label={`Modifica ${item.name}`}>
                                <Pencil size={13} />
                              </button>
                            )}
                          </div>
                          <div className="who__sub onb__account">
                            <span className="mono ellipsis selectable" title={account}>
                              {account}
                            </span>
                            <CopyButton value={account} label="Copia account" />
                          </div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <OwnerSelect item={item} me={list.me} others={others} canWork={canWork} isAdmin={isAdmin} onChange={(v) => void save(item.tenantId, { owner: v })} />
                      <Note key={item.note} value={item.note} name={item.name} canWork={canWork} onSave={(note) => void save(item.tenantId, { note })} />
                    </td>
                    <td>
                      <span className={`gdap__phase gdap__phase--${TONE[e.stage]}`}>{ready ? STAGE_LABEL[e.stage] : '…'}</span>
                    </td>
                    <td>
                      <div className="gdap__actions">
                        {canWork && rel?.inviteUrl && e.stage === 'attesa' && (
                          <>
                            <CopyTextButton value={rel.inviteUrl} label="Copia link" />
                            <button className="btn btn--sm btn--icon" onClick={() => onInvite(rel)} title="Link e testo della mail, se accetta il cliente" aria-label={`Invito per ${item.name}`}>
                              <Send size={13} />
                            </button>
                          </>
                        )}
                        {canPick(e) && (
                          <button className="btn btn--sm" onClick={() => setConfirm([e])}>
                            <Send size={13} /> Richiedi
                          </button>
                        )}
                        {canWork && e.stage === 'pronto' && rel && (
                          <button className="btn btn--sm btn--primary" onClick={() => onLink(rel)} disabled={!!linking[rel.id] || linkingAll} title={linking[rel.id] ? LINK_WAIT : undefined}>
                            {linking[rel.id] ? <LoaderCircle size={13} className="spin" /> : <Link2 size={13} />} {linking[rel.id] ? 'Collego…' : 'Collega'}
                          </button>
                        )}
                        {isAdmin && (
                          <button className="btn btn--sm btn--icon btn--ghost" onClick={() => void remove(e)} title="Togli dall’elenco" aria-label={`Togli ${item.name} dall’elenco`}>
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <EditDialog
          entry={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
      {confirm && (
        <RequestManyDialog
          entries={confirm}
          onClose={() => setConfirm(null)}
          onDone={() => {
            setConfirm(null);
            setPicked(new Set());
            onChanged();
          }}
        />
      )}
    </>
  );
}

export function BulkErrors({ bulk }: { bulk: Bulk | null }) {
  if (!bulk?.errors.length) return null;
  return (
    <ul className="syncall__errors onb__errors">
      {bulk.errors.map((e) => (
        <li key={e}>{e}</li>
      ))}
    </ul>
  );
}

function OwnerSelect({ item, me, others, canWork, isAdmin, onChange }: { item: OnboardingItem; me: string; others: string[]; canWork: boolean; isAdmin: boolean; onChange: (v: string) => void }) {
  const v = item.owner;
  // un altro utente lo assegna un amministratore; se è già assegnato si vede comunque, anche se non è più nel portale
  const named = isAdmin ? others : [];
  const extra = !isOwnerKind(v) && v !== me && !named.includes(v) ? [v] : [];
  return (
    <select className={`input onb__owner${v ? '' : ' onb__owner--none'}`} value={v} disabled={!canWork} onChange={(e) => onChange(e.target.value)} aria-label={`Chi ha la 2FA di ${item.name}`} title={isOwnerKind(v) ? undefined : v}>
      <option value="">{OWNER_LABEL['']}</option>
      <option value={me}>Ce l’ho io</option>
      {[...named, ...extra].map((p) => (
        <option key={p} value={p}>
          {person(p)}
        </option>
      ))}
      <option value="collega">{OWNER_LABEL.collega}</option>
      <option value="cliente">{OWNER_LABEL.cliente}</option>
      <option value="configurare">{OWNER_LABEL.configurare}</option>
    </select>
  );
}

function Note({ value, name, canWork, onSave }: { value: string; name: string; canWork: boolean; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  if (!canWork) return value ? <div className="who__sub ellipsis" title={value}>{value}</div> : null;
  return (
    <input
      className="onb__note"
      value={text}
      title={text || undefined}
      maxLength={ONBOARDING_NOTE_MAX}
      placeholder="Aggiungi nota"
      aria-label={`Nota per ${name} (niente password o codici)`}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() !== value && onSave(text)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
}

/** Nome e amministratore di un cliente in elenco. L'indirizzo è un promemoria: l'invito vale per tutto il tenant. */
function EditDialog({ entry, onClose, onDone }: { entry: OnboardingEntry; onClose: () => void; onDone: () => void }) {
  const { item, stage } = entry;
  const [name, setName] = useState(item.name);
  const [admin, setAdmin] = useState(adminAccount(item));
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!name.trim() || working) return;
    setWorking(true);
    const r = await api.onboarding.update(item.tenantId, { name, admin });
    setWorking(false);
    if (r.ok) onDone();
    else setError(r.error);
  };
  const onEnter = (e: React.KeyboardEvent) => e.key === 'Enter' && void save();
  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            Annulla
          </button>
          <button className="btn btn--primary" onClick={() => void save()} disabled={!name.trim() || working}>
            {working && <LoaderCircle size={15} className="spin" />} Salva
          </button>
        </>
      }
    >
      <h2 className="modal__title">Modifica {item.name}</h2>
      <label className="field">
        <span className="field__label">Nome</span>
        <input className="input" autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={onEnter} />
        <span className="field__hint">{stage === 'richiedere' ? 'Diventa anche il nome della relazione, che il cliente vede.' : 'Cambia solo in questo elenco: la relazione è già creata.'}</span>
      </label>
      <label className="field">
        <span className="field__label">Amministratore</span>
        <input className="input mono" value={admin} onChange={(e) => setAdmin(e.target.value)} onKeyDown={onEnter} placeholder={`admin@${item.domain}`} spellCheck={false} />
        <span className="field__hint">Un promemoria: l’invito lo accetta qualsiasi Amministratore globale del cliente.</span>
      </label>
      {error && <p className="txt-crit">{error}</p>}
    </Modal>
  );
}

/** Conferma e avanzamento delle richieste: una relazione per cliente, ognuna accettabile solo dal suo tenant. */
function RequestManyDialog({ entries, onClose, onDone }: { entries: OnboardingEntry[]; onClose: () => void; onDone: () => void }) {
  const [bulk, setBulk] = useState<Bulk | null>(null);
  const [ended, setEnded] = useState(false);
  const stop = useRef(false);
  const one = entries.length === 1;
  const run = async () => {
    setBulk({ done: 0, total: entries.length, errors: [] });
    await requestMany(entries.map((e) => ({ name: e.item.name, tenantId: e.item.tenantId })), setBulk, () => stop.current);
    setEnded(true);
  };
  const running = !!bulk && !ended;
  const made = bulk ? bulk.done - bulk.errors.length : 0;
  return (
    <Modal
      onClose={() => (ended ? onDone() : running ? undefined : onClose())}
      footer={
        ended ? (
          <button className="btn btn--primary" onClick={onDone}>
            Fatto
          </button>
        ) : running ? (
          <button className="btn" onClick={() => (stop.current = true)}>
            Ferma dopo questo
          </button>
        ) : (
          <>
            <button className="btn btn--ghost" onClick={onClose}>
              Annulla
            </button>
            <button className="btn btn--primary" onClick={() => void run()}>
              <Send size={15} /> {one ? 'Crea la richiesta' : `Crea ${entries.length} richieste`}
            </button>
          </>
        )
      }
    >
      <h2 className="modal__title">{one ? `Richiesta GDAP per ${entries[0]!.item.name}` : `${entries.length} richieste GDAP`}</h2>
      {!bulk ? (
        <>
          <p className="modal__text">
            Crea in Partner Center {one ? 'una relazione' : 'una relazione per cliente'} con i 10 ruoli WinTech, due anni e rinnovo automatico. {one ? 'La' : 'Ognuna la'} potrà accettare solo
            il tenant del cliente. Nessuno riceve mail: il link lo apri tu o lo mandi tu.
          </p>
          {!one && (
            <ul className="onb__names">
              {entries.map((e) => (
                <li key={e.item.tenantId} className="ellipsis">
                  {e.item.name}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <p className="modal__text" role="status">
            {running ? (
              <>
                <LoaderCircle size={13} className="spin" /> {bulk.done} di {bulk.total}…
              </>
            ) : (
              `${made === 1 ? '1 richiesta creata' : `${made} richieste create`}${bulk.errors.length ? `, ${bulk.errors.length} non riuscite` : ''}${bulk.done < bulk.total ? `, ${bulk.total - bulk.done} non iniziate` : ''}.`
            )}
          </p>
          <progress className="onb__progress" value={bulk.done} max={bulk.total} aria-label="Richieste create" />
          <BulkErrors bulk={bulk} />
        </>
      )}
    </Modal>
  );
}

const ORDER: OnboardingCandidate['state'][] = ['dubbio', 'errore', 'nuovo', 'escluso'];
const keyOf = (c: OnboardingCandidate) => c.tenantId ?? c.domain;

/** Importa un elenco: testo incollato o CSV, anteprima con i casi da guardare, poi in elenco. Non crea richieste. */
export function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ rows: OnboardingCandidate[]; skipped: string[] } | null>(null);
  const [on, setOn] = useState<ReadonlySet<string>>(new Set());
  const file = useRef<HTMLInputElement>(null);

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 90_000) return setError('File troppo grande: serve un CSV con nome e dominio');
    const bytes = await f.arrayBuffer();
    // Excel salva spesso il CSV in Windows-1252: se non è UTF-8 valido si legge così
    try {
      setText(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      setText(new TextDecoder('windows-1252').decode(bytes));
    }
    setError(null);
  };
  const check = async () => {
    setWorking(true);
    setError(null);
    const r = await api.onboarding.check(text);
    setWorking(false);
    if (!r.ok) return setError(r.error);
    setPreview(r.data);
    setOn(new Set(r.data.rows.filter((c) => c.state === 'nuovo').map(keyOf)));
  };
  const rows = useMemo(() => [...(preview?.rows ?? [])].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.name.localeCompare(b.name, 'it')), [preview]);
  const chosen = rows.filter((c) => c.tenantId && on.has(keyOf(c)));
  const n = (s: OnboardingCandidate['state']) => rows.filter((c) => c.state === s).length;
  const save = async () => {
    setWorking(true);
    const r = await api.onboarding.import(chosen.map((c) => ({ name: c.name, domain: c.domain, tenantId: c.tenantId! })));
    setWorking(false);
    if (!r.ok) return setError(r.error);
    toast('ok', r.data === 1 ? '1 cliente in elenco' : `${r.data} clienti in elenco`);
    onDone();
  };
  const toggle = (k: string) =>
    setOn((s) => {
      const next = new Set(s);
      if (!next.delete(k)) next.add(k);
      return next;
    });

  if (!preview)
    return (
      <Modal
        className="onb__modal"
        onClose={onClose}
        footer={
          <>
            <button className="btn btn--ghost" onClick={onClose}>
              Annulla
            </button>
            <button className="btn btn--primary" onClick={() => void check()} disabled={!text.trim() || working}>
              {working && <LoaderCircle size={15} className="spin" />} {working ? 'Cerco i tenant…' : 'Controlla'}
            </button>
          </>
        }
      >
        <h2 className="modal__title">Importa elenco</h2>
        <p className="modal__text">Una riga per cliente: nome e dominio, separati da punto e virgola. Prima di salvare vedi un’anteprima; le richieste GDAP si creano dopo, dall’elenco.</p>
        <label className="field">
          <span className="field__label">Clienti</span>
          <textarea className="input input--area mono onb__text" autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={'Studio Rossi;studiorossi.onmicrosoft.com\nStudio Verdi;studioverdi.it'} spellCheck={false} />
        </label>
        <input ref={file} type="file" accept=".csv,.txt,text/csv,text/plain" hidden onChange={(e) => (void readFile(e.target.files?.[0]), (e.target.value = ''))} />
        <button className="btn btn--sm" onClick={() => file.current?.click()}>
          <FileUp size={13} /> Scegli un file CSV
        </button>
        {error && <p className="txt-crit">{error}</p>}
      </Modal>
    );

  return (
    <Modal
      className="onb__modal"
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" onClick={() => (setPreview(null), setError(null))}>
            Indietro
          </button>
          <button className="btn btn--primary" onClick={() => void save()} disabled={!chosen.length || working}>
            {working && <LoaderCircle size={15} className="spin" />} {chosen.length === 1 ? 'Metti in elenco 1 cliente' : `Metti in elenco ${chosen.length} clienti`}
          </button>
        </>
      }
    >
      <h2 className="modal__title">Anteprima</h2>
      <p className="modal__text">
        {[
          `${n('nuovo')} da importare`,
          n('dubbio') && `${n('dubbio')} da scegliere`,
          n('errore') && `${n('errore')} senza tenant`,
          n('escluso') && (n('escluso') === 1 ? '1 escluso' : `${n('escluso')} esclusi`),
          preview.skipped.length && (preview.skipped.length === 1 ? '1 riga non letta' : `${preview.skipped.length} righe non lette`),
        ]
          .filter(Boolean)
          .join(' · ')}
        . Non viene creata nessuna richiesta.
      </p>
      <ul className="onb__preview">
        {rows.map((c) => {
          const can = c.state === 'nuovo' || c.state === 'dubbio';
          return (
            <li key={keyOf(c)}>
              <label className={can ? undefined : 'onb__off'}>
                <input type="checkbox" checked={can && on.has(keyOf(c))} disabled={!can} onChange={() => toggle(keyOf(c))} />
                <span className="onb__pname">{c.name}</span>
                <span className="mono onb__pdomain">{c.domain}</span>
                {c.why && <span className={`onb__why${c.state === 'dubbio' ? ' txt-warn' : c.state === 'errore' ? ' txt-crit' : ''}`}>{c.why}</span>}
              </label>
            </li>
          );
        })}
        {preview.skipped.map((s, i) => (
          <li key={`s${i}`} className="onb__skipped">
            <span className="txt-warn">Riga non letta (manca il dominio):</span> <span className="mono">{s}</span>
          </li>
        ))}
      </ul>
      {error && <p className="txt-crit">{error}</p>}
    </Modal>
  );
}
