// Stato della console per cliente, fuori da React: righe a schermo, cronologia dei comandi, stato della
// sessione e l'azione guidata da aprire (dal pulsante «Sistema»). Cambiando scheda o cliente resta tutto.
import { useSyncExternalStore } from 'react';
import type { ConsoleClosed, ConsoleRunResult, ConsoleStatus, ConsoleTable } from '@shared/types';
import { actionById } from '@core/actions';
import { api } from './api';
import { syncMailboxesSoon } from './mailboxes';
import { isPortal } from './portal';

export type LineKind = 'cmd' | 'out' | 'err' | 'info' | 'warn' | 'ok' | 'table';
export interface Line {
  id: number;
  kind: LineKind;
  text: string;
  /** Solo per kind 'table': gli oggetti restituiti dal comando. */
  table?: ConsoleTable;
}

interface ClientConsole {
  lines: Line[];
  history: string[];
  status: ConsoleStatus;
  /** Comando in attesa di conferma (modifica in modalità modifica). */
  confirm: { text: string; writes: string[]; action?: string } | null;
  /** Azione guidata da aprire nel pannello, con i parametri già compilati. */
  pendingAction: { id: string; params: Record<string, string>; seq: number } | null;
}

const OFF: ConsoleStatus = { state: 'off', mode: 'read', editUntil: null };
const MAX_LINES = 2000;
const MAX_HISTORY = 200;

let state: Record<string, ClientConsole> = {};
/** Colonne di testo che stanno nel terminale: la vista le aggiorna quando cambia larghezza. */
let termWidth = 160;
export const setTermWidth = (cols: number) => void (termWidth = Math.max(60, Math.min(400, Math.floor(cols))));
let lineId = 0;
let seq = 0;
const subs = new Set<() => void>();
const set = (id: string, fn: (c: ClientConsole) => ClientConsole) => {
  state = { ...state, [id]: fn(get(id)) };
  subs.forEach((f) => f());
};
// lo stato vuoto si crea una volta sola: useSyncExternalStore vuole lo stesso oggetto a ogni lettura
const get = (id: string): ClientConsole => (state[id] ??= { lines: [], history: [], status: OFF, confirm: null, pendingAction: null });
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));

export function useConsole(id: string): ClientConsole {
  return useSyncExternalStore(subscribe, () => get(id));
}

/** Il nome della scheda si apre da qui con un evento: chi tiene la scheda attiva (App) ascolta. */
export const OPEN_TAB = 'g365:open-tab';
export function openConsoleAction(clientId: string, actionId: string, params: Record<string, string>) {
  set(clientId, (c) => ({ ...c, pendingAction: { id: actionId, params, seq: ++seq } }));
  window.dispatchEvent(new CustomEvent(OPEN_TAB, { detail: { clientId, tab: 'console' } }));
}
export const clearPendingAction = (clientId: string) => set(clientId, (c) => ({ ...c, pendingAction: null }));

function print(id: string, kind: LineKind, text: string, table?: ConsoleTable) {
  // la prima riga vuota di Out-String (davanti alle tabelle) non serve
  const clean = kind === 'out' ? text.replace(/^\s*\n/, '') : text;
  if (!clean && !table) return;
  set(id, (c) => ({ ...c, lines: [...c.lines, { id: ++lineId, kind, text: clean, table }].slice(-MAX_LINES) }));
}
export const clearScreen = (id: string) => set(id, (c) => ({ ...c, lines: [] }));

const setStatus = (id: string, status: ConsoleStatus) => set(id, (c) => ({ ...c, status }));

export async function refreshStatus(id: string) {
  const r = await api.console.status(id);
  if (r.ok) setStatus(id, r.data);
}

export async function startConsole(id: string, name: string) {
  setStatus(id, { ...get(id).status, state: 'starting' });
  print(id, 'info', `Connessione a Exchange Online di ${name}…`);
  const r = await api.console.start(id);
  if (r.ok) {
    setStatus(id, r.data);
    print(id, 'ok', 'Connesso. Sola lettura: passano i comandi Get-*. Per modificare attiva «Modifica».');
  } else {
    await refreshStatus(id);
    print(id, 'err', r.error);
  }
}

export async function setConsoleMode(id: string, mode: 'read' | 'edit') {
  const r = await api.console.setMode(id, mode);
  if (r.ok) {
    setStatus(id, r.data);
    print(id, mode === 'edit' ? 'warn' : 'info', mode === 'edit' ? 'Modalità modifica attiva per 10 minuti dall’ultima modifica. Ogni modifica chiede conferma.' : 'Sola lettura.');
  }
}

export async function stopConsole(id: string) {
  const r = await api.console.stop(id);
  if (!r.ok) return print(id, 'err', r.error);
  setStatus(id, r.data);
  print(id, 'info', 'Sessione chiusa.');
}

function show(id: string, r: ConsoleRunResult, text: string, action?: string) {
  switch (r.kind) {
    case 'done':
      for (const w of r.warnings) print(id, 'warn', w);
      if (r.output) print(id, 'out', r.output);
      if (r.table) print(id, 'table', '', r.table);
      for (const e of r.errors) print(id, 'err', e);
      if (r.truncated) print(id, 'warn', 'Output troppo lungo: mostrate solo le prime righe. Filtra con Select-Object -First o Where-Object.');
      if (r.ok && !r.output && !r.table && !r.errors.length) print(id, 'ok', r.writes.length ? `Fatto (${(r.ms / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1 })} s).` : 'Nessun risultato.');
      break;
    case 'confirm':
      set(id, (c) => ({ ...c, confirm: { text, writes: r.writes, action } }));
      break;
    case 'readonly':
      print(id, 'warn', `Sola lettura: il comando modifica il tenant (${r.writes.join(', ')}). Attiva «Modifica» per eseguirlo.`);
      break;
    case 'blocked':
      print(id, 'warn', `${r.commands.join(', ')}: la sessione la gestisce l’app (si chiude con «Chiudi sessione»), non si usa dalla console.`);
      break;
    case 'invalid':
      print(id, 'err', `Comando non valido: ${r.error}`);
      break;
  }
}

/** Esegue un comando. Se modifica, la conferma passa da `confirm` (la vista mostra il dialogo). */
export async function runCommand(id: string, text: string, opts: { confirmed?: boolean; action?: string } = {}): Promise<ConsoleRunResult | null> {
  const command = text.trim();
  if (!command) return null;
  if (!opts.confirmed) {
    print(id, 'cmd', command);
    set(id, (c) => ({ ...c, history: [...c.history.filter((h) => h !== command), command].slice(-MAX_HISTORY) }));
  }
  setStatus(id, { ...get(id).status, state: 'busy' });
  const r = await api.console.run(id, command, { ...opts, width: termWidth });
  await refreshStatus(id);
  if (!r.ok) {
    print(id, 'err', r.error);
    return null;
  }
  show(id, r.data, command, opts.action);
  if (r.data.kind === 'done' && r.data.ok && r.data.writes.length) rereadMailboxes(id, r.data.writes, opts.action);
  return r.data;
}

/**
 * Dopo una modifica alle caselle la scheda Caselle si rilegge da sola, quando la Console è ferma da un po'. Le azioni
 * guidate dicono cosa rileggere; per i comandi scritti a mano decide il nome.
 */
function rereadMailboxes(id: string, writes: string[], action?: string) {
  const def = action ? actionById(action) : undefined;
  if (def ? def.refresh !== 'mailboxes' : !writes.some((w) => /mailbox|recipient/i.test(w))) return;
  print(id, 'info', 'Le caselle si rileggono da sole quando hai finito con le modifiche.');
  syncMailboxesSoon(id, 15, () => ['busy', 'starting'].includes(get(id).status.state) || !!get(id).confirm, (r) =>
    print(id, r.ok ? 'info' : 'warn', r.ok ? 'Caselle aggiornate.' : `Caselle non rilette: ${r.error}`),
  );
}

export async function confirmPending(id: string): Promise<ConsoleRunResult | null> {
  const p = get(id).confirm;
  set(id, (c) => ({ ...c, confirm: null }));
  if (!p) return null;
  return runCommand(id, p.text, { confirmed: true, action: p.action });
}

export function cancelPending(id: string) {
  set(id, (c) => ({ ...c, confirm: null }));
  print(id, 'info', 'Annullato: nessuna modifica eseguita.');
}

export const printInfo = (id: string, text: string) => print(id, 'info', text);

const CLOSED: Record<ConsoleClosed['by'], (p: ConsoleClosed) => string> = {
  idle: (p) => `Sessione chiusa dopo ${p.minutes ?? 30} minuti di inattività`,
  exited: () => 'La sessione PowerShell si è chiusa da sola',
  room: () => 'Sessione chiusa per far posto alla Console di un altro cliente',
  stopped: (p) => `Sessione chiusa da ${p.who ?? 'un altro operatore'}`,
};

// La sessione si è chiusa senza che l'abbia chiesto la vista: si dice, perché le variabili sono perse.
// Nel portale l'avviso arriva a tutti: chi quella Console non l'ha aperta non ha nulla da sapere.
api.events.onConsoleClosed((p) => {
  const c = get(p.clientId);
  if (isPortal && c.status.state === 'off') return;
  setStatus(p.clientId, { ...c.status, state: 'off' });
  print(p.clientId, 'warn', `${CLOSED[p.by](p)}: le variabili ($x = …) sono perse. Si riapre al prossimo comando.`);
});
