#!/usr/bin/env node
// Spieltest-Bot – Auswertung. Liest die JSONL-Rohdaten des Runners und schreibt Tabellen (Markdown) und eine
// Zusammenfassung (JSON).
//   node report.cjs --campaigns camp.jsonl --battles battles.jsonl [--cells cells-baseline.json] [--md tabellen.md] [--json summary.json]
const fs = require('fs');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const read = (f) => (f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : []);
const camps = read(opt('campaigns')), battles = read(opt('battles'));
const cells = opt('cells') && fs.existsSync(opt('cells')) ? JSON.parse(fs.readFileSync(opt('cells'), 'utf8')) : [];
const PROF = ['weak', 'avg', 'good'], PNAME = { weak: 'schwach', avg: 'durchschnittlich', good: 'gut' };
const KNAME = { crash: 'Absturz', landed: 'Landung', terror: 'Terror', hive: 'Hive' };

const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN);
const q = (a, p) => { if (!a.length) return NaN; const s = a.slice().sort((x, y) => x - y); const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
const pct = (x, d = 0) => (Number.isFinite(x) ? (100 * x).toFixed(d).replace('.', ',') + ' %' : '–');
const f = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d).replace('.', ',') : '–');
const mio = (x) => (Number.isFinite(x) ? (x / 1e6).toFixed(2).replace('.', ',') : '–');
// 95-%-Intervall (Wilson) für Quoten
const wilson = (k, n) => { if (!n) return [NaN, NaN]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [(c - w) / d, (c + w) / d]; };
const ci = (k, n) => { const [a, b] = wilson(k, n); return `${Math.round(a * 100)}–${Math.round(b * 100)}`; };
const table = (head, rows) => ['| ' + head.join(' | ') + ' |', '|' + head.map(() => '---').join('|') + '|', ...rows.map((r) => '| ' + r.join(' | ') + ' |')].join('\n');

const md = [], sum = { campaigns: {}, battles: {}, generated: new Date().toISOString() };
const H = (t) => md.push('', t, '');

// ======================= Kampagnen =======================
if (camps.length) {
  H('### K1 Ausgang der Kampagnen');
  const rows = [];
  for (const p of PROF) {
    const all = camps.filter((c) => c.profile === p), a = all.filter((c) => c.outcome && c.outcome !== 'error' && !c.error);
    if (!all.length) continue;
    const won = a.filter((c) => c.outcome === 'won'), go = a.filter((c) => c.outcome === 'gameover'), to = a.filter((c) => c.outcome === 'timeout');
    const wm = won.map((c) => c.endMonth);
    sum.campaigns[p] = { n: a.length, errors: all.length - a.length, won: won.length, gameover: go.length, timeout: to.length, winRate: won.length / a.length, winCI: wilson(won.length, a.length), winMonthMedian: q(wm, 0.5), winMonthP10: q(wm, 0.1), winMonthP90: q(wm, 0.9), gameoverMonthMedian: q(go.map((c) => c.endMonth), 0.5) };
    rows.push([PNAME[p], a.length, `**${pct(won.length / a.length)}** (${ci(won.length, a.length)})`, pct(go.length / a.length), pct(to.length / a.length), won.length ? `${f(q(wm, 0.5))} (${f(q(wm, 0.1))}–${f(q(wm, 0.9))})` : '–', go.length ? f(q(go.map((c) => c.endMonth), 0.5)) : '–', all.length - a.length]);
  }
  md.push(table(['Profil', 'Läufe', 'Sieg (95-%-Intervall)', 'Game Over', 'Zeitgrenze', 'Siegmonat Median (P10–P90)', 'Game-Over-Monat (Median)', 'Abstürze'], rows));

  // Grundursache: der formale Auslöser eines Game Over ist fast immer die Wertung; dahinter steht oft eine Verlustspirale
  for (const c of camps) {
    if (c.outcome !== 'gameover' || !c.months) continue;
    const last = c.months.slice(-3);
    const noCraft = (c.final?.crafts || []).length === 0, poor = mean(last.map((x) => x.credits)) < 500000, minus = last.some((x) => x.credits < 0);
    const lostMen = c.missions.reduce((s, m) => s + m.dead, 0) / Math.max(1, c.endMonth);
    c.failCause = minus ? 'Geld (Konto im Minus)' : (poor || noCraft) ? `Verlustspirale: Gefallene → Kasse leer${noCraft ? ' → keine Jäger' : ''} → Wertung` : 'Wertung (trotz voller Kasse)';
    c.failStats = { deadPerMonth: lostMen, creditsEnd: c.final?.credits, crafts: (c.final?.crafts || []).length };
  }
  H('### K2 Woran Kampagnen scheitern');
  const causes = [...new Set(camps.filter((c) => c.failCause).map((c) => c.failCause))].sort();
  md.push(table(['Profil', 'nicht gewonnen', ...causes], PROF.filter((p) => sum.campaigns[p]).map((p) => { const a = camps.filter((c) => c.profile === p && c.outcome && c.outcome !== 'won' && c.outcome !== 'error'); sum.campaigns[p].failCauses = Object.fromEntries(causes.map((k) => [k, a.filter((c) => c.failCause === k).length])); return [PNAME[p], a.length, ...causes.map((k) => a.filter((c) => c.failCause === k).length)]; })));

  H('### K3 Einsätze, Verluste und Luftkampf je Kampagne (Mittelwerte)');
  md.push(table(['Profil', 'Bodeneinsätze', 'davon gewonnen', 'Gefallene je Einsatz', 'Gefallene je Monat', 'Rekrutiert', 'UFO-Abschüsse', 'Abfang-Erfolg', 'Jäger verloren', 'Terror ignoriert', 'Hive-Angriffe', 'Hive-Sieg je Angriff'],
    PROF.filter((p) => sum.campaigns[p]).map((p) => {
      const a = camps.filter((c) => c.profile === p && c.missions);
      const ms = a.flatMap((c) => c.missions), air = a.flatMap((c) => c.air || []);
      const months = a.reduce((s, c) => s + c.endMonth, 0);
      const hive = ms.filter((m) => m.kind === 'hive');
      const ign = a.reduce((s, c) => s + c.months.reduce((t, m) => t + (m.terrorIgnored || 0), 0) + (c.partial?.terrorIgnored || 0), 0);
      Object.assign(sum.campaigns[p], { missionsPerCampaign: ms.length / a.length, missionWinRate: mean(ms.map((m) => +m.won)), deadPerMission: mean(ms.map((m) => m.dead)), deadPerMonth: ms.reduce((s, m) => s + m.dead, 0) / months, hiredPerCampaign: mean(a.map((c) => c.hired)), ufosDownPerCampaign: air.filter((x) => x.res === 'win').length / a.length, airWinRate: mean(air.map((x) => +(x.res === 'win'))), craftsLostPerCampaign: mean(a.map((c) => c.craftsLost)), hiveAttempts: hive.length, hiveWinRate: mean(hive.map((m) => +m.won)), terrorIgnoredPerCampaign: ign / a.length });
      const s = sum.campaigns[p];
      return [PNAME[p], f(s.missionsPerCampaign), pct(s.missionWinRate), f(s.deadPerMission, 2), f(s.deadPerMonth, 1), f(s.hiredPerCampaign), f(s.ufosDownPerCampaign), pct(s.airWinRate), f(s.craftsLostPerCampaign, 2), f(s.terrorIgnoredPerCampaign), `${hive.length} (${f(hive.length / a.length, 2)}/Kampagne)`, hive.length ? pct(s.hiveWinRate) : '–'];
    })));

  H('### K4 Monatskasse (Kontostand am Monatsende in Mio. ¢, laufende Kampagnen: Median / 10-%-Quantil)');
  const MS = [0, 1, 2, 3, 4, 6, 8, 10, 12, 15, 18, 23];
  md.push(table(['Profil', ...MS.map((m) => 'M' + m)], PROF.filter((p) => sum.campaigns[p]).map((p) => {
    const a = camps.filter((c) => c.profile === p && c.months);
    sum.campaigns[p].credits = {};
    return [PNAME[p], ...MS.map((m) => { const v = a.map((c) => c.months.find((x) => x.m === m)?.credits).filter((x) => x != null); sum.campaigns[p].credits[m] = { n: v.length, median: q(v, 0.5), p10: q(v, 0.1) }; return v.length >= 3 ? `${mio(q(v, 0.5))} / ${mio(q(v, 0.1))} (${v.length})` : '–'; })];
  })));

  H('### K5 Monatswertung (Median · Anteil schlechter Monate · Schwelle)');
  md.push(table(['Profil', ...MS.map((m) => 'M' + m)], PROF.filter((p) => sum.campaigns[p]).map((p) => {
    const a = camps.filter((c) => c.profile === p && c.months);
    sum.campaigns[p].score = {};
    return [PNAME[p], ...MS.map((m) => { const v = a.map((c) => c.months.find((x) => x.m === m)).filter((x) => x && x.score != null); if (v.length < 3) return '–'; const bad = v.filter((x) => x.m >= 1 && (x.score < x.threshold || x.credits < 0)).length; sum.campaigns[p].score[m] = { n: v.length, median: q(v.map((x) => x.score), 0.5), p10: q(v.map((x) => x.score), 0.1), bad: bad / v.length }; return `${f(q(v.map((x) => x.score), 0.5), 0)} · ${pct(bad / v.length)}`; })];
  })));

  H('### K6 Meilensteine (Monat, Median über Kampagnen, die den Meilenstein erreichen; in Klammern Anteil der Kampagnen)');
  const miles = [['laser', 'Laser'], ['alloys', 'Legierung'], ['plasma', 'Plasma'], ['navigation', 'Navigation'], ['drone_tech', 'Drohne'], ['powerarmor', 'Exo-Rüstung'], ['hyperwave', 'Dekodierung (Hive sichtbar)']];
  md.push(table(['Profil', 'erstes Relais', ...miles.map((x) => x[1])], PROF.filter((p) => sum.campaigns[p]).map((p) => {
    const a = camps.filter((c) => c.profile === p && c.researched);
    const cell = (v) => (v.length ? `${f(q(v, 0.5))} (${pct(v.length / a.length)})` : '–');
    sum.campaigns[p].milestones = {};
    const rel = a.map((c) => c.firsts?.['Hyperwellen-Relais']).filter((x) => x != null); sum.campaigns[p].milestones.relay = { median: q(rel, 0.5), share: rel.length / a.length };
    return [PNAME[p], cell(rel), ...miles.map(([id]) => { const v = a.map((c) => c.researched.find((r) => r.id === id)?.month).filter((x) => x != null); sum.campaigns[p].milestones[id] = { median: q(v, 0.5), share: v.length / a.length }; return cell(v); })];
  })));

  H('### K8 Luftkampf nach UFO-Typ (alle Profile): Kämpfe · Abschuss · Jäger verloren');
  {
    const air = camps.flatMap((c) => (c.air || []).map((x) => ({ ...x, profile: c.profile })));
    const types = ['Späher', 'Jäger', 'Frachter', 'Schlachtschiff'];
    sum.air = {};
    md.push(table(['Profil', ...types], PROF.filter((p) => sum.campaigns[p]).map((p) => [PNAME[p], ...types.map((t) => { const v = air.filter((x) => x.profile === p && x.ufo === t); if (!v.length) return '–'; const w = v.filter((x) => x.res === 'win').length, l = v.filter((x) => x.res === 'lost').length; (sum.air[p] ||= {})[t] = { n: v.length, win: w / v.length, lost: l / v.length }; return `${v.length} · ${pct(w / v.length)} · ${pct(l / v.length)}`; })])));
  }

  H('### K9 UFO-Aufkommen je Monat (Mittel): erschienen · geortet · abgeschossen · Bodeneinsätze · wegen Budget ausgelassen');
  {
    const MS2 = [0, 1, 2, 4, 6, 8, 12];
    md.push(table(['Profil', ...MS2.map((m) => 'M' + m)], PROF.filter((p) => sum.campaigns[p]).map((p) => {
      const a = camps.filter((c) => c.profile === p && c.months);
      sum.campaigns[p].ufos = {};
      return [PNAME[p], ...MS2.map((m) => { const v = a.map((c) => c.months.find((x) => x.m === m)).filter(Boolean); if (v.length < 3) return '–'; const g = (k) => mean(v.map((x) => x[k] || 0)); sum.campaigns[p].ufos[m] = { n: v.length, spawned: g('ufosSpawned'), detected: g('ufosDetected'), down: g('ufosDown'), ground: g('ground'), skipped: g('skipped') }; return `${f(g('ufosSpawned'), 0)} · ${f(g('ufosDetected'), 0)} · ${f(g('ufosDown'), 0)} · ${f(g('ground'), 1)} · ${f(g('skipped'), 1)}`; })];
    })));
  }

  H('### K10 Ertrag je gewonnenem Einsatz in Tsd. ¢ (alle Profile): Prämie · Beutewert zum Verkaufspreis · n');
  {
    const ms = camps.flatMap((c) => c.missions || []).filter((m) => m.won);
    const keys = [['crash', 'scout'], ['crash', 'fighter'], ['crash', 'freighter'], ['crash', 'battleship'], ['landed', 'scout'], ['landed', 'fighter'], ['landed', 'freighter'], ['terror', null], ['hive', null]];
    const UN = { scout: 'Späher', fighter: 'Jäger', freighter: 'Frachter', battleship: 'Schlachtschiff' };
    sum.rewards = {};
    md.push(table(['Einsatz', 'Prämie', 'Beutewert', 'Summe', 'Relais geborgen', 'n'], keys.map(([k, u]) => { const v = ms.filter((m) => m.kind === k && (u == null || m.ufoType === u)); if (!v.length) return null; const b = mean(v.map((m) => m.bounty)), l = mean(v.map((m) => m.lootValue || 0)); sum.rewards[k + (u ? ':' + u : '')] = { n: v.length, bounty: b, loot: l, relay: mean(v.map((m) => m.relay || 0)) }; return [KNAME[k] + (u ? ' ' + UN[u] : ''), f(b / 1000, 0), f(l / 1000, 0), f((b + l) / 1000, 0), pct(mean(v.map((m) => +(m.relay > 0)))), v.length]; }).filter(Boolean)));
  }

  H('### K7 Bodenkämpfe innerhalb der Kampagnen: Siegquote · Gefallene je Einsatz · Anzahl (nach Missionsart und Kampagnenmonat)');
  const buckets = [[0, 0, 'M0'], [1, 2, 'M1–2'], [3, 5, 'M3–5'], [6, 9, 'M6–9'], [10, 99, 'M10+']];
  for (const p of PROF.filter((x) => sum.campaigns[x])) {
    const ms = camps.filter((c) => c.profile === p && c.missions).flatMap((c) => c.missions);
    md.push('', `**${PNAME[p]}**`, '');
    sum.campaigns[p].ground = {};
    md.push(table(['Art', ...buckets.map((b) => b[2]), 'gesamt', 'Runden (Median)', 'Rückzug'], ['crash', 'landed', 'terror', 'hive'].map((k) => {
      const a = ms.filter((m) => m.kind === k);
      const cell = (v) => (v.length ? `${pct(mean(v.map((m) => +m.won)))} · ${f(mean(v.map((m) => m.dead)), 2)} · ${v.length}` : '–');
      sum.campaigns[p].ground[k] = { n: a.length, win: mean(a.map((m) => +m.won)), dead: mean(a.map((m) => m.dead)), turns: q(a.map((m) => m.turns), 0.5), byBucket: Object.fromEntries(buckets.map(([lo, hi, nm]) => { const v = a.filter((m) => m.month >= lo && m.month <= hi); return [nm, { n: v.length, win: mean(v.map((m) => +m.won)), dead: mean(v.map((m) => m.dead)) }]; })) };
      return [KNAME[k], ...buckets.map(([lo, hi]) => cell(a.filter((m) => m.month >= lo && m.month <= hi))), cell(a), f(q(a.map((m) => m.turns), 0.5), 0), pct(mean(a.map((m) => +!!m.aborted)))];
    })));
  }
}

// ======================= Einzel-Bodenkämpfe =======================
if (battles.length) {
  const ok = battles.filter((b) => !b.error && b.kind);
  sum.battles = { n: ok.length, errors: battles.length - ok.length, hung: ok.filter((b) => b.hung).length, cells: {} };
  H('### B1 Einzel-Bodenkämpfe je Zelle (Profil durchschnittlich)');
  const cellIds = cells.length ? cells.map((c) => c.cell) : [...new Set(ok.map((b) => b.cell))];
  const stat = (v) => ({ n: v.length, win: mean(v.map((b) => +b.won)), winCI: wilson(v.filter((b) => b.won).length, v.length), dead: mean(v.map((b) => b.dead)), deadWin: mean(v.filter((b) => b.won).map((b) => b.dead)), turns: q(v.map((b) => b.turns), 0.5), turnsP90: q(v.map((b) => b.turns), 0.9), aliens: mean(v.map((b) => b.aliens)), abort: mean(v.map((b) => +!!b.aborted)), wipe: mean(v.map((b) => +(b.dead >= b.squad))), wound: mean(v.map((b) => b.woundDays)), bounty: mean(v.map((b) => b.bounty)), grenades: mean(v.map((b) => b.grenades)), acc: v.reduce((s, b) => s + b.hits, 0) / Math.max(1, v.reduce((s, b) => s + b.shots, 0)), deadOwn: mean(v.map((b) => b.deadOwnTurn || 0)) });
  const rows = [];
  for (const id of cellIds) {
    const spec = cells.find((c) => c.cell === id) || {};
    sum.battles.cells[id] = { spec: { kind: spec.kind, ufoType: spec.ufoType, month: spec.month, tier: spec.tier, rank: spec.rank, night: !!spec.night, e1: spec.e1 || null } };
    for (const p of PROF) { const v = ok.filter((b) => b.cell === id && b.profile === p); if (v.length) sum.battles.cells[id][p] = stat(v); }
    const s = sum.battles.cells[id].avg; if (!s) continue;
    rows.push([id, s.n, f(s.aliens), `**${pct(s.win)}** (${ci(Math.round(s.win * s.n), s.n)})`, f(s.dead, 2), f(s.deadWin, 2), pct(s.wipe), pct(s.abort), `${f(s.turns, 0)} (${f(s.turnsP90, 0)})`, f(s.grenades), pct(s.acc), spec.e1 ? `${spec.e1.win} % / ${f(spec.e1.dead, 2)}` : '']);
  }
  md.push(table(['Zelle (Art-UFO-Monat-Stufe)', 'n', 'Aliens', 'Sieg (95-%)', 'Gefallene', 'Gefallene bei Sieg', 'Trupp ausgelöscht', 'Rückzug', 'Runden Median (P90)', 'Granaten', 'Trefferquote', 'E1-Annahme Sieg / Gefallene'], rows));

  H('### B2 Vergleich der Profile (Sieg · Gefallene · n)');
  md.push(table(['Zelle', ...PROF.map((p) => PNAME[p])], cellIds.filter((id) => sum.battles.cells[id]).map((id) => [id, ...PROF.map((p) => { const s = sum.battles.cells[id][p]; return s ? `${pct(s.win)} · ${f(s.dead, 2)} · ${s.n}` : '–'; })])));

  H('### B3 Je Missionsart (alle Zellen zusammen)');
  md.push(table(['Art', ...PROF.map((p) => PNAME[p] + ': n · Sieg · Gefallene · Runden')], ['crash', 'landed', 'terror', 'hive'].map((k) => [KNAME[k], ...PROF.map((p) => { const v = ok.filter((b) => b.kind === k && b.profile === p); if (!v.length) return '–'; const s = stat(v); (sum.battles.byKind ||= {})[k + ':' + p] = s; return `${s.n} · ${pct(s.win)} · ${f(s.dead, 2)} · ${f(s.turns, 0)}`; })])));
}

const out = md.join('\n') + '\n';
if (opt('md')) fs.writeFileSync(opt('md'), out); else process.stdout.write(out);
if (opt('json')) fs.writeFileSync(opt('json'), JSON.stringify(sum, null, 1));
