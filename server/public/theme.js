// Tema e dimensione del testo delle pagine di accesso: gli stessi scelti nel portale (localStorage),
// altrimenti il tema del sistema e la dimensione predefinita del portale (PORTAL_DEFAULT_TEXT_SIZE in lib/portal.ts).
(function () {
  var t = null;
  var z = NaN;
  try {
    t = localStorage.getItem('g365.portal.theme');
    z = Number(localStorage.getItem('g365.portal.textSize'));
  } catch (e) {}
  if (t !== 'light' && t !== 'dark') t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  if ([1, 1.1, 1.2, 1.35, 1.5].indexOf(z) < 0) z = window.innerWidth < 640 ? 1 : 1.2;
  var root = document.documentElement;
  root.setAttribute('data-theme', t);
  root.style.setProperty('--zoom', String(z));
})();
