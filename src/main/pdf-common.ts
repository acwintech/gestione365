// Ciò che il PDF dei report ha uguale nell'app Mac (pdf.ts, printToPDF di Electron) e nel portale (server/pdf.ts,
// Chromium nel container): i font, il piè di pagina, i margini. Niente Electron: lo usa anche il server.
import { brandMark } from '@core/brand-mark';

/** Famiglia, file sotto node_modules, pesi. Nel portale i file stanno in una cartella sola (basename). */
export const PDF_FONT_FACES: readonly (readonly [string, string, string])[] = [
  ['Bricolage Grotesque Variable', '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-opsz-normal.woff2', '200 800'],
  ['Hanken Grotesk Variable', '@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2', '100 900'],
  ['IBM Plex Mono', '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2', '400'],
  ['IBM Plex Mono', '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2', '500'],
  ['IBM Plex Mono', '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2', '600'],
];

/** @font-face per i font trovati: `urlOf` dà l'indirizzo del file (o null se manca: si usa il font di sistema). */
export function fontFaceCss(urlOf: (nmFile: string) => string | null): string {
  return PDF_FONT_FACES.map(([family, file, weight]) => [family, urlOf(file), weight] as const)
    .filter(([, url]) => url)
    .map(([family, url, weight]) => `@font-face{font-family:"${family}";src:url("${url}") format("woff2");font-weight:${weight};font-style:normal;font-display:block}`)
    .join('\n');
}

/** Margini in pollici, come printToPDF di Electron. */
export const PDF_MARGINS = { top: 0.5, bottom: 0.6, left: 0.5, right: 0.5 } as const;

/** Piè di pagina: marchio, cliente e report a sinistra, «Pagina n di m» a destra. */
export function pdfFooter(footerLeft: string): string {
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  return `<div style="width:100%;padding:0 0.5in;display:flex;justify-content:space-between;font:8px Helvetica,Arial,sans-serif;color:#5b6b82;-webkit-print-color-adjust:exact"><span style="display:flex;align-items:center;gap:6px">${brandMark(12, 'fm')}<b style="color:#0e1a2b">Gestione 365</b><span style="margin:0 1px">·</span><span>${esc(footerLeft)}</span></span><span>Pagina <span class="pageNumber"></span> di <span class="totalPages"></span></span></div>`;
}
