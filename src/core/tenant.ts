// Regole della sezione Tenant: un controllo per impostazione, con verdetto e cosa fare.
// TypeScript puro: niente Electron, niente rete. Testato in tenant.test.ts.
import type { RawDomain, TenantSnapshot } from './raw';
import { SEVERITY_RANK, type Severity } from './mailboxes';
import { evaluateDns, type CellStatus, type DomainDns } from './dns';
import { evaluateLicenses, type LicenseOptions, type LicenseReport } from './license-report';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GB = 1024 ** 3;

export type CheckGroup = 'identita' | 'posta' | 'archiviazione' | 'dati' | 'app' | 'servizio';
export const CHECK_GROUPS: { key: CheckGroup; title: string }[] = [
  { key: 'identita', title: 'Identità e accesso' },
  { key: 'posta', title: 'Posta' },
  { key: 'archiviazione', title: 'Archiviazione e caselle' },
  { key: 'dati', title: 'File e report' },
  { key: 'app', title: 'App collegate' },
  { key: 'servizio', title: 'Stato del servizio' },
];

export interface Check {
  id: string;
  group: CheckGroup;
  title: string;
  /** nd = non letto (permesso mancante, Exchange non raggiungibile): `detail` dice perché. */
  status: CellStatus;
  value: string;
  detail: string | null;
  items: string[];
}

export interface DomainRow extends RawDomain {
  /** null = DNS non controllato (dominio *.onmicrosoft.com, non verificato o non usato per la posta). */
  dns: DomainDns | null;
}

export interface SecureScore {
  current: number;
  max: number;
  pct: number;
  /** Variazione in punti percentuali rispetto alla rilevazione più vecchia disponibile. */
  delta: number | null;
  deltaDays: number | null;
  history: { date: string; pct: number }[];
}

export interface TenantReport {
  checks: Check[];
  domains: DomainRow[];
  secureScore: SecureScore | null;
  summary: Record<CellStatus, number>;
  notes: string[];
}

/** Permessi delegati che danno accesso a posta, file o directory: un'app che li ha va conosciuta. */
const RISKY_SCOPE =
  /^(Mail\.|MailboxSettings\.ReadWrite|Files\.Read(Write)?\.All|Sites\.(Read|ReadWrite|Manage|FullControl)\.All|Directory\.(ReadWrite|AccessAsUser)\.All|User\.ReadWrite\.All|RoleManagement\.ReadWrite|full_access_as_user|(EWS|IMAP|POP)\.AccessAsUser\.All|Chat\.Read|Contacts\.Read)/i;

const pct1 = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
const size = (b: number) => (b >= 1024 * GB ? `${(b / (1024 * GB)).toLocaleString('it-IT', { maximumFractionDigits: 2 })} TB` : `${(b / GB).toLocaleString('it-IT', { maximumFractionDigits: 1 })} GB`);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function evaluateTenant(snap: TenantSnapshot, now = Date.now()): TenantReport {
  const { graph: g, exo } = snap;
  const checks: Check[] = [];
  const add = (group: CheckGroup, id: string, title: string, status: CellStatus, value: string, detail: string | null = null, items: string[] = []) =>
    checks.push({ id, group, title, status, value, detail, items });
  const unread = (group: CheckGroup, id: string, title: string, reason: string) => add(group, id, title, 'nd', 'non letto', reason);
  const why = (part: string) => g.errors.find((e) => e.part === part)?.message ?? 'Dato non disponibile.';
  const exoWhy = snap.exoError ?? 'Exchange non ha restituito questo dato.';

  // ───────── Identità e accesso ─────────
  const sd = g.securityDefaults;
  const ca = g.caPolicies;
  const on = ca?.filter((p) => p.state === 'enabled') ?? [];
  const reportOnly = ca?.filter((p) => p.state === 'enabledForReportingButNotEnforced') ?? [];
  const mfaAll = on.filter((p) => p.allUsers && p.allApps && (p.controls.includes('mfa') || !!p.authStrength));
  const legacy = on.filter((p) => p.allUsers && p.controls.includes('block') && p.clientAppTypes.some((t) => t === 'exchangeActiveSync' || t === 'other'));

  const BASE = 'Protezione degli accessi';
  if (sd === true) add('identita', 'baseline', BASE, 'ok', 'Security Defaults attivi', 'MFA per tutti e blocco dell’autenticazione legacy sono imposti da Microsoft.');
  else if (on.length) add('identita', 'baseline', BASE, 'ok', plural(on.length, 'policy di accesso condizionale attiva', 'policy di accesso condizionale attive'), null, on.map((p) => p.name));
  else if (sd === null || ca === null) unread('identita', 'baseline', BASE, sd === null ? why('securityDefaults') : why('caPolicies'));
  else
    add(
      'identita',
      'baseline',
      BASE,
      'crit',
      'nessuna',
      reportOnly.length
        ? `Security Defaults disattivati e nessuna policy attiva: ${plural(reportOnly.length, 'la policy presente è', 'le policy presenti sono')} in sola segnalazione e non blocca${reportOnly.length === 1 ? '' : 'no'} nulla.`
        : ca.length
          ? 'Security Defaults disattivati e le policy di accesso condizionale presenti sono tutte spente.'
          : 'Né Security Defaults né accesso condizionale: gli account sono protetti dalla sola password.',
    );

  // Con i Security Defaults MFA e blocco legacy sono già imposti: i due controlli servono solo senza.
  if (sd !== true) {
    if (ca === null) {
      unread('identita', 'mfa-policy', 'MFA richiesta a tutti', why('caPolicies'));
      unread('identita', 'legacy-auth', 'Autenticazione legacy bloccata', why('caPolicies'));
    } else {
      if (mfaAll.length) {
        const excl = Math.min(...mfaAll.map((p) => p.exclusions));
        add('identita', 'mfa-policy', 'MFA richiesta a tutti', 'ok', mfaAll[0].name, excl ? `Con ${plural(excl, 'esclusione', 'esclusioni')}: controlla che siano solo account di emergenza.` : null);
      } else add('identita', 'mfa-policy', 'MFA richiesta a tutti', 'warn', 'non imposta', 'Nessuna policy attiva richiede la MFA a tutti gli utenti su tutte le app: chi non l’ha configurata entra con la sola password.');
      if (legacy.length) add('identita', 'legacy-auth', 'Autenticazione legacy bloccata', 'ok', legacy[0].name);
      else add('identita', 'legacy-auth', 'Autenticazione legacy bloccata', 'warn', 'non bloccata', 'Nessuna policy attiva blocca i protocolli vecchi (IMAP, POP, SMTP con password): aggirano la MFA.');
    }
  }
  if (reportOnly.length)
    add('identita', 'ca-report-only', 'Policy in sola segnalazione', 'info', String(reportOnly.length), 'Registrano cosa succederebbe ma non bloccano nulla: vanno attivate o tolte.', reportOnly.map((p) => p.name));

  const mfaById = g.mfa ? new Map(g.mfa.map((m) => [m.id, m])) : null;
  const admins = g.admins?.filter((a) => a.enabled) ?? null;
  if (!admins) unread('identita', 'global-admins', 'Global Admin', why('admins'));
  else {
    const synced = admins.filter((a) => a.synced).length;
    const note = synced ? ` ${plural(synced, 'è sincronizzato', 'sono sincronizzati')} da Active Directory: meglio account solo cloud.` : '';
    const names = admins.map((a) => a.upn);
    if (admins.length < 2) add('identita', 'global-admins', 'Global Admin', 'warn', String(admins.length), `Un solo Global Admin: se perde l’accesso nessuno può più amministrare il tenant. Ne servono almeno 2.${note}`, names);
    else if (admins.length > 4) add('identita', 'global-admins', 'Global Admin', 'warn', String(admins.length), `Troppi: Microsoft ne consiglia da 2 a 4. Agli altri basta un ruolo più limitato.${note}`, names);
    else add('identita', 'global-admins', 'Global Admin', synced ? 'info' : 'ok', String(admins.length), note.trim() || null, names);
  }

  if (!admins || !mfaById) unread('identita', 'admin-mfa', 'MFA dei Global Admin', !mfaById ? why('mfa') : why('admins'));
  else {
    const without = admins.filter((a) => mfaById.get(a.id)?.registered === false).map((a) => a.upn);
    if (without.length) add('identita', 'admin-mfa', 'MFA dei Global Admin', 'crit', `${without.length} senza MFA`, 'Un Global Admin senza secondo fattore è il modo più rapido per perdere un tenant.', without);
    else add('identita', 'admin-mfa', 'MFA dei Global Admin', 'ok', 'tutti registrati');
  }

  if (!mfaById) unread('identita', 'users-mfa', 'MFA degli utenti', why('mfa'));
  else {
    const people = g.users?.filter((u) => u.enabled && !u.guest) ?? null;
    const without = people ? people.filter((u) => mfaById.get(u.id)?.registered === false).map((u) => u.upn) : g.mfa!.filter((m) => !m.registered).map((m) => m.upn);
    const total = people?.length ?? g.mfa!.length;
    if (without.length) add('identita', 'users-mfa', 'MFA degli utenti', 'warn', `${without.length} su ${total} senza MFA`, 'Account attivi senza alcun metodo di verifica registrato.', without);
    else add('identita', 'users-mfa', 'MFA degli utenti', 'ok', `tutti e ${total} registrati`);
  }

  if (!g.org) unread('identita', 'dir-sync', 'Sincronizzazione con Active Directory', why('org'));
  else if (!g.org.dirSync) add('identita', 'dir-sync', 'Sincronizzazione con Active Directory', 'ok', 'non usata', 'Tenant solo cloud.');
  else {
    const hours = g.org.lastDirSync ? Math.floor((now - Date.parse(g.org.lastDirSync)) / HOUR) : null;
    const ago = hours == null ? 'mai' : hours < 48 ? `${hours} ore fa` : `${Math.floor(hours / 24)} giorni fa`;
    if (hours == null || hours >= 24) add('identita', 'dir-sync', 'Sincronizzazione con Active Directory', 'warn', `ferma: ultima ${ago}`, 'Entra Connect sincronizza ogni 30 minuti: se è ferma, password e utenti nuovi non arrivano nel cloud. Va controllato il server.');
    else add('identita', 'dir-sync', 'Sincronizzazione con Active Directory', 'ok', `ultima ${ago}`);
  }

  let secureScore: SecureScore | null = null;
  if (!g.secureScores) unread('identita', 'secure-score', 'Secure Score', why('secureScores'));
  else if (!g.secureScores.length) add('identita', 'secure-score', 'Secure Score', 'info', 'non ancora calcolato');
  else {
    const [latest] = g.secureScores;
    const oldest = g.secureScores[g.secureScores.length - 1];
    const p = pct1(latest.current, latest.max);
    const days = Math.round((Date.parse(latest.date) - Date.parse(oldest.date)) / DAY);
    const delta = days > 0 ? Math.round((p - pct1(oldest.current, oldest.max)) * 10) / 10 : null;
    secureScore = { current: latest.current, max: latest.max, pct: p, delta, deltaDays: days > 0 ? days : null, history: g.secureScores.map((s) => ({ date: s.date, pct: pct1(s.current, s.max) })).reverse() };
    const trend = delta == null || delta === 0 ? 'stabile' : `${delta > 0 ? '+' : ''}${delta.toLocaleString('it-IT')} punti in ${days} giorni`;
    add('identita', 'secure-score', 'Secure Score', delta != null && delta <= -5 ? 'warn' : 'ok', `${p.toLocaleString('it-IT')}%`, `${Math.round(latest.current)} punti su ${Math.round(latest.max)} · ${trend}`);
  }

  // ───────── Posta ─────────
  const dkimCfg = exo?.dkim ?? undefined;
  const dnsBy = new Map(snap.dns.map((d) => [d.domain.toLowerCase(), d]));
  const source: RawDomain[] = g.domains ?? snap.dns.map((d) => ({ name: d.domain, verified: true, isDefault: false, isInitial: false, email: true }));
  const domains: DomainRow[] = source
    .map((d) => {
      const raw = dnsBy.get(d.name.toLowerCase());
      const cfg = dkimCfg === undefined ? undefined : (dkimCfg.find((k) => k.domain.toLowerCase() === d.name.toLowerCase()) ?? null);
      return { ...d, dns: raw ? evaluateDns(raw, cfg) : null };
    })
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || Number(a.isInitial) - Number(b.isInitial) || a.name.localeCompare(b.name));

  const checked = domains.filter((d) => d.dns);
  if (checked.length) {
    const read = checked.map((d) => d.dns!.status).filter((s): s is Severity => s !== 'nd');
    const status: CellStatus = read.length ? read.reduce((a, b) => (SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a)) : 'nd';
    const bad = checked.filter((d) => d.dns!.status === 'crit' || d.dns!.status === 'warn');
    add('posta', 'dns', 'DNS della posta', status, bad.length ? `${bad.length} su ${plural(checked.length, 'dominio', 'domini')} da sistemare` : `${plural(checked.length, 'dominio', 'domini')} in regola`, bad.length ? 'MX, SPF, DKIM e DMARC dominio per dominio nella tabella qui sotto.' : null, bad.map((d) => d.name));
  } else if (g.domains === null) unread('posta', 'dns', 'DNS della posta', why('domains'));

  if (exo?.smtpAuthDisabled == null) unread('posta', 'smtp-auth', 'SMTP AUTH', exoWhy);
  else if (exo.smtpAuthDisabled) add('posta', 'smtp-auth', 'SMTP AUTH', 'ok', 'disattivato');
  else add('posta', 'smtp-auth', 'SMTP AUTH', 'warn', 'attivo per tutto il tenant', 'È l’invio con nome utente e password, senza MFA: va disattivato a livello tenant e lasciato solo sulle caselle che servono (stampanti, gestionali).');

  if (!exo?.outboundSpam) unread('posta', 'auto-forward', 'Inoltro automatico verso l’esterno', exoWhy);
  else {
    const open = exo.outboundSpam.filter((p) => p.autoForwarding === 'On');
    if (open.some((p) => p.isDefault)) add('posta', 'auto-forward', 'Inoltro automatico verso l’esterno', 'warn', 'consentito a tutti', 'Chiunque (o chi gli ruba la casella) può far uscire tutta la posta con una regola di inoltro. Meglio «Automatico» o «Disattivato» nella policy anti-spam in uscita.');
    else if (open.length) add('posta', 'auto-forward', 'Inoltro automatico verso l’esterno', 'info', 'consentito ad alcuni', 'Bloccato in generale, consentito dalle policy elencate.', open.map((p) => p.name));
    else add('posta', 'auto-forward', 'Inoltro automatico verso l’esterno', 'ok', 'bloccato');
  }

  if (exo?.unifiedAudit == null) unread('posta', 'audit-log', 'Audit log unificato', exoWhy);
  else if (exo.unifiedAudit) add('posta', 'audit-log', 'Audit log unificato', 'ok', 'attivo');
  else add('posta', 'audit-log', 'Audit log unificato', 'warn', 'non attivo', 'Senza audit non si può ricostruire chi ha fatto cosa dopo un incidente. Si attiva da Purview › Audit.');

  // ───────── Archiviazione e caselle ─────────
  if (!exo?.org) {
    unread('archiviazione', 'auto-expanding', 'Archivio auto-expanding', exoWhy);
  } else {
    if (exo.org.autoExpandingArchive) add('archiviazione', 'auto-expanding', 'Archivio auto-expanding', 'ok', 'attivo per il tenant');
    else add('archiviazione', 'auto-expanding', 'Archivio auto-expanding', 'info', 'non attivo', 'Gli archivi si fermano alla loro quota (100 GB con Exchange Plan 2). Attivarlo è irreversibile.');
    const thr = exo.org.autoArchivingThreshold;
    add('archiviazione', 'auto-archiving', 'Soglia dell’auto-archiving', 'ok', thr != null ? `${thr}%` : 'predefinita', 'Sopra questa occupazione Exchange sposta da solo in archivio gli elementi più vecchi.');
  }
  if (!exo?.policies) unread('archiviazione', 'retention-policies', 'Policy di conservazione', exoWhy);
  else
    add(
      'archiviazione',
      'retention-policies',
      'Policy di conservazione',
      'ok',
      plural(exo.policies.length, 'policy', 'policy'),
      null,
      exo.policies.slice().sort((a, b) => b.mailboxes - a.mailboxes).map((p) => `${p.name}${p.isDefault ? ' (predefinita)' : ''} — ${plural(p.mailboxes, 'casella', 'caselle')}`),
    );

  // ───────── File e report ─────────
  const storage = (id: string, title: string, list: TenantSnapshot['graph']['oneDrive'], part: string, one: string, many: string) => {
    if (!list) return unread('dati', id, title, why(part));
    const used = list.reduce((t, a) => t + a.used, 0);
    const full = list.filter((a) => a.allocated && a.used / a.allocated >= 0.9);
    const top = list.slice().sort((a, b) => b.used - a.used).slice(0, 5).map((a) => `${a.owner} — ${size(a.used)}`);
    const value = `${plural(list.length, one, many)}, ${size(used)}`;
    if (full.length) return add('dati', id, title, 'warn', value, `${plural(full.length, 'è', 'sono')} oltre il 90% dello spazio.`, full.map((a) => `${a.owner} — ${size(a.used)} su ${size(a.allocated!)}`));
    return add('dati', id, title, 'ok', value, list.length ? 'I più grandi:' : null, top);
  };
  storage('onedrive', 'OneDrive', g.oneDrive, 'oneDrive', 'account', 'account');
  storage('sharepoint', 'SharePoint', g.sites, 'sites', 'sito', 'siti');

  if (g.concealed == null) unread('dati', 'concealed-names', 'Nomi nei report di utilizzo', why('concealed'));
  else if (g.concealed) add('dati', 'concealed-names', 'Nomi nei report di utilizzo', 'warn', 'anonimizzati', 'I report Microsoft non dicono di chi è la casella o il OneDrive: ultima attività e spazio per utente non sono disponibili. Si cambia da Admin Center › Impostazioni › Impostazioni organizzazione › Report.');
  else add('dati', 'concealed-names', 'Nomi nei report di utilizzo', 'ok', 'visibili');

  // ───────── App collegate ─────────
  if (!g.apps) unread('app', 'oauth-apps', 'App di terze parti con accesso a posta e file', why('apps'));
  else {
    const items: string[] = [];
    let byUsers = 0;
    for (const a of g.apps) {
      const adminScopes = a.adminScopes.filter((s) => RISKY_SCOPE.test(s));
      const userScopes = a.userScopes.filter((s) => RISKY_SCOPE.test(s));
      if (!adminScopes.length && !userScopes.length) continue;
      if (userScopes.length) byUsers++;
      const parts = [adminScopes.length ? `tutta l’organizzazione: ${adminScopes.join(', ')}` : '', userScopes.length ? `${plural(a.users, 'utente', 'utenti')}: ${userScopes.join(', ')}` : ''];
      items.push(`${a.name}${a.verified ? '' : ' (editore non verificato)'} — ${parts.filter(Boolean).join(' · ')}`);
    }
    const T = 'App di terze parti con accesso a posta e file';
    if (byUsers) add('app', 'oauth-apps', T, 'warn', plural(items.length, 'app', 'app'), `${plural(byUsers, 'app ha', 'app hanno')} ricevuto il consenso da singoli utenti: è lo schema del phishing «consenti l’accesso». Verifica che siano conosciute.`, items);
    else if (items.length) add('app', 'oauth-apps', T, 'info', plural(items.length, 'app', 'app'), 'Approvate da un amministratore: da tenere d’occhio, non necessariamente un problema.', items);
    else add('app', 'oauth-apps', T, 'ok', 'nessuna');
  }

  if (!g.credentials) unread('app', 'app-secrets', 'Segreti e certificati delle app', why('credentials'));
  else {
    const left = (c: { expires: string }) => Math.ceil((Date.parse(c.expires) - now) / DAY);
    const label = (c: (typeof g.credentials)[number]) => `${c.app} — ${c.kind === 'secret' ? 'segreto' : 'certificato'}${c.name ? ` «${c.name}»` : ''}`;
    const expiring = g.credentials.filter((c) => left(c) >= 0 && left(c) <= 30);
    const expired = g.credentials.filter((c) => left(c) < 0);
    const items = [...expiring.map((c) => `${label(c)}: scade tra ${left(c)} giorni`), ...expired.map((c) => `${label(c)}: scaduto da ${-left(c)} giorni`)];
    const T = 'Segreti e certificati delle app';
    if (expiring.length) add('app', 'app-secrets', T, 'warn', `${expiring.length} in scadenza`, 'Quando scadono, l’integrazione che li usa smette di funzionare: vanno rinnovati prima.', items);
    else if (expired.length) add('app', 'app-secrets', T, 'info', `${plural(expired.length, 'scaduto', 'scaduti')}`, 'Già scaduti: o l’app non è più in uso, o qualcosa è fermo.', items);
    else add('app', 'app-secrets', T, 'ok', g.credentials.length ? 'nessuno in scadenza' : 'nessuno');
  }

  // ───────── Stato del servizio ─────────
  if (!g.health) unread('servizio', 'service-health', 'Problemi aperti in Microsoft 365', why('health'));
  else {
    const incidents = g.health.filter((h) => h.classification === 'incident');
    const items = g.health.map((h) => `${h.service}: ${h.title} (${h.id})`);
    const T = 'Problemi aperti in Microsoft 365';
    if (incidents.length) add('servizio', 'service-health', T, 'warn', plural(incidents.length, 'incidente', 'incidenti'), 'Disservizi dichiarati da Microsoft che toccano questo tenant.', items);
    else if (g.health.length) add('servizio', 'service-health', T, 'info', plural(g.health.length, 'avviso', 'avvisi'), 'Degradi minori dichiarati da Microsoft.', items);
    else add('servizio', 'service-health', T, 'ok', 'nessuno');
  }

  const summary: Record<CellStatus, number> = { crit: 0, warn: 0, info: 0, ok: 0, nd: 0 };
  for (const c of checks) summary[c.status]++;

  const notes: string[] = [];
  if (snap.exoError) notes.push(`Exchange non letto: ${snap.exoError}`);
  if (exo) notes.push(...exo.warnings.map((w) => `Exchange: ${w}`));
  if (g.errors.length) notes.push(`${plural(g.errors.length, 'dato non letto', 'dati non letti')} da Graph: ${plural(g.errors.length, 'è segnato', 'sono segnati')} «non letto» con il motivo. Se manca un permesso, aggiorna l’app in Entra e ripeti il consenso amministratore.`);

  return { checks, domains, secureScore, summary, notes };
}

// ---------- Licenze + Tenant: ciò che l'interfaccia riceve da uno snapshot ----------

export interface TenantData {
  takenAt: string;
  durationMs: number;
  licenses: LicenseReport;
  tenant: TenantReport;
}

/** Riepilogo per il registro e la Panoramica. */
export interface TenantSummary {
  takenAt: string;
  availableLicenses: number;
  wastedLicenses: number;
  monthlyWaste: number | null;
  crit: number;
  warn: number;
}

export function evaluateTenantData(snap: TenantSnapshot, opts: LicenseOptions = {}): TenantData {
  return { takenAt: snap.takenAt, durationMs: snap.durationMs, licenses: evaluateLicenses(snap, opts), tenant: evaluateTenant(snap, opts.now) };
}

export function summarizeTenant(d: TenantData): TenantSummary {
  const l = d.licenses.summary;
  return {
    takenAt: d.takenAt,
    availableLicenses: l.available,
    wastedLicenses: l.wasted,
    monthlyWaste: l.monthlyWaste,
    crit: d.tenant.summary.crit,
    warn: d.tenant.summary.warn,
  };
}
