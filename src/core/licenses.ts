// Nomi leggibili degli abbonamenti e piani di servizio Exchange.
// I nomi vengono dall'elenco ufficiale Microsoft (sku-names.ts, generato). Un codice sconosciuto si mostra com'è.
import type { GraphSku, GraphUser } from './raw';
import { SKU_NAMES } from './sku-names';

export const skuName = (part: string) => SKU_NAMES[part] ?? part.replace(/_/g, ' ');

/** Piani di servizio Exchange che danno una casella, dal più completo. */
export const EXO_PLANS = {
  EXCHANGE_S_ENTERPRISE: 'plan2',
  EXCHANGE_S_STANDARD: 'plan1',
  EXCHANGE_S_ESSENTIALS: 'plan1',
  EXCHANGE_S_DESKLESS: 'kiosk',
  EXCHANGE_S_ARCHIVE_ADDON: 'archiving',
} as const;

export interface ExchangeLicense {
  plan2: boolean;
  plan1: boolean; // anche Essentials
  kiosk: boolean;
  archiving: boolean; // Exchange Online Archiving
  /** Abbonamenti assegnati, con nome leggibile. */
  skus: string[];
  label: string;
  source: 'graph' | 'exchange';
}

function labelOf(l: Omit<ExchangeLicense, 'label' | 'skus' | 'source'>): string {
  const parts: string[] = [];
  if (l.plan2) parts.push('Exchange Plan 2');
  else if (l.plan1) parts.push('Exchange Plan 1');
  else if (l.kiosk) parts.push('Exchange Kiosk');
  if (l.archiving) parts.push('Exchange Online Archiving');
  return parts.join(' + ') || 'nessuna licenza Exchange';
}

/** Licenza Exchange di un utente secondo Graph: piani abilitati degli abbonamenti assegnati. */
export function licenseFromGraph(user: GraphUser, skus: GraphSku[]): ExchangeLicense {
  const byId = new Map(skus.map((s) => [s.skuId, s]));
  const flags = { plan2: false, plan1: false, kiosk: false, archiving: false };
  const names: string[] = [];
  for (const a of user.licenses) {
    const sku = byId.get(a.skuId);
    if (!sku) continue;
    names.push(skuName(sku.part));
    for (const p of sku.plans) {
      if (a.disabledPlans.includes(p.id)) continue;
      const k = EXO_PLANS[p.name as keyof typeof EXO_PLANS];
      if (k) flags[k] = true;
    }
  }
  return { ...flags, skus: names, label: labelOf(flags), source: 'graph' };
}

/**
 * Ripiego dello script originale: PersistedCapabilities della casella e, in mancanza, la quota
 * (una casella con quota ≥ 99 GB ha per forza Exchange Plan 2).
 */
export function licenseFromCapabilities(caps: string[], primaryQuota: number | null): ExchangeLicense {
  const has = (s: string) => caps.some((c) => c.includes(s));
  const flags = {
    plan2: has('BPOS_S_Enterprise') || (primaryQuota ?? 0) >= 99 * 1024 ** 3,
    plan1: has('BPOS_S_Standard'),
    kiosk: has('BPOS_S_Deskless'),
    archiving: has('BPOS_S_Archive'),
  };
  return { ...flags, skus: [], label: labelOf(flags), source: 'exchange' };
}
