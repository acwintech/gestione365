// Exchange tramite PowerShell portatile: un processo per aggiornamento, lanciato su uno script di pwsh/.
// Il token passa su stdin (mai in argomenti o variabili d'ambiente, visibili ad altri processi).
// Protocollo degli script: righe «@@p {json}» su stderr per l'avanzamento, una riga «@@result {json}»
// su stdout alla fine, con `ok` e, se false, `error`.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

export interface PwshPaths {
  pwsh: string;
  modules: string;
  scripts: string;
  /** Solo nel portale: l'utente di sistema con cui gira PowerShell (vedi startPwsh). */
  runAs?: string;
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

/**
 * Avvia uno script di pwsh/. Nel portale (`runAs`) PowerShell gira con un utente suo, tramite doas (deploy/Dockerfile):
 * dalla Console si può scrivere qualsiasi comando, e con l'utente del server si leggerebbero i database, i token e
 * l'ambiente del server. Un processo di un altro utente non si può fermare con child.kill(): lo fa `kill`, sempre via doas.
 */
export function startPwsh(paths: PwshPaths, script: string, env: Record<string, string>): { child: ChildProcessWithoutNullStreams; kill: () => void } {
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(paths.scripts, script)];
  const [cmd, argv] = paths.runAs ? ['doas', ['-n', '-u', paths.runAs, paths.pwsh, ...args]] : [paths.pwsh, args];
  const child = spawn(cmd, argv, {
    env: {
      ...childEnv(),
      ...(paths.runAs ? { HOME: `/home/${paths.runAs}`, USER: paths.runAs, LOGNAME: paths.runAs } : {}),
      ...env,
      // solo i moduli del progetto + quelli di base del pwsh portatile
      PSModulePath: paths.modules + path.delimiter + path.join(path.dirname(paths.pwsh), 'Modules'),
      POWERSHELL_TELEMETRY_OPTOUT: '1',
      POWERSHELL_UPDATECHECK: 'Off',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // una scrittura verso un processo già finito (EPIPE) non deve far cadere l'app: la chiusura la riporta «close»
  child.stdin.on('error', () => {});

  let killing = false;
  const kill = () => {
    if (killing || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    if (!paths.runAs) return void child.kill();
    killing = true;
    // si riprova: nei primi istanti il processo è ancora di doas, e non si lascia fermare. Alla fine si forza.
    let n = 0;
    const attempt = () => {
      if (child.exitCode !== null || child.signalCode !== null || n >= 5) return;
      spawn('doas', ['-n', '-u', paths.runAs!, '/bin/kill', n++ < 3 ? '-TERM' : '-KILL', String(child.pid)], { stdio: 'ignore' }).on('error', () => {});
      setTimeout(attempt, 1500).unref();
    };
    attempt();
  };
  return { child, kill };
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

    if (signal.aborted) return reject(new Error('Aggiornamento annullato'));

    const { child, kill } = startPwsh(paths, script, { ...extraEnv, ...exoEnv(account) });
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      kill();
    }, TIMEOUT_MS);
    signal.addEventListener('abort', kill, { once: true });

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
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
      if (signal.aborted) return reject(new Error('Aggiornamento annullato'));
      const line = stdout.split('\n').reverse().find((l) => l.startsWith('@@result '));
      if (!line) {
        const why = expired ? 'tempo scaduto' : `codice ${code}`;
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

const UNAUTHORIZED = /UnAuthorized|\b401\b/i;

/** Messaggi di Exchange più frequenti, con cosa fare. */
export function explain(msg: string): string {
  if (UNAUTHORIZED.test(msg))
    return `${msg} — l'account non ha i permessi Exchange o manca il consenso dell'app. Se i ruoli sono stati assegnati da poco riprova più tardi, altrimenti controlla i ruoli e ripeti il consenso amministratore.`;
  if (/not a well formed JWT|expired/i.test(msg)) return `${msg} — accedi di nuovo al cliente.`;
  return msg;
}

/** I ruoli nuovi possono arrivare a Exchange anche dopo ore: per un giorno dal consenso un rifiuto si spiega così. */
const ROLES_LAG_MS = 24 * 3_600_000;
export const EXO_ROLES_PENDING =
  'Exchange: cliente collegato da poco, Microsoft sta ancora attivando i ruoli (UnAuthorized). Di solito bastano pochi minuti, ' +
  'a volte un’ora o più: riprova più tardi. Se domani succede ancora, controlla i ruoli dell’account e il consenso.';

/**
 * Una lettura di Exchange (o l'apertura della Console) che, se Exchange rifiuta l'account, si ripete una volta con un
 * token nuovo. Il token porta i ruoli di quando è stato emesso e si riusa per circa un'ora: preso appena collegato un
 * cliente GDAP può essere senza ruoli, e resterebbe rifiutato anche dopo che Microsoft li ha attivati.
 * Non per gli script che scrivono: ripeterli da soli non è sicuro.
 */
export async function withFreshToken<T>(token: string, renew: () => Promise<string>, run: (token: string) => Promise<T>, consentAt?: string): Promise<T> {
  const refused = (e: unknown) => UNAUTHORIZED.test((e as Error | null)?.message ?? '');
  try {
    return await run(token);
  } catch (e) {
    if (!refused(e)) throw e;
  }
  const fresh = await renew();
  try {
    return await run(fresh);
  } catch (e) {
    if (refused(e) && consentAt && Date.now() - Date.parse(consentAt) < ROLES_LAG_MS) throw new Error(EXO_ROLES_PENDING);
    throw e;
  }
}
