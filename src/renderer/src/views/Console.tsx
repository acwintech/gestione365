// Scheda Console: una sessione Exchange Online del cliente, con le azioni guidate a fianco.
// Si apre in sola lettura; «Modifica» dura 10 minuti dall'ultima modifica e ogni modifica chiede conferma.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpenText, PanelRightClose, PanelRightOpen, CirclePlay, Eraser, History, LoaderCircle, Lock, PencilLine, Play, Power, RefreshCw, Square, TerminalSquare, TriangleAlert, X } from 'lucide-react';
import type { Client, ConsoleLogEntry, ConsoleTable } from '@shared/types';
import { ACTION_GROUPS, ACTIONS, actionById, buildCommand, initialParams, missingParams, type ActionDef } from '@core/actions';
import { api } from '@/lib/api';
import { isPortal, useCan } from '@/lib/portal';
import { cancelPending, clearPendingAction, clearScreen, confirmPending, printInfo, refreshStatus, runCommand, setConsoleMode, setTermWidth, startConsole, stopConsole, useConsole, type Line } from '@/lib/console';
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
  // nel portale la Console la usano gli operatori; chi è in sola lettura vede schermo e registro
  const canRun = useCan('operator');
  const { reports } = useMailboxes();
  const { data } = useTenant();
  const toast = useToast();
  const [input, setInput] = useState('');
  const [histPos, setHistPos] = useState<number | null>(null);
  const [hint, setHint] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [, tick] = useState(0);
  const [showActions, setShowActions] = useState(() => localStorage.getItem('g365.console.actions') !== 'off');
  const screen = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void refreshStatus(id);
    if (reports[id] === undefined) void loadReport(id);
    if (data[id] === undefined) void loadTenant(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => localStorage.setItem('g365.console.actions', showActions ? 'on' : 'off'), [showActions]);
  // un «Sistema» da un'altra scheda deve trovare il pannello aperto
  useEffect(() => {
    if (con.pendingAction) setShowActions(true);
  }, [con.pendingAction]);

  // quante colonne di testo stanno nel terminale: PowerShell impagina l'output su questa larghezza
  useEffect(() => {
    const el = screen.current;
    if (!el) return;
    const ctx = document.createElement('canvas').getContext('2d');
    const measure = () => {
      const cs = getComputedStyle(el);
      if (!ctx) return;
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const ch = ctx.measureText('0000000000').width / 10 || 7.5;
      setTermWidth((el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) / ch - 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // a fine scorrimento a ogni riga nuova (l'id dell'ultima: oltre il tetto il numero di righe non cambia più)
  const lastLine = con.lines.at(-1)?.id;
  useEffect(() => {
    const el = screen.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastLine, con.status.state]);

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
    const r = await runCommand(id, text);
    // con la conferma aperta il fuoco è del dialogo (su «Annulla»): torna qui da solo alla chiusura
    if (r?.kind !== 'confirm') field.current?.focus();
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
    <div className={`con${edit ? ' con--edit' : ''}${showActions ? '' : ' con--wide'}`} style={{ '--h': hueFor(client.name) } as React.CSSProperties}>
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
                PowerShell collegato a <b>Exchange Online</b> di {client.name},{' '}
                {isPortal ? (client.gdapId ? 'sul server del portale, con l’accesso partner (GDAP)' : 'sul server del portale, con il tuo accesso') : 'con il tuo accesso da amministratore'}. Si apre in{' '}
                <b>sola lettura</b>: passano solo i comandi che leggono (Get-…). Per modificare attiva <b>Modifica</b>: ogni modifica chiede conferma e finisce nel registro.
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
          <Lines lines={con.lines} prompt={prompt} />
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
            style={{ overflowY: input.split('\n').length > 6 ? 'auto' : 'hidden' }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            disabled={!canRun}
            placeholder={
              !canRun
                ? 'Sola lettura: i comandi li lanciano gli operatori del portale'
                : con.status.state === 'off'
                  ? 'Scrivi un comando: la sessione si apre al primo invio'
                  : 'Comando PowerShell · Tab completa · ↑↓ cronologia'
            }
            onChange={(e) => (setInput(e.target.value), setHint([]))}
            onKeyDown={onKey}
            aria-label="Comando PowerShell"
          />
          <button className="btn btn--primary btn--sm" disabled={!canRun || busy || !input.trim()} onClick={() => void submit()}>
            <Play size={13} /> Esegui
          </button>
        </div>

        <footer className="con__foot">
          {con.status.state === 'off' ? (
            <button className="btn btn--sm" disabled={!canRun} onClick={() => void startConsole(id, client.name)}>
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
          <button className="btn btn--sm btn--ghost" aria-pressed={showActions} onClick={() => setShowActions(!showActions)} title={showActions ? 'Nascondi le azioni guidate: terminale a tutta larghezza' : 'Mostra le azioni guidate'}>
            {showActions ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />} Azioni
          </button>
        </footer>
      </section>

      {showActions && (
        <Actions
          client={client}
          onRun={async (a, cmd) => {
            await ensureStarted();
            const r = await runCommand(id, cmd, { action: a.id });
            if (r?.kind === 'done' && r.ok && a.writes) await afterAction(a);
          }}
        />
      )}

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

// ───────── righe e oggetti restituiti ─────────

/** Le righe a schermo. Memo: scrivere nel campo del comando non deve ridisegnare migliaia di righe e tabelle. */
const Lines = memo(function Lines({ lines, prompt }: { lines: Line[]; prompt: string }) {
  return (
    <>
      {lines.map((l) =>
        l.kind === 'cmd' ? (
          <div key={l.id} className="con__line con__line--cmd">
            <span className="con__prompt">{prompt}</span>
            {l.text}
          </div>
        ) : l.kind === 'table' && l.table ? (
          <OutTable key={l.id} t={l.table} />
        ) : (
          <pre key={l.id} className={`con__line con__line--${l.kind}`}>
            {l.text}
          </pre>
        ),
      )}
    </>
  );
});

/** Righe di una tabella disegnate subito: le altre a richiesta (il CSV le ha sempre tutte). */
const ROWS_SHOWN = 200;

/** «49.5 GB (53,150,220,032 bytes)» → «49.5 GB»: i byte esatti restano nel CSV. */
const shortValue = (v: string) => v.replace(/^([\d.,]+ [KMGT]?B) \([\d.,]+ bytes\)$/, '$1');
const csv = (rows: string[][]) => rows.map((r) => r.map((v) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(';')).join('\n');

const OutTable = memo(function OutTable({ t }: { t: ConsoleTable }) {
  const toast = useToast();
  const [all, setAll] = useState(false);
  const [allRows, setAllRows] = useState(false);
  const [filter, setFilter] = useState('');
  const copy = async (text: string, what: string) => {
    await navigator.clipboard.writeText(text);
    toast('ok', `${what} copiato negli appunti`);
  };

  // un oggetto solo: proprietà → valore (prima quelle della vista, poi a richiesta tutte quelle piene)
  if (t.props) {
    const props = t.props;
    const full = props.filter(([, v]) => v !== '');
    const shown = all ? full.filter(([k, v]) => !filter || (k + ' ' + v).toLowerCase().includes(filter.toLowerCase())) : t.columns.map((c) => props.find(([k]) => k === c) ?? [c, '']);
    return (
      <div className="out out--props">
        <dl className="out-props">
          {shown.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd className={v ? undefined : 'is-empty'}>{v ? shortValue(v) : '—'}</dd>
            </div>
          ))}
        </dl>
        <div className="out__foot">
          <button className="out__btn" onClick={() => setAll(!all)}>
            {all ? 'Solo le principali' : `Tutte le proprietà (${full.length} con un valore)`}
          </button>
          {all && <input className="out__filter" placeholder="Filtra…" value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} />}
          <span className="con__spacer" />
          <button className="out__btn" onClick={() => void copy(csv([['Proprietà', 'Valore'], ...props]), 'Elenco')}>
            Copia CSV
          </button>
        </div>
      </div>
    );
  }

  const rows = allRows || t.rows.length <= ROWS_SHOWN ? t.rows : t.rows.slice(0, ROWS_SHOWN);
  return (
    <div className="out">
      <table className="out-table">
        <thead>
          <tr>
            {t.columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((v, j) => (
                <td key={j} title={v.length > 60 ? v : undefined}>
                  {shortValue(v)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="out__foot">
        <span>
          {t.total === 1 ? '1 oggetto' : `${t.total.toLocaleString('it-IT')} oggetti`}
          {rows.length < t.total ? ` · mostrati i primi ${rows.length.toLocaleString('it-IT')}` : ''}
        </span>
        {rows.length < t.rows.length && (
          <button className="out__btn" onClick={() => setAllRows(true)}>
            Mostra tutte le {t.rows.length.toLocaleString('it-IT')} righe
          </button>
        )}
        <span className="con__spacer" />
        <button className="out__btn" onClick={() => void copy(csv([t.columns, ...t.rows]), 'CSV')}>
          Copia CSV
        </button>
      </div>
    </div>
  );
});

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
  const cmd = missing.length ? null : buildCommand(a, params);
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

function ConfirmDialog({ client, text, writes, onCancel, onConfirm }: { client: Client; text: string; writes: string[]; onCancel: () => void; onConfirm: () => void }) {
  return (
    <Modal
      onClose={onCancel}
      footer={
        <>
          {/* il fuoco parte da «Annulla»: un secondo Invio dopo quello del comando non conferma la modifica */}
          <button className="btn btn--ghost" autoFocus onClick={onCancel}>
            Annulla
          </button>
          <button className="btn btn--warn" onClick={onConfirm}>
            <Play size={14} /> Esegui su {client.name}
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
  // registrati prima che il registro tenesse i cmdlet di modifica (writes null): vale la modalità di allora
  const shown = (rows ?? []).filter((r) => !onlyWrites || (r.writes ? r.writes.length > 0 : r.mode === 'edit'));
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
        <span className="field__label">Solo i comandi che modificano</span>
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
                {r.writes && r.writes.length > 0 && <span>{r.writes.join(', ')}</span>}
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
