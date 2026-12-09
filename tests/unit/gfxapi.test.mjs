// F4: Wahl der Grafik-API (WebGPU / WebGL2) – reine Logik aus js/gfxboot.js, Importmap, Kompatibilitätsschicht
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const Gfx = require(path.join(ROOT, 'js/gfxboot.js'));
const { chooseGraphicsApi: choose, importMapFor, isSoftwareAdapter, probe, normalizePref } = Gfx;

const OK = { hasGpu: true, adapter: true, software: false, selfTest: true };

test('Einstellung wird normalisiert (unbekannt → auto)', () => {
  assert.equal(normalizePref('webgpu'), 'webgpu');
  assert.equal(normalizePref('webgl2'), 'webgl2');
  assert.equal(normalizePref(undefined), 'auto');
  assert.equal(normalizePref('vulkan'), 'auto');
  assert.deepEqual(Gfx.APIS, ['auto', 'webgpu', 'webgl2']);
});

test('Automatisch: WebGPU nur mit navigator.gpu, Adapter und bestandenem Selbsttest', () => {
  assert.equal(choose({ pref: 'auto', ...OK }).api, 'webgpu');
  assert.equal(choose({ pref: 'auto', ...OK, hasGpu: false }).api, 'webgl2');
  assert.equal(choose({ pref: 'auto', ...OK, adapter: false }).api, 'webgl2');
  assert.equal(choose({ pref: 'auto', ...OK, selfTest: false }).api, 'webgl2');
  assert.equal(choose({}).api, 'webgl2', 'ohne Fakten: WebGL2');
  assert.equal(choose(undefined).api, 'webgl2');
});

test('Automatisch meidet Software-Adapter, ausdrücklicher Wunsch nutzt ihn', () => {
  const a = choose({ pref: 'auto', ...OK, software: true });
  assert.equal(a.api, 'webgl2');
  assert.equal(a.notify, false, 'stiller Rückfall in der Automatik');
  assert.equal(choose({ pref: 'webgpu', ...OK, software: true }).api, 'webgpu');
});

test('Einstellung WebGL2 gewinnt immer, ohne Hinweis', () => {
  const d = choose({ pref: 'webgl2', ...OK });
  assert.equal(d.api, 'webgl2');
  assert.equal(d.notify, false);
});

test('Wunsch WebGPU nicht erfüllbar → WebGL2 mit Hinweis und Grund', () => {
  for (const facts of [{ hasGpu: false }, { hasGpu: true, adapter: false }, { hasGpu: true, adapter: true, selfTest: false, error: 'falsche Pixel' }]) {
    const d = choose({ pref: 'webgpu', ...facts });
    assert.equal(d.api, 'webgl2');
    assert.equal(d.notify, true);
    assert.ok(d.reason.length > 5);
  }
  assert.match(choose({ pref: 'webgpu', hasGpu: true, adapter: true, selfTest: false, error: 'falsche Pixel' }).reason, /falsche Pixel/);
});

test('Laufzeitfehler der Sitzung erzwingt WebGL2 mit Hinweis – auch bei Wunsch WebGPU', () => {
  for (const pref of ['auto', 'webgpu']) {
    const d = choose({ pref, failed: 'Renderfehler: x', ...OK });
    assert.equal(d.api, 'webgl2');
    assert.equal(d.notify, true);
    assert.match(d.reason, /Renderfehler: x/);
  }
  assert.equal(choose({ pref: 'webgl2', failed: 'x', ...OK }).notify, false);
});

test('Importmap: WebGL2 → three.module.min.js, WebGPU → Kompatibilitätsschicht für three, three/webgpu, three/tsl', () => {
  const gl = importMapFor('webgl2').imports, gpu = importMapFor('webgpu').imports;
  assert.equal(gl.three, './vendor/three/three.module.min.js');
  assert.equal(gl['three/addons/'], './vendor/three/addons/');
  assert.equal(gl['three/webgpu'], undefined, 'WebGL2-Pfad lädt den WebGPU-Build nie');
  assert.equal(gpu.three, './js/gpu/three-gpu.js');
  assert.equal(gpu['three/webgpu'], gpu.three);
  assert.equal(gpu['three/tsl'], gpu.three, 'genau eine three-Instanz');
  assert.equal(gpu['three/addons/'], './vendor/three/addons/');
  for (const f of [gl.three, gpu.three]) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
});

test('Software-Adapter werden erkannt', () => {
  assert.equal(isSoftwareAdapter({ info: { vendor: 'google', architecture: 'swiftshader' } }), true);
  assert.equal(isSoftwareAdapter({ info: { vendor: 'mesa', description: 'llvmpipe (LLVM 15)' } }), true);
  assert.equal(isSoftwareAdapter({ isFallbackAdapter: true, info: {} }), true);
  assert.equal(isSoftwareAdapter({ info: { vendor: 'nvidia', architecture: 'ada' } }), false);
  assert.equal(isSoftwareAdapter({}), false);
});

// ---- probe() mit nachgebildetem navigator.gpu ----
function fakeDevice(pixel = [64, 128, 191, 255], { validation = null } = {}) {
  const data = new Uint8Array(1024); data.set(pixel, 0);
  return {
    destroyed: false,
    pushErrorScope() {}, popErrorScope: async () => validation,
    createShaderModule: () => ({}), createRenderPipeline: () => ({}),
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createBuffer: () => ({ mapAsync: async () => {}, getMappedRange: () => data.buffer, unmap() {}, destroy() {} }),
    createCommandEncoder: () => ({ beginRenderPass: () => ({ setPipeline() {}, draw() {}, end() {} }), copyTextureToBuffer() {}, finish: () => ({}) }),
    queue: { submit() {} },
    destroy() { this.destroyed = true; },
  };
}
const nav = (adapter) => ({ gpu: { requestAdapter: async () => adapter } });

test('probe: kein navigator.gpu / kein Adapter / Adapter-Fehler', async () => {
  let f = await probe('auto', '', {});
  assert.deepEqual([f.hasGpu, f.adapter, f.selfTest], [false, false, false]);
  f = await probe('auto', '', nav(null));
  assert.deepEqual([f.hasGpu, f.adapter, f.selfTest], [true, false, false]);
  assert.equal(choose(f).api, 'webgl2');
  f = await probe('webgpu', '', { gpu: { requestAdapter: async () => { throw new Error('kaputt'); } } });
  assert.equal(f.adapter, false);
  assert.match(f.error, /kaputt/);
  assert.equal(choose(f).notify, true);
});

test('probe: Selbsttest bestanden → WebGPU; Software-Adapter nur bei ausdrücklichem Wunsch', async () => {
  const hw = { info: { vendor: 'amd', architecture: 'rdna-3' }, requestDevice: async () => fakeDevice() };
  let f = await probe('auto', '', nav(hw));
  assert.deepEqual([f.hasGpu, f.adapter, f.software, f.selfTest], [true, true, false, true]);
  assert.equal(choose(f).api, 'webgpu');
  let asked = 0;
  const sw = { info: { vendor: 'google', architecture: 'swiftshader' }, requestDevice: async () => { asked++; return fakeDevice(); } };
  f = await probe('auto', '', nav(sw));
  assert.equal(f.software, true);
  assert.equal(asked, 0, 'Automatik fordert für Software-Adapter kein Gerät an');
  assert.equal(choose(f).api, 'webgl2');
  f = await probe('webgpu', '', nav(sw));
  assert.equal(asked, 1);
  assert.equal(choose(f).api, 'webgpu');
});

test('probe: falsches Selbsttest-Bild, Validierungsfehler oder Gerätefehler → Rückfall', async () => {
  const mk = (dev) => nav({ info: { vendor: 'intel' }, requestDevice: async () => dev() });
  let f = await probe('auto', '', mk(() => fakeDevice([0, 0, 0, 0])));
  assert.equal(f.selfTest, false);
  assert.match(f.error, /falsche Pixel/);
  assert.equal(choose(f).api, 'webgl2');
  f = await probe('auto', '', mk(() => fakeDevice(undefined, { validation: { message: 'Pipeline ungültig' } })));
  assert.equal(f.selfTest, false);
  assert.match(f.error, /Pipeline ungültig/);
  f = await probe('webgpu', '', mk(() => { throw new Error('requestDevice abgelehnt'); }));
  assert.equal(f.selfTest, false);
  const d = choose(f);
  assert.equal(d.api, 'webgl2');
  assert.equal(d.notify, true);
});

test('probe: WebGL2 gewählt oder Fehler gemerkt → navigator.gpu wird gar nicht angefasst', async () => {
  let calls = 0;
  const n = { gpu: { requestAdapter: async () => { calls++; return null; } } };
  await probe('webgl2', '', n);
  await probe('auto', 'frühere Störung', n);
  assert.equal(calls, 0);
});

test('fail(): merkt den Grund in der Sitzung und lädt genau einmal neu', () => {
  const store = new Map(); let reloads = 0;
  const g = globalThis;
  const prev = { ss: g.sessionStorage, loc: g.location, warn: console.warn };
  Object.defineProperty(g, 'sessionStorage', { configurable: true, value: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } });
  Object.defineProperty(g, 'location', { configurable: true, value: { reload() { reloads++; }, search: '' } });
  console.warn = () => {};
  try {
    Gfx._failing = false;
    Gfx.fail('Renderfehler');
    Gfx.fail('zweiter Fehler');
    assert.equal(reloads, 1);
    assert.equal(store.get(Gfx.FAIL_KEY), 'Renderfehler');
    assert.equal(choose({ pref: 'webgpu', failed: store.get(Gfx.FAIL_KEY), ...OK }).api, 'webgl2');
    Gfx.clearFailure();
    assert.equal(store.has(Gfx.FAIL_KEY), false);
  } finally {
    console.warn = prev.warn; Gfx._failing = false;
    Object.defineProperty(g, 'sessionStorage', { configurable: true, value: prev.ss });
    Object.defineProperty(g, 'location', { configurable: true, value: prev.loc });
  }
});

test('index.html: keine feste Importmap mehr, gfxboot.js startet beide Wege; Offline-Cache kennt die WebGPU-Dateien', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(!/<script type="importmap">/.test(html), 'Importmap wird von gfxboot.js gesetzt');
  assert.ok(!/rel="modulepreload"/.test(html), 'modulepreload vor der Importmap würde sie sperren');
  assert.match(html, /<script src="js\/gfxboot\.js"><\/script>/);
  assert.match(html, /entry: 'js\/main\.js', gpuEntry: 'js\/gpu\/boot-gpu\.js'/);
  const lists = [...html.matchAll(/(?:preload|gpuPreload): \[([^\]]*)\]/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean));
  assert.ok(lists.length > 20);
  for (const f of lists) assert.ok(fs.existsSync(path.join(ROOT, f)), 'Vorab-Ladeliste: ' + f);
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  for (const f of ['js/gfxboot.js', 'js/gpu/boot-gpu.js', 'js/gpu/three-gpu.js', 'js/gpu/runtime.js', 'js/gpu/pipeline.js', 'js/gpu/materials.js', 'js/gpu/shaderports.js', 'js/gpu/environment-gpu.js', 'js/gpu/glbake.js',
    'vendor/three/three.webgpu.min.js', 'vendor/three/addons/tsl/display/BloomNode.js', 'vendor/three/addons/tsl/display/GTAONode.js', 'vendor/three/addons/tsl/display/DenoiseNode.js', 'vendor/three/addons/tsl/display/SSRNode.js', 'vendor/three/addons/csm/CSMShadowNode.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), f);
    assert.ok(sw.includes(`'./${f}'`), 'sw.js: ' + f);
  }
});

test('Kompatibilitätsschicht exportiert alles, was three.module.min.js exportiert (Addons bleiben importierbar)', async () => {
  globalThis.self = globalThis; // three.webgpu liest self.GPUShaderStage beim Laden
  if (typeof globalThis.navigator === 'undefined') globalThis.navigator = { userAgent: 'node' }; // Node 20 hat kein navigator
  const gl = await import(pathToFileURL(path.join(ROOT, 'vendor/three/three.module.min.js')).href);
  const gpu = await import(pathToFileURL(path.join(ROOT, 'js/gpu/three-gpu.js')).href);
  const missing = Object.keys(gl).filter((k) => !(k in gpu));
  assert.deepEqual(missing, []);
  assert.equal(typeof gpu.WebGPURenderer, 'function');
  assert.equal(typeof gpu.registerShaderPort, 'function');
  assert.notEqual(gpu.ShaderMaterial, gl.ShaderMaterial);
  assert.equal(gpu.REVISION, gl.REVISION, 'gleiche three-Revision in beiden Pfaden');
});

test('Jedes TSL-Gegenstück (js/gpu/shaderports.js) erkennt noch seinen GLSL-Shader im Quelltext', () => {
  const ports = fs.readFileSync(path.join(ROOT, 'js/gpu/shaderports.js'), 'utf8');
  const pairs = [...ports.matchAll(/registerShaderPort\('([\w-]+)', '([^']+)'/g)].map((m) => [m[1], m[2]]);
  assert.ok(pairs.length >= 8, 'mindestens 8 Gegenstücke');
  const src = ['main.js', 'geoscape.js', 'aircombat.js', 'tactical.js'].map((f) => fs.readFileSync(path.join(ROOT, 'js', f), 'utf8')).join('\n');
  for (const [name, needle] of pairs) assert.ok(src.includes(needle), `GLSL zu "${name}" geändert/entfernt – Gegenstück anpassen (Suchtext: ${needle})`);
  // Zählprobe: alle ShaderMaterials der Szenenmodule sind abgedeckt (Partikel/Karten-Backshader/Ersatzhimmel haben eigene WebGPU-Zweige)
  const count = (f) => (fs.readFileSync(path.join(ROOT, 'js', f), 'utf8').match(/new THREE\.ShaderMaterial\(/g) || []).length;
  assert.deepEqual({ main: count('main.js'), geoscape: count('geoscape.js'), aircombat: count('aircombat.js'), tactical: count('tactical.js'), environment: count('environment.js') },
    { main: 1, geoscape: 4, aircombat: 4, tactical: 2, environment: 1 }, 'neues ShaderMaterial? → TSL-Gegenstück in js/gpu/shaderports.js ergänzen');
});
