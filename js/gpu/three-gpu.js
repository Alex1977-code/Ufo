// „three“ im WebGPU-Pfad (F4): three.webgpu.min.js (r170, enthält Kern + WebGPURenderer + TSL) plus eine
// Kompatibilitätsschicht für alles, was der WebGPU-Build nicht (so) exportiert. Die Importmap aus js/gfxboot.js
// bildet "three", "three/webgpu" und "three/tsl" im WebGPU-Pfad auf DIESE Datei ab – so sehen Spielmodule und
// Addons genau EINE three-Instanz. Im WebGL2-Pfad wird diese Datei nie geladen.
//
// Ersetzt/ergänzt:
//   ShaderMaterial / RawShaderMaterial – GLSL läuft unter WebGPU nicht. Die Klasse hier ist ein Node-Material, das
//       anhand des GLSL-Quelltexts ein registriertes TSL-Gegenstück sucht (js/gpu/shaderports.js). Die Szenenmodule
//       bleiben dadurch unverändert (uniforms-Objekte werden per Referenz weiterbenutzt). Ohne Gegenstück: neutrales
//       Ersatzmaterial + einmalige Warnung (siehe SHADER_FALLBACKS).
//   WebGLRenderer – eigener Zweit-Renderer (Ausrüstungs-Vorschau): hier ein WebGPURenderer auf demselben GPUDevice.
//   UniformsUtils, ShaderChunk, ShaderLib, UniformsLib, WebGLUtils, TextureUtils – nur damit die GLSL-Addons
//       (EffectComposer & Co.) weiterhin importierbar sind; benutzt werden sie im WebGPU-Pfad nicht.
export * from '../../vendor/three/three.webgpu.min.js';
import { MeshBasicNodeMaterial, WebGPURenderer, Color, InstanceNode } from '../../vendor/three/three.webgpu.min.js';

// ---------------------------------------------------------------------------------------------
// InstancedMesh-Pools: three r170 legt die Instanzmatrizen beim Übersetzen nach dem AKTUELLEN mesh.count an
// (≤ 1000 → Uniform-Feld der Länge count, sonst Attribute). Das Spiel füllt seine Pools aber erst später
// (count = 0 beim Aufbau, Kapazität bis einige Tausend): das Feld wäre zu kurz bzw. der Uniform-Puffer der ganzen
// Kapazität größer als die 64-KiB-Grenze. Deshalb entscheidet hier die KAPAZITÄT (instanceMatrix.count).
// ---------------------------------------------------------------------------------------------
const instanceSetup = InstanceNode.prototype.setup;
// Zusätzlich wird der Instanzmatrix-Knoten des gerade übersetzten Meshes vermerkt (__aegisIM): Die Vegetation
// (materials.js vegetation) braucht im positionNode/normalNode den Instanz-Ursprung und die unverformte Geometrie
// (Wind-Phase, Ausdünnung nach Abstand, Druckkarte). InstanceNode.setup läuft beim Bauen vor dem positionNode-Rumpf.
const stashIM = (node) => { const m = node.instanceMesh; if (m) Object.defineProperty(m, '__aegisIM', { value: node.instanceMatrixNode, configurable: true, writable: true, enumerable: false }); };
InstanceNode.prototype.setup = function (builder) {
  const mesh = this.instanceMesh, cap = mesh?.instanceMatrix?.count ?? 0, count = mesh?.count ?? 0;
  if (!mesh || cap <= count) { const r = instanceSetup.call(this, builder); stashIM(this); return r; }
  mesh.count = cap;
  try { const r = instanceSetup.call(this, builder); stashIM(this); return r; } finally { mesh.count = count; }
};

// ---------------------------------------------------------------------------------------------
// ShaderMaterial → TSL-Gegenstück
// ---------------------------------------------------------------------------------------------
const PORTS = [];
export const SHADER_FALLBACKS = []; // Namen/Anfänge der Shader ohne TSL-Gegenstück (für Bericht und Tests)
/** test: Teilzeichenkette des Fragment- oder Vertex-Shaders (oder Funktion (fs, vs) → bool); build(mat, uniforms, params) setzt die Nodes */
export function registerShaderPort(name, test, build) { PORTS.push({ name, test, build }); }

export class ShaderMaterial extends MeshBasicNodeMaterial {
  constructor(parameters = {}) {
    super();
    const { uniforms = {}, vertexShader = '', fragmentShader = '', defines, glslVersion, extensions, ...rest } = parameters;
    this.uniforms = uniforms;
    this.vertexShader = vertexShader;
    this.fragmentShader = fragmentShader;
    this.fog = false; // eigene Shader rechnen ihren Dunst selbst
    this.lights = false;
    this.setValues(rest);
    const port = PORTS.find((p) => (typeof p.test === 'function' ? p.test(fragmentShader, vertexShader) : fragmentShader.includes(p.test) || vertexShader.includes(p.test)));
    this.portName = port ? port.name : null;
    if (port) port.build(this, uniforms, parameters);
    else {
      const head = (fragmentShader.replace(/\s+/g, ' ').slice(0, 80)) || '(leer)';
      if (!SHADER_FALLBACKS.includes(head)) { SHADER_FALLBACKS.push(head); console.warn('AEGIS/WebGPU: kein TSL-Gegenstück für ShaderMaterial – neutrales Ersatzmaterial:', head); }
      this.color = new Color(0x404850);
    }
  }
}
export { ShaderMaterial as RawShaderMaterial };

// ---------------------------------------------------------------------------------------------
// Zweit-Renderer (new THREE.WebGLRenderer(...) in js/equip.js): WebGPURenderer auf dem Gerät des Haupt-Renderers.
// Vor Abschluss von init() wird nichts gezeichnet (die Vorschau zeichnet ohnehin jedes Bild neu).
// ---------------------------------------------------------------------------------------------
export class WebGLRenderer extends WebGPURenderer {
  constructor(parameters = {}) {
    const main = globalThis.__aegisGpu?.renderer;
    const device = main?.backend?.device;
    if (!device) throw new Error('WebGPU-Gerät nicht verfügbar');
    super({ ...parameters, device, antialias: parameters.antialias !== false });
    this.__ready = false;
    this.init().then(() => { const g = globalThis.__aegisGpu; g?.patchSamplers?.(this); g?.patchInstancedCacheKey?.(this); this.__ready = true; }).catch((e) => console.warn('AEGIS/WebGPU: Zweit-Renderer nicht verfügbar', e));
    this.renderLists = { dispose() {} };
  }
  render(scene, camera) { if (this.__ready) return super.render(scene, camera); return undefined; }
  clear(...a) { if (this.__ready) return super.clear(...a); return undefined; }
  forceContextLoss() {} // das GPUDevice gehört dem Haupt-Renderer (three r170 zerstört es in dispose() nicht)
}

// ---------------------------------------------------------------------------------------------
// Fehlende Exporte des WebGPU-Builds (nur für die Importierbarkeit der GLSL-Addons)
// ---------------------------------------------------------------------------------------------
const cloneUniforms = (src) => {
  const dst = {};
  for (const u in src) {
    dst[u] = {};
    for (const p in src[u]) {
      const v = src[u][p];
      if (v && (v.isColor || v.isMatrix3 || v.isMatrix4 || v.isVector2 || v.isVector3 || v.isVector4 || v.isTexture || v.isQuaternion)) dst[u][p] = v.isRenderTargetTexture ? null : v.clone();
      else if (Array.isArray(v)) dst[u][p] = v.slice();
      else dst[u][p] = v;
    }
  }
  return dst;
};
export const UniformsUtils = {
  clone: cloneUniforms,
  merge(list) { const m = {}; for (const u of list) Object.assign(m, cloneUniforms(u)); return m; },
};
export const ShaderChunk = {};
export const ShaderLib = {};
export const UniformsLib = {};
export const WebGLUtils = undefined;
export const TextureUtils = undefined;
