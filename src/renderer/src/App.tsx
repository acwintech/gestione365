import { useEffect, useState } from 'react';
import { Sidebar } from '@/components/Sidebar';
import { useAppState, useThemeAttr } from '@/lib/store';
import { api, isMock } from '@/lib/api';
import { isPortal, OPEN_ADMIN, usePortalUser } from '@/lib/portal';
import { Ticker } from '@/components/Ticker';
import { Overview } from '@/views/Overview';
import { Gdap, RequestDialog } from '@/views/Gdap';
import { useToast } from '@/components/toasts';
import { AdminPage } from '@/views/PortalUsers';
import { loadPartner } from '@/lib/partner';
import { ClientView, type TabKey } from '@/views/ClientView';
import { NameDialog, RemoveDialog, SettingsDialog, ThresholdsDialog } from '@/views/Dialogs';
import { Setup } from '@/views/Setup';
import { forgetClient, refreshSummaries } from '@/lib/mailboxes';
import { forgetTenant, refreshTenantSummaries } from '@/lib/tenant';
import { OPEN_TAB } from '@/lib/console';

type Dialog = { kind: 'new' } | { kind: 'gdap'; id: string } | { kind: 'rename'; id: string } | { kind: 'remove'; id: string } | { kind: 'thresholds'; id: string } | { kind: 'settings' } | null;

export function App() {
  const state = useAppState();
  // nel portale, al ritorno dal consenso Microsoft (?cliente=…&consenso=…) si riapre la scheda del cliente
  const [selected, setSelected] = useState<string | null>(() => (isPortal ? new URLSearchParams(window.location.search).get('cliente') : null));
  const [tab, setTab] = useState<TabKey>('panoramica');
  const [dialog, setDialog] = useState<Dialog>(null);
  /** La pagina al posto di «Tutti i clienti»: accesso partner (GDAP) o, nel portale, Amministrazione. Un cliente selezionato ha la precedenza. */
  // nel portale, al ritorno dalle pagine Microsoft dell'accesso partner (?partner=…) si riapre la pagina GDAP
  const [page, setPage] = useState<'tutti' | 'gdap' | 'admin'>(() => (isPortal && new URLSearchParams(window.location.search).has('partner') ? 'gdap' : 'tutti'));
  const me = usePortalUser();
  const toast = useToast();
  useThemeAttr(state.theme);
  useEffect(() => {
    const outcome = isPortal ? new URLSearchParams(window.location.search).get('consenso') : null;
    if (!outcome) return;
    // l'esito dell'accesso sta sulla scheda: qui solo quello del consenso
    if (outcome === 'ok') toast('ok', 'Consenso amministratore concesso');
    else toast('err', 'Microsoft non ha dato il consenso: il motivo è nel registro del portale');
    window.history.replaceState(null, '', window.location.pathname);
  }, [toast]);
  useEffect(() => {
    void refreshSummaries();
    void refreshTenantSummaries();
    // relazioni GDAP all'avvio: la barra laterale dice subito se ci sono clienti nuovi o relazioni da sistemare
    void loadPartner();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey && e.key.toLowerCase() === 'n' && !isPortal) {
        e.preventDefault();
        setDialog({ kind: 'new' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // «Sistema» accanto a un problema: porta alla scheda (la Console) del cliente
  useEffect(() => {
    const onOpen = (e: Event) => {
      const { clientId, tab: t } = (e as CustomEvent<{ clientId: string; tab: TabKey }>).detail;
      setSelected(clientId);
      setTab(t);
    };
    window.addEventListener(OPEN_TAB, onOpen);
    return () => window.removeEventListener(OPEN_TAB, onOpen);
  }, []);

  // lo scudo in basso nel portale: pagina Amministrazione
  useEffect(() => {
    const onAdmin = () => {
      setSelected(null);
      setPage('admin');
    };
    window.addEventListener(OPEN_ADMIN, onAdmin);
    return () => window.removeEventListener(OPEN_ADMIN, onAdmin);
  }, []);

  if (!state.info || !state.clients) return null; // caricamento: pochi ms, niente spinner
  if (!state.info.clientId) return <Setup onSave={state.setClientId} />;

  const clients = state.clients;
  const client = clients.find((c) => c.id === selected) ?? null;
  const dialogClient = dialog && 'id' in dialog ? clients.find((c) => c.id === dialog.id) : undefined;
  const open = (id: string | null) => {
    // la modalità modifica della console non sopravvive al cambio di cliente
    if (selected && selected !== id) void api.console.setMode(selected, 'read');
    setSelected(id);
    setTab('panoramica');
    setPage('tutti');
  };

  return (
    <div className="app">
      <Sidebar
        clients={clients}
        selected={client?.id ?? null}
        onSelect={open}
        page={client ? null : page}
        onGdap={() => (open(null), setPage('gdap'))}
        onAdmin={isPortal && me?.role === 'admin' ? () => (open(null), setPage('admin')) : undefined}
        onNew={() => setDialog({ kind: 'new' })}
        onSettings={() => setDialog({ kind: 'settings' })}
        theme={state.theme}
        onTheme={state.setTheme}
      />

      <main className="main">
        <div className="main__bar drag">
          <Ticker clients={clients} onOpen={open} />
          {isMock && <span className="badge bar-badge no-drag">Anteprima · dati di esempio</span>}
        </div>
        <div className="main__scroll">
          {client ? (
            <ClientView
              client={client}
              state={state}
              tab={tab}
              onTab={setTab}
              onRename={() => setDialog({ kind: 'rename', id: client.id })}
              onRemove={() => setDialog({ kind: 'remove', id: client.id })}
              onThresholds={() => setDialog({ kind: 'thresholds', id: client.id })}
              onGdapRequest={() => setDialog({ kind: 'gdap', id: client.id })}
            />
          ) : page === 'gdap' ? (
            <Gdap clients={clients} onOpen={open} />
          ) : page === 'admin' && me?.role === 'admin' ? (
            <AdminPage me={me.upn} />
          ) : (
            <Overview clients={clients} onOpen={open} onNew={() => setDialog({ kind: 'new' })} />
          )}
        </div>
      </main>

      {dialog?.kind === 'new' && (
        <NameDialog
          title="Nuovo cliente"
          text={
            isPortal
              ? 'Nel portale i clienti si aprono con l’account di servizio GDAP: serve la relazione attiva e il tenant del cliente. Solo per gli amministratori.'
              : 'Dagli un nome, poi collegalo con l’account di un suo amministratore o, se c’è la relazione GDAP, con l’account partner. Senza relazione: ⋯ › Richiedi relazione GDAP.'
          }
          cta="Aggiungi"
          withTenant
          onClose={() => setDialog(null)}
          onSubmit={async (name, tenant) => {
            const c = await state.add(name, tenant);
            if (c) {
              setDialog(null);
              open(c.id);
            }
          }}
        />
      )}
      {dialog?.kind === 'gdap' && dialogClient && <RequestDialog client={dialogClient} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'rename' && dialogClient && (
        <NameDialog
          title="Rinomina cliente"
          text="Cambia solo l’etichetta in questa app."
          initial={dialogClient.name}
          cta="Salva"
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            await state.rename(dialogClient.id, name);
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'remove' && dialogClient && (
        <RemoveDialog
          client={dialogClient}
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            if (await state.remove(dialogClient.id)) (forgetClient(dialogClient.id), forgetTenant(dialogClient.id), open(null));
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'thresholds' && dialogClient && (
        <ThresholdsDialog
          client={dialogClient}
          onClose={() => setDialog(null)}
          onSave={async (values) => {
            const failed = await state.setThresholds(dialogClient.id, values);
            if (!failed) setDialog(null);
            return failed;
          }}
        />
      )}
      {dialog?.kind === 'settings' && (
        <SettingsDialog info={state.info} theme={state.theme} onTheme={state.setTheme} textSize={state.textSize} onTextSize={state.setTextSize} onClientId={state.setClientId} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}
