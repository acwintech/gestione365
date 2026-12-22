import { ADMIN_ACCESS_ERROR } from '@core/admins';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Menu as MenuIcon } from 'lucide-react';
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
import { ClientView } from '@/views/ClientView';
import { navigate, settleUrl, useRoute, type TabKey } from '@/lib/route';
import { useRoom } from '@/lib/room';
import { listenRemote } from '@/lib/remote';
import { NameDialog, RemoveDialog, SettingsDialog, ThresholdsDialog } from '@/views/Dialogs';
import { Setup } from '@/views/Setup';
import { forgetClient, refreshSummaries } from '@/lib/mailboxes';
import { forgetTenant, refreshTenantSummaries } from '@/lib/tenant';
import { OPEN_TAB } from '@/lib/console';

type Dialog = { kind: 'new' } | { kind: 'gdap'; id: string } | { kind: 'rename'; id: string } | { kind: 'remove'; id: string } | { kind: 'thresholds'; id: string } | { kind: 'settings' } | null;

export function App() {
  const state = useAppState();
  // pagina, cliente e scheda: nel portale sono l'indirizzo, compresi i ritorni da Microsoft (lib/route.ts)
  const route = useRoute();
  const selected = route.page === 'cliente' ? route.id : null;
  // con poco spazio la barra laterale è fuori dallo schermo e si apre col pulsante
  const { nav } = useRoom();
  const [navOpen, setNavOpen] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const me = usePortalUser();
  const toast = useToast();
  useThemeAttr(state.theme);
  useEffect(() => {
    const outcome = isPortal ? new URLSearchParams(window.location.search).get('consenso') : null;
    if (!outcome) return;
    // l'esito dell'accesso sta sulla scheda: qui solo quello del consenso
    if (outcome === 'ok') toast('ok', 'Consenso amministratore concesso');
    else toast('err', 'Microsoft non ha dato il consenso: il motivo è nel registro del portale');
    settleUrl();
  }, [toast]);
  // ritorno dall'accesso con un amministratore del cliente: se è riuscito il pannello Amministratori apre la finestra
  useEffect(() => {
    const outcome = isPortal ? new URLSearchParams(window.location.search).get('accesso') : null;
    if (!outcome) return;
    if (outcome !== 'ok') toast('err', ADMIN_ACCESS_ERROR[outcome as keyof typeof ADMIN_ACCESS_ERROR] ?? ADMIN_ACCESS_ERROR.errore);
    settleUrl();
  }, [toast]);
  useEffect(() => {
    void refreshSummaries();
    void refreshTenantSummaries();
    // relazioni GDAP all'avvio: la barra laterale dice subito se ci sono clienti nuovi o relazioni da sistemare
    void loadPartner();
    return listenRemote();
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
      navigate({ page: 'cliente', id: clientId, tab: t });
    };
    window.addEventListener(OPEN_TAB, onOpen);
    return () => window.removeEventListener(OPEN_TAB, onOpen);
  }, []);

  // lo scudo in basso nel portale: pagina Amministrazione
  useEffect(() => {
    const onAdmin = () => navigate({ page: 'admin' });
    window.addEventListener(OPEN_ADMIN, onAdmin);
    return () => window.removeEventListener(OPEN_ADMIN, onAdmin);
  }, []);

  // cambiando cliente o pagina (anche con Indietro): si riparte dall'alto, la barra si richiude, e la modalità modifica
  // della Console non resta accesa sul cliente di prima
  const page = route.page;
  useEffect(() => {
    scroll.current?.scrollTo(0, 0);
    setNavOpen(false);
    if (selected) return () => void api.console.setMode(selected, 'read');
  }, [selected, page]);

  const name = state.clients?.find((c) => c.id === selected)?.name;
  const tab = route.page === 'cliente' ? route.tab : 'panoramica';
  useEffect(() => {
    if (!isPortal) return;
    const where = name ? `${name}${tab === 'panoramica' ? '' : ` · ${tab[0]!.toUpperCase()}${tab.slice(1)}`}` : page === 'gdap' ? 'Accesso partner' : page === 'admin' ? 'Amministrazione' : null;
    document.title = where ? `${where} — Gestione 365` : 'Gestione 365';
  }, [name, tab, page]);

  // un indirizzo che non vale (cliente tolto, Amministrazione senza esserlo): si va al registro
  const gone = !!state.clients && ((!!selected && !name) || (page === 'admin' && !!me && me.role !== 'admin'));
  useEffect(() => {
    if (gone) navigate({ page: 'tutti' }, true);
  }, [gone]);

  const search = useCallback(() => setNavOpen(nav), [nav]);
  useEffect(() => {
    if (!navOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setNavOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navOpen]);

  if (!state.info || !state.clients) return null; // caricamento: pochi ms, niente spinner
  if (!state.info.clientId) return <Setup onSave={state.setClientId} />;

  const clients = state.clients;
  const client = clients.find((c) => c.id === selected) ?? null;
  const dialogClient = dialog && 'id' in dialog ? clients.find((c) => c.id === dialog.id) : undefined;
  const open = (id: string | null) => {
    setNavOpen(false);
    navigate(id ? { page: 'cliente', id, tab: 'panoramica' } : { page: 'tutti' });
  };

  return (
    <div className={`app${nav && navOpen ? ' app--nav' : ''}`}>
      <Sidebar
        clients={clients}
        selected={client?.id ?? null}
        onSelect={open}
        page={page === 'cliente' ? null : page}
        onGdap={() => (setNavOpen(false), navigate({ page: 'gdap' }))}
        onAdmin={isPortal && me?.role === 'admin' ? () => (setNavOpen(false), navigate({ page: 'admin' })) : undefined}
        onNew={() => setDialog({ kind: 'new' })}
        onSettings={() => setDialog({ kind: 'settings' })}
        onSearch={search}
        theme={state.theme}
        onTheme={state.setTheme}
      />

      {nav && navOpen && <div className="nav-veil" onClick={() => setNavOpen(false)} aria-hidden />}

      <main className="main" inert={nav && navOpen}>
        <div className="main__bar drag">
          {nav && (
            <button className="btn btn--ghost btn--icon no-drag nav-open" onClick={() => setNavOpen(true)} aria-label="Apri l’elenco dei clienti" aria-expanded={navOpen} aria-controls="barra">
              <MenuIcon size={18} />
            </button>
          )}
          <Ticker clients={clients} onOpen={open} />
          {isMock && <span className="badge bar-badge no-drag">Anteprima · dati di esempio</span>}
        </div>
        <div className="main__scroll" ref={scroll}>
          {client ? (
            <ClientView
              client={client}
              state={state}
              tab={tab}
              onTab={(t) => navigate({ page: 'cliente', id: client.id, tab: t })}
              onRename={() => setDialog({ kind: 'rename', id: client.id })}
              onRemove={() => setDialog({ kind: 'remove', id: client.id })}
              onThresholds={() => setDialog({ kind: 'thresholds', id: client.id })}
              onGdapRequest={() => setDialog({ kind: 'gdap', id: client.id })}
            />
          ) : page === 'gdap' ? (
            <Gdap clients={clients} onOpen={open} tab={route.page === 'gdap' ? route.tab : undefined} />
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
