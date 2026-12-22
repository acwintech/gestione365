import { useState } from 'react';
import { CircleCheck, CircleAlert, Monitor, Moon, Sun } from 'lucide-react';
import { TEXT_SIZES, type AppInfo, type Client, type Theme, type Thresholds } from '@shared/types';
import { isPortal, PORTAL_TEXT_SIZES } from '@/lib/portal';
import { DEFAULT_THRESHOLDS } from '@core/mailboxes';
import { Modal } from '@/components/ui';

export function NameDialog({
  title,
  text,
  initial = '',
  cta,
  withTenant = false,
  onSubmit,
  onClose,
}: {
  title: string;
  text: string;
  initial?: string;
  cta: string;
  /** Campo facoltativo per il tenant del cliente (accesso con l'account partner, GDAP). */
  withTenant?: boolean;
  onSubmit: (name: string, tenant?: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [tenant, setTenant] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    await onSubmit(name.trim(), tenant.trim() || undefined);
    setSaving(false);
  };
  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            Annulla
          </button>
          <button className="btn btn--primary" onClick={submit} disabled={!name.trim() || saving}>
            {cta}
          </button>
        </>
      }
    >
      <h2 className="modal__title">{title}</h2>
      <p className="modal__text">{text}</p>
      <label className="field">
        <span className="field__label">Nome del cliente</span>
        <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder="es. Studio Rossi" maxLength={80} />
        <span className="field__hint">È solo un’etichetta per te: il nome ufficiale del tenant arriva da Microsoft al collegamento.</span>
      </label>
      {withTenant && (
        <label className="field">
          <span className="field__label">Tenant del cliente · facoltativo</span>
          <input className="input" value={tenant} onChange={(e) => setTenant(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder="es. studiorossi.onmicrosoft.com" maxLength={260} spellCheck={false} />
          <span className="field__hint">Solo per entrare con l’account partner (GDAP): un dominio del cliente o l’ID del suo tenant. Vuoto, si collega con l’account di un suo amministratore.</span>
        </label>
      )}
    </Modal>
  );
}

export function RemoveDialog({ client, onConfirm, onClose }: { client: Client; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [working, setWorking] = useState(false);
  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onClose}>
            Annulla
          </button>
          <button
            className="btn btn--danger"
            disabled={working}
            onClick={async () => {
              setWorking(true);
              await onConfirm();
            }}
          >
            Rimuovi {client.name}
          </button>
        </>
      }
    >
      <h2 className="modal__title">Rimuovere {client.name}?</h2>
      <p className="modal__text">
        {isPortal
          ? 'Cancella il cliente dal portale, per tutti gli utenti, con i dati letti, lo storico, le note e il registro della sua Console.'
          : 'Cancella da questo Mac i token di accesso, la sessione dei portali, i dati letti, lo storico e il registro della Console di questo cliente.'}{' '}
        Non si può annullare. Nel tenant del cliente non cambia nulla: l’app resta approvata finché non la rimuove da Entra →
        Applicazioni aziendali.
      </p>
    </Modal>
  );
}

const THRESHOLD_FIELDS: [keyof Thresholds, string][] = [
  ['warn', 'Attenzione da (%)'],
  ['crit', 'Critico da (%)'],
  ['elcMaxDays', 'Archiviazione ferma dopo (giorni)'],
  ['inactiveDays', 'Inattivo dopo (giorni)'],
  ['fillDays', 'Si riempie presto: entro (giorni)'],
];

/** Soglie di valutazione di un cliente. `onSave` restituisce l'errore da mostrare, o null se è andata (null come valori = predefinite). */
export function ThresholdsDialog({ client, onSave, onClose }: { client: Client; onSave: (values: Thresholds | null) => Promise<string | null>; onClose: () => void }) {
  const base = client.thresholds ?? DEFAULT_THRESHOLDS;
  // solo i campi toccati: gli altri restano quelli in vigore
  const [typed, setTyped] = useState<Partial<Record<keyof Thresholds, string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = Object.keys(typed).length > 0;

  const save = async (values: Thresholds | null) => {
    setSaving(true);
    const failed = await onSave(values);
    // se è andata il dialogo si chiude da fuori
    if (failed) {
      setError(failed);
      setSaving(false);
    }
  };
  const submit = () => {
    if (!dirty || saving) return;
    const values = { ...base };
    // un campo vuoto non è «lascia com'era»: lo decide (e lo dice) chi valida
    for (const [k, v] of Object.entries(typed) as [keyof Thresholds, string][]) values[k] = v.trim() === '' ? NaN : Number(v);
    void save(values);
  };

  return (
    <Modal
      onClose={onClose}
      footer={
        <>
          <button className="btn btn--ghost" style={{ marginRight: 'auto' }} onClick={() => save(null)} disabled={saving || !client.thresholds}>
            Ripristina predefinite
          </button>
          <button className="btn btn--ghost" onClick={onClose}>
            Annulla
          </button>
          <button className="btn btn--primary" onClick={submit} disabled={!dirty || saving}>
            Salva
          </button>
        </>
      }
    >
      <h2 className="modal__title">Soglie di {client.name}</h2>
      <p className="modal__text">
        Decidono quando una casella o un utente vengono segnalati. Valgono solo per questo cliente
        {client.thresholds ? ': ora sono personalizzate.' : ': ora sono quelle predefinite.'}
      </p>
      <div className="thresholds">
        {THRESHOLD_FIELDS.map(([k, label], i) => (
          <label key={k}>
            <span>{label}</span>
            <input
              className="input mono"
              type="number"
              inputMode="numeric"
              step={1}
              autoFocus={i === 0}
              value={typed[k] ?? base[k]}
              placeholder={String(DEFAULT_THRESHOLDS[k])}
              onChange={(e) => (setTyped({ ...typed, [k]: e.target.value }), setError(null))}
              onKeyDown={(e) => e.key === 'Enter' && submit()}
            />
          </label>
        ))}
      </div>
      {error && (
        <div className="field__error" role="alert">
          {error}
        </div>
      )}
    </Modal>
  );
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ClientIdField({ initial, onSave, cta }: { initial?: string; onSave: (v: string) => Promise<string | null>; cta: string }) {
  const [v, setV] = useState(initial ?? '');
  const [err, setErr] = useState<string | null>(null);
  const valid = GUID.test(v.trim());
  return (
    <>
      <label className="field">
        <span className="field__label">ID applicazione (client)</span>
        <input className="input mono" value={v} onChange={(e) => (setV(e.target.value), setErr(null))} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" spellCheck={false} />
        <span className="field__hint">Dalla pagina Panoramica dell’app «Gestione 365» in Entra → Registrazioni app.</span>
        {err && <div className="field__error">{err}</div>}
      </label>
      <button className="btn btn--primary" disabled={!valid || v.trim() === initial} onClick={async () => setErr(await onSave(v))}>
        {cta}
      </button>
    </>
  );
}

const THEMES: [Theme, string, typeof Sun][] = [
  ['system', 'Sistema', Monitor],
  ['light', 'Chiaro', Sun],
  ['dark', 'Scuro', Moon],
];

const TEXT_SIZE_LABEL: Record<number, string> = { 1: 'Normale', 1.1: 'Grande', 1.2: 'Più grande', 1.35: 'Molto grande', 1.5: 'Massimo' };
const textSizes: readonly number[] = isPortal ? PORTAL_TEXT_SIZES : TEXT_SIZES;

export function SettingsDialog({ info, theme, onTheme, textSize, onTextSize, onClientId, onClose }: { info: AppInfo; theme: Theme; onTheme: (t: Theme) => void; textSize: number; onTextSize: (f: number) => void; onClientId: (v: string) => Promise<string | null>; onClose: () => void }) {
  return (
    <Modal
      onClose={onClose}
      footer={
        <button className="btn" onClick={onClose}>
          Chiudi
        </button>
      }
    >
      <h2 className="modal__title">Impostazioni</h2>
      <p className="modal__text">Versione {info.version}</p>

      <div className="field">
        <span className="field__label">Tema</span>
        <div className="segmented" role="group" aria-label="Tema">
          {THEMES.map(([t, label, Icon]) => (
            <button key={t} aria-pressed={theme === t} onClick={() => onTheme(t)}>
              <Icon size={13} /> {label}
            </button>
          ))}
        </div>
      </div>

      <div className="field" style={{ marginTop: 22 }}>
        <span className="field__label">Dimensione testo</span>
        <div className="segmented" role="group" aria-label="Dimensione testo">
          {textSizes.map((f) => (
            <button key={f} aria-pressed={textSize === f} onClick={() => onTextSize(f)}>
              {TEXT_SIZE_LABEL[f]}
            </button>
          ))}
        </div>
      </div>

      {!isPortal && (
        <>
      <div className="field" style={{ marginTop: 22 }}>
        <ClientIdField initial={info.clientId ?? ''} onSave={onClientId} cta="Salva client ID" />
      </div>

      <div className="field" style={{ marginTop: 22 }}>
        <span className="field__label">Componenti</span>
        <Check ok={info.encryptionAvailable} yes="Token cifrati nel Portachiavi" no="Portachiavi non disponibile: token non cifrati" />
        <Check ok={info.pwshAvailable} yes="PowerShell integrato pronto per Exchange" no="PowerShell integrato assente (npm run fetch-pwsh)" />
        <div className="field__hint mono selectable" style={{ marginTop: 8 }}>
          {info.dataDir}
        </div>
      </div>
        </>
      )}
    </Modal>
  );
}

function Check({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return (
    <div className="check-row">
      {ok ? <CircleCheck size={15} className="ok" /> : <CircleAlert size={15} className="ko" />}
      {ok ? yes : no}
    </div>
  );
}
