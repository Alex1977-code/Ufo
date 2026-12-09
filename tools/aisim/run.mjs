#!/usr/bin/env node
// F2 – Kopf-los-Simulator: alte gegen neue Gegner-KI.
//   node tools/aisim/run.mjs [--n 2000] [--missions farm,terror,hive,night] [--ai alt,0,1,2,3] [--seed 1000] [--jobs 4] [--json datei]
// „alt“ = bisherige KI (allwissende Jagd ab Runde 4), 0–3 = aiLevel der neuen KI. Gleiche Karten/Trupps je Gefecht (Seed).
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import { setSeed, rand, randInt } from '../../js/util.js';
import { newSoldier } from '../../js/game.js';
import { SimWorld } from './world.mjs';
import { Bot } from './bot.mjs';

// Trupps: Anfänger mit Sturmgewehren (Farm), Monat 2 mit Lasergewehren (Terror, Nacht), Endspiel mit Plasma und Legierungs-Panzerung (Hive).
// Die Größen sind so gewählt, dass die alte KI bei 65–90 % Spielersiegen liegt (sonst wäre ein Unterschied nicht messbar).
const LASER = { weapon: 'laser', load: null, armor: 'none', items: ['frag', 'frag', 'medkit', 'smoke'] };
export const MISSIONS = {
  farm: { label: 'Farm-Absturz (Jäger, Tag)', gearLabel: 'Rekruten, Sturmgewehr', site: { kind: 'crash', ufoType: 'fighter' }, biome: 'farm', night: false, month: 1, squad: 8, vet: 0 },
  terror: { label: 'Terror (Stadt, Tag)', gearLabel: 'Gefreite, Lasergewehr', site: { kind: 'terror', ufoType: null }, biome: 'urban', night: false, month: 2, squad: 7, vet: 1, gear: LASER },
  hive: { label: 'Hive-Nest', gearLabel: 'Leutnants, Plasmagewehr, Legierungs-Panzerung', site: { kind: 'hive' }, biome: 'hive', night: false, month: 8, squad: 8, vet: 3, gear: { weapon: 'plasma', load: 'pz_cell', armor: 'personal', items: ['alien', 'pz_cell', 'medkit', 'smoke'] }, tech: ['autopsy_vael', 'autopsy_krull'] },
  night: { label: 'Nacht-Landung (Jäger, Wald)', gearLabel: 'Gefreite, Lasergewehr', site: { kind: 'landed', ufoType: 'fighter' }, biome: 'forest', night: true, month: 2, squad: 6, vet: 1, gear: LASER },
};
export const MAX_TURNS = 40;

export function makeSquad(M) {
  const out = [];
  for (let i = 0; i < M.squad; i++) {
    const s = newSoldier();
    for (let r = 0; r < M.vet; r++) { s.rank++; s.acc += randInt(2, 5); s.tu += randInt(1, 3); s.hp += randInt(1, 3); s.react += randInt(2, 4); }
    if (M.gear) Object.assign(s, M.gear, { items: M.gear.items.slice() });
    out.push(s);
  }
  return out;
}
export function aiOpts(ai) { return ai === 'alt' ? { level: 0, omniscient: true } : { level: +ai }; }

export function battle(mission, ai, seed, extra = {}) {
  const M = MISSIONS[mission];
  setSeed(seed);
  const squad = makeSquad(M);
  const w = new SimWorld({ site: { ...M.site }, biome: M.biome, night: M.night, month: M.month, squad, tech: M.tech, cpuTime: !!extra.cpuTime, ai: { ...aiOpts(ai), params: extra.params } });
  const bot = new Bot(w);
  const nA = w.units.filter((u) => u.team === 'alien').length, nS = w.units.filter((u) => u.team === 'player').length;
  w.updateVisibility(true);
  while (!w.ended && w.turn <= MAX_TURNS) { bot.playerTurn(); if (w.ended) break; w.endTurn(); }
  const aliveS = w.units.filter((u) => u.team === 'player' && u.alive).length, aliveA = w.units.filter((u) => u.team === 'alien' && u.alive).length;
  const st = w.ai.stats;
  return { won: w.ended && w.won ? 1 : 0, lost: w.ended && !w.won ? 1 : 0, timeout: w.ended ? 0 : 1, turns: w.turn, nA, nS, deadS: nS - aliveS, deadA: nA - aliveA,
    civK: w.result.civKilled || 0, ms: st.ms, units: st.units || 0, maxMs: st.maxMs, alienTurns: w.stat.alienTurns, cpuMs: w.cpu ? w.cpu.us / 1000 : 0, cpuMax: w.cpu ? w.cpu.maxUs / 1000 : 0 };
}

const ARGS = process.argv.slice(2);
const arg = (k, d) => { const i = ARGS.indexOf(k); return i >= 0 ? ARGS[i + 1] : d; };

// Tuning: --params '{"peek":0.5}' überschreibt Stufen-Parameter der neuen KI (AI_LEVELS in js/alienai.js)
const PARAMS = arg('--params', null) ? JSON.parse(arg('--params')) : process.env.AISIM_PARAMS ? JSON.parse(process.env.AISIM_PARAMS) : null;
if (PARAMS) process.env.AISIM_PARAMS = JSON.stringify(PARAMS);

function runChunk(mission, ai, seed0, n) {
  const a = { n: 0, won: 0, lost: 0, timeout: 0, turns: 0, deadS: 0, deadA: 0, nA: 0, nS: 0, civK: 0, ms: 0, units: 0, maxMs: 0, alienTurns: 0, wipe: 0 };
  for (let k = 0; k < n; k++) {
    const r = battle(mission, ai, seed0 + k, PARAMS && ai !== 'alt' ? { params: PARAMS } : {});
    a.n++; for (const f of ['won', 'lost', 'timeout', 'turns', 'deadS', 'deadA', 'nA', 'nS', 'civK', 'ms', 'units', 'alienTurns']) a[f] += r[f];
    if (r.maxMs > a.maxMs) a.maxMs = r.maxMs;
  }
  return a;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.send && ARGS[0] === '--chunk') {
    const [, mission, ai, seed0, n] = ARGS;
    process.send(runChunk(mission, ai, +seed0, +n));
    process.exit(0);
  }
  const N = +arg('--n', 2000), SEED = +arg('--seed', 1000), JOBS = +arg('--jobs', Math.max(1, os.cpus().length));
  const missions = arg('--missions', 'farm,terror,hive,night').split(','), ais = arg('--ai', 'alt,0,1,2,3').split(',');
  const tasks = [];
  const CH = Math.ceil(N / Math.max(1, Math.min(JOBS, 8)));
  for (const m of missions) for (const ai of ais) for (let s = 0; s < N; s += CH) tasks.push({ m, ai, seed0: SEED + s, n: Math.min(CH, N - s) });
  const res = {};
  const t0 = Date.now();
  let next = 0, running = 0;
  await new Promise((done) => {
    const pump = () => {
      while (running < JOBS && next < tasks.length) {
        const t = tasks[next++]; running++;
        const c = fork(fileURLToPath(import.meta.url), ['--chunk', t.m, t.ai, String(t.seed0), String(t.n)]);
        c.on('message', (a) => { const k = `${t.m}|${t.ai}`; const r = res[k] || (res[k] = {}); for (const f in a) r[f] = f === 'maxMs' ? Math.max(r[f] || 0, a[f]) : (r[f] || 0) + a[f]; });
        c.on('exit', (code) => { if (code) console.error(`Teilaufgabe ${t.m}/${t.ai} beendet mit ${code}`); running--; if (next >= tasks.length && !running) done(); else pump(); });
      }
    };
    pump();
  });
  const f1 = (v) => v.toFixed(1), f2 = (v) => v.toFixed(2), f3 = (v) => v.toFixed(3);
  const lines = [];
  for (const m of missions) {
    lines.push(`\n### ${MISSIONS[m].label} – ${MISSIONS[m].squad} Soldaten (${MISSIONS[m].gearLabel}), Monat ${MISSIONS[m].month}, n = ${N}\n`);
    lines.push('| KI | Sieg Spieler | Δ zu alt | Niederlage | Abbruch (> ' + MAX_TURNS + ' Runden) | Verluste Soldaten | Verluste Aliens | Runden | ms je Alienrunde | ms je Alien | max. ms je Alien |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|---|');
    const base = res[`${m}|alt`];
    for (const ai of ais) {
      const r = res[`${m}|${ai}`]; if (!r) continue;
      const win = 100 * r.won / r.n, se = 100 * Math.sqrt((r.won / r.n) * (1 - r.won / r.n) / r.n);
      lines.push(`| ${ai === 'alt' ? 'alt' : 'neu, aiLevel ' + ai} | ${f1(win)} % (±${f1(1.96 * se)}) | ${base && ai !== 'alt' ? (win - 100 * base.won / base.n >= 0 ? '+' : '') + f1(win - 100 * base.won / base.n) : '–'} | ${f1(100 * r.lost / r.n)} % | ${f1(100 * r.timeout / r.n)} % | ${f2(r.deadS / r.n)} von ${f1(r.nS / r.n)} | ${f2(r.deadA / r.n)} von ${f1(r.nA / r.n)} | ${f1(r.turns / r.n)} | ${f2(r.ms / Math.max(1, r.alienTurns))} | ${f3(r.ms / Math.max(1, r.units))} | ${f1(r.maxMs)} |`);
    }
  }
  console.log(lines.join('\n'));
  console.log(`\n(${tasks.length} Teilaufgaben, ${((Date.now() - t0) / 1000).toFixed(0)} s, ${JOBS} Prozesse, Node ${process.version})`);
  const out = arg('--json', null);
  if (out) writeFileSync(out, JSON.stringify({ N, SEED, missions, ais, res }, null, 1));
}
