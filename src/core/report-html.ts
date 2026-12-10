// Report PDF delle caselle di un cliente: HTML autonomo da stampare (main/pdf.ts lo passa a printToPDF).
// Erede del report HTML di legacy/Report-M365Mailbox.ps1, con gli stessi contenuti e quelli nuovi.
// Tema chiaro da carta, colori freddi dell'app. TypeScript puro: niente Electron.
import type { MailboxReport, MailboxRow, PolicyView, Severity, Thresholds } from './mailboxes';
import type { Trend } from './trend';
import { DEFAULT_THRESHOLDS } from './mailboxes';
import { type ReportClient, REPORT_CSS, SEV_LABEL, addr, date, esc, icon, kpi, pct, reportHeader, size } from './report-base';

export type { ReportClient } from './report-base';

function bar(p: number | null, t: Thresholds): string {
  if (p == null) return '<span class="bar bar--none"></span>';
  const tone = p >= t.crit ? 'crit' : p >= t.warn ? 'warn' : 'ok';
  return `<span class="bar bar--${tone}"><i style="width:${Math.min(100, Math.max(p, 1.5))}%"></i></span>`;
}

function usageCell(bytes: number | null, quota: number | null, p: number | null, t: Thresholds, auto = false): string {
  return `<div class="use"><div class="use__top"><b>${p == null ? size(bytes) : pct(p)}</b><span>${p == null ? '' : size(bytes)}${auto ? ' · auto-exp.' : quota ? ` / ${size(quota)}` : ''}</span></div>${bar(p, t)}</div>`;
}

/** «+3 GB al mese · piena tra 75 giorni» sotto l'occupazione; niente se lo storico non basta o la casella è ferma. */
function growthLine(g: Trend | null, t: Thresholds): string {
  if (!g || Math.abs(g.perMonth) < 50 * 1024 ** 2) return '';
  const soon = g.daysToFull != null && g.daysToFull <= t.fillDays ? ` · piena tra ${g.daysToFull} giorni` : '';
  return `<span class="mut">${g.perMonth > 0 ? '+' : '−'}${size(Math.abs(g.perMonth))} al mese${soon}</span>`;
}

function elcCell(r: MailboxRow): string {
  switch (r.elc.state) {
    case 'none':
      return '<span class="mut">—</span>';
    case 'nd':
      return '<span class="mut">non leggibile</span>';
    case 'never':
      return '<span class="t-warn">mai eseguita</span>';
    default:
      return `<span class="${r.elc.state === 'stale' ? 't-warn' : ''}">${date(r.elc.lastRun!, false)}</span>${
        r.elc.archivedLastRun != null ? `<br><span class="mut">${r.elc.archivedLastRun.toLocaleString('it-IT')} spostati</span>` : ''
      }`;
  }
}

const TAG_TYPE: Record<string, string> = {
  All: 'Intera casella',
  Personal: 'Personale (lo applica l’utente)',
  Inbox: 'Posta in arrivo',
  SentItems: 'Posta inviata',
  DeletedItems: 'Posta eliminata',
  JunkEmail: 'Posta indesiderata',
  Drafts: 'Bozze',
  Outbox: 'Posta in uscita',
  RecoverableItems: 'Elementi ripristinabili',
  Calendar: 'Calendario',
  Tasks: 'Attività',
  Notes: 'Note',
  Archive: 'Cartella Archivio',
  ConversationHistory: 'Cronologia conversazioni',
  SyncIssues: 'Problemi di sincronizzazione',
  Clutter: 'Posta secondaria',
};
const TAG_ACTION: Record<string, string> = {
  MoveToArchive: 'sposta in archivio',
  DeleteAndAllowRecovery: 'elimina (recuperabile)',
  PermanentlyDelete: 'elimina definitivamente',
  MarkAsPastRetentionLimit: 'segna come scaduto',
};

/** Giorni in forma breve: 730 → «2 anni», 30 → «1 mese», 7 → «1 sett.». */
function span(days: number | null): string {
  if (!days) return 'mai';
  if (days % 365 === 0) return days === 365 ? '1 anno' : `${days / 365} anni`;
  if (days % 30 === 0 && days < 365) return days === 30 ? '1 mese' : `${days / 30} mesi`;
  if (days % 7 === 0 && days < 30) return days === 7 ? '1 sett.' : `${days / 7} sett.`;
  return `${days} gg`;
}

/**
 * Una policy in poco spazio: una riga per tag di cartella, e i tag personali (li sceglie l'utente)
 * raggruppati per azione in una riga sola. Prima ogni tag occupava due righe e la policy predefinita
 * di Microsoft, con una dozzina di tag, riempiva da sola una pagina.
 */
function policyCard(p: PolicyView): string {
  const folder = p.tags.filter((t) => t.found && t.type !== 'Personal').sort((a, b) => (a.type === 'All' ? -1 : b.type === 'All' ? 1 : (a.days ?? 99999) - (b.days ?? 99999)));
  const personal = p.tags.filter((t) => t.found && t.type === 'Personal');
  const missing = p.tags.filter((t) => !t.found);
  const byAction = new Map<string, number[]>();
  for (const t of personal) byAction.set(t.action, [...(byAction.get(t.action) ?? []), t.days ?? 0]);
  const personalText = [...byAction]
    .map(([action, days]) => `${esc(TAG_ACTION[action] ?? action)} ${[...days].sort((a, b) => (a || 1e9) - (b || 1e9)).map(span).join(', ')}`)
    .join(' · ');
  const rule = p.defaultArchive.length
    ? `Sposta in archivio ${p.defaultArchive.map((t) => (t.days ? `dopo ${span(t.days)}` : 'mai')).join(', ')}`
    : 'Nessuno spostamento automatico in archivio per anzianità';
  return `<article class="pol">
    <header><h4>${esc(p.name)}</h4><span class="mut">${p.isDefault ? '<span class="chip">predefinita</span> ' : ''}${
      p.mailboxCount ? `${p.mailboxCount} ${p.mailboxCount === 1 ? 'casella' : 'caselle'}` : 'non assegnata'
    }</span></header>
    <p class="pol__rule${p.defaultArchive.length ? ' is-on' : ''}">${esc(rule)}</p>
    <ul>${folder
      .map(
        (t) =>
          `<li class="${t.action === 'MoveToArchive' && t.enabled ? 'is-arch' : ''}"><span><b>${esc(TAG_TYPE[t.type] ?? t.type)}</b> · ${esc(TAG_ACTION[t.action] ?? t.action)}${
            t.enabled ? '' : ' <span class="mut">(disattivato)</span>'
          }</span><span class="num">${span(t.days)}</span></li>`,
      )
      .join('')}${personal.length ? `<li class="is-pers"><span><b>Personali</b> <span class="mut">(li applica l’utente)</span> · ${personalText}</span></li>` : ''}${missing
      .map((t) => `<li class="is-miss"><span class="t-warn">Tag «${esc(t.name)}» non trovato</span></li>`)
      .join('')}</ul>
  </article>`;
}

function verdict(r: MailboxReport): { sev: Severity; title: string; text: string } {
  const s = r.summary;
  const of = `su ${s.total} ${s.total === 1 ? 'casella' : 'caselle'}`;
  if (s.crit)
    return {
      sev: 'crit',
      title: `${s.crit} ${s.crit === 1 ? 'casella da sistemare' : 'caselle da sistemare'} subito`,
      text: s.warn ? `e ${s.warn} da tenere d’occhio, ${of}. Il dettaglio dei motivi è qui sotto.` : `${of}. Il dettaglio dei motivi è qui sotto.`,
    };
  if (s.warn) return { sev: 'warn', title: 'Nessuna casella critica', text: `${s.warn} da tenere d’occhio ${of}: il dettaglio è qui sotto.` };
  return { sev: 'ok', title: s.total === 1 ? 'La casella è in regola' : `Tutte le ${s.total} caselle sono in regola`, text: 'Spazio, archiviazione e licenze non richiedono interventi.' };
}

export function mailboxReportHtml(opts: {
  client: ReportClient;
  report: MailboxReport;
  /** @font-face già pronti (main li costruisce con i file dei font); vuoto = font di sistema. */
  fontCss?: string;
  thresholds?: Thresholds;
  generatedAt?: Date;
}): string {
  const { client, report: r, fontCss = '', thresholds: t = DEFAULT_THRESHOLDS, generatedAt = new Date() } = opts;
  const s = r.summary;
  const v = verdict(r);
  const rank: Record<Severity, number> = { crit: 3, warn: 2, info: 1, ok: 0 };
  const rows = [...r.rows].sort((a, b) => rank[b.status] - rank[a.status] || (b.primary.pct ?? 0) - (a.primary.pct ?? 0));
  const flagged = rows.filter((x) => x.status === 'crit' || x.status === 'warn');
  const archOk = r.rows.filter((x) => x.archive && x.elc.state === 'ok').length;
  const archNd = r.rows.filter((x) => x.archive && x.elc.state === 'nd').length;
  const thr = r.org.autoArchivingThreshold;
  const pols = [...r.policies].sort((a, b) => b.mailboxCount - a.mailboxCount || Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));

  return `<!DOCTYPE html>
<html lang="it"><head><meta charset="utf-8">
<title>${esc(client.name)} — Report caselle ${date(r.takenAt, false)}</title>
<style>
${fontCss}
${REPORT_CSS}
</style></head>
<body>
${reportHeader({ client, kicker: 'Report caselle e archiviazione', takenAt: r.takenAt, generatedAt })}

<section class="verdict verdict--${v.sev}">${icon(v.sev, 20)}<div><b>${esc(v.title)}</b><p>${esc(v.text)}</p></div></section>

<section class="kpis">
  ${kpi('Caselle utente', String(s.users))}
  ${kpi('Caselle condivise', String(s.shared))}
  ${kpi('Spazio caselle', size(s.usedBytes), 'caselle principali')}
  ${kpi('Spazio archivi', s.archives ? size(s.archiveBytes) : '—', s.archives ? `${s.archives} archivi attivi` : 'nessun archivio attivo')}
  ${kpi('Archiviazione regolare', s.archives ? `${archOk}/${s.archives}` : '—', archNd ? `${archNd} non leggibili` : 'archivi elaborati di recente', s.archives && archOk + archNd === s.archives ? 'ok' : s.archives ? 'warn' : '')}
  ${kpi('Critiche', String(s.crit), 'da sistemare subito', s.crit ? 'crit' : 'ok')}
  ${kpi('Attenzione', String(s.warn), 'da tenere d’occhio', s.warn ? 'warn' : 'ok')}
  ${kpi('Con note', String(s.info), 'solo informative')}
</section>

${
  flagged.length
    ? `<h2><span class="eyebrow">01</span>Da sistemare</h2>
<p class="lead">Caselle critiche e da tenere d’occhio, con il motivo. Le soluzioni tipiche: attivare l’archivio o accorciare la regola di archiviazione, assegnare la licenza che manca, togliere un inoltro esterno non voluto, bloccare l’accesso diretto alle condivise.</p>
<div class="fix">${flagged
        .map(
          (x) => `<div class="fix__item"><header>${icon(x.status)}<b>${esc(x.name)}</b>${x.type === 'shared' ? '<span class="chip">condivisa</span>' : ''}</header>
<div class="fix__addr">${addr(x.address)}</div>
<ul>${x.issues.filter((i) => !i.accepted).map((i) => `<li>${icon(i.sev, 10)}${esc(i.text)}</li>`).join('')}</ul></div>`,
        )
        .join('')}</div>`
    : ''
}

<section class="keep"><h2><span class="eyebrow">${flagged.length ? '02' : '01'}</span>Configurazione del tenant</h2>
<table class="kv">
  <tr><td>Archivio auto-expanding a livello di tenant</td><td>${r.org.autoExpandingArchive ? 'Attivo' : 'Non attivo <span class="mut" style="font-weight:400">(può esserlo sulle singole caselle)</span>'}</td></tr>
  <tr><td>Auto-archiving a soglia <span class="mut">(sposta i messaggi più vecchi quando la casella supera la soglia)</span></td><td>${
    thr == null ? 'non disponibile' : thr >= 100 ? 'disattivato (100%)' : `attivo, soglia ${thr}%`
  }</td></tr>
  <tr><td>Policy di conservazione presenti</td><td>${r.policies.length}</td></tr>
  <tr><td>Caselle con inoltro automatico esterno</td><td>${r.rows.filter((x) => x.forwarding?.external).length}</td></tr>
  <tr><td>Condivise con accesso diretto abilitato</td><td>${r.rows.filter((x) => x.type === 'shared' && x.accountEnabled).length}</td></tr>
</table></section>

${
  pols.length
    ? `<h2><span class="eyebrow">${flagged.length ? '03' : '02'}</span>Policy di conservazione</h2>
<p class="lead">Tutte le policy del tenant con i loro tag. In evidenza i tag che spostano la posta in archivio. Una casella senza policy esplicita usa quella predefinita.</p>
<div class="pols">${pols.filter((p) => p.mailboxCount || p.isDefault).map(policyCard).join('')}</div>${
      pols.some((p) => !p.mailboxCount && !p.isDefault)
        ? `<p class="pols-other">Policy presenti ma non assegnate a nessuna casella: ${pols.filter((p) => !p.mailboxCount && !p.isDefault).map((p) => esc(p.name)).join(', ')}.</p>`
        : ''
    }`
    : ''
}

<h2><span class="eyebrow">${flagged.length ? '04' : '03'}</span>Dettaglio caselle</h2>
<table class="det">
  <colgroup><col style="width:4%"><col style="width:33%"><col style="width:15%"><col style="width:15%"><col style="width:19%"><col style="width:14%"></colgroup>
  <thead><tr><th></th><th>Casella</th><th>Principale</th><th>Archivio</th><th>Policy · regola</th><th>Elaborato</th></tr></thead>
  ${rows
    .map((x) => {
      const kind = [x.type === 'shared' ? 'Condivisa' : 'Utente', x.license?.label && x.license.label !== 'nessuna licenza Exchange' ? x.license.label : x.type === 'shared' ? 'senza licenza' : x.license?.label]
        .filter(Boolean)
        .join(' · ');
      const main = `<tr class="${x.issues.length ? 'has-notes' : ''}">
      <td title="${SEV_LABEL[x.status]}">${icon(x.status)}</td>
      <td class="who"><b>${esc(x.name)}</b><span>${addr(x.address)}</span><span class="kind">${esc(kind)}${x.forwarding ? ` · inoltro ${x.forwarding.external ? 'esterno' : 'interno'}` : ''}</span></td>
      <td>${usageCell(x.primary.bytes, x.primary.quota, x.primary.pct, t)}${growthLine(x.growth.primary, t)}</td>
      <td>${x.archive ? usageCell(x.archive.bytes, x.archive.quota, x.archive.pct, t, x.archive.autoExpanding) : '<span class="mut">non attivo</span>'}</td>
      <td>${esc(x.policy.label)}${x.archiveRule ? `<br><span class="mut">${esc(x.archiveRule)}</span>` : ''}</td>
      <td>${elcCell(x)}</td></tr>`;
      const notes = x.issues.length
        ? `<tr class="notes"><td></td><td colspan="5"><ul>${x.issues
            .map((i) => (i.accepted ? `<li style="opacity:.65">${icon('ok', 9)}${esc(i.text)} — accettato: ${esc(i.accepted.note)}</li>` : `<li>${icon(i.sev, 9)}${esc(i.text)}</li>`))
            .join('')}</ul></td></tr>`
        : '';
      // un tbody per casella: riga e messaggi restano sulla stessa pagina
      return `<tbody class="mb">${main}${notes}</tbody>`;
    })
    .join('')}
</table>

<section class="foot">
  <div>
    <h2 style="margin-top:0">Come leggere il report</h2>
    <p>L’occupazione è calcolata sulla quota di invio e ricezione della casella; gli Elementi ripristinabili hanno una quota separata. Per gli archivi auto-expanding è calcolata sul limite massimo di 1,5 TB.</p>
    <p>L’archiviazione è eseguita da Microsoft (Managed Folder Assistant) almeno una volta ogni 7 giorni: «Ultima elaborazione» indica l’ultimo passaggio completato e quanti elementi ha spostato in archivio. Le caselle sotto i 10 MB non vengono elaborate.</p>
    <p>Una casella condivisa senza licenza può arrivare a 50 GB e non può avere l’archivio: oltre serve Exchange Online Plan 2, per l’archivio Plan 2 o Exchange Online Archiving.</p>
    ${r.notes.length ? `<p style="margin-top:10px"><b>Note sulla rilevazione</b></p><ul class="cnotes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
  </div>
  <div>
    <h2 style="margin-top:0">Legenda</h2>
    <ul class="legend">
      <li>${icon('crit')}<span><b>Critico</b> — da sistemare subito: casella o archivio pieni, archiviazione disattivata, licenza mancante.</span></li>
      <li>${icon('warn')}<span><b>Attenzione</b> — occupazione oltre il ${t.warn}%, archiviazione ferma da oltre ${t.elcMaxDays} giorni, inoltro esterno.</span></li>
      <li>${icon('info')}<span><b>Info</b> — da sapere, nessun intervento urgente.</span></li>
      <li>${icon('ok')}<span><b>OK</b> — nessun problema rilevato.</span></li>
    </ul>
    <p style="margin-top:8px">Soglie: attenzione ≥ ${t.warn}%, critico ≥ ${t.crit}%. Rilevazione in sola lettura da Exchange Online e Microsoft Graph.</p>
  </div>
</section>
</body></html>`;
}
