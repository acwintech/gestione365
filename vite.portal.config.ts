// Build dell'interfaccia per il portale web: la stessa di src/renderer, con VITE_PORTAL=1.
// npx vite build -c vite.portal.config.ts  →  out/portal (servita da server/, vedi deploy/Dockerfile)
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };

process.env.VITE_PORTAL = '1';

export default defineConfig({
  root: resolve('src/renderer'),
  base: '/',
  resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core'), '@': resolve('src/renderer/src') } },
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: { outDir: resolve('out/portal'), emptyOutDir: true },
});
