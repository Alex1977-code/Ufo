// WebGPU-Laufzeit (F4): legt den WebGPURenderer an, prüft ihn mit einem echten three-Bild und stellt die
// WebGPU-Bausteine unter globalThis.__aegisGpu bereit. Die übrigen Module (engine.js, models.js, environment.js …)
// fragen nur `globalThis.__aegisGpu` ab – ist es leer, läuft der unveränderte WebGL2-Pfad.
import * as THREE from 'three';
import { GpuPipeline } from './pipeline.js';
import * as materials from './materials.js';
import * as envGpu from './environment-gpu.js';
import { bakeGLSL, bakeToTexture } from './glbake.js';
import './shaderports.js';

// Ein Bild mit beleuchtetem PBR-Material in ein Renderziel zeichnen und zurücklesen (deckt Node-Aufbau,
// Pipeline-Erzeugung, Renderziele und Rücklesen ab – deutlich mehr als der Roh-Selbsttest in gfxboot.js).
async function selfTestFrame(renderer) {
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 10);
  cam.position.set(0, 0, 2);
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.2, 12, 8), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 }));
  scene.add(mesh, new THREE.AmbientLight(0xffffff, 1.5));
  const light = new THREE.DirectionalLight(0xffffff, 3); light.position.set(0, 0, 3); scene.add(light);
  const rt = new THREE.RenderTarget(8, 8, { depthBuffer: true });
  try {
    renderer.setRenderTarget(rt);
    renderer.render(scene, cam);
    renderer.setRenderTarget(null);
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 4, 8, 1); // eine Zeile (three r170 liest mehrzeilige Teilbereiche fehlerhaft)
    const lum = px[12] + px[13] + px[14];
    if (!(lum > 30)) throw new Error('Selbsttest-Bild ist schwarz (' + Array.from(px.slice(12, 16)).join(',') + ')');
  } finally {
    renderer.setRenderTarget(null);
    rt.dispose(); mesh.geometry.dispose(); mesh.material.dispose();
  }
}

// three r170 bindet für Tiefentexturen ohne Vergleichsfunktion (Tiefe lesen in GTAO, SSR, TSR) einen Sampler vom
// Layout-Typ „filtering“. Aktuelle WebGPU-Implementierungen lehnen diese Paarung ab („TextureSampleType::Depth …
// used with a Filtering sampler“). Korrektur an der einzigen Stelle, durch die alle Layouts laufen: Sampler direkt
// vor einer Tiefentextur werden „non-filtering“ (Tiefentexturen sind in three ohnehin NearestFilter).
function patchDepthSamplers(device) {
  const create = device.createBindGroupLayout.bind(device);
  device.createBindGroupLayout = (desc) => {
    const e = desc?.entries || [];
    for (let i = 0; i + 1 < e.length; i++) {
      if (e[i].sampler && e[i].sampler.type === undefined && e[i + 1].texture?.sampleType === 'depth') e[i].sampler.type = 'non-filtering';
    }
    return create(desc);
  };
}

// three r170 setzt mipmapFilter = minFilter. Für Texturen OHNE Mip-Filter (LinearFilter/NearestFilter – alle
// Renderziele der Bildpipeline) bedeutet das trilineares Filtern samt LOD-Berechnung, obwohl nur Stufe 0 existiert.
// Wie in WebGL (GL_LINEAR/GL_NEAREST = immer Stufe 0) wird der Sampler dann auf die Basisstufe festgelegt –
// gleiches Bild, deutlich billigeres Abtasten (v. a. auf Software-Adaptern, messbar auch auf integrierten GPUs).
const NO_MIP = new Set([THREE.LinearFilter, THREE.NearestFilter]);
export function patchSamplers(renderer) {
  const tu = renderer.backend.textureUtils, device = renderer.backend.device;
  if (!tu || tu.__aegisSampler) return;
  tu.__aegisSampler = true;
  const createSampler = tu.createSampler.bind(tu);
  let current = null;
  if (!device.__aegisCreateSampler) {
    const create = device.createSampler.bind(device);
    device.__aegisCreateSampler = true;
    device.__aegisCurrent = null;
    device.createSampler = (desc) => {
      const t = device.__aegisCurrent;
      if (t && desc && NO_MIP.has(t.minFilter)) { desc.mipmapFilter = 'nearest'; desc.lodMinClamp = 0; desc.lodMaxClamp = 0; desc.maxAnisotropy = 1; }
      return create(desc);
    };
  }
  tu.createSampler = (texture) => { device.__aegisCurrent = texture; try { return createSampler(texture); } finally { device.__aegisCurrent = current; } };
}

// three r170 führt übersetzte Knotengraphen und Pipelines in Caches, deren Schlüssel den MRT-Zustand des laufenden
// Durchgangs nicht enthalten. Wird dieselbe Szene einmal mit MRT (AO/SSR: Farbe + Normale …) und einmal ohne
// gezeichnet – etwa wenn der Nutzer die Umgebungsverdeckung während eines Einsatzes umschaltet –, landet eine
// Pipeline mit der falschen Zahl von Farbzielen im Durchgang („Attachment state … not compatible“, Bild wird
// verworfen). Der MRT-Aufbau geht deshalb in den Knoten-Schlüssel ein; daraus folgen getrennte Shader und Pipelines.
function patchMrtCacheKey(renderer) {
  const nodes = renderer._nodes;
  if (!nodes || nodes.__aegisMrt) return;
  nodes.__aegisMrt = true;
  const getCacheKey = nodes.getCacheKey.bind(nodes);
  nodes.getCacheKey = (scene, lightsNode) => {
    const key = getCacheKey(scene, lightsNode);
    const mrt = renderer.getMRT();
    if (!mrt) return key;
    let h = 7;
    for (const name of Object.keys(mrt.outputNodes || {})) for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 1000003;
    return key + h + 1;
  };
}

// three r170 teilt den übersetzten Knotenzustand zwischen Objekten mit gleichem Material und gleicher Attributliste.
// Für InstancedMesh hängt es die Objekt-ID nur an, wenn count > 1 ist. Die Pools des Spiels haben beim ersten Zeichnen
// oft 0 oder 1 Instanz (Fahrzeug-LODs, einzelne Requisiten) und teilen sich dann den Zustand – samt Instanzmatrizen –
// untereinander und sogar mit gewöhnlichen Meshes desselben Materials (Dächer lagen dadurch verdreht in der Szene).
// Deshalb bekommt jedes InstancedMesh einen eigenen Schlüssel.
function patchInstancedCacheKey(renderer) {
  const objects = renderer._objects;
  if (!objects || objects.__aegisInst) return;
  objects.__aegisInst = true;
  const create = objects.createRenderObject.bind(objects);
  let patched = false;
  objects.createRenderObject = (...args) => {
    const ro = create(...args);
    if (!patched) {
      patched = true;
      const proto = Object.getPrototypeOf(ro);
      if (!proto.__aegisInst) {
        proto.__aegisInst = true;
        const getMaterialCacheKey = proto.getMaterialCacheKey;
        proto.getMaterialCacheKey = function () {
          const key = getMaterialCacheKey.call(this);
          return this.object?.isInstancedMesh ? key + '|i' + this.object.id : key;
        };
        if (ro.object?.isInstancedMesh) ro.initialCacheKey = ro.getCacheKey();
      }
    }
    return ro;
  };
}

// Schattenfilter zur Laufzeit wechseln (Einstellung „Schattenqualität“): three r170 merkt sich je Licht den einmal
// gebauten Schattenknoten samt Filter. Für den Wechsel werden die gemerkten Knoten der Szene verworfen; die
// Materialien übersetzt Engine.refreshMaterials() danach neu. Lichter mit eigenem Schattenknoten (CSM) bleiben
// unangetastet – dort greift der neue Filter beim nächsten Szenenaufbau.
export function resetShadowNodes(renderer, scene, camera) {
  try {
    const ln = renderer.lighting.getNode(scene, camera);
    // _lightNodes wird je Bild verworfen; die Lichtknoten selbst liegen in einer three-internen WeakMap je Licht
    if (ln && !ln._lightNodes && ln._lights?.length) ln.setupLightsNode({ renderer });
    const lights = ln?._lightNodes || [];
    for (const n of lights) {
      if (!n?.shadowNode || n.light?.shadow?.shadowNode) continue;
      try { n.shadowNode.dispose(); } catch { /* noch nie gezeichnet */ }
      n.shadowNode = null; n.shadowColorNode = null;
      if (n.baseColorNode) n.colorNode = n.baseColorNode;
    }
  } catch (e) { console.warn('AEGIS/WebGPU: Schattenknoten nicht zurücksetzbar', e); }
}

export async function initGpu() {
  const renderer = new THREE.WebGPURenderer({ antialias: false, powerPreference: 'high-performance', alpha: false });
  await renderer.init();
  if (!renderer.backend?.isWebGPUBackend) throw new Error('three hat kein WebGPU-Backend erhalten');
  const device = renderer.backend.device;
  patchDepthSamplers(device);
  patchSamplers(renderer);
  patchMrtCacheKey(renderer);
  patchInstancedCacheKey(renderer);
  const gpu = {
    api: 'webgpu', renderer, device, Pipeline: GpuPipeline, materials, env: envGpu, bakeGLSL, bakeToTexture, patchSamplers, patchInstancedCacheKey, resetShadowNodes,
    errors: [], errorCount: 0, // unbehandelte WebGPU-Validierungsfehler (für Tests/Diagnose)
    lost: false,
  };
  device.addEventListener?.('uncapturederror', (ev) => {
    const msg = String(ev?.error?.message || ev).slice(0, 400);
    if (gpu.errors.length < 50) gpu.errors.push(msg);
    console.warn('AEGIS/WebGPU: Validierungsfehler', msg);
    // Einzelne Meldungen sind verkraftbar; eine Serie heißt: Bilder werden verworfen (schwarze Fläche) → Rückfall
    if (++gpu.errorCount === 25) globalThis.AegisGfx?.fail('WebGPU-Validierungsfehler: ' + msg.split('\n')[0]);
  });
  device.lost?.then((info) => {
    if (info?.reason === 'destroyed') return;
    gpu.lost = true;
    globalThis.AegisGfx?.fail('WebGPU-Gerät verloren' + (info?.message ? ': ' + info.message : ''));
  });
  globalThis.__aegisGpu = gpu; // vor dem Selbsttest: der Zweit-Renderer-Ersatz und Materialien greifen darauf zu
  try { await selfTestFrame(renderer); } catch (e) { globalThis.__aegisGpu = null; try { renderer.dispose(); } catch { /* */ } throw e; }
  return gpu;
}
