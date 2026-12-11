// Tema delle pagine di accesso: lo stesso scelto nel portale (localStorage), altrimenti quello del sistema.
(function () {
  var t = null;
  try {
    t = localStorage.getItem('g365.portal.theme');
  } catch (e) {}
  if (t !== 'light' && t !== 'dark') t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
})();
