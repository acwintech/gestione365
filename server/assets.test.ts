import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { packAssets, pickEncoding } from './assets.ts';

test('si comprimono script e fogli, e tornano uguali', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'g365-assets-'));
  try {
    const js = 'const x = 1;\n'.repeat(500);
    writeFileSync(path.join(dir, 'index-a.js'), js);
    writeFileSync(path.join(dir, 'font.woff2'), 'x');
    const packed = packAssets(dir);
    assert.deepEqual([...packed.keys()], ['index-a.js']);
    const p = packed.get('index-a.js')!;
    assert.equal(brotliDecompressSync(p.br).toString(), js);
    assert.equal(gunzipSync(p.gzip).toString(), js);
    assert.match(p.etag, /^"[\w-]+"$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(packAssets('/non/esiste').size, 0);
});

test('compressione scelta tra quelle accettate dal browser', () => {
  assert.equal(pickEncoding('gzip, deflate, br, zstd'), 'br');
  assert.equal(pickEncoding('gzip, br;q=0'), 'gzip');
  assert.equal(pickEncoding('gzip;q=0.5'), 'gzip');
  assert.equal(pickEncoding(undefined), null);
});
