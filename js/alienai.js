// Taktische Gegner-KI (F2) – DOM-frei, läuft im Spiel (tactical.js) und im Kopf-los-Simulator (tools/aisim/).
//
// Schnittstelle:
//   const ai = new AlienAI(world, { level });   // world = Tactical oder SimWorld (gleiche Regel-Methoden)
//   ai.observe(soldier)   Hook: Soldat hat sich bewegt/gehandelt → gesehen? (Gedächtnis)
//   ai.hear(soldier)      Hook: Soldat hat geschossen → Schussgeräusch (ungefähre Position)
//   ai.noise(x, y)        Hook: Explosion → Geräuschquelle zum Nachsehen
//   ai.bump(unit)         Hook: Alien ist beim Gehen auf eine unbekannte Einheit gestoßen → jetzt bekannt
//   ai.knows(unit)        Wegsuche (Tactical.knownBlocker): nur bekannte Einheiten sind für Aliens Hindernisse
//   ai.beginTurn()        Beginn der Alien-Runde: Wahrnehmung, Gruppen, Fokus, Flankenpeilungen
//   ai.order(aliens)      Reihenfolge der Aktivierung
//   ai.next(alien)        liefert GENAU EINE Aktion oder null (fertig):
//                         { type: 'move', path } | { type: 'fire', target, mode } | { type: 'grenade', x, y } | { type: 'kneel' }
//   Der Aufrufer führt die Aktion mit moveUnit/fire/throwGrenade aus und fragt erneut.
//
// Fairness: Die KI plant nur mit dem gemeinsamen Gedächtnis der Aliens (this.mem): Soldaten, die ein Alien sieht oder
// gesehen hat (letzte bekannte Position, altert), Schussgeräusche (ungenau) und die Landezone (Landung war zu hören).
// Positionen ungesehener Soldaten werden nie gelesen – auch nicht über die Wegsuche (Belegung zählt nur für bekannte Einheiten),
// und verdeckte Werte (Rest-ZE, Waffe nie gesehener Soldaten) werden geschätzt. Einzige Ausnahme: opts.omniscient (nur
// Simulator-Vergleich „alte KI“).
//
// Stufen (engine.settings.aiLevel): 0 Klassisch (bisheriges Verhalten, aber faires Wissen) · 1 Taktisch (Standard) ·
// 2 Erfahren · 3 Elite. Die Kampfwerte der Aliens ändern sich nie – nur Planung, Fehlerquote und Koordination.
import { WEAPONS, ALIENS, ITEMS } from './data.js';
import { rand } from './util.js';

export const AI_DEFAULT_LEVEL = 1;
export const AI_LEVEL_NAMES = ['Klassisch', 'Taktisch', 'Erfahren', 'Elite'];
const KNEEL_TU = 4, THROW_RANGE = 13;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const now = typeof performance !== 'undefined' ? () => performance.now() : () => Date.now();
const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

// noise: Zufallsanteil der Bewertung · blunder: Anteil der Aktivierungen mit klassischem Verhalten · mem: Gedächtnis in Runden ·
// cand: max. bewertete Felder je Alien (Rechenbudget) · flank/focus: Koordination · grenade/kneel: Nutzungsrate ·
// shots: Schüsse je Runde (Salve zählt 2) · hunt: ab dieser Runde wird die Landezone aufgesucht · stalk: Schleichen der Bestien
export const AI_LEVELS = [
  { legacy: true, mem: 3, hunt: 4 },
  { noise: 0.2, blunder: 0.3, peek: 0.5, mem: 2, cand: 90, flank: 0.6, focus: 0.3, grenade: 0.55, kneel: 0.6, shots: 2, hunt: 5, stalk: 0.3, guardHold: 0.6 },
  { noise: 0.15, blunder: 0.15, peek: 0.85, mem: 3, cand: 150, flank: 1, focus: 0.7, grenade: 0.8, kneel: 1, shots: 2, hunt: 4, stalk: 0.7, guardHold: 0.8 },
  { noise: 0.03, blunder: 0, peek: 1, mem: 4, cand: 220, flank: 1.3, focus: 1, grenade: 1, kneel: 1, shots: 2, hunt: 3, stalk: 1, guardHold: 1 },
];
// Persönlichkeit (Standard; je Alienart überschrieben durch ALIENS[spec].ai in data.js)
const PERS = { aggr: 0.55, range: 10, cover: 1, flank: 1, retreat: 0.35, reserve: 0.5, pack: 1, grenade: 0.6, civ: 0.5, minHit: 0.1, leash: 5, spot: 0, stalk: 0 };

export class AlienAI {
  constructor(world, opts = {}) {
    this.w = world;
    this.rng = opts.rng || rand;
    this.omniscient = !!opts.omniscient;
    this.params = opts.params || null;
    this.setLevel(opts.level);
    this.mem = new Map();     // Soldaten-Gedächtnis: id → { u, x, y, turn, now, heard, gone }
    this.civMem = new Map();  // Zivilisten (nur Terror)
    this.noises = [];         // { x, y, turn }
    this.st = new Map();      // Zustand je Aktivierung
    this.plan = new Map();    // je Alien: { focus, bearing }
    this.anchor = new Map();  // Startposition (Wachen halten sie)
    this.lzChecked = false;
    this.stats = { ms: 0, calls: 0, acts: 0, units: 0, maxMs: 0 };
    this._roster();
  }

  setLevel(level) {
    let l = Number.isFinite(+level) && level !== null && level !== '' && level !== undefined ? Math.round(+level) : AI_DEFAULT_LEVEL;
    l = Math.max(0, Math.min(AI_LEVELS.length - 1, l));
    this.level = l;
    this.L = { ...AI_LEVELS[l], ...(this.params || {}) };
  }

  get terror() { return this.w.opts?.site?.kind === 'terror'; }
  _aliens() { return this.w.units.filter((u) => u.team === 'alien' && u.alive); }
  _pers(a) { return a._aiP || (a._aiP = { ...PERS, ...(ALIENS[a.spec]?.ai || {}) }); }
  _roster() { for (const a of this.w.units) if (a.team === 'alien' && !this.anchor.has(a.id)) this.anchor.set(a.id, { x: a.x, y: a.y }); }
  _isGuard(a) {
    if (a._aiGuard !== undefined) return a._aiGuard;
    const an = this.anchor.get(a.id) || a, b = this.w.map.boss;
    let g = !!(a.guard || a.boss || (b && Math.hypot(an.x - b.x, an.y - b.y) <= 6));
    // nicht jede Wache hält ewig: Anteil je Stufe (deterministisch über die Einheiten-Nummer)
    if (g && !a.boss && ((a.id * 7 + 3) % 10) / 10 >= (this.L.guardHold ?? 1)) g = false;
    return (a._aiGuard = g);
  }
  _maxShots(a) { return a.boss ? 3 : this.w.turn === 1 ? 1 : (this.L.shots || 2); }
  _lz() {
    if (this._lzc) return this._lzc;
    const lz = this.w.map.lz || [];
    if (!lz.length) return (this._lzc = { x: this.w.W >> 1, y: this.w.H - 2 });
    return (this._lzc = { x: Math.round(lz.reduce((s, p) => s + p.x, 0) / lz.length), y: Math.round(lz.reduce((s, p) => s + p.y, 0) / lz.length) });
  }

  // ======================= Wahrnehmung & Gedächtnis =======================
  _seenByAny(x, y, list) { const w = this.w; for (const a of list) if (w.canSee(a, x, y)) return true; return false; }
  sense(list = this._aliens(), partial = false) {
    const w = this.w;
    for (const s of w.units) {
      if (s.team === 'alien') continue;
      const civ = s.team !== 'player';
      if (civ && !this.terror) continue;
      const M = civ ? this.civMem : this.mem;
      if (!s.alive || s.evac) { M.delete(s.id); continue; }
      const e = M.get(s.id);
      if (this._seenByAny(s.x, s.y, list)) {
        if (e) { e.x = s.x; e.y = s.y; e.turn = w.turn; e.now = true; e.heard = false; e.gone = false; e.wpn = s.weapon; }
        else M.set(s.id, { u: s, x: s.x, y: s.y, turn: w.turn, now: true, heard: false, gone: false, civ, wpn: s.weapon });
      } else if (e) {
        if (!partial) e.now = false;
        // die gemerkte Stelle ist einsehbar und leer → Kontakt verloren
        if (!e.now && !e.gone && this._seenByAny(e.x, e.y, list)) e.gone = true;
      }
    }
  }
  observe(s) {
    if (!s || s.team === 'alien') return;
    const civ = s.team !== 'player';
    if (civ && !this.terror) return;
    const M = civ ? this.civMem : this.mem, e = M.get(s.id);
    if (!s.alive || s.evac) { M.delete(s.id); return; }
    if (this._seenByAny(s.x, s.y, this._aliens())) {
      // gesehen, wie er geht oder schießt → hat in dieser Runde ZE verbraucht (sichtbares Signal statt der echten Rest-ZE)
      if (e) { e.x = s.x; e.y = s.y; e.turn = this.w.turn; e.now = true; e.heard = false; e.gone = false; e.wpn = s.weapon; e.acted = this.w.turn; }
      else M.set(s.id, { u: s, x: s.x, y: s.y, turn: this.w.turn, now: true, heard: false, gone: false, civ, wpn: s.weapon, acted: this.w.turn });
    } else if (e) e.now = false;
  }
  // Alien ist beim Gehen gegen eine Einheit gelaufen, von der es nichts wusste: Ort ist jetzt bekannt (nicht ihre Waffe)
  bump(s) {
    if (!s || s.team === 'alien' || !s.alive) return;
    const civ = s.team !== 'player';
    if (civ && !this.terror) return;
    const M = civ ? this.civMem : this.mem, e = M.get(s.id);
    if (e) { e.x = s.x; e.y = s.y; e.turn = this.w.turn; e.now = true; e.heard = false; e.gone = false; }
    else M.set(s.id, { u: s, x: s.x, y: s.y, turn: this.w.turn, now: true, heard: false, gone: false, civ });
  }
  // Weiß die KI, dass dort diese Einheit steht? Eigene Aliens immer, sonst nur aktuell bekannte Einträge an genau dieser Stelle.
  knows(o) {
    if (!o) return false;
    if (o.team === 'alien' || this.omniscient) return true;
    const e = (o.team === 'player' ? this.mem : this.civMem).get(o.id);
    return !!(e && e.now && e.x === o.x && e.y === o.y);
  }
  // Feld als Ziel frei? Belegung durch unbekannte Einheiten wird nicht gelesen (moveUnit hält dann davor an → bump)
  _free(i) { const o = this.w.occ[i]; return o < 0 || !this.knows(this.w.units[o]); }
  hear(s, radius = 18) {
    if (!s || s.team !== 'player' || !s.alive) return;
    const w = this.w, al = this._aliens();
    if (!al.some((a) => Math.hypot(a.x - s.x, a.y - s.y) <= radius)) return;
    if (this._seenByAny(s.x, s.y, al)) return this.observe(s);
    const e = this.mem.get(s.id);
    if (e && e.turn === w.turn && !e.heard && !e.gone) return; // frisch gesehen ist genauer als gehört
    const fx = Math.max(0, Math.min(w.W - 1, s.x + Math.round((this.rng() - 0.5) * 4)));
    const fy = Math.max(0, Math.min(w.H - 1, s.y + Math.round((this.rng() - 0.5) * 4)));
    if (e) { e.x = fx; e.y = fy; e.turn = w.turn; e.now = false; e.heard = true; e.gone = false; }
    else this.mem.set(s.id, { u: s, x: fx, y: fy, turn: w.turn, now: false, heard: true, gone: false, civ: false });
  }
  noise(x, y) { this.noises.push({ x, y, turn: this.w.turn }); if (this.noises.length > 6) this.noises.shift(); }

  // Soldaten, mit denen geplant wird (Gewicht wt: sicher gesehen 1 … alt/gehört kleiner)
  _beliefs() {
    const out = [], turn = this.w.turn;
    for (const e of this.mem.values()) {
      if (!e.u.alive || e.u.evac) continue;
      const age = turn - e.turn;
      if (age > this.L.mem || e.gone) continue;
      e.age = age;
      e.wt = e.now ? 1 : (e.heard ? 0.45 : 0.8) * Math.pow(0.6, age);
      out.push(e);
    }
    return out;
  }
  _civs() {
    const out = [], turn = this.w.turn;
    for (const e of this.civMem.values()) {
      if (!e.u.alive) continue;
      const age = turn - e.turn;
      if (age > 2 || e.gone) continue;
      e.age = age; e.wt = e.now ? 1 : 0.6;
      out.push(e);
    }
    return out;
  }

  // ======================= Rundenbeginn: Fokus & Flankenpeilung =======================
  beginTurn() {
    this.st.clear(); this.plan.clear(); this._pd = new Map();
    this._roster();
    this.sense();
    if (this.L.legacy) return;
    const B = this._beliefs(), aliens = this._aliens();
    const groups = new Map();
    for (const a of aliens) {
      let best = null, bs = -Infinity;
      for (const e of B) {
        const d = Math.hypot(a.x - e.x, a.y - e.y);
        let s = e.wt * (1.3 - (e.now ? 0.4 * e.u.hp / e.u.maxHp : 0.3)) / (1 + d / 10);
        s *= 1 + (groups.get(e)?.length || 0) * 0.25 * (this.L.focus || 0);
        if (s > bs) { bs = s; best = e; }
      }
      this.plan.set(a.id, { focus: best, bearing: null });
      if (best && !this._isGuard(a)) (groups.get(best) || groups.set(best, []).get(best)).push(a);
    }
    // Einkreisen: die Angreifer eines Ziels bekommen aufgefächerte Anmarschrichtungen
    for (const [e, list] of groups) {
      if (list.length < 2) continue;
      let sx = 0, sy = 0;
      for (const a of list) { const t = Math.atan2(a.y - e.y, a.x - e.x); a._aiTh = t; sx += Math.cos(t); sy += Math.sin(t); }
      const mean = Math.atan2(sy, sx);
      list.sort((p, q) => wrap(p._aiTh - mean) - wrap(q._aiTh - mean));
      const step = Math.min((this.L.flank || 0) * 0.96, 4.2 / (list.length - 1));
      list.forEach((a, k) => {
        const pl = this.plan.get(a.id), b = mean + (k - (list.length - 1) / 2) * step;
        pl.bearing = b;
        pl.station = this._station(a, e, b);
      });
    }
  }

  // Stellung im Ring um das Ziel: Feld in der zugeteilten Richtung auf Kampfentfernung (nächstes begehbares Feld)
  _station(a, e, bearing) {
    const w = this.w, R = Math.max(3, this._pers(a).range * 0.8);
    for (let k = 0; k < 5; k++) {
      const r = R - k * 1.5; if (r < 2) break;
      const x = Math.round(e.x + Math.cos(bearing) * r), y = Math.round(e.y + Math.sin(bearing) * r);
      for (const [dx, dy] of [[0, 0], ...DIRS]) { const nx = x + dx, ny = y + dy; if (w.inb(nx, ny) && !w.blocksMove(nx, ny, a)) return { x: nx, y: ny }; }
    }
    return null;
  }

  order(aliens) {
    if (this.L.legacy) return aliens;
    const key = (a) => { const f = this.plan.get(a.id)?.focus; return f ? Math.hypot(a.x - f.x, a.y - f.y) : 99; };
    return aliens.slice().sort((p, q) => key(p) - key(q));
  }

  // ======================= eine Aktion =======================
  next(a) {
    const t0 = now();
    let act = null;
    try { act = this._next(a); } finally {
      const dt = now() - t0, st = this.st.get(a.id);
      this.stats.ms += dt; this.stats.calls++;
      if (st) { st.ms = (st.ms || 0) + dt; if (st.ms > this.stats.maxMs) this.stats.maxMs = st.ms; }
      if (act) this.stats.acts++;
    }
    return act;
  }
  _next(a) {
    if (!a || !a.alive) return null;
    let st = this.st.get(a.id);
    if (!st) {
      st = { calls: 0, shots: 0, moves: 0, guard: 0, legacy: !!this.L.legacy || this.rng() < (this.L.blunder || 0) };
      this.st.set(a.id, st); this.stats.units++;
      if (!this.anchor.has(a.id)) this.anchor.set(a.id, { x: a.x, y: a.y });
    }
    this._see = new Map(); this._watch = null;
    if (++st.calls > 12) return null;
    const w = this.w;
    // steht das Alien im Feuer: zuerst auf das nächste nicht brennende Feld (W1 4.11)
    if (!st.fled) {
      st.fled = true;
      if (w.fireCells[a.y * w.W + a.x]) {
        const { dist, prev } = w.dijkstra(a, Math.max(0, a.tu - w.modeCost(a, 'snap')));
        let best = -1, bd = Infinity;
        for (let i = 0; i < w.N; i++) if (dist[i] > 0 && dist[i] < bd && !w.fireCells[i] && this._free(i)) { bd = dist[i]; best = i; }
        if (best >= 0) return { type: 'move', path: w.buildPath(prev, best % w.W, (best / w.W) | 0) };
      }
    }
    if (st.legacy) return this._legacy(a, st);
    this.sense([a], true);
    return this._think(a, st);
  }

  // ======================= Hilfen für die Bewertung =======================
  _losFrom(e, i) {
    let c = this._see.get(e);
    if (!c) { c = new Int8Array(this.w.N); this._see.set(e, c); }
    if (!c[i]) c[i] = this.w.los(e.x, e.y, i % this.w.W, (i / this.w.W) | 0) ? 1 : 2;
    return c[i] === 1;
  }
  _lit(x, y) { const m = this.w.map; return !!(m.lights && m.lights.some((l) => Math.hypot(l.x - x, l.y - y) < 4)); }
  // glaubt die KI, dass Soldat e das Feld sieht? (Nacht: Soldaten sehen 12 Felder, beleuchtete/aufgedeckte Ziele 20)
  _seesCell(e, x, y, lit) {
    const d = Math.hypot(e.x - x, e.y - y);
    if (d > (this.w.map.night && !lit ? 12 : 20)) return false;
    return this._losFrom(e, y * this.w.W + x);
  }
  // erwarteter LP-Anteil, den Soldat e dem Alien auf (x,y) in seinem Zug abnimmt
  _threat(a, e, x, y, lit) {
    if (!this._seesCell(e, x, y, lit)) return 0;
    const w = this.w, d = Math.hypot(e.x - x, e.y - y);
    let p = 0.62;
    if (d > 10) p -= (d - 10) * 0.02;
    if (!a.flying && w.coverBetween(e, { x, y, flying: false })) p *= 0.7;
    if (w.inSmoke(x, y)) p *= 0.6;
    if (p < 0.08) p = 0.08;
    const raw = this._wpnDmg(e), dmg = Math.max(raw * 0.15, raw - a.armor);
    return e.wt * Math.min(1.5, (e.now ? 2 : 1.4) * p * dmg / Math.max(1, a.hp));
  }
  // Gefahr durch Reaktionsfeuer auf einem Wegfeld (Soldaten mit Rest-ZE, die das Feld sehen)
  _watchAt(a, B, i) {
    if (!this._watch) this._watch = new Float32Array(this.w.N).fill(-1);
    let v = this._watch[i];
    if (v >= 0) return v;
    v = 0;
    const x = i % this.w.W, y = (i / this.w.W) | 0, lit = this.w.map.night ? this._lit(x, y) : true;
    for (const e of B) {
      if (!this._seesCell(e, x, y, lit)) continue;
      // Rest-ZE des Soldaten sind nicht sichtbar: Schätzwert, kleiner wenn er in dieser Runde beim Gehen/Schießen gesehen wurde
      const tuF = e.now && e.acted === this.w.turn ? 0.3 : 0.5;
      const raw = this._wpnDmg(e), dmg = Math.max(raw * 0.15, raw - a.armor);
      v += e.wt * 0.3 * 0.5 * tuF * 0.55 * Math.min(1, dmg / Math.max(1, a.hp));
    }
    return (this._watch[i] = v);
  }
  // Schaden der Waffe, wie die Aliens sie kennen: zuletzt gesehene Waffe, sonst (nur gehört) Durchschnitt
  _wpnDmg(e) { return (e.wpn && WEAPONS[e.wpn]?.dmg) || 30; }
  // Schussmöglichkeiten von (x,y): [{ e, mode, cost, h, per, k, ghost }]
  _shots(a, x, y, T, real) {
    const w = this.w, wp = w.weaponOf(a), P = this._pers(a), out = [];
    const ox = a.x, oy = a.y, ok = a.kneel;
    a.x = x; a.y = y; if (x !== ox || y !== oy) a.kneel = false;
    for (const e of T) {
      const ghost = !e.now;
      if (real && ghost) continue;
      if (Math.hypot(e.x - x, e.y - y) > a.sight && !(w.map.night && e.now && w.canSee(a, e.x, e.y))) continue;
      if (!(real ? w.canSee(a, e.u.x, e.u.y) : this._losFrom(e, y * w.W + x))) continue;
      const tgt = ghost ? { x: e.x, y: e.y, kneel: false, flying: false, team: e.u.team } : e.u;
      const hp = ghost ? 40 : Math.max(1, e.u.hp), arm = ghost ? 0 : e.u.armor;
      const dmg = Math.max(wp.dmg * 0.15, wp.dmg - arm);
      const q = Math.max(0, Math.min(1, 1.5 - (hp + arm) / wp.dmg)); // Anteil der Treffer, die sofort töten (Schaden ×0,5–1,5)
      const val = e.civ ? 0.3 * P.civ : 1;
      for (const mode of ['aimed', 'snap', 'auto']) {
        if (!wp[mode]) continue;
        const h = w.hitChance(a, tgt, mode);
        if (h < P.minHit && !e.civ) continue;
        out.push({ e, mode, cost: w.modeCost(a, mode), h, per: wp[mode].shots || 1, k: e.wt * (ghost ? 0.6 : 1) * val, f: dmg / hp, q, ghost });
      }
    }
    a.x = ox; a.y = oy; a.kneel = ok;
    return out;
  }
  _bestShot(opts, r, left, resW, maxTu) {
    let best = null;
    if (left <= 0) return null;
    for (const o of opts) {
      const n = Math.min(Math.floor(r / o.cost), o.mode === 'auto' ? Math.max(1, left >> 1) : left); // Salve zählt wie bisher 2 Schüsse
      if (n < 1) continue;
      // Abschusswahrscheinlichkeit: ein tödlicher Treffer oder genügend Treffer mit Durchschnittsschaden
      const N = n * o.per, h = o.h, m = Math.max(2, Math.ceil(1 / o.f - 1e-9));
      let pk = 1 - Math.pow(1 - h * o.q, N);
      if (N >= m) {
        let tail = 0, c = 1;
        for (let j = 0; j <= N; j++) { if (j >= m) tail += c * Math.pow(h, j) * Math.pow(1 - h, N - j); c = c * (N - j) / (j + 1); }
        if (tail > pk) pk = tail;
      }
      const ev = o.k * (pk + 0.35 * Math.min(1.2, N * h * o.f)) - resW * (n * o.cost / maxTu);
      if (!best || ev > best.ev) best = { ev, o, n };
    }
    return best && best.ev > 0 ? best : null;
  }
  // Wegstrecke (ZE) vom Zielort aus – Anmarsch um Wände herum
  _pathDist(a, f) {
    const key = (f.y * this.w.W + f.x) * 2 + (a.flying ? 1 : 0);
    let d = this._pd.get(key);
    if (!d) { d = this.w.dijkstra({ x: f.x, y: f.y, id: -99, team: 'alien', kneel: false, flying: !!a.flying }, Infinity, true).dist; this._pd.set(key, d); }
    return d;
  }
  _coverAt(a, x, y, B) {
    if (a.flying) return false;
    for (const e of B) if (this.w.coverBetween(e, { x, y, flying: false })) return true;
    return false;
  }
  _nearCover(x, y) {
    const w = this.w;
    for (const [dx, dy] of DIRS) { const wl = w.inb(x + dx, y + dy) && w.wallAt(x + dx, y + dy); if (wl) return true; }
    return false;
  }

  // ======================= Planung (Fernkämpfer) =======================
  _think(a, st) {
    const w = this.w, L = this.L, P = this._pers(a), wp = WEAPONS[a.weapon];
    const B = this._beliefs(), C = this.terror ? this._civs() : [];
    if (wp.melee) return this._thinkMelee(a, st, P, B, C);
    const guard = this._isGuard(a), an = this.anchor.get(a.id);
    const pl = this.plan.get(a.id) || {};
    const left = this._maxShots(a) - st.shots;
    const T = C.length ? B.concat(C) : B;
    if (!T.length) return st.moves ? null : this._search(a, st, P, guard);
    if (guard && !T.some((e) => Math.hypot(e.x - a.x, e.y - a.y) <= a.sight + 4)) return null; // Wache: nichts in Reichweite → Stellung halten (volle ZE)
    const snap = w.modeCost(a, 'snap'), W = w.W;
    const hpF = a.hp / a.maxHp;
    const retreat = B.length > 0 && hpF < P.retreat && !a.boss;
    const wO = (0.5 + P.aggr) * (retreat ? 0.45 : 1), wE = (1.4 - P.aggr) * (retreat ? 2.4 : 1) * (0.6 + 0.4 * Math.min(1.5, P.cover + 0.5));
    const resW = B.length ? 0.22 * P.reserve : 0;
    let focus = pl.focus && T.includes(pl.focus) ? pl.focus : null;
    if (!focus) { let bd = Infinity; for (const e of T) { const d = Math.hypot(e.x - a.x, e.y - a.y) / (e.civ ? 0.6 : 1); if (d < bd) { bd = d; focus = e; } } }
    const night = !!w.map.night;

    // Granate (nur auf Gruppen oder Ziele in Deckung)
    if (left > 0 && a.grenades > 0) {
      if (st.gRoll === undefined) st.gRoll = this.rng() < (L.grenade || 0) * (0.4 + P.grenade);
      const g = st.gRoll ? this._grenade(a, B) : null;
      if (g) { st.shots++; st.gRoll = false; return { type: 'grenade', x: g.x, y: g.y }; }
    }
    const curShots = this._shots(a, a.x, a.y, T, true);

    // nach dem Schuss in Deckung („shoot & scoot“) bzw. aus der Deckung treten, schießen, zurück („peek“)
    if (st.scoot != null) {
      const b = this._bestShot(curShots, a.tu - st.scootCost, left, 0, a.maxTu);
      if (b) return this._fire(a, st, b);
      const tgt = st.scoot; st.scoot = null;
      const { dist, prev } = w.dijkstra(a, a.tu);
      if (dist[tgt] > 0 && dist[tgt] <= a.tu && this._free(tgt)) { st.moves++; return { type: 'move', path: w.buildPath(prev, tgt % W, (tgt / W) | 0) }; }
    }

    if (st.peek != null) {
      const b = this._bestShot(curShots, a.tu - st.peekCost, left, 0, a.maxTu);
      if (b) return this._fire(a, st, b);
      const tgt = st.peek; st.peek = null;
      const { dist, prev } = w.dijkstra(a, a.tu);
      if (dist[tgt] > 0 && dist[tgt] <= a.tu && this._free(tgt)) { st.moves++; return { type: 'move', path: w.buildPath(prev, tgt % W, (tgt / W) | 0) }; }
    }

    // Bewertung der erreichbaren Felder
    if (st.pRoll === undefined) st.pRoll = this.rng() < (L.peek || 0);
    const peekOk = st.pRoll && !retreat && !st.moves;
    const ci = a.y * W + a.x;
    let best = { s: -Infinity, i: ci, shot: null, first: false, d: 0 }, defCur = 0, apprCur = 0;
    const evalCell = (i, d, dangFn) => {
      const x = i % W, y = (i / W) | 0, here = i === ci;
      if (guard && Math.hypot(x - an.x, y - an.y) > P.leash) return;
      const r = a.tu - d;
      const opts = here ? curShots : this._shots(a, x, y, T, false);
      const shot = this._bestShot(opts, r, left, resW, a.maxTu);
      const lit = night ? !!shot || a.revealed || this._lit(x, y) : true;
      let E = 0, seenBy = 0;
      for (const e of B) { const t = this._threat(a, e, x, y, lit); if (t > 0) { E += t; seenBy++; } }
      let s = -wE * E - d * 0.003;
      if (retreat && !seenBy) s += 0.5;
      if (d > 0) s -= dangFn(i) * (1.2 - P.aggr * 0.5);
      // Abstand / Anmarsch
      if (focus) {
        const de = Math.hypot(x - focus.x, y - focus.y);
        if (retreat) s += 0.02 * Math.min(de, 20);
        else {
          if (shot) s -= 0.025 * Math.abs(de - P.range);
          else if (!guard) {
            // Anmarsch: zur eigenen Stellung im Ring (Einkreisen), sonst bis auf Kampfentfernung an das Ziel
            const stn = pl.station && pl.focus === focus ? pl.station : null;
            const pd = this._pathDist(a, stn || focus)[i], tiles = pd === Infinity ? 60 : pd / 4;
            const ap = (0.03 + 0.07 * P.aggr) * (stn ? tiles : Math.max(0, tiles - P.range * 0.8));
            s -= ap; if (here && !stn) apprCur = ap; // ohne Flankenauftrag gilt: wer aus der Deckung wirken kann, steht richtig
          }
          if (de < 3.5 && !focus.civ) s -= 0.12 * (3.5 - de) * (1.3 - P.aggr);
          if (pl.bearing != null && !focus.civ) {
            const diff = Math.abs(wrap(Math.atan2(y - focus.y, x - focus.x) - pl.bearing));
            s += 0.3 * P.flank * Math.min(1.5, L.flank || 0) * (0.5 - diff / Math.PI) * Math.max(0, Math.min(1, 1.6 - de / (P.range * 2)));
          }
        }
      }
      if (P.spot && seenBy === 0 && B.length) { let n = 0; for (const e of B) if (this._losFrom(e, i)) n++; s += 0.05 * P.spot * n; }
      // Zusammenhalt: nicht allein vorpreschen, nicht auf einem Haufen stehen (Granaten)
      if (P.pack && !guard) {
        let da = Infinity;
        for (const o of w.units) if (o !== a && o.alive && o.team === 'alien') { const dd = Math.hypot(o.x - x, o.y - y); if (dd < da) da = dd; }
        if (da < Infinity) { s -= 0.035 * P.pack * Math.max(0, da - 7); if (da < 1.6 && B.length) s -= 0.08; }
      }
      // ZE-Reserve fürs Reaktionsfeuer zählt, wenn Gegner bekannt sind
      if (B.length) s += resW * Math.max(0, r - (shot ? shot.n * shot.o.cost : 0)) / a.maxTu;
      // Bereitstellung: verdeckt stehen, aber einen Schritt neben einem Feld mit Schussbahn
      if (focus && !shot && !seenBy && !focus.civ && peekOk) {
        for (const [dx, dy] of DIRS) { const nx = x + dx, ny = y + dy; if (w.inb(nx, ny) && !w.blocksMove(nx, ny, a) && this._losFrom(focus, ny * W + nx)) { s += 0.12 * (0.5 + P.aggr); break; } }
      }
      if (here) { s += 0.04; defCur = s; }
      if (L.noise) s += (this.rng() - 0.5) * L.noise;
      const sA = s + (shot ? wO * shot.ev : 0);
      if (this.debug) this.debug({ a, x, y, d, s, E, sA, shot });
      if (sA > best.s) best = { s: sA, i, shot, first: false, d };
      // aus der Deckung treten, schießen und auf das Ausgangsfeld zurück
      if (!here && shot && peekOk) {
        const sp = this._bestShot(opts, a.tu - 2 * d, left, 0, a.maxTu);
        if (sp) {
          const sP = defCur + apprCur + wO * sp.ev - 2 * dangFn(i) * (1.2 - P.aggr * 0.5) - d * 0.006 + (L.noise ? (this.rng() - 0.5) * L.noise : 0);
          if (this.debug) this.debug({ a, x, y, d, peek: true, sA: sP, shot: sp });
          if (sP > best.s) best = { s: sP, i, shot: sp, first: false, peek: true, d };
        }
      }
      // erst schießen, dann hierher ausweichen
      if (!here && curShots.length && !st.moves) {
        const b0 = this._bestShot(curShots, r, left, 0, a.maxTu);
        if (b0) { const sB = s + wO * b0.ev * 0.92; if (sB > best.s) best = { s: sB, i, shot: b0, first: true, d }; }
      }
    };
    evalCell(ci, 0, null);
    if (!st.moves && a.tu >= 4 + (a.kneel ? 8 : 0)) {
      const { dist, prev } = w.dijkstra(a, a.tu);
      const cand = [];
      for (let i = 0; i < w.N; i++) if (dist[i] > 0 && dist[i] <= a.tu && this._free(i) && !w.fireCells[i]) cand.push(i);
      let list = cand;
      if (cand.length > L.cand) {
        // Rechenbudget: Felder an Deckung/Wänden immer, den Rest gleichmäßig ausdünnen
        const stride = Math.ceil(cand.length / (L.cand * 0.6));
        list = cand.filter((i, k) => k % stride === 0 || this._nearCover(i % W, (i / W) | 0));
        if (list.length > L.cand * 1.5) { const s2 = Math.ceil(list.length / (L.cand * 1.5)); list = list.filter((_, k) => k % s2 === 0); }
      }
      const dang = new Float32Array(w.N).fill(-1);
      const dangFn = (i) => {
        let v = dang[i]; if (v >= 0) return v;
        const chain = []; let j = i;
        while (j !== ci && j >= 0 && dang[j] < 0) { chain.push(j); j = prev[j]; }
        v = j === ci || j < 0 ? 0 : dang[j];
        for (let k = chain.length - 1; k >= 0; k--) { v += this._watchAt(a, B, chain[k]); dang[chain[k]] = v; }
        return dang[i];
      };
      for (const i of list) evalCell(i, dist[i], dangFn);
      if (best.i !== ci) {
        if (best.first) { st.scoot = best.i; st.scootCost = best.d; return this._fire(a, st, best.shot); }
        if (best.peek) { st.peek = ci; st.peekCost = best.d; }
        st.moves++;
        return { type: 'move', path: w.buildPath(prev, best.i % W, (best.i / W) | 0) };
      }
    }
    // bleibt stehen: knien, wenn es sich lohnt, dann schießen
    const kn = this._kneelOk(a, st, P, B, guard);
    if (best.shot) {
      if (kn && this._bestShot(curShots, a.tu - KNEEL_TU, left, resW, a.maxTu)?.n >= best.shot.n) { st.knelt = true; return { type: 'kneel' }; }
      return this._fire(a, st, best.shot);
    }
    if (kn && (a.tu - KNEEL_TU >= snap || a.tu < snap)) { st.knelt = true; return { type: 'kneel' }; }
    return null;
  }
  _fire(a, st, b) {
    st.shots += b.o.mode === 'auto' ? 2 : 1;
    return { type: 'fire', target: b.o.e.u, mode: b.o.mode };
  }
  _kneelOk(a, st, P, B, guard) {
    if (a.kneel || st.knelt || a.flying || a.boss || a.tu < KNEEL_TU || !B.length) return false;
    if (st.kRoll === undefined) st.kRoll = this.rng() < (this.L.kneel || 0);
    if (!st.kRoll) return false;
    return guard || this._coverAt(a, a.x, a.y, B); // Knien hinter halber Deckung (Wachen auch ohne)
  }

  // Granate: bestes Aufschlagfeld gegen aktuell gesehene Soldaten; nur Gruppen oder Einzelziel in Deckung
  _grenade(a, B) {
    const w = this.w, it = ITEMS[a.grenadeKind || 'alien'];
    if (!w.hasTu(a, w.modeCost(a, 'grenade'))) return null;
    const vis = B.filter((e) => e.now && (this.level >= 2 || w.canSee(a, e.x, e.y)));
    if (!vis.length) return null;
    const wp = w.weaponOf(a);
    let best = null;
    const seen = new Set();
    for (const t of vis) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = t.x + dx, y = t.y + dy, i = y * w.W + x;
      if (!w.inb(x, y) || seen.has(i)) continue; seen.add(i);
      const d = Math.hypot(x - a.x, y - a.y);
      if (d > THROW_RANGE - 1 || d < it.radius + 2.4) continue; // Streuung ±2 Felder: nicht in die eigene Wirkung werfen
      if (w.units.some((o) => o.alive && o.team === 'alien' && Math.hypot(o.x - x, o.y - y) < it.radius + 0.6)) continue;
      let n = 0, ev = 0;
      for (const e of vis) {
        const dd = Math.hypot(e.x - x, e.y - y); if (dd > it.radius) continue;
        const k = 1 - dd / (it.radius + 0.5);
        if (dd < 2.5) n++;
        ev += Math.min(1, (it.dmg * k) / Math.max(1, e.u.hp));
      }
      if (!best || ev > best.ev) best = { x, y, n, ev, t };
    }
    if (!best) return null;
    if (best.n >= 2) return best;
    // Einzelziel: nur wenn es in Deckung sitzt und der Schuss schlecht ist
    const t = best.t;
    if (!w.coverBetween(a, t.u) || !w.canSee(a, t.x, t.y)) return null;
    const h = wp.aimed ? w.hitChance(a, t.u, 'aimed') : w.hitChance(a, t.u, 'snap');
    return h < 0.4 && best.ev >= 0.5 && this.level >= 1 ? best : null;
  }

  // ======================= Suchen / Patrouille (kein bekannter Gegner) =======================
  _search(a, st, P, guard) {
    const w = this.w, L = this.L;
    if (guard) return null; // Wachen halten ihre Stellung mit vollen ZE (Reaktionsfeuer)
    const snap = w.modeCost(a, 'snap');
    const melee = !!WEAPONS[a.weapon].melee;
    // vorsichtiger Vormarsch: Rest-ZE fürs Reaktionsfeuer
    const budget = Math.min(a.tu - (melee ? 0 : snap), Math.round(a.maxTu * (melee ? 1 : 0.45 + 0.3 * P.aggr)));
    if (budget < 4) return null;
    let goal = null;
    // 1) verlorener Kontakt / altes Wissen
    let bt = -1;
    for (const e of this.mem.values()) {
      if (!e.u.alive || e.u.evac) continue;
      const age = w.turn - e.turn;
      if (age > L.mem + 3) continue;
      if (e.gone && Math.hypot(e.x - a.x, e.y - a.y) < 3) continue;
      if (e.turn > bt) { bt = e.turn; goal = e; }
    }
    // 2) Explosionsgeräusch
    if (!goal) { const n = this.noises.filter((q) => w.turn - q.turn <= 2 && Math.hypot(q.x - a.x, q.y - a.y) > 3).pop(); if (n) goal = n; }
    // 3) Landezone (die Landung war zu hören) – erst nach einigen Runden, in der Gruppe
    if (!goal && w.turn >= L.hunt && !this.lzChecked) {
      const lz = this._lz();
      if (Math.hypot(lz.x - a.x, lz.y - a.y) < 4 && w.canSee(a, lz.x, lz.y)) this.lzChecked = true;
      else goal = lz;
    }
    st.moves++;
    if (goal) { const p = this._pathToward(a, goal, budget, true); return p ? { type: 'move', path: p } : null; }
    // 4) Patrouille: kurzer Gang in der Umgebung, sonst Stellung halten
    if (this.rng() < 0.5) return null;
    const { dist, prev } = w.dijkstra(a, Math.min(budget, 28));
    const opts = [];
    for (let i = 0; i < w.N; i++) if (dist[i] < Infinity && dist[i] > 6 && this._free(i) && !w.fireCells[i]) opts.push(i);
    if (!opts.length) return null;
    const i = opts[Math.floor(this.rng() * opts.length)];
    return { type: 'move', path: w.buildPath(prev, i % w.W, (i / w.W) | 0) };
  }
  // Weg in Richtung Ziel, auf das ZE-Budget gekürzt; endet bevorzugt neben Deckung
  _pathToward(a, t, budget, preferCover) {
    const w = this.w;
    const full = w.dijkstra(a, Infinity, false);
    let best = null, bd = Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = t.x + dx, y = t.y + dy;
      if (!w.inb(x, y)) continue;
      const d = full.dist[y * w.W + x];
      if (d < bd) { bd = d; best = { x, y }; }
    }
    if (!best || bd === 0) return null;
    const path = w.buildPath(full.prev, best.x, best.y);
    let acc = 0, px = a.x, py = a.y; const cut = [];
    for (const s of path) { const c = s.x !== px && s.y !== py ? 6 : 4; if (acc + c > budget) break; acc += c; cut.push(s); px = s.x; py = s.y; }
    if (preferCover) for (let k = cut.length - 1, n = 0; k > 0 && n < 3; k--, n++) if (this._nearCover(cut[k].x, cut[k].y)) { cut.length = k + 1; break; }
    while (cut.length && !this._free(cut[cut.length - 1].y * w.W + cut[cut.length - 1].x)) cut.pop();
    return cut.length ? cut : null;
  }

  // ======================= Nahkämpfer (Klauenbestie): stürmen, sonst anschleichen =======================
  _thinkMelee(a, st, P, B, C) {
    const w = this.w, L = this.L, W = w.W;
    const cost = w.modeCost(a, 'snap');
    const left = this._maxShots(a) - st.shots;
    const guard = this._isGuard(a), an = this.anchor.get(a.id);
    let T = C.length ? B.concat(C) : B;
    if (guard) T = T.filter((e) => Math.hypot(e.x - an.x, e.y - an.y) <= P.leash + 10);
    if (!T.length) return st.moves ? null : this._search(a, st, P, guard);
    // angrenzendes, wirklich vorhandenes Ziel schlagen
    if (left > 0 && w.hasTu(a, cost)) {
      let bt = null, bs = -1;
      for (const e of T) {
        if (!e.now || Math.hypot(e.u.x - a.x, e.u.y - a.y) >= 1.6) continue;
        const s = (e.civ ? 0.4 : 1) * (1.5 - e.u.hp / e.u.maxHp);
        if (s > bs) { bs = s; bt = e; }
      }
      if (bt) { st.shots++; return { type: 'fire', target: bt.u, mode: 'snap' }; }
    }
    if (left <= 0 || st.moves >= 2 || a.tu < 4) return null;
    const { dist, prev } = w.dijkstra(a, a.tu);
    const stalk = (L.stalk || 0) * (P.stalk || 0);
    // 1) Sturm: Ziel in dieser Runde erreichbar und noch ZE für einen Hieb
    let best = null, bs = -Infinity;
    for (const e of T) for (const [dx, dy] of DIRS) {
      const x = e.x + dx, y = e.y + dy; if (!w.inb(x, y)) continue;
      const i = y * W + x, d = i === a.y * W + a.x ? 0 : dist[i];
      if (!(d <= a.tu - cost) || (d > 0 && !this._free(i)) || w.fireCells[i]) continue;
      const n = Math.min(left, Math.floor((a.tu - d) / cost));
      let watchers = 0;
      for (const b of B) if (b !== e && this._seesCell(b, x, y, true)) watchers++;
      // Zivilisten jagen, aber nicht mitten in die Schusslinie mehrerer Soldaten laufen
      if (e.civ && watchers >= 2) continue;
      const s = e.wt * (e.civ ? 0.35 * P.civ : 1) * Math.min(1.3, n * 0.8 * 58 / Math.max(20, e.now ? e.u.hp : 40)) - d * 0.002 - watchers * 0.05 * stalk;
      if (s > bs) { bs = s; best = { i, d }; }
    }
    if (best) {
      if (best.d === 0) return null;
      st.moves++;
      return { type: 'move', path: w.buildPath(prev, best.i % W, (best.i / W) | 0) };
    }
    // 2) Anschleichen: näher an das nächste Ziel, möglichst außer Sicht enden
    let focus = null, fd = Infinity, pd = null;
    // Rechenbudget: Wegstrecken nur zu den vier nächstgelegenen Zielen
    const near = T.filter((e) => !(e.civ && B.length)).sort((p, q) => Math.hypot(p.x - a.x, p.y - a.y) - Math.hypot(q.x - a.x, q.y - a.y)).slice(0, 4);
    for (const e of near) { const d = this._pathDist(a, e)[a.y * W + a.x]; if (d < fd) { fd = d; focus = e; } }
    if (!focus) focus = T[0];
    pd = this._pathDist(a, focus);
    let bi = -1; bs = -Infinity;
    const cur = pd[a.y * W + a.x];
    for (let i = 0; i < w.N; i++) {
      if (!(dist[i] > 0 && dist[i] <= a.tu) || !this._free(i) || w.fireCells[i]) continue;
      if (guard && Math.hypot((i % W) - an.x, ((i / W) | 0) - an.y) > P.leash) continue;
      const rem = pd[i] === Infinity ? 400 : pd[i];
      if (rem >= cur) continue;
      let s = -rem / 4;
      if (stalk > 0) { const x = i % W, y = (i / W) | 0; let seen = 0; for (const b of B) if (this._seesCell(b, x, y, true)) seen++; s -= seen * 3.5 * stalk; }
      if (s > bs) { bs = s; bi = i; }
    }
    if (bi < 0) return null;
    st.moves = 2;
    return { type: 'move', path: w.buildPath(prev, bi % W, (bi / W) | 0) };
  }

  // ======================= Klassische KI (Stufe 0 und „Patzer“ der Stufe 1) =======================
  // 1:1 das frühere alienAct() aus tactical.js, als Schritt-für-Schritt-Automat. Unterschied: Ohne Sichtkontakt wird nur
  // mit dem Gedächtnis bzw. der Landezone gejagt (omniscient = altes, allwissendes Verhalten, nur für den Simulator).
  _legacyTargets(a) {
    const w = this.w, terror = this.terror;
    return w.units.filter((t) => t.alive && !t.evac && (t.team === 'player' || (t.team === 'civ' && terror)) && w.canSee(a, t.x, t.y));
  }
  _legacy(a, st) {
    const w = this.w, wp = WEAPONS[a.weapon], rng = this.rng;
    const maxShots = a.boss ? 3 : w.turn === 1 ? 1 : 2;
    if (st.check) { st.check = false; if (!this._legacyTargets(a).length) return null; }
    if (st.guard++ >= 8 || st.shots >= maxShots) return null;
    let targets = this._legacyTargets(a);
    const soldiersSeen = targets.filter((t) => t.team === 'player');
    if (soldiersSeen.length) targets = soldiersSeen;
    if (targets.length) {
      if (wp.melee) {
        const t = targets.sort((p, q) => w.dist(a, p) - w.dist(a, q))[0];
        if (w.dist(a, t) < 1.6) {
          if (!w.hasTu(a, w.modeCost(a, 'snap'))) return null;
          st.shots++;
          return { type: 'fire', target: t, mode: 'snap' };
        }
        const p = this._legacyToward(a, t, 0);
        return p ? { type: 'move', path: p } : null;
      }
      if (a.grenades > 0 && w.hasTu(a, w.modeCost(a, 'grenade'))) {
        const gr = ITEMS[a.grenadeKind || 'alien'].radius + 0.6;
        const t = targets.find((tt) => w.units.filter((o) => o.alive && o.team === 'player' && w.dist(o, tt) < 2.5).length >= 2 && w.dist(a, tt) < 12
          && !w.units.some((o) => o.alive && o.team === 'alien' && w.dist(o, tt) < gr));
        if (t && rng() < 0.6) { st.shots++; return { type: 'grenade', x: t.x, y: t.y }; }
      }
      let best = null, bs = -1, bm = 'snap';
      for (const t of targets) for (const mode of ['aimed', 'snap', 'auto']) {
        if (!wp[mode] || !w.hasTu(a, w.modeCost(a, mode))) continue;
        const c = w.hitChance(a, t, mode) * (wp[mode].shots || 1) * (mode === 'aimed' ? 0.95 : 1);
        const score = c * (1.4 - t.hp / t.maxHp) * (t.team === 'player' ? 1.5 : 1);
        if (score > bs) { bs = score; best = t; bm = mode; }
      }
      if (!best) return null;
      if (w.hitChance(a, best, bm) < 0.3 && a.tu > w.modeCost(a, 'snap') + 12) {
        const p = this._legacyReposition(a, best);
        if (p) return { type: 'move', path: p };
      }
      st.shots += bm === 'auto' ? 2 : 1;
      return { type: 'fire', target: best, mode: bm };
    }
    // Kein Ziel sichtbar: suchen / patrouillieren
    let known;
    if (this.omniscient) known = w.units.filter((t) => t.alive && !t.evac && t.team === 'player');
    else {
      known = this._beliefs().concat([...this.mem.values()].filter((e) => e.gone && e.u.alive && w.turn - e.turn <= this.L.mem && Math.hypot(e.x - a.x, e.y - a.y) > 3));
      if (!known.length && w.turn >= (this.L.hunt || 4)) {
        const lz = this._lz();
        if (!this.lzChecked && Math.hypot(lz.x - a.x, lz.y - a.y) < 4 && w.canSee(a, lz.x, lz.y)) this.lzChecked = true;
        if (!this.lzChecked) known = [lz];
      }
    }
    const hunt = w.turn >= 4 || a.spec === 'beast' || a.boss === false && rng() < 0.15 * w.turn;
    if (a.guard && w.turn < 3 && rng() < 0.75) return null;
    if (a.boss && w.turn < 6) return null;
    const budget = Math.max(0, a.tu - w.modeCost(a, 'snap'));
    if (budget < 4) return null;
    st.check = true;
    if (hunt && known.length) {
      const t = known.sort((p, q) => w.dist(a, p) - w.dist(a, q))[0];
      const p = this._legacyToward(a, t, wp.melee ? 0 : w.modeCost(a, 'snap'));
      return p ? { type: 'move', path: p } : null;
    }
    const { dist, prev } = w.dijkstra(a, budget);
    const opts = [];
    for (let i = 0; i < w.N; i++) if (dist[i] < Infinity && dist[i] > 6) opts.push(i);
    if (!opts.length) return null;
    const i = opts[Math.floor(rng() * opts.length)];
    return { type: 'move', path: w.buildPath(prev, i % w.W, (i / w.W) | 0) };
  }
  _legacyToward(a, t, keepTu) {
    const w = this.w, budget = a.tu - keepTu;
    if (budget < 4) return null;
    const full = w.dijkstra(a, Infinity, false);
    let best = null, bd = Infinity;
    for (const [dx, dy] of DIRS) {
      const x = t.x + dx, y = t.y + dy;
      if (!w.inb(x, y)) continue;
      const d = full.dist[y * w.W + x];
      if (d < bd) { bd = d; best = { x, y }; }
    }
    if (!best) return null;
    const path = w.buildPath(full.prev, best.x, best.y);
    let acc = 0, px = a.x, py = a.y; const cut = [];
    for (const s of path) { const c = s.x !== px && s.y !== py ? 6 : 4; if (acc + c > budget) break; acc += c; cut.push(s); px = s.x; py = s.y; }
    return cut.length ? cut : null;
  }
  _legacyReposition(a, t) {
    const w = this.w, budget = a.tu - w.modeCost(a, 'snap');
    const { dist, prev } = w.dijkstra(a, budget);
    let best = null, bs = w.hitChance(a, t, 'snap') + 0.05;
    for (let i = 0; i < w.N; i++) {
      if (dist[i] === Infinity || dist[i] === 0) continue;
      const x = i % w.W, y = (i / w.W) | 0;
      if (Math.hypot(x - t.x, y - t.y) > 14 || !w.los(x, y, t.x, t.y)) continue;
      const ox = a.x, oy = a.y; a.x = x; a.y = y;
      let s = w.hitChance(a, t, 'snap');
      const covered = w.coverBetween(t, a);
      a.x = ox; a.y = oy;
      if (covered) s += 0.12;
      s -= dist[i] * 0.004;
      if (s > bs) { bs = s; best = { x, y }; }
    }
    return best ? w.buildPath(prev, best.x, best.y) : null;
  }
}
