// Genera src/core/sku-names.ts dall'elenco ufficiale Microsoft dei prodotti con licenza
// («Product names and service plan identifiers for licensing»): codice (skuPartNumber) → nome leggibile.
// Da rilanciare ogni tanto, quando compaiono abbonamenti nuovi:  npm run fetch-sku-names
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const URL_CSV =
  'https://download.microsoft.com/download/e/3/e/e3e9faf2-f28b-490a-9ada-c6089a1fc5b0/Product%20names%20and%20service%20plan%20identifiers%20for%20licensing.csv';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'core', 'sku-names.ts');

/** Prime due colonne di ogni riga (nome, codice); il nome può essere tra virgolette e contenere virgole. */
function firstTwoColumns(line) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length && cells.length < 2; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') cells.push(cell), (cell = '');
    else cell += ch;
  }
  return cells;
}

const res = await fetch(URL_CSV);
if (!res.ok) throw new Error(`Download non riuscito: ${res.status} ${res.statusText}`);
const lines = (await res.text()).replace(/^\uFEFF/, '').split(/\r?\n/);
if (!/^Product_Display_Name,String_Id,/.test(lines[0])) throw new Error(`Intestazione inattesa: ${lines[0].slice(0, 80)}`);

const names = new Map();
for (const line of lines.slice(1)) {
  const [name, id] = firstTwoColumns(line);
  if (name && id && !names.has(id.trim())) names.set(id.trim(), name.trim());
}
if (names.size < 300) throw new Error(`Solo ${names.size} prodotti letti: il formato del CSV è cambiato?`);

const body = [...names].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, name]) => `  ${JSON.stringify(id)}: ${JSON.stringify(name)},`);
await writeFile(
  OUT,
  `// GENERATO da scripts/fetch-sku-names.mjs dall'elenco ufficiale Microsoft: non modificare a mano.\n// ${names.size} prodotti.\nexport const SKU_NAMES: Record<string, string> = {\n${body.join('\n')}\n};\n`,
  'utf8',
);
console.log(`${names.size} prodotti → ${path.relative(process.cwd(), OUT)}`);
