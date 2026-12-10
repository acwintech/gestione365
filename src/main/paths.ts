// Dove stanno le risorse che l'app legge da disco: nel progetto in sviluppo, in Contents/Resources
// nell'app impacchettata (vedi extraResources in electron-builder.yml).
import { app } from 'electron';
import path from 'node:path';
import { pwshPaths, type PwshPaths } from './exchange';

export function appPwshPaths(): PwshPaths {
  if (!app.isPackaged) return pwshPaths(app.getAppPath());
  const res = process.resourcesPath;
  return { pwsh: path.join(res, 'pwsh', 'pwsh'), modules: path.join(res, 'modules'), scripts: path.join(res, 'scripts') };
}

/** Un font del report PDF: `nmFile` è il percorso dentro node_modules (sviluppo); impacchettati stanno tutti in fonts/. */
export function fontFile(nmFile: string): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'fonts', path.basename(nmFile)) : path.join(app.getAppPath(), 'node_modules', nmFile);
}
