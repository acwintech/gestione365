// Gestione degli operatori da riga di comando (per la prima volta o se la pagina non è raggiungibile).
// Sulla VM: docker exec gestione365 node utenti.ts elenco | aggiungi <upn> | rimuovi <upn>
// Gli amministratori stanno in ADMIN_USERS (file di configurazione), non qui.

import path from 'node:path';
import { normalizeUpn } from './access.ts';
import { Store } from './db.ts';

const store = new Store(path.join(process.env.DATA_DIR?.trim() || '/data', 'portale.db'));
const [cmd, arg = ''] = process.argv.slice(2);

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

switch (cmd) {
  case 'elenco':
  case undefined: {
    const ops = store.operators();
    if (!ops.length) console.log('Nessun operatore.');
    for (const o of ops) console.log(`${o.upn}\taggiunto da ${o.addedBy} il ${o.addedAt.slice(0, 10)}\tultimo accesso ${o.lastLogin?.slice(0, 16) ?? '—'}`);
    break;
  }
  case 'aggiungi': {
    const upn = normalizeUpn(arg) ?? fail(`Indirizzo non valido: ${arg}`);
    if (store.addOperator(upn, 'riga di comando')) {
      store.log('riga di comando', 'operatore aggiunto', upn);
      console.log(`Aggiunto: ${upn}`);
    } else console.log(`C'era già: ${upn}`);
    break;
  }
  case 'rimuovi': {
    const upn = normalizeUpn(arg) ?? fail(`Indirizzo non valido: ${arg}`);
    if (store.removeOperator(upn)) {
      store.log('riga di comando', 'operatore rimosso', upn);
      console.log(`Rimosso: ${upn}`);
    } else console.log(`Non c'era: ${upn}`);
    break;
  }
  default:
    fail('Uso: node utenti.ts elenco | aggiungi <upn> | rimuovi <upn>');
}
