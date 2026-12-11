// Listino Microsoft integrato: prezzo al mese per licenza (€, Italia, pagamento annuale, IVA esclusa),
// per skuPartNumber. Vale quando non c'è un prezzo inserito a mano, che lo sostituisce per tutti i clienti.
//
// Solo prezzi di listino Microsoft Italia: letti sulle pagine ufficiali, oppure (Business, Apps,
// Office 365, Exchange) forniti dall'utente, perché quelle pagine bloccano la lettura automatica.
// Ciò che manca si inserisce a mano (una volta, vale per tutti i clienti) o si aggiunge qui.

export const LIST_PRICES_AS_OF = '11/12/2026';
export const LIST_PRICES_NOTE = `Listino Microsoft Italia del ${LIST_PRICES_AS_OF}: € utente/mese, pagamento annuale, IVA esclusa`;

export const LIST_PRICES: Readonly<Record<string, number>> = {
  // Listino Microsoft Italia fornito dall'utente (11/12/2026)
  O365_BUSINESS_PREMIUM: 12.13, // Microsoft 365 Business Standard
  'Microsoft_365_Business_Standard_EEA_(no_Teams)': 9.34,
  SPB: 19.06, // Microsoft 365 Business Premium
  'Office_365_w/o_Teams_Bundle_Business_Premium': 16.28, // Business Premium EEA (no Teams)
  O365_BUSINESS: 11.0, // Microsoft 365 Apps for business
  OFFICESUBSCRIPTION: 15.4, // Microsoft 365 Apps for enterprise
  O365_BUSINESS_ESSENTIALS: 6.07, // Microsoft 365 Business Basic
  'Microsoft_365_Business_Basic_EEA_(no_Teams)': 4.67,
  STANDARDPACK: 8.66, // Office 365 E1
  'Office_365_w/o_Teams_Bundle_E1': 5.88, // Office 365 E1 EEA (no Teams)
  ENTERPRISEPACK: 26.27, // Office 365 E3
  'O365_w/o_Teams_Bundle_E3': 18.85, // Office 365 E3 EEA (no Teams)
  EXCHANGESTANDARD: 3.5, // Exchange Online (Plan 1)
  EXCHANGEENTERPRISE: 6.9, // Exchange Online (Plan 2)
  // Exchange Online Archiving (EXCHANGEARCHIVE_ADDON): nessun prezzo ufficiale Italia trovato, va a mano.
  // microsoft.com/it-it/security/business/microsoft-entra-pricing
  AAD_PREMIUM: 6.1, // Microsoft Entra ID P1
  AAD_PREMIUM_P2: 8.7, // Microsoft Entra ID P2
  // microsoft.com/it-it/security/business/microsoft-intune-pricing
  SPE_E3: 37.78, // Microsoft 365 E3
  SPE_E5: 58.13, // Microsoft 365 E5
  // microsoft.com/it-it/power-platform/products/power-bi/pricing
  POWER_BI_PRO: 12.1,
  PBI_PREMIUM_PER_USER: 20.8,
};
