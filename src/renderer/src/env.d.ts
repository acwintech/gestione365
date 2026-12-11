/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** '1' nella build del portale web (vite.portal.config.ts). */
  readonly VITE_PORTAL?: string;
}

/** Versione di package.json, iniettata dalla build. */
declare const __APP_VERSION__: string;
