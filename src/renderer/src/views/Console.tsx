// Scheda Console: una sessione Exchange Online del cliente, con le azioni guidate a fianco.
// Si apre in sola lettura; «Modifica» dura 10 minuti dall'ultima modifica e ogni modifica chiede conferma.
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpenText, CirclePlay, Eraser, History, LoaderCircle, Lock, PencilLine, Play, Power, RefreshCw, Square, TerminalSquare, TriangleAlert, X } from 'lucide-react';
import type { Client, ConsoleLogEntry } from '@shared/types';
import { ACTION_GROUPS, ACTIONS, actionById, initialParams, missingParams, type ActionDef } from '@core/actions';
import { api } from '@/lib/api';
import { cancelPending, clearPendingAction, clearScreen, confirmPending, printInfo, refreshStatus, runCommand, setConsoleMode, startConsole, stopConsole, useConsole } from '@/lib/console';
import { loadReport, syncMailboxes, useMailboxes } from '@/lib/mailboxes';
import { loadTenant, syncTenant, useTenant } from '@/lib/tenant';
import { dateTime } from '@/lib/format';
import { CopyButton, hueFor, Modal, Monogram } from '@/components/ui';
import { useToast } from '@/components/toasts';

/** Comandi suggeriti con Tab e nell'elenco «Comandi utili». */
const COMMON = [
  'Get-Mailbox',
  'Get-EXOMailbox',
  'Get-EXOMailboxStatistics',
  'Get-EXOMailboxPermission',
  'Get-EXORecipientPermission',
  'Get-MailboxFolderPermission',
  'Get-InboxRule',
  'Get-MessageTraceV2',
  'Get-RetentionPolicy',
  'Get-RetentionPolicyTag',
  'Get-OrganizationConfig',
  'Get-TransportConfig',
  'Get-AcceptedDomain',
  'Get-DkimSigningConfig',
  'Get-DistributionGroup',
  'Get-DistributionGroupMember',
  'Get-UnifiedGroup',
  'Get-Recipient',
  'Get-MailboxAutoReplyConfiguration',
  'Get-HostedOutboundSpamFilterPolicy',
  'Get-AdminAuditLogConfig',
  'Set-Mailbox',
  'Enable-Mailbox',
  'Start-ManagedFolderAssistant',
  'Add-MailboxPermission',
  'Remove-MailboxPermission',
  'Add-RecipientPermission',
  'Set-MailboxAutoReplyConfiguration',
  'Select-Object',
  'Where-Object',
  'Format-Table',
  'Format-List',
  'Sort-Object',
  'Measure-Object',
];

const EXAMPLES = [
  { label: 'Caselle e tipo', cmd: 'Get-EXOMailbox -ResultSize Unlimited | Format-Table DisplayName, PrimarySmtpAddress, RecipientTypeDetails -AutoSize' },
  { label: 'Caselle con inoltro', cmd: 'Get-Mailbox -ResultSize Unlimited | Where-Object { $_.ForwardingSmtpAddress -or $_.ForwardingAddress } | Format-Table DisplayName, ForwardingSmtpAddress, ForwardingAddress -AutoSize' },
  { label: 'Policy di ogni casella', cmd: 'Get-Mailbox -ResultSize Unlimited | Format-Table DisplayName, RetentionPolicy, ArchiveStatus -AutoSize' },
  { label: 'Configurazione dell’organizzazione', cmd: 'Get-OrganizationConfig | Format-List AutoArchivingThresholdPercentage, AuditDisabled, OAuth2ClientProfileEnabled' },
];

export function Console({ client }: { client: Client }) {
  const id = client.id;
  const con = useConsole(id);
  const { reports } = useMailboxes();
  const { data } = useTenant();
  const toast = useToast();
  const [input, setInput] = useState('');
  const [histPos, setHistPos] = useState<number | null>(null);
  const [hint, setHint] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [, tick] = useState(0);
  const screen = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void refreshStatus(id);
    if (reports[id] === undefined) void loadReport(id);
    if (data[id] === undefined) void loadTenant(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // a fine scorrimento a ogni riga nuova
  useEffect(() => {
    const el = screen.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [con.lines.length]);

  // conto alla rovescia della modalità modifica: si ricontrolla ogni 20 s
  useEffect(() => {
    if (con.status.mode !== 'edit') return;
    const t = setInterval(() => {
      tick((n) => n + 1);
      void refreshStatus(id);
    }, 20_000);
    return () => clearInterval(t);
  }, [con.status.mode, id]);

  const report = reports[id];
  const addresses = useMemo(() => (report?.rows ?? []).map((r) => r.address).sort(), [report]);
  const busy = con.status.state === 'busy' || con.status.state === 'starting';
  const edit = con.status.mode === 'edit';
  const minutesLeft = con.status.editUntil ? Math.max(1, Math.ceil((Date.parse(con.status.editUntil) - Date.now()) / 60_000)) : 0;
  const prompt = `${client.name.length > 24 ? client.name.slice(0, 23) + "…" : client.name}>`;

  const ensureStarted = async () => {
    if (con.status.state === 'off') await startConsole(id, client.name);
  };

  const submit = async (text = input) => {
    if (!text.trim() || busy) return;
    setInput('');
    setHistPos(null);
    setHint([]);
    await ensureStarted();
    await runCommand(id, text);
    field.current?.focus();
  };

  const complete = () => {
    // completa l'ultima parola: un cmdlet all'inizio o dopo «|», altrimenti un indirizzo
    const m = /(\S*)$/.exec(input);
    const word = m?.[1] ?? '';
    if (!word) return;
    const pool = /-/.test(word) || /^[A-Za-z]+$/.test(word) ? [...COMMON, ...addresses] : addresses;
    const bare = word.replace(/^['"]/, '');
    const found = pool.filter((c) => c.toLowerCase().startsWith(bare.toLowerCase()));
    if (found.length === 1) {
      setInput(input.slice(0, input.length - bare.length) + found[0] + ' ');
      setHint([]);
    } else {
      // prefisso comune, poi l'elenco
      let common = found[0] ?? '';
      for (const f of found) while (common && !f.toLowerCase().startsWith(common.toLowerCase())) common = common.slice(0, -1);
      if (common.length > bare.length) setInput(input.slice(0, input.length - bare.length) + common);
      setHint(found.slice(0, 12));
    }
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      complete();
    } else if (e.key === 'ArrowUp' && !input.includes('\n')) {
      e.preventDefault();
      if (!con.history.length) return;
      const pos = histPos == null ? con.history.length - 1 : Math.max(0, histPos - 1);
      setHistPos(pos);
      setInput(con.history[pos]);
    } else if (e.key === 'ArrowDown' && !input.includes('\n')) {
      e.preventDefault();
      if (histPos == null) return;
      const pos = histPos + 1;
      if (pos >= con.history.length) {
        setHistPos(null);
        setInput('');
      } else {
        setHistPos(pos);
        setInput(con.history[pos]);
      }
    } else if (e.key === 'l' && e.ctrlKey) {
      e.preventDefault();
      clearScreen(id);
    }
  };

  const afterAction = async (a: ActionDef) => {
    if (a.refresh === 'tenant') {
      printInfo(id, 'Rileggo le impostazioni del tenant…');
      const r = await syncTenant(id);
      printInfo(id, r.ok ? 'Tenant aggiornato: i controlli nella scheda Tenant sono quelli di adesso.' : `Aggiornamento del tenant non riuscito: ${r.error}`);
    } else if (a.refresh === 'mailboxes') {
      printInfo(id, 'Le caselle nella scheda Caselle sono dell’ultimo aggiornamento: rileggile con «Aggiorna caselle» qui sopra quando hai finito.');
    }
  };

  return (
    <div className={`con${edit ? ' con--edit' : ''}`} style={{ '--h': hueFor(client.name) } as React.CSSProperties}>
      <section className="con__term">
        <header className="con__bar">
          <Monogram name={client.name} />
          <div className="con__who">
            <strong>{client.name}</strong>
            <span>{client.tenantName ?? client.tenantDomain ?? ''}{client.upn ? ` · ${client.upn}` : ''}</span>
          </div>
          <span className={`con__state con__state--${con.status.state}`}>
            {con.status.state === 'starting' ? <LoaderCircle size={12} className="spin" /> : <span className="con__led" />}
            {{ off: 'non connessa', starting: 'connessione…', ready: 'connessa', busy: 'in esecuzione' }[con.status.state]}
          </span>
          <div className="con__mode" role="group" aria-label="Modalità">
            <button aria-pressed={!edit} onClick={() => edit && void setConsoleMode(id, 'read')}>
              <Lock size={13} /> Sola lettura
            </button>
            <button aria-pressed={edit} className="is-edit" onClick={() => !edit && void setConsoleMode(id, 'edit')}>
              <PencilLine size={13} /> Modifica{edit ? ` · ${minutesLeft} min` : ''}
            </button>
          </div>
        </header>

        <div className="con__screen" ref={screen} onMouseUp={() => !window.getSelection()?.toString() && field.current?.focus()}>
          {con.lines.length === 0 && (
            <div className="con__intro">
              <TerminalSquare size={22} />
              <p>
                PowerShell collegato a <b>Exchange Online</b> di {client.name}, con il tuo accesso da amministratore. Si apre in <b>sola lettura</b>: passano solo i comandi che leggono (Get-…). Per modificare attiva <b>Modifica</b>: ogni modifica chiede conferma e finisce nel registro.
              </p>
              <ul>
                {EXAMPLES.map((x) => (
                  <li key={x.label}>
                    <button className="linkish" onClick={() => setInput(x.cmd)}>
                      {x.label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {con.lines.map((l) =>
            l.kind === 'cmd' ? (
              <div key={l.id} className="con__line con__line--cmd">
                <span className="con__prompt">{prompt}</span>
                {l.text}
              </div>
            ) : (
              <pre key={l.id} className={`con__line con__line--${l.kind}`}>
                {l.text}
              </pre>
            ),
          )}
          {con.status.state === 'busy' && (
            <div className="con__line con__line--info">
              <LoaderCircle size={12} className="spin" /> in esecuzione…
            </div>
          )}
        </div>

        {hint.length > 0 && (
          <div className="con__hints">
            {hint.map((h) => (
              <button key={h} onClick={() => (setInput(input.replace(/\S*$/, h + ' ')), setHint([]), field.current?.focus())}>
                {h}
              </button>
            ))}
          </div>
        )}

        <div className="con__input">
          <span className="con__prompt">{prompt}</span>
          <textarea
            ref={field}
            value={input}
            rows={Math.min(6, input.split('\n').length)}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder={con.status.state === 'off' ? 'Scrivi un comando: la sessione si apre al primo invio' : 'Comando PowerShell — Tab completa, ↑ ↓ cronologia, Maiusc+Invio va a capo'}
            onChange={(e) => (setInput(e.target.value), setHint([]))}
            onKeyDown={onKey}
            aria-label="Comando PowerShell"
          />
          <button className="btn btn--primary btn--sm" disabled={busy || !input.trim()} onClick={() => void submit()}>
            <Play size={13} /> Esegui
          </button>
        </div>

        <footer className="con__foot">
          {con.status.state === 'off' ? (
            <button className="btn btn--sm" onClick={() => void startConsole(id, client.name)}>
              <Power size={13} /> Connetti
            </button>
          ) : (
            <button className="btn btn--sm" disabled={con.status.state === 'starting'} onClick={() => void stopConsole(id)} title="Chiude la sessione: un comando in corso si interrompe">
              {con.status.state === 'busy' ? <Square size={13} /> : <Power size={13} />} {con.status.state === 'busy' ? 'Interrompi' : 'Chiudi sessione'}
            </button>
          )}
          <button className="btn btn--sm btn--ghost" onClick={() => clearScreen(id)}>
            <Eraser size={13} /> Pulisci
          </button>
          <button className="btn btn--sm btn--ghost" onClick={() => setShowLog(true)}>
            <History size={13} /> Registro
          </button>
          <span className="con__spacer" />
          <button
            className="btn btn--sm btn--ghost"
            onClick={async () => {
              const r = await syncMailboxes(id);
              r.ok ? toast('ok', 'Caselle aggiornate') : toast('err', r.error);
            }}
          >
            <RefreshCw size={13} /> Aggiorna caselle
          </button>
        </footer>
      </section>

      <Actions client={client} onRun={async (a, cmd) => {
        await ensureStarted();
        const r = await runCommand(id, cmd, { action: a.id });
        if (r?.kind === 'done' && r.ok && a.writes) await afterAction(a);
      }} />

      {con.confirm && (
        <ConfirmDialog
          client={client}
          text={con.confirm.text}
          writes={con.confirm.writes}
          onCancel={() => cancelPending(id)}
          onConfirm={async () => {
            const action = con.confirm?.action ? actionById(con.confirm.action) : undefined;
            const r = await confirmPending(id);
            if (action && r?.kind === 'done' && r.ok) await afterAction(action);
          }}
        />
      )}
      {showLog && <LogDialog client={client} onClose={() => setShowLog(false)} />}
    </div>
  );
}

// ───────── azioni guidate ─────────

function Actions({ client, onRun }: { client: Client; onRun: (a: ActionDef, cmd: string) => Promise<void> }) {
  const id = client.id;
  const con = useConsole(id);
  const { reports } = useMailboxes();
  const { data } = useTenant();
  const [current, setCurrent] = useState<string | null>(null);
  const [params, setParams] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);

  // dal pulsante «Sistema»: apre l'azione già compilata
  useEffect(() => {
    const p = con.pendingAction;
    if (!p) return;
    const a = actionById(p.id);
    if (a) {
      setCurrent(a.id);
      setParams(initialParams(a, p.params));
    }
    clearPendingAction(id);
  }, [con.pendingAction, id]);

  const a = current ? actionById(current) : undefined;
  const report = reports[id];
  const mailboxes = useMemo(() => (report?.rows ?? []).map((r) => ({ value: r.address, label: `${r.name} · ${r.type === 'shared' ? 'condivisa' : 'utente'}` })).sort((x, y) => x.label.localeCompare(y.label)), [report]);
  const policies = useMemo(() => (report?.policies ?? []).map((p) => p.name), [report]);
  const domains = useMemo(() => (data[id]?.tenant.domains ?? []).filter((d) => d.verified && !d.isInitial).map((d) => d.name), [data, id]);

  if (!a) {
    return (
      <aside className="con__actions">
        <span className="panel__tag">Azioni guidate</span>
        <p className="con__actions-lead">Un modulo per le operazioni più comuni: scegli la casella, controlla il comando, esegui.</p>
        {ACTION_GROUPS.map((g) => (
          <div key={g.key} className="act-group">
            <h4>{g.title}</h4>
            {ACTIONS.filter((x) => x.group === g.key).map((x) => (
              <button
                key={x.id}
                className="act-item"
                onClick={() => {
                  setCurrent(x.id);
                  setParams(initialParams(x));
                }}
              >
                {x.writes ? <PencilLine size={13} /> : <BookOpenText size={13} />}
                {x.title}
              </button>
            ))}
          </div>
        ))}
      </aside>
    );
  }

  const missing = missingParams(a, params);
  const cmd = missing.length ? null : a.build(params);
  const edit = con.status.mode === 'edit';
  const set = (k: string, v: string) => setParams((p) => ({ ...p, [k]: v }));

  return (
    <aside className="con__actions">
      <div className="act-head">
        <span className="panel__tag">{ACTION_GROUPS.find((g) => g.key === a.group)?.title}</span>
        <button className="btn btn--ghost btn--sm btn--icon" onClick={() => setCurrent(null)} aria-label="Torna all’elenco delle azioni" title="Torna all’elenco">
          <X size={14} />
        </button>
      </div>
      <h3 className="act-title">{a.title}</h3>
      <p className="act-desc">{a.description}</p>
      {a.warning && (
        <p className="act-warn">
          <TriangleAlert size={13} />
          <span>{a.warning}</span>
        </p>
      )}

      {a.params.map((p) => (
        <label key={p.key} className={`field${p.kind === 'bool' ? ' field--check' : ''}`}>
          {p.kind === 'bool' ? (
            <>
              <input type="checkbox" checked={params[p.key] === 'true'} onChange={(e) => set(p.key, e.target.checked ? 'true' : 'false')} />
              <span className="field__label">{p.label}</span>
            </>
          ) : (
            <>
              <span className="field__label">
                {p.label}
                {p.required ? '' : ' (facoltativo)'}
              </span>
              {p.kind === 'select' || p.kind === 'policy' || (p.kind === 'domain' && domains.length) ? (
                <select className="input" value={params[p.key] ?? ''} onChange={(e) => set(p.key, e.target.value)}>
                  <option value="">Scegli…</option>
                  {(p.kind === 'select' ? (p.options ?? []) : (p.kind === 'policy' ? policies : domains).map((v) => ({ value: v, label: v }))).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : p.kind === 'longtext' ? (
                <textarea className="input" rows={3} value={params[p.key] ?? ''} placeholder={p.placeholder} onChange={(e) => set(p.key, e.target.value)} />
              ) : (
                <>
                  <input
                    className={`input${p.kind === 'mailbox' || p.kind === 'recipient' ? ' mono' : ''}`}
                    type={p.kind === 'number' ? 'number' : 'text'}
                    min={p.min}
                    max={p.max}
                    value={params[p.key] ?? ''}
                    placeholder={p.placeholder}
                    list={p.kind === 'mailbox' || p.kind === 'recipient' ? `con-mbx-${id}` : undefined}
                    spellCheck={false}
                    onChange={(e) => set(p.key, e.target.value)}
                  />
                </>
              )}
              {p.kind === 'policy' && !policies.length && <span className="field__hint">Aggiorna le caselle per avere l’elenco delle policy.</span>}
            </>
          )}
        </label>
      ))}
      <datalist id={`con-mbx-${id}`}>
        {mailboxes.map((m) => (
          <option key={m.value} value={m.value}>
            {m.label}
          </option>
        ))}
      </datalist>

      <div className="act-preview">
        <div className="act-preview__head">
          <span>Comando</span>
          {cmd && <CopyButton value={cmd} />}
        </div>
        <pre>{cmd ?? `Manca: ${missing.join(', ')}`}</pre>
      </div>

      {a.writes && !edit && (
        <p className="act-note">
          <Lock size={13} />
          <span>
            Questa azione modifica il tenant: attiva <b>Modifica</b> per eseguirla.
          </span>
        </p>
      )}
      <div className="act-buttons">
        {a.writes && !edit ? (
          <button className="btn btn--sm" onClick={() => void setConsoleMode(id, 'edit')}>
            <PencilLine size={13} /> Attiva Modifica
          </button>
        ) : (
          <button
            className={`btn btn--sm ${a.writes ? 'btn--warn' : 'btn--primary'}`}
            disabled={!cmd || running || con.status.state === 'busy' || con.status.state === 'starting'}
            onClick={async () => {
              if (!cmd) return;
              setRunning(true);
              try {
                await onRun(a, cmd);
              } finally {
                setRunning(false);
              }
            }}
          >
            {running ? <LoaderCircle size={13} className="spin" /> : <CirclePlay size={13} />} {a.writes ? 'Esegui…' : 'Esegui'}
          </button>
        )}
      </div>
    </aside>
  );
}

// ───────── conferma e registro ─────────

function ConfirmDialog({ client, text, writes, onCancel, onConfirm }: { client: Client; text: string; writes: string[]; onCancel: () => void; onConfirm: () => Promise<void> }) {
  const [running, setRunning] = useState(false);
  return (
    <Modal
      onClose={onCancel}
      footer={
        <>
          <button className="btn btn--ghost" onClick={onCancel}>
            Annulla
          </button>
          <button
            className="btn btn--warn"
            autoFocus
            disabled={running}
            onClick={async () => {
              setRunning(true);
              await onConfirm();
            }}
          >
            {running ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />} Esegui su {client.name}
          </button>
        </>
      }
    >
      <h2 className="modal__title">
        Eseguire su <span className="con-confirm__client" style={{ '--h': hueFor(client.name) } as React.CSSProperties}>{client.name}</span>?
      </h2>
      <p className="modal__text">
        Il comando modifica il tenant ({writes.join(', ')}). Controlla che sia il cliente giusto: non c’è un «annulla».
      </p>
      <pre className="con-confirm__cmd">{text}</pre>
    </Modal>
  );
}

function LogDialog({ client, onClose }: { client: Client; onClose: () => void }) {
  const [rows, setRows] = useState<ConsoleLogEntry[] | null>(null);
  const [onlyWrites, setOnlyWrites] = useState(true);
  useEffect(() => {
    void api.console.log(client.id).then((r) => setRows(r.ok ? r.data : []));
  }, [client.id]);
  const shown = (rows ?? []).filter((r) => !onlyWrites || r.mode === 'edit');
  return (
    <Modal
      onClose={onClose}
      footer={
        <button className="btn" onClick={onClose}>
          Chiudi
        </button>
      }
    >
      <h2 className="modal__title">Registro della console · {client.name}</h2>
      <label className="field field--check">
        <input type="checkbox" checked={onlyWrites} onChange={(e) => setOnlyWrites(e.target.checked)} />
        <span className="field__label">Solo i comandi eseguiti in modalità modifica</span>
      </label>
      <div className="con-log">
        {rows === null ? (
          <p className="modal__text">Caricamento…</p>
        ) : shown.length === 0 ? (
          <p className="modal__text">Nessun comando registrato.</p>
        ) : (
          shown.map((r, i) => (
            <div key={i} className={`con-log__row${r.ok ? '' : ' is-err'}`}>
              <div className="con-log__meta">
                <span>{dateTime(r.at)}</span>
                <span className={`con-log__mode con-log__mode--${r.mode}`}>{r.mode === 'edit' ? 'modifica' : 'lettura'}</span>
                {r.action && <span>{actionById(r.action)?.title ?? r.action}</span>}
                <span className="con-log__ok">{r.ok ? 'riuscito' : 'errore'}</span>
              </div>
              <pre className="con-log__cmd">{r.command}</pre>
              {r.summary && <pre className="con-log__sum">{r.summary}</pre>}
            </div>
          ))
        )}
      </div>
    </Modal>
  );
}
