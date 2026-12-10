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
