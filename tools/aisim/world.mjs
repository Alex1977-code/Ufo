// Kopf-loser Bodenkampf (F2): führt die ECHTEN Regel-Methoden aus js/tactical.js ohne Browser aus.
//
// tactical.js lässt sich in Node nicht importieren (three.js, DOM). Deshalb werden die Regel-Methoden als Quelltext aus der
// Klasse Tactical herausgelöst (Liste METHODS), `async`/`await` entfernt und in eine Klasse ohne Grafik gesetzt.
// Darstellung (Partikel, Kamera, Figuren, Töne) ist durch leere Funktionen ersetzt; Regeln, Zufallsfolge und Reihenfolge
// der Abläufe (Bewegung → Mine → Sicht → Reaktionsfeuer …) sind damit identisch mit dem Spiel und folgen jeder Änderung.
// Eigene (nicht übernommene) Teile: Sichtfeld des Spielers (visAt: gleiche Regel canSee, aber je Feld bei Bedarf statt als
// ganze Karte), Einheiten-Aufstellung (wie spawnUnits, ohne Modelle) und der Rundenwechsel (wie endTurn, ohne Banner).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateMap, WALLS } from '../../js/tacmap.js';
import { WEAPONS, ARMORS, ALIENS, ITEMS, BELT_SLOTS, effWeapon, ammoFits, ammoList, defaultLoad } from '../../js/data.js';
import { alienCount } from '../../js/game.js';
import { recordKill, wreckRowCell, clearRowWreck } from '../../js/tacrules.js';
import { clamp, rand, randInt, randRange, choice, shuffle, lerp, smooth } from '../../js/util.js';
import { AlienAI } from '../../js/alienai.js';

const SRC_PATH = fileURLToPath(new URL('../../js/tactical.js', import.meta.url));

// Regel-Methoden, die unverändert aus tactical.js übernommen werden
const METHODS = [
  'addAlien', 'addUnit', 'cellPos', 'inb', 'wallAt', 'blocksMove', 'blocksSight', 'inSmoke', 'litByFlare', 'unitAt', 'koAt', 'unitsInCell', 'mineAt', 'burning',
  'weaponOf', 'needsReload', 'dist', 'los', 'canSee', 'dijkstra', 'buildPath', 'modeCost', 'itemCost', 'reloadCost', 'beltEntry', 'beltSlots', 'hasTu', 'spendTu',
  'coverBetween', 'hitChance', 'moveUnit', 'reactionFire', 'fire', 'shoot', 'rollDamage', 'hurt', 'damage', 'knockOut', 'hurtKo', 'wake', 'kill',
  'damageWall', 'flushBlasts', 'throwGrenade', 'useBelt', 'consumeBelt', 'rebuildSmoke', 'decayEffects', 'explode', 'fullWall', 'flammable', 'igniteArea', 'setFire', 'burnTick',
  'autoAmmoSlot', 'reload', 'firstMode', 'stunrodChance', 'alienBrain', 'aiNote', 'alienTurn', 'alienAct', 'civilianTurn', 'checkEnd',
];

function extract(src, name) {
  const lines = src.split('\n');
  const re = new RegExp(`^  (?:async )?${name}\\(`);
  const s = lines.findIndex((l) => re.test(l));
  if (s < 0) throw new Error(`aisim: Methode ${name}() nicht in tactical.js gefunden`);
  let e = s;
  const bal = (l) => (l.match(/{/g) || []).length - (l.match(/}/g) || []).length;
  if (bal(lines[s]) !== 0) { e = s + 1; while (e < lines.length && lines[e] !== '  }') e++; }
  return lines.slice(s, e + 1).join('\n').replace(/^  async /, '  ').replace(/\bawait\s+/g, '');
}

class V3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } add() { return this; } copy() { return this; } set() { return this; } clone() { return this; } multiplyScalar() { return this; } }
const THREE = { Vector3: V3, Color: V3 };
const nop = () => {};
export const stubObj = () => ({ position: new V3(), rotation: { y: 0 }, userData: {}, visible: true, traverse: nop });

export const SimGame = { cheats: {}, c: { lastMonth: 0, stock: {} }, tech: new Set(), has(id) { return this.tech.has(id); } };

function buildRules() {
  const src = readFileSync(SRC_PATH, 'utf8');
  const h0 = src.indexOf('const DIRS = '), h1 = src.indexOf('\n}\n', src.indexOf('class Heap {')) + 3;
  if (h0 < 0 || h1 < h0) throw new Error('aisim: Konstantenblock in tactical.js nicht gefunden');
  const fig = src.match(/^const FIG_STEP = [^;]+;/m)?.[0] || 'const FIG_STEP = 0.3;';
  const body = `${src.slice(h0, h1)}\n${fig}\nreturn class Rules {\n${METHODS.map((m) => extract(src, m)).join('\n')}\n};`;
  const scope = {
    THREE, WALLS, WEAPONS, ARMORS, ALIENS, ITEMS, BELT_SLOTS, effWeapon, ammoFits, ammoList, defaultLoad, Game: SimGame, Input: { rumble: nop },
    toast: nop, sfx: nop, banner: nop, setMusicMood: nop, floatText: nop, sleep: nop, clamp, rand, randInt, randRange, choice, shuffle, lerp, smooth,
    recordKill, wreckRowCell, clearRowWreck, AlienAI, makeAlien: stubObj, TILE: 2, setTimeout: nop,
  };
  return new Function(...Object.keys(scope), body)(...Object.values(scope));
}
const Rules = buildRules();

const PROPS = new Proxy({}, { get: () => ({ show: nop, base: {}, zero: 0, members: null }) });

export class SimWorld extends Rules {
  // opts: { site: { kind, ufoType }, biome, night, squad: [Soldat …], month, map (optional: fertige Karte), ai: { level, omniscient, params } }
  constructor(opts) {
    super();
    this.opts = opts; this.site = opts.site;
    SimGame.c.lastMonth = opts.month || 0;
    SimGame.tech = new Set(opts.tech || []);
    this.engine = { settings: { animSpeed: 1, aiLevel: opts.ai?.level } };
    this.map = opts.map || generateMap({ biome: opts.biome, ufoType: opts.site.kind === 'terror' || opts.site.kind === 'hive' ? null : opts.site.ufoType, kind: opts.site.kind, night: !!opts.night });
    const m = this.map;
    this.W = m.W; this.H = m.H; this.N = m.W * m.H;
    this.units = []; this.turn = 1; this.phase = 'player'; this.busy = false; this.ended = false; this.won = null; this.disposed = false;
    this.occ = new Int16Array(this.N).fill(-1);
    this.smokeCells = new Uint8Array(this.N); this.fireCells = new Uint8Array(this.N); this.fireGen = new Uint8Array(this.N); this.fireSmoke = new Uint8Array(this.N);
    this.fireCount = 0; this.smokes = []; this.flares = []; this.mines = []; this.charges = []; this.blastQueue = [];
    this.result = { kills: {}, corpses: [], civSaved: 0, civKilled: 0, itemsUsed: {}, captured: {}, ammoLoot: {} };
    this.camT = {}; this.scene = { add: nop, remove: nop }; this.props = PROPS; this.selected = null; this.target = null; this.shake = 0;
    this.explored = new Proxy({}, { get: () => 0 });
    this.vis = new Proxy({}, { get: (_, k) => (this.visAt(+k) ? 1 : 0) });
    this._visV = new Uint8Array(this.N); this._visE = new Int32Array(this.N).fill(-1); this.epoch = 0;
    this.stat = { alienMs: 0, alienTurns: 0, alienActs: 0 };
    if (!opts.noSpawn) this.spawnUnits();
    this.ai = new AlienAI(this, { level: opts.ai?.level, omniscient: !!opts.ai?.omniscient, params: opts.ai?.params });
    // Rechenzeit der KI als CPU-Zeit (unabhängig von der Auslastung des Rechners): Summe und Maximum je Alien-Aktivierung
    if (opts.cpuTime) {
      const ai = this.ai, next = ai.next.bind(ai), per = new Map();
      this.cpu = { us: 0, maxUs: 0 };
      ai.next = (a) => {
        const c0 = process.cpuUsage(); const r = next(a); const c = process.cpuUsage(c0), us = c.user + c.system;
        this.cpu.us += us;
        const k = this.turn * 1000 + a.id, v = (per.get(k) || 0) + us; per.set(k, v); if (v > this.cpu.maxUs) this.cpu.maxUs = v;
        return r;
      };
    }
  }

  // ---- Darstellung: leer ----
  refreshUi() {} updateAlienBadges() {} updateHover() {} computeRange() {} clearTarget() {} clearPath() {}
  faceTo() {} figAim() {} figShot() {} figDone() {} floatAt() {} floatCell() {} spark() {} emit() {} flash() {} scorch() {}
  deathEffects() {} koEffects() {} standUp() {} removeObj() {} projectile() {} cycleUnit() {} select() {}
  frame() { return 1e3; }
  muzzleWorld() { return new V3(); }
  bodyPoint() { return new V3(); }
  removeMine(m) { this.mines = this.mines.filter((q) => q !== m); }
  finish(won) { this.ended = true; this.won = !!won; }

  // ---- Wurf: nur die Streuung aus lobObject() (Rest ist Flugbahn-Animation) ----
  lobObject(u, tx, ty) {
    const acc = clamp(u.acc / 100 + 0.2, 0.3, 0.95);
    if (rand() > acc) { tx = clamp(tx + randInt(-2, 2), 0, this.W - 1); ty = clamp(ty + randInt(-2, 2), 0, this.H - 1); }
    return { x: tx, y: ty };
  }

  // ---- Sichtfeld des Spielers: gleiche Regel wie updateVisibility() (irgendein Soldat sieht das Feld), je Feld bei Bedarf ----
  visAt(i) {
    if (this._visE[i] === this.epoch) return this._visV[i];
    const x = i % this.W, y = (i / this.W) | 0;
    let v = 0;
    for (const u of this.units) {
      if (!u.alive || u.team !== 'player' || u.evac) continue;
      if ((u.x === x && u.y === y) || this.canSee(u, x, y)) { v = 1; break; }
    }
    this._visE[i] = this.epoch; this._visV[i] = v;
    return v;
  }
  isVisibleAlien(u) { return !!(u.revealed || this.visAt(u.y * this.W + u.x)); }
  knownBlocker(u, o) {
    if (u.team !== 'player') return true;
    if (o.team === 'player') return true;
    if (o.team === 'alien') return this.isVisibleAlien(o);
    return !!this.visAt(o.y * this.W + o.x);
  }
  updateVisibility(initial = false) {
    const before = new Set();
    for (const u of this.units) if (u.team === 'alien' && u.alive && this.isVisibleAlien(u)) before.add(u.id);
    this.epoch++;
    const spotted = [];
    for (const u of this.units) if (u.team === 'alien' && u.alive && !initial && !before.has(u.id) && this.isVisibleAlien(u)) spotted.push(u);
    return spotted;
  }

  // ---- Aufstellung wie Tactical.spawnUnits() (ohne Modelle, Ausrüstung ohne Lagerprüfung) ----
  spawnUnits() {
    const m = this.map, site = this.opts.site;
    const spawns = m.playerSpawns.slice();
    this.opts.squad.forEach((s, i) => {
      const sp = spawns[i]; if (!sp) return;
      const arm = ARMORS[s.armor] || ARMORS.none;
      const wid = WEAPONS[s.weapon] ? s.weapon : 'rifle', W0 = WEAPONS[wid];
      const load = W0.mag ? { id: s.load && ammoFits(wid, s.load) ? s.load : defaultLoad(wid), rounds: W0.mag } : null;
      const belt = [];
      for (let k = 0; k < BELT_SLOTS; k++) {
        const id = Array.isArray(s.items) ? s.items[k] : null, it = id && ITEMS[id];
        if (!it || (it.kind === 'ammo' && !ammoFits(wid, id))) { belt.push(null); continue; }
        belt.push(it.kind === 'ammo' ? { id, uses: 1, rounds: null } : { id, uses: it.uses || 1 });
      }
      this.addUnit({ team: 'player', name: s.name, soldier: s, x: sp.x, y: sp.y, hp: s.hp + arm.hp, tu: s.tu, acc: s.acc, react: s.react, armor: arm.armor, weapon: wid,
        belt, load, healed: 0, captures: 0, stun: 0, obj: stubObj(), sight: m.night ? 12 : 20, rank: s.rank });
    });
    const { roster, n } = alienCount(site, this.opts.month || 0);
    const inUfo = m.alienSpawns.filter((s) => s.inUfo), outUfo = m.alienSpawns.filter((s) => !s.inUfo);
    const used = new Set();
    if (site.kind === 'hive' && m.boss) { this.addAlien('hive', m.boss.x, m.boss.y, true); used.add(m.boss.y * m.W + m.boss.x); }
    const pick = (list) => { for (const s of list) { const k = s.y * m.W + s.x; if (!used.has(k) && !m.at(s.x, s.y).wall) { used.add(k); return s; } } return null; };
    for (let i = 0; i < n; i++) {
      const type = choice(roster);
      const sp = (m.ufo && rand() < (m.alienSpawnMix || 0.6) ? pick(inUfo) : pick(outUfo)) || pick(m.alienSpawns) || pick(inUfo);
      if (!sp) break;
      this.addAlien(type, sp.x, sp.y, !!sp.inUfo);
    }
    if (site.kind === 'terror') {
      for (let i = 0; i < 8; i++) {
        const sp = pick(shuffle(m.civSpawns.slice())); if (!sp) break;
        this.addUnit({ team: 'civ', name: 'Zivilist', x: sp.x, y: sp.y, hp: 20, tu: 50, acc: 0, react: 0, armor: 0, weapon: null, obj: stubObj(), sight: 12 });
      }
    }
  }

  // ---- Knien wie toggleKneel() ----
  kneel(u) {
    const cost = u.kneel ? 8 : 4;
    if (!this.hasTu(u, cost)) return false;
    this.spendTu(u, cost); u.kneel = !u.kneel; return true;
  }

  // ---- Rundenwechsel wie endTurn() (ohne Sprengladungen/Banner) ----
  endTurn() {
    if (this.ended) return;
    this.phase = 'alien';
    for (const u of this.units) { u.revealed = false; if (u.alive && u.team === 'alien') { u.tu = u.wokeHalf ? Math.round(u.maxTu / 2) : u.maxTu; u.wokeHalf = false; } }
    const ai = this.alienBrain(), ms0 = ai.stats.ms, a0 = ai.stats.acts;
    this.alienTurn();
    this.stat.alienMs += ai.stats.ms - ms0; this.stat.alienActs += ai.stats.acts - a0; this.stat.alienTurns++;
    if (this.ended) return;
    this.civilianTurn();
    if (this.ended) return;
    this.turn++;
    this.decayEffects();
    if (this.losDirty) { this.losDirty = false; this.updateVisibility(); }
    this.flushBlasts();
    if (this.ended) return;
    for (const u of this.units) if (u.alive && u.team !== 'alien') u.tu = u.maxTu;
    for (const u of this.units) {
      if (!(u.stun > 0)) continue;
      u.stun = Math.max(0, u.stun - Math.round(u.maxHp * 0.10));
      if (u.ko && u.stun < u.hp && this.occ[u.y * this.W + u.x] < 0) { this.wake(u, Math.round(u.maxTu / 2)); if (u.team === 'alien') u.wokeHalf = true; }
    }
    this.phase = 'player';
    this.updateVisibility();
  }
}

// Leere Testkarte (für Unit-Tests): rows = Zeilen aus Zeichen. '.' frei, '#' Mauer (volle Deckung), 'c' Kiste (halbe Deckung),
// 'w' Fenster. Liefert eine Karte im Format von generateMap().
export function testMap(rows, { night = false, kind = 'crash' } = {}) {
  const H = rows.length, W = rows[0].length;
  const T = { '#': 'brick', c: 'crate', w: 'window', h: 'hedge' };
  const cells = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const t = T[rows[y][x]]; cells.push({ floor: 'grass', wall: t ? { type: t, hp: WALLS[t].hp } : null }); }
  const map = { W, H, biome: 'farm', night, kind, cells, lz: [{ x: W >> 1, y: H - 1 }], playerSpawns: [], alienSpawns: [], civSpawns: [], ufo: null, lights: [], props: [], buildings: [], deco: [] };
  map.at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? cells[y * W + x] : null);
  return map;
}
