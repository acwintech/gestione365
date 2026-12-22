// Gli script veri di pwsh/ con il PowerShell portatile e un modulo Exchange finto. Senza `npm run fetch-pwsh` si saltano.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ExoRaw } from '@core/raw';
import { ConsoleSession } from './console';
import { EXO_ROLES_PENDING, pwshPaths, runScript, withFreshToken } from './exchange';

const paths = pwshPaths(process.cwd());
// a: utente con archivio; b: condivisa con licenza; c: condivisa, GUID del database non più valido; d: statistiche illeggibili
const FAKE = `
$script:g = { param($n) [guid]"00000000-0000-0000-0000-00000000000$n" }
function Connect-ExchangeOnline { param($AccessToken, $UserPrincipalName, $DelegatedOrganization, [switch]$ShowBanner) }
function Disconnect-ExchangeOnline { [CmdletBinding(SupportsShouldProcess)] param() }
function Get-OrganizationConfig { [pscustomobject]@{ AutoExpandingArchiveEnabled = $false; AutoArchivingThresholdPercentage = 96 } }
function Get-AcceptedDomain { if ($env:LENTO) { [Console]::Error.WriteLine('@@p {"phase":"fermo","done":0,"total":0,"current":""}'); Start-Sleep 60 }; [pscustomobject]@{ DomainName = 'studio.it' } }
function Get-RetentionPolicyTag { [CmdletBinding()] param() }
function Get-RetentionPolicy { [CmdletBinding()] param() }
function Get-EXOMailbox { param($ResultSize, $RecipientTypeDetails, $Properties)
  foreach ($r in @(@('a',1,'UserMailbox',9), @('b',2,'SharedMailbox',0), @('c',3,'SharedMailbox',0), @('d',4,'UserMailbox',0))) {
    [pscustomobject]@{ ExternalDirectoryObjectId = $r[0]; DisplayName = $r[0]; PrimarySmtpAddress = "$($r[0])@studio.it"; UserPrincipalName = "$($r[0])@studio.it"; RecipientTypeDetails = $r[2]
      ExchangeGuid = (& $script:g $r[1]); DatabaseGuid = (& $script:g 5); ArchiveGuid = (& $script:g $r[3]); ProhibitSendReceiveQuota = '50 GB (53,687,091,200 bytes)' } } }
function Get-Mailbox { [CmdletBinding()] param($Identity, $RecipientTypeDetails, $ResultSize)
  if ($Identity) { return [pscustomobject]@{ ExternalDirectoryObjectId = $Identity; PersistedCapabilities = @('singola') } }
  [pscustomobject]@{ ExternalDirectoryObjectId = 'b'; PersistedCapabilities = @('BPOS_S_Enterprise') } }
function Export-MailboxDiagnosticLogs { [CmdletBinding()] param($Identity, [switch]$ExtendedProperties) throw 'niente' }
function Get-EXOMailboxStatistics { [CmdletBinding()] param($Identity, $ExchangeGuid, $DatabaseGuid, [switch]$Archive)
  $via = if ($ExchangeGuid) { ([string]$ExchangeGuid)[-1] } else { $Identity }
  if ($via -in '3', '4', 'd') { throw "non letta $via" }
  $n = if ($Archive) { 100 } elseif ($ExchangeGuid) { 10 } else { 20 }
  [pscustomobject]@{ ItemCount = $n; TotalItemSize = "1 KB ($n bytes)"; TotalDeletedItemSize = '0 B (0 bytes)' } }
`;

describe('withFreshToken', () => {
  const refusal = new Error('Exchange: UnAuthorized');
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  /** Exchange finto: rifiuta i token di `bad`. Torna l'esito e i token provati. */
  const go = async (bad: string[], consentAt?: string, error = refusal) => {
    const tried: string[] = [];
    const run = async (t: string) => (tried.push(t), bad.includes(t) ? Promise.reject(error) : t);
    const result = await withFreshToken('vecchio', async () => 'nuovo', run, consentAt).catch((e: Error) => e.message);
    return { result, tried };
  };

  it('token accettato: nessun rinnovo', async () => {
    expect(await go([])).toEqual({ result: 'vecchio', tried: ['vecchio'] });
  });
  it('rifiutato: riprova una volta con un token nuovo', async () => {
    expect(await go(['vecchio'], hoursAgo(1))).toEqual({ result: 'nuovo', tried: ['vecchio', 'nuovo'] });
  });
  it('rifiutato anche il nuovo: i ruoli si stanno attivando solo se il consenso è recente', async () => {
    const both = ['vecchio', 'nuovo'];
    expect(await go(both, hoursAgo(1))).toEqual({ result: EXO_ROLES_PENDING, tried: both });
    expect((await go(both, hoursAgo(25))).result).toBe(refusal.message);
    expect((await go(both)).result).toBe(refusal.message);
  });
  it('un altro errore non si ripete', async () => {
    expect(await go(['vecchio'], hoursAgo(1), new Error('Aggiornamento annullato'))).toEqual({ result: 'Aggiornamento annullato', tried: ['vecchio'] });
  });
});

describe.skipIf(!existsSync(paths.pwsh))('script Exchange', () => {
  let dir: string;
  let modules: string;
  let doasLog: string;
  const PATH = process.env.PATH;
  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'g365-exo-'));
    modules = path.join(dir, 'modules');
    mkdirSync(path.join(modules, 'ExchangeOnlineManagement'), { recursive: true });
    writeFileSync(path.join(modules, 'ExchangeOnlineManagement', 'ExchangeOnlineManagement.psm1'), FAKE);
    // un doas finto: annota chi avvia cosa, poi esegue il comando come farebbe quello vero (exec, stesso pid). La casa
    // dell'utente non esiste su questo computer: se ne usa una temporanea
    doasLog = path.join(dir, 'doas.log');
    mkdirSync(path.join(dir, 'bin'));
    writeFileSync(path.join(dir, 'bin', 'doas'), `#!/bin/sh\n[ "$1 $2" = "-n -u" ] || exit 9\nshift 2\necho "$1 $2 HOME=$HOME" >> "${doasLog}"\nshift\nexport HOME="${dir}"\nexec "$@"\n`);
    chmodSync(path.join(dir, 'bin', 'doas'), 0o755);
    process.env.PATH = path.join(dir, 'bin') + path.delimiter + PATH;
  });
  afterAll(() => {
    process.env.PATH = PATH;
    rmSync(dir, { recursive: true, force: true });
  });
  const run = (o: { runAs?: string; signal?: AbortSignal; env?: Record<string, string>; onProgress?: () => void } = {}) =>
    runScript<ExoRaw>({ ...paths, modules, runAs: o.runAs }, 'mailboxes.ps1', 'token-finto', { upn: 'a@b.it' }, o.onProgress ?? (() => {}), o.signal ?? new AbortController().signal, o.env);

  it('caselle: statistiche per GUID, con -Identity se il GUID non risponde; licenze delle condivise in una lettura', async () => {
    const r = await run();
    const by = Object.fromEntries(r.mailboxes.map((m) => [m.id, m]));
    expect(by.a).toMatchObject({ items: 10, primaryBytes: 10, archive: true, archiveBytes: 100, archiveItems: 100, capabilities: null, statsError: null });
    expect(by.b).toMatchObject({ items: 10, capabilities: ['BPOS_S_Enterprise'], archive: false });
    expect(by.c).toMatchObject({ items: 20, capabilities: ['singola'], statsError: null });
    expect(by.d).toMatchObject({ items: null, statsError: 'non letta d' });
  }, 60_000);

  it('con runAs PowerShell parte da doas, con la casa di quell’utente, e l’annullamento lo ferma', async () => {
    const ac = new AbortController();
    const t = Date.now();
    await expect(run({ runAs: 'exo', signal: ac.signal, env: { LENTO: '1' }, onProgress: () => ac.abort() })).rejects.toThrow('Aggiornamento annullato');
    expect(Date.now() - t).toBeLessThan(30_000);
    const log = readFileSync(doasLog, 'utf8');
    expect(log).toContain(`exo ${paths.pwsh} HOME=/home/exo`);
    expect(log).toContain('exo /bin/kill');
  }, 60_000);

  it('con runAs la Console si apre, risponde e si chiude', async () => {
    let closed!: () => void;
    const done = new Promise<void>((r) => (closed = r));
    const s = new ConsoleSession({ ...paths, modules, runAs: 'exo' }, 'token-finto', { upn: 'a@b.it' }, () => closed());
    await s.ready;
    expect((await s.run('$HOME')).output.trim()).toBe(dir);
    s.close();
    await done;
  }, 60_000);
});
