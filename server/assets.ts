// I file della build dell'interfaccia (out/portal/assets): nome con l'impronta del contenuto, quindi il browser li può
// tenere a lungo. Script e fogli si comprimono una volta sola, all'avvio (gli altri file, i caratteri, lo sono già).
// Si comprimono solo questi: le risposte delle API e il flusso degli eventi restano come sono.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

export const ASSET_MAX_AGE_S = 30 * 86_400;

type Encoding = 'br' | 'gzip';
interface Packed {
  type: string;
  br: Buffer;
  gzip: Buffer;
  etag: string;
}

const TYPES: Record<string, string> = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

/** Script e fogli della cartella, compressi, per nome di file. */
export function packAssets(dir: string): Map<string, Packed> {
  const out = new Map<string, Packed>();
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const type = TYPES[path.extname(name)];
    if (!type) continue;
    const raw = readFileSync(path.join(dir, name));
    out.set(name, {
      type,
      br: brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }),
      gzip: gzipSync(raw, { level: 9 }),
      etag: `"${createHash('sha256').update(raw).digest('base64url').slice(0, 22)}"`,
    });
  }
  return out;
}

/** La compressione migliore tra quelle che il browser accetta; null = nessuna. */
export function pickEncoding(accept: string | undefined): Encoding | null {
  const ok = new Set(
    (accept ?? '')
      .split(',')
      .map((p) => p.trim().toLowerCase().split(';'))
      .filter(([, q]) => !/^\s*q=0(\.0*)?\s*$/.test(q ?? ''))
      .map(([n]) => n!.trim()),
  );
  return ok.has('br') ? 'br' : ok.has('gzip') ? 'gzip' : null;
}

/** `isPublic`: il foglio e i caratteri delle pagine di accesso; gli altri li tiene solo il browser di chi è entrato. */
export const assetCache = (isPublic: boolean): string => `${isPublic ? 'public' : 'private'}, max-age=${ASSET_MAX_AGE_S}, immutable`;
