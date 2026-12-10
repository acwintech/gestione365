// PDF dei report: l'HTML di src/core/report-html.ts stampato da una finestra nascosta (printToPDF).
// Nessuna libreria in più: è il motore di stampa di Chromium già dentro Electron.
import { BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { brandMark } from '@core/brand-mark';
import { fontFile } from './paths';

/** @font-face con i file dei font dell'app; quelli mancanti si saltano (si usa il font di sistema). */
function fontCss(): string {
  const faces: [string, string, string, string?][] = [
    ['Bricolage Grotesque Variable', '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-opsz-normal.woff2', '200 800'],
    ['Hanken Grotesk Variable', '@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2', '100 900'],
    ['IBM Plex Mono', '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2', '400'],
    ['IBM Plex Mono', '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2', '500'],
    ['IBM Plex Mono', '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2', '600'],
  ];
  return faces
    .map(([family, file, weight]) => [family, fontFile(file), weight] as const)
    .filter(([, file]) => existsSync(file))
    .map(([family, file, weight]) => `@font-face{font-family:"${family}";src:url("${pathToFileURL(file).href}") format("woff2");font-weight:${weight};font-style:normal;font-display:block}`)
    .join('\n');
}

export async function htmlToPdf(build: (fontCss: string) => string, footerLeft: string): Promise<Buffer> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'g365-pdf-'));
  const file = path.join(dir, 'report.html');
  const win = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { sandbox: true, contextIsolation: true } });
  try {
    await writeFile(file, build(fontCss()), 'utf8');
    await win.loadFile(file);
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
    const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
    return await win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: { top: 0.5, bottom: 0.6, left: 0.5, right: 0.5 },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="width:100%;padding:0 0.5in;display:flex;justify-content:space-between;font:8px Helvetica,Arial,sans-serif;color:#5b6b82;-webkit-print-color-adjust:exact"><span style="display:flex;align-items:center;gap:6px">${brandMark(12, 'fm')}<b style="color:#0e1a2b">Gestione 365</b><span style="margin:0 1px">·</span><span>${esc(footerLeft)}</span></span><span>Pagina <span class="pageNumber"></span> di <span class="totalPages"></span></span></div>`,
    });
  } finally {
    win.destroy();
    await rm(dir, { recursive: true, force: true });
  }
}
