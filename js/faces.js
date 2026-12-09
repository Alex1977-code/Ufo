// AEGIS – Gesichter & Köpfe (F3): eigene Gesichtsformung ohne fertige Morph-Ziele, Aussehen je Figur, Frisuren.
//
// Die CC0-MakeHuman-Basen (assets/characters/human_*.glb) enthalten keine Morph-Ziele. Dieses Modul erzeugt sie selbst:
//   1. faceInfo()   – Landmarken je Basis aus der Ruhepose (Augäpfel, Nasenspitze, Mund über das gemeinsame UV-Layout, Kinn).
//   2. buildBasis() – je Regler ein Verschiebungsfeld im Landmarken-Raum (Kiefer, Kinn, Wangenknochen, Nase, Augen, Lippen,
//                     Brauen …), einmal je Basis auf Haut/Brauen/Wimpern/Augen ausgewertet = eigene Blendshapes (lokale
//                     Positions- und Normalen-Deltas, nur für die betroffenen Vertices).
//   3. makeLook()   – Regler + Aussehen deterministisch aus dem Seed (Soldaten-ID): Ideal je Geschlecht + Korrektur je Basis
//                     + Streuung. Es gibt nur „schöne“ Richtungen – Vielfalt entsteht über Proportionen, Farben, Frisuren.
//   4. composeFace() – Linearkombination der Blendshapes → Positions-/Normalen-Arrays einer Figur (einmal beim Aufbau).
//   5. buildHair()  – Frisuren aus Kopfhaut-Kappe + Haar-Cards (Kurzhaar, Seitenscheitel, Undercut, Dutt, Zopf, Bob, Wellen,
//                     Locken), starr am Kopf-Bone; `lite` = schlanke Variante für das Handy.
// Alles ist prozedural (kein Fremdmaterial) – Lizenz wie das Projekt; die Basen bleiben CC0.
import * as THREE from 'three';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sm = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const g = (x, c, r) => { const d = (x - c) / r; return Math.exp(-d * d); };
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Gemeinsames UV-Layout der MakeHuman-Haut (effektive UV nach Textur-Transform, v von oben): Gesichtsmitte v = 0,5168
export const FACE_UV = { mid: 0.5168, lipU: 0.908, lipHalfV: 0.0205, eyeU: 0.838, eyeDV: 0.0352 };

// ---------------------------------------------------------------------------------------------
// Regler (Einheit 1 = „deutlich, aber natürlich“; Werte werden auf ±1,6 begrenzt)
// ---------------------------------------------------------------------------------------------
export const FACE_SLIDERS = ['jawWidth', 'jawSquare', 'chinWidth', 'chinLength', 'chinForward', 'cheekbone', 'cheekHollow', 'cheekFront',
  'faceWidth', 'faceLength', 'noseWidth', 'noseBridge', 'noseTip', 'noseLength', 'eyeSize', 'eyeSpacing', 'eyeTilt',
  'lipFull', 'mouthWidth', 'mouthCorner', 'mouthHeight', 'browRidge', 'browArch', 'browThick', 'symmetry'];
const SL = Object.fromEntries(FACE_SLIDERS.map((n, i) => [n, i]));
// Ideal je Geschlecht (Nutzervorgabe „schön“): Männer markantes Kinn/Kiefer, Frauen feinere Züge und vollere Lippen
const IDEAL = {
  m: { jawWidth: 0.55, jawSquare: 0.65, chinWidth: 0.5, chinLength: 0.3, chinForward: 0.55, cheekbone: 0.4, cheekHollow: 0.5, browRidge: 0.55,
    noseBridge: 0.35, lipFull: 0.05, mouthCorner: 0.45, eyeSize: 0.15, eyeTilt: 0.15, browArch: -0.1, browThick: 0.55, mouthHeight: 0.15 },
  f: { jawWidth: -0.5, jawSquare: -0.3, chinWidth: -0.5, chinLength: -0.1, chinForward: 0.1, cheekbone: 0.6, cheekHollow: 0.35, cheekFront: 0.45,
    faceWidth: -0.2, noseWidth: -0.45, noseLength: -0.25, noseTip: 0.35, eyeSize: 0.8, eyeTilt: 0.5, lipFull: 0.85, mouthCorner: 0.6,
    mouthHeight: 0.35, browArch: 0.6, browThick: 0.15 },
};
// Korrektur je Basis: m_02 wirkte jugendlich (weiches Kinn, große Augen), f_02 füllig (breite Wangen)
const BASE_FIX = {
  human_m_02: { chinLength: 0.6, faceLength: 0.8, jawSquare: 0.5, jawWidth: 0.1, browRidge: 0.5, eyeSize: -0.2, eyeSpacing: -0.5, cheekHollow: 0.7, cheekbone: 0.3, noseBridge: 0.7, noseLength: 0.7, chinForward: 0.35, cheekFront: -0.4, faceWidth: -0.5, mouthWidth: 0.4, mouthCorner: -0.2 },
  human_f_02: { faceWidth: -0.55, cheekHollow: 0.7, jawWidth: -0.4, chinLength: 0.25, cheekFront: -0.2, cheekbone: 0.2 },
  human_m_03: { noseWidth: -0.3 }, human_f_03: { noseWidth: -0.35 },
};
// Streuung je Regler (± um das Ideal) – bewusst so, dass kein Wert in einen unattraktiven Bereich läuft
const SPREAD = { jawWidth: 0.45, jawSquare: 0.4, chinWidth: 0.4, chinLength: 0.4, chinForward: 0.35, cheekbone: 0.4, cheekHollow: 0.35, cheekFront: 0.3,
  faceWidth: 0.45, faceLength: 0.45, noseWidth: 0.45, noseBridge: 0.5, noseTip: 0.4, noseLength: 0.45, eyeSize: 0.3, eyeSpacing: 0.5, eyeTilt: 0.35,
  lipFull: 0.35, mouthWidth: 0.5, mouthCorner: 0.2, mouthHeight: 0.3, browRidge: 0.3, browArch: 0.4, browThick: 0.4 };

export const IRIS_COLORS = [0x5a3a1e, 0x3f2a16, 0x6d4a22, 0x4d6a8c, 0x6f8fae, 0x5c7a4a, 0x7a8a55, 0x67707c];
export const HAIR_COLORS = [0x120e0c, 0x21160f, 0x3a2416, 0x50331d, 0x6c4a28, 0x94703f, 0xb8985c, 0x5a2a16, 0x74401f];
export const HAIR_STYLES = { m: ['short', 'sidepart', 'undercut', 'buzz', 'curls', 'orig'], f: ['bun', 'pony', 'bob', 'wavy', 'curls', 'pixie', 'orig'] };

/** Aussehen einer Figur – deterministisch aus dem Seed. `tone` = Hauthelligkeit der Basis (0 dunkel … 1 hell). */
export function makeLook(seed, sex, baseId, { tone = 0.8, override = null, soldier = true } = {}) {
  const r = rng((seed ^ 0x9e3779b9) >>> 0); for (let k = 0; k < 3; k++) r();
  const id = IDEAL[sex] || IDEAL.m, fix = BASE_FIX[baseId] || {}, s = new Float32Array(FACE_SLIDERS.length);
  FACE_SLIDERS.forEach((n, i) => { const tri = (r() + r()) - 1; s[i] = clamp((id[n] || 0) + (fix[n] || 0) + tri * (SPREAD[n] || 0.3), -1.6, 1.6); });
  s[SL.symmetry] = 1; // Gesichtshälften angleichen (Feld je Basis, siehe symmetryField)
  const dark = tone < 0.45, pick = (arr) => arr[Math.floor(r() * arr.length)];
  const look = { sex, sliders: s };
  look.iris = dark ? pick([0, 1, 1, 2]) : pick([0, 1, 2, 2, 3, 3, 4, 5, 6, 7]);
  look.hairColor = dark ? pick([0, 0, 1]) : tone < 0.7 ? pick([0, 1, 1, 2, 3]) : pick([1, 2, 2, 3, 3, 4, 5, 6, 7, 8]);
  const styles = HAIR_STYLES[sex] || HAIR_STYLES.m;
  look.hair = dark ? pick(sex === 'f' ? ['curls', 'bun', 'curls', 'pony', 'orig', 'bob'] : ['buzz', 'curls', 'short', 'orig', 'undercut']) : pick(styles);
  look.part = r() < 0.5 ? -1 : 1;
  look.beard = sex === 'm' ? (r() < 0.6 ? 0.25 + r() * 0.55 : 0.08) : 0;
  look.blush = sex === 'f' ? 0.6 + r() * 0.4 : 0.3 + r() * 0.25;
  look.lip = sex === 'f' ? 0.5 + r() * 0.25 : 0.28 + r() * 0.12;
  const lipPal = dark ? [0x7a3f3a, 0x8a4640, 0x6e3836] : sex === 'f' ? [0xa8505a, 0xb05a5e, 0x9c4a50, 0xa8564c, 0xb46468] : [0xa66a60, 0x9e6058, 0xaa6e64];
  look.lipColor = pick(lipPal);
  look.liner = sex === 'f' ? 0.45 + r() * 0.3 : 0.15;
  const tan = r(); // Hautton: leichte Bräune statt Blässe
  look.skinTint = dark ? [0.98 - tan * 0.06, 0.95 - tan * 0.05, 0.93 - tan * 0.05] : [0.9 - tan * 0.06, 0.72 - tan * 0.07, 0.62 - tan * 0.08].map((v) => v + (1 - v) * (1 - sm(0.45, 0.8, tone)));
  look.browGain = sex === 'm' ? 1.75 : 1.15;
  if (override) { for (const [k, v] of Object.entries(override)) { if (k in SL) s[SL[k]] = v; else if (k === 'sliders') { if (v === 0) s.fill(0); } else look[k] = v; } }
  look.key = Array.from(s, (v) => Math.round(v * 50)).join(',');
  return look;
}

// ---------------------------------------------------------------------------------------------
// Ruhepose eines SkinnedMesh: Weltposition/-normale je Vertex + Umrechnung Welt-Delta → lokales Delta
// ---------------------------------------------------------------------------------------------
export function restFrames(mesh) {
  const geo = mesh.geometry, pos = geo.attributes.position, nor = geo.attributes.normal, si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
  const n = pos.count, P = new Float32Array(n * 3), N = new Float32Array(n * 3), L = new Float32Array(n * 9), S = new Float32Array(n);
  const sk = mesh.skeleton, Mj = sk.bones.map((b, j) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, sk.boneInverses[j]));
  const A = new THREE.Matrix4(), v = new THREE.Vector3(), nm = new THREE.Matrix3(), e = A.elements;
  for (let i = 0; i < n; i++) {
    e.fill(0);
    for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (!w) continue; const s = Mj[si.getComponent(i, k)].elements; for (let q = 0; q < 16; q++) e[q] += w * s[q]; }
    A.multiply(mesh.bindMatrix);
    v.fromBufferAttribute(pos, i).applyMatrix4(A); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z;
    nm.getNormalMatrix(A); v.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize(); N[i * 3] = v.x; N[i * 3 + 1] = v.y; N[i * 3 + 2] = v.z;
    const s2 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2] || 1; S[i] = Math.sqrt(s2);
    // Aᵀ (Zeilen = Spalten von A): lokal = Aᵀ·welt / s²
    L[i * 9] = e[0]; L[i * 9 + 1] = e[1]; L[i * 9 + 2] = e[2]; L[i * 9 + 3] = e[4]; L[i * 9 + 4] = e[5]; L[i * 9 + 5] = e[6]; L[i * 9 + 6] = e[8]; L[i * 9 + 7] = e[9]; L[i * 9 + 8] = e[10];
  }
  return { n, P, N, L, S };
}

/** Landmarken einer Basis. `eyes`/`skin`/`brows` = restFrames, uvEff(i) = effektive Haut-UV. Liefert null, wenn kein MakeHuman-Gesicht erkennbar ist. */
export function faceInfo({ skin, eyes, uvEff, chin, topY, headPred }) {
  if (!eyes || !chin) return null;
  const eL = [0, 0, 0], eR = [0, 0, 0]; let nL = 0, nR = 0, mx = 0;
  for (let i = 0; i < eyes.n; i++) mx += eyes.P[i * 3]; mx /= eyes.n;
  for (let i = 0; i < eyes.n; i++) { const t = eyes.P[i * 3] > mx ? eL : eR; t[0] += eyes.P[i * 3]; t[1] += eyes.P[i * 3 + 1]; t[2] += eyes.P[i * 3 + 2]; if (t === eL) nL++; else nR++; }
  if (!nL || !nR) return null;
  for (let k = 0; k < 3; k++) { eL[k] /= nL; eR[k] /= nR; }
  let eyeRad = 0; for (let i = 0; i < eyes.n; i++) if (eyes.P[i * 3] > mx) eyeRad = Math.max(eyeRad, Math.hypot(eyes.P[i * 3] - eL[0], eyes.P[i * 3 + 1] - eL[1], eyes.P[i * 3 + 2] - eL[2]));
  const E = [(eL[0] + eR[0]) / 2, (eL[1] + eR[1]) / 2, (eL[2] + eR[2]) / 2], S = E[1] - chin.y;
  if (!(S > 0.08 && S < 0.2)) return null;
  const s = S / 0.122, ex = (eL[0] - eR[0]) / 2 / s;
  // Mund über das UV-Layout, Nasenspitze geometrisch
  let mN = 0, my = 0, mz = 0, mw = 0, tip = null;
  for (let i = 0; i < skin.n; i++) {
    if (!headPred(i)) continue;
    const x = skin.P[i * 3] - E[0], y = skin.P[i * 3 + 1] - E[1], z = skin.P[i * 3 + 2] - E[2];
    if (uvEff) { const uv = uvEff(i); if (Math.abs(uv[0] - FACE_UV.lipU) < 0.013 && Math.abs(uv[1] - FACE_UV.mid) < 0.024) { mN++; my += y; mz += z; mw = Math.max(mw, Math.abs(x)); } }
    if (Math.abs(x) < 0.008 && y < 0 && y > -0.07 * s && (!tip || z > tip[2])) tip = [x, y, z];
  }
  if (mN < 6 || !tip) return null;
  my /= mN; mz /= mN;
  if (!(my / s < -0.045 && my / s > -0.1)) return null;
  return { E, s, ex, eyeRad, eL, eR, my: my / s, mz: mz / s, mw: Math.max(0.018, mw / s * 0.92), ty: tip[1] / s, tz: tip[2] / s, cy: -S / s, top: (topY - E[1]) / s, browC: null };
}

// Verschiebungsfeld aller Regler an einem Punkt (normierte Kopfkoordinaten px,py,pz in Metern bei Referenzgröße) → out[k*3..]
function fieldAt(F, px, py, pz, out, kind) {
  out.fill(0);
  const ax = Math.abs(px), sg = px < 0 ? -1 : 1;
  const top = sm(0.092, 0.056, py), back = sm(-0.15, -0.09, pz), front = sm(-0.07, -0.02, pz), neck = sm(F.cy - 0.05, F.cy - 0.012, py);
  const all = top * back;
  if (all < 1e-4) return;
  let w;
  const set = (k, x, y, z) => { out[k * 3] = x; out[k * 3 + 1] = y; out[k * 3 + 2] = z; };
  // Kiefer
  w = g(py, F.cy + 0.04, 0.034) * sm(0.012, 0.042, ax) * all * neck; set(SL.jawWidth, sg * 0.0042 * w, 0, 0);
  w = g(ax, 0.056, 0.022) * g(py, F.cy + 0.03, 0.024) * g(pz, -0.07, 0.042) * all; set(SL.jawSquare, sg * 0.0032 * w, -0.0042 * w, -0.0008 * w);
  // Kinn
  w = g(py, F.cy + 0.013, 0.022) * g(ax, 0, 0.036) * sm(-0.035, 0.0, pz) * all; set(SL.chinWidth, px * 0.2 * w, 0, 0);
  w = sm(F.my - 0.012, F.cy + 0.012, py) * sm(-0.09, -0.035, pz) * sm(F.cy - 0.06, F.cy - 0.02, py) * all; set(SL.chinLength, 0, -0.004 * w, 0);
  w = g(py, F.cy + 0.02, 0.022) * g(ax, 0, 0.03) * sm(-0.03, 0.0, pz) * all; set(SL.chinForward, 0, -0.0006 * w, 0.004 * w);
  // Wangen
  w = g(ax, 0.058, 0.022) * g(py, -0.03, 0.018) * g(pz, -0.022, 0.036) * all; set(SL.cheekbone, sg * 0.0034 * w, 0.001 * w, 0.0018 * w);
  w = g(ax, 0.05, 0.019) * g(py, F.my + 0.004, 0.022) * g(pz, -0.022, 0.032) * all; set(SL.cheekHollow, -sg * 0.0032 * w, 0, -0.0014 * w);
  w = g(ax, 0.036, 0.018) * g(py, -0.036, 0.014) * front * all; set(SL.cheekFront, 0, 0.0006 * w, 0.0022 * w);
  w = sm(0.05, 0.012, py) * neck * all; set(SL.faceWidth, px * 0.05 * w, 0, 0);
  w = sm(-0.032, F.cy + 0.005, py) * sm(-0.1, -0.04, pz) * sm(F.cy - 0.06, F.cy - 0.02, py) * all; set(SL.faceLength, 0, -0.005 * w, 0);
  // Nase
  const nz = sm(F.tz - 0.034, F.tz - 0.014, pz);
  w = g(ax, 0, 0.024) * g(py, F.ty - 0.003, 0.014) * nz * all; set(SL.noseWidth, px * 0.2 * w, 0, 0);
  w = g(ax, 0, 0.011) * g(py, F.ty * 0.48, 0.015) * sm(-0.012, 0.004, pz) * all; set(SL.noseBridge, 0, 0, 0.0028 * w);
  w = g(ax, 0, 0.017) * g(py, F.ty, 0.013) * g(pz, F.tz, 0.02) * all; set(SL.noseTip, 0, 0.003 * w, 0.0008 * w);
  w = g(ax, 0, 0.018) * g(py, F.ty, 0.017) * nz * all; set(SL.noseLength, 0, 0, 0.003 * w);
  // Augen (Lider um den Augapfel; der Augapfel selbst wird starr mit dem Feld in seinem Zentrum bewegt)
  { const dx = ax - F.ex, r2 = dx * dx + py * py, we = Math.exp(-r2 / (0.021 * 0.021)) * sm(-0.035, -0.012, pz) * all;
    if (kind !== 'eyes') set(SL.eyeSize, sg * dx * 0.11 * we, py * 0.16 * we, 0);
    w = g(ax, F.ex, 0.026) * g(py, 0, 0.022) * front * all; set(SL.eyeSpacing, sg * 0.0015 * w, 0, 0);
    if (kind !== 'eyes') set(SL.eyeTilt, 0, dx * 0.11 * Math.exp(-r2 / (0.024 * 0.024)) * front * all, 0); }
  // Mund
  const mzw = sm(F.mz - 0.034, F.mz - 0.014, pz);
  w = g(ax, 0, F.mw * 1.05) * g(py, F.my, 0.0115) * mzw * all; set(SL.lipFull, 0, (py - F.my) * 0.38 * w, 0.0019 * w);
  w = g(py, F.my, 0.014) * g(ax, 0, 0.042) * front * all; set(SL.mouthWidth, px * 0.1 * w, 0, 0);
  w = sm(F.mw * 0.25, F.mw * 1.05, ax) * g(Math.max(ax - F.mw, 0), 0, 0.016) * g(py, F.my, 0.013) * front * all; set(SL.mouthCorner, sg * 0.0008 * w, 0.003 * w, -0.0004 * w);
  w = g(py, F.my, 0.02) * g(ax, 0, 0.042) * front * all; set(SL.mouthHeight, 0, 0.002 * w, 0);
  // Brauen
  w = g(py, 0.021, 0.012) * g(ax, 0.026, 0.04) * sm(-0.03, 0.0, pz) * all; set(SL.browRidge, 0, -0.0004 * w, 0.003 * w);
  w = g(py, 0.024, 0.014) * g(ax, F.ex + 0.012, 0.02) * front * all; set(SL.browArch, 0, 0.0026 * w, 0);
  if (kind === 'brows' && F.browC) set(SL.browThick, 0, (py - F.browC(px)) * 0.6, 0);
}

/** Mittellinie der Augenbrauen-Karten (für den Regler browThick) */
export function browCenterFn(F, brows) {
  const B = 24, sum = new Float32Array(B * 2), cnt = new Float32Array(B * 2), x0 = 0.0, x1 = 0.075;
  const bin = (px) => { const t = clamp((Math.abs(px) - x0) / (x1 - x0), 0, 0.9999); return Math.floor(t * B) + (px < 0 ? B : 0); };
  for (let i = 0; i < brows.n; i++) { const px = (brows.P[i * 3] - F.E[0]) / F.s, py = (brows.P[i * 3 + 1] - F.E[1]) / F.s; const b = bin(px); sum[b] += py; cnt[b]++; }
  const c = new Float32Array(B * 2); let last = 0.024;
  for (let h = 0; h < 2; h++) { for (let k = 0; k < B; k++) { const b = h * B + k; if (cnt[b]) last = sum[b] / cnt[b]; c[b] = last; }
    for (let it = 0; it < 2; it++) for (let k = 1; k < B - 1; k++) { const b = h * B + k; c[b] = (c[b - 1] + c[b] * 2 + c[b + 1]) / 4; } }
  return (px) => c[bin(px)];
}

/**
 * Symmetrie-Feld der Haut: jeder Gesichts-Vertex wandert auf die Mitte zwischen sich und dem nächstgelegenen Punkt der
 * gespiegelten Oberfläche (die vereinfachten Netze sind nicht mehr spiegelgleich). Ergebnis: Welt-Deltas (Position, Normale) je Vertex.
 */
export function symmetryField(F, fr, index, pred) {
  const n = fr.n, out = new Float32Array(n * 6), P = fr.P, N = fr.N, E = F.E, s = F.s, tris = [];
  const inFace = (i) => { const py = (P[i * 3 + 1] - E[1]) / s, pz = (P[i * 3 + 2] - E[2]) / s; return pred(i) && pz > -0.085 && py < 0.085 && py > F.cy - 0.04; };
  for (let t = 0; t < index.length; t += 3) if (inFace(index[t]) && inFace(index[t + 1]) && inFace(index[t + 2])) tris.push(index[t], index[t + 1], index[t + 2]);
  const nt = tris.length / 3, cen = new Float32Array(nt * 4);
  for (let t = 0; t < nt; t++) { const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3; let r2 = 0;
    for (let k = 0; k < 3; k++) cen[t * 4 + k] = (P[a + k] + P[b + k] + P[c + k]) / 3;
    for (const v of [a, b, c]) r2 = Math.max(r2, (P[v] - cen[t * 4]) ** 2 + (P[v + 1] - cen[t * 4 + 1]) ** 2 + (P[v + 2] - cen[t * 4 + 2]) ** 2); cen[t * 4 + 3] = Math.sqrt(r2); }
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), Q = new THREE.Vector3(), tri = new THREE.Triangle(), cp = new THREE.Vector3(), bc = new THREE.Vector3();
  const lim = 0.006 * s;
  for (let i = 0; i < n; i++) {
    if (!inFace(i)) continue;
    const py = (P[i * 3 + 1] - E[1]) / s, pz = (P[i * 3 + 2] - E[2]) / s;
    const w = sm(-0.075, -0.035, pz) * sm(0.08, 0.055, py) * sm(F.cy - 0.035, F.cy - 0.005, py);
    if (w < 0.01) continue;
    Q.set(2 * E[0] - P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); // gespiegelter Punkt
    let best = lim * lim, bt = -1, bx = 0, by = 0, bz = 0, b0 = 0, b1 = 0, b2 = 0;
    for (let t = 0; t < nt; t++) {
      const dx = cen[t * 4] - Q.x, dy = cen[t * 4 + 1] - Q.y, dz = cen[t * 4 + 2] - Q.z, rr = cen[t * 4 + 3] + Math.sqrt(best);
      if (dx * dx + dy * dy + dz * dz > rr * rr) continue;
      A.fromArray(P, tris[t * 3] * 3); B.fromArray(P, tris[t * 3 + 1] * 3); C.fromArray(P, tris[t * 3 + 2] * 3); tri.set(A, B, C).closestPointToPoint(Q, cp);
      const d2 = cp.distanceToSquared(Q);
      if (d2 < best) { best = d2; bt = t; bx = cp.x; by = cp.y; bz = cp.z; THREE.Triangle.getBarycoord(cp, A, B, C, bc); b0 = bc.x; b1 = bc.y; b2 = bc.z; }
    }
    if (bt < 0) continue;
    // nächster Punkt der Gegenseite, zurückgespiegelt → halbe Differenz
    const mx = 2 * E[0] - bx, k = 0.5 * w * sm(lim, lim * 0.6, Math.sqrt(best));
    out[i * 6] = (mx - P[i * 3]) * k; out[i * 6 + 1] = (by - P[i * 3 + 1]) * k; out[i * 6 + 2] = (bz - P[i * 3 + 2]) * k;
    const ia = tris[bt * 3] * 3, ib = tris[bt * 3 + 1] * 3, ic = tris[bt * 3 + 2] * 3;
    let nx = -(N[ia] * b0 + N[ib] * b1 + N[ic] * b2), ny = N[ia + 1] * b0 + N[ib + 1] * b1 + N[ic + 1] * b2, nz = N[ia + 2] * b0 + N[ib + 2] * b1 + N[ic + 2] * b2;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    if (nx * N[i * 3] + ny * N[i * 3 + 1] + nz * N[i * 3 + 2] > 0.5) { out[i * 6 + 3] = (nx - N[i * 3]) * k; out[i * 6 + 4] = (ny - N[i * 3 + 1]) * k; out[i * 6 + 5] = (nz - N[i * 3 + 2]) * k; }
  }
  return out;
}
/** Symmetrie-Feld auf ein anderes Mesh übertragen (Brauen/Wimpern folgen dem nächsten Haut-Vertex) */
export function transferField(field, from, to) {
  const out = new Float32Array(to.n * 6), ids = [];
  for (let i = 0; i < from.n; i++) if (field[i * 6] || field[i * 6 + 1] || field[i * 6 + 2]) ids.push(i);
  for (let j = 0; j < to.n; j++) { let best = 1e-4, bi = -1; const x = to.P[j * 3], y = to.P[j * 3 + 1], z = to.P[j * 3 + 2];
    for (const i of ids) { const d = (from.P[i * 3] - x) ** 2 + (from.P[i * 3 + 1] - y) ** 2 + (from.P[i * 3 + 2] - z) ** 2; if (d < best) { best = d; bi = i; } }
    if (bi >= 0) { out[j * 6] = field[bi * 6]; out[j * 6 + 1] = field[bi * 6 + 1]; out[j * 6 + 2] = field[bi * 6 + 2]; } }
  return out;
}

/** Blendshape-Basis eines Meshes: betroffene Vertices + je Regler lokale Positions-/Normalen-Deltas. `extra` = Welt-Deltas des Reglers symmetry. */
export function buildBasis(F, fr, kind, geo, extra = null) {
  const K = FACE_SLIDERS.length, n = fr.n, f0 = new Float32Array(K * 3), f1 = new Float32Array(K * 3), f2 = new Float32Array(K * 3);
  const E = F.E, s = F.s, ids = [], rows = [];
  const eyeField = kind === 'eyes' ? [new Float32Array(K * 3), new Float32Array(K * 3)] : null;
  if (eyeField) { fieldAt(F, F.ex, 0, 0, eyeField[0], kind); fieldAt(F, -F.ex, 0, 0, eyeField[1], kind); }
  const eps = 0.001, t1 = new THREE.Vector3(), t2 = new THREE.Vector3(), nn = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const px = (fr.P[i * 3] - E[0]) / s, py = (fr.P[i * 3 + 1] - E[1]) / s, pz = (fr.P[i * 3 + 2] - E[2]) / s;
    if (py > 0.1 || py < F.cy - 0.07 || pz < -0.16) continue;
    let any = extra && (extra[i * 6] || extra[i * 6 + 1] || extra[i * 6 + 2]) ? 1 : 0;
    if (eyeField) { f0.set(eyeField[px > 0 ? 0 : 1]); any = 1; }
    else { fieldAt(F, px, py, pz, f0, kind); if (!any) for (let k = 0; k < K * 3; k++) if (Math.abs(f0[k]) > 1.5e-5) { any = 1; break; } }
    if (!any) continue;
    const row = new Float32Array(K * 6), Li = i * 9, inv = s / (fr.S[i] * fr.S[i]), invN = 1 / fr.S[i];
    if (!eyeField) {
      nn.set(fr.N[i * 3], fr.N[i * 3 + 1], fr.N[i * 3 + 2]);
      t1.set(Math.abs(nn.y) < 0.9 ? 0 : 1, Math.abs(nn.y) < 0.9 ? 1 : 0, 0).cross(nn).normalize(); t2.crossVectors(nn, t1);
      fieldAt(F, px + t1.x * eps, py + t1.y * eps, pz + t1.z * eps, f1, kind); fieldAt(F, px + t2.x * eps, py + t2.y * eps, pz + t2.z * eps, f2, kind);
    }
    for (let k = 0; k < K; k++) {
      const dx = f0[k * 3], dy = f0[k * 3 + 1], dz = f0[k * 3 + 2];
      row[k * 6] = (fr.L[Li] * dx + fr.L[Li + 1] * dy + fr.L[Li + 2] * dz) * inv;
      row[k * 6 + 1] = (fr.L[Li + 3] * dx + fr.L[Li + 4] * dy + fr.L[Li + 5] * dz) * inv;
      row[k * 6 + 2] = (fr.L[Li + 6] * dx + fr.L[Li + 7] * dy + fr.L[Li + 8] * dz) * inv;
      if (eyeField) continue;
      // Normale über die Jacobi-Matrix des Feldes (linearisiert): Δn = (J·t1)×t2 + t1×(J·t2)
      a.set(f1[k * 3] - dx, f1[k * 3 + 1] - dy, f1[k * 3 + 2] - dz).divideScalar(eps); b.set(f2[k * 3] - dx, f2[k * 3 + 1] - dy, f2[k * 3 + 2] - dz).divideScalar(eps);
      c.crossVectors(a, t2).add(a.crossVectors(t1, b));
      c.addScaledVector(nn, -c.dot(nn));
      row[k * 6 + 3] = (fr.L[Li] * c.x + fr.L[Li + 1] * c.y + fr.L[Li + 2] * c.z) * invN;
      row[k * 6 + 4] = (fr.L[Li + 3] * c.x + fr.L[Li + 4] * c.y + fr.L[Li + 5] * c.z) * invN;
      row[k * 6 + 5] = (fr.L[Li + 6] * c.x + fr.L[Li + 7] * c.y + fr.L[Li + 8] * c.z) * invN;
    }
    if (extra && !eyeField) { const o = SL.symmetry * 6;
      for (let q = 0; q < 2; q++) { const dx = extra[i * 6 + q * 3], dy = extra[i * 6 + q * 3 + 1], dz = extra[i * 6 + q * 3 + 2], sc = q ? invN : 1 / (fr.S[i] * fr.S[i]);
        row[o + q * 3] = (fr.L[Li] * dx + fr.L[Li + 1] * dy + fr.L[Li + 2] * dz) * sc; row[o + q * 3 + 1] = (fr.L[Li + 3] * dx + fr.L[Li + 4] * dy + fr.L[Li + 5] * dz) * sc; row[o + q * 3 + 2] = (fr.L[Li + 6] * dx + fr.L[Li + 7] * dy + fr.L[Li + 8] * dz) * sc; } }
    ids.push(i); rows.push(row);
  }
  const pa = geo.attributes.position, na = geo.attributes.normal, pos0 = new Float32Array(n * 3), nrm0 = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { pos0[i * 3] = pa.getX(i); pos0[i * 3 + 1] = pa.getY(i); pos0[i * 3 + 2] = pa.getZ(i); nrm0[i * 3] = na.getX(i); nrm0[i * 3 + 1] = na.getY(i); nrm0[i * 3 + 2] = na.getZ(i); }
  return { ids: Uint32Array.from(ids), rows, pos0, nrm0, K };
}

/** Blendshapes einer Figur anwenden → { pos, nrm } (Float32Array, lokal) */
export function composeFace(basis, sliders) {
  const pos = basis.pos0.slice(), nrm = basis.nrm0.slice(), K = basis.K;
  for (let q = 0; q < basis.ids.length; q++) {
    const i = basis.ids[q] * 3, row = basis.rows[q];
    let x = 0, y = 0, z = 0, nx = 0, ny = 0, nz = 0;
    for (let k = 0; k < K; k++) { const w = sliders[k]; if (!w) continue; const o = k * 6; x += w * row[o]; y += w * row[o + 1]; z += w * row[o + 2]; nx += w * row[o + 3]; ny += w * row[o + 4]; nz += w * row[o + 5]; }
    pos[i] += x; pos[i + 1] += y; pos[i + 2] += z;
    nx += nrm[i]; ny += nrm[i + 1]; nz += nrm[i + 2];
    const l = Math.hypot(nx, ny, nz) || 1; nrm[i] = nx / l; nrm[i + 1] = ny / l; nrm[i + 2] = nz / l;
  }
  return { pos, nrm };
}

// ---------------------------------------------------------------------------------------------
// Shader-Bausteine (werden von characters.js in die Materialien eingesetzt)
// ---------------------------------------------------------------------------------------------
/** Haut: Hautton, Lippen (analytisch im UV-Raum → scharf trotz kleiner Textur), Wangenrötung, Bartschatten, Lidstrich */
export const SKIN_MAKEUP_PARS = 'uniform vec4 uFaceA; uniform vec3 uLipColor; uniform vec3 uSkinTint; float gLip = 0.0;';
export const SKIN_MAKEUP = `
#ifdef USE_MAP
{ diffuseColor.rgb *= uSkinTint;
  if ( ( vMapUv.y > 0.862 && vMapUv.x > 0.72 ) || ( vMapUv.x < 0.18 && vMapUv.y > 0.33 && vMapUv.y < 0.49 ) ) diffuseColor.rgb *= 0.3; // Mundraum dunkel
  vec2 f = vMapUv - vec2( ${FACE_UV.lipU}, ${FACE_UV.mid} );
  if ( abs( f.y ) < 0.2 && f.x > -0.12 ) {
    // Lippen: Oberlippe Richtung -u (Amorbogen), Unterlippe Richtung +u, zu den Mundwinkeln auslaufend
    float lw = f.y / ${FACE_UV.lipHalfV};
    float taper = pow( max( 0.0, 1.0 - lw * lw ), 0.62 );
    float bow = exp( - ( abs( lw ) - 0.22 ) * ( abs( lw ) - 0.22 ) * 30.0 );
    float th = f.x < 0.0 ? 0.0155 * taper * ( 0.86 + 0.14 * bow ) : 0.0195 * taper;
    float lip = ( 1.0 - smoothstep( 0.7, 1.0, abs( f.x ) / max( th, 1e-4 ) ) ) * step( abs( lw ), 1.0 );
    float seam = 1.0 - 0.6 * exp( - f.x * f.x / 0.000009 ) * ( 1.0 - smoothstep( 0.8, 1.05, abs( lw ) ) );
    float lum = dot( diffuseColor.rgb, vec3( 0.3, 0.59, 0.11 ) );
    diffuseColor.rgb = mix( diffuseColor.rgb, uLipColor * ( 0.55 + 0.75 * lum ), lip * uFaceA.x );
    diffuseColor.rgb *= seam;
    gLip = lip * uFaceA.x;
    // Wangenrötung
    vec2 c1 = ( vMapUv - vec2( 0.872, ${FACE_UV.mid} + 0.054 ) ) / vec2( 0.021, 0.03 ), c2 = ( vMapUv - vec2( 0.872, ${FACE_UV.mid} - 0.054 ) ) / vec2( 0.021, 0.03 );
    float bl = exp( - dot( c1, c1 ) ) + exp( - dot( c2, c2 ) );
    diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 1.0, 0.72, 0.7 ), bl * uFaceA.y );
    // Bartschatten: unterhalb der Nase, zu den Ohren ansteigend, ohne Lippen
    float av = abs( f.y );
    float bk = 0.55 * max( av - 0.04, 0.0 );
    float bd = smoothstep( -0.03 - bk, -0.008 - bk, f.x ) * ( 1.0 - 0.6 * smoothstep( 0.03, 0.1, av ) * smoothstep( 0.02, -0.03, f.x ) ) * ( 1.0 - smoothstep( 0.105, 0.14, av ) ) * ( 1.0 - lip ) * ( 1.0 - smoothstep( 0.075, 0.09, f.x ) );
    bd *= 1.0 - 0.75 * exp( - f.y * f.y / 0.00006 ) * smoothstep( -0.012, -0.022, f.x );
    float st = fract( sin( dot( floor( vMapUv * 1500.0 ), vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
    diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.5, 0.54, 0.6 ), bd * uFaceA.z * ( 0.7 + 0.5 * st ) );
    // Lidstrich / Wimpernkranz
    vec2 e1 = vMapUv - vec2( ${FACE_UV.eyeU}, ${FACE_UV.mid} + ${FACE_UV.eyeDV} ), e2 = vMapUv - vec2( ${FACE_UV.eyeU}, ${FACE_UV.mid} - ${FACE_UV.eyeDV} );
    vec2 ee = abs( e1.y ) < abs( e2.y ) ? e1 : e2;
    float ln = exp( - ee.x * ee.x / 0.000022 ) * ( 1.0 - smoothstep( 0.011, 0.017, abs( ee.y ) ) );
    diffuseColor.rgb *= 1.0 - 0.5 * ln * uFaceA.w;
  }
}
#endif`;
export const SKIN_LIP_ROUGH = 'roughnessFactor *= mix( 1.0, 0.5, gLip );';

/** Augen: Irisfarbe, Limbusring, saubere Sklera, Lid-Verschattung, festes Glanzlicht, feuchter Unterlidrand */
export const EYE_PARS_V = 'attribute vec2 aEye; varying vec2 vEye;';
export const EYE_MAIN_V = 'vEye = aEye;';
export const EYE_PARS_F = 'varying vec2 vEye; uniform vec3 uIris; uniform float uCatch;';
export const EYE_COLOR = `
#ifdef USE_MAP
{ float r = min( length( vMapUv - vec2( 0.707, 0.297 ) ), length( vMapUv - vec2( 0.289, 0.707 ) ) );
  float iris = 1.0 - smoothstep( 0.1, 0.116, r ), pupil = 1.0 - smoothstep( 0.034, 0.043, r );
  float lum = dot( diffuseColor.rgb, vec3( 0.3, 0.59, 0.11 ) );
  vec3 ic = uIris * ( 0.3 + 5.0 * lum ) * mix( 1.0, 0.45, smoothstep( 0.082, 0.112, r ) ) * mix( 1.25, 1.0, smoothstep( 0.04, 0.075, r ) );
  vec3 sclera = mix( diffuseColor.rgb, vec3( 0.86, 0.87, 0.9 ), 0.55 );
  diffuseColor.rgb = mix( sclera, mix( ic, diffuseColor.rgb * 0.5, pupil ), iris );
  diffuseColor.rgb *= mix( vec3( 0.34, 0.24, 0.22 ), vec3( 1.0 ), vEye.x ); }
#endif`;
export const EYE_SPEC = `
{ vec3 vn = normalize( vNormal );
  float cl = pow( max( dot( vn, normalize( vec3( -0.2, 0.26, 0.94 ) ) ), 0.0 ), 900.0 ) + 0.35 * pow( max( dot( vn, normalize( vec3( 0.16, -0.1, 0.98 ) ) ), 0.0 ), 2500.0 );
  reflectedLight.directSpecular += vec3( uCatch * cl * smoothstep( 0.35, 0.8, vEye.x ) );
  reflectedLight.directSpecular += vec3( 0.2 * vEye.y * pow( max( vn.z, 0.0 ), 3.0 ) ); }`;

/** Augapfel-Attribute je Basis: x = Lid-Verschattung (1 = frei), y = Nähe zum feuchten Unterlidrand */
export function eyeAttribute(F, eyes) {
  const out = new Float32Array(eyes.n * 2);
  for (let i = 0; i < eyes.n; i++) {
    const left = eyes.P[i * 3] > F.E[0], c = left ? F.eL : F.eR;
    let dx = eyes.P[i * 3] - c[0], dy = eyes.P[i * 3 + 1] - c[1], dz = eyes.P[i * 3 + 2] - c[2]; const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
    const ao = 1 - 0.6 * sm(0.3, 0.68, Math.abs(dx)) - 0.62 * sm(0.04, 0.36, dy) - 0.3 * sm(0.16, 0.4, -dy);
    out[i * 2] = dz > 0 ? clamp(ao, 0, 1) : 0; out[i * 2 + 1] = dz > 0 ? g(dy, -0.25, 0.07) * (1 - sm(0.3, 0.6, Math.abs(dx))) : 0;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Haar-Texturen (Canvas): Strähnen (RGB = Helligkeit, A = Deckung) + Normal-Map; Locken
// ---------------------------------------------------------------------------------------------
function noise1(n, period, r) { const gq = new Float32Array(period); for (let i = 0; i < period; i++) gq[i] = r(); const o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const f = i / n * period, i0 = Math.floor(f), t = f - i0, u = t * t * (3 - 2 * t); o[i] = gq[i0 % period] * (1 - u) + gq[(i0 + 1) % period] * u; } return o; }
function noise2(n, px, py, r) { const gq = new Float32Array(px * py); for (let i = 0; i < gq.length; i++) gq[i] = r(); const o = new Float32Array(n * n);
  for (let y = 0; y < n; y++) { const fy = y / n * py, y0 = Math.floor(fy), ty = fy - y0, uy = ty * ty * (3 - 2 * ty);
    for (let x = 0; x < n; x++) { const fx = x / n * px, x0 = Math.floor(fx), tx = fx - x0, ux = tx * tx * (3 - 2 * tx);
      const a = gq[(y0 % py) * px + (x0 % px)], b = gq[(y0 % py) * px + ((x0 + 1) % px)], c = gq[((y0 + 1) % py) * px + (x0 % px)], d = gq[((y0 + 1) % py) * px + ((x0 + 1) % px)];
      o[y * n + x] = (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy; } } return o; }
function texPair(n, h, alphaFn, lumFn, nStrength) {
  const mk = () => { const c = document.createElement('canvas'); c.width = c.height = n; return c; };
  const c1 = mk(), c2 = mk(), x1 = c1.getContext('2d'), x2 = c2.getContext('2d'), i1 = x1.createImageData(n, n), i2 = x2.createImageData(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x, v = h[i], l = clamp(lumFn(v, x, y), 0, 1) * 255;
    i1.data[i * 4] = i1.data[i * 4 + 1] = i1.data[i * 4 + 2] = l; i1.data[i * 4 + 3] = clamp(alphaFn(v, x, y), 0, 1) * 255;
    const dx = (h[y * n + (x + 1) % n] - h[y * n + (x + n - 1) % n]) * nStrength, dy = (h[((y + 1) % n) * n + x] - h[((y + n - 1) % n) * n + x]) * nStrength, il = 1 / Math.hypot(dx, dy, 1);
    i2.data[i * 4] = (-dx * il * 0.5 + 0.5) * 255; i2.data[i * 4 + 1] = (dy * il * 0.5 + 0.5) * 255; i2.data[i * 4 + 2] = (il * 0.5 + 0.5) * 255; i2.data[i * 4 + 3] = 255;
  }
  x1.putImageData(i1, 0, 0); x2.putImageData(i2, 0, 0);
  return [c1, c2];
}
/** Strähnen entlang v (kachelbar): feine + grobe Streifen, in v leicht variiert */
export function strandCanvases(n = 256) {
  const r = rng(4711), fine = noise2(n, 96, 3, r), mid = noise2(n, 32, 2, r), coarse = noise2(n, 9, 2, r), gap = noise2(n, 48, 4, r);
  const h = new Float32Array(n * n); for (let i = 0; i < h.length; i++) h[i] = fine[i] * 0.5 + mid[i] * 0.3 + coarse[i] * 0.2;
  return texPair(n, h, (v, x, y) => (gap[y * n + x] * 0.45 + fine[y * n + x] * 0.55 - 0.27) / 0.46, (v) => 0.5 + 0.62 * (v - 0.5) * 2, 5.5);
}
/** Locken: runde Büschel */
export function curlCanvases(n = 256) {
  const r = rng(815), a = noise2(n, 22, 22, r), b = noise2(n, 44, 44, r), c = noise2(n, 9, 9, r);
  const h = new Float32Array(n * n); for (let i = 0; i < h.length; i++) h[i] = Math.abs(a[i] - 0.5) * 1.3 + Math.abs(b[i] - 0.5) * 0.7 + c[i] * 0.2;
  return texPair(n, h, (v) => 0.15 + v * 1.9, (v) => 0.38 + v * 1.1, 7.0);
}
void noise1;

// ---------------------------------------------------------------------------------------------
// Frisuren
// ---------------------------------------------------------------------------------------------
/** Kopfhaut einer Basis: Dreiecke, Haaransatz-Maske, Ellipsoid-Näherung (einmal je Basis) */
export function scalpInfo(F, { P, N, skinIndex, headPred, uvEff }) {
  const E = F.E, s = F.s, n = P.length / 3, hv = new Float32Array(n), hx = new Float32Array(n), pn = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    if (!headPred(i)) continue;
    const px = (P[i * 3] - E[0]) / s, py = (P[i * 3 + 1] - E[1]) / s, pz = (P[i * 3 + 2] - E[2]) / s, ax = Math.abs(px);
    pn[i * 3] = px; pn[i * 3 + 1] = py; pn[i * 3 + 2] = pz;
    if (uvEff) { const uv = uvEff(i); if (uv[0] < 0.6 || uv[0] > 0.93) continue; } // nur die Kopf-Insel (ohne Mundraum/Zähne)
    // Haaransatz (Stirn/Schläfen-Kurve, Koteletten vor dem Ohr, hinter dem Ohr bis in den Nacken): hier nur zur Auswahl der
    // Dreiecke – die Kante selbst rechnet der Shader je Pixel (HAIRLINE_GLSL, gleiche Formel) → glatt trotz grobem Netz.
    const zs = -0.05 + 0.05 * sm(0.022, 0.06, py) - 0.062 * sm(-0.012, -0.03, py), hf = 0.061 - 0.004 * Math.exp(-((ax / 0.02) ** 2));
    let h = Math.max(sm(0, 0.012, py - hf + 0.004), sm(0, 0.012, zs - pz + 0.004));
    let hvx = 1; // Anteil je Vertex: Ohrmuschel und Nacken
    if (ax > 0.07 && py < 0.022 && py > -0.06 && pz > -0.135 && pz < -0.058) hvx = 0;
    hvx *= sm(-0.1, -0.078, py);
    h *= hvx; hx[i] = hvx;
    hv[i] = h;
  }
  const tris = [];
  for (let t = 0; t < skinIndex.length; t += 3) { const a = skinIndex[t], b = skinIndex[t + 1], c = skinIndex[t + 2]; if (hv[a] + hv[b] + hv[c] > 0.02 && headPred(a) && headPred(b) && headPred(c)) tris.push(a, b, c); }
  // Ellipsoid (achsparallel, Zentrum x = 0) durch die behaarte Kopfhaut oberhalb der Ohren: A x² + B y² + C z² + D y + E z = 1
  const M = Array.from({ length: 5 }, () => new Float64Array(6));
  for (let i = 0; i < n; i++) { if (hv[i] < 0.5 || pn[i * 3 + 1] < 0.02) continue; const x = pn[i * 3], y = pn[i * 3 + 1], z = pn[i * 3 + 2], row = [x * x, y * y, z * z, y, z];
    for (let a = 0; a < 5; a++) { for (let b = 0; b < 5; b++) M[a][b] += row[a] * row[b]; M[a][5] += row[a]; } }
  for (let a = 0; a < 5; a++) { let p = a; for (let b = a + 1; b < 5; b++) if (Math.abs(M[b][a]) > Math.abs(M[p][a])) p = b; [M[a], M[p]] = [M[p], M[a]];
    for (let b = 0; b < 5; b++) { if (b === a) continue; const f = M[b][a] / (M[a][a] || 1e-12); for (let k = a; k < 6; k++) M[b][k] -= f * M[a][k]; } }
  const q = M.map((row, a) => row[5] / (row[a] || 1e-12));
  let ell = null;
  if (q[0] > 0 && q[1] > 0 && q[2] > 0) { const cy = -q[3] / (2 * q[1]), cz = -q[4] / (2 * q[2]), k = 1 + q[1] * cy * cy + q[2] * cz * cz; ell = { c: [0, cy, cz], r: [Math.sqrt(k / q[0]), Math.sqrt(k / q[1]), Math.sqrt(k / q[2])] }; }
  if (!ell || !(ell.r[0] > 0.05 && ell.r[0] < 0.12 && ell.r[1] > 0.05 && ell.r[1] < 0.16 && ell.r[2] > 0.06 && ell.r[2] < 0.14)) ell = { c: [0, 0.02, -0.085], r: [0.078, 0.098, 0.1] };
  return { hv, hx, pn, tris, ell, P, N };
}

const STYLE = {
  // Kappe: Abstand/Deckung · Cards: Anzahl [voll, lite], Länge [oben, Seite], Breite, Abheben [oben, Seite], Kammrichtung (Pol oder Scheitel)
  buzz: { cap: 0.0022, capA: 0.56, cards: 0 },
  short: { cap: 0.0045, capA: 1, cards: [280, 100], len: [0.04, 0.017], width: 0.015, lift: [0.011, 0.005], pole: [0, 0.12, 1] },
  sidepart: { cap: 0.0045, capA: 1, cards: [300, 110], len: [0.056, 0.02], width: 0.016, lift: [0.012, 0.005], flow: 'part' },
  undercut: { cap: 0.005, capA: 1, sideCap: 0.002, sideA: 1, sideY: 0.05, cards: [240, 90], len: [0.085, 0], width: 0.017, lift: [0.017, 0.012], pole: [0, 0.12, 1], topOnly: true },
  pixie: { cap: 0.005, capA: 1, cards: [320, 120], len: [0.07, 0.04], width: 0.016, lift: [0.012, 0.007], flow: 'part' },
  bun: { cap: 0.004, capA: 1, cards: 0, pole: [0, -0.25, -1], bun: true, capPole: true },
  pony: { cap: 0.004, capA: 1, cards: 0, pole: [0, -0.1, -1], tail: true, capPole: true },
  bob: { cap: 0.005, capA: 1, cards: [420, 150], len: [0.21, 0.16], width: 0.019, lift: [0.011, 0.012], flow: 'part', hang: -0.012, bottom: -0.098, frame: true },
  wavy: { cap: 0.005, capA: 1, cards: [440, 160], len: [0.23, 0.18], width: 0.019, lift: [0.013, 0.015], flow: 'part', hang: -0.004, bottom: -0.112, frame: true, wave: 0.006 },
  curls: { cap: 0.005, capA: 1, shells: [[0.011, 0.72], [0.018, 0.56], [0.025, 0.44]], shellsLite: [[0.014, 0.66], [0.023, 0.48]], curl: true, cards: 0 },
};
/** Haaransatz je Pixel (gleiche Formel wie scalpInfo), p = normierte Kopfkoordinate */
export const HAIRLINE_GLSL = `
float hSm( float a, float b, float x ) { float t = clamp( ( x - a ) / ( b - a ), 0.0, 1.0 ); return t * t * ( 3.0 - 2.0 * t ); }
float hairline( vec3 p ) {
  float zs = -0.05 + 0.05 * hSm( 0.022, 0.06, p.y ) - 0.062 * hSm( -0.012, -0.03, p.y ), hf = 0.061 - 0.004 * exp( - p.x * p.x / 0.0004 );
  return max( hSm( 0.0, 0.012, p.y - hf + 0.004 ), hSm( 0.0, 0.012, zs - p.z + 0.004 ) );
}`;
export const hairUsesCurlTex = (style) => !!(STYLE[style] && STYLE[style].curl);
export const hairStyleKnown = (style) => !!STYLE[style];

/**
 * Frisur als Geometrie im Ruhe-Raum der Figur (Welt), Attribute position/normal/uv/aHair (x = Deckung, y = Card-Rand).
 * rimFn(x,y,z) → true = liegt unter dem Helm und wird weggelassen. `lowY` (optional) = Höhe, unter der Dutt/Zopf sitzen müssen.
 */
export function buildHair(F, SC, style, { lite = false, seed = 1, part = 1, under = null, lowY = null } = {}) {
  const st = STYLE[style]; if (!st) return null;
  const r = rng(seed * 7919 + 13), E = F.E, s = F.s, { hv, hx, pn, tris, ell, P, N } = SC;
  const pos = [], nrm = [], uv = [], ah = [], hd = [];
  let headOf = null; // normierte Kopfkoordinate des gerade erzeugten Eckpunkts (nur Kappe; Cards: weit oben = immer behaart)
  const W = (x, y, z) => [E[0] + x * s, E[1] + y * s, E[2] + z * s];
  const pole = new THREE.Vector3(...(st.pole || [0, 1, 0])); if (st.pole) pole.x *= part; pole.normalize();
  const capPole = st.capPole ? pole : new THREE.Vector3(0, 0.92, -0.38).normalize();
  const ax1 = new THREE.Vector3(1, 0, 0).cross(capPole).normalize(), ax2 = new THREE.Vector3().crossVectors(capPole, ax1);
  const tmp = new THREE.Vector3();
  const polar = (i) => { tmp.set(pn[i * 3] / ell.r[0], (pn[i * 3 + 1] - ell.c[1]) / ell.r[1], (pn[i * 3 + 2] - ell.c[2]) / ell.r[2]).normalize(); return [Math.atan2(tmp.dot(ax1), tmp.dot(ax2)), Math.acos(clamp(tmp.dot(capPole), -1, 1))]; };
  const tri = (a, b, c, na, nb, nc, ua, ub, uc, aa, ab, ac) => { pos.push(...a, ...b, ...c); nrm.push(...na, ...nb, ...nc); uv.push(...ua, ...ub, ...uc); ah.push(...aa, ...ab, ...ac);
    if (headOf) hd.push(...headOf[0], ...headOf[1], ...headOf[2]); else hd.push(0, 1, -1, 0, 1, -1, 0, 1, -1); };
  const hidden = (p) => under && under(p[0], p[1], p[2]);
  // --- Kappe(n) aus der Kopfhaut
  const capLayer = (off, alpha, uScale, vScale, sideOff, sideA, sideY) => {
    const vert = (i) => { const side = sideOff !== undefined ? sm(sideY + 0.012, sideY - 0.006, pn[i * 3 + 1] + 0.35 * Math.max(0, pn[i * 3 + 2] + 0.02)) : 0; const o = (off + (sideOff - off || 0) * side) * s * (0.12 + 0.88 * sm(0, 0.9, hv[i]));
      return { p: [P[i * 3] + N[i * 3] * o, P[i * 3 + 1] + N[i * 3 + 1] * o, P[i * 3 + 2] + N[i * 3 + 2] * o], n: [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]], a: hx[i] * (alpha + ((sideA ?? alpha) - alpha) * side), pl: polar(i), h: [pn[i * 3], pn[i * 3 + 1], pn[i * 3 + 2]] }; };
    for (let t = 0; t < tris.length; t += 3) {
      const A = vert(tris[t]), B = vert(tris[t + 1]), C = vert(tris[t + 2]);
      if (hidden(A.p) || hidden(B.p) || hidden(C.p)) continue;
      if (under && Math.max(A.h[2], B.h[2], C.h[2]) > -0.078) continue; // unter dem Helm keine Schläfen-/Koteletten-Reste
      const ph = [A.pl[0], B.pl[0], C.pl[0]]; for (let k = 1; k < 3; k++) { if (ph[k] - ph[0] > Math.PI) ph[k] -= 2 * Math.PI; else if (ph[k] - ph[0] < -Math.PI) ph[k] += 2 * Math.PI; }
      headOf = [A.h, B.h, C.h];
      tri(A.p, B.p, C.p, A.n, B.n, C.n, [ph[0] / (2 * Math.PI) * uScale, A.pl[1] * vScale], [ph[1] / (2 * Math.PI) * uScale, B.pl[1] * vScale], [ph[2] / (2 * Math.PI) * uScale, C.pl[1] * vScale], [A.a, 0], [B.a, 0], [C.a, 0]);
    }
    headOf = null;
  };
  if (st.curl) { capLayer(st.cap, 1, 9, 2.6); for (const [o, a] of (lite ? st.shellsLite : st.shells)) capLayer(o, a, 9 + o * 40, 2.6 + o * 12); }
  else { const stub = st.capA < 1 || st.sideCap !== undefined; capLayer(st.cap, st.capA, stub ? 13 : 7, stub ? 5.5 : 0.9, st.sideCap, st.sideA, st.sideY); }
  // --- Cards
  const R = ell.r, C0 = ell.c, rm = (R[0] + R[1] + R[2]) / 3;
  const onEll = (p, lift) => { tmp.set(p.x / R[0], (p.y - C0[1]) / R[1], (p.z - C0[2]) / R[2]); const l = tmp.length() || 1, k = (1 + lift / rm) / l; p.set(tmp.x * k * R[0], C0[1] + tmp.y * k * R[1], C0[2] + tmp.z * k * R[2]); return p; };
  const outN = (p, t) => t.set(p.x / (R[0] * R[0]), (p.y - C0[1]) / (R[1] * R[1]), (p.z - C0[2]) / (R[2] * R[2])).normalize();
  const card = (pts, width, a0, a1, u0, uw, vLen) => {
    const m = pts.length, d = new THREE.Vector3(), sd = new THREE.Vector3(), no = new THREE.Vector3(), L = [], Rr = [], NN = [], NL = [], NR = [];
    for (let j = 0; j < m; j++) {
      d.subVectors(pts[Math.min(j + 1, m - 1)], pts[Math.max(j - 1, 0)]).normalize(); outN(pts[j], no); sd.crossVectors(d, no);
      if (sd.lengthSq() < 1e-6) sd.set(1, 0, 0); sd.normalize(); no.crossVectors(sd, d).normalize();
      const w = width * 0.5 * (1 - 0.35 * (j / (m - 1)) ** 2);
      const l = pts[j].clone().addScaledVector(sd, -w).addScaledVector(no, -w * 0.18), rr = pts[j].clone().addScaledVector(sd, w).addScaledVector(no, -w * 0.18);
      L.push(W(l.x, l.y, l.z)); Rr.push(W(rr.x, rr.y, rr.z)); NN.push([no.x, no.y, no.z]);
      NL.push([no.x - sd.x * 0.45, no.y - sd.y * 0.45, no.z - sd.z * 0.45]); NR.push([no.x + sd.x * 0.45, no.y + sd.y * 0.45, no.z + sd.z * 0.45]);
    }
    for (let j = 0; j < m - 1; j++) {
      if (hidden(L[j]) || hidden(Rr[j]) || hidden(L[j + 1]) || hidden(Rr[j + 1])) continue;
      const v0 = j / (m - 1) * vLen, v1 = (j + 1) / (m - 1) * vLen, al0 = (j === 0 ? 0.55 : 1) * (a0 + (a1 - a0) * (j / (m - 1)) ** 2), al1 = a0 + (a1 - a0) * ((j + 1) / (m - 1)) ** 2;
      tri(L[j], Rr[j], L[j + 1], NL[j], NR[j], NL[j + 1], [u0, v0], [u0 + uw, v0], [u0, v1], [al0, -1], [al0, 1], [al1, -1]);
      tri(Rr[j], Rr[j + 1], L[j + 1], NR[j], NR[j + 1], NL[j + 1], [u0 + uw, v0], [u0 + uw, v1], [u0, v1], [al0, 1], [al1, 1], [al1, -1]);
    }
  };
  const nCards = st.cards ? st.cards[lite ? 1 : 0] : 0;
  if (nCards) {
    // Wurzeln flächengewichtet auf der Kopfhaut
    const areas = [], cum = []; let total = 0; const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let t = 0; t < tris.length; t += 3) { a.fromArray(pn, tris[t] * 3); b.fromArray(pn, tris[t + 1] * 3); c.fromArray(pn, tris[t + 2] * 3);
      const hm = Math.min(hv[tris[t]], hv[tris[t + 1]], hv[tris[t + 2]]); const ar = hm > 0.6 ? b.sub(a).cross(c.sub(a)).length() : 0; areas.push(ar); total += ar; cum.push(total); }
    const p = new THREE.Vector3(), dir = new THREE.Vector3(), u = new THREE.Vector3(), no = new THREE.Vector3(), sd = new THREE.Vector3();
    let made = 0, guard = 0;
    while (made < nCards && guard++ < nCards * 30) {
      const x = r() * total; let lo = 0, hi = cum.length - 1; while (lo < hi) { const md = (lo + hi) >> 1; if (cum[md] < x) lo = md + 1; else hi = md; }
      const t = lo * 3; let u1 = r(), u2 = r(); if (u1 + u2 > 1) { u1 = 1 - u1; u2 = 1 - u2; }
      a.fromArray(pn, tris[t] * 3); b.fromArray(pn, tris[t + 1] * 3); c.fromArray(pn, tris[t + 2] * 3);
      p.copy(a).addScaledVector(b.sub(a), u1).addScaledVector(c.sub(a), u2);
      const topness = sm(0.035, 0.075, p.y);
      if (st.topOnly && r() > sm(st.sideY - 0.004, st.sideY + 0.014, p.y - 0.35 * Math.max(0, -p.z - 0.02) * 0)) continue;
      let len = (st.len[1] + (st.len[0] - st.len[1]) * topness) * (0.8 + 0.4 * r());
      if (len < 0.008) continue;
      const lift0 = st.lift[1] + (st.lift[0] - st.lift[1]) * topness, segs = len > 0.1 ? (lite ? 6 : 8) : len > 0.05 ? (lite ? 4 : 6) : (lite ? 3 : 4), seg = len / segs;
      const pts = []; let hanging = false, phase = r() * 6.28, lat = 0;
      onEll(p, lift0 * (0.75 + 0.5 * r()));
      const liftR = lift0 * (0.75 + 0.5 * r()); let ok = true;
      for (let j = 0; j <= segs; j++) {
        pts.push(p.clone());
        // Kammrichtung: Meridian vom Pol weg (im Ellipsoid-Raum), vorn optional hoch-/seitwärts
        u.set(p.x / R[0], (p.y - C0[1]) / R[1], (p.z - C0[2]) / R[2]).normalize();
        dir.copy(u).multiplyScalar(u.dot(pole)).sub(pole); if (dir.lengthSq() < 1e-5) dir.set(r() - 0.5, 0, r() - 0.5); dir.normalize(); dir.set(dir.x * R[0], dir.y * R[1], dir.z * R[2]).normalize();
        outN(p, no);
        if (st.flow === 'part') { // vom Scheitel seitlich weg und nach unten/hinten
          const sg2 = Math.tanh((p.x - part * 0.024) / 0.006), fr = sm(-0.05, -0.01, p.z) * sm(0.02, 0.05, p.y); dir.set(sg2, -0.55 + 0.5 * fr, -0.18 - 0.6 * fr); dir.addScaledVector(no, -dir.dot(no)); if (dir.lengthSq() < 1e-5) dir.set(sg2, -0.2, 0); dir.normalize(); }
        if (st.hang !== undefined && (hanging || p.y < st.hang)) {
          if (!hanging) { hanging = true; lat = Math.hypot(p.x, p.z - C0[2]); }
          dir.set(0, -1, 0); const k = sm(st.bottom + 0.05, st.bottom, p.y); dir.x -= Math.sign(p.x) * 0.3 * k; dir.normalize();
        }
        p.addScaledVector(dir, seg);
        if (st.wave) { sd.crossVectors(dir, no).normalize(); const ph = phase + (j + 1) * 1.15; p.addScaledVector(sd, st.wave * Math.sin(ph) * Math.min(1, (j + 1) / 3)).addScaledVector(no, st.wave * 0.6 * Math.cos(ph * 0.9) * Math.min(1, (j + 1) / 3)); }
        if (!hanging) onEll(p, liftR * (st.topOnly ? 1 - 0.5 * (j / segs) : 1));
        else { // hängend: außerhalb von Kopf/Hals bleiben
          const rad = Math.hypot(p.x, p.z - C0[2]), minR = Math.max(lat * (0.9 + 0.1 * sm(st.bottom, st.hang, p.y)), 0.07 + liftR * 0.5); if (rad < minR) { const k = minR / (rad || 1); p.x *= k; p.z = C0[2] + (p.z - C0[2]) * k; } }
        if (st.frame && p.z > -0.052 && p.y < 0.062) { // Gesicht frei lassen: Haare rahmen das Gesicht seitlich
          const need = 0.071 + liftR * 0.6 + 0.012 * sm(0.062, 0.02, p.y) - 0.01 * sm(-0.03, -0.09, p.y); if (Math.abs(p.x) < need) { if (p.z > 0.0) p.z = Math.min(p.z, 0.0); p.x = (p.x < 0 || (p.x === 0 && part < 0) ? -1 : 1) * need; } }
        if (!st.frame && !st.topOnly && p.z > F.mz - 0.07 && p.y < 0.052 && Math.abs(p.x) < 0.062) { ok = j >= 2; pts.length = Math.max(2, pts.length); break; } // nicht ins Gesicht
        if (st.bottom !== undefined && p.y < st.bottom) { pts.push(p.clone()); break; }
      }
      if (!ok || pts.length < 3) continue;
      const long = st.hang !== undefined;
      card(pts, st.width * (lite ? 1.5 : 1) * (0.8 + 0.4 * r()), 0.9, long ? 0.3 : 0.24, r(), 0.3 + 0.16 * r(), Math.max(0.35, len * (long ? 4.5 : 7)));
      made++;
    }
  }
  // --- Dutt / Zopf
  if (st.bun || st.tail) {
    const lowN = lowY !== null ? (lowY - E[1]) / s : null;
    const tieDir = new THREE.Vector3(0, st.bun ? 0.05 : 0.2, -1).normalize(); const tie = new THREE.Vector3(0, C0[1], C0[2]).addScaledVector(tieDir, 0.05); onEll(tie, 0.004);
    const br = st.bun ? 0.031 : 0.014;
    if (lowN !== null && tie.y + br > lowN) { tie.y = lowN - br - 0.002; tie.z = Math.min(tie.z, C0[2] - R[2] * 0.72); }
    const bc = tie.clone().addScaledVector(tieDir, br * 0.62);
    const SU = lite ? 10 : 16, SV = lite ? 7 : 10, sc = st.bun ? [1.12, 0.92, 0.86] : [1, 0.8, 1];
    const sp = (iu, iv) => { const th = iv / SV * Math.PI, ph = iu / SU * Math.PI * 2, d = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
      const wob = 1 + 0.05 * Math.sin(ph * 3 + th * 5); return { p: W(bc.x + d[0] * br * sc[0] * wob, bc.y + d[1] * br * sc[1] * wob, bc.z + d[2] * br * sc[2] * wob), n: d, uv: [iu / SU * 3 + iv / SV * 1.5, iv / SV * 0.6] }; };
    for (let iv = 0; iv < SV; iv++) for (let iu = 0; iu < SU; iu++) { const A = sp(iu, iv), B = sp(iu + 1, iv), C = sp(iu, iv + 1), D = sp(iu + 1, iv + 1);
      tri(A.p, B.p, C.p, A.n, B.n, C.n, A.uv, B.uv, C.uv, [1, 0], [1, 0], [1, 0]); tri(B.p, D.p, C.p, B.n, D.n, C.n, B.uv, D.uv, C.uv, [1, 0], [1, 0], [1, 0]); }
    if (st.tail) {
      const nT = lite ? 6 : 12, tl = lowN !== null ? 0.11 : 0.17;
      for (let k = 0; k < nT; k++) {
        const an = k / nT * Math.PI * 2, ox = Math.cos(an) * 0.011, oz = Math.sin(an) * 0.008, pts = [], m = 8;
        for (let j = 0; j <= m; j++) { const t = j / m; pts.push(new THREE.Vector3(bc.x + ox * (1 + 0.9 * Math.sin(t * Math.PI)) + 0.004 * Math.sin(t * 5 + k), bc.y + 0.006 * Math.sin(t * Math.PI) - tl * t * t * 0.55 - tl * 0.45 * t, bc.z - 0.03 * Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5) + oz * (1 + t) - 0.012 * t)); }
        const L = [], Rr = [], NN = [], d = new THREE.Vector3(), sd = new THREE.Vector3(), no = new THREE.Vector3();
        for (let j = 0; j <= m; j++) { d.subVectors(pts[Math.min(j + 1, m)], pts[Math.max(j - 1, 0)]).normalize(); no.set(Math.cos(an), 0.15, Math.sin(an) - 0.3).normalize(); sd.crossVectors(d, no).normalize(); no.crossVectors(sd, d).normalize();
          const w = 0.011 * (1 - 0.55 * (j / m) ** 2.2); const l = pts[j].clone().addScaledVector(sd, -w), rr = pts[j].clone().addScaledVector(sd, w); L.push(W(l.x, l.y, l.z)); Rr.push(W(rr.x, rr.y, rr.z)); NN.push([no.x, no.y, no.z]); }
        const u0 = r(), uw = 0.2;
        for (let j = 0; j < m; j++) { const v0 = j / m * 1.1, v1 = (j + 1) / m * 1.1, a0 = 1 - 0.5 * (j / m) ** 2, a1 = 1 - 0.5 * ((j + 1) / m) ** 2;
          tri(L[j], Rr[j], L[j + 1], NN[j], NN[j], NN[j + 1], [u0, v0], [u0 + uw, v0], [u0, v1], [a0, -0.8], [a0, 0.8], [a1, -0.8]);
          tri(Rr[j], Rr[j + 1], L[j + 1], NN[j], NN[j + 1], NN[j + 1], [u0 + uw, v0], [u0 + uw, v1], [u0, v1], [a0, 0.8], [a1, 0.8], [a1, -0.8]); }
      }
    }
  }
  if (!pos.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setAttribute('aHair', new THREE.Float32BufferAttribute(ah, 2)); geo.setAttribute('aHead', new THREE.Float32BufferAttribute(hd, 3));
  return geo;
}
