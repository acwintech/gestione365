# Registrare l'app in Entra (una volta sola)

L'app "Gestione 365" è **una sola registrazione multi-tenant nel nostro tenant**. Ogni cliente la
approva al primo login (admin consent). Niente segreti né certificati: è un'app *public client*,
il login lo fa sempre una persona.

## 1. Nuova registrazione

[entra.microsoft.com](https://entra.microsoft.com) → **Applicazioni** → **Registrazioni app** → **Nuova registrazione**

| Campo | Valore |
|---|---|
| Nome | `Gestione 365` (è il nome che vedranno gli admin dei clienti nella schermata di consenso) |
| Tipi di account supportati | **Account in qualsiasi directory organizzativa (qualsiasi tenant Microsoft Entra ID - Multi-tenant)** |
| URI di reindirizzamento | piattaforma **Client pubblico/nativo (dispositivi mobili e desktop)** → `https://login.microsoftonline.com/common/oauth2/nativeclient` |

→ **Registra**. Copia l'**ID applicazione (client)** dalla pagina Panoramica.

## 2. Autorizzazioni API

**Autorizzazioni API** → **Aggiungi un'autorizzazione**.

**Microsoft Graph** → **Autorizzazioni delegate** — in sola lettura, tranne le due in fondo:

| Permesso | A cosa serve |
|---|---|
| `User.Read.All` | utenti, stato account, licenze assegnate |
| `Directory.Read.All` | ruoli admin, domini, app di terze parti e loro permessi, segreti in scadenza |
| `Organization.Read.All` | dati del tenant, abbonamenti (`subscribedSkus`) e loro rinnovo (`directory/subscriptions`) |
| `Reports.Read.All` | report di utilizzo: ultima attività delle caselle, spazio OneDrive e SharePoint |
| `ReportSettings.Read.All` | sapere se i report sono anonimizzati |
| `Policy.Read.All` | Security Defaults, Conditional Access |
| `AuditLog.Read.All` | ultimo accesso degli utenti (`signInActivity`), stato MFA di tutti gli utenti |
| `SecurityEvents.Read.All` | Secure Score |
| `UserAuthenticationMethod.Read.All` | metodi MFA registrati (ripiego, utente per utente) |
| `ServiceHealth.Read.All` | incidenti e avvisi aperti di Microsoft 365 |
| `DeviceManagementManagedDevices.Read.All` | dispositivi Intune — **controllo futuro**, non ancora usato |
| `IdentityRiskyUser.Read.All` | utenti a rischio (Entra ID P2) — **controllo futuro**, non ancora usato |
| `User.Invite.All` | **scrittura** — Panoramica › Amministratori globali › *Aggiungi amministratore*: invita un nostro account come ospite (B2B) |
| `RoleManagement.ReadWrite.Directory` | **scrittura** — stessa azione: assegna il ruolo di Amministratore globale (all'ospite o all'account interno) |
| `User.ReadWrite.All` | **scrittura** — *Aggiungi amministratore › Account interno* e Licenze › *Nuova casella*: crea l'utente; il paese d'uso, obbligatorio per assegnare una licenza; *Rimuovi utente*: blocca l'accesso (casella condivisa) o cancella l'utente |
| `LicenseAssignment.ReadWrite.All` | **scrittura** — Licenze › *Assegna licenze* e matita sulla riga: aggiunge e toglie licenze a un utente |

> Le ultime quattro sono scritture: l'app le usa **solo** da quei pulsanti, dopo una conferma, e lo scrive nel registro della console. Se non le aggiungi, l'azione dice
> che mancano e non tocca il tenant; il resto funziona. L'account collegato al cliente deve comunque
> essere Amministratore globale (o Amministratore dei ruoli con privilegi) perché Graph accetti l'assegnazione.

> **L'elenco va completato adesso.** L'app chiede sempre tutti i permessi configurati qui (`.default`):
> ogni permesso aggiunto in seguito costringe a **ripetere il consenso amministratore su ogni cliente**
> già collegato. Gli ultimi due servono a controlli non ancora scritti: se preferisci non chiederli in
> anticipo lasciali fuori, sapendo che aggiungerli dopo significa un nuovo giro di consensi.
>
> Dopo aver aggiunto un permesso: su ogni cliente già collegato, menu **⋯ → Ripeti consenso admin**.
> Finché non lo fai, il dato corrispondente compare come «non letto» con il motivo; il resto funziona.

Poi **Aggiungi un'autorizzazione** → scheda **API usate dall'organizzazione** → cerca
**Office 365 Exchange Online** → **Autorizzazioni delegate** → spunta:

| Permesso | Note |
|---|---|
| `Exchange.Manage` | quello che usa PowerShell Exchange: **è il punto da verificare nello spike** |

> Exchange non ha un permesso delegato "solo lettura": cosa si può fare lo decidono i **ruoli
> dell'admin** che fa login. L'app esegue soltanto cmdlet `Get-*` ed `Export-MailboxDiagnosticLogs`.

**Non** serve "Concedi consenso amministratore" nel nostro tenant, a meno di voler provare l'app
anche sul nostro.

## 3. Configurare lo spike

```bash
cp spike/config.example.json spike/config.json
# incolla il client ID in spike/config.json
```

`spike/config.json` è nel `.gitignore`.

## 4. Primo login su un cliente

- Serve un **Global Admin** del cliente, solo la prima volta: nella schermata di consenso spunta
  **«Consenso per conto dell'organizzazione»** e accetta.
- Se il login lo farà un admin non globale, fai dare prima il consenso a un Global Admin con questo link
  (sostituisci tenant e client ID):
  `https://login.microsoftonline.com/<tenant>.onmicrosoft.com/adminconsent?client_id=<client-id>`
- Ruoli dell'account che userai poi: **Lettore globale** + **Amministratore di Exchange**
  (o Global Admin). Con il solo Lettore globale `Export-MailboxDiagnosticLogs` può essere negato.

**Revoca**: nel tenant del cliente, Entra → **Applicazioni aziendali** → `Gestione 365` → Elimina.
I token salvati sul Mac smettono di funzionare subito.

## 5. Accesso partner (GDAP)

Con GDAP l'app apre i clienti con l'**account partner** del tenant CSP (`wintechonlineit.onmicrosoft.com`), senza un
account nel tenant del cliente. Per leggere e creare le relazioni serve in più un permesso delegato di Graph:

| Permesso | A cosa serve |
|---|---|
| `DelegatedAdminRelationship.ReadWrite.All` | pagina **Accesso partner**: leggere le relazioni GDAP, crearne di nuove (con il link per il cliente), assegnare i ruoli al gruppo `GDAP-Gestione365` |

🛑 **Non va aggiunto qui, nelle Autorizzazioni API.** L'app chiede `.default` su ogni cliente: un permesso nuovo
nella registrazione costringerebbe a ripetere il consenso su tutti, per un permesso che nei tenant dei clienti non
serve. L'app lo chiede **per nome**, solo all'accesso con l'account partner (Impostazioni non c'entrano: pagina
**Accesso partner › Collega l'account partner**), e solo nel tenant CSP.

- La prima volta Microsoft mostra la richiesta di consenso: l'account partner è Amministratore globale nel tenant
  CSP, quindi può accettare. Spuntando **«Consenso per conto dell'organizzazione»** vale anche per l'account di
  servizio del portale.
- Le operazioni sulle relazioni le accetta solo un account con il ruolo **Agente amministratore** in Partner Center
  (in sola lettura bastano Agente vendite o Agente help desk).
- Consenso dell'app nel tenant di un cliente GDAP: lo dà l'account partner, grazie al ruolo **Amministratore
  applicazioni cloud** della relazione. L'app lo fa da sola al primo «Collega»: si apre una finestra Microsoft già
  autenticata, basta «Accetto».

**Portale web**: lavora con l'account di servizio `gestione365@wintechonlineit.onmicrosoft.com` (membro di
`GDAP-Gestione365`, **Agente amministratore** in Partner Center, nessun ruolo di Entra nel tenant CSP), ed è autonomo
dall'app Mac. Un amministratore del portale lo collega una volta (pagina Accesso partner) e il server ne tiene i
token cifrati con `PARTNER_KEY`. Il permesso qui sopra il portale lo chiede con **Consenso partner**
(`/partner/consenso`, endpoint v2 `adminconsent` con lo scope esplicito): lo accetta una volta un Amministratore
globale del tenant CSP.
