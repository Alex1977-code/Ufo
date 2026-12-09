// WebGPU-Bildpipeline (F4) – TSL-Gegenstück zur EffectComposer-Kette in js/engine.js:
//
//   Stufe A (interne Auflösung, lineares HDR → sRGB):
//     Szenen-Pass (MRT: Farbe [+ Normale, + Spiegelmaske]) → GTAO (+ Entrauschen) → SSR → Bloom (weiches Knie,
//     nur HDR-Spitzen) → Belichtung → Tonemapping (AgX/ACES/Neutral) → sRGB   ⇒ Zwischenziel „ldr“
//   Stufe B (Ausgabeauflösung):
//     temporal: TSR-Auflösung (Halton-Jitter aus engine.js, History in Ausgabeauflösung, Reprojektion aus Tiefe +
//               Kameramatrizen, YCoCg-Varianz-Clipping, Catmull-Rom-History) → RCAS + Farbstimmung + Vignette/Korn
//     räumlich: Kantenrekonstruktion + RCAS (FSR1-artig) + Farbstimmung + Vignette/Korn
//
// Die Uniform-Knoten tragen dieselben Namen wie die GLSL-Uniforms in engine.js; engine.js schreibt nur `.value`
// und merkt daher vom anderen Backend nichts (siehe Fassade in Engine.initGpu()).
import * as THREE from 'three';
import {
  pass, mrt, output, transformedNormalView, metalness, roughness, renderOutput, texture, uniform, uv,
  vec2, vec3, vec4, float, Fn, If, clamp, mix, max, min, dot, pow, smoothstep, sqrt, abs, floor, fract, sin, exp,
  length, normalize, select, step, screenCoordinate, ivec2, QuadMesh, NodeMaterial,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';

const V2 = () => new THREE.Vector2(1, 1), V3 = (x = 0) => new THREE.Vector3(x, x, x);

const toYCoCg = (c) => vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25)));
const fromYCoCg = (c) => vec3(c.x.add(c.y).sub(c.z), c.x.add(c.z), c.x.sub(c.y).sub(c.z));
// Ganzzahliges Laden eines Texels (textureLoad): ohne Sampler und ohne UV-Matrix
const load = (tex, ic) => tex.uv(ic).setSampler(false).setUpdateMatrix(false);
const luma = (c) => dot(c, vec3(0.299, 0.587, 0.114));

export class GpuPipeline {
  constructor(renderer) {
    this.renderer = renderer;
    // Abschluss (beide Wege): Schärfe, Farbstimmung, Vignette, Filmkorn
    this.finalU = {
      srcSize: uniform(V2()), dstSize: uniform(V2()), sharpness: uniform(0.5), enabled: uniform(1), time: uniform(0),
      vignette: uniform(0.35), grain: uniform(0.025),
      gOn: uniform(0), gLift: uniform(V3()), gGamma: uniform(V3(1)), gGain: uniform(V3(1)), gSat: uniform(1), gCon: uniform(0),
      gShadowTint: uniform(V3()), gHighTint: uniform(V3()),
    };
    // Temporale Auflösung
    this.tsrU = {
      srcSize: uniform(V2()), dstSize: uniform(V2()), jitter: uniform(new THREE.Vector2()),
      curInvVP: uniform(new THREE.Matrix4()), prevVP: uniform(new THREE.Matrix4()), historyValid: uniform(0), maxAccum: uniform(12),
    };
    this.exposure = uniform(1);
    const hf = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
    this.ldr = new THREE.RenderTarget(2, 2, hf);
    this.history = [new THREE.RenderTarget(2, 2, hf), new THREE.RenderTarget(2, 2, hf)];
    this.idx = 0;
    this.quad = new QuadMesh();
    this.iw = 2; this.ih = 2; this.ow = 2; this.oh = 2;
    this.cfg = null; this.key = '';
    this.graph = null; // { matA, scenePass, ao, ssr, bloom }
    this.depthTex = texture(new THREE.DepthTexture(2, 2)); // wird je Graph auf die Tiefe des Szenen-Passes gesetzt
    this._dummyDepth = this.depthTex.value;
    this.buildOutputStage();
  }

  // ---------- Stufe B ----------
  grade(c) {
    const U = this.finalU;
    const g = Fn(() => {
      const x = clamp(c, 0.0, 1.0).toVar();
      x.assign(U.gGain.mul(x.add(U.gLift.mul(x.oneMinus()))));
      x.assign(pow(max(x, vec3(0.0)), vec3(1.0).div(U.gGamma)));
      x.assign(mix(x, x.mul(x).mul(vec3(3.0).sub(x.mul(2.0))), U.gCon));
      const l = dot(x, vec3(0.2126, 0.7152, 0.0722)).toVar();
      x.assign(mix(vec3(l), x, U.gSat));
      const lw = smoothstep(0.0, 1.0, l).toVar();
      x.addAssign(U.gShadowTint.mul(lw.oneMinus().mul(lw.oneMinus())).add(U.gHighTint.mul(lw.mul(lw))));
      return clamp(x, 0.0, 1.0);
    })();
    return mix(c, g, U.gOn);
  }

  // Farbstimmung → Vignette → Filmkorn (Ausgabeauflösung)
  finish(c) {
    const U = this.finalU;
    const d = uv().sub(0.5);
    const hash = fract(sin(dot(screenCoordinate.xy, vec2(12.9898, 78.233)).add(U.time)).mul(43758.5453));
    const col = this.grade(c).mul(float(1.0).sub(U.vignette.mul(dot(d, d)).mul(1.6))).add(hash.sub(0.5).mul(U.grain));
    return vec4(col, 1.0);
  }

  buildOutputStage() {
    const U = this.finalU, T = this.tsrU;
    // --- räumlich: Kantenrekonstruktion + RCAS (wie SuperResShader) ---
    const ldrT = texture(this.ldr.texture);
    this.spatialMat = new NodeMaterial();
    this.spatialMat.name = 'AEGIS.SuperRes';
    this.spatialMat.fragmentNode = Fn(() => {
      const vUv = uv();
      const px = vec2(1.0).div(U.srcSize).toVar();
      const tap = (p) => ldrT.uv(p).rgb;
      const c = tap(vUv).toVar();
      const n = tap(vUv.add(vec2(0.0, px.y))).toVar(), s = tap(vUv.sub(vec2(0.0, px.y))).toVar();
      const e = tap(vUv.add(vec2(px.x, 0.0))).toVar(), w = tap(vUv.sub(vec2(px.x, 0.0))).toVar();
      const grad = vec2(luma(e).sub(luma(w)), luma(n).sub(luma(s))).toVar();
      const g = length(grad).toVar();
      const dir = normalize(vec2(grad.y.negate(), grad.x).add(vec2(1e-6, 0.0))).mul(px).mul(0.75).toVar();
      const along = tap(vUv.add(dir)).add(tap(vUv.sub(dir))).add(c.mul(2.0)).mul(0.25);
      const rec = select(g.greaterThan(0.02), along, c).toVar();
      const mn = min(min(n, s), min(min(e, w), c)).toVar();
      const mx = max(max(n, s), max(max(e, w), c)).toVar();
      const amp = sqrt(clamp(min(mn, vec3(1.0).sub(mx)).div(max(mx, vec3(1e-4))), 0.0, 1.0));
      const wgt = amp.negate().mul(mix(float(0.125), float(0.2), U.sharpness)).toVar();
      const sharp = clamp(rec.add(n.add(s).add(e).add(w).mul(wgt)).div(wgt.mul(4.0).add(1.0)), mn, mx);
      const up = mix(rec, sharp, clamp(U.sharpness.mul(1.4), 0.0, 1.0));
      return this.finish(mix(c, up, step(0.5, U.enabled)));
    })();

    // --- temporal: Akkumulation in Ausgabeauflösung (wie TSRResolveShader) ---
    const histT = texture(this.history[0].texture);
    const depthT = this.depthTex;
    this.histTex = histT;
    const historyCR = (huv) => {
      const sp = huv.mul(T.dstSize).toVar();
      const t1 = floor(sp.sub(0.5)).add(0.5).toVar();
      const f = sp.sub(t1).toVar();
      const w0 = f.mul(float(-0.5).add(f.mul(float(1.0).sub(f.mul(0.5))))).toVar();
      const w1 = float(1.0).add(f.mul(f).mul(float(-2.5).add(f.mul(1.5)))).toVar();
      const w2 = f.mul(float(0.5).add(f.mul(float(2.0).sub(f.mul(1.5))))).toVar();
      const w3 = f.mul(f).mul(float(-0.5).add(f.mul(0.5))).toVar();
      const w12 = w1.add(w2).toVar();
      const t0 = t1.sub(1.0).div(T.dstSize).toVar(), t3 = t1.add(2.0).div(T.dstSize).toVar(), t12 = t1.add(w2.div(w12)).div(T.dstSize).toVar();
      const r = histT.uv(vec2(t12.x, t0.y)).mul(w12.x.mul(w0.y))
        .add(histT.uv(vec2(t0.x, t12.y)).mul(w0.x.mul(w12.y)))
        .add(histT.uv(t12).mul(w12.x.mul(w12.y)))
        .add(histT.uv(vec2(t3.x, t12.y)).mul(w3.x.mul(w12.y)))
        .add(histT.uv(vec2(t12.x, t3.y)).mul(w12.x.mul(w3.y)));
      const ws = w12.x.mul(w0.y).add(w0.x.mul(w12.y)).add(w12.x.mul(w12.y)).add(w3.x.mul(w12.y)).add(w12.x.mul(w3.y));
      return max(r.div(ws), vec4(0.0));
    };
    this.resolveMat = new NodeMaterial();
    this.resolveMat.name = 'AEGIS.TSRResolve';
    this.resolveMat.fragmentNode = Fn(() => {
      const vUv = uv();
      // Jitter kommt in GL-Konvention (y nach oben) aus engine.js; UV-Raum hier: y nach unten
      const jUv = vec2(T.jitter.x, T.jitter.y.negate()).div(T.srcSize).toVar();
      const srcPos = vUv.add(jUv).mul(T.srcSize).sub(0.5).toVar();
      const base = floor(srcPos.add(0.5)).toVar();
      const scaleOut = T.dstSize.div(T.srcSize).toVar();
      const sum = vec3(0.0).toVar(), m1 = vec3(0.0).toVar(), m2 = vec3(0.0).toVar();
      const wsum = float(0.0).toVar(), wMax = float(0.0).toVar();
      const dMin = float(2.0).toVar(), dUv = base.add(0.5).div(T.srcSize).toVar();
      for (let y = -1; y <= 1; y++) {
        for (let x = -1; x <= 1; x++) {
          const idx = base.add(vec2(x, y)).toVar();
          const suv = idx.add(0.5).div(T.srcSize).toVar();
          // Texelmitten → ganzzahliges Laden statt gefiltertem Abtasten (gleiches Ergebnis, billiger)
          const ic = ivec2(clamp(idx, vec2(0.0), T.srcSize.sub(1.0))).toVar();
          const c = toYCoCg(load(ldrT, ic).rgb).toVar();
          const d = idx.sub(srcPos).mul(scaleOut).toVar();
          const w = exp(dot(d, d).mul(-2.29)).toVar();
          sum.addAssign(c.mul(w)); wsum.addAssign(w); wMax.assign(max(wMax, w));
          m1.addAssign(c); m2.addAssign(c.mul(c));
          if (x * y !== 0 || (x === 0 && y === 0)) { // nächstliegende Tiefe (Kreuz-X) für den Bewegungsvektor
            const z = load(depthT, ic).x.toVar();
            If(z.lessThan(dMin), () => { dMin.assign(z); dUv.assign(suv); });
          }
        }
      }
      const cur = sum.div(max(wsum, 1e-5)).toVar();
      // Bewegungsvektor aus Tiefe + Kameramatrizen (WebGPU: NDC-z = Tiefe 0..1, UV-y nach unten)
      const sUv = dUv.sub(jUv).toVar();
      const wp0 = T.curInvVP.mul(vec4(sUv.x.mul(2.0).sub(1.0), float(1.0).sub(sUv.y.mul(2.0)), min(dMin, 1.0), 1.0)).toVar();
      const pc = T.prevVP.mul(wp0.div(wp0.w)).toVar();
      const pn = pc.xy.div(max(abs(pc.w), 1e-6)).toVar();
      const prevUv = vec2(pn.x.mul(0.5).add(0.5), float(0.5).sub(pn.y.mul(0.5))).toVar();
      const motion = sUv.sub(prevUv).toVar();
      const hUv = vUv.sub(motion).toVar();
      const valid = T.historyValid.mul(step(0.0, pc.w)).mul(step(0.0, hUv.x)).mul(step(hUv.x, 1.0)).mul(step(0.0, hUv.y)).mul(step(hUv.y, 1.0)).toVar();
      const hist = historyCR(hUv).toVar();
      const h = toYCoCg(hist.rgb).toVar();
      const accum = hist.a.mul(valid).toVar();
      // Varianz-Clipping
      const mean = m1.div(9.0).toVar();
      const sigma = sqrt(max(m2.div(9.0).sub(mean.mul(mean)), vec3(0.0))).toVar();
      const mpx = length(motion.mul(T.dstSize)).toVar();
      const gamma = mix(float(1.25), float(0.85), clamp(mpx.div(6.0), 0.0, 1.0));
      const bmn = mean.sub(sigma.mul(gamma)).toVar(), bmx = mean.add(sigma.mul(gamma)).toVar();
      const bc = bmx.add(bmn).mul(0.5).toVar(), be = bmx.sub(bmn).mul(0.5).add(1e-4).toVar();
      const bv = h.sub(bc).toVar();
      const ba = abs(bv.div(be)).toVar();
      const bm = max(ba.x, max(ba.y, ba.z)).toVar();
      const hc = select(bm.greaterThan(1.0), bc.add(bv.div(bm)), h).toVar();
      // Starke Korrektur = Verdeckung/bewegtes Objekt → History schneller verwerfen
      const rej = clamp(length(hc.sub(h)).mul(6.0), 0.0, 1.0);
      accum.mulAssign(float(1.0).sub(rej.mul(0.8)));
      accum.assign(min(accum, mix(T.maxAccum, float(3.0), clamp(mpx.div(24.0), 0.0, 1.0))));
      const alpha = wMax.div(accum.add(wMax));
      const res = select(valid.greaterThan(0.5), mix(hc, cur, alpha), cur);
      return vec4(max(fromYCoCg(res), vec3(0.0)), min(accum.add(wMax), T.maxAccum));
    })();

    // --- temporal: RCAS + Abschluss (wie TSRFinalShader) ---
    const curT = texture(this.history[1].texture);
    this.curTex = curT;
    this.finalMat = new NodeMaterial();
    this.finalMat.name = 'AEGIS.TSRFinal';
    this.finalMat.fragmentNode = Fn(() => {
      const pc = floor(screenCoordinate.xy).toVar();
      const tap = (dx, dy) => load(curT, ivec2(clamp(pc.add(vec2(dx, dy)), vec2(0.0), U.dstSize.sub(1.0)))).rgb;
      const c = tap(0, 0).toVar();
      const n = tap(0, 1).toVar(), s = tap(0, -1).toVar();
      const e = tap(1, 0).toVar(), w = tap(-1, 0).toVar();
      const mn = min(min(n, s), min(min(e, w), c)).toVar();
      const mx = max(max(n, s), max(max(e, w), c)).toVar();
      const amp = sqrt(clamp(min(mn, vec3(1.0).sub(mx)).div(max(mx, vec3(1e-4))), 0.0, 1.0));
      const wgt = amp.negate().mul(mix(float(0.04), float(0.2), U.sharpness)).toVar();
      const col = clamp(c.add(n.add(s).add(e).add(w).mul(wgt)).div(wgt.mul(4.0).add(1.0)), mn, mx);
      return this.finish(mix(c, col, clamp(U.sharpness.mul(1.6), 0.0, 1.0)));
    })();
    for (const m of [this.spatialMat, this.resolveMat, this.finalMat]) { m.depthTest = false; m.depthWrite = false; }
  }

  // ---------- Stufe A ----------
  /** cfg: { scene, camera, temporal, ao: 'off'|'low'|'high', ssr: bool, ssrOpacity, ssrMaxDistance, ssrThickness, bloom: bool, toneMapping } */
  configure(cfg) {
    const key = [cfg.scene?.uuid, cfg.camera?.uuid, cfg.camera?.isPerspectiveCamera, cfg.temporal, cfg.ao, cfg.ssr, cfg.bloom, cfg.toneMapping].join('|');
    this.cfg = cfg;
    if (key !== this.key) { this.key = key; this.buildGraph(); }
    const g = this.graph;
    if (g?.ssr) {
      g.ssr.opacity.value = typeof cfg.ssrOpacity === 'number' ? cfg.ssrOpacity : 0.5;
      g.ssr.maxDistance.value = typeof cfg.ssrMaxDistance === 'number' ? cfg.ssrMaxDistance : 180;
      g.ssr.thickness.value = typeof cfg.ssrThickness === 'number' ? cfg.ssrThickness : 0.018;
    }
  }

  disposeGraph() {
    const g = this.graph;
    if (!g) return;
    this.graph = null;
    this.depthTex.value = this._dummyDepth;
    for (const n of [g.bloom, g.ao, g.ssr, g.scenePass]) { try { n?.dispose?.(); } catch { /* */ } }
    try { g.matA.dispose(); } catch { /* */ }
  }

  buildGraph() {
    this.disposeGraph();
    const cfg = this.cfg;
    if (!cfg?.scene || !cfg.camera) return;
    const { scene, camera } = cfg;
    const aoOn = cfg.ao === 'low' || cfg.ao === 'high', ssrOn = !!cfg.ssr;
    // TSR glättet selbst; AO/SSR brauchen unaufgelöste Tiefe/Normalen → MSAA nur im reinen räumlichen Weg
    const samples = !cfg.temporal && !aoOn && !ssrOn ? 4 : 0;
    const sp = pass(scene, camera, { samples });
    if (aoOn || ssrOn) {
      const targets = { output, normal: transformedNormalView };
      // Spiegelmaske je Pixel aus Rauheit/Metall (wie SceneSSRPass.maskFor, dort je Material)
      if (ssrOn) targets.mask = vec4(clamp(float(0.5).sub(roughness).div(0.45), 0.0, 1.0).mul(float(0.55).add(metalness.mul(0.45))), 0.0, 0.0, 1.0);
      sp.setMRT(mrt(targets));
    }
    let color = sp.getTextureNode('output');
    const depthT = sp.getTextureNode('depth');
    const g = { scenePass: sp, ao: null, ssr: null, bloom: null, matA: null };
    let hdr = color.rgb;
    if (ssrOn) {
      const normalT = sp.getTextureNode('normal');
      const s = ssr(color, depthT, normalT, sp.getTextureNode('mask'), camera); // SSRNode liest .r der Maskentextur
      s.resolutionScale = 1;
      // Schrittzahl wie SceneSSRPass (40 % der Diagonale, 96…320) statt der vollen Diagonale
      const setSize = s.setSize.bind(s);
      s.setSize = (w, h) => { setSize(w, h); s._maxStep.value = Math.round(Math.min(320, Math.max(96, Math.hypot(w, h) * 0.4))); };
      s._ssrRenderTarget.texture.type = THREE.HalfFloatType; // HDR-Spiegelungen (Vorgabe wäre 8 Bit)
      s._ssrRenderTarget.texture.minFilter = s._ssrRenderTarget.texture.magFilter = THREE.LinearFilter;
      g.ssr = s;
      hdr = mix(hdr, s.rgb, clamp(s.a, 0.0, 1.0));
    }
    if (aoOn) {
      const normalT = sp.getTextureNode('normal');
      const a = ao(depthT, normalT, camera);
      a.radius.value = 1.8; a.distanceExponent.value = 1.5; a.thickness.value = 2.5; a.distanceFallOff.value = 1; a.scale.value = 1.6;
      a.SAMPLES.value = cfg.ao === 'high' ? 16 : 8;
      a.aegisScale = cfg.ao === 'high' ? 1 : 0.5; // „Niedrig“: halbe Auflösung
      const upd = a.updateBefore.bind(a);
      a.updateBefore = (frame) => { const o = this._size; if (o && a.aegisScale !== 1) { this._size = [Math.max(1, Math.round(o[0] * a.aegisScale)), Math.max(1, Math.round(o[1] * a.aegisScale))]; try { upd(frame); } finally { this._size = o; } } else upd(frame); };
      g.ao = a;
      const dn = denoise(a.getTextureNode(), depthT, normalT, a.noiseNode, camera);
      dn.radius.value = 6; dn.lumaPhi.value = 10; dn.depthPhi.value = 2; dn.normalPhi.value = 3;
      hdr = hdr.mul(dn.r);
    }
    hdr = min(max(hdr, vec3(0.0)), vec3(64.0));
    if (cfg.bloom) {
      // Weiches Knie wie BLOOM_HIGHPASS_FRAG: nur der Anteil ÜBER dem Schwellwert blüht
      const thr = 1.0, knee = 0.5;
      const base = hdr;
      const pre = Fn(() => {
        const c = base.toVar();
        const br = max(c.r, max(c.g, c.b)).toVar();
        const soft = clamp(br.sub(thr).add(knee), 0.0, 2.0 * knee).toVar();
        const w = max(soft.mul(soft).div(4.0 * knee), br.sub(thr)).div(max(br, 1e-4));
        return vec4(c.mul(w), 1.0);
      })();
      const b = bloom(pre, 0.8, 0.45, 0.0);
      b.smoothWidth.value = 1e-4;
      g.bloom = b;
      // UnrealBloomPass mischt additiv mit Quell-Alpha; im Float-Ziel ist das die Summe der Mip-Faktoren × Stärke
      // (hier 2,4). Für dasselbe Bild wie unter WebGL2 daher rgb × a.
      hdr = hdr.add(b.rgb.mul(b.a));
    }
    const m = new NodeMaterial();
    m.name = 'AEGIS.SceneToLDR';
    m.depthTest = false; m.depthWrite = false;
    m.fragmentNode = renderOutput(vec4(hdr.mul(this.exposure), 1.0), cfg.toneMapping ?? THREE.AgXToneMapping, THREE.SRGBColorSpace);
    g.matA = m;
    this.graph = g;
    this.depthTex.value = sp.renderTarget.depthTexture;
  }

  setSize(iw, ih, ow, oh) {
    this.iw = Math.max(1, iw | 0); this.ih = Math.max(1, ih | 0); this.ow = Math.max(1, ow | 0); this.oh = Math.max(1, oh | 0);
    this.ldr.setSize(this.iw, this.ih);
    for (const rt of this.history) rt.setSize(this.ow, this.oh);
    this.finalU.srcSize.value.set(this.iw, this.ih);
    this.finalU.dstSize.value.set(this.ow, this.oh);
    this.tsrU.dstSize.value.set(this.ow, this.oh);
    this.tsrU.srcSize.value.set(this.iw, this.ih);
  }

  // Die Knoten aus three (PassNode, Bloom, GTAO, SSR) richten ihre Ziele nach der Zeichenpuffergröße des Renderers
  // aus – für Stufe A melden wir vorübergehend die interne Auflösung.
  withInternalSize(fn) {
    const r = this.renderer;
    this._size = [this.iw, this.ih];
    r.getDrawingBufferSize = (t) => t.set(this._size[0], this._size[1]);
    r.getSize = (t) => t.set(this._size[0], this._size[1]);
    r.getPixelRatio = () => 1;
    try { fn(); } finally { delete r.getDrawingBufferSize; delete r.getSize; delete r.getPixelRatio; this._size = null; }
  }

  render(temporal) {
    const g = this.graph, r = this.renderer;
    if (!g) return;
    const tm = r.toneMapping, cs = r.outputColorSpace;
    r.toneMapping = THREE.NoToneMapping; r.outputColorSpace = THREE.LinearSRGBColorSpace;
    try {
      this.withInternalSize(() => {
        r.setRenderTarget(this.ldr);
        this.quad.material = g.matA;
        this.quad.render(r);
      });
      if (temporal) {
        const prev = this.history[this.idx], cur = this.history[1 - this.idx];
        this.histTex.value = prev.texture;
        r.setRenderTarget(cur);
        this.quad.material = this.resolveMat;
        this.quad.render(r);
        this.curTex.value = cur.texture;
        r.setRenderTarget(null);
        this.quad.material = this.finalMat;
        this.quad.render(r);
        this.idx = 1 - this.idx;
      } else {
        r.setRenderTarget(null);
        this.quad.material = this.spatialMat;
        this.quad.render(r);
      }
    } finally {
      r.setRenderTarget(null);
      r.toneMapping = tm; r.outputColorSpace = cs;
    }
  }

  dispose() {
    this.disposeGraph();
    this.ldr.dispose(); for (const rt of this.history) rt.dispose();
    for (const m of [this.spatialMat, this.resolveMat, this.finalMat]) m.dispose();
  }
}
