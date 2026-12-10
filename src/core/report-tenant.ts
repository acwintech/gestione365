// Report PDF di licenze e di sicurezza/configurazione del tenant: stessi dati delle schede Licenze e Tenant,
// stessa grafica del report delle caselle (report-base.ts). TypeScript puro: niente Electron.
import type { Severity } from './mailboxes';
import type { LicenseReport, LicensedUser, SkuRow } from './license-report';
import type { Check, TenantData } from './tenant';
import { CHECK_GROUPS, CHECK_STATUS_LABEL } from './tenant';
import type { CellStatus, DnsCell } from './dns';
import { type ReportClient, addr, date, esc, icon, kpi, reportHeader, reportPage } from './report-base';

const euro = (n: number | null) => (n == null ? '—' : `${n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`);
const n = (v: number) => v.toLocaleString('it-IT');
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;

/** Stile in più dei due report: card «da sistemare», tabelle, controlli e DNS. */
const CSS = `
.fix{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.fix__item{border:1px solid var(--rule);border-radius:7px;padding:9px 11px;break-inside:avoid}
.fix__item header{display:flex;align-items:center;gap:6px}
.fix__item header b{font-weight:650;font-size:12px}
.fix__addr{font:400 10px/1.3 var(--mono);color:var(--ink-3);margin:2px 0 6px 18px}
.fix__item ul{margin:0;padding:0 0 0 18px;list-style:none}
.fix__item li{position:relative;margin:3px 0;color:var(--ink-2);font-size:10.5px}
.fix__item li .ico{position:absolute;left:-16px;top:1px}
.tbl td{font-size:10.5px}
.tbl td.r,.tbl th.r{text-align:right}
.tbl .who b{display:block;font-weight:650;font-size:11px}
.tbl .who > span{display:block;font:400 9.5px/1.35 var(--mono);color:var(--ink-3);overflow-wrap:normal}
.tbl .who b .chip{margin-left:4px;font-weight:500}
.sub{display:block;font-size:9.5px;color:var(--ink-3);margin-top:2px;font-weight:400}
.tbl tfoot td{font-weight:650;border-bottom:0;border-top:1px solid var(--rule)}
.tbl tr.free td{color:var(--ink-3)}
.issues{margin:4px 0 0;padding:0;list-style:none}
.issues li{display:flex;gap:5px;align-items:baseline;font-size:10px;color:var(--ink-2);margin-top:2px}
.issues li.acc{opacity:.65}
.chk{table-layout:fixed}
.chk td{font-size:10.5px}
.chk td.t b{font-weight:650}
.chk td.v{font-weight:600;white-space:nowrap}
.chk .det{display:block;color:var(--ink-2);font-size:10px;margin-top:2px;font-weight:400}
.chk .items{margin:4px 0 0;padding:0;list-style:none;font:400 9.5px/1.4 var(--mono);color:var(--ink-3);columns:2;column-gap:14px}
.chk .items li{break-inside:avoid;overflow-wrap:anywhere}
.chk .items--long{columns:1;font:400 10px/1.4 var(--ui);color:var(--ink-2)}
.chk .items--long li{margin-bottom:2px}
.chk tr.acc td{opacity:.6}
.grp{break-inside:avoid-page}
.v--crit{color:var(--crit)}.v--warn{color:var(--warn)}.v--ok{color:var(--ok)}.v--nd{color:var(--ink-3)}
.dns td{font-size:10.5px;vertical-align:top}
.dns .cell{display:flex;gap:5px;align-items:baseline;white-space:nowrap}
.dns{table-layout:fixed}
.dns tr.why td{padding-top:0;border-bottom:1px solid var(--rule-2)}
.dns tr.has-why td{border-bottom:0}
.score{display:flex;align-items:baseline;gap:6px}
`;

function verdictBox(sev: Severity, title: string, text: string): string {
  return `<section class="verdict verdict--${sev}">${icon(sev, 20)}<div><b>${esc(title)}</b><p>${esc(text)}</p></div></section>`;
}

function foot(notes: string[], legend: string, how: string[]): string {
  return `<section class="foot">
  <div>
    <h2 style="margin-top:0">Come leggere il report</h2>
    ${how.map((p) => `<p>${p}</p>`).join('')}
    ${notes.length ? `<p style="margin-top:10px"><b>Note sulla rilevazione</b></p><ul class="cnotes">${notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
  </div>
  <div>
    <h2 style="margin-top:0">Legenda</h2>
    <ul class="legend">${legend}</ul>
    <p style="margin-top:8px">Rilevazione in sola lettura da Microsoft Graph, Exchange Online e DNS pubblici.</p>
  </div>
</section>`;
}

// ---------------------------------------------------------------- licenze

function skuRenewal(k: SkuRow): string {
  const subs = k.subscriptions.filter((s) => s.next).sort((a, b) => (a.next! < b.next! ? -1 : 1));
  if (!subs.length) return '<span class="mut">—</span>';
  const s = subs[0];
  const days = s.daysLeft;
  const when = days == null ? '' : days < 0 ? `scaduto da ${-days} gg` : days === 0 ? 'oggi' : `tra ${days} gg`;
  return `<span class="num${days != null && days <= 30 ? ' t-warn' : ''}">${date(s.next!, false)}</span>${when ? `<span class="sub">${when}${s.trial ? ' · prova' : ''}</span>` : ''}`;
}

function issuesList(issues: { sev: Exclude<Severity, 'ok'>; text: string; accepted?: { note: string } }[]): string {
  if (!issues.length) return '';
  return `<ul class="issues">${issues
    .map((i) => (i.accepted ? `<li class="acc">${icon('ok', 9)}${esc(i.text)} — accettato: ${esc(i.accepted.note)}</li>` : `<li>${icon(i.sev, 9)}${esc(i.text)}</li>`))
    .join('')}</ul>`;
}

function userRow(u: LicensedUser, activity: LicenseReport['activity'], priced: boolean): string {
  const tags = [!u.enabled && 'disattivato', u.guest && 'ospite', u.shared && 'condivisa'].filter(Boolean).map((t) => `<span class="chip">${t}</span>`).join(' ');
  const seen = activity === 'none' ? '' : `<td>${u.lastSeen ? `<span class="num${u.daysInactive != null && u.daysInactive >= 90 ? ' t-warn' : ''}">${date(u.lastSeen, false)}</span>` : '<span class="mut">mai</span>'}</td>`;
  return `<tbody class="mb"><tr>
    <td>${icon(u.status)}</td>
    <td class="who"><b>${esc(u.name)} ${tags}</b><span>${addr(u.upn)}</span></td>
    <td>${u.skus.map((k) => `<span class="${k.free ? 'mut' : ''}">${esc(k.name)}</span>`).join('<br>')}${issuesList(u.issues)}</td>
    ${seen}
    ${priced ? `<td class="r num">${euro(u.monthly)}</td>` : ''}
  </tr></tbody>`;
}

export function licensesReportHtml(opts: { client: ReportClient; data: TenantData; fontCss?: string; generatedAt?: Date }): string {
  const { client, data, fontCss = '', generatedAt = new Date() } = opts;
  const r = data.licenses;
  const s = r.summary;
  const paid = r.skus.filter((k) => !k.free);
  const free = r.skus.filter((k) => k.free);
  const priced = s.monthly != null;
  const flagged = [
    ...r.skus.filter((k) => (k.status === 'crit' || k.status === 'warn') && k.issues.some((i) => !i.accepted)).map((k) => ({ status: k.status, name: k.name, sub: k.part, issues: k.issues })),
    ...r.users.filter((u) => (u.status === 'crit' || u.status === 'warn') && u.issues.some((i) => !i.accepted)).map((u) => ({ status: u.status, name: u.name, sub: u.upn, issues: u.issues })),
  ].sort((a, b) => (a.status === b.status ? 0 : a.status === 'crit' ? -1 : 1));

  const v: [Severity, string, string] = s.crit
    ? ['crit', `${plural(s.crit, 'problema da sistemare', 'problemi da sistemare')}`, `${s.warn ? `e ${plural(s.warn, 'avviso', 'avvisi')}. ` : ''}Il dettaglio è qui sotto.`]
    : s.warn
      ? ['warn', 'Nessun problema critico', `${plural(s.warn, 'avviso', 'avvisi')} su abbonamenti e assegnazioni: il dettaglio è qui sotto.`]
      : ['ok', 'Licenze in regola', 'Abbonamenti attivi e assegnazioni senza sprechi né errori.'];

  let sec = 0;
  const h2 = (t: string) => `<h2><span class="eyebrow">${String(++sec).padStart(2, '0')}</span>${t}</h2>`;
  const activityLabel = r.activity === 'signin' ? 'Ultimo accesso' : 'Ultima attività posta';
  const users = [...r.users].sort((a, b) => {
    const rank: Record<Severity, number> = { crit: 3, warn: 2, info: 1, ok: 0 };
    return rank[b.status] - rank[a.status] || a.name.localeCompare(b.name, 'it');
  });

  const body = `${reportHeader({ client, kicker: 'Report licenze', takenAt: data.takenAt, generatedAt })}
${verdictBox(...v)}
<section class="kpis">
  ${kpi('Abbonamenti', n(s.subscriptions), 'a pagamento')}
  ${kpi('Licenze', n(s.total), `${n(s.assigned)} assegnate`)}
  ${kpi('Libere', n(s.available), 'pagate e non assegnate', s.available ? 'warn' : 'ok')}
  ${kpi('Sprecate', n(s.wasted), 'utenti disattivati o inattivi', s.wasted ? 'warn' : 'ok')}
  ${kpi('Utenti con licenza', n(s.users))}
  ${kpi('Spesa al mese', priced ? euro(s.monthly) : '—', priced ? (s.unpriced ? `${s.unpriced} abbonamenti senza prezzo` : 'listino inserito a mano') : 'prezzi non inseriti')}
  ${kpi('Spreco al mese', priced ? euro(s.monthlyWaste) : '—', 'libere e sprecate', priced && s.monthlyWaste ? 'warn' : '')}
  ${kpi('Segnalazioni', n(s.crit + s.warn), s.accepted ? `${s.accepted} accettate con nota` : 'critiche e avvisi', s.crit ? 'crit' : s.warn ? 'warn' : 'ok')}
</section>

${
  flagged.length
    ? `${h2('Da sistemare')}
<p class="lead">Abbonamenti e utenti con un problema o uno spreco. Le soluzioni tipiche: togliere la licenza agli account disattivati, ridurre le licenze libere al prossimo rinnovo, correggere le assegnazioni in errore.</p>
<div class="fix">${flagged
        .map(
          (x) => `<div class="fix__item"><header>${icon(x.status)}<b>${esc(x.name)}</b></header><div class="fix__addr">${addr(x.sub)}</div>
<ul>${x.issues.filter((i) => !i.accepted).map((i) => `<li>${icon(i.sev, 10)}${esc(i.text)}</li>`).join('')}</ul></div>`,
        )
        .join('')}</div>`
    : ''
}

${h2('Abbonamenti')}
<p class="lead">Licenze a pagamento del tenant: quante, quante assegnate e libere, prossimo rinnovo o scadenza. Microsoft non distingue tra rinnovo e scadenza: per gli abbonamenti senza rinnovo automatico la data è la fine.</p>
<table class="tbl">
  <colgroup><col style="width:4%"><col style="width:${priced ? 34 : 46}%"><col style="width:9%"><col style="width:10%"><col style="width:9%"><col style="width:${priced ? 14 : 22}%">${priced ? '<col style="width:9%"><col style="width:11%">' : ''}</colgroup>
  <thead><tr><th></th><th>Abbonamento</th><th class="r">Totale</th><th class="r">Assegnate</th><th class="r">Libere</th><th>Rinnovo</th>${priced ? '<th class="r">Prezzo</th><th class="r">Al mese</th>' : ''}</tr></thead>
  ${paid
    .map(
      (k) => `<tbody class="mb"><tr>
    <td>${icon(k.status)}</td>
    <td><b>${esc(k.name)}</b><span class="sub num">${esc(k.part)}${k.suspended ? ` · ${k.suspended} sospese` : ''}${k.warning ? ` · ${k.warning} in tolleranza` : ''}</span>${issuesList(k.issues)}</td>
    <td class="r num">${n(k.total)}</td><td class="r num">${n(k.assigned)}</td><td class="r num${k.available ? ' t-warn' : ''}">${n(k.available)}</td>
    <td>${skuRenewal(k)}</td>
    ${priced ? `<td class="r num">${euro(k.price)}</td><td class="r num">${euro(k.monthly)}</td>` : ''}
  </tr></tbody>`,
    )
    .join('')}
  ${priced ? `<tfoot><tr><td></td><td>Totale</td><td class="r num">${n(s.total)}</td><td class="r num">${n(s.assigned)}</td><td class="r num">${n(s.available)}</td><td></td><td></td><td class="r num">${euro(s.monthly)}</td></tr></tfoot>` : ''}
</table>
${free.length ? `<p class="lead" style="margin-top:8px">Abbonamenti gratuiti o di prova, esclusi dai conti: ${free.map((k) => esc(k.name)).join(', ')}.</p>` : ''}

${
  r.sharedNeedingLicense.length
    ? `${h2('Condivise che richiedono una licenza')}
<table class="tbl"><thead><tr><th></th><th>Casella</th><th>Motivo</th></tr></thead>
${r.sharedNeedingLicense.map((x) => `<tr><td>${icon('warn')}</td><td class="who"><b>${esc(x.name)}</b><span>${esc(x.address)}</span></td><td>${esc(x.text)}</td></tr>`).join('')}
</table>`
    : ''
}

${h2('Utenti con licenza')}
<table class="tbl">
  <colgroup><col style="width:4%"><col style="width:44%"><col>${r.activity === 'none' ? '' : '<col style="width:15%">'}${priced ? '<col style="width:11%">' : ''}</colgroup>
  <thead><tr><th></th><th>Utente</th><th>Licenze</th>${r.activity === 'none' ? '' : `<th>${activityLabel}</th>`}${priced ? '<th class="r">Al mese</th>' : ''}</tr></thead>
  ${users.map((u) => userRow(u, r.activity, priced)).join('')}
</table>

${foot(
  r.notes,
  `<li>${icon('crit')}<span><b>Critico</b> — licenze esaurite, assegnazione in errore, abbonamento sospeso o scaduto.</span></li>
   <li>${icon('warn')}<span><b>Attenzione</b> — licenze libere o sprecate, rinnovo entro 30 giorni, abbonamento in tolleranza.</span></li>
   <li>${icon('info')}<span><b>Info</b> — da sapere, nessun intervento urgente.</span></li>
   <li>${icon('ok')}<span><b>OK</b> — nessun problema rilevato.</span></li>`,
  [
    'Le licenze «libere» sono pagate ma non assegnate a nessuno; quelle «sprecate» sono assegnate a utenti disattivati o che non accedono da 90 giorni.',
    ...(r.activity === 'signin'
      ? ['L’ultimo accesso viene da Entra ID (richiede Entra ID P1).']
      : r.activity === 'mailbox'
        ? ['Senza Entra ID P1 l’ultimo accesso non è disponibile: si usa l’ultima attività della casella di posta dal report di utilizzo di Microsoft 365.']
        : []),
    priced ? 'Prezzi al mese per licenza inseriti a mano nell’app: spesa e spreco sono stime.' : 'Nessun prezzo inserito: spesa e spreco al mese non sono calcolati.',
  ],
)}`;
  return reportPage({ title: `${client.name} — Report licenze ${date(data.takenAt, false)}`, fontCss, css: CSS, body });
}

// ---------------------------------------------------------------- tenant

function checkRow(c: Check): string {
  const long = c.items.some((x) => x.length > 48);
  const items = c.items.length ? `<ul class="items${long ? ' items--long' : ''}">${c.items.slice(0, 24).map((x) => `<li>${esc(x)}</li>`).join('')}${c.items.length > 24 ? `<li>… e altri ${c.items.length - 24}</li>` : ''}</ul>` : '';
  return `<tbody class="mb"><tr class="${c.accepted ? 'acc' : ''}">
    <td>${icon(c.accepted ? 'ok' : c.status)}</td>
    <td class="t"><b>${esc(c.title)}</b>${c.detail ? `<span class="det">${esc(c.detail)}</span>` : ''}${c.accepted ? `<span class="det">Accettato: ${esc(c.accepted.note)}</span>` : ''}${items}</td>
    <td class="v v--${c.accepted ? '' : c.status}">${esc(c.value)}</td>
  </tr></tbody>`;
}

function dnsCell(c: DnsCell): string {
  return `<span class="cell">${icon(c.status, 10)}<span class="v--${c.status}">${esc(c.value)}</span></span>`;
}

export function tenantReportHtml(opts: { client: ReportClient; data: TenantData; fontCss?: string; generatedAt?: Date }): string {
  const { client, data, fontCss = '', generatedAt = new Date() } = opts;
  const t = data.tenant;
  const s = t.summary;
  const score = t.secureScore;
  const flagged = t.checks.filter((c) => !c.accepted && (c.status === 'crit' || c.status === 'warn')).sort((a, b) => (a.status === b.status ? 0 : a.status === 'crit' ? -1 : 1));
  const mailDomains = t.domains.filter((d) => d.dns);
  const changes = data.changes?.items.filter((c) => c.area !== 'caselle') ?? [];

  const v: [Severity, string, string] = s.crit
    ? ['crit', `${plural(s.crit, 'controllo da sistemare', 'controlli da sistemare')}`, `${s.warn ? `e ${plural(s.warn, 'da migliorare', 'da migliorare')}. ` : ''}Sono ciò che lascia il tenant scoperto: il dettaglio è qui sotto.`]
    : s.warn
      ? ['warn', 'Nessun problema critico', `${plural(s.warn, 'controllo da migliorare', 'controlli da migliorare')}: protezioni che mancano o configurazioni deboli.`]
      : ['ok', 'Tenant in regola', 'Nessun controllo da sistemare o da migliorare.'];

  let sec = 0;
  const h2 = (x: string) => `<h2><span class="eyebrow">${String(++sec).padStart(2, '0')}</span>${x}</h2>`;
  const okDomains = mailDomains.filter((d) => d.dns!.status === 'ok' || d.dns!.status === 'info').length;

  const body = `${reportHeader({ client, kicker: 'Report sicurezza e configurazione', takenAt: data.takenAt, generatedAt })}
${verdictBox(...v)}
<section class="kpis">
  ${kpi('Da sistemare', n(s.crit), 'lasciano il tenant scoperto', s.crit ? 'crit' : 'ok')}
  ${kpi('Da migliorare', n(s.warn), 'protezioni deboli o assenti', s.warn ? 'warn' : 'ok')}
  ${kpi('In regola', n(s.ok), `su ${n(t.checks.length)} controlli`, 'ok')}
  ${kpi('Non letti', n(s.nd), s.nd ? 'permesso o servizio mancante' : 'tutti i dati letti')}
  ${kpi('Secure Score', score ? `${score.pct.toLocaleString('it-IT', { maximumFractionDigits: 0 })}%` : '—', score ? `${n(Math.round(score.current))} su ${n(Math.round(score.max))}${score.delta != null ? ` · ${score.delta >= 0 ? '+' : ''}${score.delta.toLocaleString('it-IT', { maximumFractionDigits: 1 })} in ${score.deltaDays} gg` : ''}` : 'non letto')}
  ${kpi('Domini di posta', n(mailDomains.length), mailDomains.length ? `${okDomains} con DNS in regola` : 'nessuno controllato', mailDomains.length && okDomains < mailDomains.length ? 'warn' : '')}
  ${kpi('Accettati', n(s.accepted), 'con nota, non contano')}
  ${kpi('Cambiamenti', n(changes.filter((c) => c.sev === 'warn').length), data.changes ? `da guardare, dal ${date(data.changes.since, false)}` : 'nessun confronto ancora', changes.some((c) => c.sev === 'warn') ? 'warn' : '')}
</section>

${
  flagged.length
    ? `${h2('Da sistemare e da migliorare')}
<p class="lead">I controlli che richiedono un intervento, prima i critici. Il dettaglio di tutti i controlli è più avanti, per area.</p>
<div class="fix">${flagged
        .map((c) => `<div class="fix__item"><header>${icon(c.status)}<b>${esc(c.title)}</b></header><div class="fix__addr">${esc(c.value)}</div>${c.detail ? `<ul><li>${esc(c.detail)}</li></ul>` : ''}</div>`)
        .join('')}</div>`
    : ''
}

${
  changes.length
    ? `${h2('Cosa è cambiato')}
<p class="lead">Rispetto all’aggiornamento del ${date(data.changes!.since, false)}. In evidenza ciò che tocca la sicurezza o la consegna della posta.</p>
<ul class="legend">${changes.map((c) => `<li>${icon(c.sev, 11)}<span>${esc(c.text)}</span></li>`).join('')}</ul>`
    : ''
}

${CHECK_GROUPS.map((g) => {
  const list = t.checks.filter((c) => c.group === g.key);
  if (!list.length) return '';
  return `<section>${h2(esc(g.title))}
<table class="chk">
  <colgroup><col style="width:4%"><col><col style="width:26%"></colgroup>
  ${list.map(checkRow).join('')}
</table></section>`;
}).join('\n')}

${
  mailDomains.length
    ? `<section class="keep">${h2('DNS dei domini di posta')}
<p class="lead">MX, SPF, DKIM e DMARC di ogni dominio usato per la posta, letti dai DNS pubblici.</p>
<table class="dns">
  <colgroup><col style="width:24%"><col style="width:19%"><col style="width:19%"><col style="width:19%"><col style="width:19%"></colgroup>
  <thead><tr><th>Dominio</th><th>MX</th><th>SPF</th><th>DKIM</th><th>DMARC</th></tr></thead>
  ${mailDomains
    .map((d) => {
      const x = d.dns!;
      const why = [x.mx, x.spf, x.dkim, x.dmarc].filter((c) => c.issue || (c.status !== 'ok' && c.status !== 'info' && c.detail));
      return `<tbody class="mb"><tr class="${why.length ? 'has-why' : ''}"><td><b class="num">${esc(d.name)}</b>${d.isDefault ? '<span class="sub">predefinito</span>' : ''}</td><td>${dnsCell(x.mx)}</td><td>${dnsCell(x.spf)}</td><td>${dnsCell(x.dkim)}</td><td>${dnsCell(x.dmarc)}</td></tr>${
        why.length ? `<tr class="why"><td colspan="5">${issuesList(why.map((c) => ({ sev: c.status === 'crit' ? 'crit' : c.status === 'warn' ? 'warn' : 'info', text: c.issue ?? c.detail! })))}</td></tr>` : ''
      }</tbody>`;
    })
    .join('')}
</table></section>`
    : ''
}

${foot(
  t.notes,
  (['crit', 'warn', 'info', 'ok', 'nd'] as CellStatus[])
    .map((st) => `<li>${icon(st)}<span><b>${CHECK_STATUS_LABEL[st]}</b> — ${
      { crit: 'rotto o lascia il tenant scoperto: da sistemare subito.', warn: 'funziona, ma manca una protezione o la configurazione è debole.', info: 'da sapere, nessun intervento urgente.', ok: 'nessun problema rilevato.', nd: 'dato non letto: permesso mancante o servizio non raggiungibile.' }[st]
    }</span></li>`)
    .join(''),
  [
    'Contano solo le protezioni attive: le policy di accesso condizionale in sola segnalazione sono elencate ma non proteggono.',
    'Un controllo «accettato con nota» è una scelta nota e voluta: resta nel report ma non conta nel verdetto. Se il fatto cambia, torna aperto da solo.',
    'Il Secure Score è il punteggio di Microsoft sulle impostazioni di sicurezza consigliate; la variazione è rispetto alla rilevazione più vecchia disponibile.',
  ],
)}`;
  return reportPage({ title: `${client.name} — Report sicurezza e configurazione ${date(data.takenAt, false)}`, fontCss, css: CSS, body });
}
