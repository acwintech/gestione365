import type { ClientStatus } from '@shared/types';

/** "Studio Legale Ferri" → "SF"; ignora le parole di servizio. */
export function initials(name: string): string {
  const skip = new Set(['di', 'del', 'della', 'e', '&', 'srl', 's.r.l.', 'spa', 's.p.a.', 'snc', 'sas', 'dott.', 'geom.', 'avv.', 'studio']);
  const words = name.split(/\s+/).filter((w) => w && !skip.has(w.toLowerCase()));
  const pick = words.length ? words : name.split(/\s+/);
  return ((pick[0]?.[0] ?? '') + (pick.length > 1 ? pick[pick.length - 1][0] : (pick[0]?.[1] ?? ''))).toUpperCase();
}

const rtf = new Intl.RelativeTimeFormat('it', { numeric: 'auto' });

/** "3 minuti fa", "ieri", "il 12 set". */
export function relative(iso?: string): string {
  if (!iso) return '—';
  const diff = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return 'adesso';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 7) return rtf.format(Math.round(diff / 86400), 'day');
  return new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: abs > 86400 * 300 ? 'numeric' : undefined });
}

export function dateTime(iso?: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('it-IT', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function today(): string {
  return new Date().toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export const STATUS_LABEL: Record<ClientStatus, string> = {
  nuovo: 'Non collegato',
  collegato: 'Collegato',
  'da-ricollegare': 'Da ricollegare',
};

/** Byte leggibili: «12,4 GB», «830 MB». */
export function bytes(b: number | null | undefined, empty = '—'): string {
  if (b == null) return empty;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = b;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) (v /= 1024), i++;
  // un decimale solo sotto i 10 GB, e solo se serve: «7,5 GB», «8 GB», «47 GB»
  const digits = i >= 3 && v < 10 ? 1 : 0;
  return `${v.toLocaleString('it-IT', { maximumFractionDigits: digits })} ${units[i]}`;
}

/** «85%», «85,3%» */
export function percent(p: number | null | undefined, empty = '—'): string {
  if (p == null) return empty;
  return `${p.toLocaleString('it-IT', { maximumFractionDigits: p < 10 ? 1 : 0 })}%`;
}

export function shortDate(iso?: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

/** «1.234,50 €» */
export function euro(n: number | null | undefined, empty = '—'): string {
  if (n == null) return empty;
  return n.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
}
