# CLAUDE.md

App desktop per macOS (Electron + TypeScript + React) con cui Andrea gestisce i tenant Microsoft 365 dei
clienti WinTech: caselle, licenze e costi, controlli del tenant, storico, report PDF, Console Exchange,
amministratori. Tutto in **italiano**: interfaccia, documenti, messaggi di commit.

- **[PIANO.md](PIANO.md) è la fonte di verità** su decisioni, stato delle fasi, release, prossimi sviluppi
  (GDAP, portale web) e rischi. Leggi la sezione che riguarda il lavoro prima di cominciare, e aggiornala
  quando una decisione cambia o una tappa si chiude.
- [docs/registrazione-app-entra.md](docs/registrazione-app-entra.md): l'app registrata in Entra e i suoi
  permessi.
- **VM, deploy e portale web**: in `CLAUDE.local.md` (non versionato, sotto).

---

## Comandi

```bash
npm run dev          # app in sviluppo
npm run typecheck    # tsc su tutto il progetto
npm test             # vitest (src/core e src/main, *.test.ts; server/*.spec.ts)
npm run build        # electron-vite build → out/
npm run dist         # build + electron-builder → dist/Gestione 365-<versione>-arm64.dmg (pesante: solo per le release)
npm run fetch-pwsh   # scarica PowerShell portatile e il modulo Exchange in resources/ (non versionati)
npm run fetch-sku-names  # rigenera src/core/sku-names.ts dal CSV Microsoft
npm run sample-pdf   # PDF di esempio con i dati finti
```

**Anteprima nel browser** con i dati finti (mock di `src/renderer/src/lib/api.ts`), per l'interfaccia:
```bash
npx electron-vite build && python3 -m http.server 5199 --bind 127.0.0.1 -d out/renderer
# → http://127.0.0.1:5199  — il server lo chiude chi l'ha avviato, a fine lavoro
```
L'app vera, con clienti e token reali, si pilota via CDP: procedura in PIANO.md, «Pilotare l'app da fuori».

**Portale web** (`server/`, pacchetto separato):
```bash
cd server && npm install
npm run typecheck && npm test    # tsc (con src/core e i moduli di src/main che usa) + node --test
cp .env.example .env && npm run dev   # build del server + avvio, http://localhost:3365 (serve un URI di ritorno localhost nell'app Entra)
npx vite build -c vite.portal.config.ts   # dalla radice: interfaccia del portale in out/portal (WEB_DIR=../out/portal)
npx vite build -c vite.server.config.ts   # dalla radice: server in server/dist/index.js (lo fa anche npm run dev)
```
🛑 **L'interfaccia è una sola.** Il portale non ha una grafica sua: ogni modifica a `src/renderer` vale per l'app Mac
e per il portale. Una differenza del portale si scrive con `isPortal` (`lib/portal.ts`), mai copiando un componente.
Attenzione ai nomi di classe: `.portal` è già delle schede Portali (per questo la pagina usa `.web-portal`).
🛑 **Niente media query di larghezza**: nel portale il testo ingrandito (zoom CSS) riduce lo spazio e le media query non lo
vedono. Le soglie stanno in `lib/room.ts` (classi `r-*` sull'`<html>`, `useRoom()` per scegliere le colonne).
Una pagina o scheda nuova ha il suo indirizzo in `lib/route.ts` **e** in `server/paths.ts`.
🛑 **Dopo una modifica all'interfaccia si aprono le schede nel browser**: un hook dopo un `return` lascia la pagina vuota e né
`tsc` né i test se ne accorgono.

---

## Architettura

| Cartella | Cosa | Regola |
|---|---|---|
| `src/core/` | valutazione di caselle, licenze, tenant, admin, prezzi, report HTML, dati di esempio (`sample.ts`) | **TypeScript puro, niente Electron né Node specifico**: è la parte che il portale web riuserà tale e quale. Testata |
| `src/main/` | Electron: `auth.ts` (MSAL, partizione per cliente, cache nel Portachiavi), `graph*.ts` (Graph; scritture in `graph-admin.ts`), `exchange.ts` + `pwsh/` (PowerShell), `console.ts`, `db.ts` (`node:sqlite`), `dns.ts`, `pdf.ts`, `portals.ts`, `ipc.ts` | |
| `src/shared/types.ts` | l'interfaccia `Api` tra renderer e main | |
| `src/preload/` | espone `Api` al renderer | |
| `src/renderer/` | React 19: `views/`, `lib/store.ts`, `lib/api.ts`, `styles/app.css` | |
| `server/` | **portale web** (Express 5 + MSAL, Node 26): login Microsoft, token degli utenti cifrati (`tokens.ts`), l'interfaccia `Api` dell'app servita via `/api/rpc` (`handlers.ts`, che riusa `src/core` e `db`/`graph*`/`dns`/`exchange` di `src/main`), pagine di accesso (`pages.ts`), utenti ammessi e registro in SQLite, backup (`backup.ts`) | pacchetto a sé (`server/package.json`). `index.ts` si compila (`vite.server.config.ts`); i file che non importano da `src/` girano anche crudi (CLI `utenti.ts`, `backup.ts`, test con `node --test`). Niente proprietà nei parametri del costruttore: il type stripping di Node non le accetta |
| `vite.portal.config.ts` | build di **`src/renderer` per il portale** (`VITE_PORTAL=1` → `out/portal`): la stessa interfaccia dell'app Mac | le differenze del portale stanno solo in `lib/portal.ts`, `lib/portal-api.ts` (l'`Api` che chiama il server), `components/PortalUser.tsx`, `views/PortalUsers.tsx`, `isPortal` e gli stili `.web-portal`/`.pu-*`. Secondo ingresso `styles/login.css` (pagine di accesso del server, servito anche a chi non è entrato) |
| `deploy/` | Dockerfile, compose con le etichette Traefik, `deploy.sh` del portale | si usa sulla VM, vedi `CLAUDE.local.md` |

🛑 **Una funzione nuova del main tocca cinque posti**: handler in `ipc.ts`, firma in `shared/types.ts`,
`preload/index.ts`, il **mock** in `renderer/src/lib/api.ts` e il **portale** (`server/handlers.ts` +
`renderer/src/lib/portal-api.ts`, anche solo con l'errore «arriva in una tappa successiva»). Senza il mock l'anteprima
nel browser si rompe; senza il portale `portal-api.ts` non compila.
🛑 **Un modulo di `src/main` che il server riusa** (`db`, `graph`, `graph-tenant`, `dns`, `exchange`) non deve importare
Electron.

---

## Regole

- 🛑 **I tenant sono di clienti veri.** Di default si legge e basta. Una modifica su un tenant reale si fa
  **solo se Andrea lo chiede**, sul cliente che indica, con la procedura di PIANO.md («Modifiche su un tenant reale»).
- **Ogni scrittura** (Graph o Exchange) passa da: controllo dei permessi nel token (`missingScopes` in
  `src/core/admins.ts`, con un token nuovo se mancano) → conferma nell'interfaccia → registro
  (`store.logCommand` / `finishCommand`). Password e segreti **mai** nel registro né nei log.
- **Un permesso Graph nuovo**: va in `docs/registrazione-app-entra.md` e in `WRITE_SCOPES`, e ad Andrea va
  detto di aggiungerlo all'app in Entra e di fare «Ripeti consenso admin» sui clienti.
- **Prezzi** (`src/core/list-prices.ts`): solo listino Microsoft Italia letto su fonte ufficiale o fornito da
  Andrea, mai stime o prezzi da rivenditori. Meglio un campo vuoto che un prezzo sbagliato. I test «senza
  prezzi» usano `sampleUnlistedTenantSnapshot`, così non dipendono dal listino.
- **Privacy**: nomi dei clienti, domini, UPN ed email non vanno a servizi esterni (ricerche web, API di terzi).
- **Nulla da installare nel sistema**: PowerShell sta in `resources/` (via `fetch-pwsh`), non sul Mac.
- **Interfaccia**: colori freddi, moderna, stile terminale di trading con accenti neon; niente palette calde
  né serif. Tema chiaro e scuro. Le misure si prendono con `agent-browser eval`, lo sguardo lo dà `verifica-visiva`.
- **Release**: versione in `package.json`, sezione «Release x.y ✅» in PIANO.md, `npm run dist`, commit
  «Release x.y: …». Commit e push solo su richiesta.
- **Git**: repo privato `acwintech/gestione365`, remote `git@github-acwintech:acwintech/gestione365.git`
  (alias SSH con la chiave di acwintech). Autore dei commit: `acwintech`, impostato nella config locale del
  repo. 🛑 **L'account gaudioott non deve comparire in questo progetto**: né come autore, né per push o `gh`.

---

## Agenti

I tre agenti trasversali (`build-check`, `cerca-nei-docs`, `verifica-visiva`) sono **globali**
(`~/.claude/agents/` → `_shared/agents/`): invocabili qui senza symlink locali. Non ereditano il contesto,
quindi il comando va scritto nel prompt.

- **`build-check`** → dalla cartella del progetto: `npm run typecheck && npm test && npm run build`.
  `npm run dist` solo se richiesto: dura minuti e produce un .dmg da ~200 MB.
- **`cerca-nei-docs`** → PIANO.md (lungo, è il diario del progetto) e `docs/`.
- **`verifica-visiva`** → l'anteprima su `http://127.0.0.1:5199` (comando sopra): dati finti, nessun login.
  **Il portale va provato anche in Firefox** (Andrea lo usa lì): `node ~/Sviluppo/_shared/scripts/firefox.mjs`
  (`start`, `open`, `cookie`, `eval`, `screenshot`, `stop`), il Firefox installato pilotato via BiDi. agent-browser è solo Chrome.
  Il tema si cambia dalle Impostazioni dell'app. Non usarlo sull'app vera con i tenant reali.
