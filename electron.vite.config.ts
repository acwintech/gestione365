import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core') } },
  },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core') } },
    // Il preload deve restare CommonJS: con sandbox attiva Electron non carica preload ESM.
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared'), '@core': resolve('src/core'), '@': resolve('src/renderer/src') } },
    plugins: [react()],
  },
});
