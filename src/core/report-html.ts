// Report PDF delle caselle di un cliente: HTML autonomo da stampare (main/pdf.ts lo passa a printToPDF).
// Erede del report HTML di legacy/Report-M365Mailbox.ps1, con gli stessi contenuti e quelli nuovi.
// Tema chiaro da carta, colori freddi dell'app. TypeScript puro: niente Electron.
import type { MailboxReport, MailboxRow, PolicyView, Severity, Thresholds } from './mailboxes';
import type { Trend } from './trend';
import { DEFAULT_THRESHOLDS } from './mailboxes';
import { brandMark } from './brand-mark';

export interface ReportClient {
  name: string;
  tenantName?: string;
  tenantDomain?: string;
  tenantId?: string;
}

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const SEV_LABEL: Record<Severity, string> = { crit: 'Critico', warn: 'Attenzione', info: 'Info', ok: 'OK' };

/** Icone di stato: forma diversa per ogni stato, leggibili anche stampate in bianco e nero. */
function icon(sev: Severity, size = 12): string {
  const a = `width="${size}" height="${size}" viewBox="0 0 16 16" class="ico ico--${sev}" aria-hidden="true"`;
  switch (sev) {
    case 'crit':
      return `<svg ${a}><circle cx="8" cy="8" r="7.2" fill="currentColor"/><rect x="7.1" y="3.6" width="1.8" height="5.6" rx=".9" fill="#fff"/><circle cx="8" cy="11.6" r="1.05" fill="#fff"/></svg>`;
    case 'warn':
      return `<svg ${a}><path d="M8 1.2 15.2 14H.8Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><rect x="7.15" y="5.4" width="1.7" height="4.6" rx=".85" fill="#fff"/><circle cx="8" cy="11.9" r=".95" fill="#fff"/></svg>`;
    case 'info':
      return `<svg ${a}><circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="7.2" y="6.9" width="1.6" height="5" rx=".8" fill="currentColor"/><circle cx="8" cy="4.7" r="1" fill="currentColor"/></svg>`;
    default:
      return `<svg ${a}><circle cx="8" cy="8" r="7.2" fill="currentColor"/><path d="m4.7 8.3 2.2 2.2 4.4-4.6" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
}

function size(b: number | null | undefined): string {
  if (b == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = b;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) (v /= 1024), i++;
  return `${v.toLocaleString('it-IT', { maximumFractionDigits: i >= 3 && v < 10 ? 1 : 0 })} ${u[i]}`;
}
const pct = (p: number | null) => (p == null ? '—' : `${p.toLocaleString('it-IT', { maximumFractionDigits: p < 10 ? 1 : 0 })}%`);
const date = (iso: string, withTime = true) =>
  new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });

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

function policyCard(p: PolicyView): string {
  const order = (type: string) => (type === 'All' ? 0 : type === 'Personal' ? 2 : 1);
  const tags = [...p.tags].sort((a, b) => order(a.type) - order(b.type) || (a.days ?? 99999) - (b.days ?? 99999));
  const rule = p.defaultArchive.length
    ? `Sposta in archivio ${p.defaultArchive.map((t) => (t.days ? `dopo ${t.days} giorni` : 'mai')).join(', ')}`
    : 'Nessuno spostamento automatico in archivio per anzianità';
  return `<article class="pol">
    <header><h4>${esc(p.name)}</h4><span class="mut">${p.isDefault ? '<span class="chip">predefinita</span> ' : ''}${
      p.mailboxCount ? `${p.mailboxCount} ${p.mailboxCount === 1 ? 'casella' : 'caselle'}` : 'non assegnata'
    }</span></header>
    <p class="pol__rule${p.defaultArchive.length ? ' is-on' : ''}">${esc(rule)}</p>
    <ul>${tags
      .map((t) =>
        t.found
          ? `<li class="${t.action === 'MoveToArchive' && t.enabled ? 'is-arch' : ''}"><span><b>${esc(TAG_TYPE[t.type] ?? t.type)}</b> · ${esc(
              TAG_ACTION[t.action] ?? t.action,
            )}<br><span class="mut">${esc(t.name)}</span></span><span class="num">${t.days ? `${t.days} gg` : 'mai'}</span></li>`
          : `<li class="is-miss"><span class="t-warn">Tag «${esc(t.name)}» non trovato</span></li>`,
      )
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

  const kpi = (label: string, value: string, note = '', tone = '') =>
    `<div class="kpi${tone ? ` kpi--${tone}` : ''}"><div class="eyebrow">${label}</div><div class="kpi__v">${value}</div><div class="kpi__n">${note}</div></div>`;

  return `<!DOCTYPE html>
<html lang="it"><head><meta charset="utf-8">
<title>${esc(client.name)} — Report caselle ${date(r.takenAt, false)}</title>
<style>
${fontCss}
:root{
  --ink:#0b1424;--ink-2:#384659;--ink-3:#5b6b82;--rule:#d3dbe6;--rule-2:#e6ebf2;--tint:#f2f5f9;
  --accent:#0b63f6;--accent-2:#0891b2;--grad:linear-gradient(100deg,#0b63f6,#0891b2);
  --ok:#0f8a66;--warn:#b86e00;--crit:#d0213f;--info:#3b5bdb;
  --display:"Bricolage Grotesque Variable","Avenir Next",Helvetica,sans-serif;
  --ui:"Hanken Grotesk Variable","Helvetica Neue",Helvetica,sans-serif;
  --mono:"IBM Plex Mono",Menlo,monospace;
}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
html,body{margin:0;background:#fff;color:var(--ink);font:400 12px/1.45 var(--ui)}
.eyebrow{font:500 8.5px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--ink-3)}
.mut{color:var(--ink-3)}
.num{font-family:var(--mono);font-variant-numeric:tabular-nums}
.t-warn{color:var(--warn)}
.ico{display:inline-block;vertical-align:-2px;flex-shrink:0}
.ico--crit{color:var(--crit)}.ico--warn{color:var(--warn)}.ico--info{color:var(--info)}.ico--ok{color:var(--ok)}

/* intestazione */
.head{position:relative;padding:0 0 16px;margin-bottom:16px;border-bottom:1px solid var(--rule)}
.head::before{content:"";display:block;height:3px;border-radius:3px;background:var(--grad);margin-bottom:14px}
.head__row{display:flex;justify-content:space-between;align-items:flex-end;gap:20px}
.brand{display:flex;align-items:center;gap:7px}
.brand .mark{margin-right:3px}
.brand b{font:700 14px/1 var(--display);letter-spacing:-.02em}
.brand i{font:600 9px/1 var(--mono);font-style:normal;padding:3px 4.5px 2.5px;border-radius:3px;background:var(--accent);color:#fff}
h1{margin:12px 0 0;font:700 34px/1.02 var(--display);font-variation-settings:"opsz" 96;letter-spacing:-.04em}
.meta{margin-top:7px;color:var(--ink-2);font-size:11px}
.meta .num{font-size:9.5px;white-space:nowrap}
.when{text-align:right}
.when .num{display:block;font-size:20px;font-weight:600;letter-spacing:-.03em;margin-top:5px}
.when span{color:var(--ink-3);font-size:10px;white-space:nowrap}

/* verdetto */
.verdict{display:grid;grid-template-columns:22px 1fr;gap:10px;align-items:start;padding:12px 14px;border-radius:8px;background:var(--tint);border:1px solid var(--rule-2);margin-bottom:14px}
.verdict--crit{box-shadow:inset 3px 0 0 var(--crit)}.verdict--warn{box-shadow:inset 3px 0 0 var(--warn)}.verdict--ok{box-shadow:inset 3px 0 0 var(--ok)}
.verdict b{display:block;font:650 17px/1.2 var(--display);letter-spacing:-.02em}
.verdict p{margin:3px 0 0;color:var(--ink-2)}

/* indicatori */
.kpis{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--rule);border-radius:8px;overflow:hidden;margin-bottom:20px;position:relative}
.kpis::before{content:"";position:absolute;inset:0 0 auto 0;height:2px;background:var(--grad)}
.kpi{padding:11px 13px 10px;border-left:1px solid var(--rule-2);border-top:1px solid var(--rule-2)}
.kpi:nth-child(4n+1){border-left:0}.kpi:nth-child(-n+4){border-top:0}
.kpi__v{font:600 22px/1 var(--mono);letter-spacing:-.04em;margin-top:8px}
.kpi__n{font-size:10px;color:var(--ink-3);margin-top:5px;min-height:13px}
.kpi--crit .kpi__v{color:var(--crit)}.kpi--warn .kpi__v{color:var(--warn)}.kpi--ok .kpi__v{color:var(--ok)}

/* sezioni */
h2{display:flex;align-items:baseline;gap:8px;margin:24px 0 10px;font:650 16px/1.2 var(--display);letter-spacing:-.02em;break-after:avoid}
h2 .eyebrow{color:var(--accent)}
.lead{margin:-4px 0 10px;color:var(--ink-2);font-size:11px}

/* da sistemare */
.fix{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.fix__item{border:1px solid var(--rule);border-radius:7px;padding:9px 11px;break-inside:avoid}
.fix__item header{display:flex;align-items:center;gap:6px}
.fix__item header b{font-weight:650;font-size:12px}
.fix__addr{font:400 10px/1.3 var(--mono);color:var(--ink-3);margin:2px 0 6px 18px}
.fix__item ul{margin:0;padding:0 0 0 18px;list-style:none}
.fix__item li{position:relative;margin:3px 0;color:var(--ink-2);font-size:10.5px}
.fix__item li .ico{position:absolute;left:-16px;top:1px}

/* tabelle */
table{width:100%;border-collapse:collapse}
thead{display:table-header-group}
th{white-space:nowrap;text-align:left;font:500 8.5px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--ink-3);padding:7px 6px;border-bottom:1px solid var(--rule);background:var(--tint)}
td{padding:7px 6px;border-bottom:1px solid var(--rule-2);vertical-align:top}
tr,tbody.mb{break-inside:avoid}
.kv td:first-child{width:46%;color:var(--ink-2)}
.kv td:last-child{font-weight:600}
.det td{font-size:10.5px}
.det .who b{display:block;font-weight:650;font-size:11px}
.det .who span{display:block;font:400 10px/1.35 var(--mono);color:var(--ink-3);overflow-wrap:anywhere}
.det .who .kind{font:400 10px/1.35 var(--ui);color:var(--ink-2);margin-top:2px;display:block;overflow-wrap:normal}
.det tr.has-notes td{border-bottom:0;padding-bottom:3px}
.det tr.notes td{padding-top:0;padding-bottom:8px}
.notes ul{margin:0;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:3px 14px}
.notes li{font-size:10px;color:var(--ink-2);display:flex;gap:5px;align-items:baseline}
.use{min-width:0}
.use__top{display:flex;gap:5px;align-items:baseline;white-space:nowrap}
.use__top b{font:600 11px/1 var(--mono)}
.use__top span{font:400 9.5px/1 var(--mono);color:var(--ink-3)}
.bar{display:block;height:3.5px;border-radius:3px;background:#e3e8ef;overflow:hidden;margin-top:4px}
.bar i{display:block;height:100%;border-radius:inherit;background:var(--accent)}
.bar--warn i{background:var(--warn)}.bar--crit i{background:var(--crit)}
.chip{display:inline-block;font:500 8px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;padding:2px 4px 1.5px;border-radius:3px;border:1px solid var(--rule);color:var(--ink-3);vertical-align:1px}

/* policy */
.pols{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.pol{border:1px solid var(--rule);border-radius:7px;padding:10px 11px 6px;break-inside:avoid}
.pol header{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.pol h4{margin:0;font:650 12.5px/1.2 var(--display);letter-spacing:-.01em}
.pol header .mut{font-size:9.5px;white-space:nowrap}
.pol__rule{margin:4px 0 6px;font-weight:600;color:var(--ink-2)}
.pol__rule.is-on{color:var(--accent)}
.pol ul{margin:0;padding:0;list-style:none}
.pol li{display:flex;justify-content:space-between;gap:10px;padding:5px 0 5px 9px;border-top:1px solid var(--rule-2);position:relative;font-size:10px}
.pol li::before{content:"";position:absolute;left:0;top:10px;width:4px;height:4px;border-radius:50%;background:#b6c1d0}
.pol li.is-arch::before{background:var(--accent)}
.pol li.is-miss::before{background:var(--warn)}
.pol li .num{font-size:9.5px;color:var(--ink-2);white-space:nowrap}
.pol li.is-arch .num{color:var(--accent);font-weight:600}

/* note e legenda */
.foot{margin-top:18px;display:grid;grid-template-columns:1.3fr 1fr;gap:16px;break-inside:avoid}
.foot p{margin:0 0 6px;color:var(--ink-2);font-size:10px}
.legend{list-style:none;margin:0;padding:0}
.legend li{display:flex;gap:7px;align-items:baseline;margin:0 0 5px;font-size:10px;color:var(--ink-2)}
.cnotes{margin:0;padding:0 0 0 14px;color:var(--ink-2);font-size:10px}
.cnotes li{margin-bottom:3px}
.keep{break-inside:avoid}
</style></head>
<body>
<header class="head">
  <div class="head__row">
    <div>
      <div class="brand">${brandMark(26, 'hm')}<b>Gestione</b><i>365</i><span class="eyebrow" style="margin-left:6px">Report caselle e archiviazione</span></div>
      <h1>${esc(client.name)}</h1>
      <div class="meta">${client.tenantName && client.tenantName !== client.name ? `${esc(client.tenantName)} · ` : ''}<span class="num">${esc(client.tenantDomain ?? '')}</span>${
        client.tenantId ? ` · tenant <span class="num">${esc(client.tenantId)}</span>` : ''
      }</div>
    </div>
    <div class="when"><div class="eyebrow">Dati rilevati</div><span class="num">${date(r.takenAt, false)}</span><span>alle ${new Date(r.takenAt).toLocaleTimeString('it-IT', {
      hour: '2-digit',
      minute: '2-digit',
    })} · report del ${date(generatedAt.toISOString(), false)}</span></div>
  </div>
</header>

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
<div class="fix__addr">${esc(x.address)}</div>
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
<div class="pols">${pols.map(policyCard).join('')}</div>`
    : ''
}

<h2><span class="eyebrow">${flagged.length ? '04' : '03'}</span>Dettaglio caselle</h2>
<table class="det">
  <colgroup><col style="width:4%"><col style="width:29%"><col style="width:16%"><col style="width:16%"><col style="width:20%"><col style="width:15%"></colgroup>
  <thead><tr><th></th><th>Casella</th><th>Principale</th><th>Archivio</th><th>Policy · regola</th><th>Elaborato</th></tr></thead>
  ${rows
    .map((x) => {
      const kind = [x.type === 'shared' ? 'Condivisa' : 'Utente', x.license?.label && x.license.label !== 'nessuna licenza Exchange' ? x.license.label : x.type === 'shared' ? 'senza licenza' : x.license?.label]
        .filter(Boolean)
        .join(' · ');
      const main = `<tr class="${x.issues.length ? 'has-notes' : ''}">
      <td title="${SEV_LABEL[x.status]}">${icon(x.status)}</td>
      <td class="who"><b>${esc(x.name)}</b><span>${esc(x.address)}</span><span class="kind">${esc(kind)}${x.forwarding ? ` · inoltro ${x.forwarding.external ? 'esterno' : 'interno'}` : ''}</span></td>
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
