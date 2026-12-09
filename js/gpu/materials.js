// TSL-Gegenstücke zu den onBeforeCompile-Erweiterungen (F4). Die GLSL-Fassungen bleiben in den jeweiligen Modulen
// für WebGL2 bestehen; im WebGPU-Pfad rufen sie stattdessen die Funktionen hier (über globalThis.__aegisGpu.materials).
//
// Prinzip: Der WebGPURenderer baut aus jedem klassischen Material (MeshStandardMaterial …) beim Übersetzen ein
// Node-Material und kopiert dabei ALLE aufzählbaren Eigenschaften. Deshalb genügt es, Node-Eigenschaften
// (colorNode, roughnessNode, normalNode, opacityNode …) bzw. überschriebene setup-Methoden direkt am klassischen
// Material abzulegen – Farben, Texturen, Transparenz usw. bleiben wie gewohnt änderbar (Material-Referenzknoten).
import * as THREE from 'three';
import {
  texture, uniform, reference, positionWorld, positionLocal, vec2, vec3, vec4, float, select, mix, clamp, smoothstep, step,
  attribute, uv, materialColor, materialRoughness, materialOpacity, materialEmissive, bumpMap, normalMap, Fn, floor, fract,
  positionViewDirection, transformedNormalView, abs, dot, pow, varying,
} from 'three/tsl';

const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;

// Programm-Schlüssel: Materialien mit gleichem Schlüssel teilen sich den übersetzten Knotengraphen. Erweiterungen
// hängen ihr Kürzel an; Graphen mit materialeigenen Uniform-Knoten brauchen zusätzlich einen eindeutigen Anteil.
function addKey(mat, part) {
  const prev = Object.prototype.hasOwnProperty.call(mat, '__gpuKey') ? mat.__gpuKey : '';
  Object.defineProperty(mat, '__gpuKey', { value: prev + '|' + part, enumerable: false, writable: true, configurable: true });
  mat.customProgramCacheKey = function () { return 'gpu' + this.type + this.__gpuKey; };
}
// setup-Methode des späteren Node-Materials umhüllen (wird als eigene Eigenschaft mitkopiert)
function wrapSetup(mat, name, fn) {
  const prev = Object.prototype.hasOwnProperty.call(mat, name) ? mat[name] : null;
  mat[name] = function (builder) {
    const base = prev ? prev.call(this, builder) : Object.getPrototypeOf(this)[name].call(this, builder);
    return fn.call(this, base, builder);
  };
}

// ---------------------------------------------------------------------------------------------
// Nebel des Krieges (models.js patchFog): Lichtergebnis × Sichtbarkeitskarte über Welt-XZ, vor dem Szenennebel
// ---------------------------------------------------------------------------------------------
let _fog = null;
function fogNodes(fogUniforms) {
  if (_fog) return _fog;
  const map = texture(WHITE);
  const size = reference('value', 'vec2', fogUniforms.fogMapSize);
  const outside = reference('value', 'float', fogUniforms.fogOutside);
  const fuv = positionWorld.xz.div(size).add(0.5);
  const inside = fuv.x.greaterThanEqual(0.0).and(fuv.y.greaterThanEqual(0.0)).and(fuv.x.lessThanEqual(1.0)).and(fuv.y.lessThanEqual(1.0));
  const factor = select(inside, map.uv(fuv).r, outside);
  _fog = { map, size, outside, fuv, factor, uniforms: fogUniforms };
  return _fog;
}
/** Vor jedem Bild: Texturwechsel der Nebelkarte übernehmen (Uniform-Objekt wird von tactical.js neu belegt) */
export function syncFrame() {
  if (_fog) { const t = _fog.uniforms.fogMap.value || WHITE; if (_fog.map.value !== t) _fog.map.value = t; }
}

export function patchFog(mat, fogUniforms) {
  if (!mat || mat.userData.fogPatched) return mat;
  mat.userData.fogPatched = true;
  const F = fogNodes(fogUniforms);
  wrapSetup(mat, 'setupLighting', (outgoing) => outgoing.mul(F.factor));
  addKey(mat, 'fog');
  return mat;
}
