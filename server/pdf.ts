// PDF dei report nel portale: lo stesso HTML dell'app Mac (src/core/report-html.ts) stampato da Chromium headless nel
// container, pilotato con puppeteer-core. Un PDF alla volta (Chromium pesa ~150 MB e il container ha 1 GB), un
// browser per PDF chiuso subito dopo: niente processi fermi in memoria.
// Questo file importa da src/: gira solo nella build (vite.server.config.ts).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { fontFaceCss, PDF_MARGINS, pdfFooter } from '../src/main/pdf-common';

export interface PdfPrinter {
  /** Il PDF di `build(fontCss)`, con il piè di pagina dell'app. */
  print(build: (fontCss: string) => string, footerLeft: string): Promise<Buffer>;
  readonly available: boolean;
}

/**
 * `chromium`: l'eseguibile (nel container /usr/bin/chromium). `fontsDir`: i file .woff2 dei font dell'app, cercati
 * per nome; mancanti, si usa il font di sistema. I font vanno nella pagina come data URL: la pagina non carica nulla
 * da fuori, e ogni altra richiesta viene bloccata.
 */
export function pdfPrinter(opts: { chromium: string; fontsDir: string }): PdfPrinter {
  const fonts = new Map<string, string>();
  const fontCss = () =>
    fontFaceCss((nm) => {
      const file = path.join(opts.fontsDir, path.basename(nm));
      if (!fonts.has(file)) fonts.set(file, existsSync(file) ? `data:font/woff2;base64,${readFileSync(file).toString('base64')}` : '');
      return fonts.get(file) || null;
    });

  let queue: Promise<unknown> = Promise.resolve();

  async function printNow(build: (fontCss: string) => string, footerLeft: string): Promise<Buffer> {
    if (!existsSync(opts.chromium)) throw new Error('Chromium non trovato sul server: i PDF non si possono fare');
    const browser = await puppeteer.launch({
      executablePath: opts.chromium,
      headless: true,
      // nel container gira come utente senza privilegi e senza namespace: il sandbox di Chromium non parte.
      // La pagina è solo il nostro HTML, con i dati già escapati, e non carica nulla da fuori.
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run', '--disable-extensions', '--font-render-hinting=none'],
      timeout: 30_000,
    });
    try {
      const page = await browser.newPage();
      await page.setRequestInterception(true);
      page.on('request', (r) => (r.url().startsWith('data:') || r.url() === 'about:blank' ? void r.continue() : void r.abort()));
      await page.setContent(build(fontCss()), { waitUntil: 'load', timeout: 30_000 });
      const pdf = await page.pdf({
        format: 'a4',
        printBackground: true,
        margin: { top: `${PDF_MARGINS.top}in`, bottom: `${PDF_MARGINS.bottom}in`, left: `${PDF_MARGINS.left}in`, right: `${PDF_MARGINS.right}in` },
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: pdfFooter(footerLeft),
        waitForFonts: true,
        timeout: 60_000,
      });
      return Buffer.from(pdf);
    } finally {
      await browser.close().catch(() => {});
    }
  }

  return {
    available: existsSync(opts.chromium),
    print(build, footerLeft) {
      const next = queue.then(() => printNow(build, footerLeft));
      queue = next.catch(() => {});
      return next;
    },
  };
}
