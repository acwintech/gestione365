import { expect, test } from 'vitest';
import type { GdapPhase } from './gdap';
import { buildCandidates, onboardingStage, parseClientList, tidyName } from './onboarding';

test('l’elenco: intestazione, righe vuote, maiuscole, virgolette', () => {
  const { entries, skipped } = parseClientList('\uFEFFSTUDIO;DOMINIO\r\n;\r\nD\'ALBA DOTT. MARIO;NOTAIODALBA.ONMICROSOFT.COM\r\n"C.F. SRL";cf.it\r\nSENZA DOMINIO;boh\r\n;solo.it\r\n');
  expect(entries).toEqual([
    { name: "D'Alba Dott. Mario", domain: 'notaiodalba.onmicrosoft.com' },
    { name: 'C.F. SRL', domain: 'cf.it' },
    { name: 'solo', domain: 'solo.it' },
  ]);
  expect(skipped).toEqual(['SENZA DOMINIO;boh']);
});

test('senza intestazione la prima riga conta; anche tabulazioni e virgole', () => {
  expect(parseClientList('Studio Rosa\trosa.it\nStudio Blu,blu.it').entries.map((e) => e.domain)).toEqual(['rosa.it', 'blu.it']);
});

test('nomi in maiuscolo leggibili, gli altri come sono', () => {
  expect(tidyName('VERDI DOTT.SSA ANNA - NERI  E BIANCHI SRL')).toBe('Verdi Dott.ssa Anna - Neri e Bianchi SRL');
  expect(tidyName('Studio NERI')).toBe('Studio NERI');
  expect(tidyName("SCARLO' DOTT. UGO")).toBe("Scarlo' Dott. Ugo");
});

test('anteprima: doppi uniti, collegati ed elencati esclusi, omonimi da scegliere, domini sbagliati', () => {
  const e = (name: string, domain: string) => ({ name, domain });
  const out = buildCandidates(
    [e('Rosa Dott. Ada', 'rosa.it'), e('Studio Rosa Ada', 'rosa.onmicrosoft.com'), e('Blu', 'blu.it'), e('Neri Dott. Ugo', 'n1.it'), e('NERI UGO NOTAIO', 'n2.it'), e('Viola', 'viola.it'), e('Boh', 'boh.it'), e('Noi', 'noi.it')],
    {
      tenants: new Map([['rosa.it', 't1'], ['rosa.onmicrosoft.com', 't1'], ['blu.it', 't2'], ['n1.it', 't3'], ['n2.it', 't4'], ['viola.it', 't5'], ['boh.it', null], ['noi.it', 'csp']]),
      linked: new Map([['t2', 'Studio Blu']]),
      listed: new Set(['t5']),
      partnerTenantId: 'csp',
    },
  );
  expect(out.map((c) => [c.domain, c.state])).toEqual([['rosa.it', 'nuovo'], ['blu.it', 'escluso'], ['n1.it', 'dubbio'], ['n2.it', 'dubbio'], ['viola.it', 'escluso'], ['boh.it', 'errore'], ['noi.it', 'escluso']]);
  expect(out[0]!.why).toBe('unito a: Studio Rosa Ada');
  expect(out[1]!.why).toContain('Studio Blu');
});

test('lo stato viene dalla relazione', () => {
  const r = (phase: GdapPhase, missing: string[] = []) => ({ phase, missingAppRoles: missing });
  expect(onboardingStage(undefined, false)).toBe('richiedere');
  expect(onboardingStage(r('chiusa'), false)).toBe('richiedere');
  expect(onboardingStage(r('attiva', ['Lettore globale']), false)).toBe('richiedere');
  expect(onboardingStage(r('in-attesa'), false)).toBe('attesa');
  expect(onboardingStage(r('attiva'), false)).toBe('pronto');
  expect(onboardingStage(r('attiva'), true)).toBe('collegato');
});
