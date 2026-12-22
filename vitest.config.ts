import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Gli stessi alias di electron.vite.config.ts: i test di src/main importano da @core. In server/ i *.spec.ts provano i
// moduli che importano da src/ (handlers.ts), che `node --test` non può caricare; i *.test.ts restano a lui.
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core') } },
  test: { include: ['src/**/*.test.ts', 'server/*.spec.ts'] },
});
