// TSL-Gegenstücke der eigenen GLSL-ShaderMaterials (F4). Jeder Eintrag wird über eine eindeutige Teilzeichenkette
// des GLSL-Quelltexts erkannt (siehe ShaderMaterial in three-gpu.js); die Szenenmodule bleiben unverändert und
// schreiben weiter in dieselben uniforms-Objekte (hier per Referenzknoten gelesen).
//
//   tactical-sky      js/tactical.js    Himmelsverlauf + Sterne (Nacht/Hive, „Figuren: einfach“)
//   menu-planet       js/main.js        Planet im Hauptmenü
//   geo-planet        js/geoscape.js    Planet der Weltkarte (Höhenkarte, Biome, Meeresglanz, Stadtlichter)
//   geo-clouds        js/geoscape.js    Wolkenschicht
//   geo-atmosphere    js/geoscape.js    Atmosphären-Randschein
//   air-sky           js/aircombat.js   Himmel des Abfangkampfs (an der fernen Ebene)
//   air-ground        js/aircombat.js   Ozean bzw. Land
//   air-clouds        js/aircombat.js   Wolkenschichten
// Ohne Gegenstück (Rückfall, siehe orchestrator/fable/F4.md): keine – Partikel (gl_PointSize) baut aircombat.js im
// WebGPU-Pfad als instanzierte Sprites; die Karten-Backshader der Weltkarte laufen im GLSL-Hilfskontext (glbake.js).
import * as THREE from 'three';
import {
  registerShaderPort, texture, reference, positionLocal, positionWorld, positionViewDirection, normalView, normalLocal,
  modelWorldMatrix, modelViewMatrix, cameraProjectionMatrix, cameraPosition, varying, vec2, vec3, vec4, float, Fn,
  normalize, cross, dot, mix, max, min, pow, clamp, smoothstep, step, floor, fract, sin, cos, exp, abs, asin, atan2, length,
} from 'three';

const ref = (u, type) => reference('value', type, u);
// smoothstep mit fallender Kante (GLSL erlaubt e0 > e1 praktisch, WGSL nicht definiert)
const sstep = (a, b, x) => (a <= b ? smoothstep(a, b, x) : float(1.0).sub(smoothstep(b, a, x)));
const TAU = Math.PI * 2;
const dirUv = (d, off = 0) => vec2(atan2(d.z.negate(), d.x).div(TAU).add(0.5).add(off), asin(clamp(d.y, -1.0, 1.0)).div(Math.PI).add(0.5));
const worldNormal = () => varying(normalize(modelWorldMatrix.mul(vec4(normalLocal, 0.0)).xyz));

// ---------- Bodenkampf: Himmel ----------
registerShaderPort('tactical-sky', 'step(0.997, h(q))', (mat, u) => {
  const top = ref(u.top, 'color'), hor = ref(u.hor, 'color'), night = ref(u.night, 'float');
  const vP = varying(normalize(positionLocal));
  const t = smoothstep(-0.05, 0.6, vP.y);
  const hsh = fract(sin(dot(floor(vP.mul(300.0)), vec3(12.9898, 78.233, 45.164))).mul(43758.5453));
  mat.colorNode = mix(hor, top, t).add(step(0.997, hsh).mul(t).mul(step(0.5, night)));
});

// ---------- Hauptmenü: Planet ----------
registerShaderPort('menu-planet', 'floor(vN * 220.0)', (mat) => {
  mat.colorNode = Fn(() => {
    const vN = normalView, V = positionViewDirection;
    const rim = pow(float(1.0).sub(max(dot(vN, V), 0.0)), 4.0);
    const d = max(dot(vN, normalize(vec3(0.6, 0.5, 0.3))), 0.0).toVar();
    const c = vec3(0.01, 0.025, 0.05).mul(d.add(0.3)).add(vec3(0.2, 0.5, 1.0).mul(rim).mul(0.9)).toVar();
    const city = step(0.995, fract(sin(dot(floor(vN.mul(220.0)), vec3(12.9, 78.2, 37.7))).mul(43758.5))).mul(d.oneMinus());
    return c.add(vec3(1.0, 0.6, 0.3).mul(city).mul(1.5));
  })();
});

// ---------- Weltkarte: Planet ----------
registerShaderPort('geo-planet', 'vec4 sampleM(vec3 d)', (mat, u) => {
  const hMap = texture(u.hMap.value);
  const sunDir = ref(u.sunDir, 'vec3'), camPos = ref(u.camPos, 'vec3'), time = ref(u.time, 'float');
  const sampleM = (d) => hMap.uv(dirUv(d));
  const hgt = (s) => s.r.add(s.g.div(255.0)).mul(2.0).sub(1.0);
  mat.colorNode = Fn(() => {
    const d = normalize(positionLocal).toVar();
    const m = sampleM(d).toVar();
    const h = hgt(m).toVar();
    const lat = asin(clamp(d.y, -1.0, 1.0)).toVar();
    const east = normalize(cross(vec3(0.0, 1.0, 0.0), d).add(vec3(1e-5))).toVar();
    const north = cross(d, east).toVar();
    const e = 0.0025;
    const hx = hgt(sampleM(normalize(d.add(east.mul(e))))).sub(hgt(sampleM(normalize(d.sub(east.mul(e)))))).toVar();
    const hy = hgt(sampleM(normalize(d.add(north.mul(e))))).sub(hgt(sampleM(normalize(d.sub(north.mul(e)))))).toVar();
    const land = smoothstep(-0.004, 0.006, h).toVar();
    const n = normalize(d.sub(east.mul(hx).add(north.mul(hy)).mul(5.5).mul(land))).toVar();
    const V = normalize(camPos.sub(positionWorld)).toVar();
    // Farbpalette
    const water = mix(vec3(0.002, 0.012, 0.05), vec3(0.01, 0.09, 0.14), smoothstep(-0.25, 0.0, h));
    const moist = m.b;
    const alat = abs(lat).toVar();
    const heat = float(1.0).sub(alat.div(1.4));
    const lc = mix(vec3(0.42, 0.31, 0.16), vec3(0.09, 0.2, 0.04), smoothstep(0.35, 0.55, moist)).toVar();
    lc.assign(mix(lc, vec3(0.025, 0.09, 0.025), smoothstep(0.55, 0.75, moist).mul(heat)));
    lc.assign(mix(lc, vec3(0.22, 0.2, 0.15), smoothstep(0.55, 0.8, alat.div(1.4))));
    lc.assign(mix(lc, vec3(0.2, 0.18, 0.16), smoothstep(0.22, 0.4, h)));
    const snow = max(smoothstep(0.42, 0.55, h), smoothstep(1.12, 1.3, alat));
    lc.assign(mix(lc, vec3(0.8, 0.85, 0.9), snow));
    const base = mix(water, lc, land).toVar();
    const ice = smoothstep(1.3, 1.42, alat).mul(land.oneMinus()).toVar();
    base.assign(mix(base, vec3(0.7, 0.78, 0.85), ice));
    // Beleuchtung
    const dl = dot(d, sunDir).toVar();
    const diff = max(dot(n, sunDir), 0.0);
    const wrap = smoothstep(-0.15, 0.3, dl).toVar();
    const col = base.mul(diff.mul(2.2).add(0.012)).mul(vec3(1.0, 0.97, 0.92)).toVar();
    // Dämmerungsfarbe
    const twi = smoothstep(-0.2, 0.0, dl).mul(sstep(0.25, 0.0, dl));
    col.addAssign(base.mul(twi).mul(vec3(0.6, 0.25, 0.08)).mul(0.6));
    // Meeresglanz
    const H = normalize(sunDir.add(V));
    const spec = pow(max(dot(d, H), 0.0), 90.0).mul(land.oneMinus()).mul(ice.oneMinus()).mul(wrap);
    col.addAssign(vec3(1.0, 0.9, 0.7).mul(spec).mul(2.5));
    // Stadtlichter auf der Nachtseite
    const night = sstep(0.08, -0.18, dl);
    const flick = sin(time.mul(2.0).add(m.a.mul(40.0))).mul(0.15).add(0.85);
    col.addAssign(vec3(1.0, 0.62, 0.28).mul(m.a).mul(night).mul(2.2).mul(flick));
    // Atmosphärischer Randschein
    const fres = pow(float(1.0).sub(max(dot(d, V), 0.0)), 3.0);
    col.addAssign(vec3(0.25, 0.55, 1.0).mul(fres).mul(wrap.mul(0.9).add(0.05)));
    return col;
  })();
});

// ---------- Weltkarte: Wolken ----------
registerShaderPort('geo-clouds', 'uniform sampler2D cMap', (mat, u) => {
  const cMap = texture(u.cMap.value);
  const sunDir = ref(u.sunDir, 'vec3'), rot = ref(u.rot, 'float');
  const d = normalize(positionLocal);
  const a = cMap.uv(dirUv(d, rot)).r;
  const dl = dot(d, sunDir);
  const l = smoothstep(-0.25, 0.4, dl);
  const c = vec3(1.0).mul(l.mul(1.6).add(0.01));
  mat.colorNode = mix(c, c.mul(vec3(1.0, 0.6, 0.4)), sstep(0.3, 0.0, dl).mul(l));
  mat.opacityNode = a.mul(0.7);
});

// ---------- Weltkarte: Atmosphäre (additiv, Rückseiten) ----------
registerShaderPort('geo-atmosphere', 'float inner = smoothstep(0.0, 0.35, dot(-vN, V))', (mat, u) => {
  const sunDir = ref(u.sunDir, 'vec3'), camPos = ref(u.camPos, 'vec3');
  const vN = worldNormal();
  const V = normalize(positionWorld.sub(camPos));
  const rim = pow(clamp(float(1.0).sub(abs(dot(vN, V))), 0.0, 1.0), 2.0);
  const inner = smoothstep(0.0, 0.35, dot(vN.negate(), V));
  const nl = dot(vN, sunDir);
  const lit = smoothstep(-0.3, 0.6, nl);
  const c = mix(vec3(0.15, 0.4, 1.0), vec3(0.9, 0.5, 0.25), sstep(0.25, -0.1, nl).mul(lit));
  const k = rim.mul(lit).mul(inner);
  mat.colorNode = c.mul(k).mul(2.2);
  mat.opacityNode = k;
});

// ---------- Abfangkampf ----------
const hash2 = (p0) => { const p = fract(p0.mul(vec2(123.34, 456.21))).toVar(); p.addAssign(dot(p, p.add(45.32))); return fract(p.x.mul(p.y)); };
const vnoise = (p) => {
  const i = floor(p).toVar(), f = fract(p).toVar();
  const w = f.mul(f).mul(vec2(3.0).sub(f.mul(2.0))).toVar();
  return mix(mix(hash2(i), hash2(i.add(vec2(1.0, 0.0))), w.x), mix(hash2(i.add(vec2(0.0, 1.0))), hash2(i.add(vec2(1.0, 1.0))), w.x), w.y);
};
const fbm2 = (p0) => {
  const p = vec2(p0).toVar(), s = float(0.0).toVar();
  let a = 0.5;
  for (let i = 0; i < 4; i++) { s.addAssign(vnoise(p).mul(a)); p.assign(p.mul(2.07).add(vec2(17.1, 9.7))); a *= 0.5; }
  return s.div(0.9375);
};

registerShaderPort('air-sky', 'pow(s, 900.0)', (mat, u) => {
  const zen = ref(u.zen, 'color'), hor = ref(u.hor, 'color'), sunC = ref(u.sunC, 'color'), sunDir = ref(u.sunDir, 'vec3');
  // gl_Position = p.xyww: Himmel an der fernen Ebene (hinter allem, unabhängig vom Kugelradius)
  mat.vertexNode = Fn(() => { const p = cameraProjectionMatrix.mul(modelViewMatrix).mul(vec4(positionLocal, 1.0)).toVar(); return vec4(p.x, p.y, p.w, p.w); })();
  mat.colorNode = Fn(() => {
    const d = normalize(varying(positionLocal)).toVar();
    const h = d.y;
    const col = mix(hor, zen, pow(clamp(h, 0.0, 1.0), 0.5)).toVar();
    col.assign(mix(col, hor.mul(0.85), sstep(0.0, -0.2, h)));
    const s = max(dot(d, sunDir), 0.0).toVar();
    col.addAssign(sunC.mul(pow(s, 900.0).mul(24.0).add(pow(s, 60.0).mul(0.35)).add(pow(s, 6.0).mul(0.1))));
    return col;
  })();
});

registerShaderPort('air-ground', 'uniform float uLand, uTime', (mat, u) => {
  const uOff = ref(u.uOff, 'vec2'), uSun = ref(u.uSun, 'vec3'), uFog = ref(u.uFog, 'color'), uSky = ref(u.uSky, 'color'), uSunC = ref(u.uSunC, 'color'), uTime = ref(u.uTime, 'float');
  const overLand = u.uLand.value > 0.5; // je Szene fest → nur der benötigte Zweig wird übersetzt
  mat.colorNode = Fn(() => {
    const vW = positionWorld;
    const p = vW.xz.add(uOff).toVar();
    const dist = length(vW.sub(cameraPosition)).toVar();
    const V = normalize(cameraPosition.sub(vW)).toVar();
    const col = vec3(0.0).toVar();
    if (overLand) {
      const n = fbm2(p.mul(0.0011)).toVar(), m = fbm2(p.mul(0.006).add(3.0)).toVar();
      col.assign(mix(vec3(0.05, 0.12, 0.035), vec3(0.16, 0.19, 0.07), smoothstep(0.35, 0.65, m)));
      col.assign(mix(col, vec3(0.24, 0.19, 0.11), smoothstep(0.58, 0.78, n)));
      col.mulAssign(hash2(floor(p.mul(0.012))).mul(0.5).add(0.75));
      col.assign(mix(col, vec3(0.03, 0.07, 0.11), sstep(0.31, 0.27, n)));
      const cs = smoothstep(0.52, 0.72, fbm2(p.add(vec2(uTime.mul(9.0), 0.0)).mul(0.0016)));
      col.mulAssign(max(uSun.y, 0.1).mul(0.6).add(0.7).mul(float(1.0).sub(cs.mul(0.4))).mul(1.4));
    } else {
      const q = p.mul(0.03).add(vec2(uTime.mul(0.12), uTime.mul(0.07))).toVar();
      const h0 = fbm2(q).toVar(), hx = fbm2(q.add(vec2(0.07, 0.0))).toVar(), hz = fbm2(q.add(vec2(0.0, 0.07))).toVar();
      const N = normalize(vec3(h0.sub(hx).mul(4.0), 1.0, h0.sub(hz).mul(4.0))).toVar();
      const fres = pow(float(1.0).sub(max(dot(N, V), 0.0)), 5.0).mul(0.97).add(0.03);
      col.assign(mix(vec3(0.006, 0.035, 0.07), vec3(0.015, 0.1, 0.13), h0));
      col.assign(mix(col, uSky, fres));
      const H = normalize(uSun.add(V));
      col.addAssign(uSunC.mul(pow(max(dot(N, H), 0.0), 220.0)).mul(3.0));
    }
    const fog = float(1.0).sub(exp(dist.mul(-0.0006)));
    return mix(col, uFog, clamp(fog, 0.0, 1.0));
  })();
});

registerShaderPort('air-clouds', 'uniform float uScale, uCover, uAlpha', (mat, u) => {
  const uOff = ref(u.uOff, 'vec2'), uFog = ref(u.uFog, 'color'), uCloud = ref(u.uCloud, 'color'), uSun = ref(u.uSun, 'vec3');
  const uScale = ref(u.uScale, 'float'), uCover = ref(u.uCover, 'float'), uAlpha = ref(u.uAlpha, 'float');
  const vW = positionWorld;
  const p = vW.xz.add(uOff).mul(uScale);
  const dist = length(vW.sub(cameraPosition));
  mat.colorNode = Fn(() => {
    const pp = p.toVar();
    const shade = mix(float(0.68), float(1.08), smoothstep(uCover, uCover.add(0.35), fbm2(pp.add(vec2(0.04, 0.06).mul(uSun.xz)))));
    const col = uCloud.mul(shade).mul(max(uSun.y, 0.0).mul(0.35).add(0.75));
    const fog = clamp(float(1.0).sub(exp(dist.mul(-0.0007))), 0.0, 1.0);
    return mix(col, uFog, fog.mul(0.85));
  })();
  mat.opacityNode = Fn(() => {
    const c = smoothstep(uCover, uCover.add(0.3), fbm2(p));
    return c.mul(uAlpha).mul(float(1.0).sub(smoothstep(2600.0, 4200.0, dist)));
  })();
});

export const SHADER_PORTS = ['tactical-sky', 'menu-planet', 'geo-planet', 'geo-clouds', 'geo-atmosphere', 'air-sky', 'air-ground', 'air-clouds'];
void THREE;
