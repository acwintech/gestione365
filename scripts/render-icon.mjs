// Rasterizza build/icon.svg (e la variante per 16/32 px) in PNG con Electron, poi crea build/icon.icns
// con gli strumenti di macOS (sips, iconutil). Uso: npm run icon
import { app, BrowserWindow } from 'electron';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BUILD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build');

async function render(svgFile, outFile) {
  // render a 2048 px e riduzione a 1024: sfumature senza gradini
  const w = new BrowserWindow({ width: 2048, height: 2048, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  const svg = readFileSync(path.join(BUILD, svgFile), 'utf8').replace('width="1024" height="1024"', 'width="2048" height="2048"');
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!DOCTYPE html><html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`));
  await new Promise((r) => setTimeout(r, 400));
  let img = await w.webContents.capturePage();
  img = img.resize({ width: 1024, height: 1024, quality: 'best' });
  writeFileSync(path.join(BUILD, outFile), img.toPNG());
  w.destroy();
}

app.disableHardwareAcceleration();
app.dock?.hide();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  await render('icon.svg', 'icon.png');
  await render('icon-small.svg', 'icon-small.png');

  const set = path.join(BUILD, 'icon.iconset');
  rmSync(set, { recursive: true, force: true });
  mkdirSync(set);
  const sizes = [16, 32, 128, 256, 512];
  for (const s of sizes) {
    for (const [scale, suffix] of [[1, ''], [2, '@2x']]) {
      const px = s * scale;
      const src = px <= 32 ? 'icon-small.png' : 'icon.png'; // sotto i 64 px la variante semplificata
      execFileSync('sips', ['-z', String(px), String(px), path.join(BUILD, src), '--out', path.join(set, `icon_${s}x${s}${suffix}.png`)], { stdio: 'ignore' });
    }
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(BUILD, 'icon.icns')]);
  rmSync(set, { recursive: true, force: true });
  console.log('icon.png, icon-small.png, icon.icns creati in build/');
  app.exit(0);
});
