// Grafik-API-Wahl (F4): WebGPU oder WebGL2 – läuft als klassisches Skript VOR allen ES-Modulen, weil die
// Importmap nur gesetzt werden kann, solange noch kein Modul geladen wurde.
//
//   WebGL2 : "three" → vendor/three/three.module.min.js, Einstieg js/main.js (bisheriger Pfad, unverändert)
//   WebGPU : "three", "three/webgpu", "three/tsl" → js/gpu/three-gpu.js (three.webgpu.min.js + Kompatibilitätsschicht),
//            Einstieg js/gpu/boot-gpu.js (Renderer anlegen, Selbsttest, danach js/main.js)
//
// Einstellung settings.gfxApi: 'auto' | 'webgpu' | 'webgl2' (localStorage aegis_settings_v1), überschreibbar per
// URL ?gfx=webgpu|webgl2|auto. Laufzeitfehler im WebGPU-Pfad rufen AegisGfx.fail(grund) → Neuladen in WebGL2 mit Hinweis.
// Die reine Wahl-Logik (chooseGraphicsApi) hat keine Browser-Abhängigkeit und ist per Node testbar (tests/unit/gfxapi.test.mjs).
(function (root) {
  'use strict';
  var SETTINGS_KEY = 'aegis_settings_v1';
  var FAIL_KEY = 'aegis_gfx_fail';
  var APIS = ['auto', 'webgpu', 'webgl2'];

  function normalizePref(p) { return APIS.indexOf(p) >= 0 ? p : 'auto'; }

  // Fakten → Entscheidung. facts: { pref, failed, hasGpu, adapter, software, selfTest, error }
  //   failed   : Grund eines früheren Laufzeitfehlers in dieser Sitzung (String) oder falsy
  //   software : Adapter ist ein Software-/Fallback-Adapter (SwiftShader, WARP, llvmpipe)
  // Ergebnis: { api: 'webgpu'|'webgl2', pref, reason, notify } – notify: Nutzer per Toast informieren
  function chooseGraphicsApi(facts) {
    var f = facts || {};
    var pref = normalizePref(f.pref);
    var out = function (api, reason, notify) { return { api: api, pref: pref, reason: reason, notify: !!notify }; };
    if (pref === 'webgl2') return out('webgl2', 'Einstellung WebGL2', false);
    if (f.failed) return out('webgl2', 'WebGPU-Laufzeitfehler: ' + f.failed, true);
    var forced = pref === 'webgpu';
    if (!f.hasGpu) return out('webgl2', 'WebGPU wird von diesem Browser nicht angeboten', forced);
    if (!f.adapter) return out('webgl2', 'kein WebGPU-Adapter gefunden' + (f.error ? ' (' + f.error + ')' : ''), forced);
    if (!forced && f.software) return out('webgl2', 'nur Software-Adapter für WebGPU vorhanden', false);
    if (!f.selfTest) return out('webgl2', 'WebGPU-Selbsttest fehlgeschlagen' + (f.error ? ' (' + f.error + ')' : ''), forced);
    return out('webgpu', forced ? 'Einstellung WebGPU' : 'Automatisch: WebGPU verfügbar', false);
  }

  function importMapFor(api) {
    var imports = api === 'webgpu'
      ? { three: './js/gpu/three-gpu.js', 'three/webgpu': './js/gpu/three-gpu.js', 'three/tsl': './js/gpu/three-gpu.js', 'three/addons/': './vendor/three/addons/' }
      : { three: './vendor/three/three.module.min.js', 'three/addons/': './vendor/three/addons/' };
    return { imports: imports };
  }

  function isSoftwareAdapter(adapter) {
    try {
      var info = adapter.info || {};
      if (adapter.isFallbackAdapter || info.isFallbackAdapter) return true;
      var s = [info.vendor, info.architecture, info.device, info.description].join(' ').toLowerCase();
      return /swiftshader|llvmpipe|lavapipe|software|warp|basic render/.test(s);
    } catch (e) { return false; }
  }

  // Selbsttest: ein Bild (4×4) mit einer Vollbild-Dreieck-Pipeline rendern und zurücklesen
  function selfTest(device) {
    var W = 4, FMT = 'rgba8unorm';
    var code = '@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {'
      + ' var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0)); return vec4f(p[i], 0.0, 1.0); }'
      + ' @fragment fn fs() -> @location(0) vec4f { return vec4f(0.25, 0.5, 0.75, 1.0); }';
    device.pushErrorScope('validation');
    var mod = device.createShaderModule({ code: code });
    var pipe = device.createRenderPipeline({
      layout: 'auto', vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: FMT }] }, primitive: { topology: 'triangle-list' },
    });
    var tex = device.createTexture({ size: [W, W], format: FMT, usage: 0x10 | 0x01 }); // RENDER_ATTACHMENT | COPY_SRC
    var buf = device.createBuffer({ size: 256 * W, usage: 0x0001 | 0x0008 }); // MAP_READ | COPY_DST
    var enc = device.createCommandEncoder();
    var rp = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }] });
    rp.setPipeline(pipe); rp.draw(3); rp.end();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: 256 }, [W, W]);
    device.queue.submit([enc.finish()]);
    return device.popErrorScope().then(function (err) {
      if (err) throw new Error(err.message || 'Validierungsfehler');
      return buf.mapAsync(0x0001);
    }).then(function () {
      var px = new Uint8Array(buf.getMappedRange()).slice(0, 4);
      buf.unmap(); tex.destroy(); buf.destroy();
      var ok = Math.abs(px[0] - 64) <= 2 && Math.abs(px[1] - 128) <= 2 && Math.abs(px[2] - 191) <= 2 && px[3] === 255;
      if (!ok) throw new Error('falsche Pixel ' + Array.prototype.join.call(px, ','));
      return true;
    });
  }

  function withTimeout(p, ms, what) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(new Error(what + ': Zeitüberschreitung')); }, ms);
      p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
    });
  }

  // Sammelt die Fakten im Browser (nie ablehnend). nav: navigator (für Tests ersetzbar)
  function probe(pref, failed, nav) {
    var facts = { pref: normalizePref(pref), failed: failed || '', hasGpu: false, adapter: false, software: false, selfTest: false, error: '', info: null };
    if (facts.pref === 'webgl2' || facts.failed) return Promise.resolve(facts);
    nav = nav || root.navigator;
    if (!nav || !nav.gpu) return Promise.resolve(facts);
    facts.hasGpu = true;
    var device = null;
    return withTimeout(Promise.resolve().then(function () { return nav.gpu.requestAdapter({ powerPreference: 'high-performance' }); }), 4000, 'Adapter')
      .then(function (adapter) {
        if (!adapter) return facts;
        facts.adapter = true;
        facts.software = isSoftwareAdapter(adapter);
        try { var i = adapter.info || {}; facts.info = { vendor: i.vendor || '', architecture: i.architecture || '', device: i.device || '', description: i.description || '' }; } catch (e) { /* */ }
        if (facts.pref !== 'webgpu' && facts.software) return facts; // Automatik nutzt keinen Software-Adapter
        return withTimeout(adapter.requestDevice(), 4000, 'Gerät').then(function (d) { device = d; return withTimeout(selfTest(d), 4000, 'Selbsttest'); })
          .then(function () { facts.selfTest = true; return facts; });
      })
      .catch(function (e) { facts.error = String((e && e.message) || e); return facts; })
      .then(function (f) { try { if (device) device.destroy(); } catch (e) { /* */ } return f; });
  }

  function readPref() {
    var pref = 'webgl2'; // Standard WebGL2, bis WebGPU auf echter Hardware geprüft ist
    try { pref = JSON.parse(root.localStorage.getItem(SETTINGS_KEY) || '{}').gfxApi || 'webgl2'; } catch (e) { /* */ }
    try { var q = new URLSearchParams(root.location.search).get('gfx'); if (q) pref = q; } catch (e) { /* */ }
    return normalizePref(pref);
  }
  function readFailure() { try { return root.sessionStorage.getItem(FAIL_KEY) || ''; } catch (e) { return ''; } }

  // Importmap + Einstiegsmodul einsetzen. opts: { entry, gpuEntry, preload: [..], gpuPreload: [..] }
  function start(decision, opts) {
    var doc = root.document, gpu = decision.api === 'webgpu';
    root.__aegisGfx = decision;
    var im = doc.createElement('script');
    im.type = 'importmap';
    im.textContent = JSON.stringify(importMapFor(decision.api));
    doc.head.appendChild(im);
    var pre = (gpu ? opts.gpuPreload : opts.preload) || [];
    for (var i = 0; i < pre.length; i++) { var l = doc.createElement('link'); l.rel = 'modulepreload'; l.href = pre[i]; doc.head.appendChild(l); }
    var s = doc.createElement('script');
    s.type = 'module';
    s.src = gpu ? (opts.gpuEntry || opts.entry) : opts.entry;
    if (gpu) s.onerror = function () { api.fail('WebGPU-Module konnten nicht geladen werden'); };
    // Wie ein statisches <script type="module">: erst ausführen, wenn das Dokument fertig eingelesen ist
    // (ein dynamisch eingefügtes Modulskript wartet sonst nicht auf das Ende des Parsens).
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { doc.head.appendChild(s); }, { once: true });
    else doc.head.appendChild(s);
  }

  function boot(opts) {
    var pref = readPref(), failed = readFailure();
    // WebGL2 fest gewählt, Fehler gemerkt oder kein navigator.gpu: sofort (synchron) starten – kein Zeitverlust
    if (pref === 'webgl2' || failed || !root.navigator || !root.navigator.gpu) {
      var d = chooseGraphicsApi({ pref: pref, failed: failed, hasGpu: false });
      d.facts = null; start(d, opts);
      return Promise.resolve(d);
    }
    // Gesamtfrist: hängt ein Treiber bei der Adaptersuche, startet das Spiel trotzdem (in WebGL2)
    var slow = new Promise(function (resolve) {
      setTimeout(function () { resolve({ pref: pref, failed: '', hasGpu: true, adapter: false, software: false, selfTest: false, error: 'Zeitüberschreitung bei der WebGPU-Prüfung', info: null }); }, 6000);
    });
    return Promise.race([probe(pref, failed), slow]).then(function (facts) {
      var d2 = chooseGraphicsApi(facts);
      d2.facts = facts; start(d2, opts);
      return d2;
    });
  }

  var api = {
    APIS: APIS, SETTINGS_KEY: SETTINGS_KEY, FAIL_KEY: FAIL_KEY,
    chooseGraphicsApi: chooseGraphicsApi, importMapFor: importMapFor, isSoftwareAdapter: isSoftwareAdapter,
    normalizePref: normalizePref, probe: probe, selfTest: selfTest, boot: boot,
    // Laufzeitfehler im WebGPU-Pfad: merken und in WebGL2 neu laden (höchstens einmal je Sitzung)
    fail: function (reason) {
      var msg = String(reason || 'unbekannt').slice(0, 300);
      try { console.warn('AEGIS: WebGPU-Pfad fehlgeschlagen – Rückfall auf WebGL2:', msg); } catch (e) { /* */ }
      if (api._failing) return; api._failing = true;
      try { if (root.sessionStorage.getItem(FAIL_KEY)) return; root.sessionStorage.setItem(FAIL_KEY, msg); } catch (e) { return; }
      try { root.location.reload(); } catch (e) { /* */ }
    },
    // Nach Änderung der Einstellung: gemerkten Fehler vergessen (erneuter Versuch beim nächsten Start)
    clearFailure: function () { try { root.sessionStorage.removeItem(FAIL_KEY); } catch (e) { /* */ } },
  };
  root.AegisGfx = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
