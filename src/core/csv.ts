// Export CSV delle caselle per Excel in italiano: separatore «;», virgola decimale, BOM UTF-8
// (stesso formato dello script originale).
import type { MailboxReport, MailboxRow, Severity } from './mailboxes';

export const SEVERITY_LABEL: Record<Severity, string> = { ok: 'OK', info: 'Info', warn: 'Attenzione', crit: 'Critico' };

const GB = 1024 ** 3;
const num = (v: number | null | undefined, digits = 2) => (v == null ? '' : v.toFixed(digits).replace('.', ','));
const gb = (b: number | null | undefined) => (b == null ? '' : num(b / GB));
const date = (iso: string | null) => (iso ? new Date(iso).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : '');

function elcText(r: MailboxRow): string {
  switch (r.elc.state) {
    case 'none':
      return '';
    case 'nd':
      return 'n/d';
    case 'never':
      return 'mai';
    default:
      return date(r.elc.lastRun);
  }
}

const COLUMNS: [string, (r: MailboxRow) => string | number | null][] = [
  ['Stato', (r) => SEVERITY_LABEL[r.status]],
  ['Nome', (r) => r.name],
  ['Indirizzo', (r) => r.address],
  ['Tipo', (r) => (r.type === 'shared' ? 'Condivisa' : 'Utente')],
  ['Elementi', (r) => r.items],
  ['Principale (GB)', (r) => gb(r.primary.bytes)],
  ['Quota (GB)', (r) => (r.primary.quota ? gb(r.primary.quota) : 'Illimitata')],
  ['Principale %', (r) => num(r.primary.pct, 1)],
  ['Crescita (GB/mese)', (r) => (r.growth.primary ? num(r.growth.primary.perMonth / GB) : '')],
  ['Piena il (stima)', (r) => (r.growth.primary?.fullAt ? new Date(r.growth.primary.fullAt).toLocaleDateString('it-IT') : '')],
  ['Ripristinabili %', (r) => num(r.recoverable.pct, 1)],
  ['Archivio', (r) => (r.archive ? 'Sì' : 'No')],
  ['Archivio (GB)', (r) => gb(r.archive?.bytes)],
  ['Archivio %', (r) => num(r.archive?.pct, 1)],
  ['Auto-expanding', (r) => (r.archive ? (r.archive.autoExpanding ? 'Sì' : 'No') : '')],
  ['Licenza Exchange', (r) => r.license?.label ?? ''],
  ['Abbonamenti', (r) => r.license?.skus.join(', ') ?? ''],
  ['Account', (r) => (r.accountEnabled == null ? '' : r.accountEnabled ? 'Attivo' : 'Disattivato')],
  ['Policy', (r) => r.policy.label],
  ['Regola archivio', (r) => r.archiveRule],
  ['Ultima elaborazione', elcText],
  ['Archiviati ultimo ciclo', (r) => r.elc.archivedLastRun],
  ['Inoltro', (r) => (r.forwarding ? `${r.forwarding.to}${r.forwarding.external ? ' (esterno)' : ''}` : '')],
  ['Ultima attività', (r) => (r.lastActivity ? new Date(r.lastActivity).toLocaleDateString('it-IT') : '')],
  ['Litigation Hold', (r) => (r.holds.litigation ? 'Sì' : '')],
  ['Note', (r) => r.issues.filter((i) => !i.accepted).map((i) => i.text).join(' | ')],
  ['Accettate', (r) => r.issues.flatMap((i) => (i.accepted ? [`${i.text} (${i.accepted.note})`] : [])).join(' | ')],
];

const cell = (v: string | number | null) => {
  const s = v == null ? '' : String(v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function mailboxesCsv(report: MailboxReport): string {
  const lines = [COLUMNS.map(([h]) => h).join(';'), ...report.rows.map((r) => COLUMNS.map(([, f]) => cell(f(r))).join(';'))];
  return '﻿' + lines.join('\r\n') + '\r\n';
}
