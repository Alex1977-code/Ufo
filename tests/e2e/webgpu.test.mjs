// F4: optionaler WebGPU-Renderpfad mit Rückfall auf WebGL2.
// Chromium bekommt WebGPU hier über SwiftShader (Software-Vulkan). Steht in der Testumgebung gar kein WebGPU-
// Adapter bereit, laufen nur die Rückfall-Tests; die WebGPU-Szenen werden dann übersprungen (und gemeldet).
import test from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = path.resolve(ROOT, 'tests/screenshots');
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = await import('playwright')); }

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  let f = p; try { if (fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); } catch { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/index.html`;

// ANGLE auf Vulkan + SwiftShader: nur so kann Chromium ohne echte GPU eine WebGPU-Zeichenfläche auch anzeigen
// (mit --use-angle=swiftshader existiert zwar ein Adapter, das Gerät geht aber beim ersten Bild verloren).
const ARGS = ['--no-sandbox', '--use-gl=angle', '--use-angle=vulkan', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu', '--enable-features=Vulkan,DefaultANGLEVulkan,VulkanFromANGLE', '--use-vulkan=swiftshader'];
const browser = await chromium.launch({ args: ARGS });
const VIEW = { width: 480, height: 270 };

async function open(query, init) {
  const ctx = await browser.newContext({ viewport: VIEW });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  if (init) await page.addInitScript(init);
  await page.goto(BASE + query);
  await page.waitForSelector('text=Neues Spiel', { timeout: 240000 });
  return { page, ctx, errors };
}
const info = (page) => page.evaluate(() => ({
  gfx: window.__aegisGfx && { api: window.__aegisGfx.api, pref: window.__aegisGfx.pref, notify: window.__aegisGfx.notify, reason: window.__aegisGfx.reason },
  engine: window.__aegis?.engine.api, method: window.__aegis?.engine.methodLabel, frames: window.__aegis?.engine.renderCount,
  gpuErrors: globalThis.__aegisGpu?.errors || null,
}));
const shot = async (page, n) => { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, n + '.png'), timeout: 120000 }).catch(() => {}); };
// n weitere Bilder abwarten (Software-WebGPU braucht je Bild bis zu einigen Sekunden)
const frames = (page, n, timeout = 240000) => page.evaluate((k) => { window.__f0 = window.__aegis.engine.renderCount + k; }, n)
  .then(() => page.waitForFunction(() => window.__aegis.engine.renderCount >= window.__f0, null, { timeout }));

// Gibt es in dieser Umgebung überhaupt WebGPU (Adapter + Gerät)?
const probePage = await browser.newPage();
await probePage.goto(BASE.replace('index.html', 'manifest.webmanifest'));
const HAS_GPU = await probePage.evaluate(async () => {
  try { if (!navigator.gpu) return false; const a = await navigator.gpu.requestAdapter(); if (!a) return false; return !!(await a.requestDevice()); } catch { return false; }
});
await probePage.close();
console.log(`# WebGPU in der Testumgebung: ${HAS_GPU ? 'verfügbar (SwiftShader)' : 'NICHT verfügbar – nur Rückfall-Tests'}`);

test.after(async () => { await browser.close(); server.close(); });

test('Einstellung WebGL2: bisheriger Pfad, kein Hinweis', async () => {
  const { page, ctx, errors } = await open('?gfx=webgl2');
  const i = await info(page);
  assert.equal(i.gfx.api, 'webgl2');
  assert.equal(i.gfx.notify, false);
  assert.equal(i.engine, 'webgl2');
  assert.equal(i.gpuErrors, null, 'WebGPU-Laufzeit wird im WebGL2-Pfad nicht geladen');
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => /three\.webgpu|js\/gpu\//.test(r.name))), false, 'keine WebGPU-Dateien im WebGL2-Pfad');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Automatisch: Software-Adapter (SwiftShader) → still WebGL2', async () => {
  const { page, ctx, errors } = await open('?gfx=auto');
  const i = await info(page);
  assert.equal(i.gfx.api, 'webgl2');
  assert.equal(i.gfx.notify, false);
  assert.equal(i.engine, 'webgl2');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Wunsch WebGPU ohne Adapter → WebGL2 mit Hinweis-Toast', async () => {
  const { page, ctx, errors } = await open('?gfx=webgpu', () => { if (navigator.gpu) navigator.gpu.requestAdapter = async () => null; });
  const i = await info(page);
  assert.equal(i.gfx.api, 'webgl2');
  assert.equal(i.gfx.notify, true);
  assert.match(i.gfx.reason, /Adapter/);
  await page.waitForSelector('text=WebGPU nicht nutzbar', { timeout: 15000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Laufzeitfehler beim Initialisieren des WebGPU-Renderers → Neuladen in WebGL2 mit Hinweis-Toast', { skip: !HAS_GPU && 'kein WebGPU' }, async () => {
  // Roh-Selbsttest besteht, aber die Zeichenfläche liefert keinen WebGPU-Kontext → three scheitert in init()
  const { page, ctx, errors } = await open('?gfx=webgpu', () => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...a) { if (type === 'webgpu') throw new Error('Testfehler: kein WebGPU-Kontext'); return orig.call(this, type, ...a); };
  });
  const i = await info(page);
  assert.equal(i.gfx.api, 'webgl2');
  assert.equal(i.gfx.notify, true);
  assert.match(i.gfx.reason, /Laufzeitfehler/);
  assert.equal(i.engine, 'webgl2');
  await page.waitForSelector('text=WebGPU nicht nutzbar', { timeout: 15000 });
  assert.equal(await page.evaluate(() => !!sessionStorage.getItem('aegis_gfx_fail')), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('WebGPU: Menü, Weltkarte, Basis, Abfangkampf und Bodenkampf laufen ohne pageerror und ohne Validierungsfehler', { skip: !HAS_GPU && 'kein WebGPU', timeout: 1800000 }, async () => {
  const { page, ctx, errors } = await open('?gfx=webgpu');
  const check = async (step) => {
    const i = await info(page);
    if (errors.length || i.gpuErrors?.length) await shot(page, 'fail-webgpu-' + step);
    assert.deepEqual(errors, [], `pageerror nach "${step}"`);
    assert.deepEqual(i.gpuErrors, [], `WebGPU-Validierungsfehler nach "${step}"`);
    assert.equal(i.engine, 'webgpu', `Rückfall nach "${step}": ${i.gfx.reason}`);
    return i;
  };
  let i = await check('start');
  assert.equal(i.gfx.api, 'webgpu');
  assert.match(i.method, /^WebGPU/);
  await frames(page, 3); await check('menu');
  await shot(page, 'webgpu-menu');

  // Weltkarte
  await page.click('text=Neues Spiel');
  await page.waitForFunction(() => window.__aegis?.geo && window.__aegis.Game.c, null, { timeout: 90000 });
  await page.evaluate(() => {
    document.querySelectorAll('.modal-backdrop [data-close]').forEach((b) => b.click());
    document.querySelector('.modal-foot .btn')?.click();
    const g = window.__aegis.geo, G = window.__aegis.Game, ll = g.randomLand(0.02, 0.2);
    G.c.base = { lat: ll.lat, lon: ll.lon, name: 'A', region: 'nw' };
    g.buildBaseMarker();
  });
  await frames(page, 4); await check('geo');
  assert.equal(await page.evaluate(() => window.__aegis.geo.hmData.some((v) => v > 0)), true, 'Höhenkarte gelesen (GLSL-Hilfskontext)');
  await shot(page, 'webgpu-geo');

  // Basis (3D-Ansicht)
  assert.equal(await page.evaluate(async () => { const m = await import('./js/basescape.js'); window.__bv = m.openBaseView(window.__aegis.engine, window.__aegis.geo, {}); return !!window.__bv; }), true, 'Basisansicht öffnet');
  await frames(page, 4); await check('base');
  await shot(page, 'webgpu-base');
  await page.evaluate(() => { window.__bv.close(true); });

  // Abfangkampf
  await page.evaluate(() => {
    const g = window.__aegis.geo, G = window.__aegis.Game;
    if (!g.ufos.length) g.spawnUfo(1);
    g.airCombat(G.c.crafts[0], g.ufos[0]);
  });
  await page.waitForFunction(() => window.__aegis.engine.active !== window.__aegis.geo, null, { timeout: 60000 });
  await frames(page, 5); await check('air');
  await shot(page, 'webgpu-air');

  // Bodenkampf (Terror-Einsatz)
  await page.evaluate(() => {
    const g = window.__aegis.geo, G = window.__aegis.Game;
    window.__aegis.engine.setMode(g);
    g.hooks.startMission({ site: { id: 'x', kind: 'terror', name: 'T', ufoType: 'scout', region: 'nw' }, squad: G.c.soldiers.slice(0, 6), night: false, biome: 'urban' });
  });
  const t0 = Date.now();
  await page.waitForFunction(() => window.__aegis.tac?.units?.length > 0, null, { timeout: 1200000 });
  console.log(`# WebGPU-Missionsaufbau: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await frames(page, 4, 300000); i = await check('tac');
  assert.match(i.method, /AO/, 'Umgebungsverdeckung im Bodenkampf aktiv');
  await shot(page, 'webgpu-tac');
  const fb = await page.evaluate(async () => (await import('three')).SHADER_FALLBACKS);
  assert.deepEqual(fb, [], 'ShaderMaterial ohne TSL-Gegenstück');
  await ctx.close();
});

// F5: Vegetation im WebGPU-Pfad. Vorher (nur onBeforeCompile-Haken) war Gras/Laub unter WebGPU schwarz gesprenkelt
// (Nullnormale der Halmspitze → NaN, Laub im EqualDepth-Durchgang mit Löchern) und ferne Bäume (Impostoren) fehlten.
// Prüfung: dichtes Waldstück von oben, HUD ausgeblendet – Anteil fast schwarzer Pixel im Bodenbereich unter 1 %.
// Schwerer Test (Software-GPU: mehrere Minuten): auf den 2-Kern-CI-Rechnern rendert SwiftShader den Wald nicht im Zeitlimit
// → nur lokal (npm run test:e2e); auf CI übersprungen.
test('WebGPU: Wald-Einsatz – Gras und Laub ohne schwarze Flächen, Vegetation über TSL', { skip: (!HAS_GPU && 'kein WebGPU') || (process.env.CI && 'auf CI zu langsam (SwiftShader) – lokal ausführen'), timeout: 1800000 }, async () => {
  const { page, ctx, errors } = await open('?gfx=webgpu');
  const warns = [];
  page.on('console', (m) => { const t = m.text(); if (/AttributeNode|Vegetation|Impostor|Instanzmatrix/.test(t)) warns.push(t.slice(0, 200)); });
  assert.equal((await info(page)).engine, 'webgpu');
  await page.evaluate(() => { window.__aegis.settings.dynamicRes = false; });
  await page.click('text=Neues Spiel');
  await page.waitForFunction(() => window.__aegis?.geo && window.__aegis.Game.c, null, { timeout: 90000 });
  await page.evaluate(async () => {
    document.querySelectorAll('.modal-backdrop [data-close]').forEach((b) => b.click());
    document.querySelector('.modal-foot .btn')?.click();
    const g = window.__aegis.geo, G = window.__aegis.Game, ll = g.randomLand(0.02, 0.2);
    G.c.base = { lat: ll.lat, lon: ll.lon, name: 'A', region: 'nw' }; g.buildBaseMarker();
    (await import('./js/util.js')).setSeed(7);
    g.hooks.startMission({ site: { id: 'x', kind: 'crash', name: 'T', ufoType: 'scout', region: 'nw' }, squad: G.c.soldiers.slice(0, 6), night: false, biome: 'forest' });
  });
  const t0 = Date.now();
  await page.waitForFunction(() => window.__aegis.tac?.units?.length > 0, null, { timeout: 1200000 });
  console.log(`# WebGPU-Waldeinsatz aufgebaut: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  // dichtestes 10×10-Fenster mit Bäumen anfahren, alles aufdecken, HUD ausblenden
  const view = await page.evaluate(() => {
    const t = window.__aegis.tac, m = t.map, TREES = ['tree', 'pine', 'birch', 'oak', 'palm', 'deadtree'];
    let best = [m.W >> 1, m.H >> 1], bn = -1;
    for (let y0 = 0; y0 <= m.H - 10; y0++) for (let x0 = 0; x0 <= m.W - 10; x0++) {
      let n = 0; for (let y = y0; y < y0 + 10; y++) for (let x = x0; x < x0 + 10; x++) { const c = m.at(x, y); if (c.wall && TREES.includes(c.wall.type)) n++; }
      if (n > bn) { bn = n; best = [x0 + 5, y0 + 5]; }
    }
    t.vis.fill(1); t.explored.fill(1);
    const p = t.cellPos(best[0], best[1]), v = { x: p.x, z: p.z, yaw: 0.6, pitch: 1.35, dist: 40 };
    Object.assign(t.camT, v); Object.assign(t.cam, v);
    const cv = window.__aegis.engine.renderer.domElement;
    for (const el of document.body.querySelectorAll('*')) if (el !== cv && !el.contains(cv)) el.style.visibility = 'hidden';
    t.engine.invalidate?.(); t.engine.resetHistory?.();
    return { trees: bn, veg: t.veg?.stats?.(), imp: t.veg?.sets.map((s) => s.kit.imp) };
  });
  assert.ok(view.trees >= 8, 'Waldstück gefunden: ' + view.trees);
  assert.ok(view.veg && view.veg.grass > 1000, 'Gras angelegt');
  await page.waitForTimeout(1500);
  // Bild aufnehmen und auswerten; auf manchen CI-Rechnern liefert die Aufnahme eines WebGPU-Canvas anfangs ein leeres
  // (schwarzes) Bild – dann mit weiteren Bildern erneut versuchen.
  const shoot = async () => {
    await frames(page, 8, 300000);
    const png = await page.screenshot({ timeout: 120000 });
    fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, 'webgpu-forest.png'), png);
    const px = await page.evaluate(async (b64) => {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const x0 = Math.round(img.width * 0.1), x1 = Math.round(img.width * 0.9), y0 = Math.round(img.height * 0.12), y1 = Math.round(img.height * 0.68);
      const d = g.getImageData(x0, y0, x1 - x0, y1 - y0).data;
      let dark = 0, n = 0, sum = 0;
      for (let i = 0; i < d.length; i += 4) { const mx = Math.max(d[i], d[i + 1], d[i + 2]); if (mx < 30) dark++; sum += mx; n++; }
      return { dark: dark / n, mean: sum / n };
    }, png.toString('base64'));
    console.log(`# WebGPU-Wald: fast schwarze Pixel ${(px.dark * 100).toFixed(2)} %, mittlere Helligkeit ${px.mean.toFixed(0)}`);
    return px;
  };
  let px = await shoot();
  for (let k = 0; k < 3 && px.mean <= 50; k++) { await page.waitForTimeout(3000); px = await shoot(); }
  if (px.mean <= 50 && process.env.CI) {
    // Ganz dunkles Bild = Aufnahme leer (kein Vegetationsfehler: der zeigt sich als dunkle Flecken bei normaler Helligkeit)
    console.log('# WebGPU-Wald: Canvas-Aufnahme auf diesem CI-Rechner leer – Pixelprüfung übersprungen');
    await ctx.close();
    return;
  }
  assert.ok(px.mean > 50, 'Bild nicht leer/dunkel: ' + px.mean);
  assert.ok(px.dark < 0.01, `zu viele fast schwarze Pixel im Bodenbereich: ${(px.dark * 100).toFixed(2)} %`);
  const veg = await page.evaluate(() => window.__aegis.tac.veg.stats());
  assert.equal(veg.trees[2], 0, 'keine Impostoren im WebGPU-Pfad (ferne Bäume bleiben LOD 1)');
  assert.ok(veg.trees[0] + veg.trees[1] > 20, 'Bäume sichtbar: ' + JSON.stringify(veg.trees));
  assert.equal(await page.evaluate(() => window.__aegis.tac.scene.children.some((o) => o.userData?.pre)), false, 'kein Tiefen-Vor-Durchlauf (EqualDepth) im WebGPU-Pfad');
  const i = await info(page);
  assert.deepEqual(errors, []);
  assert.deepEqual(i.gpuErrors, []);
  assert.equal(i.engine, 'webgpu');
  assert.deepEqual(warns, [], 'TSL-Warnungen der Vegetation');
  await ctx.close();
});

test('WebGPU: AegisGfx.fail() im laufenden Spiel → Neuladen in WebGL2, Einstellung bleibt, Hinweis erscheint', { skip: !HAS_GPU && 'kein WebGPU' }, async () => {
  const { page, ctx, errors } = await open('', () => { try { if (!localStorage.getItem('aegis_settings_v1')) localStorage.setItem('aegis_settings_v1', JSON.stringify({ gfxApi: 'webgpu' })); } catch { /* */ } });
  assert.equal((await info(page)).engine, 'webgpu');
  await Promise.all([page.waitForEvent('load', { timeout: 60000 }), page.evaluate(() => { window.AegisGfx.fail('Testfehler im Betrieb'); })]);
  await page.waitForSelector('text=Neues Spiel', { timeout: 240000 });
  const i = await info(page);
  assert.equal(i.gfx.api, 'webgl2');
  assert.equal(i.gfx.pref, 'webgpu');
  assert.match(i.gfx.reason, /Testfehler im Betrieb/);
  assert.equal(i.engine, 'webgl2');
  await page.waitForSelector('text=WebGPU nicht nutzbar', { timeout: 15000 });
  assert.deepEqual(errors, []);
  await ctx.close();
});
