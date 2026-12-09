// AEGIS – Vegetation und Umgebung (F6): instanziertes Gras mit Wind, prozedurale Bäume (Rinde mit Normal-Map,
// Laub-Cards aus CC0-Blattfotos, LOD nah/mittel/Impostor, Kronen-Ausblendung über Einheiten), Büsche, Hecken, Felsen,
// Bodendetails, Baumreihen und Hügel außerhalb der Karte. Alle Materialien tragen den Nebel-des-Krieges-Patch (patchFog).
// Texturen: assets/textures/vegetation/ (Poly Haven, CC0 – siehe assets/CREDITS.md); fehlen sie, bleiben einfarbige Platzhalter.
import * as THREE from 'three';
import { TILE, patchFog, tx } from './models.js';

// ======================= Einstellungen =======================
// engine.settings.vegetation: 'low' | 'med' | 'high' (Standard: Handy/schwache Geräte low, sonst high)
export const VEG_LEVELS = ['low', 'med', 'high'];
export function vegLevel(engine) {
  const v = engine?.settings?.vegetation;
  if (VEG_LEVELS.includes(v)) return v;
  if (engine?.mobile) return 'low';
  try {
    const nav = globalThis.navigator || {};
    if ((nav.deviceMemory && nav.deviceMemory < 3) || (nav.hardwareConcurrency && nav.hardwareConcurrency <= 2)) return 'low';
  } catch { /* */ }
  return 'high';
}
const LEVEL = {
  //        Büschel je Feld (×Bodentyp), Halme je Büschel, Obergrenze, Ausdünnung (ab, bis, Rest), LOD-Abstände, Varianten, Details, Randbäume
  low: { tufts: 5, blades: 3, cap: 9000, thin: [16, 46, 0.3], lod: [-1, 34], variants: 2, detail: 0.3, rim: 0.22, flowers: 120 },
  med: { tufts: 9, blades: 4, cap: 22000, thin: [22, 60, 0.3], lod: [20, 52], variants: 3, detail: 0.65, rim: 0.6, flowers: 350 },
  high: { tufts: 14, blades: 5, cap: 38000, thin: [26, 72, 0.32], lod: [30, 66], variants: 3, detail: 1, rim: 1, flowers: 700 },
};

// ======================= Gemeinsame Uniforms =======================
const whiteTex = () => { const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat); t.needsUpdate = true; return t; };
export const vegUniforms = {
  vegTime: { value: 0 },
  vegFrame: { value: 0 },
  vegWind: { value: new THREE.Vector3(0.8, 0.6, 1) }, // Richtung (x, z) und Stärke
  vegClim: { value: new THREE.Vector2(0, 0) }, // x = Schnee (Arktis), y = Trockenheit (Wüste)
  vegSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3) },
  vegSunCol: { value: new THREE.Color(0, 0, 0) },
  vegPress: { value: null }, // R = niedergedrückt, G = verbrannt (je Halbfeld)
  vegMapSize: { value: new THREE.Vector2(1, 1) },
  vegThin: { value: new THREE.Vector4(26, 72, 0.32, 0.02) },
};

// ======================= Texturen =======================
const TEX_BASE = new URL('../assets/textures/vegetation/', import.meta.url).href;
const _tex = {};
let _pending = 0;
function vtex(name, { srgb = true, repeat = true, color = '#4a5a30', alpha = false } = {}) {
  if (_tex[name]) return _tex[name];
  const c = document.createElement('canvas'); c.width = c.height = 4;
  const g = c.getContext('2d'); if (!alpha) { g.fillStyle = color; g.fillRect(0, 0, 4, 4); } // Laub: bis zum Laden unsichtbar statt voller Flächen
  const t = new THREE.Texture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.anisotropy = 4; t.needsUpdate = true;
  t.userData.ready = false;
  _pending++;
  const img = new Image();
  img.onload = () => { t.dispose(); t.image = img; t.needsUpdate = true; t.userData.ready = true; _pending--; _texEpoch++; }; // dispose: der Speicher des Platzhalters hat eine feste Größe
  img.onerror = () => { _pending--; console.warn('AEGIS: Vegetationstextur fehlt – Platzhalter', name); };
  img.src = TEX_BASE + name + '.webp';
  return (_tex[name] = t);
}
let _texEpoch = 0;
// Vorab laden (beim Start), damit Bäume im ersten Einsatz nicht nachladen
export function vegPreload() { try { for (const k of Object.keys(LEAF_TEX)) leafMat(k); for (const k of Object.keys(BARK_TEX)) barkMat(k); rockMat(); } catch { /* ohne DOM (Tests) */ } }
if (typeof document !== 'undefined') setTimeout(vegPreload, 0);
export const vegTexturesPending = () => _pending;

// ======================= Shader-Bausteine =======================
const NOFLIP_NORMAL = 'vec3 normal = normalize( vNormal );\n\tvec3 nonPerturbedNormal = normal;';
const VEG_PARS_V = `
#ifdef VEG_INVARIANT
  invariant gl_Position;
#endif
attribute vec4 aVeg;
uniform float vegTime; uniform vec3 vegWind;
varying float vVegSnow;
#ifdef VEG_FADE
  attribute float aFade; varying float vVegFade;
#endif`;
const VEG_BEGIN_V = `
vec3 transformed = vec3( position );
{
  #ifdef USE_INSTANCING
    mat4 vegM = modelMatrix * instanceMatrix;
  #else
    mat4 vegM = modelMatrix;
  #endif
  #ifndef VEG_STATIC
  vec3 vegO = vegM[3].xyz;
  float vegPh = vegO.x * 0.37 + vegO.z * 0.23;
  float vegH = position.y * 0.14; vegH *= vegH;
  float vegG = 0.55 + 0.3 * sin( vegTime * 0.9 + vegPh ) + 0.25 * sin( vegTime * 0.37 + vegPh * 1.7 );
  vec3 vegD = vec3( vegWind.x, 0.0, vegWind.y ) * ( vegG * vegWind.z * vegH * 0.16 );
  float vegF = aVeg.y * vegWind.z;
  vegD += vec3( sin( vegTime * 2.3 + aVeg.x ), sin( vegTime * 3.1 + aVeg.x * 1.3 ) * 0.6, cos( vegTime * 2.7 + aVeg.x * 0.7 ) ) * ( vegF * 0.04 );
  mat3 vegR = mat3( vegM );
  transformed += ( vegD * vegR ) / vec3( dot( vegR[0], vegR[0] ), dot( vegR[1], vegR[1] ), dot( vegR[2], vegR[2] ) );
  #endif
  vVegSnow = aVeg.z;
  #ifdef VEG_FADE
    vVegFade = aFade;
  #endif
}`;
const VEG_PARS_F = `
uniform vec2 vegClim; uniform vec3 vegSunDir; uniform vec3 vegSunCol; uniform float vegFrame;
varying float vVegSnow;
#ifdef VEG_FADE
  varying float vVegFade;
#endif`;
const VEG_FADE_F = `
#if defined( VEG_FADE ) && ! defined( VEG_EQ )
  if ( vVegFade > 0.01 ) {
    float vegDi = fract( 52.9829189 * fract( dot( floor( gl_FragCoord.xy ), vec2( 0.06711056, 0.00583715 ) ) ) + vegFrame * 0.618 );
    if ( vegDi < vVegFade ) discard;
  }
#endif`;
// Trockenheit (Wüste) und Schnee (Arktis) auf die Grundfarbe
const VEG_DRY_F = 'diffuseColor.rgb = mix( diffuseColor.rgb, vec3( dot( diffuseColor.rgb, vec3( 0.3, 0.5, 0.2 ) ) ) * vec3( 1.5, 1.22, 0.7 ), vegClim.y );';
const SNOW = 'vec3( 0.86, 0.9, 0.95 )';

// WebGPU-Pfad (F4): der WebGPURenderer ignoriert onBeforeCompile → TSL-Gegenstücke aus js/gpu/materials.js (vegetation).
// Dort fehlen nur Impostoren und der Tiefen-Vor-Durchlauf des Laubs; beides wird im WebGPU-Pfad gar nicht erst angelegt (gpuPath).
const gpuPath = () => !!globalThis.__aegisGpu;
const HOOK_KIND = new Map();
function hook(mat, key, fn, defines) {
  if (defines) mat.defines = { ...(mat.defines || {}), ...defines };
  const gpu = globalThis.__aegisGpu?.materials;
  if (gpu?.vegetation && HOOK_KIND.has(fn)) {
    gpu.vegetation(mat, HOOK_KIND.get(fn), key, vegUniforms);
    mat.userData.shared = true;
    return patchFog(mat);
  }
  mat.onBeforeCompile = (sh) => { Object.assign(sh.uniforms, vegUniforms); fn(sh); };
  mat.customProgramCacheKey = () => 'veg-' + key + JSON.stringify(mat.defines || {});
  mat.userData.shared = true; // über Einsätze hinweg geteilt (tactical.dispose lässt sie stehen)
  return patchFog(mat);
}

// Laub (Alpha-Test, weiche Kugel-Normalen ohne Rückseiten-Umkehr, Wind, Durchleuchten, Ausblenden)
// Laub empfängt keine Schatten (Innenschatten stecken in den Vertexfarben): spart die Schattenkarten-Zugriffe je Fragment – bei
// überlappenden Alpha-Cards der größte Kostenblock.
const NOSHADOW = '#undef USE_SHADOWMAP\n';
function leafHook(sh) {
  sh.vertexShader = NOSHADOW + sh.vertexShader.replace('#include <common>', '#include <common>' + VEG_PARS_V).replace('#include <begin_vertex>', VEG_BEGIN_V);
  leafFrag(sh);
}
// Impostor: eine zur Kamera gedrehte Fläche (Versatz der Ecken im Sichtraum; Nebel des Krieges vom Baumfuß)
const BILL_V = `
  {
    #ifdef USE_INSTANCING
      mat3 vegB = mat3( modelMatrix * instanceMatrix );
    #else
      mat3 vegB = mat3( modelMatrix );
    #endif
    float vegBs = length( vegB[0] );
    gl_Position = projectionMatrix * ( mvPosition + vec4( normal.x * vegBs, normal.y * mix( vegBs, length( vegB[1] ), 0.6 ), 0.0, 0.0 ) );
  }`;
function impHook(sh) {
  sh.vertexShader = NOSHADOW + sh.vertexShader.replace('#include <common>', '#include <common>' + VEG_PARS_V.replace('uniform float vegTime; uniform vec3 vegWind;', ''))
    .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3( 0.0, 1.0, 0.0 );')
    .replace('#include <fog_vertex>', '#include <fog_vertex>' + BILL_V + `
      vVegSnow = aVeg.z;
      #ifdef VEG_FADE
        vVegFade = aFade;
      #endif`);
  leafFrag(sh);
}
function leafFrag(sh) {
  sh.fragmentShader = NOSHADOW + sh.fragmentShader
    .replace('#include <common>', '#include <common>' + VEG_PARS_F)
    .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>' + VEG_FADE_F)
    .replace('#include <normal_fragment_begin>', NOFLIP_NORMAL)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      ${VEG_DRY_F}
      { float vegSn = vegClim.x * vVegSnow * smoothstep( 0.02, 0.2, dot( diffuseColor.rgb, vec3( 0.33 ) ) ); diffuseColor.rgb = mix( diffuseColor.rgb, ${SNOW}, vegSn * 0.9 ); }`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      { vec3 vegV = normalize( vViewPosition ); vec3 vegL = normalize( ( viewMatrix * vec4( vegSunDir, 0.0 ) ).xyz );
        float vegBack = pow( saturate( dot( -vegV, vegL ) ), 3.0 );
        float vegThru = saturate( 0.6 - 0.4 * dot( normal, vegL ) );
        reflectedLight.directDiffuse += material.diffuseColor * vegSunCol * ( RECIPROCAL_PI * ( 0.07 + 0.3 * vegBack ) * vegThru ) * vec3( 0.85, 1.0, 0.42 ); }`);
}
// Rinde/Fels: Wind am Stamm, Schnee auf nach oben zeigenden Flächen
function solidHook(sh) {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>' + VEG_PARS_V).replace('#include <begin_vertex>', VEG_BEGIN_V);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>' + VEG_PARS_F)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      { vec3 vegWn = inverseTransformDirection( normal, viewMatrix );
        float vegSn = vegClim.x * vVegSnow * smoothstep( 0.3, 0.72, vegWn.y );
        diffuseColor.rgb = mix( diffuseColor.rgb, ${SNOW}, vegSn ); roughnessFactor = mix( roughnessFactor, 0.62, vegSn );
        diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 1.12, 1.02, 0.86 ), vegClim.y ); }`);
}
// Gras: Büschel mit Wind, Niederdrücken, Brandflächen, Ausdünnung/Verbreiterung mit dem Abstand
function grassHook(sh) {
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>
      attribute float aRnd;
      uniform float vegTime; uniform vec3 vegWind; uniform sampler2D vegPress; uniform vec2 vegMapSize; uniform vec4 vegThin;`)
    .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize( vec3( position.x * 1.2, 1.0, position.z * 1.2 ) );')
    .replace('#include <begin_vertex>', `
      vec3 transformed = vec3( position );
      {
        #ifdef USE_INSTANCING
          mat4 vegM = modelMatrix * instanceMatrix;
        #else
          mat4 vegM = modelMatrix;
        #endif
        vec3 vegO = vegM[3].xyz;
        float vegT = uv.y;
        float vegFar = smoothstep( vegThin.x, vegThin.y, distance( vegO, cameraPosition ) );
        float vegKeep = mix( 1.0, vegThin.z, vegFar );
        float vegVis = 1.0 - smoothstep( vegKeep - 0.06, vegKeep, aRnd );
        vec2 vegP = texture2D( vegPress, vegO.xz / vegMapSize + 0.5 ).rg;
        vegVis *= 1.0 - vegP.g;
        transformed += normal * ( vegFar * vegThin.w );
        float vegFl = vegP.r * 0.86;
        transformed.y *= 1.0 - vegFl;
        transformed.xz += normalize( position.xz + vec2( 0.0011, 0.0007 ) ) * ( vegT * vegFl * 0.22 );
        transformed *= vegVis;
        float vegPh = dot( vegO.xz, vegWind.xy ) * 0.32 - vegTime * 1.25;
        float vegG = 0.5 + 0.35 * sin( vegPh ) + 0.25 * sin( vegPh * 0.37 + vegO.z * 0.21 + 1.3 );
        vec2 vegW = vegWind.xy * ( vegG * 0.085 ) + vec2( sin( vegTime * 3.1 + vegO.x * 2.1 + aRnd * 6.0 ), cos( vegTime * 2.7 + vegO.z * 1.7 ) ) * 0.012;
        vec3 vegD = vec3( vegW.x, -length( vegW ) * 0.35, vegW.y ) * ( vegT * vegT * vegWind.z * ( 1.0 - vegP.r ) * vegVis );
        mat3 vegR = mat3( vegM );
        transformed += ( vegD * vegR ) / vec3( dot( vegR[0], vegR[0] ), dot( vegR[1], vegR[1] ), dot( vegR[2], vegR[2] ) );
      }`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform vec2 vegClim;')
    .replace('#include <normal_fragment_begin>', NOFLIP_NORMAL)
    .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + VEG_DRY_F.replace('vegClim.y', 'vegClim.y * 0.7'));
}

HOOK_KIND.set(leafHook, 'leaf').set(solidHook, 'solid').set(grassHook, 'grass');

// ======================= Materialien (einmal je Sitzung) =======================
const _mat = {};
const LEAF_TEX = { broad: ['leaf_broad', '#3f5a22'], birch: ['leaf_birch', '#5a6e2a'], needle: ['needle', '#2f4426'], fern: ['fern', '#3a5a24'] };
const LEAF_COL = { broad: new THREE.Color(0.78, 1.0, 0.66), birch: new THREE.Color(0.92, 1.0, 0.74), needle: new THREE.Color(0.82, 1.0, 0.86) }; // Blattfotos sind leicht oliv → frischeres Grün
// Überlappende Alpha-Cards sind teuer, weil „discard“ den frühen Tiefentest abschaltet: jedes verdeckte Fragment wird voll
// beleuchtet. Für Bäume deshalb zwei Durchläufe: erst nur Tiefe (billiger Alpha-Test), dann Beleuchtung mit Tiefe = gleich
// und ohne discard → jedes sichtbare Laub-Pixel wird genau einmal schattiert.
function leafPre(kind) {
  const k = 'leafpre:' + kind;
  if (_mat[k]) return _mat[k];
  const base = leafMat(kind);
  const m = new THREE.MeshBasicMaterial({ map: base.map, alphaTest: 0.42, side: THREE.DoubleSide, colorWrite: false });
  m.defines = { VEG_FADE: '', VEG_INVARIANT: '' };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, vegUniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>' + VEG_PARS_V).replace('#include <begin_vertex>', VEG_BEGIN_V);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>' + VEG_PARS_F).replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>' + VEG_FADE_F);
  };
  m.customProgramCacheKey = () => 'veg-leafpre';
  m.userData.shared = true;
  return (_mat[k] = m);
}
function leafEq(kind) {
  const k = 'leafeq:' + kind;
  if (_mat[k]) return _mat[k];
  const base = leafMat(kind);
  const m = hook(new THREE.MeshStandardMaterial({ map: base.map, color: base.color, side: THREE.DoubleSide, vertexColors: true, roughness: 0.72, metalness: 0, envMapIntensity: 0.7, depthFunc: THREE.EqualDepth, depthWrite: false }), k, leafHook, { VEG_INVARIANT: '', VEG_EQ: '' });
  m.userData.depth = base.userData.depth; m.userData.pre = leafPre(kind);
  return (_mat[k] = m);
}
function leafMat(kind) {
  const k = 'leaf:' + kind;
  if (_mat[k]) return _mat[k];
  const map = kind === 'frond' ? tx('frond') : vtex(LEAF_TEX[kind][0], { repeat: false, color: LEAF_TEX[kind][1], alpha: true });
  const m = hook(new THREE.MeshStandardMaterial({ map, color: LEAF_COL[kind] || 0xffffff, alphaTest: 0.42, side: THREE.DoubleSide, vertexColors: true, roughness: 0.72, metalness: 0, envMapIntensity: 0.7 }), k, leafHook, { VEG_FADE: '' });
  // Schatten mit Alpha-Test (und gleichem Wind)
  const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: 0.42, side: THREE.DoubleSide });
  d.onBeforeCompile = (sh) => { Object.assign(sh.uniforms, vegUniforms); sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>' + VEG_PARS_V).replace('#include <begin_vertex>', VEG_BEGIN_V); };
  d.customProgramCacheKey = () => 'veg-depth';
  d.userData.shared = true;
  m.userData.depth = d;
  return (_mat[k] = m);
}
const BARK_TEX = { oak: ['bark_oak', 1], pine: ['bark_pine', 1], palm: ['bark_palm', 1] };
function barkMat(kind, vc = true) {
  const k = 'bark:' + kind + (vc ? '' : ':plain');
  if (_mat[k]) return _mat[k];
  let o;
  if (kind === 'birch') o = { map: tx('birchBark'), bumpMap: tx('birchBarkD'), bumpScale: 0.8, roughness: 0.85 };
  else {
    const n = BARK_TEX[kind][0];
    o = { map: vtex(n + '_albedo', { color: '#5a4a3a' }), normalMap: vtex(n + '_normal', { srgb: false, color: '#8080ff' }), normalScale: new THREE.Vector2(1.3, 1.3), roughness: 0.95 };
  }
  return (_mat[k] = hook(new THREE.MeshStandardMaterial({ ...o, vertexColors: vc, metalness: 0 }), k, solidHook, vc ? null : { VEG_STATIC: '' }));
}
function rockMat() {
  return (_mat.rock ||= hook(new THREE.MeshStandardMaterial({ map: vtex('rock_albedo', { color: '#7d7870' }), normalMap: vtex('rock_normal', { srgb: false, color: '#8080ff' }), normalScale: new THREE.Vector2(1.2, 1.2), vertexColors: true, roughness: 0.93, metalness: 0 }), 'rock', solidHook, { VEG_STATIC: '' }));
}
function grassMat() {
  return (_mat.grass ||= hook(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.82, metalness: 0, envMapIntensity: 0.75 }), 'grass', grassHook));
}
const plainMat = (key, o) => (_mat[key] ||= hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, ...o }), key, solidHook, { VEG_STATIC: '' }));
// Für models.js: Rinde mit Vertexfarben (Baumstamm, Holzstapel, Stumpf) und Fels
export const vegBarkMaterial = (kind = 'oak', vc = true) => barkMat(kind, vc);
export const vegRockMaterial = () => rockMat();

// ======================= Geometrie-Helfer =======================
function mulberry(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hash2 = (x, y) => { let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
const fbm = (x, y) => vnoise(x, y) * 0.55 + vnoise(x * 2.1 + 7.3, y * 2.1 - 3.1) * 0.3 + vnoise(x * 4.3 - 1.7, y * 4.3 + 9.2) * 0.15;
const noise3 = (x, y, z) => (vnoise(x + z * 0.71, y - z * 0.37) + vnoise(y + x * 0.53 + 11.1, z - x * 0.29 + 5.7) + vnoise(z + y * 0.61 - 4.2, x + y * 0.43 + 2.9)) / 3;

class Geo {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.v = []; this.i = []; }
  get count() { return this.p.length / 3; }
  vert(x, y, z, nx, ny, nz, u, v, r = 1, g = 1, b = 1, ph = 0, fl = 0, sn = 1) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz); this.uv.push(u, v); this.c.push(r, g, b); this.v.push(ph, fl, sn, 0);
    return this.count - 1;
  }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aVeg', new THREE.Float32BufferAttribute(this.v, 4));
    g.setIndex(this.i);
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const _a = V(), _b = V(), _c = V(), _d = V();

// Schlauch entlang einer Punktfolge (Stamm, Ast): Ringe mit mitgeführtem Rahmen, Rinden-UV nach Länge
function tube(G, pts, rad, seg, { vScale = 1.4, uRep = 1, col = [1, 1, 1], flare = 0, cap = false, sn = 1 } = {}) {
  const n = pts.length, N = V(), B = V(), T = V(), T0 = V();
  let v = 0, base = G.count;
  for (let i = 0; i < n; i++) {
    T.copy(pts[Math.min(n - 1, i + 1)]).sub(pts[Math.max(0, i - 1)]).normalize();
    if (i === 0) { N.set(Math.abs(T.y) > 0.9 ? 1 : 0, Math.abs(T.y) > 0.9 ? 0 : 1, 0); N.addScaledVector(T, -N.dot(T)).normalize(); } else { N.addScaledVector(T, -N.dot(T)).normalize(); v += pts[i].distanceTo(pts[i - 1]); }
    B.crossVectors(T, N); T0.copy(T);
    const r = rad[i] * (1 + flare * Math.exp(-Math.max(0, pts[i].y) * 3.2));
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2, cx = Math.cos(a), sx = Math.sin(a);
      const nx = N.x * cx + B.x * sx, ny = N.y * cx + B.y * sx, nz = N.z * cx + B.z * sx;
      // Wurzelanlauf: Radius am Boden je Winkel leicht gewellt
      const rr = flare && pts[i].y < 0.5 ? r * (1 + 0.22 * Math.sin(a * 5 + pts[0].x * 9) * Math.exp(-Math.max(0, pts[i].y) * 5)) : r;
      G.vert(pts[i].x + nx * rr, pts[i].y + ny * rr, pts[i].z + nz * rr, nx, ny, nz, (j / seg) * uRep, v / vScale, col[0], col[1], col[2], 0, 0, sn);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < seg; j++) { const a = base + i * (seg + 1) + j, b = a + seg + 1; G.quad(a, a + 1, b + 1, b); }
  if (cap) { // Schnitt-/Bruchfläche
    const p = pts[n - 1], c = G.vert(p.x, p.y, p.z, T0.x, T0.y, T0.z, 0.5, 0.5, col[0] * 0.8, col[1] * 0.75, col[2] * 0.65);
    const r0 = base + (n - 1) * (seg + 1);
    for (let j = 0; j < seg; j++) G.i.push(r0 + j, r0 + j + 1, c);
  }
}
// Atlas-Zelle (2×2): 0–2 = Zweige (Ansatz unten Mitte), 3 = dichte Laubmasse
const CELL = (i) => { const cx = i & 1, cy = i >> 1; return [cx * 0.5 + 0.004, 0.5 - cy * 0.5 + 0.004, cx * 0.5 + 0.496, 1 - cy * 0.5 - 0.004]; };
// Laub-Card: Ansatz p, Richtung u, Breite s·w, Länge s; leicht gewölbt (Mittelreihe angehoben); Normalen weich um das Kronenzentrum
function card(G, p, u, s, rng, { cell = 0, wide = 0.95, crown = null, col = 1, flutter = 1, centered = false, cup = 0.14, snow = 0.6, tilt = null } = {}) {
  const r = CELL(cell);
  const w = _a.set(rng() - 0.5, rng() - 0.5, rng() - 0.5); if (tilt) w.copy(tilt);
  w.addScaledVector(u, -w.dot(u)); if (w.lengthSq() < 1e-4) w.set(1, 0, 0).addScaledVector(u, -u.x); w.normalize();
  const nrm = _b.crossVectors(w, u).normalize(); if (nrm.y < 0) nrm.negate();
  const o = centered ? _c.copy(p).addScaledVector(u, -s * 0.5) : _c.copy(p);
  const ph = rng() * 6.28, b = G.count;
  for (let iy = 0; iy <= 2; iy++) for (let ix = 0; ix <= 2; ix++) {
    const fx = ix / 2 - 0.5, fy = iy / 2, lift = (1 - Math.abs(fx) * 2) * cup * s * (0.4 + 0.6 * Math.sin(fy * Math.PI));
    const x = o.x + w.x * fx * s * wide + u.x * fy * s + nrm.x * lift, y = o.y + w.y * fx * s * wide + u.y * fy * s + nrm.y * lift, z = o.z + w.z * fx * s * wide + u.z * fy * s + nrm.z * lift;
    let nx = nrm.x, ny = nrm.y + 0.35, nz = nrm.z, k = col;
    if (crown) { // weiche Normalen: vom Kronenzentrum nach außen, leicht nach oben; innen und unten dunkler
      const dx = x - crown.x, dy = (y - crown.y) * crown.sq, dz = z - crown.z, dl = Math.hypot(dx, dy, dz) || 1;
      nx = dx / dl * 0.75 + nrm.x * 0.25; ny = dy / dl * 0.75 + 0.3 + nrm.y * 0.25; nz = dz / dl * 0.75 + nrm.z * 0.25;
      const e = Math.min(1, dl / crown.r);
      k = col * (0.5 + 0.5 * e * e) * (0.8 + 0.2 * Math.min(1, Math.max(0, (y - crown.y0) / (crown.h || 1))));
    }
    const nl = Math.hypot(nx, ny, nz) || 1;
    G.vert(x, y, z, nx / nl, ny / nl, nz / nl, r[0] + (ix / 2) * (r[2] - r[0]), r[1] + fy * (r[3] - r[1]), k, k, k, ph, flutter * (0.3 + 0.7 * fy), snow * Math.max(0, nrm.y));
  }
  for (let iy = 0; iy < 2; iy++) for (let ix = 0; ix < 2; ix++) { const a = b + iy * 3 + ix; G.quad(a, a + 1, a + 4, a + 3); }
}

// ======================= Baum-Wuchs =======================
// Rekursives Astgerüst: je Tiefe Anzahl/Winkel/Länge der Kinder, Krümmung (Zufall + Schwerkraft/Licht), optional durchgehender Leittrieb
const SPECIES = {
  oak: { bark: 'oak', leaf: 'broad', trunk: [2.0, 2.5], r0: [0.3, 0.38], depth: 3, kids: [[4, 5], [2, 3], [2, 3]], from: [0.7, 0.35, 0.3], ang: [1.0, 0.65, 0.6], lenK: [0.92, 0.62, 0.6], radK: [0.62, 0.55, 0.5], wob: [0.1, 0.3, 0.4, 0.5], trop: [0, 0.035, 0.02, 0.0], leafFrom: 1, leafN: [0, 1, 2, 3], cardS: [1.0, 1.35], flare: 0.75, lead: [0.62, 0, 0], fill: 10, maxCards: 72 },
  tree: { bark: 'oak', leaf: 'broad', trunk: [4.4, 5.2], r0: [0.19, 0.24], depth: 2, kids: [[7, 9], [2, 3]], from: [0.36, 0.3], ang: [1.02, 0.65], lenK: [0.34, 0.55], radK: [0.5, 0.5], wob: [0.06, 0.3, 0.4], trop: [0.01, 0.1, 0.03], leafFrom: 1, leafN: [0, 3, 4], cardS: [0.95, 1.3], flare: 0.55, lead: [0, 0], topLeaf: 5, shrink: 0.55, fill: 8, maxCards: 60 },
  birch: { bark: 'birch', leaf: 'birch', trunk: [5.6, 6.6], r0: [0.11, 0.14], depth: 2, kids: [[11, 14], [2, 2]], from: [0.34, 0.35], ang: [0.72, 0.7], lenK: [0.23, 0.65], radK: [0.4, 0.5], wob: [0.07, 0.25, 0.3], trop: [0.004, -0.02, -0.2], leafFrom: 1, leafN: [0, 3, 4], cardS: [0.65, 0.9], flare: 0.35, lead: [0, 0], topLeaf: 4, shrink: 0.5, sparse: true, fill: 4, maxCards: 56 },
  deadtree: { bark: 'oak', leaf: null, trunk: [1.7, 2.2], r0: [0.2, 0.26], depth: 3, kids: [[2, 3], [2, 3], [1, 2]], from: [0.6, 0.4, 0.4], ang: [0.6, 0.7, 0.7], lenK: [0.75, 0.6, 0.55], radK: [0.62, 0.58, 0.5], wob: [0.12, 0.35, 0.5, 0.6], trop: [0, 0.05, 0.02, 0], leafFrom: 9, leafN: [], cardS: [0, 0], flare: 0.6, lead: [0.5, 0, 0], dead: true, col: [0.86, 0.82, 0.76] },
};
const irange = (rng, [a, b]) => a + Math.floor(rng() * (b - a + 1));
function growSkeleton(P, rng) {
  const br = [], leaves = [];
  const at = (pts, rad, t) => { const f = t * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f)), k = f - i; return { p: V().lerpVectors(pts[i], pts[i + 1], k), d: V().subVectors(pts[i + 1], pts[i]).normalize(), r: rad[i] + (rad[i + 1] - rad[i]) * k }; };
  const rec = (start, dir, len, r, depth, broken) => {
    const n = depth === 0 ? 6 : depth === 1 ? 4 : 3, last = depth >= P.depth;
    const pts = [start.clone()], rad = [r], d = dir.clone(), p = start.clone();
    const r1 = last ? r * 0.3 : r * (depth === 0 && !P.lead[0] && P.shrink ? 0.22 : 0.72);
    for (let i = 1; i <= n; i++) {
      const w = P.wob[depth] * (depth === 0 ? Math.min(1, i / 3) : 1);
      d.x += (rng() - 0.5) * w; d.z += (rng() - 0.5) * w; d.y += P.trop[depth] + (rng() - 0.5) * w * 0.4; d.normalize();
      p.addScaledVector(d, len / n); pts.push(p.clone()); rad.push(r + (r1 - r) * (i / n));
    }
    br.push({ pts, rad, depth, broken });
    if (depth >= P.leafFrom && P.leaf) {
      const k = P.leafN[depth];
      for (let i = 0; i < k; i++) { const q = at(pts, rad, last ? 0.25 + 0.75 * (i + rng() * 0.8) / k : 0.5 + 0.5 * (i + rng()) / k); leaves.push({ p: q.p, d: q.d, depth }); }
    }
    if (last) return;
    const kids = irange(rng, P.kids[depth]), a0 = rng() * 6.28, f0 = P.from[depth];
    for (let c = 0; c < kids; c++) {
      const tn = kids === 1 ? 0.5 : c / (kids - 1), t = Math.min(0.98, f0 + (1 - f0) * (tn * 0.92 + rng() * 0.08)), q = at(pts, rad, t);
      const az = a0 + c * 2.39996 + (rng() - 0.5) * 0.7, ang = P.ang[depth] * (0.8 + 0.4 * rng());
      const u = _a.set(Math.abs(q.d.y) > 0.9 ? 1 : 0, Math.abs(q.d.y) > 0.9 ? 0 : 1, 0); u.addScaledVector(q.d, -u.dot(q.d)).normalize();
      const w = _b.crossVectors(q.d, u);
      const cd = V().copy(q.d).multiplyScalar(Math.cos(ang)).addScaledVector(u, Math.cos(az) * Math.sin(ang)).addScaledVector(w, Math.sin(az) * Math.sin(ang)).normalize();
      const shrink = P.shrink && depth === 0 ? 1 - P.shrink * tn : 1 - 0.3 * tn * (depth > 0 ? 1 : 0);
      const brk = P.dead && depth >= 1 && rng() < 0.35;
      rec(q.p, cd, len * P.lenK[depth] * shrink * (0.8 + 0.4 * rng()) * (brk ? 0.5 : 1), Math.min(q.r * 0.9, r * P.radK[depth] * (0.85 + 0.3 * rng())), brk ? P.depth : depth + 1, brk);
    }
    if (P.lead[depth]) rec(p, d, len * P.lead[depth], r1, depth + 1, false);
    else if (depth === 0 && P.topLeaf) for (let i = 0; i < P.topLeaf; i++) leaves.push({ p: p.clone().addScaledVector(d, -0.25 * i), d: V(Math.cos(i * 2.2) * 0.7, 0.7, Math.sin(i * 2.2) * 0.7).normalize(), depth: 9 });
  };
  const h = P.trunk[0] + rng() * (P.trunk[1] - P.trunk[0]), r0 = P.r0[0] + rng() * (P.r0[1] - P.r0[0]);
  rec(V(0, -0.12, 0), V((rng() - 0.5) * 0.12, 1, (rng() - 0.5) * 0.12).normalize(), h + 0.12, r0, 0, false);
  return { br, leaves };
}
function crownOf(leaves, pad = 0.6) {
  const bb = new THREE.Box3(); for (const l of leaves) bb.expandByPoint(l.p);
  if (bb.isEmpty()) return null;
  const c = bb.getCenter(V()), s = bb.getSize(V()), rh = Math.max(s.x, s.z) / 2 + pad, rv = s.y / 2 + pad;
  return { x: c.x, y: c.y - rv * 0.15, z: c.z, r: rh, sq: rh / rv, y0: bb.min.y - pad, h: s.y + pad * 2, rv };
}
function buildBroad(type, seed, lod) {
  const P = SPECIES[type], rng = mulberry(seed * 7919 + 13), sk = growSkeleton(P, rng);
  const col = P.col || [1, 1, 1];
  const W = new Geo(), L = new Geo();
  const segs = lod === 0 ? [9, 6, 5, 4] : [6, 4, 3, 3], maxD = lod === 0 ? 9 : P.dead ? 2 : 1;
  for (const b of sk.br) {
    if (b.depth > maxD) continue;
    const k = 1 - 0.1 * Math.min(3, b.depth);
    tube(W, b.pts, b.rad, segs[Math.min(3, b.depth)], { uRep: b.depth === 0 ? 2 : 1, vScale: b.depth === 0 ? 1.6 : 1.0, col: [col[0] * k, col[1] * k, col[2] * k], flare: b.depth === 0 ? P.flare : 0, cap: !!b.broken });
  }
  const crown = P.leaf ? crownOf(sk.leaves) : null;
  if (crown) {
    const r2 = mulberry(seed * 31 + 5);
    if (lod === 0) {
      const max = P.maxCards || 70, step = Math.max(1, sk.leaves.length / max);
      for (let li = 0; li < sk.leaves.length; li += step) {
        const l = sk.leaves[Math.floor(li)];
        const u = _d.copy(l.d).multiplyScalar(0.55).add(V(l.p.x - crown.x, (l.p.y - crown.y) * 0.6 + 0.25, l.p.z - crown.z).normalize()).normalize();
        u.x += (r2() - 0.5) * 0.5; u.y += (r2() - 0.5) * 0.4; u.z += (r2() - 0.5) * 0.5; u.normalize();
        const s = P.cardS[0] + r2() * (P.cardS[1] - P.cardS[0]);
        card(L, l.p, u.clone(), s, r2, { cell: Math.floor(r2() * 3), crown, col: 0.92 + r2() * 0.16 });
      }
      // Füll-Laub im Kroneninneren (verdeckt das Astgerüst, gibt Volumen)
      const fill = P.fill || 8;
      for (let i = 0; i < fill; i++) {
        const a = r2() * 6.28, e = Math.acos(1 - 2 * r2()), rr = crown.r * 0.72 * Math.cbrt(r2());
        const p = V(crown.x + Math.sin(e) * Math.cos(a) * rr, crown.y + crown.rv * 0.15 + Math.cos(e) * rr / crown.sq, crown.z + Math.sin(e) * Math.sin(a) * rr);
        card(L, p, V(Math.cos(a) * 0.5, 0.75, Math.sin(a) * 0.5).normalize(), P.cardS[1] * 1.3, r2, { cell: 3, crown, centered: true, col: 0.85, flutter: 0.6 });
      }
    } else {
      // mittlere Stufe: wenige große Cards (dichte Laubmasse + einzelne Zweige am Rand)
      const n = P.sparse ? 11 : 16;
      for (let i = 0; i < n; i++) {
        const l = sk.leaves[Math.floor(((i + r2() * 0.9) / n) * sk.leaves.length)];
        const out = V(l.p.x - crown.x, (l.p.y - crown.y) * 0.6 + 0.3, l.p.z - crown.z).normalize();
        const dense = i % 4 !== 0;
        card(L, dense ? l.p.clone().lerp(V(crown.x, crown.y, crown.z), 0.25) : l.p, out, P.cardS[1] * (dense ? (P.sparse ? 1.45 : 1.75) : 1.4), r2, { cell: dense ? 3 : Math.floor(r2() * 3), crown, centered: dense, col: 0.95, flutter: 0.8 });
      }
    }
  }
  const bb = new THREE.Box3(); for (const b of sk.br) for (const p of b.pts) bb.expandByPoint(p); for (const l of sk.leaves) bb.expandByPoint(l.p);
  return { wood: W.build(), leaf: crown ? L.build() : null, crown, bark: P.bark, leafKind: P.leaf, height: bb.max.y + (crown ? 0.6 : 0), radius: Math.max(bb.max.x, -bb.min.x, bb.max.z, -bb.min.z) + (crown ? 0.6 : 0) };
}
// Kiefer/Tanne: gerader Stamm, Astquirle aus Nadelzweig-Cards (unten lang und hängend, oben kurz), Totäste am Stammfuß
function buildPine(seed, lod) {
  const rng = mulberry(seed * 6007 + 3), H = 6.2 + rng() * 1.6, r0 = 0.17 + rng() * 0.05, W = new Geo(), L = new Geo();
  const lean = [(rng() - 0.5) * 0.25, (rng() - 0.5) * 0.25], pts = [], rad = [];
  for (let i = 0; i <= 7; i++) { const t = i / 7, y = -0.12 + (H + 0.12) * t; pts.push(V(lean[0] * t * t, y, lean[1] * t * t)); rad.push(r0 * (1 - t * 0.9) + 0.012); }
  tube(W, pts, rad, lod === 0 ? 8 : 5, { uRep: 2, vScale: 1.6, flare: 0.45 });
  const y0 = 1.2 + rng() * 0.6, whorls = lod === 0 ? 9 + Math.floor(rng() * 2) : 7, per = lod === 0 ? 5 : 4;
  const crown = { x: 0, y: (y0 + H) / 2, z: 0, r: 2.0, sq: 2.0 / ((H - y0) / 2), y0, h: H - y0, rv: (H - y0) / 2 };
  let a0 = rng() * 6.28;
  for (let k = 0; k < whorls; k++) {
    const t = k / (whorls - 1), y = y0 + (H - y0 - 0.5) * Math.pow(t, 0.9), len = (2.25 - 1.75 * t) * (0.85 + rng() * 0.3) * (lod ? 1.15 : 1), cx = lean[0] * (y / H) ** 2, cz = lean[1] * (y / H) ** 2;
    a0 += 0.9;
    for (let j = 0; j < per; j++) {
      const a = a0 + (j / per) * 6.28 + (rng() - 0.5) * 0.4, up = 0.28 - 0.5 * (1 - t) + (rng() - 0.5) * 0.15;
      const u = V(Math.cos(a), up, Math.sin(a)).normalize(), p = V(cx + Math.cos(a) * 0.05, y + (rng() - 0.5) * 0.25, cz + Math.sin(a) * 0.05);
      const shade = 0.5 + 0.5 * t;
      card(L, p, u, len, rng, { cell: Math.floor(rng() * 3), wide: 0.8, col: shade * (0.9 + rng() * 0.2), cup: 0.13, snow: 1, tilt: V(-Math.sin(a), 0, Math.cos(a)), crown: null });
      if (lod === 0 && len > 1.2 && j % 2 === 0) card(L, p, u, len * 0.92, rng, { cell: Math.floor(rng() * 3), wide: 0.62, col: shade * 0.8, cup: 0.05, snow: 0.3, tilt: V(0, 1, 0) }); // hochkant: Volumen von der Seite
      if (lod === 0 && t < 0.85) { const e = p.clone().addScaledVector(u, len * 0.45); tube(W, [p, e], [0.035 * (1 - t) + 0.012, 0.008], 3, { col: [0.75, 0.72, 0.7] }); }
    }
  }
  // Spitze
  for (let j = 0; j < 3; j++) card(L, V(lean[0], H - 0.75, lean[1]), V(Math.cos(j * 2.1) * 0.12, 1, Math.sin(j * 2.1) * 0.12).normalize(), 1.25, rng, { cell: j, wide: 0.7, col: 1, snow: 0.8, tilt: V(Math.cos(j * 1.05), 0, Math.sin(j * 1.05)) });
  if (lod === 0) for (let j = 0; j < 4; j++) { const a = rng() * 6.28, y = 0.6 + rng() * (y0 - 0.5), p = V(0, y, 0); tube(W, [p, V(Math.cos(a) * (0.35 + rng() * 0.4), y + 0.1, Math.sin(a) * (0.35 + rng() * 0.4))], [0.03, 0.01], 3, { col: [0.7, 0.68, 0.66], cap: true }); }
  // Normalen der Nadel-Cards: nach außen/oben
  return { wood: W.build(), leaf: L.build(), crown, bark: 'pine', leafKind: 'needle', height: H + 0.4, radius: 2.3 };
}
// Palme: gebogener Ringstamm, Fiederwedel (hängend), trockene Wedel, Kokosnüsse
function buildPalm(seed, lod) {
  const rng = mulberry(seed * 4051 + 9), W = new Geo(), L = new Geo();
  const H = 5.0 + rng() * 1.2, bx = 0.5 + rng() * 0.8, ba = rng() * 6.28, n = lod === 0 ? 9 : 5, pts = [], rad = [];
  for (let i = 0; i <= n; i++) { const t = i / n; pts.push(V(Math.cos(ba) * bx * t * t, -0.1 + (H + 0.1) * t, Math.sin(ba) * bx * t * t)); rad.push((i === 0 ? 0.3 : 0.2 - 0.07 * t)); }
  tube(W, pts, rad, lod === 0 ? 10 : 6, { uRep: 2, vScale: 1.3 });
  const C = pts[n], fr = lod === 0 ? 13 : 9, N = lod === 0 ? 7 : 4;
  const frond = (az, len, lift, col, w0 = 0.6) => {
    const dx = Math.cos(az), dz = Math.sin(az), px = -dz, pz = dx, b = L.count, ph = rng() * 6.28;
    for (let i = 0; i <= N; i++) {
      const s = i / N, d = len * s, y = C.y + len * (lift * s - 0.9 * s * s), w = w0 * Math.sin(Math.PI * Math.min(1, 0.12 + s * 0.95)), cx = C.x + dx * d, cz = C.z + dz * d;
      const sl = lift - 1.8 * s, nl = Math.hypot(sl, 1), nx = -dx * sl / nl * 0.6, nz = -dz * sl / nl * 0.6, ny = 1 / nl + 0.3;
      L.vert(cx + (px * w) / 2, y - w * 0.16, cz + (pz * w) / 2, nx + px * 0.3, ny, nz + pz * 0.3, 0, s, col[0], col[1], col[2], ph, s, 0.5);
      L.vert(cx, y + w * 0.06, cz, nx, ny, nz, 0.5, s, col[0], col[1], col[2], ph, s, 0.5);
      L.vert(cx - (px * w) / 2, y - w * 0.16, cz - (pz * w) / 2, nx - px * 0.3, ny, nz - pz * 0.3, 1, s, col[0], col[1], col[2], ph, s, 0.5);
      if (i) { const a = b + (i - 1) * 3; L.quad(a, a + 3, a + 4, a + 1); L.quad(a + 1, a + 4, a + 5, a + 2); }
    }
  };
  const a0 = rng() * 6.28;
  for (let i = 0; i < fr; i++) { const k = 0.75 + rng() * 0.25; frond(a0 + (i / fr) * 6.28 + rng() * 0.3, 2.3 + rng() * 0.6, 0.35 + rng() * 0.35, [k * 0.8, k, k * 0.75]); }
  for (let i = 0; i < 3; i++) frond(rng() * 6.28, 1.5, 1.25, [0.9, 1, 0.8], 0.42);
  for (let i = 0; i < (lod === 0 ? 3 : 1); i++) frond(rng() * 6.28, 1.7, -0.5, [0.62, 0.5, 0.3], 0.42);
  if (lod === 0) for (let i = 0; i < 4; i++) { const a = i * 1.6 + rng(), g = new THREE.SphereGeometry(0.1, 7, 5), p = g.attributes.position, nn = g.attributes.normal, o = W.count; for (let j = 0; j < p.count; j++) W.vert(p.getX(j) + C.x + Math.cos(a) * 0.17, p.getY(j) + C.y - 0.14, p.getZ(j) + C.z + Math.sin(a) * 0.17, nn.getX(j), nn.getY(j), nn.getZ(j), 0.5, 0.5, 0.42, 0.3, 0.18); for (let j = 0; j < g.index.count; j++) W.i.push(o + g.index.getX(j)); }
  return { wood: W.build(), leaf: L.build(), crown: { x: C.x, y: C.y - 0.2, z: C.z, r: 2.4, sq: 1.6, y0: C.y - 1.5, h: 2.6, rv: 1.5 }, bark: 'palm', leafKind: 'frond', height: H + 1.1, radius: 2.9 };
}

// ======================= Büsche, Hecken, Felsen, Kleinpflanzen =======================
function bushGeo(seed, { r = 0.75, h = 1.05, dry = false, cards = 20 } = {}) {
  const rng = mulberry(seed * 977 + 1), L = new Geo(), W = new Geo();
  const crown = { x: 0, y: h * 0.3, z: 0, r: r * 1.05, sq: r / (h * 0.75), y0: 0, h, rv: h * 0.75 };
  const stems = dry ? 9 : 5;
  for (let i = 0; i < stems; i++) { const a = rng() * 6.28, e = 0.25 + rng() * 0.75, l = h * (0.5 + rng() * 0.45); tube(W, [V(Math.cos(a) * 0.06, -0.05, Math.sin(a) * 0.06), V(Math.cos(a) * e * l * 0.5, l * 0.55, Math.sin(a) * e * l * 0.5), V(Math.cos(a) * e * l * 0.9, l * (0.95 - e * 0.3), Math.sin(a) * e * l * 0.9)], [0.03, 0.018, 0.006], 4, { col: dry ? [0.95, 0.85, 0.7] : [0.7, 0.66, 0.6] }); }
  for (let i = 0; i < cards; i++) {
    const a = (i / cards) * 6.28 * 2.6 + rng() * 0.6, el = 0.15 + rng() * 1.25, u = V(Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el));
    const s = r * (0.75 + rng() * 0.45), dense = i % 4 === 0 && !dry;
    card(L, V(u.x * r * 0.18, 0.04 + rng() * h * 0.22, u.z * r * 0.18), u, dense ? s * 1.2 : s, rng, { cell: dense ? 3 : Math.floor(rng() * 3), crown, col: 0.9 + rng() * 0.2, flutter: 0.7 });
  }
  return { leaf: L.build(), wood: W.build() };
}
function hedgeGeo(seed, len, h, d) {
  const rng = mulberry(seed * 313 + 7), L = new Geo();
  const crown = { x: 0, y: h * 0.5, z: 0, r: 1.2, sq: 1, y0: 0, h, rv: h };
  const face = (o, ux, uy, nrm, w, hh) => { // Laubmasse-Cards auf einer Seitenfläche, leicht verkippt und überlappend
    const nx = Math.max(2, Math.round(w / 0.62)), ny = Math.max(1, Math.round(hh / 0.62));
    for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
      const s = Math.max(w / nx, hh / ny) * 1.45, fx = (ix + 0.5) / nx - 0.5, fy = (iy + 0.5) / ny;
      const p = V().copy(o).addScaledVector(ux, fx * w + (rng() - 0.5) * 0.1).addScaledVector(uy, fy * hh - s * 0.5 + (rng() - 0.5) * 0.1).addScaledVector(nrm, 0.02 + rng() * 0.07);
      const u = V().copy(uy).addScaledVector(nrm, (rng() - 0.3) * 0.35).addScaledVector(ux, (rng() - 0.5) * 0.3).normalize();
      const b = L.count;
      card(L, p, u, s, rng, { cell: 3, col: 0.78 + rng() * 0.3, flutter: 0.35, cup: 0.1, tilt: ux, snow: nrm.y > 0.5 ? 1 : 0.25 });
      for (let k = b; k < L.count; k++) { // Normalen: Flächennormale + oben, unten dunkler
        const y = L.p[k * 3 + 1], sh = 0.5 + 0.5 * Math.min(1, Math.max(0, y / h));
        const n = _a.set(nrm.x * 0.8, nrm.y * 0.8 + 0.45, nrm.z * 0.8).normalize(); L.n[k * 3] = n.x; L.n[k * 3 + 1] = n.y; L.n[k * 3 + 2] = n.z;
        L.c[k * 3] *= sh; L.c[k * 3 + 1] *= sh; L.c[k * 3 + 2] *= sh;
      }
    }
  };
  const X = V(1, 0, 0), Y = V(0, 1, 0), Z = V(0, 0, 1);
  face(V(0, 0, d / 2), X, Y, Z, len, h); face(V(0, 0, -d / 2), X, Y, V(0, 0, -1), len, h);
  face(V(0, h - 0.02, -d / 2), X, Z, Y, len, d);
  face(V(len / 2, 0, 0), Z, Y, X, d, h); face(V(-len / 2, 0, 0), Z, Y, V(-1, 0, 0), d, h);
  // Ausreißer-Zweige oben
  for (let i = 0; i < Math.round(len * 3.5); i++) card(L, V((rng() - 0.5) * len * 0.95, h - 0.25, (rng() - 0.5) * d * 0.7), V((rng() - 0.5) * 0.5, 1, (rng() - 0.5) * 0.5).normalize(), 0.45 + rng() * 0.3, rng, { cell: Math.floor(rng() * 3), col: 1, flutter: 1, snow: 1 });
  // dunkler Kern (blickdicht)
  const K = new Geo(), bx = new THREE.BoxGeometry(len, h - 0.1, d - 0.1, 1, 1, 1).translate(0, (h - 0.1) / 2, 0), p = bx.attributes.position, nn = bx.attributes.normal;
  for (let j = 0; j < p.count; j++) K.vert(p.getX(j), p.getY(j), p.getZ(j), nn.getX(j), nn.getY(j), nn.getZ(j), 0, 0, 0.08, 0.12, 0.05, 0, 0, 1);
  for (let j = 0; j < bx.index.count; j++) K.i.push(bx.index.getX(j));
  return { leaf: L.build(), core: K.build() };
}
// Fels: verformte Kugel mit zerklüfteter Oberfläche, flacher Fuß, Kugel-UV; unten dunkler (Bodenkontakt)
function rockGeo(seed, r, { sx = 1, sy = 0.8, sz = 1, detail = 3, x = 0, y = 0, z = 0, G = null, col = [1, 1, 1], sink = 0.18 } = {}) {
  const g = new THREE.IcosahedronGeometry(1, detail), p = g.attributes.position, out = G || new Geo(), o = out.count;
  const tmp = new THREE.BufferGeometry(), P3 = [], s0 = seed * 13.7;
  // Icosahedron ist nicht indiziert → Ecken verschmelzen über Positionsschlüssel (weiche Normalen)
  const map = new Map(), idx = [];
  for (let i = 0; i < p.count; i++) {
    const X = p.getX(i), Y = p.getY(i), Z = p.getZ(i), key = `${Math.round(X * 1e4)},${Math.round(Y * 1e4)},${Math.round(Z * 1e4)}`;
    let k = map.get(key);
    if (k == null) {
      const n1 = noise3(X * 1.3 + s0, Y * 1.3 - s0, Z * 1.3 + s0 * 0.5), n2 = noise3(X * 3.1 - s0, Y * 3.1 + s0, Z * 3.1), ridge = 1 - Math.abs(n2 * 2 - 1);
      let d = 0.72 + 0.42 * n1 + 0.16 * ridge * ridge;
      // kantige Abplattungen
      for (let f = 0; f < 4; f++) { const fx = Math.sin(s0 + f * 2.1), fy = Math.cos(s0 * 1.3 + f * 1.3) * 0.6 + 0.3, fz = Math.sin(s0 * 0.7 + f * 3.3), fl = Math.hypot(fx, fy, fz), dt = (X * fx + Y * fy + Z * fz) / fl; if (dt > 0.62) d *= 1 - (dt - 0.62) * 0.55; }
      k = P3.length / 3; map.set(key, k);
      P3.push(X * d * r * sx, Math.max(-sink, Y * d * r * sy + r * sy * 0.55), Z * d * r * sz);
    }
    idx.push(k);
  }
  tmp.setAttribute('position', new THREE.Float32BufferAttribute(P3, 3)); tmp.setIndex(idx); tmp.computeVertexNormals();
  const N3 = tmp.attributes.normal.array, H = r * sy * 1.5;
  for (let i = 0; i < P3.length / 3; i++) {
    const X = P3[i * 3], Y = P3[i * 3 + 1], Z = P3[i * 3 + 2], a = Math.atan2(Z, X);
    const k = (0.5 + 0.5 * Math.min(1, Math.max(0, (Y + 0.05) / (H * 0.45)))) * (0.9 + 0.2 * hash2(i, seed));
    out.vert(X + x, Y + y, Z + z, N3[i * 3], N3[i * 3 + 1], N3[i * 3 + 2], (a / 6.2832) * Math.max(1, Math.round(r * 3)), Y / 1.3 + seed * 0.37, col[0] * k, col[1] * k, col[2] * k, 0, 0, 1);
  }
  for (const k of idx) out.i.push(o + k);
  tmp.dispose(); g.dispose();
  return G ? null : out.build();
}
function fernGeo(seed) {
  const rng = mulberry(seed * 53 + 11), L = new Geo(), n = 9;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * 6.28 + rng() * 0.4, len = 0.55 + rng() * 0.35, cell = Math.floor(rng() * 4), u0 = cell * 0.25 + 0.01, u1 = cell * 0.25 + 0.24, b = L.count, w = len * 0.26, ph = rng() * 6.28, k = 0.8 + rng() * 0.3;
    for (let j = 0; j <= 4; j++) {
      const s = j / 4, d = len * s * Math.cos(0.5), y = 0.02 + len * (0.75 * s - 0.6 * s * s), cx = Math.cos(a) * d, cz = Math.sin(a) * d, px = -Math.sin(a), pz = Math.cos(a);
      for (const side of [-1, 0, 1]) L.vert(cx + px * w * side * 0.5, y - Math.abs(side) * 0.03, cz + pz * w * side * 0.5, Math.cos(a) * 0.3 + px * side * 0.2, 0.9, Math.sin(a) * 0.3 + pz * side * 0.2, u0 + (u1 - u0) * (side * 0.5 + 0.5), s, k, k, k, ph, s * 0.8, 0.8);
      if (j) { const q = b + (j - 1) * 3; L.quad(q, q + 3, q + 4, q + 1); L.quad(q + 1, q + 4, q + 5, q + 2); }
    }
  }
  return L.build();
}
function cactusGeo(seed) {
  const rng = mulberry(seed * 71 + 3), G = new Geo(), col = [0.2, 0.34, 0.13];
  const column = (pts, r) => {
    const n = pts.length, seg = 14, b = G.count, N = V(), B = V(), T = V();
    for (let i = 0; i < n; i++) {
      T.copy(pts[Math.min(n - 1, i + 1)]).sub(pts[Math.max(0, i - 1)]).normalize();
      N.set(1, 0, 0).addScaledVector(T, -T.x).normalize(); B.crossVectors(T, N);
      const t = i / (n - 1), rr = r * (i === n - 1 ? 0.25 : i === n - 2 ? 0.8 : 1) * (0.92 + 0.08 * Math.sin(t * 3));
      for (let j = 0; j <= seg; j++) { const a = (j / seg) * 6.2832, rib = 1 + 0.13 * Math.cos(a * 7), cx = Math.cos(a), sx = Math.sin(a), k = 0.72 + 0.28 * (0.5 + 0.5 * Math.cos(a * 7)); G.vert(pts[i].x + (N.x * cx + B.x * sx) * rr * rib, pts[i].y + (N.y * cx + B.y * sx) * rr * rib, pts[i].z + (N.z * cx + B.z * sx) * rr * rib, N.x * cx + B.x * sx, N.y * cx + B.y * sx + (i >= n - 2 ? 0.7 : 0), N.z * cx + B.z * sx, j / seg, t, col[0] * k, col[1] * k, col[2] * k, 0, 0, 1); }
    }
    for (let i = 0; i < n - 1; i++) for (let j = 0; j < seg; j++) { const a = b + i * (seg + 1) + j, c = a + seg + 1; G.quad(a, a + 1, c + 1, c); }
  };
  const H = 1.5 + rng() * 0.7;
  column([V(0, -0.05, 0), V(0, H * 0.35, 0), V(0, H * 0.7, 0), V(0, H * 0.95, 0), V(0, H, 0)], 0.17);
  const arms = 1 + Math.floor(rng() * 2.5);
  for (let i = 0; i < arms; i++) { const a = rng() * 6.28, y = H * (0.3 + rng() * 0.25), l = 0.3 + rng() * 0.12, h = 0.45 + rng() * 0.45, dx = Math.cos(a), dz = Math.sin(a); column([V(dx * 0.1, y, dz * 0.1), V(dx * l, y + 0.03, dz * l), V(dx * (l + 0.08), y + 0.2, dz * (l + 0.08)), V(dx * (l + 0.08), y + h * 0.9, dz * (l + 0.08)), V(dx * (l + 0.08), y + h, dz * (l + 0.08))], 0.1); }
  return G.build();
}

// ======================= Bausätze (Cache je Typ/Variante) =======================
const TREE_TYPES = new Set(['tree', 'pine', 'birch', 'oak', 'palm', 'deadtree']);
const _kits = {};
export function vegKit(type, variant = 0) {
  const key = type + '#' + variant;
  if (_kits[key]) return _kits[key];
  const seed = variant * 17 + { tree: 1, pine: 2, birch: 3, oak: 4, palm: 5, deadtree: 6 }[type] * 101;
  const build = (lod) => (type === 'pine' ? buildPine(seed, lod) : type === 'palm' ? buildPalm(seed, lod) : buildBroad(type, seed, lod));
  const mk = (b) => {
    const parts = [{ geo: b.wood, mat: barkMat(b.bark), leaf: false }];
    if (b.leaf) parts.push({ geo: b.leaf, mat: leafMat(b.leafKind), eq: gpuPath() ? null : leafEq(b.leafKind), leaf: true }); // WebGPU: ein Durchgang (EqualDepth ohne invariant → Löcher)
    return parts;
  };
  const b0 = build(0), b1 = build(1);
  const kit = { key, type, variant, lods: [mk(b0), mk(b1)], crown: b0.crown, height: b0.height, radius: b0.radius, imp: null, tris: [b0, b1].map((b) => (b.wood.index.count + (b.leaf ? b.leaf.index.count : 0)) / 3) };
  return (_kits[key] = kit);
}
// Impostor: Schrägansicht (≈ 46° von oben, wie die Einsatzkamera) der mittleren Stufe in eine Textur rendern (nur Grundfarbe);
// im Einsatz eine einzige, zur Kamera gedrehte Fläche je Baum.
function bakeImpostor(kit, renderer) {
  const S = 256, e = 0.8, ce = Math.cos(e), se = Math.sin(e), cy = kit.height / 2;
  // Ausdehnung in der Kameraebene (rechts = x, oben = (0, cos e, −sin e))
  let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
  for (const p of kit.lods[1]) { const a = p.geo.attributes.position; for (let i = 0; i < a.count; i++) { const x = a.getX(i), y = (a.getY(i) - cy) * ce - a.getZ(i) * se; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  const rt = new THREE.WebGLRenderTarget(S, S, { depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
  rt.texture.colorSpace = THREE.SRGBColorSpace; rt.texture.anisotropy = 2;
  const scene = new THREE.Scene(), mats = [];
  for (const p of kit.lods[1]) {
    const m = new THREE.MeshBasicMaterial({ map: p.mat.map, color: p.mat.color, vertexColors: true, side: THREE.DoubleSide, alphaTest: p.leaf ? 0.4 : 0 });
    mats.push(m); scene.add(new THREE.Mesh(p.geo, m));
  }
  const cam = new THREE.OrthographicCamera(x0, x1, y1, y0, 0.1, 200);
  cam.position.set(0, cy + se * 60, ce * 60); cam.lookAt(0, cy, 0); cam.updateMatrixWorld();
  const prevRT = renderer.getRenderTarget(), prevCol = renderer.getClearColor(new THREE.Color()), prevA = renderer.getClearAlpha(), xr = renderer.xr.enabled, au = renderer.shadowMap.autoUpdate, ac = renderer.autoClear;
  renderer.xr.enabled = false; renderer.shadowMap.autoUpdate = false; renderer.autoClear = true;
  renderer.setClearColor(kit.type === 'deadtree' ? 0x4a4038 : 0x22361a, 0);
  renderer.setRenderTarget(rt); renderer.render(scene, cam);
  renderer.setRenderTarget(prevRT); renderer.setClearColor(prevCol, prevA); renderer.xr.enabled = xr; renderer.shadowMap.autoUpdate = au; renderer.autoClear = ac;
  mats.forEach((m) => m.dispose());
  const G = new Geo();
  for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) G.vert(0, cy, 0, x0 + (x1 - x0) * u, y0 + (y1 - y0) * v, 0, u, v, 1, 1, 1, 0, 0, 0.7);
  G.quad(0, 1, 2, 3);
  const geo = G.build(); geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, cy, 0), Math.max(kit.height, kit.radius * 2));
  const mat = hook(new THREE.MeshStandardMaterial({ map: rt.texture, alphaTest: 0.35, side: THREE.DoubleSide, vertexColors: true, roughness: 0.85, metalness: 0, envMapIntensity: 0.7 }), 'imp', impHook, { VEG_FADE: '' });
  mat.userData.shared = false; // Textur gehört zum Bausatz, Material je Bausatz
  const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: rt.texture, alphaTest: 0.35, side: THREE.DoubleSide });
  d.onBeforeCompile = (sh) => { sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>' + BILL_V); };
  d.customProgramCacheKey = () => 'veg-impdepth';
  d.userData.shared = true; mat.userData.shared = true; mat.userData.depth = d;
  kit.imp = { rt, parts: [{ geo, mat, leaf: true }] };
}

// ======================= Instanz-Satz mit LOD und Kronen-Ausblendung (Schnittstelle wie PropSet) =======================
export class VegSet {
  constructor(scene, kit, count, shadows, { lodDist = [30, 66], minLod = 0 } = {}) {
    this.kit = kit; this.scene = scene; this.cap = count; this.shadows = shadows; this.lodDist = lodDist; this.minLod = minLod;
    this.base = []; this.color = []; this.shown = []; this.lod = []; this.fade = []; this.fadeT = []; this.pos = []; this.scl = []; this.cc = []; this.minL = [];
    this.meshes = [null, null, null]; this.dirty = true; this.fading = false;
    this._white = new THREE.Color(1, 1, 1);
  }
  _mk(lv) {
    const parts = lv === 2 ? this.kit.imp.parts : this.kit.lods[lv], out = [];
    for (const p of parts) {
      const g = new THREE.BufferGeometry(); // eigene Hülle (Instanz-Attribut aFade), Vertexdaten geteilt
      for (const k of Object.keys(p.geo.attributes)) g.setAttribute(k, p.geo.attributes[k]);
      g.setIndex(p.geo.index); g.boundingSphere = p.geo.boundingSphere; g.boundingBox = p.geo.boundingBox;
      if (p.leaf) g.setAttribute('aFade', new THREE.InstancedBufferAttribute(new Float32Array(this.cap), 1));
      const mat = p.eq || p.mat;
      const m = new THREE.InstancedMesh(g, mat, this.cap);
      m.count = 0; m.visible = false; m.frustumCulled = false;
      m.castShadow = this.shadows; m.receiveShadow = !p.leaf;
      if (mat.userData.depth) m.customDepthMaterial = mat.userData.depth;
      m.userData.leaf = !!p.leaf; m.userData.veg = true; m.userData.noAO = !!p.leaf; // Alpha-Cards wären im AO-Durchlauf volle Flächen
      m.setColorAt(0, this._white);
      this.scene.add(m);
      out.push(m);
      if (p.eq) { // Tiefen-Vor-Durchlauf: gleiche Geometrie und Instanzdaten, zuerst gezeichnet
        const pre = new THREE.InstancedMesh(g, mat.userData.pre, this.cap);
        pre.instanceMatrix = m.instanceMatrix; pre.count = 0; pre.visible = false; pre.frustumCulled = false;
        pre.castShadow = false; pre.receiveShadow = false; pre.renderOrder = -1;
        pre.userData.veg = true; pre.userData.noAO = true; pre.userData.pre = true;
        this.scene.add(pre); m.userData.preMesh = pre;
      }
    }
    return (this.meshes[lv] = out);
  }
  add(mtx, colors) {
    const i = this.base.length;
    this.base.push(mtx.clone());
    const c = colors?.[1] || colors?.[0];
    this.color.push(c ? new THREE.Color(c).lerp(this._white, 0.35) : new THREE.Color(1, 1, 1));
    this.shown.push(false); this.lod.push(1); this.fade.push(0); this.fadeT.push(0); this.minL.push(this.minLod);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(); mtx.decompose(p, q, s);
    this.pos.push(p); this.scl.push(s);
    const cr = this.kit.crown; this.cc.push(cr ? new THREE.Vector3(cr.x, cr.y, cr.z).applyMatrix4(mtx) : p);
    return i;
  }
  addFree(mtx, col) { const i = this.add(mtx, [null, col]); this.minL[i] = 1; this.shown[i] = true; this.dirty = true; return i; }
  show(i, on) { if (this.shown[i] !== on) { this.shown[i] = on; this.dirty = true; } }
  setMask() {}
  // LOD je Instanz nach Kameraabstand, Kronen-Ausblendung über Einheiten (Sichtlinie Kamera → Einheit schneidet die Krone)
  update(cam, dt, reveal) {
    const D = this.lodDist, kit = this.kit, n = this.base.length, cr = kit.crown;
    const impOk = !!kit.imp;
    let fading = false;
    for (let i = 0; i < n; i++) {
      if (!this.shown[i]) continue;
      const p = this.pos[i], d = Math.hypot(cam.x - p.x, cam.y - p.y - kit.height * 0.5, cam.z - p.z);
      const cur = this.lod[i], hy = 1.08; // Hysterese gegen Flackern an der Grenze
      let want = d < D[0] * (cur === 0 ? hy : 1) ? 0 : d < D[1] * (cur <= 1 ? hy : 1) ? 1 : 2;
      if (want < this.minL[i]) want = this.minL[i];
      if (want === 2 && !impOk) want = 1;
      if (want !== cur) { this.lod[i] = want; this.dirty = true; }
      if (cr && reveal) {
        const s = this.scl[i], c3 = this.cc[i], cx = c3.x, cy = c3.y, cz = c3.z, R = cr.r * s.x * 0.92, RV = cr.rv * s.y;
        let t = 0;
        for (let k = 0; k < reveal.length; k += 3) {
          // Abstand Kronenmitte ↔ Strecke Kamera→Einheit (in der Höhe gestaucht: Krone als Ellipsoid)
          const ax = cam.x, ay = cam.y, az = cam.z, bx = reveal[k] - ax, by = reveal[k + 1] - ay, bz = reveal[k + 2] - az;
          const ky = R / RV, wx = cx - ax, wy = (cy - ay) * ky, wz = cz - az, by2 = by * ky, bb = bx * bx + by2 * by2 + bz * bz;
          const u = Math.min(1, Math.max(0, (wx * bx + wy * by2 + wz * bz) / bb));
          const dd = Math.hypot(wx - bx * u, wy - by2 * u, wz - bz * u);
          if (dd < R) { t = 1; break; }
        }
        this.fadeT[i] = t;
      }
      const f = this.fade[i], ft = this.fadeT[i];
      if (f !== ft) { const nf = f + Math.sign(ft - f) * Math.min(Math.abs(ft - f), dt * 5); this.fade[i] = nf; fading = true; }
    }
    if (this.dirty || fading) this.pack();
    this.fading = fading;
  }
  pack() {
    this.dirty = false;
    for (let lv = 0; lv < 3; lv++) {
      let n = 0, ms = this.meshes[lv];
      for (let i = 0; i < this.base.length; i++) {
        if (!this.shown[i] || this.lod[i] !== lv) continue;
        if (!ms) ms = this._mk(lv);
        for (const m of ms) {
          m.setMatrixAt(n, this.base[i]); m.setColorAt(n, m.userData.leaf ? this.color[i] : this._white);
          const af = m.geometry.attributes.aFade; if (af) af.array[n] = this.fade[i] * 0.86;
        }
        n++;
      }
      if (ms) for (const m of ms) { m.count = n; m.visible = n > 0; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; const af = m.geometry.attributes.aFade; if (af) af.needsUpdate = true; const pre = m.userData.preMesh; if (pre) { pre.count = n; pre.visible = n > 0; } }
    }
  }
  counts() { const c = [0, 0, 0]; for (let i = 0; i < this.base.length; i++) if (this.shown[i]) c[this.lod[i]]++; return c; }
}

// ======================= Teile für models.js (propParts) =======================
// Schlüssel → Bauteil-Liste [{ geo, mat, shadow }] wie in propParts(); Geometrien und Materialien stammen aus dem Cache.
const _defs = {};
const once = (k, f) => () => (_defs[k] ||= f());
export function vegPropDefs() {
  const tree = (t) => once(t, () => vegKit(t, 0).lods[0].map((p) => ({ geo: p.geo, mat: p.mat, depth: p.mat.userData.depth })));
  const inner = () => plainMat('hedgecore', { roughness: 1 });
  const D = {
    tree: tree('tree'), pine: tree('pine'), birch: tree('birch'), oak: tree('oak'), palm: tree('palm'), deadtree: tree('deadtree'),
    bush: once('bush', () => { const b = bushGeo(3, { r: 0.8, h: 1.1, cards: 22 }); return [{ geo: b.leaf, mat: leafMat('broad'), depth: leafMat('broad').userData.depth }, { geo: b.wood, mat: barkMat('oak'), shadow: false }]; }),
    hedge: once('hedge', () => { const h = hedgeGeo(1, TILE, 1.3, 0.9); return [{ geo: h.leaf, mat: leafMat('broad'), depth: leafMat('broad').userData.depth }, { geo: h.core, mat: inner() }]; }),
    tallhedge: once('tallhedge', () => { const h = hedgeGeo(2, TILE, 2.1, 1.0); return [{ geo: h.leaf, mat: leafMat('broad'), depth: leafMat('broad').userData.depth }, { geo: h.core, mat: inner() }]; }),
    rock: once('rock', () => [{ geo: rockGeo(5, 0.78, { sx: 1.1, sy: 0.72, sz: 0.95 }), mat: rockMat() }]),
    bigrock: once('bigrock', () => [{ geo: rockGeo(9, 1.12, { sx: 1, sy: 1.05, sz: 0.95 }), mat: rockMat() }]),
    rockpile: once('rockpile', () => {
      const G = new Geo(), rng = mulberry(77);
      const add = (r, x, y, z, s) => rockGeo(s, r, { G, x, y, z, sx: 1 + rng() * 0.3, sy: 0.7 + rng() * 0.25, sz: 1 + rng() * 0.3, detail: r > 0.3 ? 2 : 1, sink: 0.05, col: [0.85 + rng() * 0.2, 0.85 + rng() * 0.2, 0.85 + rng() * 0.2] });
      add(0.5, 0, 0, 0, 1); add(0.42, 0.5, 0, -0.3, 2); add(0.4, -0.5, 0, 0.28, 3); add(0.34, 0.1, 0.38, 0.08, 4); add(0.3, -0.3, 0, -0.45, 5);
      for (let i = 0; i < 9; i++) { const a = rng() * 6.28, r = 0.62 + rng() * 0.33; add(0.09 + rng() * 0.13, Math.cos(a) * r, -0.02, Math.sin(a) * r, 10 + i); }
      return [{ geo: G.build(), mat: rockMat() }];
    }),
    'deco:bush': once('deco:bush', () => { const b = bushGeo(8, { r: 0.55, h: 0.75, cards: 14 }); return [{ geo: b.leaf, mat: leafMat('broad'), depth: leafMat('broad').userData.depth, tint: true, shadow: false }, { geo: b.wood, mat: barkMat('oak'), shadow: false }]; }),
    'deco:drybush': once('deco:drybush', () => { const b = bushGeo(12, { r: 0.42, h: 0.6, cards: 7, dry: true }); return [{ geo: b.wood, mat: barkMat('oak'), shadow: false }, { geo: b.leaf, mat: leafMat('birch'), depth: leafMat('birch').userData.depth, shadow: false }]; }),
    'deco:fern': once('deco:fern', () => [{ geo: fernGeo(4), mat: leafMat('fern'), depth: leafMat('fern').userData.depth, shadow: false }]),
    'deco:cactus': once('deco:cactus', () => [{ geo: cactusGeo(6), mat: plainMat('cactus', { roughness: 0.6 }) }]),
    'deco:pebbles': once('deco:pebbles', () => {
      const G = new Geo();
      rockGeo(31, 0.2, { G, sy: 0.6, detail: 1, sink: 0.03 }); rockGeo(32, 0.14, { G, x: 0.3, z: 0.1, sy: 0.7, detail: 1, sink: 0.03 }); rockGeo(33, 0.1, { G, x: -0.2, z: 0.25, sy: 0.7, detail: 1, sink: 0.02 }); rockGeo(34, 0.07, { G, x: 0.1, z: -0.3, sy: 0.7, detail: 1, sink: 0.02 });
      return [{ geo: G.build(), mat: rockMat(), shadow: false }];
    }),
  };
  return D;
}

// ======================= Vegetation eines Einsatzes =======================
const GRASS_FLOORS = {
  //            Dichte, Höhe (m), Breite, Farbtöne [h, s, l] ± Streuung, Reihen
  grass: { n: 1, h: [0.26, 0.52], w: 1, hsl: [0.235, 0.46, 0.3], dl: 0.1 },
  graveyard: { n: 0.8, h: [0.16, 0.3], w: 0.9, hsl: [0.24, 0.42, 0.29], dl: 0.07 },
  field: { n: 0.7, h: [0.14, 0.3], w: 1.3, hsl: [0.25, 0.5, 0.3], dl: 0.08, rows: [6, 1] },
  field2: { n: 1.5, h: [0.6, 0.85], w: 0.75, hsl: [0.125, 0.56, 0.5], dl: 0.1 },
  crops: { n: 0.7, h: [0.85, 1.15], w: 2.1, hsl: [0.24, 0.5, 0.3], dl: 0.1, rows: [5, 3.5] },
};
const NATURAL = new Set(['grass', 'field', 'field2', 'dirt', 'sand', 'snow', 'burnt', 'gravel', 'mud', 'shore', 'crops', 'vineyard', 'graveyard']);
const SOFT_WALL = new Set(['tree', 'pine', 'birch', 'oak', 'palm', 'deadtree', 'bush', 'stump', 'fence', 'chainlink']); // Gras bleibt im Feld (außer am Stamm)
function tuftGeo(blades, seed) {
  const rng = mulberry(seed), G = new Geo(), rows = 2;
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * 6.28 + rng() * 1.2, off = 0.015 + rng() * 0.05, lean = 0.12 + rng() * 0.3, h = 0.6 + rng() * 0.4, tw = a + 1.57 + (rng() - 0.5) * 1.2, w0 = 0.011 + rng() * 0.008;
    const dx = Math.cos(a), dz = Math.sin(a), wx = Math.cos(tw), wz = Math.sin(tw), base = G.count, tint = 0.85 + rng() * 0.3;
    for (let r = 0; r <= rows; r++) {
      const t = r / rows, y = h * t, out = off + lean * h * t * t * 1.3, cx = dx * out, cz = dz * out, w = w0 * (1 - t * 0.85), k = (0.42 + 0.72 * t) * tint;
      const cr = k * (1 + 0.12 * t), cg = k, cb = k * (0.9 - 0.25 * t);
      if (r === rows) G.vert(cx, y, cz, 0, 1, 0, 0.5, 1, cr, cg, cb); // Spitze: gültige Normale (WebGL2 ersetzt sie im Shader, unter WebGPU wäre (0,0,0) → NaN)
      else { G.vert(cx - wx * w, y, cz - wz * w, -wx, 0, -wz, 0, t, cr, cg, cb); G.vert(cx + wx * w, y, cz + wz * w, wx, 0, wz, 1, t, cr, cg, cb); }
    }
    for (let r = 0; r < rows - 1; r++) { const q = base + r * 2; G.quad(q, q + 1, q + 3, q + 2); }
    const q = base + (rows - 1) * 2; G.i.push(q, q + 1, q + 2);
  }
  const g = G.build(); g.deleteAttribute('aVeg');
  return g;
}

export class Vegetation {
  constructor(tac) {
    this.tac = tac; this.engine = tac.engine; this.scene = tac.scene; this.map = tac.map;
    this.biome = tac.opts.biome; this.night = !!tac.map.night;
    this.level = vegLevel(this.engine); this.L = LEVEL[this.level];
    this.simple = !tac.realModels;
    this.shadows = this.engine.settings.shadows !== 'off';
    this.sets = []; this.chunks = []; this.time = 0; this._cam = new THREE.Vector3(1e9, 0, 0); this._lodT = 1;
    this.reveal = [];
    const m = this.map;
    vegUniforms.vegMapSize.value.set(m.W * TILE, m.H * TILE);
    vegUniforms.vegClim.value.set(this.biome === 'arctic' ? 1 : 0, this.biome === 'desert' ? 0.85 : 0);
    vegUniforms.vegWind.value.set(0.8, 0.6, this.biome === 'hive' ? 0 : this.biome === 'arctic' ? 1.25 : this.biome === 'desert' ? 0.8 : 1);
    vegUniforms.vegThin.value.set(this.L.thin[0], this.L.thin[1], this.L.thin[2], 0.018);
    // Sonne (für das Durchleuchten des Laubs)
    const sun = tac.csm?.lights?.[0] || tac.sun;
    if (sun) {
      const d = tac.csm?.csm?.lightDirection ? tac.csm.csm.lightDirection.clone().negate() : sun.position.clone().sub(sun.target?.position || new THREE.Vector3());
      vegUniforms.vegSunDir.value.copy(d.normalize());
      vegUniforms.vegSunCol.value.copy(sun.color).multiplyScalar(this.night || this.biome === 'hive' ? 0 : sun.intensity);
    } else vegUniforms.vegSunCol.value.setRGB(0, 0, 0);
    // Druck-/Brandkarte: 2×2 Texel je Feld
    this.PW = m.W * 2; this.PH = m.H * 2;
    this.press = new Uint8Array(this.PW * this.PH * 2);
    this.pressTex = new THREE.DataTexture(this.press, this.PW, this.PH, THREE.RGFormat);
    this.pressTex.magFilter = this.pressTex.minFilter = THREE.LinearFilter; this.pressTex.needsUpdate = true;
    vegUniforms.vegPress.value = this.pressTex;
    this._pressLive = new Set();
    // Brandspuren: scorch() der Mission mitschneiden (kein Eingriff in die Effekt-Logik)
    const orig = tac.scorch.bind(tac);
    tac.scorch = (x, y, r) => { orig(x, y, r); this.burn(x, y, r); };
  }
  cellPos(x, y) { return this.tac.cellPos(x, y); }

  // ---------- Schlüssel/Sätze für buildProps ----------
  propKey(t, vr) { return TREE_TYPES.has(t) ? t + '#' + ((vr >>> 0) % this.L.variants) : t; }
  isKey(v) { return typeof v === 'string' && v.includes('#') && TREE_TYPES.has(v.split('#')[0]); }
  makeSet(v, n, shadows) {
    const [t, vr] = v.split('#'), kit = vegKit(t, +vr), rim = this.rimPlan?.[v] || [];
    const set = new VegSet(this.scene, kit, n + rim.length, shadows, { lodDist: this.L.lod, minLod: this.simple || this.L.lod[0] < 0 ? 1 : 0 });
    // Baumreihen außerhalb der Karte: gleiche Instanz-Sätze (keine zusätzlichen Draw-Calls), höchstens mittlere Stufe, immer sichtbar
    for (const [mtx, col] of rim) set.addFree(mtx, col);
    if (this.rimPlan) delete this.rimPlan[v];
    this.sets.push(set);
    return set;
  }

  // ---------- Boden: Gras, Feldfrüchte, Reben, Blumen, Details, Kartenrand ----------
  buildGround() {
    try { this.buildGrass(); } catch (e) { console.warn('AEGIS: Gras fehlgeschlagen', e); }
    try { this.buildVines(); } catch (e) { console.warn('AEGIS: Reben fehlgeschlagen', e); }
    try { this.buildDetails(); } catch (e) { console.warn('AEGIS: Bodendetails fehlgeschlagen', e); }
    try { this.buildRim(); } catch (e) { console.warn('AEGIS: Kartenrand fehlgeschlagen', e); }
  }
  buildGrass() {
    const m = this.map, L = this.L, rng = mulberry(m.W * 131 + m.H * 17 + 5);
    const fl = (x, y) => m.at(x, y)?.floor;
    const kind = (x, y) => { const c = m.at(x, y); return c && !c.indoor && !c.ufo && GRASS_FLOORS[c.floor] ? c.floor : null; };
    const hard = (x, y) => { const c = m.at(x, y); if (!c) return false; if (c.wall && !SOFT_WALL.has(c.wall.type)) return true; return !NATURAL.has(c.floor) || !!c.indoor || !!c.ufo; };
    // Dichte so wählen, dass die Obergrenze hält
    let want = 0;
    for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) { const k = kind(x, y); if (k && !(m.at(x, y).wall && !SOFT_WALL.has(m.at(x, y).wall.type))) want += L.tufts * GRASS_FLOORS[k].n; }
    if (!want) return;
    const dens = Math.min(1, (L.cap * 0.9) / want);
    const CH = 12, cw = Math.ceil(m.W / CH), chh = Math.ceil(m.H / CH), buckets = Array.from({ length: cw * chh }, () => []);
    const col = new THREE.Color();
    const push = (wx, wz, cx, cy, k, sc, edge) => {
      const F = GRASS_FLOORS[k], n = fbm(wx * 0.09, wz * 0.09), n2 = vnoise(wx * 0.6 + 31, wz * 0.6 - 7);
      const h = (F.h[0] + (F.h[1] - F.h[0]) * (0.25 + 0.75 * rng()) * (0.65 + 0.7 * n)) * sc;
      const w = F.w * (0.85 + rng() * 0.4) * (0.8 + 0.4 * sc);
      // Farbvariation: großflächige Flecken (heller/gelber/dunkler) + feine Streuung
      col.setHSL(F.hsl[0] - (n - 0.5) * 0.07 - (n2 > 0.72 ? 0.03 : 0), F.hsl[1] * (0.8 + 0.4 * n2), F.hsl[2] + (n - 0.5) * F.dl * 2 + (rng() - 0.5) * 0.06, THREE.SRGBColorSpace);
      buckets[Math.min(chh - 1, Math.max(0, Math.floor(cy / CH))) * cw + Math.min(cw - 1, Math.max(0, Math.floor(cx / CH)))].push([wx, wz, w, h, rng() * 6.28, col.r, col.g, col.b, rng(), edge]);
    };
    for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) {
      const c = m.at(x, y), k = kind(x, y), p = this.cellPos(x, y);
      if (k) {
        if (c.wall && !SOFT_WALL.has(c.wall.type)) continue;
        const F = GRASS_FLOORS[k], nT = L.tufts * F.n * dens, cnt = Math.floor(nT) + (rng() < nT % 1 ? 1 : 0);
        const hN = [hard(x - 1, y), hard(x + 1, y), hard(x, y - 1), hard(x, y + 1)];
        const dN = [fl(x - 1, y) !== k, fl(x + 1, y) !== k, fl(x, y - 1) !== k, fl(x, y + 1) !== k];
        const trunk = c.wall && c.wall.type !== 'fence' && c.wall.type !== 'chainlink';
        for (let i = 0; i < cnt; i++) {
          let ox = rng() * 2 - 1, oz = rng() * 2 - 1;
          if (F.rows) oz = ((Math.floor(rng() * F.rows[0]) * 6 + F.rows[1]) / 32) * 2 - 1 + (rng() - 0.5) * 0.07; // Saatreihen wie in der Bodentextur
          // Abstand zu harten Kanten (Wand, Straße, Gebäude): kein Halm ragt hinein
          const mg = 0.2;
          if ((hN[0] && ox < -1 + mg) || (hN[1] && ox > 1 - mg) || (hN[2] && oz < -1 + mg) || (hN[3] && oz > 1 - mg)) continue;
          if (trunk && ox * ox + oz * oz < 0.3) continue;
          // zum Rand eines anderen Bodens hin kürzer (weicher Übergang in die Bodentextur)
          const de = Math.min(dN[0] ? ox + 1 : 9, dN[1] ? 1 - ox : 9, dN[2] ? oz + 1 : 9, dN[3] ? 1 - oz : 9);
          push(p.x + ox, p.z + oz, x, y, k, 0.62 + 0.38 * Math.min(1, de / 0.55), 0);
        }
      } else if (c && NATURAL.has(c.floor) && !c.wall && !c.indoor && !c.ufo && c.floor !== 'burnt') {
        // Übergang: vereinzelte kurze Büschel im Nachbarboden nahe der Graskante
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const k2 = kind(x + dx, y + dy); if (!k2 || k2 === 'crops' || k2 === 'field2') continue;
          const cnt = Math.round(L.tufts * 0.3 * dens + rng() * 0.6);
          for (let i = 0; i < cnt; i++) { const d = rng() * rng() * 0.75, t = rng() * 2 - 1; push(p.x + (dx ? dx * (1 - d) : t), p.z + (dy ? dy * (1 - d) : t), x, y, k2, 0.4 + 0.35 * (1 - d / 0.75), 0); }
        }
      }
    }
    // Rand außerhalb der Karte: Gras läuft aus (keine harte Kante)
    const band = 9;
    for (let y = -5; y < m.H + 5; y++) for (let x = -5; x < m.W + 5; x++) {
      if (x >= 0 && y >= 0 && x < m.W && y < m.H) continue;
      const ex = Math.min(m.W - 1, Math.max(0, x)), ey = Math.min(m.H - 1, Math.max(0, y)), k = kind(ex, ey); if (!k || k !== 'grass') continue;
      const dist = Math.hypot(x - ex, y - ey) * TILE, f = Math.max(0, 1 - dist / band); if (f <= 0) continue;
      const cnt = Math.round(L.tufts * dens * 0.55 * f + rng() * 0.5), p = this.cellPos(x, y);
      for (let i = 0; i < cnt; i++) push(p.x + rng() * 2 - 1, p.z + rng() * 2 - 1, ex, ey, k, 0.9, 1);
    }
    const geo = tuftGeo(L.blades, 11), mat = grassMat();
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    let total = 0;
    for (const list of buckets) {
      if (!list.length) continue;
      list.sort((a, b) => a[8] - b[8]); // nach Zufallswert: „count“ dünnt in der Ferne gleichmäßig aus
      const g = new THREE.BufferGeometry();
      for (const k of Object.keys(geo.attributes)) g.setAttribute(k, geo.attributes[k]);
      g.setIndex(geo.index);
      const rnd = new Float32Array(list.length);
      const im = new THREE.InstancedMesh(g, mat, list.length);
      list.forEach((t, i) => {
        mtx.compose(pos.set(t[0], 0, t[1]), q.setFromAxisAngle(Y, t[4]), sc.set(t[2], t[3], t[2]));
        im.setMatrixAt(i, mtx); im.setColorAt(i, col.setRGB(t[5], t[6], t[7])); rnd[i] = t[8];
      });
      g.setAttribute('aRnd', new THREE.InstancedBufferAttribute(rnd, 1));
      im.castShadow = false; im.receiveShadow = true; im.userData.veg = true; im.userData.noAO = true; // dünne Halme: keine AO-Säume
      im.computeBoundingSphere();
      this.scene.add(im);
      this.chunks.push({ im, n: list.length, c: im.boundingSphere.center.clone(), r: im.boundingSphere.radius });
      total += list.length;
    }
    this.grassCount = total;
    this.buildFlowers(rng);
  }
  // Wiesenblumen: Stängel + Blütenköpfchen (Vertexfarbe), gleiche Wind-/Druck-Logik wie das Gras
  buildFlowers(rng) {
    const m = this.map, cells = [];
    for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) { const c = m.at(x, y); if (c.floor === 'grass' && !c.wall && !c.indoor && !c.ufo) cells.push([x, y]); }
    if (!cells.length || this.biome === 'arctic' || this.biome === 'desert') return;
    const n = Math.min(this.L.flowers, cells.length * 2), G = new Geo();
    // Köpfchen: kleine, leicht geneigte Scheibe; uv.y = 1 (bewegt sich mit dem Wind)
    const stem = (x, z, h, tilt) => {
      const b = G.count, k = 0.55;
      G.vert(x - 0.006, 0, z, -1, 0, 0, 0, 0, 0.25 * k, 0.45 * k, 0.15 * k); G.vert(x + 0.006, 0, z, 1, 0, 0, 1, 0, 0.25 * k, 0.45 * k, 0.15 * k);
      G.vert(x + tilt + 0.004, h, z, 1, 0, 0, 1, 0.9, 0.3, 0.5, 0.18); G.vert(x + tilt - 0.004, h, z, -1, 0, 0, 0, 0.9, 0.3, 0.5, 0.18);
      G.quad(b, b + 1, b + 2, b + 3);
      const c = G.vert(x + tilt, h + 0.012, z, 0, 1, 0, 0.5, 1, 1.0, 0.85, 0.25), r = 0.034;
      const ring = []; for (let i = 0; i < 6; i++) { const a = i * 1.047; ring.push(G.vert(x + tilt + Math.cos(a) * r, h + 0.002 + Math.sin(a * 2) * 0.004, z + Math.sin(a) * r, Math.cos(a) * 0.3, 0, Math.sin(a) * 0.3, 0.5, 1, 1.6, 1.6, 1.6)); }
      for (let i = 0; i < 6; i++) G.i.push(c, ring[(i + 1) % 6], ring[i]);
    };
    stem(0, 0, 1, 0.05); stem(0.09, 0.05, 0.8, -0.04); stem(-0.06, 0.08, 0.9, 0.02);
    const g = G.build(); g.deleteAttribute('aVeg');
    const im = new THREE.InstancedMesh(g, grassMat(), n), rnd = new Float32Array(n);
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
    const PAL = [[1, 1, 1], [1, 0.86, 0.2], [1, 1, 1], [0.75, 0.5, 1], [1, 0.45, 0.5], [1, 0.9, 0.35]];
    let k = 0;
    for (let tries = 0; k < n && tries < n * 12; tries++) {
      const [x, y] = cells[Math.floor(rng() * cells.length)], p = this.cellPos(x, y), wx = p.x + rng() * 1.7 - 0.85, wz = p.z + rng() * 1.7 - 0.85;
      const patch = fbm(wx * 0.13 + 40, wz * 0.13 - 12); if (patch < 0.52) continue; // in Flecken
      const c = PAL[Math.floor(vnoise(wx * 0.07 + 9, wz * 0.07 + 3) * PAL.length) % PAL.length], h = 0.3 + rng() * 0.22;
      mtx.compose(pos.set(wx, 0, wz), q.setFromAxisAngle(Y, rng() * 6.28), sc.set(1.3, h, 1.3));
      im.setMatrixAt(k, mtx); im.setColorAt(k, col.setRGB(c[0], c[1], c[2])); rnd[k] = rng() * 0.6; k++;
    }
    im.count = k;
    g.setAttribute('aRnd', new THREE.InstancedBufferAttribute(rnd, 1));
    im.receiveShadow = true; im.castShadow = false; im.frustumCulled = false; im.userData.veg = true; im.userData.noAO = true;
    this.scene.add(im); this.flowers = im;
  }
  // Weinreben: Spalier (Pfähle, Drähte) mit Laubwand entlang der Reihe
  buildVines() {
    const m = this.map, vines = [];
    for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) { const c = m.at(x, y); if (c.floor === 'vineyard' && !c.wall) vines.push([x, y]); }
    if (!vines.length) return;
    const rng = mulberry(91), L = new Geo(), W = new Geo();
    const crown = { x: 0, y: 0.95, z: 0, r: 1.1, sq: 2.2, y0: 0.4, h: 1.1, rv: 0.5 };
    tube(W, [V(-0.95, -0.05, 0), V(-0.95, 1.45, 0)], [0.045, 0.04], 5, { cap: true, col: [0.8, 0.75, 0.7] });
    for (const y of [0.7, 1.15]) tube(W, [V(-1, y, 0), V(1, y, 0)], [0.008, 0.008], 3, { col: [0.5, 0.5, 0.5] });
    for (const x of [-0.5, 0.45]) tube(W, [V(x, -0.03, 0), V(x + 0.05, 0.4, 0.03), V(x - 0.03, 0.75, -0.02)], [0.035, 0.028, 0.02], 5, { col: [0.6, 0.55, 0.5] });
    for (let i = 0; i < 16; i++) {
      const x = -0.95 + (i / 15) * 1.9, side = i % 2 ? 1 : -1, y = 0.55 + rng() * 0.55;
      card(L, V(x, y, side * 0.04), V((rng() - 0.5) * 0.7, 0.55 + rng() * 0.4, side * (0.25 + rng() * 0.3)).normalize(), 0.55 + rng() * 0.25, rng, { cell: i % 5 === 0 ? 3 : Math.floor(rng() * 3), crown, col: 0.9 + rng() * 0.2, flutter: 0.7 });
    }
    const lm = leafMat('broad'), parts = [[W.build(), barkMat('oak'), null], [L.build(), lm, lm.userData.depth]];
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
    for (const [geo, mat, depth] of parts) {
      const im = new THREE.InstancedMesh(geo, mat, vines.length);
      vines.forEach(([x, y], i) => { const p = this.cellPos(x, y), r2 = mulberry(x * 31 + y * 57); mtx.compose(pos.set(p.x, 0, p.z), q.setFromAxisAngle(Y, r2() < 0.5 ? 0 : Math.PI), sc.set(1, 0.92 + r2() * 0.16, 1)); im.setMatrixAt(i, mtx); im.setColorAt(i, col.setHSL(0.24 + r2() * 0.04, 0.25, 0.8 + r2() * 0.15)); });
      im.castShadow = this.shadows; im.receiveShadow = true; if (depth) { im.customDepthMaterial = depth; im.userData.noAO = true; }
      this.scene.add(im);
    }
  }
  // Kleine Details: Steine, Zweige, Laub, Pfützen (je ein InstancedMesh)
  buildDetails() {
    const m = this.map, rng = mulberry(m.W * 7 + m.H * 3 + 99), k = this.L.detail, biome = this.biome;
    if (biome === 'hive') return;
    const free = (c) => c && !c.wall && !c.indoor && !c.ufo;
    const cellsOf = (set) => { const out = []; for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) { const c = m.at(x, y); if (free(c) && set.has(c.floor)) out.push([x, y]); } return out; };
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), eul = new THREE.Euler(), col = new THREE.Color();
    const scatter = (geo, mat, cells, n, fn, shadow = false) => {
      if (!cells.length || n < 1) return null;
      const im = new THREE.InstancedMesh(geo, mat, n);
      for (let i = 0; i < n; i++) { const [x, y] = cells[Math.floor(rng() * cells.length)], p = this.cellPos(x, y); fn(p.x + rng() * 1.9 - 0.95, p.z + rng() * 1.9 - 0.95, i, im); }
      im.castShadow = shadow && this.shadows; im.receiveShadow = true; im.frustumCulled = false; im.userData.noAO = true;
      this.scene.add(im); return im;
    };
    // Steine
    const stoneCells = cellsOf(new Set(biome === 'arctic' ? ['snow', 'gravel', 'shore'] : ['dirt', 'gravel', 'sand', 'field', 'grass', 'shore', 'mud', 'graveyard', 'crops']));
    const tint = biome === 'desert' ? [1.15, 0.98, 0.78] : [1, 1, 1];
    scatter(rockGeo(41, 1, { sy: 0.62, detail: 1, sink: 0.25 }), rockMat(), stoneCells, Math.round(Math.min(900, stoneCells.length * 0.5) * k), (x, z, i, im) => {
      const s = 0.035 + rng() * rng() * 0.13;
      mtx.compose(pos.set(x, -s * 0.1, z), q.setFromEuler(eul.set(0, rng() * 6.28, 0)), sc.set(s * (0.8 + rng() * 0.5), s * (0.6 + rng() * 0.5), s));
      im.setMatrixAt(i, mtx); const b = 0.75 + rng() * 0.4; im.setColorAt(i, col.setRGB(tint[0] * b, tint[1] * b, tint[2] * b));
    });
    // Zweige und Laub (nur wo Bäume wachsen)
    if (biome === 'forest' || biome === 'farm') {
      const near = [];
      for (let y = 0; y < m.H; y++) for (let x = 0; x < m.W; x++) { const c = m.at(x, y); if (!free(c) || !NATURAL.has(c.floor)) continue; let t = false; for (let dy = -2; dy <= 2 && !t; dy++) for (let dx = -2; dx <= 2; dx++) if (TREE_TYPES.has(m.at(x + dx, y + dy)?.wall?.type)) { t = true; break; } if (t) near.push([x, y]); }
      const T = new Geo(); tube(T, [V(-0.28, 0.02, 0), V(-0.08, 0.035, 0.03), V(0.12, 0.025, -0.02), V(0.3, 0.03, 0.04)], [0.014, 0.012, 0.009, 0.004], 4); tube(T, [V(0.0, 0.03, 0), V(0.12, 0.04, 0.12)], [0.008, 0.003], 3);
      scatter(T.build(), barkMat('oak'), near, Math.round(Math.min(520, near.length * 0.6) * k), (x, z, i, im) => { const s = 0.6 + rng() * 0.9; mtx.compose(pos.set(x, 0, z), q.setFromEuler(eul.set(0, rng() * 6.28, 0)), sc.set(s, 1, s)); im.setMatrixAt(i, mtx); im.setColorAt(i, col.setScalar(0.6 + rng() * 0.35)); });
      // Falllaub: flache Blatt-Ausschnitte aus der Laubmasse
      const Lf = new Geo(), r = CELL(3);
      for (let j = 0; j < 4; j++) {
        const u0 = r[0] + (0.2 + 0.15 * (j % 2)) * (r[2] - r[0]), v0 = r[1] + (0.25 + 0.2 * (j >> 1)) * (r[3] - r[1]), du = (r[2] - r[0]) * 0.2, a = j * 1.7, cx = Math.cos(a) * 0.14 * (j ? 1 : 0), cz = Math.sin(a) * 0.14 * (j ? 1 : 0), b = Lf.count, s = 0.11;
        for (const [fx, fz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) Lf.vert(cx + fx * s, 0.012 + j * 0.002, cz + fz * s, 0, 1, 0, u0 + (fx * 0.5 + 0.5) * du, v0 + (fz * 0.5 + 0.5) * du, 1, 1, 1, 0, 0, 0);
        Lf.quad(b, b + 3, b + 2, b + 1);
      }
      scatter(Lf.build(), leafMat('broad'), near, Math.round(Math.min(1100, near.length * 1.4) * k), (x, z, i, im) => { const s = 0.7 + rng() * 0.8; mtx.compose(pos.set(x, 0, z), q.setFromEuler(eul.set(0, rng() * 6.28, 0)), sc.set(s, 1, s)); im.setMatrixAt(i, mtx); const t = rng(); im.setColorAt(i, t < 0.5 ? col.setRGB(1.5, 0.95, 0.4) : t < 0.8 ? col.setRGB(1.2, 0.7, 0.35) : col.setRGB(0.9, 1, 0.7)); });
    }
    // Pfützen auf Erde/Matsch
    if (biome !== 'desert' && biome !== 'arctic') {
      const wet = cellsOf(new Set(['mud', 'dirt'])).filter(([x, y]) => !this.map.at(x, y).reserved);
      const n = Math.round(Math.min(14, wet.length * 0.05) * (k > 0.5 ? 1 : 0.4));
      if (n > 0) {
        const G = new Geo(), c0 = G.vert(0, 0, 0, 0, 1, 0, 0.5, 0.5), ring = [];
        for (let i = 0; i < 14; i++) { const a = (i / 14) * 6.2832, rr = 0.75 + 0.3 * Math.sin(a * 2 + 1) + 0.18 * Math.sin(a * 5); ring.push(G.vert(Math.cos(a) * rr, 0, Math.sin(a) * rr * 0.8, 0, 1, 0, 0, 0)); }
        for (let i = 0; i < 14; i++) G.i.push(c0, ring[(i + 1) % 14], ring[i]);
        const g = G.build(); g.deleteAttribute('aVeg');
        const pm = patchFog(new THREE.MeshStandardMaterial({ color: 0x1c1a16, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.72, depthWrite: false, envMapIntensity: 1.6 }));
        const im = scatter(g, pm, wet, n, (x, z, i, im2) => { const s = 0.35 + rng() * 0.5; mtx.compose(pos.set(x, 0.014, z), q.setFromEuler(eul.set(0, rng() * 6.28, 0)), sc.set(s, 1, s)); im2.setMatrixAt(i, mtx); });
        if (im) im.renderOrder = 1;
      }
    }
  }
  // Außerhalb der Karte: Baumreihen (gleiche Bausätze, ab mittlerer Stufe/Impostor), Felsen, Hügel-Silhouette im Dunst
  buildRim() {
    const m = this.map, biome = this.biome, hw = (m.W * TILE) / 2, hh = (m.H * TILE) / 2;
    if (biome === 'hive') return;
    const rng = mulberry(m.W * 53 + m.H * 29 + 7);
    const MIX = { forest: [['pine', 40], ['tree', 28], ['birch', 16], ['oak', 10], ['deadtree', 3]], farm: [['tree', 5], ['oak', 3], ['birch', 2]], desert: [['deadtree', 3], ['palm', 2]], arctic: [['pine', 7], ['deadtree', 2]], urban: [['tree', 3], ['oak', 1]] }[biome] || [];
    const N = Math.round({ forest: 230, farm: 70, desert: 16, arctic: 70, urban: 36 }[biome] * this.L.rim) || 0;
    const lz = m.lz?.[0], tpx = lz ? this.cellPos(lz.x + 2, 0).x : 0;
    const where = () => {
      for (let t = 0; t < 30; t++) {
        const d = 2.5 + Math.pow(rng(), 1.6) * 46, side = Math.floor(rng() * 4), u = rng() * 2 - 1;
        const x = side < 2 ? u * (hw + d) : (side === 2 ? -1 : 1) * (hw + d), z = side < 2 ? (side === 0 ? -1 : 1) * (hh + d) : u * (hh + d);
        if (z > hh - 2 && Math.abs(x - tpx) < 15 && z < hh + 40) continue; // Landeplatz des Transporters frei
        return [x, z, d];
      }
      return null;
    };
    if (N && MIX.length) {
      const tot = MIX.reduce((s, e) => s + e[1], 0), plan = {};
      for (let i = 0; i < N; i++) {
        let r = rng() * tot, t = MIX[0][0]; for (const [k, w] of MIX) { r -= w; if (r <= 0) { t = k; break; } }
        const p = where(); if (!p) continue;
        (plan[t + '#' + Math.floor(rng() * Math.min(2, this.L.variants))] ||= []).push(p);
      }
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
      const FOL = biome === 'desert' ? ['#eae4b4', '#dcd6a4'] : biome === 'arctic' ? ['#dfe8e2', '#cfdcd6'] : ['#ffffff', '#e4f2c8', '#c8dcb0', '#f0e2a8'];
      this.rimPlan = {};
      for (const [key, list] of Object.entries(plan)) {
        this.rimPlan[key] = list.map(([x, z]) => { const s = 0.9 + rng() * 0.45; mtx.compose(pos.set(x, 0, z), q.setFromAxisAngle(Y, rng() * 6.28), sc.set(s, s * (0.9 + rng() * 0.25), s)); return [mtx.clone(), new THREE.Color(FOL[Math.floor(rng() * FOL.length)]).multiplyScalar(0.85 + rng() * 0.2)]; });
      }
    }
    // Felsen am Rand (Wüste/Arktis mehr)
    const rocks = Math.round({ desert: 46, arctic: 30, forest: 14, farm: 8, urban: 0 }[biome] * this.L.rim) || 0;
    if (rocks) {
      const im = new THREE.InstancedMesh(rockGeo(9, 1.12, { sx: 1, sy: 1.05, sz: 0.95 }), rockMat(), rocks);
      const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), eul = new THREE.Euler(), col = new THREE.Color();
      let n = 0;
      for (let i = 0; i < rocks; i++) { const p = where(); if (!p) continue; const s = 0.5 + rng() * rng() * 2.2; mtx.compose(pos.set(p[0], -0.1 * s, p[1]), q.setFromEuler(eul.set(0, rng() * 6.28, 0)), sc.set(s * (0.9 + rng() * 0.5), s * (0.6 + rng() * 0.5), s)); im.setMatrixAt(n, mtx); const b = 0.8 + rng() * 0.3; im.setColorAt(n++, biome === 'desert' ? col.setRGB(1.15 * b, 0.95 * b, 0.75 * b) : col.setScalar(b)); }
      im.count = n; im.castShadow = this.shadows; im.receiveShadow = true; im.frustumCulled = false;
      this.scene.add(im);
    }
    // Hügel-Silhouetten im Dunst (Szenen-Nebel blendet sie in die Horizontfarbe)
    const base = { forest: [0.1, 0.17, 0.08], farm: [0.2, 0.27, 0.11], desert: [0.6, 0.47, 0.3], arctic: [0.75, 0.8, 0.86], urban: [0.2, 0.23, 0.17] }[biome] || [0.2, 0.25, 0.12];
    const G = new Geo(), R0 = Math.max(hw, hh) + 95, seg = 72, rows = 5;
    for (let ring = 0; ring < 2; ring++) {
      const b = G.count, R = R0 + ring * 70, amp = (biome === 'desert' ? 13 : biome === 'urban' ? 9 : 17) * (1 + ring * 0.9);
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * 6.2832, h = amp * (0.25 + 0.75 * fbm(Math.cos(a) * 2.3 + ring * 7 + 3, Math.sin(a) * 2.3 + m.W * 0.1)) * (0.75 + 0.25 * Math.sin(a * 3 + ring));
        for (let r = 0; r <= rows; r++) {
          const t = r / rows, rr = R + (t - 0.5) * 80, y = h * Math.sin(Math.PI * Math.min(1, t * 1.02)) - 0.4, sl = (h * Math.PI * Math.cos(Math.PI * t)) / 80, nl = Math.hypot(sl, 1), sh = 0.7 + 0.3 * vnoise(i * 0.9, r * 1.3 + ring * 5);
          G.vert(Math.cos(a) * rr, y, Math.sin(a) * rr, (-Math.cos(a) * sl) / nl, 1 / nl, (-Math.sin(a) * sl) / nl, i / 4, t * 3, base[0] * sh, base[1] * sh, base[2] * sh, 0, 0, 1);
        }
      }
      for (let i = 0; i < seg; i++) for (let r = 0; r < rows; r++) { const q0 = b + i * (rows + 1) + r, q1 = q0 + rows + 1; G.quad(q0, q0 + 1, q1 + 1, q1); }
    }
    const hill = new THREE.Mesh(G.build(), plainMat('hill', { roughness: 1, envMapIntensity: 0.6 }));
    hill.receiveShadow = false; hill.castShadow = false; hill.frustumCulled = false; hill.userData.veg = true;
    this.scene.add(hill);
  }

  // ---------- Brandspuren / Niederdrücken ----------
  burn(x, y, r) {
    const R = (r + 0.45) * 2, cx = (x + 0.5) * 2, cy = (y + 0.5) * 2, P = this.press;
    for (let py = Math.max(0, Math.floor(cy - R - 1)); py <= Math.min(this.PH - 1, Math.ceil(cy + R + 1)); py++) for (let px = Math.max(0, Math.floor(cx - R - 1)); px <= Math.min(this.PW - 1, Math.ceil(cx + R + 1)); px++) {
      const d = Math.hypot(px + 0.5 - cx, py + 0.5 - cy), v = Math.round(255 * Math.min(1, Math.max(0, (R + 0.6 - d) / 1.2))), i = (py * this.PW + px) * 2 + 1;
      if (v > P[i]) { P[i] = v; this._pressDirty = true; }
    }
  }
  updatePress(dt) {
    const tac = this.tac, P = this.press, PW = this.PW, PH = this.PH, hw = this.map.W, hh = this.map.H;
    // Erholung: niedergedrückte Halme richten sich langsam wieder auf
    this._decay = (this._decay || 0) + dt * 14;
    if (this._decay >= 1 && this._pressLive.size) {
      const dec = Math.floor(this._decay); this._decay -= dec;
      for (const i of this._pressLive) { const v = P[i] - dec; if (v <= 0) { P[i] = 0; this._pressLive.delete(i); } else P[i] = v; }
      this._pressDirty = true;
    } else if (this._decay >= 1) this._decay = 0;
    for (const u of tac.units) {
      if ((!u.alive && !u.ko) || u.evac || !u.obj || u.obj.userData.hover) continue;
      const fx = (u.obj.position.x / TILE + hw / 2) * 2, fy = (u.obj.position.z / TILE + hh / 2) * 2, big = u.big ? 1.6 : 1;
      for (let py = Math.floor(fy - 1.2 * big); py <= Math.ceil(fy + 0.2 * big); py++) for (let px = Math.floor(fx - 1.2 * big); px <= Math.ceil(fx + 0.2 * big); px++) {
        if (px < 0 || py < 0 || px >= PW || py >= PH) continue;
        const d = Math.hypot(px + 0.5 - fx, py + 0.5 - fy), v = Math.round(255 * Math.min(1, Math.max(0, 1.25 - d / (0.75 * big)))), i = (py * PW + px) * 2;
        if (v > P[i]) { P[i] = v; this._pressLive.add(i); this._pressDirty = true; }
      }
    }
    // brennende Felder: Gras verbrennt
    if (tac.fireCount && tac.fireCells && (this._fireT = (this._fireT || 0) + dt) > 0.4) {
      this._fireT = 0;
      for (let i = 0; i < tac.fireCells.length; i++) if (tac.fireCells[i]) this.burn(i % hw, (i / hw) | 0, 0.15);
    }
    if (this._pressDirty) { this._pressDirty = false; this.pressTex.needsUpdate = true; }
  }

  // ---------- je Bild ----------
  update(dt) {
    const tac = this.tac, eng = this.engine, cam = tac.camera.position;
    // Wind ruht, sobald die Engine in den Leerlauf geht (Standbild konvergiert, kein Dauer-Rendern)
    if (eng.powerState === 'full' || eng.powerState == null) this.time += dt;
    vegUniforms.vegTime.value = this.time;
    vegUniforms.vegFrame.value = (vegUniforms.vegFrame.value + 1) % 64;
    this.updatePress(dt);
    // Gras: je Abschnitt nur so viele Büschel zeichnen, wie in der Entfernung stehen bleiben
    const T = vegUniforms.vegThin.value;
    for (const c of this.chunks) {
      const d = Math.max(0, Math.hypot(cam.x - c.c.x, cam.y - c.c.y, cam.z - c.c.z) - c.r);
      const f = Math.min(1, Math.max(0, (d - T.x) / (T.y - T.x))), keep = 1 + (T.z - 1) * (f * f * (3 - 2 * f));
      c.im.count = Math.min(c.n, Math.ceil(c.n * Math.min(1, keep + 0.02)));
    }
    // Sichtbare Einheiten und Cursor: Kronen über ihnen ausblenden
    const rv = this.reveal; rv.length = 0;
    for (const u of tac.units) {
      if (!u.obj || u.evac || (!u.alive && !u.ko)) continue;
      if (u.team !== 'player' && !(u.team === 'alien' ? tac.isVisibleAlien(u) : tac.vis[u.y * tac.W + u.x])) continue;
      rv.push(u.obj.position.x, 1.0, u.obj.position.z);
    }
    if (tac.phase === 'player' && tac.cursor && tac.inb?.(tac.cursor.x, tac.cursor.y)) { const p = this.cellPos(tac.cursor.x, tac.cursor.y); rv.push(p.x, 0.4, p.z); }
    if (this.fadeOff) rv.length = 0; // nur für Vergleichsbilder/Tests
    if (this.rimPlan) { for (const k of Object.keys(this.rimPlan)) this.makeSet(k, 0, this.shadows); this.rimPlan = null; }
    // Impostor-Texturen backen, sobald die Laubtexturen geladen sind (je Bild höchstens einer)
    let baked = false, live = false;
    if (this._epoch !== _texEpoch) { this._epoch = _texEpoch; live = true; } // Textur nachgeladen → Standbild erneuern
    for (const s of this.sets) {
      const kit = s.kit;
      if (kit.imp == null && gpuPath()) kit.imp = false; // WebGPU: keine Impostoren (Billboard nur als GLSL) → ferne Bäume bleiben LOD 1
      if (!baked && !kit.imp && _pending === 0 && eng.renderer && kit.imp !== false) {
        try { bakeImpostor(kit, eng.renderer); } catch (e) { console.warn('AEGIS: Impostor fehlgeschlagen', e); kit.imp = false; }
        baked = true;
      }
      s.update(cam, dt, rv);
      if (s.fading) live = true;
    }
    if (baked || live) { if (baked || this._epoch === _texEpoch && !this.sets.some((s) => s.fading)) eng.resetHistory?.(); eng.invalidate?.(); }
  }
  stats() {
    const lod = [0, 0, 0]; for (const s of this.sets) { const c = s.counts(); lod[0] += c[0]; lod[1] += c[1]; lod[2] += c[2]; }
    let drawn = 0; for (const c of this.chunks) drawn += c.im.count;
    return { level: this.level, grass: this.grassCount || 0, grassDrawn: drawn, chunks: this.chunks.length, trees: lod, sets: this.sets.length, fading: this.sets.filter((s) => s.fade.some((f) => f > 0.5)).length };
  }
  dispose() {
    this.pressTex.dispose();
    if (vegUniforms.vegPress.value === this.pressTex) vegUniforms.vegPress.value = null;
  }
}

// ======================= Viewer =======================
// Einträge für die Kategorie „Vegetation“: [{ id, label, sub, build() → THREE.Group }]
export function vegViewerEntries() {
  const out = [], names = { tree: 'Laubbaum', oak: 'Eiche', birch: 'Birke', pine: 'Kiefer', palm: 'Palme', deadtree: 'Abgestorbener Baum' };
  const group = (parts) => { const g = new THREE.Group(); for (const p of parts) { const m = new THREE.Mesh(p.geo, p.mat); m.castShadow = p.shadow !== false; m.receiveShadow = true; if (p.mat.userData.depth) m.customDepthMaterial = p.mat.userData.depth; g.add(m); } return g; };
  for (const [t, label] of Object.entries(names)) for (let v = 0; v < 4; v++) for (const lod of [0, 1]) out.push({ id: `veg:${t}#${v}:lod${lod}`, label: `${label} ${v + 1} · ${lod ? 'mittel' : 'nah'}`, sub: `vegKit('${t}', ${v}).lods[${lod}]`, grp: label, build: () => group(vegKit(t, v).lods[lod]) });
  const D = vegPropDefs();
  for (const [k, label] of [['bush', 'Busch'], ['hedge', 'Hecke'], ['tallhedge', 'Hohe Hecke'], ['rock', 'Fels'], ['bigrock', 'Großer Fels'], ['rockpile', 'Geröllhaufen'], ['deco:bush', 'Kleiner Busch'], ['deco:drybush', 'Dürrer Busch'], ['deco:fern', 'Farn'], ['deco:cactus', 'Kaktus'], ['deco:pebbles', 'Kiesel']]) out.push({ id: 'veg:' + k, label, sub: `vegPropDefs()['${k}']`, grp: 'Büsche, Hecken, Felsen', build: () => group(D[k]()) });
  out.push({ id: 'veg:grass', label: 'Grasfläche (4 × 4 m)', sub: 'Büschel, instanziert', grp: 'Gras', build: () => {
    const rng = mulberry(5), n = 900, geo = tuftGeo(5, 11), im = new THREE.InstancedMesh(geo, grassMat(), n), rnd = new Float32Array(n);
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), col = new THREE.Color();
    for (let i = 0; i < n; i++) { const x = rng() * 4 - 2, z = rng() * 4 - 2, nn = fbm(x * 0.5, z * 0.5); mtx.compose(pos.set(x, 0, z), q.setFromAxisAngle(Y, rng() * 6.28), sc.set(1, 0.3 + rng() * 0.25, 1)); im.setMatrixAt(i, mtx); im.setColorAt(i, col.setHSL(0.235 - (nn - 0.5) * 0.07, 0.46, 0.26 + nn * 0.1, THREE.SRGBColorSpace)); rnd[i] = 0; }
    geo.setAttribute('aRnd', new THREE.InstancedBufferAttribute(rnd, 1));
    if (!vegUniforms.vegPress.value) vegUniforms.vegPress.value = whiteTex();
    const g = new THREE.Group(); g.add(im); im.receiveShadow = true;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 4.4).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x3c4a22, roughness: 1 })); ground.receiveShadow = true; g.add(ground);
    return g;
  } });
  return out;
}
// Viewer/Vorschau: Wind weiterlaufen lassen
export function vegTick(dt) { vegUniforms.vegTime.value += dt; vegUniforms.vegFrame.value = (vegUniforms.vegFrame.value + 1) % 64; if (!vegUniforms.vegPress.value) vegUniforms.vegPress.value = whiteTex(); }
