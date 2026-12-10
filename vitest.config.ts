import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Gli stessi alias di electron.vite.config.ts: i test di src/main importano da @core.
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core') } },
  test: { include: ['src/**/*.test.ts'] },
});
