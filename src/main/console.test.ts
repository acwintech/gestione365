// La console vera (pwsh/console.ps1) con il PowerShell portatile e un modulo Exchange finto: l'analisi che
// decide tra lettura e modifica, e l'esecuzione dei comandi. Senza `npm run fetch-pwsh` i test si saltano.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ACTIONS, buildCommand, initialParams } from '@core/actions';
import { ConsoleSession, expiresSoon } from './console';
import { childEnv, pwshPaths } from './exchange';

const paths = pwshPaths(process.cwd());
const FAKE_EXCHANGE = `
function Connect-ExchangeOnline { param($AccessToken, $UserPrincipalName, [switch]$ShowBanner) }
function Get-Mailbox { [pscustomobject]@{ DisplayName = 'Anna Rossi'; PrimarySmtpAddress = 'anna@studio.it' } }
function Set-Mailbox { param($Identity, $Type) }
# come gli oggetti veri di Get-EXOMailbox: nessuna vista, e le prime proprietà sono identificativi
function Get-EXOMailbox { [pscustomobject][ordered]@{ ExternalDirectoryObjectId = '1'; UserPrincipalName = 'anna@studio.it'; Alias = 'anna'; DisplayName = 'Anna Rossi'; EmailAddresses = 'SMTP:anna@studio.it'; PrimarySmtpAddress = 'anna@studio.it'; RecipientType = 'UserMailbox'; RecipientTypeDetails = 'UserMailbox'; Identity = 'anna'; Id = 'anna'; ExchangeVersion = '1'; Name = '0f1e'; DistinguishedName = 'CN=0f1e'; OrganizationId = 'o'; Guid = '2' } }
`;

const tokenExp = (minutes: number, id = 'a') => `${id}.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + minutes * 60 })).toString('base64url')}.x`;

it('scadenza del token: si rinnova solo negli ultimi minuti', () => {
  expect(expiresSoon(tokenExp(60))).toBe(false);
  expect(expiresSoon(tokenExp(3))).toBe(true);
  expect(expiresSoon('token-finto')).toBe(true);
});

it('i segreti del server non arrivano a PowerShell', () => {
  const env = childEnv({ PATH: '/bin', HOME: '/h', LANG: 'it', CLIENT_SECRET: 'x', SESSION_SECRET: 'x', PARTNER_KEY: 'x', PARTNER_TENANT_ID: 'x', ADMIN_USERS: 'x', DATA_DIR: 'x' });
  expect(env).toEqual({ PATH: '/bin', HOME: '/h', LANG: 'it' });
});

describe.skipIf(!existsSync(paths.pwsh))('token della sessione', () => {
  it('un token nuovo non ricollega se quello in uso è valido; se il rinnovo fallisce la sessione si chiude', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'g365-token-'));
    mkdirSync(path.join(dir, 'ExchangeOnlineManagement'));
    writeFileSync(
      path.join(dir, 'ExchangeOnlineManagement', 'ExchangeOnlineManagement.psm1'),
      "$script:n = 0\nfunction Connect-ExchangeOnline { param($AccessToken, $UserPrincipalName, [switch]$ShowBanner) $script:n++; if ($AccessToken -like 'rotto*') { throw 'memoria' } }\nfunction Get-Conto { $script:n }",
    );
    const open = async (token: string) => {
      const s = new ConsoleSession({ ...paths, modules: dir }, token, { upn: 'a@b.it' }, () => {});
      await s.ready;
      return s;
    };
    try {
      const [valid, old] = await Promise.all([open(tokenExp(60)), open(tokenExp(1))]);
      await valid.refreshToken(tokenExp(70, 'b'));
      expect((await valid.run('Get-Conto')).output.trim()).toBe('1');
      await old.refreshToken(tokenExp(1, 'b'));
      expect((await old.run('Get-Conto')).output.trim()).toBe('2');
      await expect(old.refreshToken('rotto')).rejects.toThrow(/ripeti il comando/);
      expect(old.closed).toBe(true);
      valid.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.skipIf(!existsSync(paths.pwsh))('console.ps1', () => {
  let dir: string;
  let s: ConsoleSession;
  let closed: Promise<void>;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'g365-console-'));
    mkdirSync(path.join(dir, 'ExchangeOnlineManagement'));
    writeFileSync(path.join(dir, 'ExchangeOnlineManagement', 'ExchangeOnlineManagement.psm1'), FAKE_EXCHANGE);
    // Promise.withResolvers non è nella lib TypeScript del progetto
    closed = new Promise((done) => {
      s = new ConsoleSession({ ...paths, modules: dir }, 'token-finto', { upn: 'admin@studio.it' }, () => done());
    });
    await s.ready;
  }, 60_000);
  afterAll(async () => {
    s.close();
    await closed;
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['Get-Mailbox', []],
    // alias risolti, parametri e blocchi di filtro
    ['Get-Mailbox | ? { $_.DisplayName -like "A*" } | select -First 1 | ft DisplayName', []],
    // un file su questo computer non è una modifica del tenant
    ['Get-Mailbox | Export-Csv caselle.csv', []],
    ['Get-Mailbox | Where-Object { $_.WhenCreated -gt (Get-Date) - (New-TimeSpan -Days 3) }', []],
    ["Set-Mailbox -Identity 'a@b.it' -Type Shared", ['Set-Mailbox']],
    // dentro un blocco, anche se la pipeline comincia con una lettura
    ['Get-Mailbox | ForEach-Object { Remove-Mailbox $_.Alias }', ['Remove-Mailbox']],
    ["iex 'Remove-Mailbox x'", ['Invoke-Expression']],
    ['& $comando', ['(comando dinamico)']],
    ['Comando-Inventato', ['Comando-Inventato']],
    ["[IO.File]::Delete('x')", ['[IO.File]::Delete']],
  ])('analisi di «%s»: modifiche %j', async (text, writes) => {
    expect(await s.analyze(text)).toMatchObject({ ok: true, writes, blocked: [] });
  });

  it.each([
    ['exit', 'exit'],
    ['if ($true) { exit 1 }', 'exit'],
    ['Get-Mailbox; Disconnect-ExchangeOnline', 'Disconnect-ExchangeOnline'],
  ])('«%s» è rifiutato: chiuderebbe la sessione', async (text, blocked) => {
    expect((await s.analyze(text)).blocked).toEqual([blocked]);
  });

  it('un comando che non si analizza non è valido', async () => {
    expect(await s.analyze('Get-Mailbox |')).toMatchObject({ ok: false, error: expect.any(String) });
  });

  it('break e continue restano nel comando: mai il risultato di quello precedente', async () => {
    expect((await s.run("'primo'")).output).toBe('primo');
    expect(await s.run('break')).toMatchObject({ ok: true, output: '' });
    expect((await s.run('1..3 | ForEach-Object { if ($_ -eq 2) { break }; $_ }')).output).toBe('1');
    expect(await s.run('continue')).toMatchObject({ ok: true, output: '' });
  });

  it('un risultato che vale zero, falso o vuoto è testo, non una tabella', async () => {
    expect(await s.run('@(1 | Where-Object { $_ -gt 5 }).Count')).toMatchObject({ ok: true, output: '0', table: null });
    expect(await s.run('$false')).toMatchObject({ ok: true, output: 'False', table: null });
    expect(await s.run("''")).toMatchObject({ ok: true, output: '', table: null });
  });

  it('le variabili restano tra un comando e l’altro', async () => {
    await s.run('$quanti = 41');
    expect((await s.run('$quanti + 1')).output).toBe('42');
  });

  it('gli oggetti arrivano come tabella, gli errori come errori', async () => {
    expect((await s.run('Get-Mailbox')).table).toMatchObject({ columns: ['DisplayName', 'PrimarySmtpAddress'], rows: [['Anna Rossi', 'anna@studio.it']], total: 1 });
    expect(await s.run("throw 'non va'")).toMatchObject({ ok: false, errors: ['non va'] });
  });

  it('senza una vista: davanti nome, indirizzo e tipo, fuori gli identificativi; dopo Select-Object decide il comando', async () => {
    expect((await s.run('Get-EXOMailbox')).table!.columns).toEqual(['DisplayName', 'PrimarySmtpAddress', 'RecipientTypeDetails', 'UserPrincipalName', 'Alias', 'EmailAddresses', 'RecipientType']);
    const chosen = ['Guid', 'ExternalDirectoryObjectId', 'Alias', 'Id', 'Identity', 'OrganizationId', 'ExchangeVersion', 'RecipientType'];
    expect((await s.run(`Get-EXOMailbox | Select-Object ${chosen.join(', ')}, DisplayName`)).table!.columns).toEqual(chosen);
  });

  // L'azione dichiara se modifica (la scheda chiede la modalità modifica), ma la conferma la decide
  // l'analisi: le due cose devono coincidere per ogni comando che un'azione può produrre.
  const params = { mailbox: 'anna.rossi@studio.it', user: 'bruno@studio.it', policy: 'Default MRM Policy', domain: 'studio.it', message: 'Assente', pct: '90', rights: 'Reviewer', days: '2', sender: 'x@y.it', recipient: 'z@y.it' };
  it.each(ACTIONS.map((a) => [a.id, a] as const))('azione «%s»: l’analisi la vede come la dichiara', async (_id, a) => {
    const r = await s.analyze(buildCommand(a, initialParams(a, params)));
    expect(r).toMatchObject({ ok: true, blocked: [] });
    expect(r.writes.length > 0, `modifiche viste: ${r.writes.join(', ') || 'nessuna'}`).toBe(a.writes);
  });
});
