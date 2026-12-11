# Portale web di Gestione 365. Contesto di build: la radice del repo (vedi deploy/docker-compose.yml).

# 1) L'interfaccia: la stessa dell'app Mac (src/renderer), compilata per il browser.
#    Le dipendenze di Electron si installano senza script: il binario di Electron non serve.
FROM node:26-alpine AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json vite.portal.config.ts ./
COPY src/renderer ./src/renderer
COPY src/shared ./src/shared
COPY src/core ./src/core
RUN npx vite build -c vite.portal.config.ts

# 2) Il server.
FROM node:26-alpine
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server/*.ts ./
COPY server/public ./public
COPY --from=web /src/out/portal ./web
ENV NODE_ENV=production PORT=3000
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "index.ts"]
