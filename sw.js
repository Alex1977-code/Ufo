// Service Worker: Offline-Cache für die installierbare App (PWA)
const CACHE = 'aegis-eb2d7460';
const ASSETS = [
  './', './index.html', './css/style.css', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
  './js/main.js', './js/engine.js', './js/util.js', './js/data.js', './js/input.js', './js/ui.js', './js/audio.js', './js/game.js',
  './js/geoscape.js', './js/aircombat.js', './js/shaders.js', './js/tacmap.js', './js/tactical.js', './js/models.js', './js/cheats.js', './js/equip.js', './js/cast.js', './js/basescape.js', './js/craftmodels.js', './js/characters.js', './js/figures.js', './js/faces.js', './js/alienai.js', './js/tacrules.js', './js/herocar.js', './js/heavyvehicles.js', './js/vegetation.js',
  './vendor/three/three.module.min.js',
  // Grafik-API (F4): Startwahl + WebGPU-Pfad (three.webgpu r170, TSL-Addons, eigene TSL-Pipeline) – offline in beiden Pfaden lauffähig
  './js/gfxboot.js', './js/gpu/boot-gpu.js', './js/gpu/three-gpu.js', './js/gpu/runtime.js', './js/gpu/pipeline.js', './js/gpu/materials.js',
  './js/gpu/shaderports.js', './js/gpu/environment-gpu.js', './js/gpu/glbake.js', './vendor/three/three.webgpu.min.js',
  './vendor/three/addons/tsl/display/BloomNode.js', './vendor/three/addons/tsl/display/GTAONode.js', './vendor/three/addons/tsl/display/DenoiseNode.js',
  './vendor/three/addons/tsl/display/SSRNode.js', './vendor/three/addons/csm/CSMShadowNode.js',
  './fonts/orbitron-latin.woff2', './fonts/rajdhani-500-latin.woff2', './fonts/rajdhani-500-latin-ext.woff2', './fonts/rajdhani-600-latin.woff2', './fonts/rajdhani-600-latin-ext.woff2', './fonts/rajdhani-700-latin.woff2', './fonts/rajdhani-700-latin-ext.woff2',
  './vendor/three/addons/postprocessing/EffectComposer.js', './vendor/three/addons/postprocessing/RenderPass.js',
  './vendor/three/addons/postprocessing/ShaderPass.js', './vendor/three/addons/postprocessing/UnrealBloomPass.js',
  './vendor/three/addons/postprocessing/OutputPass.js', './vendor/three/addons/postprocessing/Pass.js', './vendor/three/addons/postprocessing/MaskPass.js',
  './vendor/three/addons/shaders/CopyShader.js', './vendor/three/addons/shaders/LuminosityHighPassShader.js', './vendor/three/addons/shaders/OutputShader.js',
  './vendor/three/addons/postprocessing/GTAOPass.js', './vendor/three/addons/shaders/GTAOShader.js', './vendor/three/addons/shaders/PoissonDenoiseShader.js',
  './vendor/three/addons/math/SimplexNoise.js',
  // Realistisches Rendering (G1): Umgebungslicht, Schatten, Spiegelungen; HDRIs in 1K (2K wird bei Bedarf nachgeladen und gecacht)
  './js/environment.js', './vendor/three/addons/loaders/RGBELoader.js', './vendor/three/addons/csm/CSM.js', './vendor/three/addons/csm/CSMShader.js', './vendor/three/addons/csm/CSMFrustum.js',
  './vendor/three/addons/postprocessing/SSRPass.js', './vendor/three/addons/shaders/SSRShader.js', './assets/hdri/hdri.json',
  './assets/hdri/kloofendal_48d_partly_cloudy_puresky_1k.hdr', './assets/hdri/kloofendal_overcast_puresky_1k.hdr', './assets/hdri/qwantani_dusk_2_puresky_1k.hdr',
  './assets/hdri/shanghai_bund_1k.hdr', './assets/hdri/small_hangar_01_1k.hdr',
  // Asset-Viewer (G3): eigenständige Seite viewer.html
  './viewer.html', './js/viewer.js', './css/viewer.css', './js/vehiclematerials.js', './vendor/three/addons/controls/OrbitControls.js',
  // Statisch importierte Addons des Startgraphen (characters.js/herocar.js/heavyvehicles.js) – ohne sie startet das Spiel offline nicht
  './vendor/three/addons/loaders/GLTFLoader.js', './vendor/three/addons/libs/meshopt_decoder.module.js',
  './vendor/three/addons/utils/SkeletonUtils.js', './vendor/three/addons/utils/BufferGeometryUtils.js',
  // Figuren (G4), PBR-Boden (G6) und Asset-Liste des Viewers; 2K-HDRIs werden NICHT vorab geladen
  './assets/manifest.json',
  './assets/characters/human_m_01.glb', './assets/characters/human_m_02.glb', './assets/characters/human_m_03.glb',
  './assets/characters/human_f_01.glb', './assets/characters/human_f_02.glb', './assets/characters/human_f_03.glb',
  './assets/textures/asphalt/albedo.webp', './assets/textures/asphalt/normal.webp', './assets/textures/asphalt/roughness.webp',
  './assets/textures/concrete/albedo.webp', './assets/textures/concrete/normal.webp', './assets/textures/concrete/roughness.webp',
  './assets/textures/grass/albedo.webp', './assets/textures/grass/normal.webp', './assets/textures/grass/roughness.webp',
  './assets/textures/sand/albedo.webp', './assets/textures/sand/normal.webp', './assets/textures/sand/roughness.webp',
  './assets/textures/snow/albedo.webp', './assets/textures/snow/normal.webp', './assets/textures/snow/roughness.webp',
  './assets/textures/dirt/albedo.webp', './assets/textures/dirt/normal.webp', './assets/textures/dirt/roughness.webp',
  './assets/textures/sidewalk_pavers/albedo.webp', './assets/textures/sidewalk_pavers/normal.webp', './assets/textures/sidewalk_pavers/roughness.webp',
  './assets/textures/wood_floor/albedo.webp', './assets/textures/wood_floor/normal.webp', './assets/textures/wood_floor/roughness.webp',  // Vegetation (F6): Rinde, Fels, Laub-/Nadel-Atlanten
  './assets/textures/vegetation/bark_oak_albedo.webp', './assets/textures/vegetation/bark_oak_normal.webp', './assets/textures/vegetation/bark_pine_albedo.webp', './assets/textures/vegetation/bark_pine_normal.webp',
  './assets/textures/vegetation/bark_palm_albedo.webp', './assets/textures/vegetation/bark_palm_normal.webp', './assets/textures/vegetation/rock_albedo.webp', './assets/textures/vegetation/rock_normal.webp',
  './assets/textures/vegetation/leaf_broad.webp', './assets/textures/vegetation/leaf_birch.webp', './assets/textures/vegetation/needle.webp', './assets/textures/vegetation/fern.webp',
];
// Einzeln cachen: eine fehlende Datei lässt die Installation nicht scheitern
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.all(ASSETS.map((u) => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
// vendor/ und fonts/ ändern sich nie: Cache zuerst. Rest: Netzwerk zuerst (3 s Timeout), dann Cache.
const NET_TIMEOUT = 3000;
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const store = (res) => { if (res && res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {})); } return res; };
  if (/\/(vendor|fonts)\//.test(url.pathname)) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then(store)));
    return;
  }
  e.respondWith(new Promise((resolve) => {
    let done = false;
    const fromCache = () => caches.match(req, { ignoreSearch: true });
    const timer = setTimeout(() => { fromCache().then((hit) => { if (hit && !done) { done = true; resolve(hit); } }); }, NET_TIMEOUT);
    fetch(req).then(store).then((res) => { clearTimeout(timer); if (!done) { done = true; resolve(res); } })
      .catch(() => { clearTimeout(timer); fromCache().then((hit) => { if (!done) { done = true; resolve(hit || Response.error()); } }); });
  }));
});
