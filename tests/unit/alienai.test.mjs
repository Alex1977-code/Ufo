// F2: Gegner-KI (js/alienai.js) – deterministische Entscheidungen auf kleinen Testkarten.
// Die Welt ist der Kopf-los-Simulator (tools/aisim/world.mjs), der die echten Regel-Methoden aus js/tactical.js ausführt.
import test from 'node:test';
import assert from 'node:assert';
import { SimWorld, testMap, stubObj } from '../../tools/aisim/world.mjs';
import { AlienAI, AI_DEFAULT_LEVEL, AI_LEVELS } from '../../js/alienai.js';
import { ALIENS } from '../../js/data.js';
import { setSeed } from '../../js/util.js';

// Welt ohne Zufall in der Bewertung (noise/blunder 0); Würfel der Regeln über setSeed fest
function world(rows, { level = 2, params = {}, kind = 'crash', night = false, seed = 7 } = {}) {
  setSeed(seed);
  return new SimWorld({ site: { kind, ufoType: 'scout' }, map: testMap(rows, { night, kind }), squad: [], noSpawn: true, ai: { level, params: level ? { noise: 0, blunder: 0, peek: 1, ...params } : params } });
}
const soldier = (w, x, y, o = {}) => w.addUnit({ team: 'player', name: 'S', x, y, hp: 40, tu: 55, acc: 60, react: 50, armor: 0, weapon: 'rifle', load: { id: 'mag', rounds: 24 }, belt: [], obj: stubObj(), sight: w.map.night ? 12 : 20, ...o });
// Alien-Runde ausführen und alle KI-Aktionen mitschreiben
function alienRound(w) {
  const log = [], next = w.ai.next.bind(w.ai);
  w.ai.next = (a) => { const act = next(a); if (act) log.push({ a, ...act, from: { x: a.x, y: a.y }, sees: act.type === 'fire' ? w.canSee(a, act.target.x, act.target.y) : null }); return act; };
  w.endTurn();
  w.ai.next = next;
  return log;
}
const open = (n, W = 21) => Array.from({ length: n }, () => '.'.repeat(W));
const put = (rows, x, y, ch) => { rows[y] = rows[y].slice(0, x) + ch + rows[y].slice(x + 1); };

test('Stufen: Standard ist gültig, Stufe 0 klassisch, ungültige Werte fallen auf den Standard zurück', () => {
  assert.ok(AI_DEFAULT_LEVEL >= 1 && AI_DEFAULT_LEVEL < AI_LEVELS.length);
  assert.ok(AI_LEVELS[0].legacy);
  const w = world(open(8));
  for (const [v, want] of [[undefined, AI_DEFAULT_LEVEL], [null, AI_DEFAULT_LEVEL], ['x', AI_DEFAULT_LEVEL], [-3, 0], [99, AI_LEVELS.length - 1], ['2', 2]]) {
    const ai = new AlienAI(w, { level: v });
    assert.strictEqual(ai.level, want, `aiLevel ${v}`);
  }
  for (const [id, a] of Object.entries(ALIENS)) assert.ok(a.ai && typeof a.ai.aggr === 'number', `Persönlichkeit für ${id}`);
});

test('schießt nicht durch Wände: Feuer nur mit eigener Sichtlinie', () => {
  for (const level of [0, 1, 2, 3]) {
    const rows = open(15);
    for (let y = 0; y < 12; y++) put(rows, 10, y, '#'); // Mauer mit Lücke unten
    const w = world(rows, { level });
    const s = soldier(w, 14, 5);
    const a = w.addAlien('vael_s', 6, 5);
    w.damage = () => {};
    // der Soldat ist bekannt (z. B. gehört), aber hinter der Mauer
    w.ai.mem.set(s.id, { u: s, x: s.x, y: s.y, turn: w.turn, now: false, heard: false, gone: false, civ: false });
    assert.ok(!w.canSee(a, s.x, s.y));
    let fired = 0;
    for (let t = 0; t < 4 && !w.ended; t++) for (const e of alienRound(w)) if (e.type === 'fire') { fired++; assert.ok(e.sees, `Stufe ${level}: Schuss ohne Sichtlinie von ${e.from.x},${e.from.y}`); }
    if (level >= 2) assert.ok(fired > 0 || !s.alive || a.x !== 6, `Stufe ${level}: Alien umgeht die Mauer`);
  }
});

test('kennt keine versteckten Soldaten: Entscheidungen hängen nicht von ungesehenen Positionen ab', () => {
  const run = (level, sx, sy) => {
    const rows = open(15);
    for (let x = 0; x < 21; x++) put(rows, x, 8, '#'); // durchgehende Mauer: Süden ist nie einsehbar
    const w = world(rows, { level });
    w.turn = 6; // spät genug, dass die klassische KI „jagen“ würde
    soldier(w, sx, sy);
    w.addAlien('vael_s', 4, 3); w.addAlien('vael', 15, 2); w.addAlien('beast', 10, 5);
    setSeed(99);
    const log = alienRound(w);
    assert.strictEqual(w.ai.mem.size, 0, `Stufe ${level}: Gedächtnis bleibt leer`);
    assert.ok(!log.some((e) => e.type === 'fire' || e.type === 'grenade'));
    return JSON.stringify(log.map((e) => [e.a.id, e.type, e.path ? e.path[e.path.length - 1] : 0]));
  };
  for (const level of [0, 1, 2, 3]) assert.strictEqual(run(level, 2, 12), run(level, 18, 13), `Stufe ${level}: gleiche Züge, egal wo der versteckte Soldat steht`);
});

test('Wegsuche verrät keine versteckten Soldaten: Soldat ungesehen im einzigen Durchgang oder anderswo → gleiche Züge', () => {
  // F5-Befund 2: knownBlocker() zählte für Aliens jede Einheit als Hindernis. Steht ein ungesehener Soldat im einzigen
  // Durchgang nach Süden (Schacht x=20, Zeilen 6–8), war die Landezone „unerreichbar“ und das Alien blieb stehen.
  const run = (level, sx, sy) => {
    const rows = open(15);
    for (const y of [6, 7, 8]) for (let x = 0; x < 20; x++) put(rows, x, y, '#');
    const w = world(rows, { level });
    w.turn = 6;
    const s = soldier(w, sx, sy);
    const a = w.addAlien('vael_s', 3, 2);
    assert.ok(!w.canSee(a, s.x, s.y));
    setSeed(99);
    const log = alienRound(w);
    assert.strictEqual(w.ai.mem.size, 0, `Stufe ${level}: Soldat bleibt unbekannt`);
    return JSON.stringify(log.map((e) => [e.a.id, e.type, e.path ? e.path[e.path.length - 1] : 0]));
  };
  for (const level of [0, 1, 2, 3]) {
    const inShaft = run(level, 20, 8), elsewhere = run(level, 2, 13);
    assert.strictEqual(inShaft, elsewhere, `Stufe ${level}: gleiche Züge, egal ob der versteckte Soldat den Durchgang versperrt`);
    if (level >= 1) assert.match(inShaft, /move/, `Stufe ${level}: Alien bricht Richtung Landezone auf`);
  }
});

test('läuft gegen einen unbekannten Soldaten: hält davor an, kennt ihn danach, kein Doppelbelegen, Runde endet', () => {
  const setup = (level) => {
    const rows = open(9, 21).map((r, y) => (y === 4 ? r : '#'.repeat(21))); // Gang in Zeile 4, ein Feld breit
    const w = world(rows, { level });
    w.turn = 6;
    w.map.lz = [{ x: 20, y: 4 }];
    const s = soldier(w, 6, 4, { tu: 0 });
    const a = w.addAlien('vael_s', 2, 4);
    w.smokeCells[4 * w.W + 5] = 1; // Rauch direkt vor dem Soldaten: unsichtbar bis zum Zusammenstoß
    w.damage = () => {};
    w.ai.sense();
    assert.ok(!w.canSee(a, s.x, s.y) && !w.ai.knows(s));
    return { w, s, a };
  };
  for (const level of [0, 1, 2, 3]) {
    let { w, s, a } = setup(level);
    // die Wegsuche der Aliens plant durch den unbekannten Soldaten hindurch …
    const { dist, prev } = w.dijkstra(a, Infinity);
    assert.ok(dist[4 * w.W + 9] < Infinity, `Stufe ${level}: Weg hinter den Soldaten gilt als frei`);
    // … moveUnit hält vor ihm an, und der Zusammenstoß macht ihn bekannt
    w.moveUnit(a, w.buildPath(prev, 9, 4));
    assert.deepStrictEqual([a.x, a.y], [5, 4], `Stufe ${level}: Alien steht vor dem Soldaten`);
    assert.ok(w.ai.knows(s), `Stufe ${level}: Soldat ist nach dem Zusammenstoß bekannt`);
    assert.strictEqual(w.dijkstra(a, Infinity).dist[4 * w.W + 9], Infinity, `Stufe ${level}: jetzt ein Hindernis`);
    // eine ganze Alienrunde: Zusammenstoß unterwegs, danach endet die Aktivierung nach wenigen Aktionen, niemand teilt ein Feld
    ({ w, s, a } = setup(level));
    const log = alienRound(w);
    assert.ok(w.ai.mem.has(s.id) && log.length <= 14, `Stufe ${level}: ${log.length} Aktionen, Soldat bekannt`);
    assert.deepStrictEqual([a.x, a.y], [5, 4]);
    const cells = w.units.filter((u) => u.alive).map((u) => u.y * w.W + u.x);
    assert.strictEqual(new Set(cells).size, cells.length, `Stufe ${level}: keine zwei Einheiten auf einem Feld`);
    for (const u of w.units) if (u.alive) assert.strictEqual(w.occ[u.y * w.W + u.x], u.id);
  }
});

test('verdeckte Werte: Rest-ZE gesehener Soldaten und Waffe nur gehörter Soldaten gehen nicht in die Gefahr ein', () => {
  // F5-Befund 4: Reaktionsfeuer-Gefahr las die exakten Rest-ZE, die Bedrohung die echte Waffe auch bei „nur gehört“.
  const danger = (mod, heard, tuLeft = 1) => {
    const w = world(open(15), { level: 2 });
    w.turn = 3;
    const s = soldier(w, 16, 7, mod);
    s.tu = Math.round(s.maxTu * tuLeft);
    const a = w.addAlien('vael_s', 4, 7);
    if (heard) w.ai.mem.set(s.id, { u: s, x: 15, y: 8, turn: w.turn, now: false, heard: true, gone: false, civ: false });
    else w.ai.sense();
    const B = w.ai._beliefs();
    assert.strictEqual(B.length, 1);
    w.ai._see = new Map(); w.ai._watch = null;
    const i = 7 * w.W + 8;
    return [w.ai._threat(a, B[0], 8, 7, true), w.ai._watchAt(a, B, i)];
  };
  const fresh = danger({}, false, 1), spent = danger({}, false, 0.2);
  assert.ok(fresh[1] > 0, 'Reaktionsfeuer-Gefahr wird geschätzt');
  assert.deepStrictEqual(spent, fresh, 'gleiche Gefahr, egal wie viele ZE der gesehene Soldat noch hat');
  const weak = danger({ weapon: 'pistol' }, true), strong = danger({ weapon: 'hplasma' }, true);
  assert.ok(weak[0] > 0);
  assert.deepStrictEqual(strong, weak, 'gleiche Gefahr, egal welche Waffe der nur gehörte Soldat trägt');
  // gesehene Waffe darf zählen (sie ist sichtbar)
  assert.ok(danger({ weapon: 'hplasma' }, false)[0] > danger({ weapon: 'pistol' }, false)[0]);
});

test('klassische KI ohne Allwissen jagt nur zur Landezone, die alte (nur Simulator) direkt zum Soldaten', () => {
  const mk = (omniscient) => {
    const rows = open(30, 30);
    for (let x = 0; x < 12; x++) put(rows, x, 22, '#'); // Sichtschutz vor dem Soldaten
    setSeed(3);
    const w = new SimWorld({ site: { kind: 'crash', ufoType: 'scout' }, map: testMap(rows), squad: [], noSpawn: true, ai: { level: 0, omniscient } });
    w.map.lz = [{ x: 28, y: 29 }];
    w.turn = 6;
    const s = soldier(w, 1, 28); // weit weg von der Landezone, nie gesehen (außerhalb der Sichtweite)
    const a = w.addAlien('vael_s', 14, 8);
    w.damage = () => {};
    for (let t = 0; t < 3; t++) { s.tu = 0; alienRound(w); }
    return { soldier: Math.hypot(a.x - s.x, a.y - s.y), lz: Math.hypot(a.x - 28, a.y - 29), found: w.canSee(a, s.x, s.y) };
  };
  const fair = mk(false), old = mk(true);
  assert.ok(fair.lz < 8 && fair.soldier > 15, `faire KI läuft zur Landezone (${fair.lz.toFixed(1)} Felder davor)`);
  assert.ok(old.found && !fair.found && old.soldier < fair.soldier - 8, `alte KI läuft zielgenau zum versteckten Soldaten (${old.soldier.toFixed(1)} Felder davor)`);
});

test('nutzt Deckung: endet hinter halber Deckung oder außer Sicht, statt frei zu stehen', () => {
  const rows = open(13);
  put(rows, 6, 5, 'c'); put(rows, 6, 6, 'c'); put(rows, 6, 7, 'c'); // Kistenreihe zwischen den Parteien
  const w = world(rows, { level: 2 });
  const s1 = soldier(w, 16, 6), s2 = soldier(w, 16, 8);
  const a = w.addAlien('vael', 2, 6);
  for (let t = 0; t < 2; t++) alienRound(w);
  assert.ok(a.alive);
  const covered = [s1, s2].filter((s) => s.alive).every((s) => !w.los(s.x, s.y, a.x, a.y) || w.coverBetween(s, a));
  assert.ok(covered, `Vael steht gedeckt (steht auf ${a.x},${a.y})`);
  assert.ok(a.kneel, 'und kniet hinter der Deckung');
});

test('flankiert: drei Angreifer kreisen das Ziel ein (Kontrolle: ohne Flankenparameter bleiben sie auf einer Seite)', () => {
  const run = (flank) => {
    const rows = open(30, 30);
    put(rows, 14, 14, 'c'); put(rows, 14, 15, 'c'); put(rows, 14, 16, 'c'); // Soldat sitzt hinter Kisten Richtung Westen
    for (const [x, y] of [[8, 8], [9, 8], [8, 9], [10, 20], [10, 21], [11, 21], [16, 6], [17, 6], [16, 24], [17, 24], [6, 14], [6, 15]]) put(rows, x, y, '#'); // Sichtschutz an den Flanken
    const w = world(rows, { level: 3, params: { flank } });
    const s = soldier(w, 15, 15);
    w.damage = () => {}; // Ziel bleibt unversehrt, damit die Bewegung über mehrere Runden messbar ist
    const A = [w.addAlien('vael_s', 1, 13), w.addAlien('vael_s', 1, 15), w.addAlien('vael_s', 1, 17)];
    w.ai.mem.set(s.id, { u: s, x: s.x, y: s.y, turn: w.turn, now: false, heard: false, gone: false, civ: false });
    let bearings = null;
    for (let t = 0; t < 4; t++) {
      s.tu = 0;
      const log = alienRound(w);
      if (t === 0) bearings = A.map((a) => w.ai.plan.get(a.id).bearing);
      for (const e of log) if (e.type === 'fire') assert.ok(e.sees);
    }
    const th = A.map((a) => Math.atan2(a.y - s.y, a.x - s.x));
    let spread = 0;
    for (const p of th) for (const q of th) { let d = Math.abs(p - q); if (d > Math.PI) d = 2 * Math.PI - d; spread = Math.max(spread, d); }
    return { spread, bearings };
  };
  const on = run(1.3), off = run(0);
  assert.ok(on.bearings.every((b) => b != null) && Math.abs(on.bearings[0] - on.bearings[2]) > 1.5, 'aufgefächerte Anmarschrichtungen');
  assert.ok(on.spread > 1.2, `Angreifer stehen um das Ziel verteilt (${(on.spread * 57.3).toFixed(0)}°)`);
  assert.ok(on.spread > off.spread + 0.8, `deutlich weiter als ohne Flankieren (${(off.spread * 57.3).toFixed(0)}°)`);
});

test('tritt aus der Deckung, schießt und geht zurück (kein Stehenbleiben im Freien)', () => {
  const rows = open(15);
  for (let y = 4; y < 9; y++) put(rows, 6, y, '#');
  const w = world(rows, { level: 2 });
  const s = soldier(w, 15, 6); s.tu = 0;
  w.damage = () => {};
  const a = w.addAlien('vael_s', 5, 6);
  w.ai.mem.set(s.id, { u: s, x: s.x, y: s.y, turn: w.turn, now: false, heard: false, gone: false, civ: false });
  w.turn = 2;
  const log = alienRound(w);
  const types = log.map((e) => e.type).join(',');
  assert.match(types, /^move,(fire,)+move/, `Ablauf ${types}`);
  assert.ok(!w.los(s.x, s.y, a.x, a.y), 'steht am Ende wieder außer Sicht');
});

test('Wachen halten ihre Stellung, solange nichts bekannt ist; Streifen suchen', () => {
  const w = world(open(20, 24), { level: 2 });
  w.turn = 8;
  soldier(w, 22, 18, { sight: 1 });
  const g = w.addAlien('vael_s', 3, 3, true), p = w.addAlien('vael_s', 3, 6, false);
  const rows = w.map; rows.lz = [{ x: 12, y: 19 }];
  for (let x = 0; x < 24; x++) if (x !== 12) w.map.at(x, 12).wall = { type: 'brick', hp: 70 }; // Mauer mit Tor
  w.ai.sense(); assert.strictEqual(w.ai.mem.size, 0);
  alienRound(w);
  assert.deepStrictEqual([g.x, g.y, g.tu], [3, 3, g.maxTu], 'Wache steht mit vollen ZE');
  assert.ok(p.y > 6, 'Streife rückt Richtung Landezone vor');
  assert.ok(p.tu >= w.modeCost(p, 'snap'), 'und behält ZE fürs Reaktionsfeuer');
});

test('Granaten nur auf Gruppen oder Ziele in Deckung', () => {
  const mk = (two) => {
    const w = world(open(13), { level: 3 });
    soldier(w, 14, 6); if (two) soldier(w, 14, 7);
    const a = w.addAlien('krull', 5, 6); a.grenades = 1;
    w.turn = 2;
    return alienRound(w);
  };
  assert.ok(!mk(false).some((e) => e.type === 'grenade'), 'Einzelziel ohne Deckung: keine Granate');
  assert.ok(mk(true).some((e) => e.type === 'grenade'), 'zwei Soldaten nebeneinander: Granate');
});

test('Rückzug bei niedriger LP: schwer verletzter Vael geht außer Sicht', () => {
  const rows = open(13);
  for (let y = 3; y < 10; y++) put(rows, 4, y, '#');
  const w = world(rows, { level: 2 });
  const s1 = soldier(w, 15, 5), s2 = soldier(w, 15, 8); s1.tu = s2.tu = 0; // Zug beendet: kein Reaktionsfeuer auf dem Rückweg
  const a = w.addAlien('vael', 6, 6); a.hp = 6;
  w.turn = 3;
  alienRound(w);
  assert.ok(a.alive && !w.los(s1.x, s1.y, a.x, a.y) && !w.los(s2.x, s2.y, a.x, a.y), `Vael ist außer Sicht (${a.x},${a.y})`);
});

test('Klauenbestie stürmt in den Nahkampf, Drohne hält Abstand', () => {
  const w = world(open(13), { level: 2 });
  const s = soldier(w, 14, 6, { hp: 500 });
  const b = w.addAlien('beast', 5, 6), d = w.addAlien('drone', 6, 2);
  w.turn = 3;
  const log = alienRound(w);
  assert.ok(Math.hypot(b.x - s.x, b.y - s.y) < 1.6, 'Bestie steht am Soldaten');
  assert.ok(log.some((e) => e.a === b && e.type === 'fire'), 'und schlägt zu');
  assert.ok(Math.hypot(d.x - s.x, d.y - s.y) > 5, 'Drohne bleibt auf Distanz');
});

test('Rechenbudget: höchstens L.cand·1,5 bewertete Felder je Entscheidung, eine Aktivierung endet nach wenigen Aktionen', () => {
  const w = world(open(40, 40), { level: 3 });
  soldier(w, 30, 30); soldier(w, 31, 30);
  const a = w.addAlien('drone', 20, 20);
  w.turn = 3;
  // Zählung statt Stoppuhr (unabhängig von der Rechnerlast): bewertete Felder je ai.next()
  let cells = 0, max = 0, reach = 0;
  w.ai.debug = (o) => { if (!o.peek) cells++; };
  const next = w.ai.next.bind(w.ai);
  w.ai.next = (u) => { cells = 0; if (!reach) { const { dist } = w.dijkstra(u, u.tu); reach = dist.filter((d) => d > 0 && d <= u.tu).length; } const r = next(u); max = Math.max(max, cells); return r; };
  const log = alienRound(w);
  const cap = w.ai.L.cand * 1.5 + 1;
  assert.ok(reach > cap, `Szenario überschreitet das Budget ohne Begrenzung (${reach} erreichbare Felder)`);
  assert.ok(max > 50 && max <= cap, `bewertete Felder ${max} ≤ ${cap}`);
  assert.ok(log.length <= 12);
  assert.ok(a.alive);
});
