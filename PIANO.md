# Gestione 365 — Piano

App desktop per Mac che tiene collegati più tenant Microsoft 365 di clienti diversi, permette di
passare dall'uno all'altro e mostra caselle, archiviazione, licenze e impostazioni del tenant.
Evoluzione di `Report-M365Mailbox.ps1`, che resta la fonte di verità delle regole di valutazione.

---

## Decisioni prese

| Tema | Decisione | Perché |
|---|---|---|
| Tipo di app | **Desktop, Electron + TypeScript + React (Vite)** | browser integrato con sessioni separate per cliente; i token dei clienti restano sul Mac, non su un server |
| Accesso ai tenant | **GDAP** con l'account partner (app Mac) o di servizio (portale) dal 18/12/2026, vedi «Prossimi sviluppi: accesso partner»; per i clienti senza relazione resta **un login per cliente** con un loro admin | — |
| App Entra | **Una** app multi-tenant registrata nel nostro tenant; ogni cliente la approva una volta (admin consent) al primo login | un solo client ID da gestire; permessi uguali per tutti |
| Permessi | **Graph in sola lettura; Exchange anche in scrittura dalla Console** (Fase 6) | i dati si leggono soltanto; le modifiche passano dalla Console, con modalità modifica, conferma e registro, nei limiti del ruolo dell'admin del cliente. Licenze e utenti si cambiano dai portali |
| Exchange | **PowerShell portatile dentro l'app** (`PwshProvider`) dietro un'interfaccia `ExchangeProvider` | strada supportata da Microsoft; riusa lo script; il REST diretto si aggiunge dopo solo se conviene |
| Graph | **TypeScript puro** | API ufficiale e stabile, più veloce senza PowerShell in mezzo |
| Dati | **SQLite locale** in `~/Library/Application Support/Gestione365/` | storico e trend; un solo utente |
| Token | cache MSAL **cifrata col Portachiavi** (`safeStorage`) | sul Mac ci sono token admin di tutti i clienti |
| Utenti | **solo io per ora** | la logica sta in `src/core/` senza dipendenze da Electron, così un domani può passare su un server condiviso senza riscriverla |

Nulla da installare nel sistema: Node 26, npm e git ci sono già. PowerShell viene scaricato
**dentro la cartella del progetto** (`resources/pwsh/`), non installato sul Mac.

---

## Come funziona il login (il cuore dell'app)

1. Aggiungo un cliente → l'app apre una finestra nella **partizione di quel cliente** (`persist:tenant-<id>`).
2. L'admin del cliente fa login (con MFA). Al primo accesso approva l'app (serve un Global Admin).
3. L'app intercetta il redirect, scambia il codice (PKCE) con MSAL e salva i token cifrati.
4. I cookie restano nella partizione → **i portali Microsoft si aprono già loggati come quel cliente**.
5. Cambio cliente dalla sidebar: i token si rinnovano da soli. Se scadono, l'app chiede di rifare il login.
6. Per Exchange: l'app chiede un token per `https://outlook.office365.com` e lo passa a
   `Connect-ExchangeOnline -AccessToken … -UserPrincipalName …` nel processo PowerShell di quel cliente.

---

## Cosa mostra (v1)

### Panoramica multi-cliente
Una riga per cliente con un semaforo: caselle critiche/da attenzionare, spazio totale, licenze libere,
problemi di configurazione, data dell'ultimo aggiornamento, stato del login (valido / da rifare).

### Caselle — porting dello script
Tutto quello che fa oggi lo script, più qualche colonna:

- occupazione della casella principale e degli Elementi ripristinabili (% sulla quota)
- archivio: attivo, dimensione, %, auto-expanding
- policy di conservazione e regola "sposta in archivio dopo N giorni"
- ultima elaborazione del Managed Folder Assistant ed elementi spostati (= **l'archiviazione gira davvero**)
- blocchi: Retention Hold, ElcProcessingDisabled, Litigation Hold
- **nuovo** — licenza assegnata all'utente della casella
- **nuovo** — inoltro attivo (`ForwardingSmtpAddress` / `ForwardingAddress`), evidenziato se esterno
- **nuovo** — casella condivisa con **accesso diretto abilitato** (rischio di sicurezza)
- **nuovo** — account disabilitato ma con licenza ancora assegnata
- **nuovo** — ultima attività della casella (dal report Graph di utilizzo)
- trend: crescita in GB/mese e **stima di quando si riempie** (dallo storico)

### Licenze
- per ogni abbonamento: totali / assegnate / **libere**, con **nome leggibile** (non `O365_BUSINESS_PREMIUM`)
- scadenza o rinnovo degli abbonamenti, se il tenant lo espone
- licenze su **utenti disabilitati** → soldi buttati
- licenze su utenti **senza accessi da 90+ giorni** (richiede Entra ID P1 per `signInActivity`; altrimenti
  ripiego sull'ultima attività della casella)
- caselle condivise che **richiedono** una licenza (archivio attivo o > 50 GB) ma non ce l'hanno

### Impostazioni del tenant
**Archiviazione e caselle**
- auto-expanding archive a livello di tenant, soglia dell'auto-archiving
- policy di conservazione presenti e a quante caselle sono assegnate

**Identità e accesso**
- Security Defaults attivi **oppure** policy di Conditional Access presenti (almeno una delle due deve esserci)
- numero di **Global Admin** (sano: da 2 a 4) e se hanno MFA registrata
- utenti **senza metodi MFA registrati**
- Secure Score attuale e confronto con l'ultima rilevazione

**Posta**
- domini: verificati, predefinito
- **DNS** per ogni dominio, controllato direttamente dall'app senza API: MX, SPF, DKIM, DMARC (con policy `p=`)
- DKIM attivo in Exchange per ogni dominio
- **SMTP AUTH** disattivato a livello tenant
- **inoltro automatico esterno** consentito o bloccato (policy anti-spam in uscita)
- **audit log unificato** attivo

**Report**
- se i nomi nei report di utilizzo sono **anonimizzati**: in quel caso il report Graph non dice di chi è
  la casella; l'app lo segnala e indica come disattivarlo

### Portali
Un pulsante per Admin Center, Exchange, Entra, Defender e Purview, già loggati come il cliente selezionato.

### Export
Report HTML/PDF da consegnare al cliente (stesso stile dello script attuale) e CSV.

---

## Fonti dei dati

| Dato | Fonte |
|---|---|
| utenti, licenze, abbonamenti, ruoli admin, MFA, Security Defaults, CA, Secure Score, report di utilizzo | Graph (TypeScript) |
| caselle, statistiche e archivio, retention policy/tag, diagnostica MFA, OrganizationConfig, DKIM, TransportConfig, policy anti-spam in uscita, AdminAuditLogConfig | Exchange (PowerShell portatile) |
| MX, SPF, DMARC, record DKIM | DNS diretto (`node:dns`) |

**Permessi delegati dell'app** (solo lettura; elenco definitivo, vedi `docs/registrazione-app-entra.md`):
Graph `User.Read.All`, `Directory.Read.All`, `Organization.Read.All`, `Reports.Read.All`,
`ReportSettings.Read.All`, `Policy.Read.All`, `AuditLog.Read.All`, `SecurityEvents.Read.All`,
`UserAuthenticationMethod.Read.All`, `ServiceHealth.Read.All`, e per i controlli futuri
`DeviceManagementManagedDevices.Read.All`, `IdentityRiskyUser.Read.All` · Office 365 Exchange Online:
lo scope delegato accettato da `Connect-ExchangeOnline -AccessToken`.

L'app chiede `.default`: **ogni permesso aggiunto dopo richiede di ripetere il consenso amministratore su
ogni cliente**. Per questo l'elenco comprende già quelli dei controlli non ancora scritti.

**Ruolo dell'admin del cliente**: Global Reader + Exchange Administrator, oppure Global Admin.
Con la sola lettura `Export-MailboxDiagnosticLogs` può essere negato → "Ultima elaborazione" = n/d.

---

## Struttura del progetto

```
Gestione 365/
├─ PIANO.md
├─ legacy/Report-M365Mailbox.ps1      lo script attuale, riferimento (sul Mac: scripts/report.sh)
├─ package.json                       electron-vite, electron-builder, vitest
├─ src/
│  ├─ core/        regole di valutazione, tipi, calcoli — TypeScript puro, testato con vitest
│  ├─ main/
│  │  ├─ auth/     finestre di login per partizione, MSAL, cache nel Portachiavi
│  │  ├─ graph/    client Graph
│  │  ├─ exchange/ ExchangeProvider + PwshProvider (un processo pwsh per cliente, JSON su stdin/stdout)
│  │  ├─ dns/      controlli MX/SPF/DKIM/DMARC
│  │  ├─ db/       SQLite: clienti, snapshot, storico
│  │  └─ ipc/      API esposte al renderer
│  ├─ preload/
│  └─ renderer/    React: sidebar clienti, Panoramica, Caselle, Licenze, Tenant, Portali
├─ pwsh/           script PowerShell usati dall'app (restituiscono JSON)
├─ resources/pwsh/ PowerShell portatile + modulo Exchange — scaricati da uno script, NON versionati
└─ scripts/fetch-pwsh.ts
```

---

## Fasi

### Fase 0 — Spike (1–2 giorni). Prima di tutto il resto
Obiettivo: togliere i dubbi tecnici prima di costruire.

1. Registrare l'app multi-tenant in Entra (guida passo passo nel README).
2. PowerShell portatile arm64 parte **da dentro la cartella del progetto** e carica `ExchangeOnlineManagement`.
3. Login in una finestra Electron con partizione dedicata → token Graph + token Exchange.
4. `Connect-ExchangeOnline -AccessToken` **accetta il token della nostra app** ← punto più critico.
5. Lo script restituisce JSON da quella sessione.
6. Il login nel browser integrato passa le Conditional Access di 1–2 clienti reali.
7. Aprendo `admin.microsoft.com` nella stessa partizione si è già loggati.

**Esito**: va / non va per ogni punto. Se il 4 non va → ripiego: login di PowerShell gestito dal modulo
(device code dentro l'app) e si valuta il REST diretto.

### Fase 0 — Spike ✅ (10/12/2026)
Tutte le verifiche passate sul primo cliente reale: vedi `spike/README.md`.

### Fase 1 — Scheletro ✅ (10/12/2026)
electron-vite 6 + React 19 + TypeScript 7, SQLite integrato (`node:sqlite`, niente moduli nativi),
registro clienti (aggiungi / rinomina / rimuovi / cerca), primo avvio con client ID, impostazioni, tema.
Interfaccia stile terminale: tema scuro predefinito, neon freddi, ticker con lo stato dei clienti.
Anteprima nel browser con dati di esempio (`npm run build` e si apre `out/renderer/index.html` servito in http).

### Fase 2 — Login e multi-cliente ✅ in gran parte anticipata nella Fase 1
Fatto: partizioni per cliente, MSAL con cache cifrata (Portachiavi), consenso admin + login, verifica,
stato del collegamento, portali già autenticati (8 portali, SharePoint dal dominio del tenant).
Fatto dopo: rinnovo silenzioso degli accessi all'avvio (Fase 5), due clienti reali collegati insieme.
Resta: Conditional Access di un cliente vero.

### Fase 3 — Caselle ✅ (10/12/2026, provata su due tenant reali)
- `pwsh/mailboxes.ps1` raccoglie i dati grezzi (token su stdin, avanzamento su stderr, risultato su stdout);
  Graph aggiunge account, licenze (piani di servizio degli abbonamenti) e ultima attività.
- Ogni aggiornamento è uno **snapshot grezzo** in SQLite (`snapshots`): le regole si applicano in lettura,
  quindi valgono anche sui dati vecchi, e lo storico della Fase 5 ha già i numeri.
- Regole in `src/core/mailboxes.ts` (porting dello script + controlli nuovi), testate con vitest sul tenant
  di esempio `src/core/sample.ts`.
- Vista Caselle: indicatori, filtri, tabella ordinabile, dettaglio, policy con tutti i tag; Panoramica con
  «Da guardare»; registro con i numeri dell'ultimo aggiornamento.
- Export **PDF** per il cliente (`src/core/report-html.ts` → `printToPDF`) e **CSV** per Excel.
- Trend e stima di riempimento: arrivati con la Fase 5.

### Fase 4 — Licenze e impostazioni del tenant ✅ (10/12/2026, provata su due tenant reali)
- **Un aggiornamento solo per le due sezioni, separato dalle caselle** (secondi, non minuti): Graph
  (`src/main/graph-tenant.ts`) + `pwsh/tenant.ps1` + DNS (`src/main/dns.ts`), salvato come snapshot `tenant`.
  Ogni fonte e ogni singolo dato può mancare da solo: il controllo diventa «non letto» con il motivo.
- Regole in `src/core/license-report.ts`, `src/core/tenant.ts`, `src/core/dns.ts`, testate sul tenant di esempio.
- **Licenze**: abbonamenti con nome leggibile (elenco ufficiale Microsoft, `npm run fetch-sku-names`), totali /
  assegnate / libere, rinnovo o scadenza, abbonamenti in tolleranza o sospesi; licenze su account disattivati,
  inattivi da 90 giorni (ultimo accesso con Entra ID P1, altrimenti attività della casella), mai entrati;
  doppia casella Exchange; assegnazioni da gruppo in errore; condivise che richiedono una licenza.
  **Prezzi inseriti a mano** (un listino unico per tutti i clienti) → spesa e spreco al mese.
- **Tenant**: Security Defaults o accesso condizionale — contano solo le policy **attive**: MFA per tutti su tutte
  le app, blocco dell'autenticazione legacy; quelle in sola segnalazione sono elencate a parte — Global Admin e
  loro MFA, utenti senza MFA, sincronizzazione con Active Directory ferma, Secure Score con variazione a 30 giorni;
  SMTP AUTH, inoltro esterno, audit log; auto-expanding, soglia, policy di conservazione con le caselle assegnate;
  spazio OneDrive e SharePoint; nomi anonimizzati nei report; app di terze parti con accesso a posta e file;
  segreti e certificati in scadenza; incidenti aperti di Microsoft 365.
- **DNS** per ogni dominio di posta: MX, SPF (assente, doppio, `+all`/`?all`, oltre 10 ricerche, include di
  Microsoft mancante), DKIM (CNAME confrontati con quelli di Exchange), DMARC. Resolver pubblici (1.1.1.1, 8.8.8.8),
  non quello di sistema: cache, VPN e DNS interni possono rispondere diversamente da chi riceve la posta.
- Sistemato prima: un login sul tenant sbagliato o su un tenant già collegato viene rifiutato (lo storico non si
  mescola); Graph ritenta da solo su 429/503 e l'annullamento ferma anche le letture Graph.
- Resta: report PDF di Licenze e Tenant per il cliente; i due permessi «futuri» non sono ancora usati.

### Fase 5 — Panoramica e storico ✅ (10/12/2026)
- **Storico compatto** (`mailbox_history`: cliente, casella, data, byte) scritto a ogni aggiornamento e ricostruito
  dagli snapshot già salvati: i trend non rileggono gli snapshot.
- **Trend e stima di riempimento** (`src/core/trend.ts`): retta ai minimi quadrati sugli ultimi sei mesi, crescita
  al mese e data stimata per casella principale e archivio. Serve almeno una settimana di aggiornamenti.
  Segnalazione «si riempie presto» (attenzione, mai critico: è una previsione) entro la soglia del cliente.
- **Panoramica multi-cliente col semaforo** (`src/core/overview.ts`): rosso / ambra / verde / grigio con i motivi;
  ambra anche per accesso da rinnovare, dati più vecchi di 14 giorni, cambiamenti da guardare.
- **Accettato con nota** (`src/core/accept.ts`, tabella `accepted_issues`): una segnalazione nota e voluta resta
  visibile ma non conta in stati e semaforo. Vale per il fatto accettato (la destinazione dell'inoltro, l'elenco
  degli amministratori, il numero di licenze libere): se cambia, torna aperta da sola.
- **Cosa è cambiato** (`src/core/changes.ts`): confronto dei dati grezzi con l'ultimo aggiornamento di almeno 20 ore
  prima (o il più vecchio, se sono tutti recenti). Da guardare: nuovo Global Admin, nuovo inoltro, nuova app o
  nuovi permessi, policy disattivate, MFA persa, SMTP AUTH riattivato, DNS cambiato, abbonamento scaduto.
- **Soglie per cliente** (colonna `clients.thresholds`): attenzione, critico, archiviazione ferma, inattività,
  stima di riempimento. Valgono per caselle, licenze, report PDF.
- **Rinnovo silenzioso all'avvio** di tutti i clienti collegati: solo un rifiuto di Microsoft porta a «da
  ricollegare»; senza rete non cambia nulla.
- CSV con crescita, stima e segnalazioni accettate; PDF con crescita e accettazioni nel dettaglio.
- Fatto dopo: **«Aggiorna tutti»** nel Registro (caselle + licenze/tenant di ogni cliente collegato, due clienti alla
  volta, annullabile, riepilogo con gli errori); **report PDF di Licenze e di Tenant** (`src/core/report-tenant.ts`,
  stessa grafica del report caselle, parti comuni in `src/core/report-base.ts`); **pulizia degli snapshot**
  (`src/core/retention.ts`: tutto l'ultimo mese, poi l'ultimo di ogni mese; all'avvio e dopo ogni aggiornamento;
  lo storico dei trend non si tocca).

### Fase 6 — Console e correzioni (solo Exchange) ✅ (10/12/2026, provata in lettura su due tenant reali)
Nessun permesso nuovo: il token Exchange che l'app ha già (`Exchange.Manage`) permette di scrivere nei limiti del
ruolo dell'admin del cliente.
- **Console per cliente** (scheda «Console», `pwsh/console.ps1` + `src/main/console.ts`): un processo PowerShell
  resta aperto e collegato a Exchange Online con il token dell'app (passato su stdin); una richiesta JSON per riga.
  Le variabili restano tra un comando e l'altro. Si chiude dopo 30 minuti di inattività (contati da quando non c'è
  nulla in corso; la scheda lo dice, perché le variabili sono perse) o con «Chiudi sessione» (che interrompe anche
  un comando in corso). Il token si rinnova da solo prima di ogni comando. Rimuovere o ricollegare il cliente
  chiude la sua sessione.
- **Sola lettura di partenza**: il comando viene analizzato con il parser di PowerShell; passano solo i cmdlet di
  lettura (Get, Test, Search, Format, Where…) e quelli che al più scrivono un file sul computer (Export-Csv,
  Out-File). Tutto il resto (verbi di modifica, comandi sconosciuti, invocazioni dinamiche, metodi statici .NET) è
  «modifica»: serve la **modalità modifica** (dura 10 minuti dall'ultima modifica, si spegne cambiando cliente) e
  una **conferma** con il nome del cliente in evidenza (il fuoco parte da «Annulla»). `exit` e
  `Disconnect-ExchangeOnline` sono rifiutati. Non è una barriera di sicurezza (l'admin è l'utente stesso): serve a
  non sbagliare tenant.
- **Registro** (tabella `console_log`, migrazioni v5 e v6): data, modalità, comando, cmdlet che modificano, esito,
  prime righe dell'output, azione guidata di provenienza. Il comando si registra prima di eseguirlo: se la sessione
  cade a metà resta come «interrotto».
- **Test** (`src/main/console.test.ts`): analisi ed esecuzione provate sulla console vera, con il PowerShell
  portatile e un modulo Exchange finto; senza `npm run fetch-pwsh` si saltano. Per ognuna delle 27 azioni
  l'analisi deve vedere «modifica» esattamente dove l'azione la dichiara.
- **Azioni guidate** (`src/core/actions.ts`): 27 moduli in cinque gruppi (archiviazione, caselle, permessi, tenant,
  diagnosi in sola lettura) con anteprima del comando esatto. Le stringhe sono quotate per PowerShell anche contro
  gli apostrofi tipografici.
- **«Sistema» accanto alle segnalazioni** (`src/core/fixes.ts`) in Caselle, Licenze e Tenant: apre l'azione già
  compilata nella Console; per ciò che passa da Graph (licenze, utenti, accesso condizionale, ruoli, MFA, app) apre
  invece la **pagina giusta del portale** nella sessione del cliente (`portals:openUrl`, solo host Microsoft di
  amministrazione, compreso `admin.cloud.microsoft` a cui oggi `admin.microsoft.com` reindirizza). I percorsi dopo
  il «#» li decide Microsoft: se cambiano si apre la pagina iniziale del portale. I codici delle segnalazioni sono
  tipi (`MAILBOX_ISSUE_CODES`, `LICENSE_ISSUE_CODES`, `CHECK_IDS`): un codice nuovo o rinominato non compila finché
  `fixes.ts` non dice che cosa proporre.
- Dopo un'azione sul tenant i controlli si rileggono da soli; per le caselle (aggiornamento lungo) c'è «Aggiorna
  caselle» nella Console.
- **Provato su due tenant reali** (10/12/2026, app in sviluppo guidata da fuori, solo lettura: «Modifica» mai
  attivata):
  - connessione a Exchange in meno di 5 secondi su entrambi; due sessioni insieme, ognuna sulla sua organizzazione;
  - comandi di lettura come tabella, oggetto singolo (151 proprietà) e testo; variabili tra un comando e l'altro;
  - `exit` rifiutato, `Set-Mailbox` fermato in sola lettura senza dialogo, `break` senza l'output del comando prima;
  - azioni di diagnosi: policy e tag, spazio, accessi, regole, traccia (`Get-MessageTraceV2` c'è e restituisce dati);
  - processo PowerShell ucciso da fuori: la scheda avvisa, al comando dopo si riconnette e le variabili sono perse;
  - otto link ai portali (accesso condizionale, ruoli, registrazione MFA, app aziendali, Secure Score, integrità
    del servizio, audit, impostazioni dei report): tutti sulla pagina giusta, già autenticati;
  - «Sistema» dalla scheda Tenant: Console aperta con l'azione compilata, in sola lettura;
  - colonne di `Get-EXOMailbox` (oggetti senza vista): nome, indirizzo e tipo davanti, identificativi fuori.
- **Prima modifica reale** (10/12/2026, Zogheri, casella con meno traffico): «Attiva la risposta automatica» con
  messaggio su due righe → dialogo «Eseguire su Zogheri?» con il fuoco su «Annulla» → eseguita (2,4 s), letta di
  nuovo: attiva, a capo come `<br>`. Disattivata dopo 15 secondi con l'azione guidata, poi testi rimessi vuoti come
  prima dal terminale (configurazione salvata in una variabile di sessione). Registro: tre righe «modifica», con
  azione e cmdlet, tutte «riuscito». Traccia messaggi: nessun messaggio arrivato nella finestra, quindi nessuna
  risposta partita.
- **Ancora da provare su un tenant reale**: il rinnovo del token dopo un'ora; la chiusura dopo 30 minuti di
  inattività; la chiusura della sessione su rimozione o nuovo login del cliente; «Sistema» da una casella e il link
  «Licenze dell'utente» (nei due tenant non c'erano segnalazioni adatte).
- `admin.cloud.microsoft`: la prova ferma all'accesso Microsoft era il primo accesso ai portali di quel cliente
  (Pancrazi). Le finestre dei portali hanno una sessione del browser per cliente, separata dai token dell'app: la
  prima volta Microsoft chiede accesso e MFA, poi la sessione resta (su Zogheri era già stata fatta).

### Release 1.0 ✅ (10/12/2026)
- `npm run dist` (electron-builder 26, `electron-builder.yml`): `Gestione 365.app` e `.dmg` arm64, firma ad-hoc.
  PowerShell, modulo Exchange, script `.ps1` e font del PDF in `Contents/Resources/` (`src/main/paths.ts`).
- Provata l'app impacchettata sui due tenant reali: avvio con clienti e token esistenti (stessa cartella dati e
  stessa voce del Portachiavi), aggiornamento del tenant (11 s), **«Aggiorna tutti» con i due clienti insieme**
  (caselle + tenant, quattro PowerShell in parallelo: 13 s), Console in sola lettura. PowerShell impacchettato e
  rifirmato: 7.7.1 con ExchangeOnlineManagement 3.11.1.
- Report PDF dall'app installata (caselle di Pancrazi, 2 pagine): incorporati Bricolage Grotesque, Hanken Grotesk e
  IBM Plex Mono 400/500/600, quindi i font arrivano da `Contents/Resources/fonts`. Portali aperti dall'app installata: già autenticati sul
  cliente (prova di Andrea).

### Release 1.1 ✅ (11/12/2026)
- Interfaccia: la pagina si allarga fino a 1760 px; **Impostazioni › Dimensione testo** (Normale / Grande /
  Più grande = zoom 1 / 1,1 / 1,2 della finestra principale, predefinito Grande, salvato nelle impostazioni).
- Caselle: colonna **Policy** (nome, «predef.» se implicita, regola di archivio); sotto 1400 px CSS la colonna
  «Elaborato» lascia il posto (resta nel dettaglio).
- Panoramica: riquadro **Amministratori globali** (dall'ultimo aggiornamento del tenant) con **Aggiungi
  amministratore**: invito B2B di un nostro account + ruolo Amministratore globale via Graph
  (`src/main/graph-admin.ts`). È la prima scrittura via Graph: servono `User.Invite.All` e
  `RoleManagement.ReadWrite.Directory` nella registrazione e un nuovo consenso su ogni cliente; senza, l'azione
  lo dice prima di toccare il tenant. Va nel registro della console. **Provata su Zogheri** (11/12/2026): ospite
  creato con il ruolo. Per entrare da ospite: entra.microsoft.com o portal.azure.com con l'account Wintech →
  *Cambia directory*; l'Admin Center di Microsoft 365 con gli ospiti non è affidabile.
- La finestra si apre all'86% × 90% dello schermo (minimo 1320×860), centrata.
- Release 1.1 (`npm run dist`, `dist/Gestione 365-1.1.0-arm64.dmg`).

### Release 1.2 ✅ (11/12/2026)
- **Ospite ≠ amministratore completo**: con l'ospite Entra funziona, l'Admin Center di 365 e le licenze no
  (rimandano all'Admin Center). Quindi *Aggiungi amministratore* propone anche **Account interno**: utente
  creato nel tenant (`POST /users`, password generata e mostrata una volta, mai salvata né nel registro),
  senza licenza, con il ruolo di Amministratore globale.
- **Licenze modificabili dall'app**: matita sulla riga dell'utente e *Assegna licenze…* (anche a chi non ne ha);
  `assignLicense` in una chiamata, paese d'uso impostato a quello del tenant se manca, licenze dei gruppi non
  toccabili. Poi si rilegge il tenant.
- Permessi di scrittura in più: `User.ReadWrite.All`, `LicenseAssignment.ReadWrite.All`. La nostra app non
  conta più tra le «app di terze parti» del controllo del tenant (confronto con il client ID).
- **Listino integrato** (`src/core/list-prices.ts`): prezzo di partenza per SKU, sostituito da quello inserito a
  mano (che resta uguale per tutti i clienti; cancellato, si torna al listino). Entra, M365 E3/E5 e Power BI
  letti sulle pagine ufficiali Microsoft Italia; Business Basic/Standard/Premium, Apps, Office 365 E1/E3 (anche
  EEA senza Teams) ed Exchange P1/P2 dal listino fornito dall'utente (quelle pagine bloccano la lettura
  automatica). Manca Exchange Online Archiving (nessun prezzo ufficiale Italia): a mano o aggiunto al file.
- **Da provare su un tenant reale**: creazione dell'account interno, assegnazione e rimozione di una licenza.
- Release 1.2 (`npm run dist`, `dist/Gestione 365-1.2.0-arm64.dmg`).

### Prossimi sviluppi: accesso partner (GDAP)
**Stato (18/12/2026):** partnership CSP attiva: si possono chiedere le relazioni GDAP ai clienti (Partner Center →
Customers → cliente → *Admin relationships* → *Create an admin relationship request*). Circa 100 clienti in totale.

**Due tenant WinTech, da non confondere** (verificato il 18/12/2026):

| Tenant | ID | Cosa contiene |
|---|---|---|
| `wintech1.onmicrosoft.com` | `808720de-426d-4271-81c2-0a48c6a2cd22` | tenant aziendale: domini `wintechsrl.it` e `wintechonline.it`, gli account di sempre |
| `wintechonlineit.onmicrosoft.com` | `f7a6a8f5-d3eb-47c0-9f7b-011e730424bd` | **tenant CSP**: qui c'è l'account partner di Andrea (Amministratore globale + **Agente amministratore**) |

Partner Center ha associati altri due tenant, `wintech1` ed `edrnotaio`. Però CSP e GDAP li usano solo gli utenti del
tenant CSP: le relazioni, i gruppi di sicurezza e l'account con cui l'app lavora da partner stanno tutti lì.

**Prima relazione**: `wintechadmin` su notaioluini, **attiva** dal 17/12/2026 al 17/12/2027. Ha il solo ruolo
Amministratore globale (per questo niente estensione automatica) ed è assegnata ai gruppi AdminAgents e SalesAgents.
Era una prova: **si rifà** con il modello (`notaioluini-wintech`) e si chiude quando la nuova è attiva.

**Seconda relazione, la prova vera**: `notaiosteca-wintech` (18/12/2026), creata da Partner Center senza cliente
indicato. Ha i 10 ruoli del modello: i 5 base più Authentication, Teams, SharePoint, Security e Service Support
Administrator. 730 giorni, estensione automatica Sì (+6 mesi). **Accettata e attiva** il 18/12/2026 (cliente «STECA
dott.ssa Valentina», `notaiosteca.onmicrosoft.com`, tenant `fdb877dc-bfc3-452a-b599-67b21458317c`).
Gruppo `GDAP-Gestione365` (tenant CSP, membro l'account partner) assegnato con tutti e 10 i ruoli: «Attivo» in pochi
minuti. **Prova dai portali riuscita**: con l'account partner, Entra e l'interfaccia di amministrazione di Exchange
(`admin.cloud.microsoft/exchange?delegatedOrg=<dominio>`) si aprono nel tenant del cliente. Lì l'account compare come
`user_<id>@wintechonlineit.onmicrosoft.com`. **Consenso via GDAP riuscito** (18/12/2026): `…/{tenant cliente}/adminconsent?client_id=…` aperto con l'account
partner chiede il consenso e lo accetta (`admin_consent=True`), con tutti i permessi della registrazione, compresi
quelli di scrittura. Basta *Cloud Application Administrator* nella relazione. Il cliente non deve fare nulla, quindi
il passo 5 del flusso è un clic dell'operatore.

**Prova dall'app Mac riuscita** (18/12/2026). Il cliente «Steca», già collegato con l'account ospite, è stato
ricollegato con *Accedi di nuovo* → «Usa un altro account» → account partner. Il login passa dall'authority del
tenant del cliente, che l'app conosceva già: il partner entra lì via GDAP e `tenantConflict` lo accetta (il `tid` è
quello del cliente). Poi:
- **Graph**: tutte le letture di Caselle, Licenze e Tenant funzionano.
- **PowerShell Exchange**: aggiornamento delle caselle e Console funzionano. `Connect-ExchangeOnline -AccessToken …
  -UserPrincipalName <account partner>` basta, senza `-DelegatedOrganization`.

Nessuna modifica al codice di login. L'unica aggiunta è il campo facoltativo **«Tenant del cliente»** in *Nuovo
cliente*: ID o dominio, il dominio risolto con la configurazione OpenID pubblica (`resolveTenantId` in `graph.ts`,
`parseTenantInput` in `core/clients.ts`). Serve per un cliente che non è ancora nell'app, così il primo login
dell'account partner va nel suo tenant e non in quello CSP.

L'etichetta «tu» fra gli amministratori indica l'email di Andrea (`acorsi@wintechsrl.it`), non l'account collegato.
Con GDAP l'account partner non compare fra gli amministratori del cliente. Su Steca resta l'ospite
`acorsi_wintechsrl.it#EXT#` come Amministratore globale: con GDAP non serve più, toglierlo quando Andrea lo decide.

**Consenso dell'app nel tenant CSP**: dato il 18/12/2026 con l'account partner. «Gestione 365» compare fra le
applicazioni aziendali del tenant CSP. *(11/12: iscrizione CSP Indirect Reseller avviata, V-Valley come
distributore.)*

**Prima, fuori dall'app**
1. ~~Iscrizione CSP approvata e V-Valley come *indirect provider*.~~ Fatto (18/12/2026).
2. **Modello di ruoli GDAP unico** per tutti i clienti (deciso il 18/12/2026). Nel modulo di Partner Center:
   - **Nome** (lo vede il cliente, nel suo interfaccia di amministrazione › Partner; non è un utente):
     **`<nomecliente>-wintech`** (deciso il 18/12/2026). Graph vuole un nome **unico fra tutte le relazioni del
     partner**, di al massimo **50 caratteri**: il nome del cliente va quindi sempre dentro. Se una relazione si
     rifà, si aggiunge `-2`. Probabilmente vale anche contro le relazioni scadute o chiuse, ma non è verificato.
   - **Durata**: `730` giorni (il massimo). **Auto Extend: Yes** (+6 mesi a ogni scadenza).
   - **Ruoli che servono all'app** (verificati sul codice il 18/12/2026: ogni chiamata Graph e ogni cmdlet Exchange
     dell'app è coperto):

     | Ruolo (nome in Partner Center) | Copre |
     |---|---|
     | *Global Reader* | tutte le letture Graph: utenti, `signInActivity`, metodi MFA degli altri utenti, report, Secure Score, accesso condizionale, app e segreti, stato dei servizi; Exchange in sola lettura |
     | *Exchange Administrator* | Console Exchange: caselle, permessi, inoltri, DKIM, filtro antispam in uscita, audit, `Set-OrganizationConfig`/`Set-TransportConfig` |
     | *License Administrator* | `assignLicense` e paese d'uso |
     | *User Administrator* | creare e modificare utenti, reimpostare password |
     | *Cloud Application Administrator* | consenso dell'app da remoto (permessi delegati, anche di Graph) |

   - **Ruoli per il lavoro di assistenza** fuori dall'app (proposti, da confermare relazione per relazione):
     *Authentication Administrator* (reimpostare l'MFA degli utenti), *Teams Administrator*, *SharePoint
     Administrator*, *Security Administrator* (o il più stretto *Conditional Access Administrator*: modificare
     accesso condizionale e Security Defaults), *Service Support Administrator* (ticket a Microsoft per il cliente),
     *Intune Administrator* solo per chi ha dispositivi gestiti.
   - **Esclusi**: *Global Administrator* (unico ruolo che impedisce l'Auto Extend, e contro il minimo privilegio);
     *Privileged Role Administrator* (può darsi da solo Amministratore globale); *Privileged Authentication
     Administrator* salvo bisogno reale di reimpostare l'MFA degli amministratori del cliente.
   - 🛑 **Un ruolo, a quanto risulta, non si aggiunge a una relazione esistente** (la FAQ GDAP non lo dice in chiaro):
     servirebbe una relazione nuova, da far riaccettare al cliente. Meglio scegliere bene adesso che rifare 100
     richieste.
   - Con questo modello **non funziona** *Aggiungi amministratore globale* (invito ospite + ruolo, vuole Privileged
     Role Administrator): nel portale si crea un account interno con l'accesso
     temporaneo di un amministratore del cliente (vedi «Amministratore globale su un cliente GDAP»).
3. **Dopo che il cliente accetta**: Partner Center → la relazione → *Security groups* → assegnare i ruoli ai
   gruppi di sicurezza del tenant WinTech (senza questo passaggio nessuno ha accesso). Chi usa il consenso in
   blocco deve stare anche nel gruppo *AdminAgents*.
4. Per i clienti esistenti senza relazione da rivenditore: la richiesta GDAP si fa lo stesso (serve il ruolo Admin
   Agent). Il link lo accetta un amministratore globale del cliente: abbiamo già un account admin in ogni tenant, ma
   il cliente va avvisato. La relazione da rivenditore serve solo per vendergli le licenze tramite V-Valley.

**GDAP nell'app Mac — fatto il 18/12/2026** (da provare sull'app vera, con il cliente che indica Andrea)

Il flusso deciso con Andrea (come l'invito di un amministratore: l'app crea la richiesta, dà il link, il cliente
accetta, l'app collega il resto) è scritto. Pezzi:

| Dove | Cosa |
|---|---|
| `src/core/gdap.ts` (+ test) | modello dei 10 ruoli con i `roleTemplateId`, durata `P730D`, estensione `P180D`, nome `<nomecliente>-wintech` (accenti tolti, max 50, `-2` se esiste), link d'invito, testo della mail, fasi della relazione, problemi (ruoli dell'app mancanti, scadenza entro 30 giorni senza rinnovo) |
| `src/main/graph-partner.ts` | Graph nel tenant CSP: elenco e lettura delle relazioni, creazione + `lockForApproval`, gruppo `GDAP-Gestione365`, assegnazione dei ruoli al gruppo e suo stato |
| `src/main/auth.ts` | **account partner** in una partizione sua (`persist:partner`): login con i permessi espliciti `DelegatedAdminRelationship.ReadWrite.All` + `Directory.Read.All` (non nella registrazione, vedi `docs/registrazione-app-entra.md` §5), token silenziosi per ogni tenant, consenso nel tenant del cliente aperto nella partizione del partner (già autenticato: un clic) |
| `src/main/ipc.ts` | `partner:status/connect/disconnect/relationships/request/link`. Un cliente con `gdapId` e il tenant si collega con l'account partner (*Collega*, *Accedi di nuovo*, *Ripeti consenso* passano di lì); rimuovere un cliente non toglie mai l'account partner |
| `db.ts` | migrazione 7: `clients.gdap_id` |
| interfaccia | voce **Accesso partner** nella barra laterale (con il numero di cose da guardare), pagina `views/Gdap.tsx`, guida «Collega via GDAP» sul cliente in attesa, ⋯ › *Richiedi relazione GDAP…* |

Cosa fa la pagina **Accesso partner**:
- **Collega l'account partner** (la prima volta): accesso con l'account del tenant CSP; l'app cerca il gruppo
  `GDAP-Gestione365` e lo ricorda.
- **Lettura automatica delle relazioni** già create (anche da Partner Center) all'avvio e con «Rileggi»: per ognuna
  cliente, fase, scadenza, problemi. Le relazioni si abbinano ai clienti dell'app per id della relazione o per
  tenant: niente doppioni.
- **Clienti nuovi**: le relazioni attive senza cliente nell'app. La barra laterale dice «N clienti nuovi», la pagina
  ha «Collega tutti» (in fila, con gli errori a parte) e «Collega» per riga. *Collega*: controlla che la relazione
  sia attiva e abbia i 5 ruoli dell'app → crea il cliente se manca (nome del cliente da Microsoft) → assegna i ruoli
  al gruppo se non lo sono (e aspetta che Microsoft li attivi: si ripreme «Collega») → token silenzioso; se manca il
  consenso dell'app lo dà l'account partner → nome e dominio del tenant, «Collegato».
- **Nuova richiesta** (o ⋯ › *Richiedi relazione GDAP…* su un cliente già nell'app, che allora la può accettare solo
  il suo tenant): crea la relazione col modello e la blocca per l'approvazione, poi mostra il link e il testo della
  mail da copiare. Il cliente resta «in attesa» con la guida; quando ha accettato, *Collega via GDAP*. La scrittura
  va nel registro della console del cliente, come le altre.
- **Scadenze**: una relazione senza rinnovo automatico che scade entro 30 giorni è «da sistemare»; le relazioni
  con un ruolo dell'app mancante (es. `wintechadmin` di notaioluini, solo Amministratore globale) anche, e non si
  collegano.

Eccezione voluta alla regola dei permessi: `DelegatedAdminRelationship.ReadWrite.All` non va in `WRITE_SCOPES` né
nella registrazione. Non è una scrittura sul tenant di un cliente, e la chiede solo il login dell'account partner.

**Da provare sull'app vera** (Andrea): collegare l'account partner (la prima volta compare il consenso al permesso
nuovo: spuntare «per conto dell'organizzazione», così vale anche per l'account di servizio del portale); vedere le
relazioni; «Collega» su Steca (già collegata, ma con `gdapId` vuoto: la riga deve risultare da collegare e il
collegamento non deve rompere nulla); una richiesta nuova su un cliente scelto da Andrea.

**Revisione del flusso (18/12/2026, pomeriggio)** — corretti dopo la prova sul portale con Steca:
- **Token del tenant sbagliato**: MSAL dava dalla cache il token del tenant CSP al posto di quello del cliente (il
  portale leggeva licenze e utenti del tenant CSP). Ora il claim `tid` si controlla sempre (`tokenForTenant`,
  `tokenTenant`) e se non torna si chiede un token nuovo; Exchange invece prende già il tenant dal token (verificato).
- Il gruppo `GDAP-Gestione365` nel portale è salvato nel database (prima si perdeva a ogni riavvio).
- Cliente creato da «Nuova richiesta» e non ancora accettato: «Collega» (intestazione, guida, menu) passa sempre da
  ruoli al gruppo → accesso; il consenso non ripiega più sul tenant WinTech; si può rinominare e togliere.
- Tenant già di un altro cliente: niente doppione, messaggio con cosa togliere.
- Richiesta non riuscita: cliente nuovo tolto se la relazione non c'è; se la relazione è rimasta in **bozza** il suo id
  resta sul cliente e «Richiedi relazione GDAP» la completa (la bozza non ha più il link, che non funzionerebbe).
- Relazione **chiusa** di un cliente: segnalata fra i problemi e si può chiederne una nuova sullo stesso cliente.
- Due relazioni attive sullo stesso tenant: entrambe collegate (niente «ping-pong» in «Collega tutti»).
- Portale: collegare un cliente (`clients.login`) richiede il ruolo operatore (può dare il consenso nel tenant);
  «Aggiorna tutti» salta i clienti mai collegati; la fascia account/gruppo in «Accesso partner» solo agli amministratori.
- App Mac: cambiando account partner i clienti GDAP si ricollegano in silenzio col nuovo; un login finito sul tenant
  sbagliato non toglie più l'account partner dalla cache.

**Caselle degli utenti (18/12/2026)** — richiesta dei colleghi: la licenza si compra da V-Valley, poi l'operatore
crea la casella e la assegna; quando un utente se ne va, la licenza si toglie e l'utente si rimuove. Nell'app Mac e
nel portale (logica comune in `src/main/user-flow.ts`), da Licenze › *Utenti con licenza*:
- **Nuova casella…**: nome, indirizzo proposto (`aliasFrom`, «Mario Rossi» → `mario.rossi`) sul dominio predefinito
  del cliente, licenze libere da spuntare. Password generata, mostrata una volta, cambio obbligato al primo accesso;
  mai nei registri. La casella la crea Exchange qualche minuto dopo la licenza. Utente creato e licenza no: lo si dice.
- **Rimuovi utente…** (nella finestra delle licenze di un utente), scelta al momento:
  - *Casella condivisa*: Exchange (`pwsh/shared-mailbox.ps1`, `Set-Mailbox -Type Shared`), poi accesso bloccato e
    licenze dirette tolte. Con l'archivio attivo o oltre 50 GB la licenza resta (da condivisa le serve ancora).
  - *Cancella*: utente e casella nel cestino di Microsoft per 30 giorni.
  - Un amministratore (con ruoli in Entra) non si toglie da qui. Conferma scrivendo l'indirizzo.
- **Casella condivisa nuova** (18/12/2026, richiesta di Andrea): nella stessa finestra, «Casella condivisa»: nome,
  indirizzo e chi la usa. Exchange la crea (`pwsh/new-shared-mailbox.ps1`, `New-Mailbox -Shared`) e dà accesso completo e
  «invia come»; Graph blocca l'accesso diretto al suo account. Niente licenza fino a 50 GB.
- **Ruoli nel portale** (deciso da Andrea): casella nuova e licenze all'operatore, rimozione solo all'amministratore.
- Permessi: `User.ReadWrite.All` e `LicenseAssignment.ReadWrite.All`, già nella registrazione: nessun consenso da
  rifare. Ruoli GDAP: Amministratore utenti, licenze ed Exchange, già nel modello.
- **Da provare su un tenant reale**, sul cliente che indica Andrea: casella nuova con licenza, casella condivisa,
  cancellazione.

**Portali dei clienti GDAP (18/12/2026)**: i link ai portali Microsoft (scheda Portali e tasti dei controlli, es.
«Entra ID») aprivano il tenant dell'account del browser o il login. Ora per i clienti GDAP vanno «per conto del
cliente» (`aoboUrl` in `src/core/portals.ts`), nei formati letti da Partner Center › Clienti › Gestione servizi:
Entra/Intune/Azure col dominio nel percorso, Exchange/Teams `?delegatedOrg=`, Defender/Purview `?tid=`, interfaccia
di amministrazione e SharePoint con `BeginClientSession.aspx` (si arriva alla home, non alla pagina precisa).
App Mac: la finestra del portale usa la sessione dell'account partner. Portale web: nel browser si deve essere entrati
in Microsoft con un account **del tenant partner (wintechonlineit) che sta nel gruppo GDAP-Gestione365**: l'account
wintechsrl.it non ha ruoli GDAP, e Microsoft non ammette ospiti. Da provare per ogni portale su un cliente reale.
- **Account partner di ognuno (deciso da Andrea, 18/12/2026)**: nel portale ogni utente indica il suo account del
  tenant partner (icona con la chiave in basso a sinistra); il server controlla che stia nel gruppo GDAP (Directory.Read.All,
  già nel consenso: nessun potere in più all'account di servizio). Con l'account valido i link ai portali dei clienti GDAP
  si aprono; senza, restano spenti con un avviso e si lavora dal portale. I membri li aggiunge un amministratore in Entra
  del tenant partner; il pannello › Account partner mostra chi c'è e a quale utente del portale corrisponde. Ruoli: gli
  stessi 10 del gruppo GDAP-Gestione365.

**Account di servizio, rinnovo (18/12/2026)**: Microsoft fa scadere l'accesso dopo 90 giorni senza uso. Il server lo
rinnova da solo (un minuto dopo l'avvio, poi ogni 12 ore: refresh che salva un refresh token nuovo; log
`service_renewed` / `service_renew_failed`). Se il rinnovo fallisce, o non riesce da 60 giorni, la pagina Accesso
partner lo dice a tutti (agli amministratori con «Ricollega»), il pannello lo mostra e la barra laterale lo conta.

**Exchange in scrittura sui clienti GDAP (21/12/2026)**: `Enable-Mailbox -Archive` su Luini dal portale falliva con
«Source server … doesn't have write permission to target DC … target forest isn't an account partition of source
forest», mentre i `Get-*` passavano. Causa: `Connect-ExchangeOnline -UserPrincipalName` usa l'UPN per instradare, e
l'UPN dell'account partner/di servizio porta la sessione sui server del tenant CSP; da lì Exchange legge in un'altra
foresta ma non scrive. Ora con l'accesso partner gli script ricevono `EXO_ORG` (dominio iniziale del cliente, se no
l'ID) e si collegano con `-DelegatedOrganization` (`ExoAccount` in `src/main/exchange.ts`, tutti e 5 gli script di
`pwsh/`); chi entra con un amministratore del cliente resta con l'UPN. Vale per portale e app Mac. **Da provare** sul
cliente reale dopo il deploy: di nuovo l'archivio su Luini.

**WinTech nel portale e assegnazione obbligatoria (21/12/2026)**: con GDAP WinTech si apre con l'account di servizio,
ma l'app «Gestione 365» in `wintechsrl.it` aveva l'assegnazione obbligatoria e un account che entra da GDAP non sta
nella directory, quindi non si può assegnare: AADSTS50105 a ogni «Collega». Deciso da Andrea: **assegnazione
obbligatoria tolta** (Entra › Applicazioni aziendali › Gestione 365 › Proprietà). Chi entra nel portale lo decide
l'elenco degli utenti ammessi (`ADMIN_USERS` + pagina Amministrazione); si perde solo il secondo controllo, e solo per
gli account di `wintechsrl.it`. Per rimetterla: stessa pagina, «Sì» (ma WinTech via GDAP smette di collegarsi).

**«Collega» fermo sul consenso (22/12/2026)**: tolta l'assegnazione obbligatoria, WinTech restava fermo: Microsoft dà il
token ma senza i permessi di lettura e Partner Center risponde «consenso già presente». L'app in `wintechsrl.it` c'è già
(serve al login del portale), con meno permessi, e Partner Center non li aggiunge: **serve il consenso di un
amministratore** in Entra o dal pulsante «Consenso amministratore». Corretto nel codice (**da pubblicare**):
- «già presente» con permessi mancanti si dice subito, senza 20 secondi di attesa né «riprova tra un minuto»;
- il consenso di WinTech via GDAP fa scegliere l'account; il pulsante sta anche nell'avviso della scheda; al ritorno da
  Microsoft si riapre la scheda del cliente con l'esito;
- WinTech via GDAP: Exchange si collega al tenant del cliente (`EXO_ORG`), prima finiva sul tenant partner;
- dopo un consenso «collegato» solo se l'account di servizio entra davvero; un consenso annullato non scollega chi era
  collegato; un token in cache di prima del consenso si rinnova da solo; «Collega» controlla anche il consenso Exchange;
- registro: «relazione GDAP collegata» solo a collegamento riuscito, se no «collegamento GDAP non riuscito» col motivo;
  AADSTS50105 spiegato (assegnazione obbligatoria) invece di «account di servizio da ricollegare».
Test del flusso in `server/handlers.spec.ts` (vitest, con `npm test` dalla radice). Da provare su Microsoft vero: la
scelta dell'account nella pagina di consenso (`prompt=select_account`, non documentato per `adminconsent`).

**Console sui clienti GDAP (22/12/2026, prove su Luini)**: sessione sul tenant del cliente e scrittura riuscita (attributo
su una condivisa senza traffico, poi ripristinato); letture provate anche su WinTech. Trovati e corretti:
- **memoria esaurita dopo una decina di comandi**: MSAL cerca il token col tenant di casa dell'account, non lo trovava e
  ne chiedeva uno nuovo a ogni comando; la Console si ricollegava ogni volta (~100 MB l'una). Ora i token si ricordano
  per cliente (`server/partner.ts`, `src/main/auth.ts`) e ci si ricollega solo negli ultimi 5 minuti di validità; se il
  rinnovo fallisce la sessione si chiude e il comando dopo ne apre una nuova;
- **segreti del portale leggibili dalla Console** (`$env:…`, anche in sola lettura): PowerShell ora riceve solo le
  variabili che gli servono (`childEnv`);
- «Policy di conservazione e tag» è una tabella sola (su finestre strette perdeva colonne); sbordo in Licenze corretto.

**PowerShell isolato e caselle più veloci (22/12/2026)**:
- nel container PowerShell gira con l'utente `exo` (uid 1001), non con quello del server: `startPwsh` in
  `src/main/exchange.ts` lo avvia e lo ferma con `doas`, che a `node` permette solo questo (`deploy/Dockerfile`; la prova
  è nel build, che si ferma se il passaggio non funziona). `/data` è 700, messa così dal server all'avvio. Sull'app Mac
  non cambia nulla (`runAs` vuoto). Limite che resta: le sessioni di clienti diversi girano tutte come `exo`, e il
  container vede la rete `web`;
- `mailboxes.ps1` legge le statistiche con `-ExchangeGuid` e `-DatabaseGuid`: ~0,15 s a casella invece di ~4 con
  `-Identity`, stessi numeri (misurato su WinTech, 43 caselle, prima 266 s). Se i GUID non rispondono torna a `-Identity`.
  Le licenze delle condivise si leggono in una chiamata sola.

**Exchange subito dopo «Collega» (22/12/2026, da pubblicare)**: su Reschigna, collegato 6 minuti dopo l'assegnazione dei
ruoli, le caselle davano `UnAuthorized` mentre Graph leggeva tutto; un'ora dopo funzionava. I ruoli GDAP arrivano a Exchange
più tardi che a Graph, e il token porta i ruoli di quando è emesso e si riusa per circa un'ora. Ora, se Exchange rifiuta
l'account, caselle, licenze/tenant e apertura della Console riprovano una volta con un token nuovo (`withFreshToken` in
`src/main/exchange.ts`, portale e app Mac); se rifiuta ancora ed è passato meno di un giorno dal consenso, il messaggio dice
che i ruoli si stanno attivando. Gli script che scrivono (casella condivisa nuova, utente che se ne va) non si ripetono.

**Clienti in blocco: «Da collegare» (22/12/2026, da provare)**. Circa 100 clienti da portare su GDAP
da un CSV «nome;dominio». L'accettazione resta a mano: la fa un Amministratore globale del cliente nelle pagine Microsoft,
con la 2FA, e non risulta un'API per farla al suo posto. Deciso con Andrea: niente script che inserisce le password, ma una
lista di lavoro condivisa, perché la 2FA degli `admin@…` è in parte sua, in parte dei colleghi, in parte da configurare.
- **Dove**: seconda scheda di «Accesso partner» (`/accesso-partner/da-collegare`), visibile finché resta qualcuno da
  collegare. `src/core/onboarding.ts` (lettura dell'elenco, doppi, omonimi, stati), `src/main/onboarding.ts` (comune ad app e
  portale), `views/Onboarding.tsx`, tabella `onboarding` (migrazione 8), gruppo `onboarding.*` dell'`Api`.
- **Importa elenco** (amministratori): trova il tenant di ogni dominio, unisce i doppi, esclude chi è già collegato, lascia
  da scegliere lo stesso nome su più tenant. Non crea richieste: si scelgono le righe e «Crea N richieste», ognuna
  accettabile solo dal suo tenant.
- **Ogni riga**: l'amministratore (`admin@dominio`, si corregge con la matita, come il nome) e il link d'invito da copiare (da aprire in una finestra anonima), chi ha la 2FA, una nota. Lo
  stato si legge dalle relazioni. Gli operatori lavorano sulla lista; assegnare a un altro utente è degli amministratori.
- 🛑 Password e codici non si salvano nel portale, nemmeno nelle note.
- Dopo: una password diversa per ogni tenant e un codice a tempo nel gestore di password aziendale. Gli `admin@…` si
  tengono: GDAP non dà Amministratore globale.
- **Prova**: 3 clienti scelti da Andrea (2FA sua, di un collega, da configurare) prima di creare le altre richieste.

**«Collega» al primo clic (22/12/2026)**. I ruoli si danno al gruppo quando si preme «Collega», non quando il cliente
accetta: il primo clic li assegnava e si fermava sempre, anche a distanza di ore. Ora `gdapPrepareLink` aspetta che Microsoft
li attivi (fino a due minuti) e `firstAccess` riprova l'accesso se è rifiutato perché sono appena attivi. App Mac e portale.

**Dopo una modifica non serve più «Aggiorna» (22/12/2026)**. Microsoft può metterci da pochi secondi a qualche minuto a
mostrare un utente, un ruolo o una licenza nuovi: la rilettura immediata a volte salvava il dato vecchio. Ora:
- la modifica riuscita si vede subito, sopra l'ultimo aggiornamento (`src/core/pending.ts`, in memoria nel server e
  nell'app; vale per tutti gli operatori), con l'etichetta «in conferma»;
- si rilegge in sottofondo dopo 5, 15, 30, 60… secondi (`changeDone` in `lib/tenant.ts`) finché la lettura la conferma. È la
  rilettura veloce, `tenant.sync(id, true)`: Exchange e DNS si riprendono dall'ultimo aggiornamento se ha meno di un'ora, quindi
  niente PowerShell. Dopo 10 minuti senza conferma: «Non risulta ancora», e i dati tornano quelli letti;
- le caselle si rileggono da sole 15 secondi dopo l'ultima modifica dalla Console (`syncMailboxesSoon`);
- un cliente appena collegato fa da solo la prima lettura (`firstRead`).
Niente aggiornamento a tempo, per scelta: ogni lettura completa apre PowerShell sulla VM condivisa con Wincare.

**Richieste mai accettate (22/12/2026)**. Una relazione in attesa non si può annullare né cancellare: scade da sola dopo 90
giorni (FAQ GDAP di Microsoft). `wintechadmin1`, che comprende Amministratore globale e non risulta creata dal portale, si
lascia scadere. La riga dice «Richiesta non ancora accettata» con le date, e il link non si propone quando la richiesta
comprende Amministratore globale (`inviteUrl` in `src/core/gdap.ts`).

**Amministratore globale su un cliente GDAP (22/12/2026, da provare su un tenant reale)**. Solo portale, per operatori e
amministratori (non sola lettura). GDAP non può assegnare quel ruolo, per scelta: «Aggiungi amministratore…» apre l'accesso
Microsoft nel tenant del cliente (`/accesso-cliente`), si entra con un suo Amministratore globale e la sua 2FA, e al ritorno
si crea un **account interno**. L'accesso vale se il tenant è quello, i permessi ci sono e il ruolo è attivo; resta solo
nella memoria del server, legato a chi l'ha aperto, al massimo 10 minuti, e si butta dopo la creazione, chiudendo la
finestra o uscendo. Il cliente resta collegato via GDAP. Nei registri chi l'ha fatto e con quale account, mai la password.
L'invito di un ospite sui clienti GDAP resta escluso; sul tenant WinTech senza GDAP creano solo gli amministratori.
L'app Mac spiega il limite e basta.

**Ancora da fare**
- **WinTech nel portale** (tenant aziendale `wintechsrl.it`, non è «WINTECH SRL (SAAS)» di Partner Center): mancava
  il consenso dell'app e Andrea non è Amministratore globale. Deciso il 18/12/2026: anche WinTech passa da GDAP, come
  gli altri. Con `gdapId` il portale lo apre con l'account di servizio (resta non removibile); la richiesta si fa dal
  menu ⋯ della scheda e il link lo accetta il collega che è Amministratore globale di `wintechsrl.it` (codice nel
  commit e40fa99, da mettere online con il deploy).
- **Consenso in blocco** via API di Partner Center (`applicationconsents`): non serve per ora, il consenso via GDAP
  è un clic per cliente ed è automatico in «Collega».
- Chiudere `wintechadmin` su notaioluini dopo `notaioluini-wintech`; togliere l'ospite su Steca (decide Andrea).
- Con GDAP l'account interno «supporto.it» e l'invito ospite diventano superflui per i clienti collegati.

### Evoluzione: portale web (gestione365.wintechsrl.it)
Richiesta aziendale (11/12/2026): portare l'app su un portale web protetto da login con 2FA.

**Decisioni (11/12/2026)**
- **Solo con GDAP**: il portale si fa quando saremo partner CSP con le relazioni GDAP attive. Accesso ai clienti
  solo tramite partner, **niente login per singolo cliente** sul portale (quindi niente credenziali dei clienti
  salvate sul server). Prerequisito: sezione «Prossimi sviluppi: accesso partner (GDAP)».
- **Login con gli account Microsoft di WinTech** (Entra ID, OIDC): la 2FA la fa Entra (Authenticator, accesso
  condizionale), nessuna password sul nostro server.
- **Gli accessi li decide Andrea**, uno per uno: app aziendale in Entra con *Assegnazione utenti obbligatoria*
  (entra solo chi è assegnato), più un elenco degli utenti ammessi nel portale come secondo controllo, gestito da
  una pagina riservata ad Andrea.
- **Filtro IP**: non subito, si aggiunge alla fine (Traefik, ufficio/VPN).
- **L'app Mac resta** in parallelo finché il portale non è completo; stessa base di codice.

**Dove gira**: la VM di GEONOTAI (VPS con Docker + Traefik + Let's Encrypt, app in `/srv/stack/<nome>`,
aggiornamento con `deploy.sh`; vedi README di GEONOTAI). Serve: container `gestione365` con le etichette Traefik,
record DNS `gestione365.wintechsrl.it` → la VM, env in `/srv/stack/env/gestione365.env`.
**Da verificare prima**: RAM e disco liberi sulla VM (`free -h`, `df -h`, `docker stats --no-stream`, sola
lettura). pwsh con il modulo Exchange occupa qualche centinaio di MB per sessione, Chromium per i PDF altrettanto.

**Cosa si riusa e cosa no**
- Si riusano `src/core` (logica, report, prezzi; quasi tutti i test) e l'interfaccia React: parla con
  l'interfaccia `Api`, nel browser basta un'implementazione che chiama il server via HTTP.
- Si riscrive il processo main di Electron (~42 handler IPC in `ipc.ts`) come API HTTP di un server Node:

  | App Mac | Portale |
  |---|---|
  | login in finestra Electron, token per cliente | login Microsoft con redirect (client confidenziale: URI di ritorno web + segreto o certificato); token del solo operatore, poi token per ogni cliente via GDAP |
  | cache MSAL nel Portachiavi (`safeStorage`) | cache cifrata nel database, chiave nell'env |
  | pwsh portatile macOS | pwsh Linux + ExchangeOnlineManagement nel container |
  | PDF con `printToPDF` | Chromium headless nel container |
  | portali in finestre con sessione separata per cliente | link GDAP al portale del cliente con l'account dell'operatore |
  | SQLite locale | SQLite sul server (`node:sqlite`), con backup |

- Multi-utente: nel registro dei comandi e delle modifiche va **chi** l'ha fatta; un aggiornamento per cliente
  alla volta (blocco), anche se due operatori lo lanciano insieme.
- Storico: si porta sul server copiando il database dell'app Mac (clienti abbinati per tenant ID).

**Sicurezza** (un server su internet che amministra ~100 tenant è un bersaglio): login solo Entra con 2FA ed
elenco degli utenti ammessi (l'assegnazione obbligatoria in Entra è stata tolta il 21/12/2026: bloccava GDAP su WinTech); nessuna credenziale dei clienti (solo GDAP); token cifrati; registro per utente;
backup; filtro IP alla fine; sessioni con scadenza breve e cookie httpOnly/secure.

**Tappe**
1. Server Node + login Microsoft con assegnazione obbligatoria e elenco utenti ammessi; container sulla VM.
   **Avviata l'11/12/2026** (Andrea ha chiesto di provare login e infrastruttura prima di GDAP): `server/`
   (Express 5 + MSAL, auth code con PKCE, solo tenant WinTech, cookie firmati 8 ore, elenco `ALLOWED_USERS`
   nell'env per ora), `deploy/` (Dockerfile, compose Traefik, `deploy.sh`), VM preparata. Usa **la stessa app
   Entra dell'app Mac** (multi-tenant, già approvata dai clienti: con GDAP servirà proprio lei) con in più la
   piattaforma Web, l'URI di ritorno `https://gestione365.wintechsrl.it/auth/callback` e un segreto client.
   L'elenco degli utenti ammessi gestito da una pagina del portale viene dopo.
   **Provata l'11/12/2026**: online su https://gestione365.wintechsrl.it (Let's Encrypt), login di Andrea con
   2FA riuscito, pagina di prova e uscita funzionanti.
   **Utenti ammessi (11/12/2026)**: amministratori fissi in `ADMIN_USERS` (nessuno può chiudersi fuori), operatori
   in SQLite (`/data/portale.db`) gestiti dagli amministratori (ora dalla finestra «Utenti ammessi», token anti-CSRF,
   ruolo riletto a ogni richiesta: chi viene tolto perde l'accesso subito) o con `node utenti.ts`. Registro degli
   accessi e delle modifiche. In Entra: assegnazione obbligatoria attiva, solo utenti singoli (niente P1) — **tolta il 21/12/2026**, vedi
   «WinTech nel portale e assegnazione obbligatoria».
   **Interfaccia (11/12/2026)**: il portale mostra **la stessa interfaccia React dell'app Mac** (build
   `vite.portal.config.ts`, `VITE_PORTAL=1`), con i dati di esempio finché non c'è GDAP (badge «Anteprima · dati di
   esempio»). Differenze solo dove il browser lo impone: niente spazio per i semafori della finestra, riquadro
   utente con «Utenti ammessi» ed «Esci» in fondo alla barra laterale, Impostazioni senza client ID e componenti
   del Mac, dimensione del testo = zoom CSS, tema e
   dimensione salvati nel browser. Gli script e i caratteri si servono solo a chi è entrato.
   **Accessi nell'interfaccia (11/12/2026)**: «Utenti ammessi» è una finestra dell'app (`views/PortalUsers.tsx`,
   API `/api/utenti` con token anti-CSRF nell'intestazione), non più una pagina a parte. Le pagine di accesso, uscita
   e accesso negato usano il foglio dell'app (`styles/login.css` importa tokens e app.css: stessa card, logo,
   pulsanti, temi), servito anche a chi non è entrato insieme ai caratteri; script e resto dell'interfaccia no.
   **Dimensione del testo nel browser**: zoom CSS sul `body` (non sulla radice: in Firefox l'app usciva dalla
   finestra), predefinito 1,2 e due gradini in più dell'app Mac (1,35 e 1,5), perché sui monitor esterni senza
   Retina il testo rende piccolo. Le pagine di accesso prendono la stessa dimensione (`server/public/theme.js`).
   Nel portale niente righe da monitor del tema scuro.
2. Clienti da Partner Center (GDAP) e letture Graph.
   **Letture avviate prima di GDAP (11/12/2026), sul tenant WinTech**: il server serve l'interfaccia `Api` dell'app
   (`server/handlers.ts` via `/api/rpc`, avanzamento con SSE su `/api/eventi`) riusando `src/core` e
   `db`/`graph`/`graph-tenant`/`dns`/`exchange` di `src/main`; il server ora si compila (`vite.server.config.ts`).
   Token: al login solo `User.Read`; Graph ed Exchange in silenzio dal refresh token con `.default` (i permessi già
   concessi nel tenant), cache MSAL per utente cifrata AES-256-GCM in `portale.db` (chiave derivata da
   `SESSION_SECRET`), cancellata all'uscita e quando l'utente viene tolto. Consenso amministratore da `/consenso`
   (solo amministratori del portale, endpoint `adminconsent`, ritorno su `/auth/callback`: niente da aggiungere in
   Entra). Clienti: solo WinTech, creato all'avvio; nuovo/rinomina/rimuovi nascosti. Con GDAP: elenco da Partner
   Center e `tenantId` del cliente nella richiesta del token, il resto è già pronto.
   ~~Non ancora nel portale: scritture sui tenant, PDF, Console Exchange.~~ Tutto portato entro il 18/12/2026: licenze e
   caselle (scritture), poi PDF, Console e amministratori globali (vedi «Nel portale tutto quello dell'app Mac» sotto).
   Attenzione: le letture usano i **ruoli dell'operatore nel tenant** (delegato): chi non è amministratore vede
   sezioni vuote o errori di permesso. Con GDAP i ruoli verranno dai gruppi di sicurezza della relazione.
   **Accesso ai clienti dal portale: account di servizio partner** (deciso il 18/12/2026).
   - **Login al portale invariato**: gli account `wintechsrl.it` del tenant aziendale, con la verifica in due passaggi e
     la lista degli utenti ammessi. Quegli account non possono usare GDAP, che vale solo per gli utenti del tenant CSP.
   - **L'account di servizio**: `gestione365@wintechonlineit.onmicrosoft.com`, nel tenant CSP. Creato il 18/12/2026,
     senza licenza e senza ruoli di amministratore, membro di `GDAP-Gestione365`. La password temporanea la conserva
     Andrea. Al primo accesso Microsoft chiede di cambiarla e di registrare l'MFA, su un dispositivo dell'azienda.
   - **Collegamento**: un amministratore del portale lo collega una volta, con login Microsoft. Il server conserva il
     token cifrato con una **chiave sua**, non derivata da `SESSION_SECRET`. Con quel token il server chiede, in
     silenzio, i token per ogni cliente (authority del tenant del cliente).
   - Ogni operazione sui clienti passa da quell'account. **Chi** ha fatto cosa lo dice solo il nostro registro (utente
     del portale): nei log Microsoft dei clienti compare l'account di servizio.
   - **Ricollegamento**: dopo circa 90 giorni senza uso, o se cambiano password o MFA, il portale lo segnala e un
     amministratore lo ricollega.
   - È lo schema che Microsoft chiama *Secure Application Model*. Il token dà i 10 ruoli su **tutti** i clienti GDAP:
     la VM, condivisa con Wincare, va trattata di conseguenza.
   - **Il portale è autonomo** (deciso da Andrea il 18/12/2026): fa da solo tutto il giro GDAP, senza l'app Mac, che
     è un'altra cosa. Per questo l'account di servizio ha il ruolo **Agente amministratore** in Partner Center (dato il
     18/12/2026; prima controllato che non ci fossero vecchi accessi DAP: nessuno, l'unico cliente da rivenditore,
     «WINTECH SRL (SAAS)», ha solo le relazioni GDAP `admin` e `Adminwintech`, chiusa). Il ruolo aggiunge la
     creazione di richieste (valgono solo se il cliente le accetta) e l'assegnazione dei ruoli al gruppo sulle
     relazioni esistenti: i 10 ruoli sui clienti l'account li aveva già.
   - **Logica comune**: `src/main/gdap-flow.ts` (abbinamento relazioni ↔ clienti, nuova richiesta, preparazione del
     collegamento con i ruoli al gruppo), usato tale e quale da `ipc.ts` e da `server/handlers.ts`. Cambia solo chi dà
     il token: l'account partner nell'app, l'account di servizio nel portale.
   - **In produzione dal 18/12/2026** (account di servizio collegato, consenso partner dato, Steca collegata dal
     portale): `server/partner.ts` (cache MSAL dell'account di servizio
     nella tabella `account_servizio`, cifrata con una chiave derivata da `PARTNER_KEY`); rotte, tutte solo per gli
     amministratori del portale e con ritorno su `/auth/callback` (la sessione del portale non cambia):
     - `/partner/collega`: login Microsoft con l'account di servizio (MFA sul dispositivo aziendale).
     - `/partner/consenso`: il permesso per le relazioni (`DelegatedAdminRelationship.ReadWrite.All`) nel tenant CSP,
       con l'endpoint v2 `adminconsent` e lo scope esplicito. Lo accetta una volta un Amministratore globale del
       tenant CSP (Andrea); vale per tutto il tenant, quindi per l'account di servizio.
     - `/consenso?cliente=<id>`: il consenso dell'app nel tenant di un cliente GDAP. Si entra con un account del
       tenant CSP che sta in `GDAP-Gestione365` (l'account partner di Andrea, o l'account di servizio): ha
       Amministratore applicazioni cloud via GDAP. Una volta per cliente.
     - In `handlers.ts` ogni cliente diverso da WinTech usa i token dell'account di servizio, anche per PowerShell
       Exchange. Un amministratore del portale crea le richieste, collega le relazioni accettate (ruoli al gruppo
       compresi), aggiunge clienti a mano con il tenant, li rinomina e li rimuove; ogni scrittura va nel registro del
       portale e nella console del cliente.
   - **Consenso senza finestre: in prova** (deciso da Andrea il 18/12/2026). In «Collega» (e *Accedi di nuovo*) di un
     cliente GDAP, se manca il consenso dell'app il portale prova l'API di Partner Center
     `POST /v1/customers/{tenant}/applicationconsents` con i permessi della registrazione
     (`src/main/partner-center.ts`, un test controlla che siano gli stessi di `docs/registrazione-app-entra.md`). Se
     Microsoft rifiuta, resta il consenso dalla pagina Microsoft e il motivo va nel registro. La documentazione letta
     non dice quali ruoli GDAP servano né cosa succede se l'app c'è già: lo dirà la prova, su un cliente vero senza
     consenso scelto da Andrea. Il permesso `user_impersonation` di Partner Center sta nel *Consenso partner*.
   - **Ruoli e pagina Amministrazione** (flusso di Andrea, 18/12/2026). L'amministratore del portale
     (`acorsi@wintechsrl.it`, dal file di configurazione) ha la pagina **Amministrazione** (voce nella barra laterale
     e scudo in basso; era una finestra, diventata pagina il 18/12 perché cresciuta troppo): *Utenti e ruoli* (tabella
     con filtro per ruolo e ricerca), *Account partner* (account di servizio: collega, consenso partner, scollega;
     accanto i membri del gruppo GDAP), *Registro* (tabella con periodo, utente e ricerca; 200 voci alla volta,
     «Carica voci più vecchie» via `GET /api/registro?da=N`). Gli utenti, lui compreso, aggiungono e collegano
     clienti e fanno il resto secondo il ruolo:

     | Ruolo | Cosa può fare |
     |---|---|
     | sola lettura | vede tutto e lancia gli aggiornamenti |
     | operatore | in più aggiunge e collega clienti (GDAP, anche nuove richieste), dà i consensi, accetta segnalazioni, cambia soglie e prezzi, rinomina |
     | amministratore | in più il pannello amministrativo, rimuove clienti |

     Il controllo è sul server, in un punto solo (`RPC_NEEDS` in `server/access.ts`, più le rotte); l'interfaccia
     nasconde soltanto i bottoni (`useCan` in `lib/portal.ts`). Ruolo nel database (`operatori.ruolo`, chi c'era
     resta operatore); un valore sconosciuto vale sola lettura. Gli amministratori del file restano fissi. Le
     scritture sui tenant, quando arriveranno nel portale, avranno probabilmente un ruolo loro.
   - **Online**: `PARTNER_TENANT_ID` e `PARTNER_KEY` (64 caratteri, generata sulla VM, mai stampata) aggiunte in
     `/srv/stack/env/gestione365.env` il 18/12/2026, copia `gestione365.env.bak-2026-12-18`. Attive dal deploy del
     18/12; account di servizio collegato e consenso partner dato dal pannello amministrativo lo stesso giorno.
3. Exchange e Console con pwsh nel container.
   **Exchange provato sulla VM (11/12/2026)**: PowerShell 7.7.1 per Alpine (musl) + ExchangeOnlineManagement 3.11.1
   in un container usa e getta con 512 MB: il modulo si carica in 0,4 s, `Connect-ExchangeOnline` con token finto
   arriva a Exchange («UnAuthorized»), ~145 MB a processo. Ora nel Dockerfile (+244 MB all'immagine), limite del
   container a 1 GB, al massimo due PowerShell insieme. Caselle e parte Exchange del tenant usano `mailboxes.ps1` e
   `tenant.ps1` come l'app Mac. Manca la prova con un token vero (serve il consenso nel tenant WinTech). La Console
   viene dopo.
4. PDF e scritture (amministratori, licenze), registro per utente.
5. Filtro IP, backup automatici, rifinitura.
   **Backup (11/12/2026)**: `server/backup.ts` copia `portale.db` e `gestione365.db` con `VACUUM INTO` in
   `/data/backup/AAAA-MM-GG/` e tiene 14 giorni; timer systemd `gestione365-backup` alle 03:15 (`deploy/`).
   Restano sulla VM: una copia fuori dalla VM è ancora da fare.

### Nel portale tutto quello dell'app Mac (18/12/2026, richiesta di Andrea: «porta tutto nel portale web»)
- **PDF dei report** (caselle, licenze, sicurezza e configurazione): lo stesso HTML di `src/core`, stampato da
  **Chromium headless nel container** (`server/pdf.ts`, `puppeteer-core`; Chromium e `font-dejavu` da apk nel
  Dockerfile, i font dell'app copiati in `/app/fonts` e messi nella pagina come data URL). Un PDF alla volta, un
  browser per PDF chiuso subito dopo, ogni richiesta di rete della pagina bloccata. Il server manda il PDF in base64,
  il browser lo scarica col suo nome. Font, margini e piè di pagina sono in comune con l'app (`src/main/pdf-common.ts`).
  Provato in locale con i dati finti: due report in 3,5 s, tutti i font incorporati.
- **Console Exchange**: `src/main/console.ts` riusato tale e quale (`ConsoleSession`). Una sessione per cliente e per
  account (l'account di servizio per i clienti GDAP: la condividono gli operatori), la modalità modifica è di ciascun
  utente. Al massimo **2 sessioni** aperte (~150 MB l'una): per aprirne una terza si chiude quella ferma da più tempo;
  chiusura dopo 10 minuti senza comandi. Nel registro del cliente ogni comando con chi l'ha lanciato, in quello del
  portale le modifiche. Ruoli: comandi agli operatori, stato e registro a tutti.
- **Amministratori globali** (invito ospite, account interno): portati nel server, solo per gli amministratori del
  portale. **Con GDAP non si può** (i 10 ruoli non comprendono Amministratore ruoli con privilegi, scelta voluta): il
  server rifiuta prima di scrivere e l'interfaccia, nel portale e nell'app Mac, al posto del bottone lo spiega
  (`GDAP_NO_GLOBAL_ADMIN` in `src/core/gdap.ts`). Resta utile solo per un cliente collegato senza GDAP.
- **Memoria del container** (1 GB): fino a 2 PowerShell per gli aggiornamenti, 2 Console, 1 Chromium. Da misurare in
  uso reale; se stretto, alzare `mem_limit` in `deploy/docker-compose.yml` (sulla VM il 18/12 erano liberi ~5,9 GB).

### Portale e interfaccia più comodi (22/12/2026, dopo un giro su codice e portale; richiesta di Andrea)
Vale per l'app Mac e per il portale (l'interfaccia è una), salvo dove è scritto. Nel portale dal deploy del 22/12/2026;
nell'app Mac con la prossima release.
- **Indirizzi veri** (solo portale): `/clienti/<id>/<scheda>`, `/accesso-partner`, `/amministrazione` (`lib/route.ts`; gli
  stessi in `server/paths.ts`, da tenere allineati: c'è un test). F5, Indietro e i link a un collega funzionano; chi
  non è entrato, dopo l'accesso torna alla pagina chiesta (solo indirizzi dell'elenco, mai verso altri siti).
- **Un solo «Aggiorna» per cliente**, nell'intestazione: caselle, licenze e tenant insieme (`components/ClientSync.tsx`).
  «Verifica connessione» è nel menu ⋯. Nella Console resta «Aggiorna caselle».
- **«Da guardare»** conta anche licenze e tenant, come il semaforo, e una casella si apre direttamente nel dettaglio.
  I filtri restano cambiando scheda (`lib/view-state.ts`, finché la pagina è aperta).
- **Registro**: riquadri come filtri, colonne ordinabili. **Tenant**: si parte da «Da sistemare e migliorare».
- **Più operatori insieme** (portale): il server annuncia su `/api/eventi` aggiornamenti in corso (con chi li ha
  lanciati), dati cambiati e Console chiuse; l'interfaccia rilegge da sola (`lib/remote.ts`).
- **Spazio reale, non media query**: con la dimensione del testo il portale ha meno spazio di quanto dica la finestra.
  Le soglie stanno in `lib/room.ts` (classi `r-mid`, `r-tight`, `r-nav`, `r-phone` sull'`<html>`, `useRoom()` per le colonne).
  Le tabelle tolgono colonne invece di finire tagliate; sul telefono la barra laterale è a scomparsa e il testo parte da 1.
- **Sola lettura**: non vede più i comandi che il server rifiuterebbe (soglie, accettazioni, «Sistema», accessi, prezzi).
- **Server**: file con impronta tenuti dal browser 30 giorni e compressi (script da 473 a 126 KB), pagine e dati sempre
  `no-store`. Allo spegnimento finisce le richieste in corso, annulla gli aggiornamenti e rifiuta le nuove
  (`shutdown` in `server/index.ts`, fino a 75 s; `stop_grace_period: 90s` nel compose).
- Tastiera: fuoco dentro finestre e dettaglio (`lib/focus.ts`), Ctrl+K oltre a ⌘K. Testi mai sotto 11 px. Nastro in alto
  solo con chi ha bisogno di qualcosa, fermo se ci sta.

**Aggiornamento notturno: per ora no** (Andrea, 22/12/2026: a regime più di 100 clienti, meglio a mano sui singoli).
Misure dal registro: caselle 15 s di mediana (8–266 s), licenze e tenant 9 s (7–34 s), ~150 MB a PowerShell. Se un domani
servisse, la forma prudente è a rotazione: spento di base, un cliente alla volta, di notte, solo chi ha dati più vecchi di
una settimana e al massimo 25 per notte (stima ~10 minuti, 100 clienti in 4 notti), fermo se un operatore sta lavorando.

### Più avanti (non in v1)
- aggiornamento automatico notturno: vedi la valutazione qui sopra
- `RestProvider` per Exchange, se PowerShell risulta troppo lento
- altri controlli: regole di posta in arrivo con inoltro esterno, dispositivi Intune, utenti a rischio,
  condivisioni esterne di OneDrive/SharePoint
- versione condivisa per un team: diventata «Evoluzione: portale web» qui sopra
- altre modifiche via Graph dall'app (utenti: blocco, reset password, alias); licenze e amministratori già fatti
  dopo la 1.1

---

## Pilotare l'app da fuori (prove dell'agente)

Per provare l'app vera, con i clienti, i token e il database reali, l'agente la avvia con la porta di debug di
Chromium e la guida con `agent-browser` via CDP. Serve per le prove su tenant reali: per l'interfaccia con dati
finti basta l'anteprima nel browser (`out/renderer` servito su `http://127.0.0.1:5199`, con il mock di `lib/api.ts`).

1. **L'app di Andrea deve essere chiusa**: la copia avviata così usa lo stesso database e gli stessi token
   (`~/Library/Application Support/Gestione 365/`). La finestra compare sullo schermo: durante la prova non va toccata.
2. Avvio (in background), dalla cartella del progetto:
   ```bash
   npx electron-vite build && npx electron --remote-debugging-port=9333 .
   ```
   Pronta quando `curl -s http://127.0.0.1:9333/json/list` elenca la pagina «Gestione 365».
3. Comandi: sempre la stessa sessione di agent-browser collegata alla porta. In zsh una variabile con gli argomenti
   non si divide in parole, quindi serve una funzione:
   ```bash
   B(){ agent-browser --session g365app --cdp 9333 "$@"; }
   B find text "Zogheri" click
   B eval "[...document.querySelectorAll('[role=tab]')].find(t=>t.innerText.toUpperCase().includes('CONSOLE')).click();1"
   B fill ".con__input textarea" "Get-EXOMailbox -ResultSize 10"; B press Enter
   ```
   I tab si cliccano con `eval` (il click per nome non li trova). Per sapere quando un comando della Console è finito
   si guarda `.con__state` («in esecuzione» o «connessione…» = ancora in corso); l'output sono i figli di
   `.con__screen` aggiunti dopo l'invio. Il dialogo di conferma è `.modal`, il pulsante «Esegui su <cliente>».
   Si misura con `eval`: niente screenshot nel contesto.
4. **Modifiche su un tenant reale** (solo se Andrea lo chiede):
   - scegliere la casella meno esposta: quella dell'admin se esiste, altrimenti la meno trafficata (traccia messaggi
     degli ultimi 10 giorni);
   - salvare prima la configurazione in una variabile della sessione (`$g365orig = Get-…`): le variabili restano
     tra un comando e l'altro e servono per rimetterla identica;
   - tenere la modifica attiva il meno possibile, rileggere con un `Get-…`, ripristinare e controllare il registro;
   - per la risposta automatica: verificare con `Get-MessageTraceV2` (ora in UTC) che nessuna risposta sia partita.
5. Fine: rimettere «Sola lettura», `agent-browser --session g365app close`, poi chiudere i processi avviati. Il
   `kill` del solo Electron non basta: va chiuso anche `npm exec electron …` che lo ha lanciato
   (`pgrep -f remote-debugging-port=9333` li elenca tutti). Un `kill` normale apre la conferma d'uscita dell'app
   (la stessa di ⌘Q): serve `kill -9`, comprese le sessioni `pwsh` della Console.
6. **App impacchettata**: dopo `npm run dist`, stesso metodo con
   `"dist/mac-arm64/Gestione 365.app/Contents/MacOS/Gestione 365" --remote-debugging-port=9334`.

---

## Rischi

| Rischio | Mitigazione |
|---|---|
| `-AccessToken` non accetta il token della nostra app | verificato nello spike; ripiego: login gestito dal modulo |
| Conditional Access di un cliente blocca il login da browser integrato | ripiego: login nel browser di sistema con redirect su loopback (lo supporta MSAL Node) |
| il report Graph di utilizzo ha 1–2 giorni di ritardo | i dati "veri" delle caselle arrivano da Exchange; Graph serve per l'ultima attività |
| firma e notarizzazione dell'app con .NET dentro | 1.0: firma ad-hoc, gira sul Mac che la costruisce (PowerShell rifirmato funziona); certificato Developer ID e notarizzazione solo se l'app va distribuita |
| token admin di molti clienti sul Mac | Portachiavi, solo permessi di lettura, rimozione del cliente = cancellazione di token e partizione |
| un login finisce sul tenant sbagliato e mescola lo storico di due clienti | il login di un cliente collegato passa dall'endpoint del suo tenant; il tenant del risultato viene comunque verificato, e un tenant non può essere collegato a due clienti |
| manca un permesso su un cliente collegato prima che venisse aggiunto | il dato è «non letto» con il motivo; basta «Ripeti consenso admin» su quel cliente |
