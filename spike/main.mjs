// Spike Fase 0 — codice da buttare, serve solo a rispondere a domande tecniche.
// Verifica: login in finestra Electron con partizione per cliente, token Graph + Exchange da MSAL,
// Connect-ExchangeOnline -AccessToken con PowerShell portatile, portali già loggati.
import { app, BrowserWindow, ipcMain, session, safeStorage } from 'electron';
import { PublicClientApplication, CryptoProvider, InteractionRequiredAuthError } from '@azure/msal-node';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PWSH = path.join(ROOT, 'resources', 'pwsh', 'pwsh');
const MODULES = path.join(ROOT, 'resources', 'modules');
const SELFTEST = process.argv.includes('--selftest');

const GRAPH_SCOPES = ['https://graph.microsoft.com/.default'];
const EXO_SCOPES = ['https://outlook.office365.com/.default'];
const PORTALS = {
  admin: 'https://admin.microsoft.com/',
  exchange: 'https://admin.exchange.microsoft.com/',
  entra: 'https://entra.microsoft.com/',
};

app.setName('Gestione365-spike');

// ---------- PowerShell portatile ----------
function runPwsh(args, env = {}) {
  return new Promise((resolve) => {
    if (!existsSync(PWSH)) return resolve({ ok: false, error: `PowerShell non trovato in ${PWSH}: esegui npm run fetch-pwsh` });
    const t0 = Date.now();
    const child = spawn(PWSH, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(HERE, 'exo-probe.ps1'), ...args], {
      env: {
        ...process.env,
        ...env,
        // solo moduli del progetto + quelli di base del pwsh portatile
        PSModulePath: MODULES + path.delimiter + path.join(path.dirname(PWSH), 'Modules'),
        POWERSHELL_TELEMETRY_OPTOUT: '1',
        POWERSHELL_UPDATECHECK: 'Off',
      },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => {
      const line = stdout.trim().split('\n').reverse().find((l) => l.trim().startsWith('{'));
      let json = null;
      try { json = line ? JSON.parse(line) : null; } catch { /* sotto */ }
      resolve({ exitCode: code, totalMs: Date.now() - t0, result: json, stderr: stderr.trim() || undefined, rawStdout: json ? undefined : stdout.trim() });
    });
  });
}

if (SELFTEST) {
  app.whenReady().then(async () => {
    const r = await runPwsh(['-SelfTest']);
    console.log(JSON.stringify({ electron: process.versions.electron, node: process.versions.node, ...r }, null, 2));
    app.exit(r.result?.ok ? 0 : 1);
  });
} else {
  startApp();
}

function startApp() {
  let config, pca, clients = [];
  const dataDir = () => app.getPath('userData');
  const cacheFile = () => path.join(dataDir(), 'msal-cache.bin');
  const clientsFile = () => path.join(dataDir(), 'clients.json');

  // ---------- Cache MSAL cifrata col Portachiavi ----------
  const cachePlugin = {
    async beforeCacheAccess(ctx) {
      if (!existsSync(cacheFile())) return;
      const enc = await fs.readFile(cacheFile());
      ctx.tokenCache.deserialize(safeStorage.decryptString(enc));
    },
    async afterCacheAccess(ctx) {
      if (!ctx.cacheHasChanged) return;
      await fs.writeFile(cacheFile(), safeStorage.encryptString(ctx.tokenCache.serialize()));
    },
  };

  async function saveClients() { await fs.writeFile(clientsFile(), JSON.stringify(clients, null, 2)); }
  const findClient = (id) => { const c = clients.find((x) => x.id === id); if (!c) throw new Error('cliente non trovato'); return c; };

  // ---------- Login nella partizione del cliente ----------
  async function login(client) {
    const crypto = new CryptoProvider();
    const { verifier, challenge } = await crypto.generatePkceCodes();
    const url = await pca.getAuthCodeUrl({
      scopes: GRAPH_SCOPES,
      redirectUri: config.redirectUri,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      prompt: 'select_account',
      loginHint: client.upn || undefined,
    });

    const ses = session.fromPartition(client.partition);
    const code = await new Promise((resolve, reject) => {
      const win = new BrowserWindow({ width: 520, height: 720, title: `Login — ${client.name}`, webPreferences: { session: ses } });
      let done = false;
      ses.webRequest.onBeforeRequest({ urls: [config.redirectUri + '*'] }, (details, cb) => {
        cb({ cancel: true });
        if (done) return;
        done = true;
        const u = new URL(details.url);
        const err = u.searchParams.get('error');
        if (err) reject(new Error(`${err}: ${u.searchParams.get('error_description')}`));
        else resolve(u.searchParams.get('code'));
        win.close();
      });
      win.on('closed', () => { if (!done) { done = true; reject(new Error('finestra di login chiusa')); } });
      win.loadURL(url);
    });

    const res = await pca.acquireTokenByCode({ code, scopes: GRAPH_SCOPES, redirectUri: config.redirectUri, codeVerifier: verifier });
    Object.assign(client, {
      homeAccountId: res.account.homeAccountId,
      tenantId: res.account.tenantId,
      upn: res.account.username,
      loggedAt: new Date().toISOString(),
    });
    await saveClients();
    return { tenantId: client.tenantId, upn: client.upn, scopes: res.scopes };
  }

  // Consenso amministratore: concede TUTTI i permessi configurati ora nella registrazione dell'app,
  // poi rifà il login per avere token con gli scope aggiornati.
  async function adminConsent(client) {
    const tenant = client.tenantId || 'organizations';
    const url = `https://login.microsoftonline.com/${tenant}/adminconsent?client_id=${config.clientId}&redirect_uri=${encodeURIComponent(config.redirectUri)}`;
    const ses = session.fromPartition(client.partition);
    await new Promise((resolve, reject) => {
      const win = new BrowserWindow({ width: 520, height: 720, title: `Consenso admin — ${client.name}`, webPreferences: { session: ses } });
      let done = false;
      ses.webRequest.onBeforeRequest({ urls: [config.redirectUri + '*'] }, (details, cb) => {
        cb({ cancel: true });
        if (done) return;
        done = true;
        const u = new URL(details.url);
        if (u.searchParams.get('admin_consent') === 'True') resolve();
        else reject(new Error(`${u.searchParams.get('error') || 'consenso non dato'}: ${u.searchParams.get('error_description') || ''}`));
        win.close();
      });
      win.on('closed', () => { if (!done) { done = true; reject(new Error('finestra chiusa')); } });
      win.loadURL(url);
    });
    return { consenso: 'concesso', ...(await login(client)) };
  }

  async function getToken(client, scopes) {
    if (!client.homeAccountId) throw new Error('fai prima il login');
    const account = await pca.getTokenCache().getAccountByHomeId(client.homeAccountId);
    if (!account) throw new Error('account non più in cache: rifai il login');
    try {
      const r = await pca.acquireTokenSilent({ account, scopes, authority: `https://login.microsoftonline.com/${client.tenantId}` });
      return r.accessToken;
    } catch (e) {
      if (e instanceof InteractionRequiredAuthError) throw new Error(`serve di nuovo il login (${e.errorCode})`);
      throw e;
    }
  }

  async function graph(token, p) {
    const r = await fetch(`https://graph.microsoft.com/v1.0${p}`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await r.json().catch(() => null);
    if (!r.ok) return { status: r.status, error: body?.error?.message || r.statusText };
    return body;
  }

  // Decodifica il payload del JWT solo per mostrare audience e permessi (nessuna verifica di firma).
  const jwtInfo = (t) => {
    const p = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
    return { aud: p.aud, tid: p.tid, upn: p.upn || p.unique_name, scp: p.scp, roles: p.wids?.length ? `${p.wids.length} ruoli directory` : undefined, exp: new Date(p.exp * 1000).toISOString() };
  };

  // ---------- IPC ----------
  const handle = (ch, fn) => ipcMain.handle(ch, async (_e, ...a) => {
    try { return { ok: true, data: await fn(...a) }; } catch (e) { return { ok: false, error: e.message }; }
  });

  handle('config', async () => ({ clientId: config.clientId || null, redirectUri: config.redirectUri, pwsh: existsSync(PWSH), encryption: safeStorage.isEncryptionAvailable() }));
  handle('clients:list', async () => clients);
  handle('clients:add', async (name) => {
    const id = randomUUID();
    const c = { id, name: name || 'Cliente', partition: `persist:tenant-${id}` };
    clients.push(c); await saveClients();
    return c;
  });
  handle('clients:remove', async (id) => {
    const c = findClient(id);
    if (c.homeAccountId) {
      const acc = await pca.getTokenCache().getAccountByHomeId(c.homeAccountId);
      if (acc) await pca.getTokenCache().removeAccount(acc);
    }
    await session.fromPartition(c.partition).clearData();
    clients = clients.filter((x) => x.id !== id); await saveClients();
    return true;
  });
  handle('clients:login', async (id) => login(findClient(id)));
  handle('clients:consent', async (id) => adminConsent(findClient(id)));

  handle('probe:graph', async (id) => {
    const c = findClient(id);
    const t0 = Date.now();
    const token = await getToken(c, GRAPH_SCOPES);
    const [org, users, skus] = await Promise.all([
      graph(token, '/organization?$select=displayName,verifiedDomains'),
      graph(token, '/users?$top=5&$select=displayName,userPrincipalName,accountEnabled,assignedLicenses'),
      graph(token, '/subscribedSkus?$select=skuPartNumber,consumedUnits,prepaidUnits'),
    ]);
    return {
      ms: Date.now() - t0,
      token: jwtInfo(token),
      organization: org.value?.[0]?.displayName ?? org,
      users: users.value?.map((u) => `${u.userPrincipalName} (${u.assignedLicenses.length} licenze)`) ?? users,
      skus: skus.value?.map((s) => `${s.skuPartNumber}: ${s.consumedUnits}/${s.prepaidUnits.enabled}`) ?? skus,
    };
  });

  handle('probe:exo', async (id) => {
    const c = findClient(id);
    const token = await getToken(c, EXO_SCOPES);
    const r = await runPwsh([], { EXO_TOKEN: token, EXO_UPN: c.upn });
    return { token: jwtInfo(token), ...r };
  });

  handle('portal:open', async (id, key) => {
    const c = findClient(id);
    const win = new BrowserWindow({ width: 1280, height: 860, title: `${c.name} — ${key}`, webPreferences: { session: session.fromPartition(c.partition) } });
    win.loadURL(PORTALS[key]);
    return true;
  });

  // ---------- Avvio ----------
  app.whenReady().then(async () => {
    const cfgPath = path.join(HERE, 'config.json');
    config = existsSync(cfgPath) ? JSON.parse(await fs.readFile(cfgPath, 'utf8')) : {};
    config.redirectUri ||= 'https://login.microsoftonline.com/common/oauth2/nativeclient';
    if (existsSync(clientsFile())) clients = JSON.parse(await fs.readFile(clientsFile(), 'utf8'));
    if (config.clientId) {
      pca = new PublicClientApplication({
        auth: { clientId: config.clientId, authority: 'https://login.microsoftonline.com/organizations' },
        cache: { cachePlugin },
      });
    }

    const win = new BrowserWindow({
      width: 1100, height: 800, title: 'Gestione 365 — spike',
      webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true },
    });
    win.loadFile(path.join(HERE, 'index.html'));
  });
  app.on('window-all-closed', () => app.quit());
}
