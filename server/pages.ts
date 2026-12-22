// Pagine di accesso del portale, con la grafica dell'app: il foglio è login.css della build dell'interfaccia
// (src/renderer/src/styles/login.css, che importa tokens.css e app.css). Tutto il resto è l'interfaccia React.

export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const MS_LOGO =
  '<svg viewBox="0 0 21 21" aria-hidden="true"><rect x="1" y="1" width="9" height="9" fill="#f25022"/><rect x="11" y="1" width="9" height="9" fill="#7fba00"/><rect x="1" y="11" width="9" height="9" fill="#00a4ef"/><rect x="11" y="11" width="9" height="9" fill="#ffb900"/></svg>';

export interface Notice {
  kind: 'ok' | 'err';
  text: string;
}

/** `css` è il percorso del foglio delle pagine di accesso (dal manifest della build). */
function page(css: string, title: string, body: string, foot: string): string {
  return `<!DOCTYPE html>
<html lang="it" class="web-portal">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)} · Gestione 365</title>
<script src="/static/theme.js"></script>
<link rel="stylesheet" href="${esc(css)}">
</head>
<body>
<div class="login-screen">
<main class="modal login-card" aria-labelledby="t">
<div class="modal__body">
<div class="wordmark"><span class="wordmark__name">Gestione</span><span class="wordmark__num">365</span></div>
<span class="eyebrow">Portale · WinTech</span>
${body}
</div>
<div class="modal__foot">${foot}</div>
</main>
<p class="eyebrow login-foot">Accesso riservato agli utenti autorizzati</p>
</div>
</body>
</html>`;
}

const noticeHtml = (n?: Notice): string =>
  n ? `<div class="login-msg${n.kind === 'ok' ? ' login-msg--ok' : ''}" role="${n.kind === 'ok' ? 'status' : 'alert'}">${esc(n.text)}</div>` : '';

/** `next`: la pagina chiesta prima di entrare (già controllata da returnPath), a cui si torna dopo l'accesso. */
export function loginPage(css: string, notice?: Notice, next?: string | null): string {
  return page(
    css,
    'Accedi',
    `<h1 class="modal__title" id="t">Accedi</h1>
<p class="modal__text">Usa il tuo account Microsoft di WinTech. La verifica in due passaggi la chiede Microsoft.</p>
${noticeHtml(notice)}`,
    `<a class="btn btn--primary login-btn" href="/login${next ? `?dopo=${esc(encodeURIComponent(next))}` : ''}">${MS_LOGO}<span>Accedi con Microsoft</span></a>`,
  );
}

export function deniedPage(css: string, upn: string): string {
  return page(
    css,
    'Accesso negato',
    `<h1 class="modal__title" id="t">Accesso negato</h1>
<p class="modal__text">L'account <span class="login-who">${esc(upn)}</span> non è tra gli utenti autorizzati al portale.
Se ti serve l'accesso, chiedilo all'amministratore del portale.</p>`,
    `<a class="btn login-btn" href="/logout">Esci e cambia account</a>`,
  );
}
