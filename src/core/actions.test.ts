import { describe, expect, it } from 'vitest';
import { ACTIONS, actionById, buildCommand, initialParams, missingParams, psq } from './actions';
import { PORTAL, fixForCheck, fixForLicenseIssue, fixForMailboxIssue } from './fixes';
import { LICENSE_ISSUE_CODES } from './license-report';
import { MAILBOX_ISSUE_CODES } from './mailboxes';
import { CHECK_IDS } from './tenant';

const READ_VERB = /^(Get|Format|Where|Select|Sort|Measure)-/;
const sample: Record<string, string> = { mailbox: 'anna.rossi@studio.it', user: 'bruno@studio.it', policy: 'Default MRM Policy', domain: 'studio.it', message: 'Assente', pct: '90', rights: 'Reviewer', days: '2', sender: 'x@y.it', hidden: 'true', automap: 'false' };

describe('azioni guidate', () => {
  it('id unici e ogni azione produce un comando con i parametri dati', () => {
    expect(new Set(ACTIONS.map((a) => a.id)).size).toBe(ACTIONS.length);
    for (const a of ACTIONS) {
      const p = initialParams(a, sample);
      expect(missingParams(a, p), a.id).toEqual([]);
      const cmd = a.build(p);
      expect(cmd.length, a.id).toBeGreaterThan(5);
      for (const x of a.params) if (x.kind === 'mailbox' && p[x.key]) expect(cmd, a.id).toContain(psq(p[x.key]));
    }
  });
  it('le azioni di diagnosi usano solo cmdlet di lettura', () => {
    for (const a of ACTIONS.filter((x) => !x.writes)) {
      const cmd = a.build(initialParams(a, sample));
      const cmdlets = [...cmd.matchAll(/\b([A-Z][a-z]+-[A-Za-z0-9]+)\b/g)].map((m) => m[1]);
      expect(cmdlets.length, a.id).toBeGreaterThan(0);
      for (const c of cmdlets) expect(c, `${a.id}: ${c}`).toMatch(READ_VERB);
    }
  });
  it('gli apici, anche tipografici, non chiudono la stringa', () => {
    expect(psq("dell'Orto")).toBe("'dell''Orto'");
    expect(psq('dell’Orto')).toBe("'dell’’Orto'");
    const cmd = actionById('auto-reply-on')!.build({ mailbox: 'a@b.it', message: "Sono via'; Remove-Mailbox x; '" });
    expect(cmd).toContain("'Sono via''; Remove-Mailbox x; '''");
  });
  it('messaggio di assenza in HTML e parametri senza spazi attorno', () => {
    const cmd = buildCommand(actionById('auto-reply-on')!, { mailbox: ' a@b.it ', message: 'Torno lunedì.\nPer urgenze: <ufficio> & co' });
    expect(cmd).toContain("-Identity 'a@b.it' ");
    expect(cmd).toContain("-InternalMessage 'Torno lunedì.<br>Per urgenze: &lt;ufficio&gt; &amp; co' ");
  });
  it('parametri mancanti o fuori intervallo', () => {
    const trace = actionById('message-trace')!;
    expect(missingParams(trace, initialParams(trace))).toContain('Mittente o destinatario');
    const thr = actionById('auto-archiving-threshold')!;
    expect(missingParams(thr, { pct: '50' })).toEqual(['Soglia (%) (tra 80 e 100)']);
    expect(missingParams(actionById('enable-archive')!, { mailbox: ' ' })).toEqual(['Casella']);
    expect(missingParams(actionById('calendar-permission')!, { mailbox: 'a', user: 'b', rights: 'Owner; x' })).toEqual(['Permesso']);
  });
});

describe('correzioni («Sistema»)', () => {
  const m = { id: '11111111-2222-3333-4444-555555555555', address: 'anna@studio.it' };
  it('i problemi di archiviazione aprono l’azione giusta con la casella già compilata', () => {
    expect(fixForMailboxIssue('no-archive', m)).toEqual({ action: { id: 'enable-archive', params: { mailbox: 'anna@studio.it' } } });
    expect(fixForMailboxIssue('archive-full', m)!.action!.id).toBe('enable-autoexpanding');
    expect(fixForMailboxIssue('primary-high', m)!.action!.id).toBe('enable-archive');
    expect(fixForMailboxIssue('primary-high', { ...m, archive: { bytes: 1 } })!.action!.id).toBe('start-mfa');
    expect(fixForMailboxIssue('forward-external', m)!.action!.id).toBe('remove-forwarding');
  });
  it('licenze e accesso delle condivise vanno al portale, sulla pagina dell’utente', () => {
    expect(fixForMailboxIssue('shared-license', m)!.portal!.url).toBe(PORTAL.userLicenses(m.id));
    expect(fixForMailboxIssue('shared-signin', m)!.portal!.url).toContain('/userId/11111111-2222-3333-4444-555555555555');
    expect(fixForMailboxIssue('shared-signin', { id: 'anna@studio.it', address: 'anna@studio.it' })).toBeNull();
    expect(fixForLicenseIssue('sku-renewal').portal!.url).toBe(PORTAL.subscriptions);
  });
  it('per ogni codice: l’azione proposta esiste, con i suoi parametri, e il portale è tra quelli ammessi', () => {
    const fixes = [
      ...MAILBOX_ISSUE_CODES.flatMap((c) => [fixForMailboxIssue(c, m), fixForMailboxIssue(c, { ...m, archive: { bytes: 1 } })]),
      ...LICENSE_ISSUE_CODES.map((c) => fixForLicenseIssue(c, m.id)),
      ...CHECK_IDS.map((c) => fixForCheck(c, { dkimDomain: 'studio.it' })),
    ];
    const actions = fixes.flatMap((f) => (f?.action ? [f.action] : []));
    expect(actions.length).toBeGreaterThan(20);
    for (const { id, params } of actions) {
      const a = actionById(id);
      expect(a, id).toBeDefined();
      for (const k of Object.keys(params)) expect(a!.params.map((x) => x.key), id).toContain(k);
    }
    for (const f of fixes) if (f?.portal) expect(new URL(f.portal.url).hostname, f.portal.url).toMatch(/^(admin|entra|security|purview|admin\.exchange)\.microsoft\.com$/);
  });
  it('i link dei portali sono https verso i portali di amministrazione Microsoft', () => {
    const urls: string[] = [...Object.values(PORTAL).flatMap((v) => (typeof v === 'string' ? [v] : [])), PORTAL.userLicenses(m.id), PORTAL.entraUser(m.id)];
    for (const u of urls) expect(new URL(u).hostname).toMatch(/^(admin|entra|security|purview|admin\.exchange)\.microsoft\.com$/);
  });
});
