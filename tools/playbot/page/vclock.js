// Virtuelle Uhr für den Spieltest-Bot (wird VOR dem Spiel als Init-Skript geladen).
// Ersetzt setTimeout/setInterval/requestAnimationFrame/performance.now durch eine simulierte Zeit, die so schnell
// läuft, wie der Rechner rechnen kann. Das Spiel sieht feste Bildschritte (Standard 50 ms = 20 Bilder/s), alle
// Wartezeiten (sleep, Banner, Luftkampf-Sekunden) laufen in derselben simulierten Zeit ab. Die Spielregeln bleiben
// unberührt – es ändert sich nur, wie viel echte Zeit eine Spielsekunde kostet.
(() => {
  if (window.__vclock) return;
  const real = { setTimeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window), now: performance.now.bind(performance) };
  let vnow = real.now();
  let frameMs = 50, running = true, nextId = 1, frames = 0;
  const timers = new Map(); // id -> { t, fn, args, every }
  let rafs = new Map();
  let nextFrameAt = vnow + frameMs;
  performance.now = () => vnow;
  window.setTimeout = (fn, ms = 0, ...args) => { const id = nextId++; if (typeof fn === 'function') timers.set(id, { t: vnow + Math.max(0, +ms || 0), fn, args, seq: id }); return id; };
  window.setInterval = (fn, ms = 0, ...args) => { const id = nextId++; const every = Math.max(1, +ms || 0); if (typeof fn === 'function') timers.set(id, { t: vnow + every, fn, args, every, seq: id }); return id; };
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); };
  window.requestAnimationFrame = (cb) => { const id = nextId++; rafs.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => { rafs.delete(id); };
  const report = (e) => { try { console.error('vclock: ' + (e && e.stack || e)); } catch { /* */ } };
  // Ein Schritt = genau EIN Ereignis (fälliger Timer oder Bild). Zwischen den Schritten liegt eine echte Makro-Task,
  // damit alle Promise-Fortsetzungen (await sleep/frame) in der richtigen Reihenfolge laufen.
  function step() {
    let best = null;
    for (const [id, tm] of timers) if (tm.t <= nextFrameAt && (!best || tm.t < best[1].t || (tm.t === best[1].t && tm.seq < best[1].seq))) best = [id, tm];
    if (best) {
      const [id, tm] = best;
      if (tm.t > vnow) vnow = tm.t;
      if (tm.every) { tm.t = vnow + tm.every; tm.seq = nextId++; } else timers.delete(id);
      try { tm.fn(...tm.args); } catch (e) { report(e); }
      return;
    }
    vnow = nextFrameAt; nextFrameAt = vnow + frameMs; frames++;
    const cbs = rafs; rafs = new Map();
    for (const cb of cbs.values()) { try { cb(vnow); } catch (e) { report(e); } }
  }
  const ch = new MessageChannel();
  let pending = false;
  ch.port1.onmessage = () => { pending = false; if (!running) return; step(); kick(); };
  function kick() { if (!pending && running) { pending = true; ch.port2.postMessage(0); } }
  window.__vclock = {
    real,
    get now() { return vnow; }, get frames() { return frames; },
    get frameMs() { return frameMs; }, set frameMs(v) { frameMs = v; },
    pause() { running = false; }, resume() { if (!running) { running = true; kick(); } },
    // echte Wartezeit (z. B. auf Netzwerk/Laden), unabhängig von der simulierten Zeit
    realSleep: (ms) => new Promise((r) => real.setTimeout(r, ms)),
  };
  // Reine Optik: Weichzeichner beim Malen der Bodentextur kostet ohne Grafikkarte ~15 s je Karte. Der Bot zeichnet nichts,
  // also wird der 2D-Canvas-Filter abgeschaltet (kein Einfluss auf Karte, Regeln oder Zufall).
  try { Object.defineProperty(CanvasRenderingContext2D.prototype, 'filter', { configurable: true, get() { return 'none'; }, set() {} }); } catch { /* */ }
  kick();
})();
