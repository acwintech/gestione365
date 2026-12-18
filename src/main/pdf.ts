// PDF dei report: l'HTML di src/core/report-html.ts stampato da una finestra nascosta (printToPDF).
// Nessuna libreria in più: è il motore di stampa di Chromium già dentro Electron. Font e piè di pagina: pdf-common.ts.
import { BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fontFile } from './paths';
import { fontFaceCss, PDF_MARGINS, pdfFooter } from './pdf-common';

/** @font-face con i file dei font dell'app; quelli mancanti si saltano (si usa il font di sistema). */
function fontCss(): string {
  return fontFaceCss((nm) => {
    const file = fontFile(nm);
    return existsSync(file) ? pathToFileURL(file).href : null;
  });
}

export async function htmlToPdf(build: (fontCss: string) => string, footerLeft: string): Promise<Buffer> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'g365-pdf-'));
  const file = path.join(dir, 'report.html');
  const win = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { sandbox: true, contextIsolation: true } });
  try {
    await writeFile(file, build(fontCss()), 'utf8');
    await win.loadFile(file);
    await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
    return await win.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: PDF_MARGINS,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: pdfFooter(footerLeft),
    });
  } finally {
    win.destroy();
    await rm(dir, { recursive: true, force: true });
  }
}
