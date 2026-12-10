# Gestione 365

App desktop per Mac che tiene collegati i tenant Microsoft 365 dei clienti e ne mostra caselle,
archiviazione, licenze e configurazione. Piano e fasi in [PIANO.md](PIANO.md).

## Installazione (app per tutti i giorni)

```bash
npm install && npm run fetch-pwsh    # solo la prima volta
npm run dist                         # → dist/Gestione 365-<versione>-arm64.dmg (~220 MB, app ~550 MB)
```

Apri il `.dmg` e trascina **Gestione 365** in Applicazioni. Nuova versione: stessa cosa, sostituendo l'app.

- L'app usa la stessa cartella dati della versione di sviluppo (`~/Library/Application Support/Gestione 365/`):
  clienti, token e storico restano. Le due non vanno tenute aperte insieme.
- Al primo avvio macOS chiede se «Gestione 365» può usare la voce del Portachiavi «Gestione 365 Safe Storage»
  (la chiave dei token): **Consenti sempre**. Lo richiede di nuovo dopo ogni nuova build, perché la firma cambia.
- Firma **ad-hoc**, senza notarizzazione Apple: va bene sul Mac che costruisce l'app. Copiata su un altro Mac,
  macOS la blocca finché non la si apre da Impostazioni › Privacy e sicurezza.
- PowerShell, il modulo Exchange, gli script e i font dei PDF stanno in `Contents/Resources/` (fuori da
  `app.asar`): i percorsi sono in `src/main/paths.ts`, l'elenco in `electron-builder.yml`.

## Sviluppo

```bash
npm install            # dipendenze, tutte locali al progetto
npm run fetch-pwsh     # PowerShell portatile + modulo Exchange in resources/ (una volta, ~257 MB)
npm run dev            # app in sviluppo, con ricarica automatica dell'interfaccia
```

Altri comandi:

| Comando | Cosa fa |
|---|---|
| `npm run build` | build di produzione in `out/` |
| `npm run dist` | app impacchettata e `.dmg` in `dist/` (electron-builder) |
| `npm start` | avvia la build di produzione |
| `npm run typecheck` | controllo TypeScript |
| `npm test` | test delle regole, degli export, del client Graph e del DNS (vitest) |
| `npm run fetch-sku-names` | aggiorna i nomi leggibili degli abbonamenti dall'elenco ufficiale Microsoft |
| `npm run sample-pdf` | genera `report-esempio.pdf` dal tenant di esempio (per lavorare sulla grafica) |
| `npm run report -- -ClientName "Cliente"` | report caselle legacy con PowerShell portatile |

Al primo avvio l'app chiede il **client ID** dell'app registrata in Entra
([docs/registrazione-app-entra.md](docs/registrazione-app-entra.md)). In sviluppo lo prende da solo
da `spike/config.json`, se c'è.

**Anteprima dell'interfaccia nel browser**: dopo `npm run build`, servi `out/renderer/` con un server
http qualsiasi. Fuori da Electron l'app usa clienti di esempio (`src/renderer/src/lib/api.ts`).

## Dove stanno i dati

`~/Library/Application Support/Gestione 365/`:
- `gestione365.db`: clienti con le loro soglie, impostazioni, snapshot degli aggiornamenti, storico delle caselle,
  segnalazioni accettate con nota, listino prezzi delle licenze e registro dei comandi della console (SQLite);
- `token-cache.bin`: token, cifrati col Portachiavi;
- `Partitions/`: sessioni dei portali, una per cliente.

## Struttura

```
src/main/       processo principale: database, login (MSAL), Graph, Exchange (PowerShell), DNS, portali, IPC
src/preload/    ponte sicuro verso l'interfaccia (CommonJS: la sandbox non carica preload ESM)
src/shared/     tipi condivisi (contratto IPC)
src/core/       regole, export CSV e HTML del report PDF: TypeScript puro, testato
pwsh/           script PowerShell lanciati dall'app (dati grezzi in JSON; console.ps1 è la sessione della Console)
src/renderer/   interfaccia React
legacy/         lo script PowerShell originale
spike/          prove della Fase 0, da buttare
```
