const $ = (s) => document.querySelector(s);
const out = (title, v) => { $('#out').textContent = `${title}\n\n${typeof v === 'string' ? v : JSON.stringify(v, null, 2)}`; };

async function run(title, p) {
  out(title, 'in corso…');
  const t0 = performance.now();
  const r = await p;
  out(`${title} — ${r.ok ? 'OK' : 'ERRORE'} (${Math.round(performance.now() - t0)} ms)`, r.ok ? r.data : r.error);
  render();
}

async function render() {
  const cfg = (await window.api.config()).data;
  $('#cfg').innerHTML = '';
  const warns = [];
  if (!cfg.clientId) warns.push('Manca <code>spike/config.json</code> con il clientId: vedi docs/registrazione-app-entra.md');
  if (!cfg.pwsh) warns.push('PowerShell portatile assente: <code>npm run fetch-pwsh</code>');
  if (!cfg.encryption) warns.push('Cifratura del Portachiavi non disponibile');
  if (warns.length) $('#cfg').innerHTML = `<div class="warn">${warns.join('<br>')}</div>`;

  const list = (await window.api.list()).data || [];
  $('#list').innerHTML = '';
  for (const c of list) {
    const el = document.createElement('div');
    el.className = 'client';
    el.innerHTML = `<b></b><div class="mut"></div><div class="btns"></div>`;
    el.querySelector('b').textContent = c.name;
    el.querySelector('.mut').textContent = c.upn ? `${c.upn} · ${c.tenantId}` : 'non collegato';
    const btns = el.querySelector('.btns');
    const add = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = fn; btns.append(b); };
    add('Login', () => run(`Login ${c.name}`, window.api.login(c.id)));
    add('Consenso admin', () => run(`Consenso admin ${c.name}`, window.api.consent(c.id)));
    add('Test Graph', () => run(`Graph ${c.name}`, window.api.probeGraph(c.id)));
    add('Test Exchange', () => run(`Exchange ${c.name}`, window.api.probeExo(c.id)));
    add('Admin Center', () => window.api.portal(c.id, 'admin'));
    add('Exchange admin', () => window.api.portal(c.id, 'exchange'));
    add('Entra', () => window.api.portal(c.id, 'entra'));
    add('Rimuovi', async () => { if (confirm(`Rimuovere ${c.name}? Cancella token e sessione.`)) run('Rimozione', window.api.remove(c.id)); });
    $('#list').append(el);
  }
}

$('#add').onsubmit = async (e) => {
  e.preventDefault();
  await window.api.add($('#name').value.trim());
  $('#name').value = '';
  render();
};

render();
