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
  positionViewDirection, transformedNormalView, abs, dot, pow, varying, diffuseColor, materialMetalness, max, normalize,
  transformDirection, cameraViewMatrix, instancedDynamicBufferAttribute, modelViewMatrix, materialReference, sin, cos, ivec2,
} from 'three/tsl';

const WHITE = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE.needsUpdate = true;

// Programm-Schlüssel: Materialien mit gleichem Schlüssel teilen sich den übersetzten Knotengraphen. Erweiterungen
// hängen ihr Kürzel an; Graphen mit materialeigenen Uniform-Knoten brauchen zusätzlich einen eindeutigen Anteil.
function addKey(mat, part) {
  // part: Zeichenkette oder Funktion (material) → Zeichenkette (für Zustände, die sich später ändern, z. B. defines)
  if (!Object.prototype.hasOwnProperty.call(mat, '__gpuKeys')) Object.defineProperty(mat, '__gpuKeys', { value: [], enumerable: false });
  mat.__gpuKeys.push(part);
  mat.customProgramCacheKey = function () { return 'gpu' + this.type + this.__gpuKeys.map((p) => (typeof p === 'function' ? p(this) : p)).join('|'); };
}
// setup-Methode des späteren Node-Materials umhüllen (wird als eigene Eigenschaft mitkopiert)
function wrapSetup(mat, name, fn) {
  const prev = Object.prototype.hasOwnProperty.call(mat, name) ? mat[name] : null;
  mat[name] = function (builder) {
    const base = prev ? prev.call(this, builder) : Object.getPrototypeOf(this)[name].call(this, builder);
    return fn.call(this, base, builder);
  };
}

// Wie wrapSetup, aber fn läuft VOR der Basismethode (z. B. um this.roughnessNode für sie zu setzen)
function wrapSetupPre(mat, name, fn) {
  const prev = Object.prototype.hasOwnProperty.call(mat, name) ? mat[name] : null;
  mat[name] = function (builder) {
    fn.call(this, builder);
    return prev ? prev.call(this, builder) : Object.getPrototypeOf(this)[name].call(this, builder);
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
  // wie GLSL: nach der Beleuchtung (und nach späteren Licht-Erweiterungen wie der Wasserspiegelung), vor dem Szenennebel
  const prev = Object.prototype.hasOwnProperty.call(mat, 'setupOutput') ? mat.setupOutput : null;
  mat.setupOutput = function (builder, outputNode) {
    const dimmed = vec4(outputNode.rgb.mul(F.factor), outputNode.a);
    return prev ? prev.call(this, builder, dimmed) : Object.getPrototypeOf(this).setupOutput.call(this, builder, dimmed);
  };
  addKey(mat, 'fog');
  return mat;
}

// ---------------------------------------------------------------------------------------------
// Atlas-Fassaden (models.js atlasify): Kachel je Instanz über das Attribut aTile, Atlas mit 4×2 Kacheln
// ---------------------------------------------------------------------------------------------
export function atlasify(mat) {
  const tuv = uv().mul(vec2(0.25, 0.5)).add(attribute('aTile', 'vec2'));
  const ctx = { getUV: () => tuv };
  mat.colorNode = materialColor.context(ctx);
  if (mat.roughnessMap) mat.roughnessNode = materialRoughness.context(ctx);
  if (mat.bumpMap) mat.normalNode = bumpMap(texture(mat.bumpMap, tuv).r, reference('bumpScale', 'float', mat));
  addKey(mat, 'atlas' + mat.uuid); // die Reliefkarte steckt fest im Graphen → kein gemeinsamer Zustand mit anderen Atlas-Materialien
  return mat;
}

// ---------------------------------------------------------------------------------------------
// Wasserfläche (models.js makeWater): zwei gegenläufig wandernde Normalmap-Lagen, Ufer-Ausblendung + Schaumrand
// über die Maske, Himmelsspiegelung nach Fresnel. mat ist bereits per patchFog erweitert.
// ---------------------------------------------------------------------------------------------
export function water(mat, { time, mask, sky, fogUniforms }) {
  const F = fogNodes(fogUniforms);
  const t = reference('value', 'float', time), wSky = reference('value', 'color', sky);
  const nm = mat.normalMap;
  const buv = uv().mul(uniform(nm.repeat)).add(uniform(nm.offset));
  const a = texture(nm, buv.add(vec2(t.mul(0.021), t.mul(0.013)))).xyz;
  const b = texture(nm, buv.mul(1.63).add(vec2(t.mul(-0.017), t.mul(0.024)))).xyz;
  mat.normalNode = normalMap(a.add(b).mul(0.5), reference('normalScale', 'vec2', mat)); // (a + b − 1) wie im GLSL-Patch
  wrapSetup(mat, 'setupDiffuseColor', function () {
    const wm = texture(mask, F.fuv).r.toVar();
    const foam = smoothstep(0.34, 0.5, wm).mul(float(1.0).sub(smoothstep(0.5, 0.72, wm)));
    diffuseColor.assign(vec4(mix(diffuseColor.rgb, vec3(0.62, 0.68, 0.66), foam.mul(0.45)), diffuseColor.a.mul(smoothstep(0.3, 0.55, wm))));
  });
  wrapSetup(mat, 'setupLighting', function (outgoing) {
    const fr = pow(float(1.0).sub(clamp(abs(dot(positionViewDirection, transformedNormalView)), 0.0, 1.0)), 3.0).toVar();
    diffuseColor.a.assign(clamp(diffuseColor.a.mul(fr.mul(0.5).add(1.0)), 0.0, 1.0));
    return mix(outgoing, wSky.mul(0.85), clamp(fr.mul(0.7).add(0.1), 0.0, 0.6));
  });
  addKey(mat, 'water' + mat.uuid);
  return mat;
}

// ---------------------------------------------------------------------------------------------
// Schadensbild der Flugmodelle (craftmodels.js damagePatch): Brandflecken, Kerne, Einschusslöcher, Glut
// Rückgabe: Uniform-Objekt { value } für die Live-Steuerung (aircombat.js hookDamage)
// ---------------------------------------------------------------------------------------------
const dmgH = (p0) => { const p = fract(p0.mul(0.3183099).add(0.1)).mul(17.0).toVar(); return fract(p.x.mul(p.y).mul(p.z).mul(p.x.add(p.y).add(p.z))); };
const dmgN = (x) => {
  const i = floor(x).toVar(), f0 = fract(x).toVar();
  const f = f0.mul(f0).mul(vec3(3.0).sub(f0.mul(2.0))).toVar();
  const h = (dx, dy, dz) => dmgH(i.add(vec3(dx, dy, dz)));
  return mix(mix(mix(h(0, 0, 0), h(1, 0, 0), f.x), mix(h(0, 1, 0), h(1, 1, 0), f.x), f.y), mix(mix(h(0, 0, 1), h(1, 0, 1), f.x), mix(h(0, 1, 1), h(1, 1, 1), f.x), f.y), f.z);
};
const dmgF = (p) => dmgN(p).mul(0.55).add(dmgN(p.mul(2.3).add(7.1)).mul(0.28)).add(dmgN(p.mul(5.1).add(3.3)).mul(0.17));
export function damage(mat, dmg, seed) {
  const u = { value: dmg };
  Object.defineProperty(mat, '__dmgUniform', { value: u, enumerable: false, configurable: true });
  const uDmg = reference('value', 'float', u), uSeed = (seed % 97) * 1.37;
  let V = null; // je Übersetzung: Zwischenwerte aus setupDiffuseColor für Rauheit/Metall/Glut
  wrapSetup(mat, 'setupDiffuseColor', function () {
    const P = varying(positionLocal);
    const dmgV = dmgF(P.mul(0.85).add(uSeed)).toVar();
    const dmgT = float(1.0).sub(uDmg.mul(0.62)).toVar();
    const burn = smoothstep(dmgT.sub(0.02), dmgT.add(0.1), dmgV).toVar();
    const core = smoothstep(dmgT.add(0.08), dmgT.add(0.14), dmgV).toVar();
    const hole = step(float(0.985).sub(uDmg.mul(0.03)), dmgN(P.mul(9.0).add(uSeed))).mul(step(0.3, uDmg)).toVar();
    const rgb = mix(mix(diffuseColor.rgb, vec3(0.05, 0.045, 0.04), burn.mul(0.85)), vec3(0.012), max(core, hole));
    diffuseColor.assign(vec4(rgb, diffuseColor.a));
    V = { burn, core };
  });
  wrapSetupPre(mat, 'setupVariants', function () {
    if (!V) return;
    this.roughnessNode = mix(materialRoughness, float(0.95), V.burn);
    this.metalnessNode = mix(materialMetalness, float(0.15), V.burn);
  });
  wrapSetup(mat, 'setupLighting', function (outgoing) {
    if (!V) return outgoing;
    return outgoing.add(vec3(1.0, 0.3, 0.05).mul(smoothstep(0.75, 1.0, V.burn.sub(V.core))).mul(step(0.55, uDmg)).mul(0.18));
  });
  addKey(mat, 'dmg' + mat.uuid);
  return u;
}

// ---------------------------------------------------------------------------------------------
// PBR-Boden (tactical.js groundPBRMaterial): 8 Schichten aus zwei Textur-Arrays, Gewichte je Feld aus zwei
// RGBA-Karten, Höhen-Blend über die Albedo-Helligkeit. Solange die Texturen fehlen (kein Define GROUND_PBR),
// bleibt das Material unverändert – tactical.js setzt später defines + needsUpdate, dann wird neu übersetzt.
// ---------------------------------------------------------------------------------------------
export function groundPBR(mat, uni) {
  let G = null;
  const active = (m) => m.defines?.GROUND_PBR !== undefined && uni.gAlb.value && uni.gNrm.value && uni.gW0.value && uni.gW1.value;
  wrapSetup(mat, 'setupDiffuseColor', function () {
    G = null;
    if (!active(this)) return;
    const W = positionWorld.xz;
    const size = reference('value', 'vec2', uni.gMapSize), strength = reference('value', 'float', uni.gStrength);
    const cuv = W.div(size).add(0.5);
    const w0 = texture(uni.gW0.value, cuv).toVar(), w1 = texture(uni.gW1.value, cuv).toVar();
    const ws = [null, w0.r, w0.g, w0.b, w0.a, w1.r, w1.g, w1.b, w1.a];
    const acc = vec3(0.0).toVar(), nacc = vec3(0.0).toVar(), racc = float(0.0).toVar(), wsum = float(0.0).toVar(), wtot = float(0.0).toVar();
    const base = vec2(W.x, W.y.negate());
    for (let l = 1; l < 9; l++) {
      const w = ws[l];
      wtot.addAssign(w);
      const tuv = base.div(uni.gScale.value[l]);
      // Abtasten außerhalb der Verzweigung (Ableitungen), Gewicht unter 0.02 trägt nichts bei
      const a = texture(uni.gAlb.value, tuv).depth(l).toVar();
      const n = texture(uni.gNrm.value, tuv).depth(l).xyz.mul(2.0).sub(1.0).toVar();
      const h = dot(a.rgb, vec3(0.3, 0.5, 0.2)).add(0.35);
      const hw = w.mul(w).mul(w).mul(h).mul(h).mul(step(0.02, w)).toVar();
      const mean = uni.gMean.value[l];
      acc.addAssign(a.rgb.div(max(vec3(mean.x ?? mean[0], mean.y ?? mean[1], mean.z ?? mean[2]), vec3(0.015))).mul(hw));
      racc.addAssign(a.a.mul(hw)); nacc.addAssign(n.mul(hw)); wsum.addAssign(hw);
    }
    const ok = step(1e-4, wsum);
    const use = clamp(wtot, 0.0, 1.0).mul(ok).toVar();
    const inv = float(1.0).div(max(wsum, 1e-4));
    const det = clamp(acc.mul(inv), 0.0, 3.0);
    diffuseColor.assign(vec4(diffuseColor.rgb.mul(mix(vec3(1.0), det, strength.mul(use))), diffuseColor.a));
    G = { use, rough: mix(float(1.0), racc.mul(inv), ok).toVar(), nt: normalize(mix(vec3(0.0, 0.0, 1.0), nacc.mul(inv), ok)).toVar() };
  });
  wrapSetupPre(mat, 'setupVariants', function () {
    if (G) this.roughnessNode = mix(materialRoughness, clamp(G.rough, 0.04, 1.0), G.use);
  });
  wrapSetup(mat, 'setupNormal', function (normal) {
    if (!G) return normal;
    const gT = transformDirection(vec3(1.0, 0.0, 0.0), cameraViewMatrix), gB = transformDirection(vec3(0.0, 0.0, -1.0), cameraViewMatrix), gN = transformDirection(vec3(0.0, 1.0, 0.0), cameraViewMatrix);
    const dn = gT.mul(G.nt.x).add(gB.mul(G.nt.y)).add(gN.mul(G.nt.z));
    return normalize(vec3(normal).add(dn.sub(gN).mul(G.use)));
  });
  addKey(mat, (m) => 'ground' + m.uuid + (active(m) ? '1' : '0'));
  return mat;
}

// ---------------------------------------------------------------------------------------------
// Partikel (aircombat.js Particles): WebGPU kennt keine Punktgröße (gl_PointSize) → instanzierte Sprites.
// arrays: { pos (×3), col (×3), size (×1), alpha (×1) } – dieselben Float32Arrays, die Particles.update() füllt.
// Größe in Welt-Einheiten = aSize (entspricht gl_PointSize = aSize · H / (2·tan(fov/2)) / Abstand).
// ---------------------------------------------------------------------------------------------
export function particleSprites(tex, additive, arrays) {
  const buf = (arr, n) => { const b = new THREE.InstancedInterleavedBuffer(arr, n, 1); b.setUsage(THREE.DynamicDrawUsage); return b; };
  const bPos = buf(arrays.pos, 3), bCol = buf(arrays.col, 3), bSize = buf(arrays.size, 1), bAlpha = buf(arrays.alpha, 1);
  const aPos = instancedDynamicBufferAttribute(bPos, 'vec3', 3, 0), aCol = instancedDynamicBufferAttribute(bCol, 'vec3', 3, 0);
  const aSize = instancedDynamicBufferAttribute(bSize, 'float', 1, 0), aAlpha = instancedDynamicBufferAttribute(bAlpha, 'float', 1, 0);
  const mat = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
  mat.fog = false;
  mat.positionNode = aPos;
  mat.scaleNode = aSize;
  const dist = varying(modelViewMatrix.mul(vec4(aPos, 1.0)).z.negate());
  const vA = aAlpha.mul(float(1.0).sub(smoothstep(700.0, 2200.0, dist))).mul(smoothstep(1.5, 9.0, dist));
  const t = texture(tex, uv());
  mat.colorNode = vec4(varying(aCol).mul(t.rgb), 1.0);
  mat.opacityNode = t.a.mul(varying(vA));
  mat.alphaTest = 0.004;
  mat.uniforms = { map: { value: tex }, uScale: { value: 400 } }; // Felder, die aircombat.js beschreibt (hier ohne Wirkung)
  const object = new THREE.Sprite(mat);
  object.count = 0;
  return { object, mat, sync(n) { object.count = n; object.visible = n > 0; bPos.needsUpdate = bCol.needsUpdate = bSize.needsUpdate = bAlpha.needsUpdate = true; } };
}

// ---------------------------------------------------------------------------------------------
// Figuren-Materialien (characters.js patchMaterial): Stoff mit Tarnmuster (triplanar im Ruhe-Raum) und MOLLE-
// Gurtband, Haut mit geglättetem Albedo. Die Werte liegen als Eigenschaften am Material (aegis…) und werden über
// Material-Referenzknoten gelesen – alle Materialien einer Art teilen sich deshalb EINE übersetzte Pipeline.
// Rückfall (dokumentiert): Subsurface-Wrap-Lighting und Porendetail der Haut sowie die anisotropen Haar-Glanzlichter
// greifen in three-interne GLSL-Lichtbausteine ein – unter WebGPU rendert das unveränderte MeshPhysicalMaterial
// (Sheen, Spiegelstärke, Normal-/Rauheitskarte bleiben).
// ---------------------------------------------------------------------------------------------
export function character(mat, { key, defines = {}, uniforms = {} }) {
  mat.defines = Object.assign(mat.defines || {}, defines);
  mat.userData.aegisUniforms = uniforms;
  const camo = defines.USE_CAMO !== undefined, molle = defines.USE_MOLLE !== undefined, skin = defines.SKIN_SSS !== undefined;
  if (camo || molle) {
    if (camo) {
      mat.aegisCamo = uniforms.uCamo.value; mat.aegisCamoScale = uniforms.uCamoScale.value;
      mat.aegisC0 = uniforms.uC0.value; mat.aegisC1 = uniforms.uC1.value; mat.aegisC2 = uniforms.uC2.value; mat.aegisC3 = uniforms.uC3.value;
    }
    wrapSetup(mat, 'setupDiffuseColor', function () {
      const rest = varying(attribute('aRest', 'vec3'));
      let f = vec3(1.0);
      if (camo) {
        const w0 = pow(abs(normalize(varying(attribute('aRestN', 'vec3')).add(1e-4))), vec3(4.0)).toVar();
        const w = w0.div(w0.x.add(w0.y).add(w0.z)).toVar();
        const sc = materialReference('aegisCamoScale', 'float');
        const tap = (p) => materialReference('aegisCamo', 'texture').context({ getUV: () => p.mul(sc) });
        const mk = tap(rest.zy).mul(w.x).add(tap(rest.xz).mul(w.y)).add(tap(rest.xy).mul(w.z)).toVar();
        const C = (n) => materialReference(n, 'color');
        f = f.mul(mix(mix(mix(C('aegisC0'), C('aegisC1'), mk.r), C('aegisC2'), mk.g), C('aegisC3'), mk.b));
      }
      if (molle) {
        const r = fract(rest.y.div(0.05).add(0.3)).toVar();
        const band = smoothstep(0.03, 0.09, r).mul(float(1.0).sub(smoothstep(0.52, 0.58, r))).toVar();
        const tack = smoothstep(0.86, 0.9, fract(rest.x.div(0.038).add(0.5)));
        f = f.mul(mix(float(0.62), float(1.0), band).mul(float(1.0).sub(tack.mul(band).mul(0.22))));
      }
      diffuseColor.assign(vec4(diffuseColor.rgb.mul(f), diffuseColor.a));
    });
  }
  if (skin && mat.map) {
    mat.aegisSkinSmooth = uniforms.uSkinSmooth.value;
    wrapSetup(mat, 'setupDiffuseColor', function () {
      // klare Haut: Albedo mit unscharfer Mip-Stufe mischen (entfernt Flecken, Farbverlauf bleibt)
      // (GLSL: LOD-Versatz +3.5; hier feste Mip-Stufe 3.5 – der Referenzknoten bleibt für alle Hautmaterialien derselbe)
      const blur = materialReference('map', 'texture').context({ getTextureLevel: () => float(3.5) });
      diffuseColor.assign(vec4(mix(diffuseColor.rgb, blur.rgb.mul(materialReference('color', 'color')), materialReference('aegisSkinSmooth', 'float')), diffuseColor.a));
    });
  }
  addKey(mat, 'char:' + key);
  return mat;
}

// ---------------------------------------------------------------------------------------------
// PCSS-Kontaktschatten (engine.js PCSS_GLSL) als Schattenfilter-Knoten: Blocker-Suche (ganzzahliges Laden der
// Tiefe) → Halbschattenbreite aus der Tiefendifferenz → Poisson-PCF über den Vergleichs-Sampler.
// Zuweisung: light.shadow.filterNode = pcssShadowFilter (Engine.applyShadowParams), Schattentyp PCFShadowMap.
// ---------------------------------------------------------------------------------------------
const PCSS_BLOCKER = 12, PCSS_PCF = 20, PCSS_SEARCH = 10.0, PCSS_SOFTNESS = 500.0;
const disk = (n, phase = 0) => Array.from({ length: n }, (_, i) => { const r = Math.sqrt((i + 0.5) / n), a = phase + i * 2.39996323; return [Math.cos(a) * r, Math.sin(a) * r]; });
export const pcssShadowFilter = Fn(({ depthTexture, shadowCoord, shadow }) => {
  const mapSize = reference('mapSize', 'vec2', shadow), radius = reference('radius', 'float', shadow);
  const texel = vec2(1.0).div(mapSize).toVar();
  const a0 = fract(sin(dot(shadowCoord.xy, vec2(12.9898, 78.233))).mul(43758.5453)).mul(Math.PI * 2).toVar();
  const c = cos(a0).toVar(), sn = sin(a0).toVar();
  const rot = ([x, y]) => vec2(c.mul(x).sub(sn.mul(y)), sn.mul(x).add(c.mul(y)));
  const blk = float(0.0).toVar(), nb = float(0.0).toVar();
  for (const o of disk(PCSS_BLOCKER)) {
    const uvb = shadowCoord.xy.add(rot(o).mul(texel).mul(PCSS_SEARCH));
    const d = texture(depthTexture, ivec2(clamp(floor(uvb.mul(mapSize)), vec2(0.0), mapSize.sub(1.0)))).setSampler(false).setUpdateMatrix(false).x.toVar();
    const hit = step(d, shadowCoord.z.sub(1e-7));
    blk.addAssign(d.mul(hit)); nb.addAssign(hit);
  }
  const pen = clamp(shadowCoord.z.sub(blk.div(max(nb, 1.0))).mul(PCSS_SOFTNESS).mul(max(radius, 0.05)), 1.0, PCSS_SEARCH).toVar();
  const sum = float(0.0).toVar();
  for (const o of disk(PCSS_PCF, 1.3)) sum.addAssign(texture(depthTexture, shadowCoord.xy.add(rot(o).mul(texel).mul(pen))).compare(shadowCoord.z));
  return select(nb.lessThan(0.5), float(1.0), sum.div(PCSS_PCF));
});
