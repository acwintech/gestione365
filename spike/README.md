# Spike — Fase 0

Codice **da buttare**: serve solo a rispondere alle domande tecniche prima di costruire l'app.

## Avvio

```bash
npm install                 # dipendenze locali (Electron, MSAL)
npm run fetch-pwsh          # PowerShell portatile + modulo Exchange in resources/ (una volta)
npm run spike:selftest      # verifica senza login: Electron → pwsh → modulo Exchange
npm run spike               # l'app di prova
```

Prima del primo `npm run spike`: registra l'app e crea `spike/config.json`, vedi
[docs/registrazione-app-entra.md](../docs/registrazione-app-entra.md).

Al primo login macOS può chiedere l'accesso al Portachiavi per «Electron Safe Storage»: è la
cifratura della cache dei token. Rispondi **Consenti sempre**.

## Le verifiche

| # | Domanda | Come si verifica | Esito |
|---|---|---|---|
| 1 | L'app si registra in Entra come multi-tenant | guida in `docs/` | ✅ 10/12/2026: client ID in `spike/config.json` |
| 2 | PowerShell portatile parte da dentro il progetto e carica Exchange | `npm run spike:selftest` | ✅ 10/12/2026: pwsh 7.7.1, EXO 3.11.1, modulo caricato in ~0,2 s |
| 3 | Login in finestra Electron con partizione dedicata → token Graph | **Aggiungi** → **Login** → **Test Graph** | ✅ 10/12/2026: dopo **Consenso admin** il token ha tutti i 10 permessi; organizzazione, utenti e licenze letti in 0,2 s |
| 4 | `Connect-ExchangeOnline -AccessToken` accetta il token della nostra app | **Test Exchange**: passo `Connect-ExchangeOnline` | ✅ 10/12/2026 su notaio: connesso in 2,5 s |
| 5 | I cmdlet del report funzionano in quella sessione | **Test Exchange**: gli altri passi | ✅ OrganizationConfig, EXOMailbox, RetentionPolicy/Tag, Statistics -Archive, Export-MailboxDiagnosticLogs, Get-Mailbox: tutti OK, 8 s in totale |
| 6 | Il login passa le Conditional Access dei clienti | login su 1–2 clienti reali | ✅ 1 cliente (notaio); da provare su un cliente con Conditional Access |
| 7 | I portali si aprono già loggati come il cliente | pulsanti **Admin Center**, **Exchange admin**, **Entra** | ✅ riferito dall'utente |
| 8 | Due clienti in parallelo restano separati | aggiungi un secondo cliente, apri i portali di entrambi | da fare |

**Test Exchange** mostra anche:
- il valore grezzo di `ELCLastSuccessTimestamp` e la cultura della sessione, per chiudere la questione delle date;
- `PersistedCapabilities` di una casella con archivio, per i nomi delle licenze.

## Dove finiscono i dati

`~/Library/Application Support/Gestione365-spike/`:
- `clients.json`: elenco clienti;
- `msal-cache.bin`: token, cifrati col Portachiavi;
- `Partitions/`: cookie dei portali per cliente.

**Rimuovi** su un cliente cancella il suo account dalla cache e la sua partizione.

## Cosa ha chiarito il test Exchange (10/12/2026)

- `ELCLastSuccessTimestamp` arriva come `10/12/2026 06:58:11` con cultura `it-IT`: formato gg/MM.
  Confermato l'errore di lettura delle date nello script (già corretto).
- `PersistedCapabilities` = `BPOS_S_Enterprise` su una casella da 100 GB: è il nome di Exchange Plan 2.
- I collegamenti ai tag arrivano come **nomi semplici** e l'età come stringa `730.00:00:00`.
  La Default MRM Policy contiene "Default 2 year move to archive" (All, 730 gg): il "nessuna regola"
  del vecchio report era un errore. `RetentionEnabled` arriva valorizzato ("True"), quindi non era
  quello: la causa più probabile è il formato dei collegamenti in Windows PowerShell 5.1 (percorso
  completo invece del nome), ora gestito. I tag "never" hanno `RetentionEnabled=False` per costruzione.
- Il consenso dato al primo login era incompleto: il flusso giusto per un cliente nuovo è
  **Consenso admin** (endpoint `adminconsent`), che concede tutti i permessi configurati.
- Graph `subscribedSkus` sul notaio: EXCHANGEENTERPRISE 2/2 (Plan 2: notaio + studio@), EXCHANGESTANDARD 9/9.
