// Pagine HTML del portale: accesso, pagina iniziale, utenti ammessi, accesso negato.

import type { Role } from './access.ts';
import type { LogEntry, Operator } from './db.ts';
import type { SessionUser } from './session.ts';

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const MS_LOGO =
  '<svg viewBox="0 0 21 21" aria-hidden="true"><rect x="1" y="1" width="9" height="9" fill="#f25022"/><rect x="11" y="1" width="9" height="9" fill="#7fba00"/><rect x="1" y="11" width="9" height="9" fill="#00a4ef"/><rect x="11" y="11" width="9" height="9" fill="#ffb900"/></svg>';

/** Data e ora italiane da un ISO. */
export function when(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' });
}

function page(title: string, body: string, wide = false): string {
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)} · Gestione 365</title>
<link rel="stylesheet" href="/static/portale.css">
</head>
<body>
<main class="card${wide ? ' card--wide' : ''}">
<div class="brand">Gestione 365 · WinTech</div>
${body}
</main>
</body>
</html>`;
}

export interface Flash {
  kind: 'ok' | 'err';
  text: string;
}

const flashHtml = (f?: Flash): string =>
  f ? `<div class="${f.kind === 'ok' ? 'notice' : 'alert'}" role="${f.kind === 'ok' ? 'status' : 'alert'}">${esc(f.text)}</div>` : '';

export function loginPage(message?: string): string {
  return page(
    'Accedi',
    `<h1>Accedi</h1>
<p>Usa il tuo account Microsoft di WinTech. La verifica in due passaggi la chiede Microsoft.</p>
${message ? `<div class="alert" role="alert">${esc(message)}</div>` : ''}
<a class="btn" href="/login">${MS_LOGO}<span>Accedi con Microsoft</span></a>
<p class="foot">Accesso riservato agli utenti autorizzati.</p>`,
  );
}

export function helloPage(user: SessionUser, role: Role, expiresAt: Date): string {
  return page(
    'Benvenuto',
    `<h1>Ciao, ${esc(user.name || user.upn)} <span class="ok">●</span></h1>
<p>Hello world: il login con Microsoft 365 funziona. Qui arriverà il portale.</p>
<dl class="facts">
<dt>Account</dt><dd>${esc(user.upn)}</dd>
<dt>Ruolo</dt><dd>${role === 'admin' ? 'amministratore' : 'operatore'}</dd>
<dt>Sessione fino a</dt><dd>${esc(when(expiresAt.toISOString()))}</dd>
</dl>
<div class="actions">
${role === 'admin' ? '<a class="btn" href="/utenti">Utenti ammessi</a>' : ''}
<a class="btn btn--ghost" href="/logout">Esci</a>
</div>`,
  );
}

export interface UsersView {
  me: string;
  admins: string[];
  operators: Operator[];
  log: LogEntry[];
  csrf: string;
  flash?: Flash;
}

export function usersPage(v: UsersView): string {
  const adminRows = v.admins
    .map(
      (upn) => `<tr><td class="mono">${esc(upn)}${upn === v.me ? ' <span class="tag">tu</span>' : ''}</td>
<td>Amministratore</td><td class="muted">dal file di configurazione</td><td class="muted">—</td><td></td></tr>`,
    )
    .join('\n');
  const opRows = v.operators
    .map(
      (o) => `<tr><td class="mono">${esc(o.upn)}</td><td>Operatore</td>
<td class="muted">${esc(o.addedBy)}, ${esc(when(o.addedAt))}</td><td>${esc(when(o.lastLogin))}</td>
<td class="r"><form method="post" action="/utenti/rimuovi">
<input type="hidden" name="csrf" value="${esc(v.csrf)}"><input type="hidden" name="upn" value="${esc(o.upn)}">
<button class="btn btn--small btn--danger" type="submit" aria-label="Togli l'accesso a ${esc(o.upn)}">Togli accesso</button>
</form></td></tr>`,
    )
    .join('\n');
  const logRows = v.log
    .map((l) => `<tr><td>${esc(when(l.at))}</td><td class="mono">${esc(l.who)}</td><td>${esc(l.action)}</td><td class="mono">${esc(l.detail)}</td></tr>`)
    .join('\n');

  return page(
    'Utenti ammessi',
    `<div class="head"><h1>Utenti ammessi</h1><a class="link" href="/">← Torna alla pagina iniziale</a></div>
<p>Per entrare servono due cose: essere <strong>assegnati in Entra</strong> (Applicazioni aziendali → Gestione 365 →
Utenti e gruppi) ed essere <strong>in questo elenco</strong>. Togliendo qualcuno da qui, perde l'accesso alla
pagina successiva che apre.</p>
${flashHtml(v.flash)}
<form class="add" method="post" action="/utenti/aggiungi">
<input type="hidden" name="csrf" value="${esc(v.csrf)}">
<label for="upn">Aggiungi un operatore</label>
<div class="add__row">
<input id="upn" name="upn" type="email" required maxlength="254" placeholder="nome@wintechsrl.it" autocomplete="off" spellcheck="false">
<button class="btn btn--inline" type="submit">Aggiungi</button>
</div>
</form>
<div class="table-wrap"><table class="table">
<thead><tr><th>Account</th><th>Ruolo</th><th>Aggiunto</th><th>Ultimo accesso</th><th></th></tr></thead>
<tbody>
${adminRows}
${opRows || '<tr><td colspan="5" class="muted">Nessun operatore.</td></tr>'}
</tbody>
</table></div>
<h2>Ultime operazioni</h2>
<div class="table-wrap"><table class="table table--log">
<thead><tr><th>Quando</th><th>Chi</th><th>Cosa</th><th>Dettaglio</th></tr></thead>
<tbody>
${logRows || '<tr><td colspan="4" class="muted">Ancora nulla.</td></tr>'}
</tbody>
</table></div>`,
    true,
  );
}

export function deniedPage(upn: string): string {
  return page(
    'Accesso negato',
    `<h1>Accesso negato</h1>
<div class="alert" role="alert">L'account <strong>${esc(upn)}</strong> non è tra gli utenti autorizzati al portale.</div>
<p>Se ti serve l'accesso, chiedilo all'amministratore del portale.</p>
<a class="btn btn--ghost" href="/logout">Esci e cambia account</a>`,
  );
}
