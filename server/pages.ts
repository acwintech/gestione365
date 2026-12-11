// Pagine HTML del portale: per ora accesso, pagina di prova e accesso negato.

import type { SessionUser } from './session.ts';

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const MS_LOGO =
  '<svg viewBox="0 0 21 21" aria-hidden="true"><rect x="1" y="1" width="9" height="9" fill="#f25022"/><rect x="11" y="1" width="9" height="9" fill="#7fba00"/><rect x="1" y="11" width="9" height="9" fill="#00a4ef"/><rect x="11" y="11" width="9" height="9" fill="#ffb900"/></svg>';

function page(title: string, body: string): string {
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
<main class="card">
<div class="brand">Gestione 365 · WinTech</div>
${body}
</main>
</body>
</html>`;
}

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

export function helloPage(user: SessionUser, expiresAt: Date): string {
  const time = expiresAt.toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' });
  return page(
    'Benvenuto',
    `<h1>Ciao, ${esc(user.name || user.upn)} <span class="ok">●</span></h1>
<p>Hello world: il login con Microsoft 365 funziona. Qui arriverà il portale.</p>
<dl class="facts">
<dt>Account</dt><dd>${esc(user.upn)}</dd>
<dt>Tenant</dt><dd>${esc(user.tid)}</dd>
<dt>Sessione fino a</dt><dd>${esc(time)}</dd>
</dl>
<a class="btn btn--ghost" href="/logout">Esci</a>`,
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
