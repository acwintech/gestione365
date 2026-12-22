// Pagina «Accesso partner · GDAP»: l'account partner, le relazioni con i clienti lette dal tenant CSP, i clienti da
// collegare (anche in blocco), le richieste in attesa con il link da mandare, le relazioni con un problema.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CircleAlert, FileUp, Link2, LoaderCircle, LogIn, Plus, RefreshCw, Search, Send, ShieldCheck } from 'lucide-react';
import type { Client, GdapRow, PartnerStatus } from '@shared/types';
import { PHASE_LABEL, GDAP_GROUP, inviteText, relationGroups, requestExpiry, type RelationGroup } from '@core/gdap';
import { onboardingStage, type OnboardingList } from '@core/onboarding';
import { api } from '@/lib/api';
import { CopyTextButton, Modal, Monogram } from '@/components/ui';
import { useToast } from '@/components/toasts';
import { day, relative } from '@/lib/format';
import { navigate, settleUrl } from '@/lib/route';
import { isPortal, useCan, OPEN_ADMIN } from '@/lib/portal';
import { connectPartner, disconnectPartner, LINK_WAIT, linkRelationship, loadPartner, loadRelationships, requestRelationship, usePartner } from '@/lib/partner';
import { isSyncingMailboxes } from '@/lib/mailboxes';
import { syncAll } from '@/lib/sync-all';
import { firstRead, isSyncingTenant } from '@/lib/tenant';
import { Stat } from './Mailboxes';
import { BulkErrors, ImportDialog, OnboardingTab, type Bulk, type OnboardingEntry } from './Onboarding';

interface Props {
  clients: Client[];
  onOpen: (id: string) => void;
  tab?: 'da-collegare';
}

/** Il cliente della relazione è già collegato con l'account partner: niente da fare. */
function isLinked(r: GdapRow, clients: Client[], partner: PartnerStatus | undefined): boolean {
  const c = r.clientId ? clients.find((x) => x.id === r.clientId) : undefined;
  // per id, o per tenant: con due relazioni attive sullo stesso tenant (la nuova prima che scada la vecchia) sono collegate entrambe
  return !!c && (c.gdapId === r.id || (!!r.customerTenantId && c.tenantId?.toLowerCase() === r.customerTenantId)) && c.status === 'collegato' && !!partner?.upn && c.upn?.toLowerCase() === partner.upn.toLowerCase();
}

const active = (r: GdapRow) => r.phase === 'attiva' || r.phase === 'in-scadenza';

type Group = RelationGroup<GdapRow>;

const unknown = (g: Group) => ![g.main, ...g.old, ...g.closed].some((r) => r.clientName || r.customerName);

const UNACCEPTED = 'Richiesta non ancora accettata';

/** Il nome con cui il cliente compare: dall'app, da Partner Center, o da una sua relazione più vecchia. */
function nameOf(g: Group): string {
  const all = [g.main, ...g.old, ...g.closed];
  return all.find((r) => r.clientName)?.clientName ?? all.find((r) => r.customerName)?.customerName ?? (g.main.phase === 'in-attesa' ? UNACCEPTED : g.main.name);
}
type Filter = 'da-fare' | 'in-attesa' | 'collegati' | 'chiusi' | 'tutti';
const FILTERS: [Filter, string][] = [
  ['da-fare', 'Da fare'],
  ['in-attesa', 'In attesa'],
  ['collegati', 'Collegati'],
  ['chiusi', 'Chiusi'],
  ['tutti', 'Tutti'],
];
const ORDER: Filter[] = ['da-fare', 'in-attesa', 'collegati', 'chiusi'];

/**
 * In che elenco sta un cliente, dalla sua relazione principale: da fare (da collegare, da sistemare, relazione vecchia
 * da chiudere), in attesa del cliente, collegato, chiuso (relazioni chiuse e nessun cliente nell'app).
 */
function category(g: Group, linked: boolean): Exclude<Filter, 'tutti'> {
  const r = g.main;
  if (r.phase === 'chiusa') return r.clientId ? 'da-fare' : 'chiusi';
  if (r.phase === 'in-attesa' || r.phase === 'attivazione') return 'in-attesa';
  if (r.problem || !active(r) || !linked) return 'da-fare';
  return g.old.some(active) ? 'da-fare' : 'collegati';
}

/** La relazione vecchia (attiva senza i ruoli dell'app) che una nuova dello stesso tenant sostituirà. */
function replacedBy(r: GdapRow, rows: GdapRow[]): GdapRow | undefined {
  if (!r.customerTenantId) return undefined;
  return rows.find((x) => x.id !== r.id && x.customerTenantId === r.customerTenantId && active(x) && x.missingAppRoles.length > 0);
}

/**
 * Relazione da rifare: attiva senza i ruoli dell'app, o chiusa ma ancora quella di un cliente. Non se per lo stesso
 * tenant ce n'è già una buona (in attesa o attiva): allora si aspetta quella, e la vecchia si chiude in Partner Center.
 */
function needsRenewal(r: GdapRow, rows: GdapRow[]): boolean {
  if (!r.customerTenantId) return false;
  if (!((active(r) && r.missingAppRoles.length) || (r.phase === 'chiusa' && r.clientId))) return false;
  return !rows.some((x) => x.id !== r.id && x.customerTenantId === r.customerTenantId && !x.missingAppRoles.length && x.phase !== 'chiusa');
}

export function Gdap({ clients, onOpen, tab }: Props) {
  const p = usePartner();
  const toast = useToast();
  const canWork = useCan('operator');
  const isAdmin = useCan('admin');
  // true: nuova richiesta; una riga: relazione da rifare per quel tenant (ruoli che mancano, chiusa)
  const [request, setRequest] = useState<boolean | GdapRow>(false);
  const [invite, setInvite] = useState<GdapRow | null>(null); // relazione in attesa: di nuovo link e testo della mail
  const [bulk, setBulk] = useState<Bulk | null>(null);
  const [importing, setImporting] = useState(false);
  const [todo, setTodo] = useState<OnboardingList | null>(null); // clienti da portare su GDAP (scheda «Da collegare»)
  const [filter, setFilter] = useState<Filter | null>(null); // null: «Da fare» se c'è qualcosa, se no «Tutti»
  const [q, setQ] = useState('');

  useEffect(() => {
    void loadPartner();
    // portale: ritorno dalle pagine Microsoft (collegamento dell'account di servizio, consenso partner)
    if (!isPortal) return;
    const q = new URLSearchParams(window.location.search).get('partner');
    if (!q) return;
    const text: Record<string, [ 'ok' | 'err', string ]> = {
      collegato: ['ok', 'Account di servizio collegato'],
      consenso: ['ok', 'Consenso partner concesso'],
      errore: ['err', 'Microsoft non ha completato l’operazione: il motivo è nel registro del portale'],
    };
    if (text[q]) toast(...text[q]);
    settleUrl();
  }, [toast]);

  const loadTodo = useCallback(async () => {
    const r = await api.onboarding.list();
    if (r.ok) setTodo(r.data);
    else toast('err', r.error);
  }, [toast]);
  useEffect(() => void loadTodo(), [loadTodo]);
  // si torna qui dalla finestra anonima dove si è accettato: si rilegge, senza insistere
  const readAt = p.overview?.readAt;
  useEffect(() => {
    if (tab !== 'da-collegare') return;
    const onFocus = () => {
      if (readAt && Date.now() - Date.parse(readAt) < 20_000) return;
      void loadRelationships();
      void loadTodo();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [tab, readAt, loadTodo]);
  const entries = useMemo<OnboardingEntry[]>(() => {
    const byTenant = new Map(relationGroups(p.overview?.rows ?? []).map((g) => [g.main.customerTenantId, g.main]));
    return (todo?.items ?? []).map((item) => {
      const rel = byTenant.get(item.tenantId);
      const clientId = rel?.clientId ?? clients.find((c) => c.tenantId?.toLowerCase() === item.tenantId)?.id ?? null;
      return { item, rel, clientId, stage: onboardingStage(rel, !!rel && isLinked(rel, clients, p.status)) };
    });
  }, [todo, p.overview, p.status, clients]);

  if (p.status === undefined) return null;
  if (!p.status.upn) return <ConnectPartner connecting={p.connecting} error={p.status.error} canConnect={isAdmin} />;

  const rows = p.overview?.rows ?? [];
  // una riga per cliente: la relazione principale, sotto le vecchie da chiudere e quante sono chiuse
  const groups = relationGroups(rows).map((g) => {
    const linked = isLinked(g.main, clients, p.status);
    return { ...g, linked, cat: category(g, linked) };
  });
  const toLink = groups.filter((g) => active(g.main) && !g.linked && !g.main.missingAppRoles.length).map((g) => g.main);
  const count = (f: Filter) => (f === 'tutti' ? groups.length : groups.filter((g) => g.cat === f).length);
  const linkedCount = groups.filter((g) => g.cat === 'collegati' || (g.linked && active(g.main))).length;
  const pendingCount = count('in-attesa');
  const problemCount = count('da-fare') - toLink.length;
  const shown = filter ?? (count('da-fare') ? 'da-fare' : 'tutti');
  const needle = q.trim().toLowerCase();
  const visible = groups
    .filter((g) => shown === 'tutti' || g.cat === shown)
    .filter((g) => !needle || [g.main, ...g.old, ...g.closed].some((r) => [r.clientName, r.customerName, r.name].some((t) => t?.toLowerCase().includes(needle))))
    // per elenco, poi per nome; chi non ha ancora un nome (richiesta non accettata) in fondo al suo elenco
    .sort((a, b) => ORDER.indexOf(a.cat) - ORDER.indexOf(b.cat) || Number(unknown(a)) - Number(unknown(b)) || nameOf(a).localeCompare(nameOf(b), 'it'));

  // finito il lavoro la scheda sparisce; torna con un nuovo elenco
  const todoLeft = entries.filter((e) => e.stage !== 'collegato').length;
  const showTodo = !!tab || todoLeft > 0;

  const link = async (r: GdapRow) => {
    const res = await linkRelationship(r.id);
    if (res.ok) {
      toast('ok', `${res.data.name} collegato via GDAP: leggo caselle, licenze e tenant`);
      void firstRead(res.data.id).then((err) => err && toast('err', `${res.data.name}, prima lettura: ${err}`));
    } else toast('err', res.error);
    void loadRelationships();
  };

  const linkAll = async (toDo: GdapRow[]) => {
    const list = [...toDo];
    const errors: string[] = [];
    const linked: Client[] = [];
    setBulk({ done: 0, total: list.length, errors });
    for (const [i, r] of list.entries()) {
      const res = await linkRelationship(r.id);
      if (res.ok) linked.push(res.data);
      else errors.push(`${r.customerName ?? r.name}: ${res.error}`);
      setBulk({ done: i + 1, total: list.length, errors: [...errors] });
    }
    void loadRelationships();
    // la prima lettura di tutti, due clienti alla volta
    if (linked.length) void syncAll(linked, (id) => isSyncingMailboxes(id) || isSyncingTenant(id));
    toast(errors.length ? 'err' : 'ok', errors.length ? `${list.length - errors.length} collegati, ${errors.length} da riprovare` : `${list.length} clienti collegati via GDAP`);
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Partner · GDAP</div>
          <h1 className="page-title" style={{ marginTop: 10 }}>
            Accesso <em>partner</em>
          </h1>
        </div>
        <div className="panel__actions" style={{ margin: 0 }}>
          <button className="btn" onClick={() => void loadRelationships()} disabled={p.loading}>
            {p.loading ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />} Rileggi
          </button>
          {isAdmin && (
            <button className="btn" onClick={() => setImporting(true)} title="Un elenco di clienti da portare su GDAP (nome e dominio)">
              <FileUp size={15} /> Importa elenco
            </button>
          )}
          {canWork && (
            <button className="btn btn--primary" onClick={() => setRequest(true)}>
              <Plus size={15} /> Nuova richiesta
            </button>
          )}
        </div>
      </header>

      {p.status.relink && (
        <div className="alert" role="alert">
          <CircleAlert size={18} />
          <div>
            <b>Account di servizio da ricollegare</b>
            {p.status.relink}
            {!isAdmin && ' Avvisa un amministratore del portale.'}
          </div>
          {isAdmin && (
            <a className="btn btn--primary" href="/partner/collega">
              Ricollega
            </a>
          )}
        </div>
      )}

      {/* account e gruppo: nel portale solo per gli amministratori, che li gestiscono dalla pagina Amministrazione */}
      {(!isPortal || isAdmin) && <PartnerStrip status={p.status} />}

      {p.error && (
        <div className="alert" role="alert">
          <CircleAlert size={18} />
          <div>
            <b>Relazioni non lette</b>
            {p.error}
          </div>
          {/* portale: il permesso per le relazioni nel tenant CSP lo concede un Amministratore globale, una volta */}
          {isPortal && isAdmin && /consenso partner/i.test(p.error) && (
            <a className="btn btn--primary" href="/partner/consenso">
              Consenso partner
            </a>
          )}
        </div>
      )}

      {showTodo && (
        <div className="tabs" role="tablist">
          <button role="tab" className="tab" aria-selected={!tab} onClick={() => navigate({ page: 'gdap' })}>
            Relazioni
          </button>
          <button role="tab" className="tab" aria-selected={!!tab} onClick={() => navigate({ page: 'gdap', tab: 'da-collegare' })}>
            Da collegare <span className="seg-count">{todoLeft}</span>
          </button>
        </div>
      )}

      {tab && todo && entries.length > 0 ? (
        <OnboardingTab
          entries={entries}
          list={todo}
          ready={!!p.overview}
          canWork={canWork}
          isAdmin={isAdmin}
          linking={p.linking}
          bulk={bulk}
          onChanged={() => void loadTodo()}
          onInvite={setInvite}
          onLink={(r) => void link(r)}
          onLinkMany={(list) => void linkAll(list)}
          onOpen={onOpen}
        />
      ) : tab ? (
        todo && (
          <p className="muted">
            Nessun cliente in elenco. {isAdmin ? '«Importa elenco» prepara la lista di quelli da portare su GDAP.' : 'La lista la prepara un amministratore del portale.'}
          </p>
        )
      ) : (
      <>
      <section className="stats" style={{ '--cols': 4 } as React.CSSProperties} aria-label="Riepilogo GDAP">
        <Stat i={0} label="Collegati" value={String(linkedCount)} empty={!linkedCount} tone={linkedCount ? 'ok' : undefined} note="clienti aperti con l’account partner" />
        <Stat i={1} label="Pronti" value={String(toLink.length)} empty={!toLink.length} tone={toLink.length ? 'warn' : undefined} note="relazione attiva, cliente da collegare" />
        <Stat i={2} label="In attesa" value={String(pendingCount)} empty={!pendingCount} note="il cliente non ha ancora accettato" />
        <Stat i={3} label="Da sistemare" value={String(problemCount)} empty={!problemCount} tone={problemCount ? 'crit' : undefined} note="ruoli mancanti, relazioni da chiudere o in scadenza" />
      </section>

      {toLink.length > 0 && canWork && (
        <div className="syncall syncall--warn">
          <div className="syncall__row">
            <span>
              <b>{toLink.length === 1 ? '1 cliente' : `${toLink.length} clienti`}</b> con la relazione attiva da collegare all’app
              {p.overview?.newClients ? ` · ${p.overview.newClients === 1 ? '1 nuovo' : `${p.overview.newClients} nuovi`} in Partner Center` : ''}
            </span>
            <button className="btn btn--primary btn--sm" onClick={() => void linkAll(toLink)} disabled={!!bulk && bulk.done < bulk.total}>
              {bulk && bulk.done < bulk.total ? (
                <>
                  <LoaderCircle size={13} className="spin" /> {bulk.done}/{bulk.total}
                </>
              ) : (
                <>
                  <Link2 size={13} /> Collega tutti
                </>
              )}
            </button>
          </div>
          {!isPortal && <div className="muted" style={{ fontSize: 12 }}>Dove l’app non ha ancora il consenso si apre una finestra Microsoft: basta «Accetto».</div>}
          <BulkErrors bulk={bulk} />
        </div>
      )}

      <div className="section-head">
        <h2 className="section-title">Clienti e relazioni</h2>
        <span className="muted" style={{ fontSize: 12.5 }}>
          {p.overview ? `Lette da Partner Center ${relative(p.overview.readAt)}` : p.loading ? 'Lettura in corso…' : ''}
        </span>
      </div>

      {rows.length === 0 && !p.loading ? (
        <p className="muted">
          {p.error ? 'Relazioni non disponibili.' : 'Nessuna relazione GDAP. «Nuova richiesta» ne crea una con il modello di ruoli e ti dà il link da mandare al cliente.'}
        </p>
      ) : (
        <>
        <div className="filters">
          <div className="segmented" role="group" aria-label="Filtra i clienti">
            {FILTERS.map(([f, label]) => (
              <button key={f} aria-pressed={shown === f} onClick={() => setFilter(f)} disabled={f !== 'tutti' && !count(f)}>
                {label} <span className="seg-count">{count(f)}</span>
              </button>
            ))}
          </div>
          <label className="search search--inline">
            <Search size={14} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca cliente o relazione" aria-label="Cerca cliente o relazione" />
          </label>
        </div>
        {visible.length === 0 ? (
          <p className="muted">Nessun cliente{needle ? ` per «${q.trim()}»` : ''} in questo elenco.</p>
        ) : (
        <div className="ledger-wrap ledger-wrap--scroll">
          <table className="ledger ledger--fixed gdap">
            <colgroup>
              <col />
              <col style={{ width: 190 }} />
              <col style={{ width: 110 }} />
              <col style={{ width: 168 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Cliente e relazione</th>
                <th>Stato</th>
                <th title="Fine della relazione; «si rinnova» se ha l’estensione automatica">Scadenza</th>
                <th aria-hidden />
              </tr>
            </thead>
            <tbody>
              {visible.map(({ main: r, old, closed, linked }, i) => (
                <RelationRow
                  key={r.id}
                  i={i}
                  r={r}
                  old={old}
                  closed={closed}
                  linked={linked}
                  linking={!!p.linking[r.id]}
                  onLink={canWork ? () => void link(r) : undefined}
                  onRenew={canWork && needsRenewal(r, rows) ? () => setRequest(r) : undefined}
                  onInvite={() => setInvite(r)}
                  onOpen={onOpen}
                />
              ))}
            </tbody>
          </table>
        </div>
        )}
        </>
      )}
      </>
      )}

      {importing && (
        <ImportDialog
          onClose={() => setImporting(false)}
          onDone={() => {
            setImporting(false);
            void loadTodo();
            navigate({ page: 'gdap', tab: 'da-collegare' });
          }}
        />
      )}
      {request && <RequestDialog replaces={request === true ? undefined : request} onClose={() => setRequest(false)} />}
      {invite?.inviteUrl && (
        <InviteDialog name={invite.name} url={invite.inviteUrl} text={inviteText(invite, invite.inviteUrl)} replaces={replacedBy(invite, rows)} onClose={() => setInvite(null)} />
      )}
    </div>
  );
}

function RelationRow({
  r,
  i,
  linked,
  linking,
  onLink,
  onRenew,
  onInvite,
  onOpen,
  old = [],
  closed = [],
}: {
  r: GdapRow;
  old?: GdapRow[];
  closed?: GdapRow[];
  i: number;
  linked: boolean;
  linking: boolean;
  onLink?: () => void;
  onRenew?: () => void;
  onInvite: () => void;
  onOpen: (id: string) => void;
}) {
  const who = nameOf({ main: r, old, closed });
  // relazioni vecchie ancora aperte: con la nuova attiva vanno chiuse, con la nuova in attesa si aspetta
  const oldNames = old.map((x) => `«${x.name}»`).join(', ');
  const oldNote = !old.length ? null : active(r) ? `Da chiudere in Partner Center: ${oldNames}` : `Sostituisce ${oldNames}: chiudila in Partner Center quando questa è collegata`;
  // richiesta senza cliente: Microsoft dice di chi è solo quando qualcuno la accetta
  const expiry = who === UNACCEPTED ? requestExpiry(r) : null;
  const tone = r.problem && r.phase !== 'chiusa' ? 'crit' : r.phase === 'chiusa' ? 'muted' : r.phase === 'attiva' || r.phase === 'in-scadenza' ? (linked ? 'ok' : 'warn') : 'idle';
  return (
    <tr style={{ '--i': i } as React.CSSProperties} className={r.phase === 'chiusa' ? 'gdap__closed' : undefined}>
      <td>
        <div className="who">
          <Monogram name={who} />
          <div className="reg__id">
            <div className="reg__top">
              {r.clientId ? (
                <button className="linkish who__name ellipsis" onClick={() => onOpen(r.clientId!)}>
                  {who}
                </button>
              ) : (
                <span className="who__name ellipsis">{who}</span>
              )}
            </div>
            <div className={`who__sub ellipsis${r.problem && r.phase !== 'chiusa' ? ' txt-crit' : ''}`} title={r.problem ?? r.name}>
              <span className="mono">{r.name}</span>
              {r.problem ? ` · ${r.problem}` : r.extraRoles.length ? ` · anche ${r.extraRoles.join(', ')}` : ''}
            </div>
            {expiry && (
              <div className="who__sub gdap__old ellipsis" title="Non si può annullare: se nessuno la accetta scade da sola 90 giorni dopo la creazione. Il cliente si saprà quando la accetta.">
                Creata il {day(r.createdAt!)}, scade da sola il {day(expiry)}
              </div>
            )}
            {(oldNote || closed.length > 0) && (
              <div className="who__sub gdap__old ellipsis" title={[oldNote, closed.length ? `Chiuse: ${closed.map((x) => x.name).join(', ')}` : null].filter(Boolean).join(' · ')}>
                {oldNote && <span className={active(r) ? 'txt-warn' : undefined}>{oldNote}</span>}
                {oldNote && closed.length > 0 && ' · '}
                {closed.length > 0 && (closed.length === 1 ? `1 relazione chiusa` : `${closed.length} relazioni chiuse`)}
              </div>
            )}
          </div>
        </div>
      </td>
      <td>
        {/* in tabella l'etichetta corta (una riga sola), quella intera al passaggio del mouse */}
        <span className={`gdap__phase gdap__phase--${tone}`} title={linked ? 'collegato' : PHASE_LABEL[r.phase]}>
          {linked ? 'collegato' : r.phase === 'in-attesa' ? 'in attesa' : PHASE_LABEL[r.phase]}
        </span>
      </td>
      <td className="cell-small">
        {r.autoExtend ? <span title={r.endAt ? `Fine attuale ${day(r.endAt)}, poi +6 mesi` : undefined}>si rinnova</span> : r.endAt ? <span className={r.phase !== 'chiusa' && r.daysLeft !== null && r.daysLeft <= 30 ? 'txt-warn mono' : 'mono'}>{day(r.endAt)}</span> : <span className="placeholder-dash">—</span>}
      </td>
      <td>
        {/* il flex sta dentro la cella: su un <td> lo toglierebbe dalla tabella (bordi e altezza sfasati) */}
        <div className="gdap__actions">
          {r.inviteUrl && (
            <button className="btn btn--sm" onClick={onInvite} title="Il link e il testo della mail da mandare al cliente">
              <Send size={13} /> Invito
            </button>
          )}
          {onLink && (r.phase === 'attiva' || r.phase === 'in-scadenza') && !linked && !r.missingAppRoles.length && (
            <button className="btn btn--sm btn--primary" onClick={onLink} disabled={linking} title={linking ? LINK_WAIT : undefined}>
              {linking ? <LoaderCircle size={13} className="spin" /> : <Link2 size={13} />} {linking ? 'Collego…' : 'Collega'}
            </button>
          )}
          {onRenew && (
            <button className="btn btn--sm" onClick={onRenew} title="Una relazione nuova con i ruoli dell’app, che potrà accettare solo questo cliente">
              <Plus size={13} /> Nuova relazione
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

function PartnerStrip({ status }: { status: PartnerStatus }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <div className="syncall">
      <div className="syncall__row">
        <span>
          {isPortal ? 'Account di servizio' : 'Account partner'} <b className="mono">{status.upn}</b>
          {status.group ? (
            <>
              {' '}
              · ruoli al gruppo <b>{status.group.name}</b>
            </>
          ) : (
            <span className="txt-warn"> · gruppo «{GDAP_GROUP}» non trovato nel tenant CSP</span>
          )}
          {status.renewedAt && <span className="muted"> · accesso rinnovato {relative(status.renewedAt)}</span>}
        </span>
        {isPortal ? (
          <button className="btn btn--sm btn--ghost" onClick={() => window.dispatchEvent(new Event(OPEN_ADMIN))} title="Account di servizio e membri del gruppo: pagina Amministrazione">
            <ShieldCheck size={13} /> Amministrazione
          </button>
        ) : (
        <span className="panel__actions" style={{ margin: 0 }}>
          <button className="btn btn--sm" onClick={() => void connectPartner()} title="Rifà l’accesso, anche con un altro account">
            <LogIn size={13} /> Ricollega
          </button>
          <button
            className="btn btn--sm btn--ghost"
            disabled={busy}
            onClick={async () => {
              if (!window.confirm('Scollegare l’account partner? I clienti aperti via GDAP andranno ricollegati.')) return;
              setBusy(true);
              const r = await disconnectPartner();
              setBusy(false);
              toast(r.ok ? 'ok' : 'err', r.ok ? 'Account partner scollegato' : r.error);
            }}
          >
            Scollega
          </button>
        </span>
        )}
      </div>
      {status.error && <div className="txt-warn" style={{ fontSize: 12.5 }}>{status.error}</div>}
    </div>
  );
}

function ConnectPartner({ connecting, error, canConnect }: { connecting: boolean; error: string | null; canConnect: boolean }) {
  const toast = useToast();
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow">Partner · GDAP</div>
          <h1 className="page-title" style={{ marginTop: 10 }}>
            Accesso <em>partner</em>
          </h1>
        </div>
      </header>
      <div className="grid-2">
        <section>
          <ol className="steps">
            <li>
              <b>Account partner</b>
              <p>
                {isPortal
                  ? 'Un amministratore del portale collega l’account di servizio del tenant CSP dalla pagina Amministrazione (nella barra laterale): da lì il portale lavora su tutti i clienti con la relazione GDAP.'
                  : 'Entra con il tuo account del tenant CSP (Agente amministratore in Partner Center): da lì l’app apre tutti i clienti con la relazione GDAP, senza un login per cliente.'}
              </p>
            </li>
            <li>
              <b>Relazioni</b>
              <p>L’app legge le relazioni da Partner Center, ti dice quali clienti collegare e crea le richieste nuove con il link da mandare.</p>
            </li>
            <li>
              <b>Gruppo</b>
              <p>
                I ruoli di ogni relazione vanno al gruppo di sicurezza <span className="mono">{GDAP_GROUP}</span> del tenant CSP, che deve contenere l’account.
              </p>
            </li>
          </ol>
          {error && <p className="txt-warn">{error}</p>}
          {canConnect && (
          <div className="panel__actions">
            <button
              className="btn btn--primary"
              disabled={connecting}
              onClick={async () => {
                const r = await connectPartner();
                if (!r.ok && r.code !== 'cancelled') toast('err', r.error);
              }}
            >
              {connecting ? <LoaderCircle size={15} className="spin" /> : <LogIn size={15} />}{' '}
              {connecting ? 'In attesa dell’accesso…' : isPortal ? 'Collega l’account di servizio' : 'Collega l’account partner'}
            </button>
          </div>
          )}
        </section>
      </div>
    </div>
  );
}

/** Nuova richiesta di relazione: per un cliente nuovo (nome) o per uno già nell'app (clientId). */
export function RequestDialog({ client, replaces, onClose }: { client?: Client; replaces?: GdapRow; onClose: () => void }) {
  const [name, setName] = useState(client?.name ?? replaces?.clientName ?? replaces?.customerName ?? '');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ url: string; text: string; name: string } | null>(null);
  const submit = async () => {
    if ((!client && !name.trim()) || working) return;
    setWorking(true);
    setError(null);
    const r = await requestRelationship(
      client ? { name: client.name, clientId: client.id } : replaces?.customerTenantId ? { name: name.trim(), tenantId: replaces.customerTenantId } : { name: name.trim() },
    );
    setWorking(false);
    if (r.ok) setDone({ url: r.data.relationship.inviteUrl ?? '', text: r.data.text, name: r.data.relationship.name });
    else setError(r.error);
  };
  if (done) return <InviteDialog {...done} title="Richiesta pronta" replaces={replaces} onClose={onClose} />;
  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            Annulla
          </button>
          <button className="btn btn--primary" onClick={submit} disabled={(!client && !name.trim()) || working}>
            {working ? <LoaderCircle size={15} className="spin" /> : <Send size={15} />} Crea la richiesta
          </button>
        </>
      }
    >
      <h2 className="modal__title">{replaces ? `Nuova relazione al posto di «${replaces.name}»` : `Richiesta GDAP${client ? ` per ${client.name}` : ''}`}</h2>
      <p className="modal__text">
        Crea in Partner Center una relazione con il modello WinTech: 10 ruoli (niente Amministratore globale), due anni, rinnovo automatico di 6 mesi. Ti dà il link da mandare al
        cliente.{client?.tenantId || replaces ? ' La potrà accettare solo il tenant di questo cliente.' : ''}
        {replaces && ' Quella vecchia resta com’è finché non la chiudi tu: Microsoft non permette di cambiare i ruoli di una relazione.'}
      </p>
      {!client && (
        <label className="field">
          <span className="field__label">Nome del cliente</span>
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder="es. Studio Rossi" maxLength={80} />
          <span className="field__hint">Diventa anche il nome della relazione, «nomecliente-wintech», che il cliente vede in Microsoft 365.</span>
        </label>
      )}
      {error && <p className="txt-crit">{error}</p>}
    </Modal>
  );
}

/** Link e testo della mail di una relazione in attesa: subito dopo la richiesta, o di nuovo dalla tabella. */
function InviteDialog({ name, url, text, title, replaces, onClose }: { name: string; url: string; text: string; title?: string; replaces?: GdapRow; onClose: () => void }) {
  return (
    <Modal
      onClose={onClose}
      footer={
        <button className="btn btn--primary" onClick={onClose}>
          Fatto
        </button>
      }
    >
      <h2 className="modal__title">{title ?? `Invito per «${name}»`}</h2>
      <p className="modal__text">
        La relazione <span className="mono">{name}</span> aspetta il cliente: manda il link a un suo Amministratore globale. Il link vale una volta sola, quindi va solo a lui.
        Quando l’ha accettata, «Collega» nella pagina GDAP fa il resto.
        {replaces && (
          <>
            {' '}
            Poi chiudi la vecchia <span className="mono">{replaces.name}</span> in Partner Center (Clienti › il cliente › Relazioni amministrative).
          </>
        )}
      </p>
      <div className="field">
        <span className="field__label">Link per il cliente</span>
        <div className="mono selectable gdap__link">{url}</div>
        <div className="panel__actions">
          <CopyTextButton value={url} label="Copia link" />
          <CopyTextButton value={text} label="Copia testo della mail" />
        </div>
      </div>
    </Modal>
  );
}
