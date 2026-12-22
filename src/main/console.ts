// Console: una sessione PowerShell già collegata a Exchange per cliente (pwsh/console.ps1), aperta su
// richiesta e chiusa dopo un periodo di inattività. Il token passa su stdin come per gli aggiornamenti.
// Protocollo: una richiesta JSON per riga su stdin, una risposta «@@r {json}» per riga su stdout.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { childEnv, exoEnv, type ExoAccount, type PwshPaths } from './exchange';
import type { ConsoleTable } from '@shared/types';

const CONNECT_TIMEOUT_MS = 3 * 60_000;
const IDLE_MS = 30 * 60_000;

export interface Analysis {
  ok: boolean;
  error: string | null;
  commands: string[];
  writes: string[];
  blocked: string[];
}
export interface RunOutput {
  ok: boolean;
  output: string;
  table: ConsoleTable | null;
  errors: string[];
  warnings: string[];
  truncated: boolean;
  ms: number;
}

/** Il token scade entro `marginMs`? Se la scadenza non si legge, sì. */
export function expiresSoon(token: string, now = Date.now(), marginMs = 5 * 60_000): boolean {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof exp !== 'number' || exp * 1000 - now < marginMs;
  } catch {
    return true;
  }
}

/** Errore del protocollo o della sessione (processo chiuso, connessione fallita). */
export class ConsoleError extends Error {}

/** Chiusura che nessuno ha chiesto: per inattività, o perché il processo è finito da solo. */
export type ClosedBy = 'idle' | 'exited';

export class ConsoleSession {
  private child: ChildProcessWithoutNullStreams;
  private buf = '';
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private idle: NodeJS.Timeout | undefined;
  private connected = false;
  private asked: 'stopped' | 'idle' | undefined;
  readonly ready: Promise<void>;
  busy = false;
  closed = false;
  /** Il token con cui la sessione è collegata: se MSAL ne dà uno nuovo, si ricollega. */
  token: string;
  private onClose: (by: ClosedBy | null) => void;
  private idleMs: number;

  /**
   * `onClose`: `by` dice perché la sessione si è chiusa da sola; null se chi l'ha chiesto lo sa già
   * (chiusura richiesta, connessione fallita, comando in corso che riceve l'errore).
   */
  /** `idleMs`: dopo quanto si chiude da sola senza comandi (il portale la tiene più corta: la memoria è poca). */
  constructor(
    paths: PwshPaths,
    token: string,
    account: ExoAccount,
    onClose: (by: ClosedBy | null) => void,
    idleMs = IDLE_MS,
  ) {
    // campi scritti a mano: il portale compila questo file e il type stripping di Node non accetta le proprietà nei parametri
    this.onClose = onClose;
    this.idleMs = idleMs;
    if (!existsSync(paths.pwsh)) throw new ConsoleError('PowerShell portatile non trovato: esegui npm run fetch-pwsh');
    this.token = token;
    this.child = spawn(paths.pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(paths.scripts, 'console.ps1')], {
      env: {
        ...childEnv(),
        ...exoEnv(account),
        PSModulePath: paths.modules + path.delimiter + path.join(path.dirname(paths.pwsh), 'Modules'),
        POWERSHELL_TELEMETRY_OPTOUT: '1',
        POWERSHELL_UPDATECHECK: 'Off',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let errTail = '';
    this.child.stderr.setEncoding('utf8').on('data', (d: string) => (errTail = (errTail + d).slice(-2000)));
    // una scrittura verso un processo già finito (EPIPE) non deve far cadere l'app: la chiusura la riporta «close»
    this.child.stdin.on('error', () => {});

    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new ConsoleError('Connessione a Exchange troppo lenta: riprova'));
        this.close();
      }, CONNECT_TIMEOUT_MS);
      this.child.stdout.setEncoding('utf8').on('data', (d: string) => {
        this.buf += d;
        const lines = this.buf.split('\n');
        this.buf = lines.pop() ?? '';
        for (const l of lines) {
          if (l.startsWith('@@ready ')) {
            clearTimeout(timer);
            const r = JSON.parse(l.slice(8)) as { ok: boolean; error?: string };
            if (r.ok) {
              this.connected = true;
              resolve();
            } else reject(new ConsoleError(`Connessione a Exchange non riuscita: ${r.error ?? 'errore sconosciuto'}`));
          } else if (l.startsWith('@@r ')) {
            let r: Record<string, unknown>;
            try {
              r = JSON.parse(l.slice(4));
            } catch {
              continue; // riga illeggibile: la richiesta resta in attesa e la chiude il processo
            }
            const p = this.pending.get(r.id as number);
            if (p) {
              this.pending.delete(r.id as number);
              if (!this.pending.size) this.touch();
              p.resolve(r);
            }
          }
        }
      });
      this.child.on('close', (code) => {
        clearTimeout(timer);
        this.closed = true;
        const by: ClosedBy | null = this.asked === 'idle' ? 'idle' : this.asked || this.pending.size || !this.connected ? null : 'exited';
        const why = new ConsoleError(`Sessione chiusa${code ? ` (codice ${code})` : ''}${errTail.trim() ? `: ${errTail.trim().split('\n').pop()}` : ''}`);
        reject(why);
        for (const p of this.pending.values()) p.reject(why);
        this.pending.clear();
        clearTimeout(this.idle);
        this.onClose(by);
      });
      this.child.on('error', (e) => reject(new ConsoleError(e.message)));
    });
    // senza un gestore la promise rifiutata prima di un await farebbe un «unhandled rejection»
    this.ready.catch(() => {});
    this.child.stdin.write(token + '\n');
    this.touch();
  }

  /** L'inattività si conta da quando non c'è più nulla in corso: un comando lungo non viene chiuso a metà. */
  private touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close('idle'), this.idleMs);
  }

  private request(op: string, fields: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new ConsoleError('Sessione chiusa'));
    const id = this.nextId++;
    clearTimeout(this.idle);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(JSON.stringify({ id, op, ...fields }) + '\n');
    });
  }

  async analyze(text: string): Promise<Analysis> {
    return (await this.request('analyze', { text })) as unknown as Analysis;
  }

  async run(text: string, width = 160): Promise<RunOutput> {
    this.busy = true;
    try {
      const r = (await this.request('run', { text, width })) as unknown as RunOutput & { error?: string };
      if (r.error && !r.errors) return { ok: false, output: '', table: null, errors: [r.error], warnings: [], truncated: false, ms: 0 };
      // ConvertTo-Json: un elenco vuoto o di un solo elemento può arrivare come null o come valore singolo
      const list = <T,>(v: T[] | T | null | undefined): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
      return { ...r, errors: list(r.errors), warnings: list(r.warnings), table: r.table ?? null };
    } finally {
      this.busy = false;
    }
  }

  /**
   * Il token per il prossimo comando. Ci si ricollega solo se quello in uso sta per scadere: ogni collegamento carica di
   * nuovo il modulo Exchange (~100 MB che PowerShell non libera). Se non riesce la sessione si chiude: resterebbe
   * «connessa» ma ferma, invece così il comando dopo ne apre una nuova.
   */
  async refreshToken(token: string) {
    if (token === this.token || !expiresSoon(this.token)) return;
    try {
      await this.reconnect(token);
    } catch (e) {
      this.close();
      throw new ConsoleError(`${(e as Error).message} La sessione è stata chiusa: ripeti il comando per riaprirla.`);
    }
  }

  private async reconnect(token: string) {
    const r = await this.request('reconnect', { token });
    if (!r.ok) throw new ConsoleError(`Rinnovo della connessione non riuscito: ${String(r.error)}`);
    this.token = token;
  }

  close(asked: 'stopped' | 'idle' = 'stopped') {
    if (this.closed) return;
    this.closed = true;
    this.asked = asked;
    this.child.kill();
  }
}
