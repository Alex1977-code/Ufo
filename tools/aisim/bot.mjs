// Einfache, aber vernünftige Spieler-Heuristik für den Simulator (F2). Sie nutzt nur, was der Trupp sieht:
// sichtbare Aliens (Sichtfeld aller Soldaten), zuletzt gesehene Positionen und das weithin sichtbare Ziel (UFO, Hive-Kern).
// Verhalten: gemeinsam vorrücken (≈ 60 % der ZE, Rest fürs Reaktionsfeuer), bei Kontakt bester Schuss nach Treffer je ZE,
// vorher knien, Splittergranate auf Gruppen oder schlecht treffbare Ziele, nachladen, ohne Sichtlinie in Deckung mit
// Sichtlinie nachrücken, danach Karte absuchen.
import { ITEMS } from '../../js/data.js';

const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

export class Bot {
  constructor(world) {
    this.w = world; this.seen = new Map(); this.wp = 0; this.wpTurn = 1;
    const m = world.map, W = m.W, H = m.H, pts = [];
    // UFO räumen: Tür, Mitte und vier Innenpunkte müssen wirklich betreten werden (tight)
    if (m.ufo) {
      const u = m.ufo, h = Math.max(1, Math.floor(u.r / 2));
      if (u.door) pts.push({ x: u.door.x, y: u.door.y, tight: true });
      for (const [dx, dy] of [[0, 0], [h, 0], [-h, 0], [0, h], [0, -h]]) { const c = m.at(u.cx + dx, u.cy + dy); if (c && !c.wall) pts.push({ x: u.cx + dx, y: u.cy + dy, tight: true }); }
    }
    if (m.boss) pts.push({ x: m.boss.x, y: m.boss.y, tight: true });
    this.tight = pts.length;
    const q = [[0.5, 0.5], [0.25, 0.3], [0.75, 0.3], [0.5, 0.12], [0.2, 0.65], [0.8, 0.65], [0.1, 0.1], [0.9, 0.1], [0.5, 0.8]];
    for (const [fx, fy] of q) pts.push({ x: Math.round(fx * (W - 1)), y: Math.round(fy * (H - 1)) });
    this.pts = pts;
    this.explored = new Uint8Array(W * H);
  }
  // Aufklärung: jedes Feld, das der Trupp je gesehen hat
  explore() { const w = this.w; for (let i = 0; i < w.N; i++) if (!this.explored[i] && w.visAt(i)) this.explored[i] = 1; }
  // nächstes unerkundetes, erreichbares Feld (UFO-Inneres zuerst) – so werden auch Nischen und Räume durchsucht
  frontier(squad, cx, cy) {
    const w = this.w, lead = squad[0];
    const { dist } = w.dijkstra(lead, Infinity, true);
    let best = null, bs = Infinity;
    for (let i = 0; i < w.N; i++) {
      if (this.explored[i] || dist[i] === Infinity || this.skip?.has(i)) continue;
      const x = i % w.W, y = (i / w.W) | 0;
      const s = Math.hypot(x - cx, y - cy) * (w.map.cells[i].ufo ? 0.4 : 1) + dist[i] * 0.05;
      if (s < bs) { bs = s; best = { x, y, tight: true, i }; }
    }
    return best;
  }
  visible() { const w = this.w; return w.units.filter((a) => a.team === 'alien' && a.alive && w.isVisibleAlien(a)); }
  note() { for (const a of this.visible()) this.seen.set(a.id, { x: a.x, y: a.y, turn: this.w.turn }); }
  recent(maxAge) {
    const w = this.w, out = [];
    for (const [id, e] of this.seen) { const a = w.units[id]; if (!a.alive) { this.seen.delete(id); continue; } if (w.turn - e.turn <= maxAge) out.push(e); }
    return out;
  }
  playerTurn() {
    const w = this.w;
    this.note();
    const squad = w.units.filter((u) => u.team === 'player' && u.alive && !u.evac);
    // Wegpunkt: erst Tür/UFO-Mitte/Hive-Kern, danach das nächste unerkundete Feld, zuletzt feste Suchpunkte
    const cx = squad.reduce((s, u) => s + u.x, 0) / squad.length, cy = squad.reduce((s, u) => s + u.y, 0) / squad.length;
    this.explore();
    const reached = (p) => (!p.tight && Math.hypot(cx - p.x, cy - p.y) < 4) || squad.some((u) => Math.hypot(u.x - p.x, u.y - p.y) < 1.6);
    if (this.wp < this.tight) {
      if (reached(this.pts[this.wp]) || w.turn - this.wpTurn > 9) { this.wp++; this.wpTurn = w.turn; }
    }
    if (this.wp >= this.tight) {
      if (this.goal && (this.explored[this.goal.i] || w.turn - this.wpTurn > 6)) { if (!this.explored[this.goal.i]) (this.skip || (this.skip = new Set())).add(this.goal.i); this.goal = null; }
      if (!this.goal) { this.goal = this.frontier(squad, cx, cy); this.wpTurn = w.turn; }
      if (!this.goal) { const p = this.pts[this.tight + (this.wp - this.tight) % (this.pts.length - this.tight)]; if (reached(p) || w.turn - this.wpTurn > 9) { this.wp++; this.wpTurn = w.turn; } }
    }
    this.cur = this.wp < this.tight ? this.pts[this.wp] : this.goal || this.pts[this.tight + (this.wp - this.tight) % (this.pts.length - this.tight)];
    for (const u of squad) { if (w.ended) break; if (u.alive) this.act(u); }
  }
  act(u) {
    const w = this.w, snap = w.modeCost(u, 'snap');
    let moved = false;
    for (let guard = 0; guard < 8 && u.alive && !w.ended; guard++) {
      this.note();
      if (w.needsReload(u)) { if (!w.reload(u)) break; continue; }
      const vis = this.visible();
      const can = vis.filter((a) => w.los(u.x, u.y, a.x, a.y) && this.clearLine(u, a));
      if (can.length) {
        if (this.grenade(u, can, vis)) continue;
        const wp = w.weaponOf(u);
        let best = null;
        const pick = (kn) => {
          const k0 = u.kneel; if (kn) u.kneel = true;
          let b = null;
          for (const a of can) for (const mode of ['aimed', 'snap', 'auto']) {
            if (!wp[mode]) continue;
            const cost = w.modeCost(u, mode); if (u.tu - (kn && !k0 ? 4 : 0) < cost) continue;
            const h = w.hitChance(u, a, mode); if (h < 0.12) continue;
            const s = h * (wp[mode].shots || 1) / cost * (1.3 - 0.3 * a.hp / a.maxHp);
            if (!b || s > b.s) b = { s, a, mode, h, cost };
          }
          u.kneel = k0;
          return b;
        };
        best = pick(false);
        if (!best) {
          // schlechter Schuss/zu weit: näher heran, sonst abwarten
          if (!moved && this.advance(u, can[0], snap, true)) { moved = true; continue; }
          break;
        }
        if (!u.kneel) { const bk = pick(true); if (bk && bk.mode === best.mode) { w.kneel(u); best = bk; } }
        if (!w.fire(u, best.a, best.mode)) break;
        continue;
      }
      if (moved) break;
      const known = vis.length ? vis : this.recent(2);
      if (known.length) {
        const t = known.slice().sort((p, q) => Math.hypot(p.x - u.x, p.y - u.y) - Math.hypot(q.x - u.x, q.y - u.y))[0];
        moved = true;
        if (!this.advance(u, t, snap, true)) break;
        continue;
      }
      moved = true;
      const p = this.cur;
      const budget = Math.min(u.tu - snap, Math.round(u.maxTu * 0.6));
      if (!this.walk(u, p, budget)) break;
    }
    // Zugende: knien, wenn Gegner in der Nähe vermutet werden und die Reaktions-ZE erhalten bleiben
    if (u.alive && !w.ended && !u.kneel && u.tu >= 4 + snap && this.recent(3).length) w.kneel(u);
  }
  // kein Kamerad in der Schussbahn (Fehlschüsse streuen und treffen Einheiten auf dem Weg)
  clearLine(u, a) {
    const dx = a.x - u.x, dy = a.y - u.y, len = Math.hypot(dx, dy) || 1, ang = Math.atan2(dy, dx);
    const spread = 0.14 * (1 + 3 / len);
    for (const o of this.w.units) {
      if (o === u || !o.alive || o.team === 'alien') continue;
      const ox = o.x - u.x, oy = o.y - u.y, d = Math.hypot(ox, oy);
      if (d > len + 6 || d < 0.5) continue;
      let da = Math.abs(Math.atan2(oy, ox) - ang); if (da > Math.PI) da = 2 * Math.PI - da;
      if (da < spread + 0.6 / d) return false;
    }
    return true;
  }
  grenade(u, can, vis) {
    const w = this.w;
    const slot = w.beltSlots(u).find((k) => ITEMS[u.belt[k].id].kind === 'grenade');
    if (slot == null) return false;
    const it = ITEMS[u.belt[slot].id];
    if (!w.hasTu(u, w.itemCost(u, u.belt[slot].id))) return false;
    for (const a of can) {
      const d = Math.hypot(a.x - u.x, a.y - u.y);
      if (d > 12 || d < it.radius + 2.5) continue;
      if (w.units.some((o) => o.alive && o.team !== 'alien' && Math.hypot(o.x - a.x, o.y - a.y) < it.radius + 2)) continue;
      const cluster = vis.filter((o) => Math.hypot(o.x - a.x, o.y - a.y) <= it.radius).length;
      if (cluster >= 2 || w.hitChance(u, a, 'snap') < 0.3) return w.useBelt(u, slot, a.x, a.y);
    }
    return false;
  }
  // in ein Feld mit Sichtlinie zum Ziel (bevorzugt mit Deckung) vorrücken; sonst so weit wie möglich darauf zu
  advance(u, t, keep, needLos) {
    const w = this.w, budget = u.tu - keep - (u.kneel ? 8 : 0);
    if (budget < 4) return false;
    const { dist, prev } = w.dijkstra(u, u.tu - keep);
    let best = -1, bs = -Infinity;
    for (let i = 0; i < w.N; i++) {
      if (!(dist[i] > 0) || dist[i] === Infinity || w.occ[i] >= 0 || w.fireCells[i]) continue;
      const x = i % w.W, y = (i / w.W) | 0, d = Math.hypot(x - t.x, y - t.y);
      if (d > 14 || d < 3 || !w.los(x, y, t.x, t.y)) continue;
      const s = (w.coverBetween(t, { x, y, flying: false }) ? 6 : 0) - dist[i] * 0.2 - Math.abs(d - 8) * 0.3;
      if (s > bs) { bs = s; best = i; }
    }
    if (best >= 0) { const x0 = u.x, y0 = u.y; w.moveUnit(u, w.buildPath(prev, best % w.W, (best / w.W) | 0)); return u.x !== x0 || u.y !== y0; }
    return needLos ? this.walk(u, t, Math.min(u.tu - keep, Math.round(u.maxTu * 0.6))) : false;
  }
  walk(u, t, budget) {
    const w = this.w;
    if (budget < 4 + (u.kneel ? 8 : 0)) return false;
    const full = w.dijkstra(u, Infinity);
    let best = null, bd = Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = t.x + dx, y = t.y + dy; if (!w.inb(x, y)) continue;
      const d = full.dist[y * w.W + x]; if (d < bd) { bd = d; best = { x, y }; }
    }
    if (!best || bd === 0) return false;
    if (bd === Infinity) {
      // Ziel nicht erreichbar: erreichbares Feld mit kleinstem Abstand
      let be = Infinity;
      for (let i = 0; i < w.N; i++) { if (full.dist[i] === Infinity || w.occ[i] >= 0) continue; const e = Math.hypot((i % w.W) - t.x, ((i / w.W) | 0) - t.y); if (e < be) { be = e; best = { x: i % w.W, y: (i / w.W) | 0 }; } }
      if (be >= Math.hypot(u.x - t.x, u.y - t.y)) return false;
    }
    const path = w.buildPath(full.prev, best.x, best.y);
    let acc = u.kneel ? 8 : 0, px = u.x, py = u.y; const cut = [];
    for (const s of path) { const c = s.x !== px && s.y !== py ? 6 : 4; if (acc + c > budget) break; acc += c; cut.push(s); px = s.x; py = s.y; }
    // bevorzugt neben Deckung anhalten
    for (let k = cut.length - 1, n = 0; k > 1 && n < 2; k--, n++) if (D8.some(([dx, dy]) => { const wl = w.inb(cut[k].x + dx, cut[k].y + dy) && w.wallAt(cut[k].x + dx, cut[k].y + dy); return !!wl; })) { cut.length = k + 1; break; }
    while (cut.length && w.occ[cut[cut.length - 1].y * w.W + cut[cut.length - 1].x] >= 0) cut.pop();
    if (!cut.length) return false;
    const x0 = u.x, y0 = u.y;
    w.moveUnit(u, cut);
    return u.x !== x0 || u.y !== y0;
  }
}
