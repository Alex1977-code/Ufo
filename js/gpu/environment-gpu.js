// Umgebungslicht und Sonnenschatten im WebGPU-Pfad (F4) – Gegenstück zu den WebGL2-Teilen von js/environment.js.
//
//  • HDRI/PMREM: three r170 kennt unter WebGPU kein scene.environmentRotation. Die Drehung um die Hochachse wird
//    deshalb in die Equirect-Daten eingerechnet (Spalten rollen) und DANACH die PMREM erzeugt – je (Preset,
//    Qualität, Drehung) einmal, gecacht. Der Hintergrund nutzt dieselbe (bereits gedrehte) PMREM.
//  • Prozedurale Ersatzumgebung: Himmelsverlauf + Sonne werden auf der CPU als kleine Equirect-Karte berechnet
//    (kein Shader nötig) und wie ein HDRI weiterverarbeitet.
//  • CSM: CSMShadowNode (three r170, addons/csm) an EINER Richtungslichtquelle statt der Shader-Chunk-Fassung.
import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';

const TAU = Math.PI * 2;
const _hdr = new Map();   // url → Promise<DataTexture (Equirect, HalfFloat)>
const rotKey = (rot) => Math.round(((rot % TAU) + TAU) % TAU * 1000);

// Equirect-Daten um die Hochachse drehen: neu(u) = alt(u + rot/2π)
function rolled(src, rot) {
  const { data, width: w, height: h } = src.image;
  const shift = ((Math.round((rot / TAU) * w) % w) + w) % w;
  if (!shift) return src;
  const out = new data.constructor(data.length), row = w * 4, k = shift * 4;
  for (let y = 0; y < h; y++) {
    const o = y * row;
    out.set(data.subarray(o + k, o + row), o);
    out.set(data.subarray(o, o + k), o + row - k);
  }
  const t = new THREE.DataTexture(out, w, h, src.format, src.type);
  t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = src.colorSpace;
  t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.flipY = src.flipY;
  t.needsUpdate = true;
  return t;
}

function toPMREM(pmrem, equirect, rot, userData) {
  const src = rolled(equirect, rot);
  const rt = pmrem.fromEquirectangular(src);
  if (src !== equirect) src.dispose();
  rt.texture.userData = userData;
  return rt.texture;
}

function loadHDR(url) {
  if (!_hdr.has(url)) {
    _hdr.set(url, new Promise((resolve, reject) => {
      new RGBELoader().setDataType(THREE.HalfFloatType).load(url, (hdr) => { hdr.mapping = THREE.EquirectangularReflectionMapping; resolve(hdr); }, undefined, (e) => { _hdr.delete(url); reject(e); });
    }));
  }
  return _hdr.get(url);
}

/** HDRI laden → gedrehte PMREM. Lehnt ab, wenn die Datei fehlt (Aufrufer nimmt dann die Ersatzumgebung). */
export function loadEnvironmentGpu({ pmrem, url, rot, userData }) {
  return loadHDR(url).then((hdr) => toPMREM(pmrem, hdr, rot, userData));
}

/** Prozedurale Ersatzumgebung (Farben wie buildFallback in environment.js) als gedrehte PMREM */
export function fallbackEnvironmentGpu({ pmrem, fb, rot, userData }) {
  const W = 256, H = 128, data = new Uint16Array(W * H * 4);
  const top = new THREE.Color(fb.top), hor = new THREE.Color(fb.hor), ground = new THREE.Color(fb.ground);
  const sd = new THREE.Vector3(...fb.sunDir).normalize();
  const cosSun = Math.cos(Math.atan2(7, 80)); // Sonnenscheibe: Kugel r = 7 in 80 Entfernung
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const hf = THREE.DataUtils.toHalfFloat, one = hf(1);
  for (let y = 0; y < H; y++) {
    // Equirect wie three: v = asin(d.y)/π + 0.5 (Zeile 0 = unten, flipY = false), u = atan2(d.z, d.x)/2π + 0.5
    const lat = ((y + 0.5) / H - 0.5) * Math.PI, dy = Math.sin(lat), cl = Math.cos(lat);
    for (let x = 0; x < W; x++) {
      const lon = ((x + 0.5) / W - 0.5) * TAU, dx = Math.cos(lon) * cl, dz = Math.sin(lon) * cl;
      let r, g, b;
      if (dx * sd.x + dy * sd.y + dz * sd.z > cosSun) { r = fb.sun[0]; g = fb.sun[1]; b = fb.sun[2]; }
      else if (dy > 0) { const t = ss(0, 0.6, dy); r = hor.r + (top.r - hor.r) * t; g = hor.g + (top.g - hor.g) * t; b = hor.b + (top.b - hor.b) * t; }
      else { const t = ss(0, 0.12, -dy); r = hor.r + (ground.r - hor.r) * t; g = hor.g + (ground.g - hor.g) * t; b = hor.b + (ground.b - hor.b) * t; }
      const i = (y * W + x) * 4;
      data[i] = hf(r); data[i + 1] = hf(g); data[i + 2] = hf(b); data[i + 3] = one;
    }
  }
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
  t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.LinearSRGBColorSpace;
  t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true;
  const tex = toPMREM(pmrem, t, rot, userData);
  t.dispose();
  return tex;
}
export { rotKey };

// ---------------------------------------------------------------------------------------------
// Sonne mit kaskadierten Schatten – gleiche API wie createSunWithCSM() in environment.js
// ---------------------------------------------------------------------------------------------
export function createSunWithCSMGpu(scene, camera, opts, engine) {
  const mobile = !!engine?.mobile;
  const size = opts.shadowMapSize || Math.min(engine?.shadowSize || 2048, mobile ? 1024 : 2048);
  const dir = (opts.direction ? new THREE.Vector3().copy(opts.direction) : new THREE.Vector3(-0.5, -1, -0.35)).normalize();
  const light = new THREE.DirectionalLight(new THREE.Color(opts.color ?? 0xfff0d8), opts.intensity ?? 3);
  light.castShadow = true;
  light.shadow.mapSize.set(size, size);
  light.shadow.camera.near = opts.lightNear || 1;
  light.shadow.camera.far = opts.lightFar || 600;
  light.shadow.bias = opts.shadowBias ?? -0.0002;
  light.shadow.normalBias = opts.normalBias ?? 0.04;
  const place = () => { light.position.copy(dir).multiplyScalar(-200); light.target.position.set(0, 0, 0); light.target.updateMatrixWorld(); light.updateMatrixWorld(); };
  place();
  const csm = new CSMShadowNode(light, { cascades: opts.cascades || (mobile ? 2 : 3), maxFar: opts.maxFar || 150, mode: opts.mode || 'practical', lightMargin: opts.lightMargin || 60 });
  csm.fade = opts.fade !== false;
  light.shadow.shadowNode = csm;
  // CSMShadowNode klont light.shadow je Kaskade – den (von der Engine gesetzten) Filterknoten mitnehmen (PCSS)
  const cloneShadow = light.shadow.clone.bind(light.shadow);
  light.shadow.clone = () => { const c = cloneShadow(); c.filterNode = light.shadow.filterNode || null; return c; };
  scene.add(light, light.target);
  return {
    csm, lights: [light], gpu: true,
    setupMaterial() {}, setupAll() {}, setupScene() {}, // Node-Materialien brauchen keinen Patch
    update() { camera.updateMatrixWorld(); },
    updateFrustums() { if (csm.camera) csm.updateFrustums(); },
    setDirection(v) { dir.copy(v).normalize(); place(); },
    setColor(c) { light.color.set(c); },
    setIntensity(i) { light.intensity = i; },
    setCastShadow(on) { light.castShadow = !!on; },
    dispose() { scene.remove(light, light.target); try { csm.dispose(); } catch { /* */ } light.dispose?.(); },
  };
}
