// Exchange tramite PowerShell portatile: un processo per aggiornamento, lanciato su uno script di pwsh/.
// Il token passa su stdin (mai in argomenti o variabili d'ambiente, visibili ad altri processi).
// Protocollo degli script: righe «@@p {json}» su stderr per l'avanzamento, una riga «@@result {json}»
// su stdout alla fine, con `ok` e, se false, `error`.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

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

/**
 * Con chi PowerShell si collega a Exchange. `org` (dominio iniziale o ID del tenant del cliente) serve quando l'account
 * non è del cliente, cioè con l'accesso partner (GDAP): Exchange instrada la sessione con l'UPN, e l'UPN dell'account
 * partner la porta sui server del tenant partner. Lì le letture passano, le scritture no («Source server … doesn't have
 * write permission to target DC»). Con `org` lo script si collega con -DelegatedOrganization e finisce sul cliente.
 */
export interface ExoAccount {
  upn: string;
  org?: string;
}

export const exoEnv = (a: ExoAccount): Record<string, string> => ({ EXO_UPN: a.upn, ...(a.org ? { EXO_ORG: a.org } : {}) });

/**
 * L'ambiente per PowerShell: solo ciò che gli serve per partire. Quello del server ha i segreti del portale
 * (CLIENT_SECRET, SESSION_SECRET, PARTNER_KEY), e dalla Console chiunque leggerebbe `$env:…`.
 */
export function childEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const ok = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|TMPDIR|SSL_CERT_\w+|(HTTPS?|ALL|NO)_PROXY|DOTNET_\w+|__CF_USER_TEXT_ENCODING)$/i;
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined && ok.test(e[0])));
}

/** Lancia `pwsh/<script>` e restituisce il suo risultato (senza `ok`). */
export function runScript<T>(
  paths: PwshPaths,
  script: string,
  token: string,
  account: ExoAccount,
  onProgress: (p: ScriptProgress) => void,
  signal: AbortSignal,
  /** variabili in più per lo script (mai segreti: il token passa solo da stdin) */
  extraEnv: Record<string, string> = {},
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!existsSync(paths.pwsh)) return reject(new Error('PowerShell portatile non trovato: esegui npm run fetch-pwsh'));

    const child = spawn(paths.pwsh, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(paths.scripts, script)], {
      env: {
        ...childEnv(),
        ...extraEnv,
        ...exoEnv(account),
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
      // Un'eccezione qui dentro lascerebbe la promise aperta e l'aggiornamento «in corso» per sempre.
      let res: (T & { ok: true }) | { ok: false; error?: string };
      try {
        res = JSON.parse(line.slice(9));
      } catch {
        return reject(new Error('PowerShell ha restituito un risultato illeggibile (uscita troncata): riprova'));
      }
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
