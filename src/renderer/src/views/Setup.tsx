import { ClientIdField } from './Dialogs';

/** Primo avvio: senza client ID dell'app Entra non si può collegare nessun cliente. */
export function Setup({ onSave }: { onSave: (v: string) => Promise<string | null> }) {
  return (
    <div className="setup">
      <div className="setup__art drag">
        <div className="wordmark" style={{ padding: 0 }}>
          <span className="wordmark__name">Gestione</span>
          <span className="wordmark__num">365</span>
        </div>
        <h1 className="setup__big">
          Tutti i tuoi tenant,
          <br />
          <span>un registro</span> solo.
        </h1>
        <p className="muted" style={{ maxWidth: '42ch', fontSize: 13 }}>
          Caselle, archiviazione, licenze e configurazione di ogni cliente Microsoft 365, con un accesso per cliente e i
          portali già autenticati.
        </p>
      </div>
      <div className="setup__form">
        <div>
          <div className="eyebrow">Primo avvio</div>
          <h2 className="modal__title" style={{ margin: '10px 0 8px', fontSize: 30 }}>
            Collega l’app a Entra
          </h2>
          <p className="modal__text">
            Incolla l’ID dell’app «Gestione 365» registrata nel tuo tenant aziendale. Se non l’hai ancora registrata,
            segui <span className="mono">docs/registrazione-app-entra.md</span>.
          </p>
          <ClientIdField onSave={onSave} cta="Inizia" />
        </div>
      </div>
    </div>
  );
}
