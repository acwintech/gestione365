import { describe, expect, it } from 'vitest';
import { evaluateTenant, evaluateTenantData, summarizeTenant } from './tenant';
import { parseTenantInput, tenantConflict } from './clients';
import { sampleTenantSnapshot } from './sample';
import type { TenantSnapshot } from './raw';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const HOUR = 3_600_000;
const sample = () => sampleTenantSnapshot(NOW);
const check = (id: string, s: TenantSnapshot = sample()) => evaluateTenant(s, { now: NOW }).checks.find((c) => c.id === id);
const status = (id: string, s?: TenantSnapshot) => check(id, s)?.status;

describe('tenant di esempio', () => {
  it('conta i controlli per gravità', () => {
    expect(evaluateTenant(sample(), { now: NOW }).summary).toEqual({ crit: 2, warn: 6, info: 3, ok: 11, nd: 0, accepted: 0 });
  });
  it('accesso condizionale: una policy attiva protegge, quella in sola segnalazione no', () => {
    expect(check('baseline')).toMatchObject({ status: 'ok', value: '1 policy di accesso condizionale attiva' });
    expect(check('mfa-policy')).toMatchObject({ status: 'ok', value: 'MFA per tutti' });
    expect(check('mfa-policy')!.detail).toContain('1 esclusione');
    expect(status('legacy-auth')).toBe('warn');
    expect(check('ca-report-only')!.items).toEqual(['Blocca autenticazione legacy']);
  });
  it('Global Admin senza MFA è critico; gli utenti senza MFA si contano tra gli account attivi', () => {
    expect(check('global-admins')).toMatchObject({ status: 'ok', value: '2' });
    expect(check('admin-mfa')).toMatchObject({ status: 'crit', items: ['anna.rossi@studioesempio.it'] });
    expect(check('users-mfa')).toMatchObject({ status: 'warn', value: '3 su 9 senza MFA' });
  });
  it('Secure Score con la variazione sul periodo', () => {
    const r = evaluateTenant(sample(), { now: NOW });
    expect(r.secureScore).toMatchObject({ pct: 58.3, delta: 1.7, deltaDays: 30 });
    expect(r.secureScore!.history.map((h) => h.pct)).toEqual([56.6, 59.8, 58.3]);
    expect(status('secure-score')).toBe('ok');
  });
  it('domini: il principale in regola, il vecchio con SPF doppio, DKIM spento e DMARC a none', () => {
    const { domains } = evaluateTenant(sample(), { now: NOW });
    expect(domains.map((d) => [d.name, d.dns?.status ?? null])).toEqual([
      ['studioesempio.it', 'ok'],
      ['vecchio-studioesempio.it', 'crit'],
      ['studioesempio.onmicrosoft.com', null],
    ]);
    expect(check('dns')).toMatchObject({
      status: 'crit',
      value: '1 su 2 domini da sistemare',
      items: ['vecchio-studioesempio.it — posta ricevuta da un altro servizio; 2 record SPF: vale come nessuno; DKIM non attivo; DMARC in sola osservazione (p=none)'],
    });
  });
  it('DNS: un problema solo si legge direttamente nella riga, con la sua spiegazione', () => {
    const s = sample();
    s.dns = [{ ...s.dns[0], dmarc: { records: ['v=DMARC1; p=none; rua=mailto:x@y.it'], error: null } }];
    s.graph.domains = s.graph.domains!.filter((d) => d.name !== 'vecchio-studioesempio.it');
    expect(check('dns', s)).toMatchObject({
      status: 'warn',
      value: 'DMARC in sola osservazione (p=none)',
      detail: '«p=none» è solo monitoraggio: i messaggi falsi vengono comunque consegnati.',
      items: [],
    });
    // con più domini controllati si dice anche quale
    const two = sample();
    two.dns[1] = { ...two.dns[0], domain: two.dns[1].domain, dmarc: { records: [], error: null } };
    two.exo!.dkim![1] = { ...two.exo!.dkim![0], domain: two.dns[1].domain };
    expect(check('dns', two)!.value).toBe('vecchio-studioesempio.it: DMARC assente');
  });
  it('DNS: solo avvisi su più record sono «da migliorare», non «da sistemare»; tutto in regola lo dice', () => {
    const s = sample();
    s.dns = [{ ...s.dns[0], dmarc: { records: ['v=DMARC1; p=none'], error: null }, txt: { records: ['v=spf1 include:spf.protection.outlook.com ?all'], error: null } }];
    s.graph.domains = s.graph.domains!.filter((d) => d.name !== 'vecchio-studioesempio.it');
    expect(check('dns', s)).toMatchObject({ status: 'warn', value: '1 su 1 dominio da migliorare', items: ['studioesempio.it — SPF neutro (?all); DMARC in sola osservazione (p=none)'] });
    s.dns = [sample().dns[0]];
    expect(check('dns', s)).toMatchObject({ status: 'ok', value: '1 dominio in regola', items: [] });
  });
  it('DNS che non risponde per nessun dominio: non letto, non «in regola»', () => {
    const s = sample();
    const down = { records: [], error: 'ETIMEOUT' };
    s.dns = s.dns.map((d) => ({ ...d, mx: down, txt: down, dmarc: down, dkim: { selector1: down, selector2: down } }));
    expect(check('dns', s)).toMatchObject({ status: 'nd', value: 'non letto' });
  });
  it('posta, file, app e servizio', () => {
    expect(status('smtp-auth')).toBe('warn');
    expect(status('auto-forward')).toBe('ok');
    expect(status('audit-log')).toBe('ok');
    expect(check('onedrive')).toMatchObject({ status: 'warn', value: '4 account, 1,45 TB' });
    expect(status('sharepoint')).toBe('ok');
    expect(check('app-secrets')).toMatchObject({ status: 'warn', value: '1 in scadenza' });
    expect(check('service-health')).toMatchObject({ status: 'info', value: '1 avviso' });
    expect(check('retention-policies')!.items[0]).toBe('Default MRM Policy (predefinita) — 8 caselle');
  });
  it('app di terze parti: contano solo i permessi su posta e file; il consenso dei singoli utenti è da attenzionare', () => {
    const apps = check('oauth-apps')!;
    expect(apps.status).toBe('warn');
    expect(apps.items).toEqual([
      'Backup Cloud Pro — tutta l’organizzazione: Mail.ReadWrite, Files.ReadWrite.All',
      'PDF Merger Free (editore non verificato) — 2 utenti: Mail.Read',
    ]);
    const s = sample();
    s.graph.apps = s.graph.apps!.filter((a) => a.appId !== 'app-2');
    expect(status('oauth-apps', s)).toBe('info');
  });
  it('questa app non è «di terze parti», anche con permessi di scrittura', () => {
    const s = sample();
    s.graph.apps = [{ appId: 'ABCD-1234', name: 'Gestione 365', publisher: null, verified: false, adminScopes: ['User.ReadWrite.All', 'RoleManagement.ReadWrite.Directory'], userScopes: [], users: 0 }];
    expect(evaluateTenant(s, { now: NOW }).checks.find((c) => c.id === 'oauth-apps')?.status).toBe('info');
    expect(evaluateTenant(s, { now: NOW, ownAppId: 'abcd-1234' }).checks.find((c) => c.id === 'oauth-apps')?.status).toBe('ok');
  });
});

describe('protezione degli accessi', () => {
  it('con i Security Defaults attivi i controlli su MFA e legacy non servono', () => {
    const s = sample();
    s.graph.securityDefaults = true;
    expect(check('baseline', s)).toMatchObject({ status: 'ok', value: 'Security Defaults attivi' });
    expect(check('mfa-policy', s)).toBeUndefined();
    expect(check('legacy-auth', s)).toBeUndefined();
  });
  it('né Security Defaults né policy attive: critico, anche se ci sono policy spente o in segnalazione', () => {
    const s = sample();
    s.graph.caPolicies = s.graph.caPolicies!.filter((p) => p.state !== 'enabled');
    expect(check('baseline', s)).toMatchObject({ status: 'crit', value: 'nessuna' });
    expect(check('baseline', s)!.detail).toContain('sola segnalazione');
    s.graph.caPolicies = [];
    expect(check('baseline', s)!.detail).toContain('sola password');
  });
  it('una policy MFA limitata ad alcune app o ai soli amministratori non vale «per tutti»', () => {
    const s = sample();
    Object.assign(s.graph.caPolicies![0], { allApps: false });
    expect(status('mfa-policy', s)).toBe('warn');
    Object.assign(s.graph.caPolicies![0], { allApps: true, allUsers: false, includeRoles: ['62e90394-69f5-4237-9190-012177145e10'] });
    expect(status('mfa-policy', s)).toBe('warn');
    Object.assign(s.graph.caPolicies![0], { allUsers: true, controls: [], authStrength: 'MFA resistente al phishing' });
    expect(status('mfa-policy', s)).toBe('ok');
  });
  it('legacy bloccata da una policy attiva', () => {
    const s = sample();
    s.graph.caPolicies![1].state = 'enabled';
    expect(status('legacy-auth', s)).toBe('ok');
    expect(check('ca-report-only', s)).toBeUndefined();
  });
  it('Global Admin: uno solo o più di quattro sono da attenzionare', () => {
    const s = sample();
    s.graph.admins = s.graph.admins!.slice(0, 1);
    expect(check('global-admins', s)).toMatchObject({ status: 'warn', value: '1' });
    s.graph.admins = Array.from({ length: 5 }, (_, i) => ({ id: `a${i}`, upn: `a${i}@x.it`, name: `A${i}`, enabled: true, synced: false }));
    expect(check('global-admins', s)).toMatchObject({ status: 'warn', value: '5' });
  });
});

describe('sincronizzazione con Active Directory', () => {
  const synced = (hoursAgo: number | null) => {
    const s = sample();
    s.graph.org = { name: 'X', dirSync: true, lastDirSync: hoursAgo == null ? null : new Date(NOW - hoursAgo * HOUR).toISOString() };
    return check('dir-sync', s)!;
  };
  it('recente: in regola; ferma da un giorno o mai partita: da attenzionare', () => {
    expect(synced(1)).toMatchObject({ status: 'ok', value: 'ultima 1 ore fa' });
    expect(synced(23).status).toBe('ok');
    expect(synced(24).status).toBe('warn');
    expect(synced(72)).toMatchObject({ status: 'warn', value: 'ferma: ultima 3 giorni fa' });
    expect(synced(null).status).toBe('warn');
  });
});

describe('dati non letti', () => {
  it('senza Exchange i suoi controlli sono «non letto» con il motivo, e DKIM si giudica dai soli CNAME', () => {
    const s = sample();
    s.exo = null;
    s.exoError = 'PowerShell portatile non trovato: esegui npm run fetch-pwsh';
    const r = evaluateTenant(s, { now: NOW });
    for (const id of ['smtp-auth', 'auto-forward', 'audit-log', 'auto-expanding', 'retention-policies']) {
      expect(r.checks.find((c) => c.id === id)).toMatchObject({ status: 'nd', detail: s.exoError });
    }
    expect(r.domains[0].dns!.dkim.value).toBe('CNAME presenti');
    expect(r.notes[0]).toContain('PowerShell portatile non trovato');
  });
  it('una parte di Graph negata diventa «non letto» con il messaggio di Graph', () => {
    const s = sample();
    s.graph.health = null;
    s.graph.caPolicies = null;
    s.graph.errors = [{ part: 'health', message: 'Forbidden — accesso negato' }];
    expect(check('service-health', s)).toMatchObject({ status: 'nd', detail: 'Forbidden — accesso negato' });
    // le policy non si leggono e i Security Defaults sono spenti: non si può dire né «protetto» né «scoperto»
    expect(status('baseline', s)).toBe('nd');
    expect(evaluateTenant(s, { now: NOW }).summary.nd).toBe(4);
  });
  it('senza l’elenco dei domini da Graph si mostrano quelli controllati nel DNS', () => {
    const s = sample();
    s.graph.domains = null;
    expect(evaluateTenant(s, { now: NOW }).domains.map((d) => d.name)).toEqual(['studioesempio.it', 'vecchio-studioesempio.it']);
  });
});

describe('riepilogo', () => {
  it('unisce licenze e controlli del tenant', () => {
    const d = evaluateTenantData(sample(), { now: NOW, prices: { O365_BUSINESS_PREMIUM: 10 } });
    // senza il report delle caselle anche la condivisa con licenza conta come sprecata:
    // Business Standard a 10 € (a mano), Exchange P2 a 6,90 € (listino)
    expect(summarizeTenant(d)).toMatchObject({ takenAt: d.takenAt, availableLicenses: 3, wastedLicenses: 3, monthlyWaste: 46.9, crit: 2, warn: 6 });
  });
});

describe('un cliente = un tenant', () => {
  const A = 'aaaaaaaa-0000-0000-0000-000000000001';
  const B = 'bbbbbbbb-0000-0000-0000-000000000002';
  const ferri = { id: '1', name: 'Ferri', tenantId: A, tenantDomain: 'ferri.onmicrosoft.com' };
  const brandi = { id: '2', name: 'Brandi', tenantId: B };
  const nuovo = { id: '3', name: 'Nuovo' };
  const all = [ferri, brandi, nuovo];

  it('accetta lo stesso tenant, anche scritto in maiuscolo', () => {
    expect(tenantConflict(ferri, A.toUpperCase(), 'admin@ferri.it', all)).toBeNull();
  });
  it('rifiuta il login di un cliente collegato su un altro tenant', () => {
    expect(tenantConflict(ferri, B, 'admin@brandi.it', all)).toContain('resta collegato a ferri.onmicrosoft.com');
  });
  it('rifiuta un cliente nuovo su un tenant già collegato, accetta un tenant mai visto', () => {
    expect(tenantConflict(nuovo, B, 'admin@brandi.it', all)).toContain('già collegato al cliente «Brandi»');
    expect(tenantConflict(nuovo, 'cccccccc-0000-0000-0000-000000000003', 'admin@altro.it', all)).toBeNull();
  });
});

describe('Global Admin: gruppi, ospiti e MFA non letta', () => {
  const withAdmins = (admins: NonNullable<TenantSnapshot['graph']['admins']>) => {
    const s = sample();
    s.graph.admins = admins;
    return s;
  };
  const base = { enabled: true, synced: false };
  it('un admin senza dati MFA non conta come registrato: «non verificato»', () => {
    const s = withAdmins([
      { id: 'adm', upn: 'admin@x.it', name: 'Admin', ...base },
      { id: 'nuovo', upn: 'nuovo@x.it', name: 'Nuovo', ...base },
    ]);
    expect(check('admin-mfa', s)).toMatchObject({ status: 'warn', value: '1 non verificati', items: ['nuovo@x.it'] });
  });
  it('l’ospite non si verifica da qui e non rende il controllo né critico né «tutti registrati»', () => {
    const s = withAdmins([
      { id: 'adm', upn: 'admin@x.it', name: 'Admin', ...base },
      { id: 'msp', upn: 'tecnico_msp.it#EXT#@x.onmicrosoft.com', name: 'Tecnico', ...base },
    ]);
    const c = check('admin-mfa', s)!;
    expect(c.status).toBe('ok');
    expect(c.detail).toContain('ospite');
    expect(c.items).toEqual(['tecnico_msp.it#EXT#@x.onmicrosoft.com (ospite)']);
  });
  it('i membri di un gruppo con il ruolo si contano e si controllano; senza MFA restano critici', () => {
    const s = withAdmins([
      { id: 'adm', upn: 'admin@x.it', name: 'Admin', ...base },
      { id: 'u1', upn: 'anna@x.it', name: 'Anna', ...base, viaGroup: 'Amministratori IT' },
    ]);
    expect(check('global-admins', s)).toMatchObject({ value: '2', items: ['admin@x.it', 'anna@x.it (dal gruppo Amministratori IT)'] });
    expect(check('admin-mfa', s)).toMatchObject({ status: 'crit', items: ['anna@x.it'] });
  });
  it('nessun Global Admin attivo ha il suo messaggio, non «un solo Global Admin»', () => {
    const c = check('global-admins', withAdmins([{ id: 'adm', upn: 'admin@x.it', name: 'Admin', enabled: false, synced: false }]))!;
    expect(c).toMatchObject({ status: 'warn', value: '0' });
    expect(c.detail).toContain('Nessun Global Admin attivo');
  });
});

describe('Secure Score basso', () => {
  it('sotto il 50% è una nota, non «in regola»', () => {
    const s = sample();
    s.graph.secureScores = [{ date: '2026-12-09T00:00:00Z', current: 9, max: 56 }];
    expect(check('secure-score', s)).toMatchObject({ status: 'info', value: '16,1%' });
  });
});

describe('tenant scritto a mano (GDAP)', () => {
  it('riconosce l’ID del tenant, in minuscolo', () => {
    expect(parseTenantInput(' FDB877DC-BFC3-452A-B599-67B21458317C ')).toEqual({ tenantId: 'fdb877dc-bfc3-452a-b599-67b21458317c' });
  });
  it('riconosce un dominio, anche dentro un indirizzo email o un URL', () => {
    expect(parseTenantInput('studio.onmicrosoft.com')).toEqual({ domain: 'studio.onmicrosoft.com' });
    expect(parseTenantInput('admin@Studio-Rossi.it')).toEqual({ domain: 'studio-rossi.it' });
    expect(parseTenantInput('https://studiorossi.it/contatti')).toEqual({ domain: 'studiorossi.it' });
  });
  it('rifiuta il resto', () => {
    expect(parseTenantInput('')).toHaveProperty('error');
    expect(parseTenantInput('studio rossi')).toHaveProperty('error');
    expect(parseTenantInput('localhost')).toHaveProperty('error');
  });
});
