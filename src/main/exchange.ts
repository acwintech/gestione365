// Exchange tramite PowerShell portatile: un processo per aggiornamento, lanciato su pwsh/mailboxes.ps1.
// Il token passa su stdin (mai in argomenti o variabili d'ambiente, visibili ad altri processi).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ExoRaw } from '@core/raw';

export interface PwshPaths {
  pwsh: string;
  modules: string;
  scripts: string;
}

export function pwshPaths(appPath: string): PwshPaths {
  return {
    pwsh: path.join(appPath, 'resources', 'pwsh', 'pwsh'),
    modules: path.join(appPath, 'resources', 'modules'),
    scripts: path.join(appPath, 'pwsh'),
  };
}

export interface ScriptProgress {
  phase: string;
  done: number;
  total: number;
  current: string;
}

const TIMEOUT_MS = 30 * 60_000;

export function runMailboxScript(
  paths: PwshPaths,
  token: string,
  upn: string,
  onProgress: (p: ScriptProgress) => void,
  signal: AbortSignal,
): Promise<ExoRaw> {
  return new Promise((resolve, reject) => {
    if (!existsSync(paths.pwsh)) return reject(new Error('PowerShell portatile non trovato: esegui npm run fetch-pwsh'));

    const child = spawn(paths.pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(paths.scripts, 'mailboxes.ps1')], {
      env: {
        ...process.env,
        EXO_UPN: upn,
        // solo i moduli del progetto + quelli di base del pwsh portatile
        PSModulePath: paths.modules + path.delimiter + path.join(path.dirname(paths.pwsh), 'Modules'),
        POWERSHELL_TELEMETRY_OPTOUT: '1',
        POWERSHELL_UPDATECHECK: 'Off',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      signal,
      timeout: TIMEOUT_MS,
    });

    let stdout = '';
    let errTail = '';
    let errBuf = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      errBuf += d;
      const lines = errBuf.split('\n');
      errBuf = lines.pop() ?? '';
      for (const l of lines) {
        if (l.startsWith('@@p ')) {
          try {
            onProgress(JSON.parse(l.slice(4)) as ScriptProgress);
          } catch {
            /* riga incompleta: si ignora */
          }
        } else if (l.trim()) errTail = (errTail + '\n' + l).slice(-2000);
      }
    });

    child.on('error', (e) => {
      if ((e as Error).name === 'AbortError') reject(new Error('Aggiornamento annullato'));
      else reject(e);
    });
    child.on('close', (code, sig) => {
      if (signal.aborted) return reject(new Error('Aggiornamento annullato'));
      const line = stdout.split('\n').reverse().find((l) => l.startsWith('@@result '));
      if (!line) {
        const why = sig === 'SIGTERM' ? 'tempo scaduto' : `codice ${code}`;
        return reject(new Error(`PowerShell terminato senza risultato (${why})${errTail ? `: ${errTail.trim().split('\n').pop()}` : ''}`));
      }
      const res = JSON.parse(line.slice(9)) as ExoRaw & { ok: boolean; error?: string };
      if (!res.ok) return reject(new Error(`Exchange: ${explain(res.error ?? 'errore sconosciuto')}`));
      resolve(res);
    });

    child.stdin.end(token + '\n');
  });
}

/** Messaggi di Exchange più frequenti, con cosa fare. */
function explain(msg: string): string {
  if (/UnAuthorized|401/i.test(msg)) return `${msg} — l'account non ha i permessi Exchange o manca il consenso a Exchange.ManageV2: ripeti il consenso amministratore.`;
  if (/not a well formed JWT|expired/i.test(msg)) return `${msg} — accedi di nuovo al cliente.`;
  return msg;
}
