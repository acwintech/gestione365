# Portale web di Gestione 365. Contesto di build: la radice del repo (vedi deploy/docker-compose.yml).

# 1) Interfaccia e server compilati. L'interfaccia è la stessa dell'app Mac (src/renderer); il server riusa
#    src/core e alcuni moduli di src/main (database, Graph, DNS, PowerShell Exchange), quindi va compilato.
#    Le dipendenze di Electron si installano senza script: il binario di Electron non serve.
FROM node:26-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json vite.portal.config.ts vite.server.config.ts ./
COPY src ./src
COPY server ./server
RUN npx vite build -c vite.portal.config.ts && npx vite build -c vite.server.config.ts

# 2) PowerShell per Linux (Alpine) e il modulo Exchange: le stesse versioni di scripts/fetch-pwsh.sh (app Mac).
#    Provati sulla VM l'11/12/2026: ~145 MB di memoria a processo, +244 MB all'immagine.
FROM node:26-alpine AS pwsh
ARG PWSH_VERSION=7.7.1
ARG EXO_VERSION=3.11.1
RUN apk add --no-cache icu-libs krb5-libs libgcc libintl libssl3 libstdc++ tzdata userspace-rcu zlib curl \
 && mkdir -p /opt/pwsh /opt/modules \
 && curl -fsSL "https://github.com/PowerShell/PowerShell/releases/download/v${PWSH_VERSION}/powershell-${PWSH_VERSION}-linux-musl-x64.tar.gz" | tar -xz -C /opt/pwsh \
 && chmod +x /opt/pwsh/pwsh \
 && POWERSHELL_TELEMETRY_OPTOUT=1 /opt/pwsh/pwsh -NoLogo -NoProfile -NonInteractive -Command \
    "Save-PSResource -Name ExchangeOnlineManagement -Version '${EXO_VERSION}' -Path /opt/modules -Repository PSGallery -TrustRepository"

# 3) Il portale. Chromium stampa i PDF dei report (server/pdf.ts, uno alla volta, chiuso dopo ogni PDF);
#    font-dejavu solo come ripiego per i caratteri che i font dell'app non hanno.
FROM node:26-alpine
RUN apk add --no-cache icu-libs krb5-libs libgcc libintl libssl3 libstdc++ tzdata userspace-rcu zlib chromium font-dejavu
COPY --from=pwsh /opt/pwsh /opt/pwsh
COPY --from=pwsh /opt/modules /opt/modules
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# i comandi da riga di comando (utenti.ts, backup.ts) girano senza build: solo file del server
COPY server/*.ts ./
COPY server/public ./public
COPY pwsh/*.ps1 ./pwsh/
COPY --from=build /src/server/dist ./dist
COPY --from=build /src/out/portal ./web
# i font dell'app per i PDF (gli stessi di src/main/pdf-common.ts)
COPY --from=build /src/node_modules/@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-opsz-normal.woff2 \
     /src/node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2 \
     /src/node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2 \
     /src/node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2 \
     /src/node_modules/@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2 ./fonts/
ENV NODE_ENV=production PORT=3000 POWERSHELL_TELEMETRY_OPTOUT=1 POWERSHELL_UPDATECHECK=Off CHROMIUM_PATH=/usr/bin/chromium
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "dist/index.js"]
