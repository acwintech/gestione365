import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_GRAPH_PERMISSIONS, consentBody } from './partner-center';

describe('consenso via Partner Center', () => {
  it('chiede gli stessi permessi Graph della registrazione dell’app', () => {
    const doc = readFileSync(new URL('../../docs/registrazione-app-entra.md', import.meta.url), 'utf8');
    const graph = doc.slice(doc.indexOf('**Microsoft Graph**'), doc.indexOf('Office 365 Exchange Online'));
    const listed = [...graph.matchAll(/^\| `([A-Za-z.]+)` \|/gm)].map((m) => m[1]);
    expect(listed.length).toBeGreaterThan(10);
    expect([...APP_GRAPH_PERMISSIONS].sort()).toEqual([...listed].sort());
  });

  it('una voce per risorsa, permessi separati da virgola', () => {
    const b = consentBody('app');
    expect(b.applicationId).toBe('app');
    expect(b.applicationGrants.map((g) => g.enterpriseApplicationId)).toEqual(['00000003-0000-0000-c000-000000000000', '00000002-0000-0ff1-ce00-000000000000']);
    expect(b.applicationGrants[1]!.scope).toBe('Exchange.Manage');
    expect(b.applicationGrants[0]!.scope).not.toContain(' ');
  });
});
