// Spieltest-Bot – Harness: statischer Server, Chromium (SwiftShader), virtuelle Uhr, Bot-Skript in der Seite.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary', '.hdr': 'application/octet-stream', '.jpg': 'image/jpeg' };

function startServer(root = ROOT) {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(root, p);
    if (!f.startsWith(root)) { res.writeHead(403).end(); return; }
    try { if (fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); if (!fs.statSync(f).isFile()) throw 0; } catch { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'max-age=3600' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

// Einstellungen des Bots: einfache Figuren, alles Teure aus, schnellstes Animationstempo, kein Bestätigungsdialog.
// (alles Werte, die auch ein Spieler in „Einstellungen“ wählen kann)
const SETTINGS = { figures: 'simple', dynamicRes: false, idleSaver: false, fpsLimit: 0, confirmEnd: false, animSpeed: 2.5, hdri: 'off', shadows: 'off', shadowFilter: 'off', ao: 'off', bloom: false, filmGrain: false, ssr: false, upscaler: 'spatial', upscale: 'performance', maxDpr: 1, sfx: 0, music: 0, vibration: false, showFps: false };

async function open({ root = ROOT, headless = true, render = false, frameMs = 50, verbose = false, width = 640, height = 400, settings = {} } = {}) {
  const server = await startServer(root);
  const browser = await chromium.launch({ headless, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox', '--mute-audio', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => { errors.push('pageerror: ' + e.message + ' | ' + (e.stack || '').split('\n').slice(1, 4).join(' / ')); if (verbose) console.error('!!', errors[errors.length - 1]); });
  page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' && !/favicon|Failed to load resource/.test(t)) { errors.push('console.error: ' + t.slice(0, 500)); if (verbose) console.error('!!', t.slice(0, 500)); } else if (verbose && /^\[bot\]/.test(t)) console.log(t); });
  await page.addInitScript((s) => { try { localStorage.setItem('aegis_settings_v1', JSON.stringify(s)); } catch { /* */ } }, { ...SETTINGS, ...settings });
  await page.addInitScript({ path: path.join(__dirname, 'page', 'vclock.js') });
  const base = `http://127.0.0.1:${server.address().port}/`;
  await page.goto(base + 'index.html');
  await page.waitForFunction(() => window.__aegis && document.querySelector('.screen.active, #main-menu, button'), null, { timeout: 120000 });
  await page.addScriptTag({ path: process.env.PLAYBOT_BOT || path.join(__dirname, 'page', 'bot.js') });
  await page.evaluate(([render, frameMs]) => {
    window.__vclock.frameMs = frameMs; window.__aegis.engine.headless = !render;
    // Ohne Bild braucht auch die Oberfläche kein Layout: HUD, Fenster und Hinweise bleiben im DOM (der Bot klickt und liest sie
    // weiter), werden aber nicht dargestellt. Das spart rund zwei Drittel der Rechenzeit.
    if (!render) { const st = document.createElement('style'); st.textContent = '#hud, #ui, .toasts, .ac-root, #main-menu { display: none !important; }'; document.head.appendChild(st); }
  }, [render, frameMs]);
  const close = async () => { await browser.close().catch(() => {}); server.close(); };
  return { page, browser, ctx, base, errors, close };
}
module.exports = { open, startServer, ROOT, SETTINGS };
