import type { ClientStatus, Light } from '@shared/types';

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

/** «10 nov»; con l'anno se non è quello in corso: «23 feb 2027». */
export function day(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

const ELIDED = { il: 'l’', al: 'all’', dal: 'dall’' } as const;

/** La data con la sua preposizione: «il 10 nov», «l’8 nov», «dall’11 nov». */
export function onDay(prep: keyof typeof ELIDED, iso: string): string {
  const d = day(iso);
  return /^(1|8|11)\s/.test(d) ? ELIDED[prep] + d : `${prep} ${d}`;
}

export const STATUS_LABEL: Record<ClientStatus, string> = {
  nuovo: 'Non collegato',
  collegato: 'Collegato',
  'da-ricollegare': 'Da ricollegare',
};

export const LIGHT_LABEL: Record<Light, string> = {
  crit: 'Da sistemare',
  warn: 'Da migliorare',
  ok: 'In regola',
  nd: 'Senza dati',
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

/**
 * Usato su quota con l'unità della quota, una volta sola: «47 / 50 GB», «0,9 / 100 GB» invece di «911 MB / 100 GB».
 * Sta nelle colonne strette; il valore esatto va nel titolo.
 */
export function bytesOf(used: number, quota: number): string {
  const [size, unit] = bytes(quota).split(' ') as [string, string];
  const div = 1024 ** ['B', 'KB', 'MB', 'GB', 'TB'].indexOf(unit);
  const v = used / div;
  // in TB un decimale direbbe troppo poco: 110 GB su 1,5 TB è 0,11
  const digits = unit === 'TB' ? 2 : v < 10 ? 1 : 0;
  const least = 10 ** -digits;
  const n = used > 0 && v < least / 2 ? `<${least.toLocaleString('it-IT')}` : v.toLocaleString('it-IT', { maximumFractionDigits: digits });
  return `${n} / ${size} ${unit}`;
}

/** Un totale senza ingombro: «25», «10.000», «1 Mln» (gli abbonamenti gratuiti ne dichiarano un milione). */
export const count = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toLocaleString('it-IT', { maximumFractionDigits: 1 })} Mln` : n.toLocaleString('it-IT'));

/** Crescita al mese con il segno: «+3 GB/mese», «−200 MB/mese»; sotto 1 MB «stabile». */
export function growth(perMonth: number | null | undefined, empty = '—'): string {
  if (perMonth == null) return empty;
  if (Math.abs(perMonth) < 1024 ** 2) return 'stabile';
  return `${perMonth > 0 ? '+' : '−'}${bytes(Math.abs(perMonth))}/mese`;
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

/** «oggi», «domani», «tra 75 giorni» */
export function inDays(n: number): string {
  // oltre l'anno i giorni non dicono più nulla (e non stanno nella colonna)
  if (n >= 730) return `tra oltre ${Math.floor(n / 365)} anni`;
  if (n > 365) return 'tra oltre un anno';
  return n <= 0 ? 'oggi' : n === 1 ? 'domani' : `tra ${n.toLocaleString('it-IT')} giorni`;
}

/** «1.234,50 €» */
export function euro(n: number | null | undefined, empty = '—'): string {
  if (n == null) return empty;
  return n.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
}

/** Riga di tabella che si apre: Invio o spazio fanno come il clic (la riga ha tabIndex 0). */
export function openOnKey(e: { key: string; target: EventTarget; currentTarget: EventTarget; preventDefault(): void }, open: () => void): void {
  if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  open();
}
