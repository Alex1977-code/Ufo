#!/usr/bin/env node
// Spieltest-Bot – Runner. Verteilt Kampagnen oder Einzel-Bodenkämpfe auf mehrere Chromium-Instanzen und schreibt
// je Lauf eine JSON-Zeile (JSONL, fortsetzbar: vorhandene Läufe werden übersprungen).
//
//   node run.cjs campaign --profiles weak,avg,good --n 30 [--seed 1000] [--months 24] [--workers 4] --out camp.jsonl
//   node run.cjs battle   --cells cells.json --n 60 [--profiles avg] [--workers 4] --out battles.jsonl
//   node run.cjs battle   --kind terror --month 1 --tier 0 --n 20 --out x.jsonl        (eine Zelle ad hoc)
//
// Aufruf mit NODE_PATH=/opt/node-tools/node_modules (Playwright).
const fs = require('fs'), path = require('path');
const { open } = require('./harness.cjs');

const argv = process.argv.slice(2);
const mode = argv[0];
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i > 0 ? argv[i + 1] : d; };
const flag = (k) => argv.includes('--' + k);
if (!['campaign', 'battle'].includes(mode)) { console.error('Aufruf: node run.cjs campaign|battle [Optionen] – siehe README.md'); process.exit(2); }
const workers = +opt('workers', 4), out = path.resolve(opt('out', `playbot-${mode}.jsonl`)), n = +opt('n', 30), seed0 = +opt('seed', 1000);
const profiles = opt('profiles', mode === 'campaign' ? 'weak,avg,good' : 'avg').split(',');
const frameMs = +opt('frame', 50), verbose = flag('verbose'), root = opt('root', undefined);
// --ai <0–3>: Stufe der Gegner-KI (Spieleinstellung „Gegner-KI“); ohne Angabe gilt der Standard des Spiels
const settings = opt('ai') != null ? { aiLevel: +opt('ai') } : {};
const JOB_LIMIT_MS = mode === 'campaign' ? +opt('limit', 45) * 60000 : 240000;

// ---------- Aufträge ----------
const jobs = [];
if (mode === 'campaign') {
  const months = +opt('months', 24);
  for (const profile of profiles) for (let i = 0; i < n; i++) jobs.push({ key: `${profile}:${seed0 + i}`, fn: 'runCampaign', arg: { profile, seed: seed0 + i, maxMonths: months, jitter: !flag('nojitter') } });
} else {
  let cells;
  if (opt('cells')) cells = JSON.parse(fs.readFileSync(opt('cells'), 'utf8'));
  else cells = [{ cell: opt('cell', 'adhoc'), kind: opt('kind', 'crash'), ufoType: opt('ufo', 'scout'), month: +opt('month', 0), tier: +opt('tier', 0), rank: +opt('rank', 0), night: flag('night') }];
  for (const profile of profiles) for (const c of cells) {
    if (c.profiles && !c.profiles.includes(profile)) continue;
    const k = Math.max(1, Math.round((c.n?.[profile] ?? c.n?.all ?? n) * +opt('scale', 1))); // --scale 0.5: halbe Stichprobe je Zelle
    for (let i = 0; i < k; i++) { const { n: _n, profiles: _p, ...spec } = c; jobs.push({ key: `${profile}:${c.cell}:${seed0 + i}`, fn: 'runBattle', arg: { ...spec, profile, seed: seed0 + i } }); }
  }
}
const done = new Set();
if (fs.existsSync(out) && !flag('fresh')) for (const l of fs.readFileSync(out, 'utf8').split('\n')) { if (!l.trim()) continue; try { done.add(JSON.parse(l).key); } catch { /* */ } }
else fs.writeFileSync(out, '');
const queue = jobs.filter((j) => !done.has(j.key));
// gleichmäßig mischen, damit ein Abbruch keine Zelle bevorzugt (deterministisch)
queue.sort((a, b) => { const h = (s) => { let x = 2166136261; for (const ch of s) x = Math.imul(x ^ ch.charCodeAt(0), 16777619); return x >>> 0; }; return h(a.key) - h(b.key); });
console.log(`${mode}: ${queue.length} Läufe offen (${done.size} vorhanden), ${workers} Instanzen → ${out}`);

const t0 = Date.now();
let finished = 0, failed = 0;
const stamp = () => ((Date.now() - t0) / 60000).toFixed(1) + ' min';

async function runJob(S, job) {
  const { page } = S;
  let timer, lastFrames = -1, stale = 0, ticks = 0;
  const watchdog = new Promise((resolve) => {
    const started = Date.now();
    timer = setInterval(async () => {
      if (Date.now() - started > JOB_LIMIT_MS) return resolve({ error: 'Zeitlimit des Laufs überschritten' });
      try {
        const st = await Promise.race([page.evaluate(() => ({ f: window.__vclock.frames, m: window.__aegis?.Game?.c ? +(window.__aegis.Game.c.time / 43833.6).toFixed(1) : null })), new Promise((r) => setTimeout(() => r({ f: -2 }), 8000))]);
        const f = st.f;
        if (mode === 'campaign' && flag('progress') && ++ticks % 6 === 0) console.log(`   … ${job.key}: Monat ${st.m} nach ${Math.round((Date.now() - started) / 1000)} s`);
        if (f === lastFrames || f === -2) { if (++stale >= 6) resolve({ error: 'Seite reagiert nicht (keine Bilder mehr)' }); } else { stale = 0; lastFrames = f; }
      } catch (e) { resolve({ error: 'Seite abgestürzt: ' + e.message.slice(0, 200) }); }
    }, 10000);
  });
  const work = page.evaluate(([fn, arg, verbose]) => window.PlayBot[fn]({ ...arg, verbose }), [job.fn, job.arg, verbose]).catch((e) => ({ error: 'Ausnahme: ' + e.message.slice(0, 300) }));
  const res = await Promise.race([work, watchdog]);
  clearInterval(timer);
  return res || { error: 'kein Ergebnis' };
}

async function worker(id) {
  let S = null, used = 0;
  while (queue.length) {
    const job = queue.shift();
    try {
      if (!S || mode === 'campaign' || used >= 40) { if (S) await S.close(); S = await open({ frameMs, verbose, root, settings }); used = 0; }
      used++;
      const res = await runJob(S, job);
      res.key = job.key; if (!res.type) res.type = mode; res.spec = job.arg;
      if (settings.aiLevel != null) res.aiLevel = settings.aiLevel;
      if (S.errors.length) { res.pageErrors = S.errors.splice(0, 5); }
      if (res.error) { failed++; console.log(`!! ${job.key}: ${res.error}`); await S.close(); S = null; }
      fs.appendFileSync(out, JSON.stringify(res) + '\n');
      finished++;
      if (mode === 'campaign') console.log(`[${stamp()}] ${job.key}: ${res.outcome || res.error} Monat ${res.endMonth ?? '-'} · ${res.missions?.length ?? 0} Einsätze · ${Math.round((res.realMs || 0) / 1000)} s${res.failCause ? ' · ' + res.failCause : ''}`);
      else if (finished % 50 === 0 || verbose) console.log(`[${stamp()}] ${finished}/${finished + queue.length} Kämpfe (${failed} Fehler)`);
    } catch (e) {
      failed++; console.log(`!! ${job.key}: ${e.message}`);
      fs.appendFileSync(out, JSON.stringify({ key: job.key, type: mode, error: 'Runner: ' + e.message, spec: job.arg }) + '\n');
      try { await S?.close(); } catch { /* */ } S = null;
    }
  }
  if (S) await S.close();
}
(async () => {
  await Promise.all(Array.from({ length: Math.min(workers, queue.length || 1) }, (_, i) => worker(i)));
  console.log(`fertig: ${finished} Läufe, ${failed} Fehler, ${stamp()}`);
})();
