// Parti comuni dei report PDF (caselle, licenze, tenant): stile, intestazione, icone e formati.
// HTML autonomo da stampare (main/pdf.ts lo passa a printToPDF). Tema chiaro da carta, colori freddi dell'app.
import type { Severity } from './mailboxes';
import { brandMark } from './brand-mark';

export interface ReportClient {
  name: string;
  tenantName?: string;
  tenantDomain?: string;
  tenantId?: string;
}

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const SEV_LABEL: Record<Severity, string> = { crit: 'Critico', warn: 'Attenzione', info: 'Info', ok: 'OK' };

/** Icone di stato: forma diversa per ogni stato, leggibili anche stampate in bianco e nero. */
export function icon(sev: Severity | 'nd', size = 12): string {
  const a = `width="${size}" height="${size}" viewBox="0 0 16 16" class="ico ico--${sev}" aria-hidden="true"`;
  switch (sev) {
    case 'crit':
      return `<svg ${a}><circle cx="8" cy="8" r="7.2" fill="currentColor"/><rect x="7.1" y="3.6" width="1.8" height="5.6" rx=".9" fill="#fff"/><circle cx="8" cy="11.6" r="1.05" fill="#fff"/></svg>`;
    case 'warn':
      return `<svg ${a}><path d="M8 1.2 15.2 14H.8Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><rect x="7.15" y="5.4" width="1.7" height="4.6" rx=".85" fill="#fff"/><circle cx="8" cy="11.9" r=".95" fill="#fff"/></svg>`;
    case 'info':
      return `<svg ${a}><circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="7.2" y="6.9" width="1.6" height="5" rx=".8" fill="currentColor"/><circle cx="8" cy="4.7" r="1" fill="currentColor"/></svg>`;
    case 'nd':
      return `<svg ${a}><circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.4 2"/><rect x="4.6" y="7.2" width="6.8" height="1.6" rx=".8" fill="currentColor"/></svg>`;
    default:
      return `<svg ${a}><circle cx="8" cy="8" r="7.2" fill="currentColor"/><path d="m4.7 8.3 2.2 2.2 4.4-4.6" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
}

/** Indirizzo email che, se non ci sta, va a capo dopo la «@» e mai a metà parola. */
export const addr = (s: unknown) => esc(s).replace('@', '@<wbr>');

export function size(b: number | null | undefined): string {
  if (b == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = b;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) (v /= 1024), i++;
  return `${v.toLocaleString('it-IT', { maximumFractionDigits: i >= 3 && v < 10 ? 1 : 0 })} ${u[i]}`;
}
export const pct = (p: number | null) => (p == null ? '—' : `${p.toLocaleString('it-IT', { maximumFractionDigits: p < 10 ? 1 : 0 })}%`);
export const date = (iso: string, withTime = true) =>
  new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });

/** Indicatore della griglia in alto: etichetta, valore, nota, tono. */
export const kpi = (label: string, value: string, note = '', tone = '') =>
  `<div class="kpi${tone ? ` kpi--${tone}` : ''}"><div class="eyebrow">${label}</div><div class="kpi__v">${value}</div><div class="kpi__n">${note}</div></div>`;

/** Stile di tutti i report. */
export const REPORT_CSS = `:root{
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
.ico--crit{color:var(--crit)}.ico--warn{color:var(--warn)}.ico--info{color:var(--info)}.ico--ok{color:var(--ok)}.ico--nd{color:var(--ink-3)}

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
.lead{margin:-4px 0 10px;color:var(--ink-2);font-size:11px;break-after:avoid}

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
.det .who span{display:block;font:400 9.5px/1.35 var(--mono);color:var(--ink-3);overflow-wrap:normal;word-break:normal}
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
.pols{display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:start;margin-bottom:8px}
.pol{border:1px solid var(--rule);border-radius:7px;padding:10px 11px 6px;break-inside:avoid}
.pols-other{margin:0 0 4px;color:var(--ink-3);font-size:10px}
.pol header{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
.pol h4{margin:0;font:650 12.5px/1.2 var(--display);letter-spacing:-.01em}
.pol header .mut{font-size:9.5px;white-space:nowrap}
.pol__rule{margin:4px 0 6px;font-weight:600;color:var(--ink-2)}
.pol__rule.is-on{color:var(--accent)}
.pol ul{margin:0;padding:0;list-style:none}
.pol li{display:flex;justify-content:space-between;gap:10px;padding:3.5px 0 3.5px 9px;border-top:1px solid var(--rule-2);position:relative;font-size:10px;line-height:1.35}
.pol li.is-pers{display:block;color:var(--ink-2)}
.pol li::before{content:"";position:absolute;left:0;top:8.5px;width:4px;height:4px;border-radius:50%;background:#b6c1d0}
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
`;

/** Intestazione: marchio e tipo di report, nome del cliente, tenant, data della rilevazione. */
export function reportHeader({ client, kicker, takenAt, generatedAt }: { client: ReportClient; kicker: string; takenAt: string; generatedAt: Date }): string {
  return `<header class="head">
  <div class="head__row">
    <div>
      <div class="brand">${brandMark(26, 'hm')}<b>Gestione</b><i>365</i><span class="eyebrow" style="margin-left:6px">${esc(kicker)}</span></div>
      <h1>${esc(client.name)}</h1>
      <div class="meta">${client.tenantName && client.tenantName !== client.name ? `${esc(client.tenantName)} · ` : ''}<span class="num">${esc(client.tenantDomain ?? '')}</span>${
        client.tenantId ? ` · tenant <span class="num">${esc(client.tenantId)}</span>` : ''
      }</div>
    </div>
    <div class="when"><div class="eyebrow">Dati rilevati</div><span class="num">${date(takenAt, false)}</span><span>alle ${new Date(takenAt).toLocaleTimeString('it-IT', {
      hour: '2-digit',
      minute: '2-digit',
    })} · report del ${date(generatedAt.toISOString(), false)}</span></div>
  </div>
</header>`;
}

/** Documento completo: titolo, font, stile comune più quello del report, corpo. */
export function reportPage({ title, fontCss = '', css = '', body }: { title: string; fontCss?: string; css?: string; body: string }): string {
  return `<!DOCTYPE html>
<html lang="it"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<style>
${fontCss}
${REPORT_CSS}
${css}
</style></head>
<body>
${body}
</body></html>`;
}
