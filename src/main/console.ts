// Console: una sessione PowerShell già collegata a Exchange per cliente (pwsh/console.ps1), aperta su
// richiesta e chiusa dopo un periodo di inattività. Il token passa su stdin come per gli aggiornamenti.
// Protocollo: una richiesta JSON per riga su stdin, una risposta «@@r {json}» per riga su stdout.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { PwshPaths } from './exchange';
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

/** Errore del protocollo o della sessione (processo chiuso, connessione fallita). */
export class ConsoleError extends Error {}

export class ConsoleSession {
  private child: ChildProcessWithoutNullStreams;
  private buf = '';
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private idle: NodeJS.Timeout | undefined;
  readonly ready: Promise<void>;
  busy = false;
  closed = false;
  /** Il token con cui la sessione è collegata: se MSAL ne dà uno nuovo, si ricollega. */
  token: string;

  constructor(paths: PwshPaths, token: string, upn: string, private onClose: () => void) {
    if (!existsSync(paths.pwsh)) throw new ConsoleError('PowerShell portatile non trovato: esegui npm run fetch-pwsh');
    this.token = token;
    this.child = spawn(paths.pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(paths.scripts, 'console.ps1')], {
      env: {
        ...process.env,
        EXO_UPN: upn,
        PSModulePath: paths.modules + path.delimiter + path.join(path.dirname(paths.pwsh), 'Modules'),
        POWERSHELL_TELEMETRY_OPTOUT: '1',
        POWERSHELL_UPDATECHECK: 'Off',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let errTail = '';
    this.child.stderr.setEncoding('utf8').on('data', (d: string) => (errTail = (errTail + d).slice(-2000)));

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
            if (r.ok) resolve();
            else reject(new ConsoleError(`Connessione a Exchange non riuscita: ${r.error ?? 'errore sconosciuto'}`));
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
              p.resolve(r);
            }
          }
        }
      });
      this.child.on('close', (code) => {
        clearTimeout(timer);
        this.closed = true;
        const why = new ConsoleError(`Sessione chiusa${code ? ` (codice ${code})` : ''}${errTail.trim() ? `: ${errTail.trim().split('\n').pop()}` : ''}`);
        reject(why);
        for (const p of this.pending.values()) p.reject(why);
        this.pending.clear();
        if (this.idle) clearTimeout(this.idle);
        this.onClose();
      });
      this.child.on('error', (e) => reject(new ConsoleError(e.message)));
    });
    // senza un gestore la promise rifiutata prima di un await farebbe un «unhandled rejection»
    this.ready.catch(() => {});
    this.child.stdin.write(token + '\n');
    this.touch();
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), IDLE_MS);
  }

  private request(op: string, fields: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new ConsoleError('Sessione chiusa'));
    const id = this.nextId++;
    this.touch();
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

  async reconnect(token: string) {
    const r = await this.request('reconnect', { token });
    if (!r.ok) throw new ConsoleError(`Rinnovo della connessione non riuscito: ${String(r.error)}`);
    this.token = token;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.child.kill();
  }
}
