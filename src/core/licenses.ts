// Nomi leggibili degli abbonamenti e piani di servizio Exchange.
// Elenco minimo per la Fase 3; la Fase 4 (Licenze) lo completa. Un codice sconosciuto si mostra com'è.
import type { GraphSku, GraphUser } from './raw';

const SKU_NAMES: Record<string, string> = {
  O365_BUSINESS_ESSENTIALS: 'Microsoft 365 Business Basic',
  O365_BUSINESS_PREMIUM: 'Microsoft 365 Business Standard',
  SPB: 'Microsoft 365 Business Premium',
  O365_BUSINESS: 'Microsoft 365 Apps for business',
  OFFICESUBSCRIPTION: 'Microsoft 365 Apps for enterprise',
  EXCHANGESTANDARD: 'Exchange Online (Piano 1)',
  EXCHANGEENTERPRISE: 'Exchange Online (Piano 2)',
  EXCHANGEESSENTIALS: 'Exchange Online Essentials',
  EXCHANGEDESKLESS: 'Exchange Online Kiosk',
  EXCHANGEARCHIVE_ADDON: 'Exchange Online Archiving',
  EXCHANGEARCHIVE: 'Exchange Online Archiving (per Exchange Server)',
  STANDARDPACK: 'Office 365 E1',
  ENTERPRISEPACK: 'Office 365 E3',
  ENTERPRISEPREMIUM: 'Office 365 E5',
  SPE_E3: 'Microsoft 365 E3',
  SPE_E5: 'Microsoft 365 E5',
  SPE_F1: 'Microsoft 365 F3',
  DESKLESSPACK: 'Office 365 F3',
  FLOW_FREE: 'Power Automate (gratuito)',
  POWER_BI_STANDARD: 'Power BI (gratuito)',
  POWER_BI_PRO: 'Power BI Pro',
  TEAMS_EXPLORATORY: 'Teams Exploratory',
  Microsoft_Teams_Essentials: 'Teams Essentials',
  AAD_PREMIUM: 'Entra ID P1',
  AAD_PREMIUM_P2: 'Entra ID P2',
  INTUNE_A: 'Intune Plan 1',
  ATP_ENTERPRISE: 'Defender per Office 365 (Piano 1)',
  VISIOCLIENT: 'Visio Plan 2',
  PROJECTPROFESSIONAL: 'Project Plan 3',
};

export const skuName = (part: string) => SKU_NAMES[part] ?? part.replace(/_/g, ' ');

/** Piani di servizio Exchange che danno una casella, dal più completo. */
const EXO_PLANS = {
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
