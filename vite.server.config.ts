// Build del server del portale (server/index.ts → server/dist/index.js): un solo file con dentro src/core e i moduli
// di src/main che il server riusa (database, Graph, DNS, PowerShell Exchange). Express, MSAL e puppeteer-core restano fuori:
// vengono da server/node_modules. Dalla radice: npx vite build -c vite.server.config.ts
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core') } },
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  publicDir: false,
  build: {
    ssr: resolve('server/index.ts'),
    outDir: resolve('server/dist'),
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: {
      external: [/^node:/, 'express', '@azure/msal-node', 'puppeteer-core'],
      output: { format: 'es', entryFileNames: 'index.js' },
    },
  },
});
