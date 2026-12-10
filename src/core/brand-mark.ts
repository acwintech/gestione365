// Simbolo dell'app in SVG vettoriale, per i report PDF: la stessa icona di build/icon.svg,
// ritagliata sul corpo (niente ombra né margini) e senza filtri, che in stampa verrebbero rasterizzati.
// `id` rende unici gli id interni se il simbolo compare più volte nello stesso documento.
export function brandMark(size: number, id = 'g365'): string {
  return `<svg class="mark" width="${size}" height="${size}" viewBox="100 100 824 824" aria-hidden="true" style="flex-shrink:0;display:block">
<defs>
<linearGradient id="${id}b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0f1d33"/><stop offset="1" stop-color="#03060b"/></linearGradient>
<radialGradient id="${id}a" cx="0.82" cy="0.02" r="0.8"><stop offset="0" stop-color="#22e1ff" stop-opacity="0.42"/><stop offset="0.55" stop-color="#22e1ff" stop-opacity="0.06"/><stop offset="1" stop-color="#22e1ff" stop-opacity="0"/></radialGradient>
<linearGradient id="${id}c" x1="760" y1="512" x2="270" y2="512" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#4f7dff"/><stop offset="1" stop-color="#22e1ff"/></linearGradient>
</defs>
<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#${id}b)"/>
<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#${id}a)"/>
<g transform="rotate(135 512 512)" fill="none" stroke-linecap="round">
<circle cx="512" cy="512" r="248" stroke="#c9e6ff" stroke-opacity="0.18" stroke-width="64" stroke-dasharray="1168.6 2000"/>
<circle cx="512" cy="512" r="248" stroke="url(#${id}c)" stroke-width="64" stroke-dasharray="836 2000"/>
</g>
<circle cx="420" cy="446" r="22" fill="#00f5a0"/><rect x="462" y="432" width="168" height="28" rx="14" fill="#dce7f5" fill-opacity="0.92"/>
<circle cx="420" cy="512" r="22" fill="#ffb21e"/><rect x="462" y="498" width="124" height="28" rx="14" fill="#dce7f5" fill-opacity="0.75"/>
<circle cx="420" cy="578" r="22" fill="#22e1ff"/><rect x="462" y="564" width="146" height="28" rx="14" fill="#dce7f5" fill-opacity="0.58"/>
</svg>`;
}
