import { describe, expect, it } from 'vitest';
import { AUTO_EXPANDING_LIMIT, buildPolicies, evaluate, nameKey, pct } from './mailboxes';
import { licenseFromCapabilities } from './licenses';
import { sampleSnapshot } from './sample';
import type { MailboxSnapshot } from './raw';

const NOW = Date.parse('2026-12-10T10:00:00Z');
const GB = 1024 ** 3;
const report = (s: MailboxSnapshot = sampleSnapshot(NOW)) => evaluate(s, undefined, NOW);
const row = (id: string, s?: MailboxSnapshot) => report(s).rows.find((r) => r.id === id)!;
const codes = (id: string, s?: MailboxSnapshot) => row(id, s).issues.map((i) => i.code);

describe('utilità portate dallo script', () => {
  it('nameKey prende l’ultimo segmento di un percorso', () => {
    expect(nameKey('tenant.onmicrosoft.com/Archivia dopo 1 anno')).toBe('Archivia dopo 1 anno');
    expect(nameKey('A\\B\\Nome ')).toBe('Nome');
    expect(nameKey('  ')).toBeNull();
    expect(nameKey(null)).toBeNull();
  });
  it('pct arrotonda a un decimale e ignora quote nulle', () => {
    expect(pct(42.5, 50)).toBe(85);
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(1, 0)).toBeNull();
    expect(pct(null, 10)).toBeNull();
  });
});

describe('policy di conservazione', () => {
  const s = sampleSnapshot(NOW);
  const pols = buildPolicies(s.exo.tags, s.exo.policies);
  const byName = Object.fromEntries(pols.map((p) => [p.name, p]));

  it('risolve i collegamenti in tutte le forme (nome, GUID, percorso)', () => {
    const def = byName['Default MRM Policy'];
    expect(def.unresolved).toBe(0);
    expect(def.tags.map((t) => t.name)).toEqual(['Default 2 year move to archive', 'Personal never move to archive', 'Deleted Items', 'Never Delete']);
  });
  it('legge le regole di archivio con i giorni giusti', () => {
    expect(byName['Default MRM Policy'].defaultArchive.map((t) => t.days)).toEqual([730]);
    expect(byName['Retention Policy Standard'].defaultArchive.map((t) => t.days)).toEqual([365]);
  });
  it('un tag «never» (RetentionEnabled=False, età vuota) non è una regola di archivio', () => {
    expect(byName['Default MRM Policy'].personalArchive).toEqual([]);
  });
  it('segnala i tag che non si trovano', () => {
    expect(byName['Policy con tag rotto'].unresolved).toBe(1);
  });
});

describe('valutazione delle caselle (tenant di esempio)', () => {
  it('casella in regola: OK, policy predefinita implicita', () => {
    const r = row('u1');
    expect(r.status).toBe('ok');
    expect(r.policy).toEqual({ label: 'Default MRM Policy (predefinita, implicita)', name: 'Default MRM Policy', implicit: true });
    expect(r.archiveRule).toBe('archivio dopo 730 gg');
    expect(r.elc.state).toBe('ok');
  });
  it('casella piena senza archivio: critico due volte', () => {
    expect(row('u2').status).toBe('crit');
    expect(codes('u2')).toEqual(['primary-full', 'no-archive-full']);
  });
  it('85% con archivio: attenzione e suggerimento sulla regola', () => {
    expect(row('u3').status).toBe('warn');
    expect(codes('u3')).toEqual(['primary-high', 'archive-rule-long']);
    expect(row('u3').archiveRule).toBe('archivio dopo 365 gg');
  });
  it('archiviazione ferma da 30 giorni e Retention Hold', () => {
    expect(codes('u4').sort()).toEqual(['elc-stale', 'retention-hold']);
    expect(row('u4').elc.daysAgo).toBe(30);
  });
  it('ElcProcessingDisabled è critico', () => {
    expect(row('u5').status).toBe('crit');
    expect(codes('u5')).toContain('elc-disabled');
  });
  it('inoltro esterno e inattività', () => {
    const r = row('u6');
    expect(r.forwarding).toEqual({ to: 'franco.testa@gmail.com', external: true, keepCopy: true });
    expect(codes('u6')).toEqual(['forward-external', 'inactive']);
  });
  it('account disattivato con licenza', () => {
    expect(codes('u7')).toEqual(['disabled-licensed']);
  });
  it('condivisa con archivio senza licenza e con accesso diretto', () => {
    const r = row('s1');
    expect(r.status).toBe('crit');
    expect(codes('s1').sort()).toEqual(['shared-license', 'shared-signin']);
    expect(r.license?.source).toBe('graph');
  });
  it('condivisa con Exchange Plan 2: niente avviso di licenza', () => {
    const r = row('s2');
    expect(r.license?.plan2).toBe(true);
    expect(codes('s2').sort()).toEqual(['archive-high', 'elc-never']);
  });
  it('archivio al 95% senza auto-expanding; ultima elaborazione non leggibile non è un problema', () => {
    const r = row('u8');
    expect(codes('u8').sort()).toEqual(['archive-full', 'policy-unresolved']);
    expect(r.elc.state).toBe('nd');
  });
  it('condivisa piccola senza licenza: in regola', () => {
    expect(row('s3').status).toBe('ok');
  });
  it('riepilogo e conteggio caselle per policy', () => {
    const r = report();
    expect(r.summary).toMatchObject({ total: 11, users: 8, shared: 3, archives: 7, crit: 4, warn: 5, info: 0, ok: 2 });
    expect(Object.fromEntries(r.policies.map((p) => [p.name, p.mailboxCount]))).toEqual({
      'Default MRM Policy': 9,
      'Retention Policy Standard': 1,
      'Policy con tag rotto': 1,
    });
    expect(r.notes.some((n) => n.includes('Exchange Administrator'))).toBe(true);
  });
});

describe('casi limite', () => {
  it('auto-expanding a livello di tenant: % sul tetto di 1,5 TB, non sulla quota', () => {
    const s = sampleSnapshot(NOW);
    s.exo.org.autoExpandingArchive = true;
    const r = row('u8', s);
    expect(r.archive?.quota).toBe(AUTO_EXPANDING_LIMIT);
    expect(r.archive!.pct).toBeLessThan(10);
    expect(codes('u8', s)).not.toContain('archive-full');
  });
  it('senza Graph le condivise usano le capability di Exchange', () => {
    const s = sampleSnapshot(NOW);
    s.graph = { users: null, skus: null, usage: null, concealed: null, errors: ['403 Forbidden'] };
    const r = report(s);
    expect(r.rows.find((x) => x.id === 's2')!.license?.source).toBe('exchange');
    expect(r.rows.find((x) => x.id === 's1')!.issues.map((i) => i.code)).toEqual(['shared-license']);
    expect(r.rows.find((x) => x.id === 'u7')!.issues).toEqual([]); // nessun dato sull'account
    expect(r.notes).toContain('Graph: 403 Forbidden');
  });
  it('nomi anonimizzati: niente controllo di inattività, ma una nota', () => {
    const s = sampleSnapshot(NOW);
    s.graph.concealed = true;
    expect(codes('u6', s)).toEqual(['forward-external']);
    expect(report(s).notes.some((n) => n.includes('anonimizzati'))).toBe(true);
  });
  it('casella utente con abbonamento senza Exchange: critico', () => {
    const s = sampleSnapshot(NOW);
    s.graph.skus!.push({ skuId: 'sku-teams', part: 'TEAMS_EXPLORATORY', enabled: 5, consumed: 1, plans: [{ id: 'p-t', name: 'TEAMS1' }] });
    s.graph.users!.find((u) => u.id === 'u1')!.licenses = [{ skuId: 'sku-teams', disabledPlans: [] }];
    expect(codes('u1', s)).toEqual(['user-no-license']);
  });
  it('piano Exchange disabilitato dentro l’abbonamento non conta', () => {
    const s = sampleSnapshot(NOW);
    s.graph.users!.find((u) => u.id === 'u1')!.licenses = [{ skuId: 'sku-std', disabledPlans: ['p-exo1'] }];
    expect(codes('u1', s)).toEqual(['user-no-license']);
  });
  it('inoltro verso un dominio accettato è solo informativo', () => {
    const s = sampleSnapshot(NOW);
    s.exo.mailboxes.find((m) => m.id === 'u6')!.forwardingSmtp = 'SMTP:anna.rossi@studioesempio.it';
    expect(row('u6', s).forwarding?.external).toBe(false);
    expect(codes('u6', s)[0]).toBe('forward-internal');
  });
  it('ForwardingAddress verso un contatto esterno è esterno', () => {
    const s = sampleSnapshot(NOW);
    s.exo.mailboxes.find((m) => m.id === 'u1')!.forwarding = { name: 'Commercialista', smtp: 'studio@commercialista.it', type: 'MailContact' };
    expect(row('u1', s).forwarding).toEqual({ to: 'studio@commercialista.it', external: true, keepCopy: false });
  });
  it('quota ≥ 99 GB senza capability = Exchange Plan 2 (come lo script)', () => {
    expect(licenseFromCapabilities([], 100 * GB).plan2).toBe(true);
    expect(licenseFromCapabilities(['BPOS_S_ArchiveAddOn'], 50 * GB)).toMatchObject({ plan2: false, archiving: true, label: 'Exchange Online Archiving' });
  });
});
