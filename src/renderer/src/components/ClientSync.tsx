// L'aggiornamento di un cliente, uno solo: caselle, licenze e tenant insieme (sul server e nell'app restano due letture
// indipendenti). Il pulsante sta nell'intestazione della scheda, l'avanzamento sotto, visibile da ogni scheda.
import { Clock, LoaderCircle, RefreshCw, Square, TriangleAlert } from 'lucide-react';
import type { Client } from '@shared/types';
import { duration } from '@/lib/format';
import { cancelSync, progressText, syncMailboxes, useMailboxes } from '@/lib/mailboxes';
import { cancelTenantSync, syncTenant, TENANT_PHASES, tenantProgressText, useTenant } from '@/lib/tenant';
import { useToast } from './toasts';

const CANCELLED = 'Aggiornamento annullato';

function useClientSync(id: string) {
  const m = useMailboxes();
  const t = useTenant();
  const mine = { mailboxes: !!m.syncing[id], tenant: !!t.syncing[id] };
  const remote = { mailboxes: m.remote[id], tenant: t.remote[id] };
  return {
    mine: mine.mailboxes || mine.tenant,
    /** chi lo sta aggiornando, se non siamo noi (portale) */
    by: remote.mailboxes ?? remote.tenant ?? null,
    mailboxes: mine.mailboxes || !!remote.mailboxes,
    tenant: mine.tenant || !!remote.tenant,
    mp: m.progress[id],
    tp: t.progress[id],
  };
}

export function ClientSyncButton({ client }: { client: Client }) {
  const toast = useToast();
  const s = useClientSync(client.id);
  const run = async () => {
    const started = Date.now();
    const [m, t] = await Promise.all([syncMailboxes(client.id), syncTenant(client.id)]);
    if (!m.ok && m.error !== CANCELLED) toast('err', `Caselle: ${m.error}`);
    if (!t.ok && t.error !== CANCELLED) toast('err', `Licenze e tenant: ${t.error}`);
    if (m.ok && t.ok) toast('ok', `${client.name} aggiornato in ${duration(Date.now() - started)}: ${m.data.summary.total === 1 ? '1 casella' : `${m.data.summary.total} caselle`}, licenze e tenant`);
    else if (m.ok) toast('ok', 'Caselle aggiornate');
    else if (t.ok) toast('ok', 'Licenze e tenant aggiornati');
  };
  if (s.mine)
    return (
      <button
        className="btn"
        title="Annulla l’aggiornamento"
        onClick={() => {
          void cancelSync(client.id);
          void cancelTenantSync(client.id);
        }}
      >
        <LoaderCircle size={14} className="spin" /> Annulla <Square size={11} style={{ opacity: 0.6 }} />
      </button>
    );
  if (s.by)
    return (
      <button className="btn" disabled title={`Lo sta aggiornando ${s.by}: i dati nuovi arrivano da soli`}>
        <LoaderCircle size={14} className="spin" /> In aggiornamento
      </button>
    );
  const off = client.status !== 'collegato';
  return (
    <button className="btn btn--primary" onClick={() => void run()} disabled={off} title={off ? 'Collega prima il cliente' : 'Legge caselle, licenze, impostazioni e DNS del tenant'}>
      <RefreshCw size={14} /> Aggiorna
    </button>
  );
}

/** Avanzamento dell'aggiornamento in corso, nostro o di un altro operatore. */
export function ClientSyncStrip({ client }: { client: Client }) {
  const s = useClientSync(client.id);
  if (!s.mailboxes && !s.tenant) return null;
  // le caselle sono la parte lunga: la barra segue loro finché ci sono
  const pct = s.mailboxes
    ? s.mp?.phase === 'caselle' && s.mp.total
      ? (s.mp.done / s.mp.total) * 100
      : 4
    : ((s.tp ? TENANT_PHASES.indexOf(s.tp.phase) + 1 : 0) / (TENANT_PHASES.length + 1)) * 100;
  return (
    <section className="syncall" aria-live="off">
      <span className="term">
        <span className="term__caret">&gt;</span> {[s.mailboxes && progressText(s.mp), s.tenant && tenantProgressText(s.tp)].filter(Boolean).join(' · ')}
        {s.mailboxes && s.mp?.phase === 'caselle' && s.mp.current && <span className="muted"> · {s.mp.current}</span>}
        {!s.mine && s.by && <span className="muted"> · lanciato da {s.by}</span>}
      </span>
      <span className="progress syncall__bar" aria-hidden>
        <span style={{ width: `${pct}%` }} />
      </span>
    </section>
  );
}

/** Modifiche appena fatte che Microsoft non mostra ancora (core/pending.ts). */
export function PendingStrip({ client }: { client: Client }) {
  const all = useTenant().data[client.id]?.pending ?? [];
  const wait = all.filter((c) => !c.late);
  const late = all.filter((c) => c.late);
  const list = (x: typeof all) => x.map((c) => c.label).join(', ');
  return (
    <>
      {wait.length > 0 && (
        <p className="pending" role="status">
          <Clock size={14} />
          <span>
            <b>In conferma:</b> {list(wait)}. {wait.length === 1 ? 'È fatta' : 'Sono fatte'}, Microsoft {wait.length === 1 ? 'la mostra' : 'le mostra'} entro qualche minuto: il controllo è automatico.
          </span>
        </p>
      )}
      {late.length > 0 && (
        <p className="pending pending--late" role="status">
          <TriangleAlert size={14} />
          <span>
            <b>Non risulta ancora:</b> {list(late)}. Dopo 10 minuti Microsoft non {late.length === 1 ? 'la mostra' : 'le mostra'}: controlla in Entra, poi «Aggiorna».
          </span>
        </p>
      )}
    </>
  );
}
