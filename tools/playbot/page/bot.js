// AEGIS-Spieltest-Bot (läuft IN der Spielseite, wird vom Harness nachgeladen).
// Steuert ausschließlich die Spielerseite – über dieselben Menüs/Knöpfe und Aktionsfunktionen, die auch Maus/Touch
// auslösen (geo.action/ufoMenu/siteMenu + DOM-Klicks, tac.select/setMode/setBelt/actAt/toggleKneel/reload/endTurn/abort,
// equip.setEquip, Luftkampf-Knöpfe). Keine Cheats, kein Zugriff auf unsichtbare Aliens, kein Eingriff in Regeln oder
// in den Alienzug. Die Alien-KI wird nie aufgerufen oder verändert – der Bot läuft daher mit jeder KI.
(() => {
  'use strict';
  const PB = (window.PlayBot = { version: 1 });
  const V = window.__vclock;
  const A = () => window.__aegis;
  let D, GM, U, EQ, TM; // Spielmodule (dieselben Instanzen wie im Spiel)
  async function mods() {
    if (D) return;
    [D, GM, U, EQ, TM] = await Promise.all([import('./js/data.js'), import('./js/game.js'), import('./js/util.js'), import('./js/equip.js'), import('./js/tacmap.js')]);
  }
  const G = () => A().Game;

  // ---------- Hilfen ----------
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const vsleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function mkRng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  // wartet in simulierter Zeit, bis cond() wahr ist; false bei Zeitüberschreitung
  async function waitUntil(cond, vms = 60000) { const t0 = V.now; while (!cond()) { if (V.now - t0 > vms) return false; await frame(); } return true; }
  const log = (...a) => { if (PB.verbose) console.log('[bot] ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  const MONTH_MIN = 30.44 * 1440;
  const monthIdxOf = (t) => { const d = U.fmtDate(t); return (d.year - 2031) * 12 + d.month; };

  // ---------- Modale Fenster (DOM) ----------
  const modals = () => [...document.querySelectorAll('#ui .modal-backdrop:not(.closing) > .modal')];
  const topModal = () => modals().pop() || null;
  const modalTitle = (m) => m.querySelector('.modal-title span')?.textContent || '';
  const footBtn = (m, re) => [...m.querySelectorAll('.modal-foot button')].find((b) => re.test(b.textContent)) || null;
  const clickFoot = (m, re) => { const b = footBtn(m, re); if (b && !b.disabled) { b.click(); return true; } return false; };
  const closeModal = (m) => { const x = m.querySelector('[data-close]'); if (x) x.click(); else (m.querySelector('.modal-foot .primary') || m.querySelector('.modal-foot button'))?.click(); };
  const closeMenus = () => { for (let i = 0; i < 6; i++) { const m = topModal(); if (!m) break; closeModal(m); } };

  // ======================= Spielerprofile (analog E1 §3.3) =======================
  const RESEARCH_REST = ['autopsy_vael', 'autopsy_krull', 'alloys', 'plasma', 'navigation', 'drone_tech', 'hyperwave', 'propulsion', 'powerarmor', 'hplasma', 'hlaser', 'scanner', 'proxmine', 'verhoer_vael', 'verhoer_krull', 'stuntech', 'guidance'];
  const PROFILES = {
    // schwach: wenig Einsätze, ein Jäger, baut spät, nutzt Deckung/Knien/Granaten kaum, stürmt mit allen ZE vor
    weak: {
      label: 'schwach', ground: 4, intercepts: 6, interceptQuota: 0.6, craftsUsed: 1, soldiers: 8, reserve: 200000,
      labs: [{ n: 2, at: 3000000 }], radar: null, medbay: null,
      research: ['laser', 'alloys', 'plasma', 'autopsy_vael', 'navigation', 'drone_tech', 'hyperwave'],
      sellNeeded: 0.5, hive: { tier: 2, squad: 6, latest: 99 }, baseTries: 1, minSquad: 4,
      tac: { cover: false, kneel: false, modes: 'snap', grenade: 0.3, grenadeSmart: false, reserve: 0, medkit: false, spacing: false, hide: false, focus: false, safeLine: true, retreat: 0.25, frags: 1, medics: 0 },
      air: { standoff: false, evade: 0.4 },
    },
    // durchschnittlich: Deckung, Knien, Schussmodus nach Trefferchance, Granaten, Medi-Kit, Reserve für einen Schnellschuss
    avg: {
      label: 'durchschnittlich', ground: 6, intercepts: 10, interceptQuota: 0.85, craftsUsed: 2, soldiers: 10, reserve: 400000,
      labs: [{ n: 2, at: 0 }, { n: 3, at: 2500000 }], radar: null, medbay: null,
      research: ['laser', 'autopsy_vael', 'alloys', 'plasma', 'navigation', 'autopsy_krull', 'drone_tech', 'propulsion', 'hplasma', 'hyperwave'],
      sellNeeded: 0, hive: { tier: 3, squad: 7, latest: 14 }, baseTries: 6, minSquad: 4,
      tac: { cover: true, kneel: true, modes: 'best', grenade: 1, grenadeSmart: true, reserve: 1, medkit: true, spacing: false, hide: false, focus: false, safeLine: true, retreat: 0.35, frags: 2, medics: 2 },
      air: { standoff: true, evade: 1 },
    },
    // gut: zusätzlich Abstand halten (Granaten), Feuer bündeln, nach dem Schuss aus der Sicht gehen, früher Rückzug
    good: {
      label: 'gut', ground: 8, intercepts: 14, interceptQuota: 1, craftsUsed: 2, soldiers: 12, reserve: 500000,
      labs: [{ n: 2, at: 0 }, { n: 3, at: 1200000 }], radar: 0, medbay: 0,
      research: ['laser', 'alloys', 'navigation', 'plasma', 'drone_tech', 'autopsy_krull', 'hyperwave'],
      sellNeeded: 0, hive: { tier: 3, squad: 8, latest: 12 }, baseTries: 14, minSquad: 4,
      tac: { cover: true, kneel: true, modes: 'best', grenade: 1, grenadeSmart: true, reserve: 1, medkit: true, spacing: true, hide: true, focus: true, safeLine: true, retreat: 0.4, frags: 3, medics: 2 },
      air: { standoff: true, evade: 1 },
    },
  };
  PB.PROFILES = PROFILES;
  // Streuung je Kampagne wie in E1 §3.3: Zeitbudget ±30 %, Abfangquote ±0,1, Bauschwelle ×0,7–1,5, 3 Tausche in der Forschungsfolge
  function instProfile(name, R, jitter = true) {
    const p = JSON.parse(JSON.stringify(PROFILES[name])); p.name = name;
    if (jitter) {
      const k = 0.7 + 0.6 * R();
      p.ground = Math.max(1, Math.round(p.ground * k)); p.intercepts = Math.max(1, Math.round(p.intercepts * k));
      p.interceptQuota = Math.min(1, Math.max(0.2, p.interceptQuota + (R() * 0.2 - 0.1)));
      const b = 0.7 + 0.8 * R(); for (const l of p.labs) l.at = Math.round(l.at * b);
      for (let i = 0; i < 3; i++) { const a = Math.floor(R() * p.research.length), c = Math.floor(R() * p.research.length); [p.research[a], p.research[c]] = [p.research[c], p.research[a]]; }
    }
    return p;
  }

  // ======================= Ausrüstung =======================
  const TIERS = [['rifle', 'none'], ['laser', 'none'], ['laser', 'personal'], ['plasma', 'personal'], ['plasma', 'power']];
  const bestWeapon = () => (G().has('plasma') ? 'plasma' : G().has('laser') ? 'laser' : 'rifle');
  const bestArmor = () => (G().has('powerarmor') ? 'power' : G().has('alloys') ? 'personal' : 'none');
  const tierOfSoldier = (s) => { let t = 0; TIERS.forEach(([w, a], i) => { const wr = ['rifle', 'laser', 'plasma'].indexOf(s.weapon), ar = ['none', 'personal', 'power'].indexOf(s.armor); if (wr >= ['rifle', 'laser', 'plasma'].indexOf(w) && ar >= ['none', 'personal', 'power'].indexOf(a)) t = i; }); return t; };
  const soldierValue = (s) => s.rank * 10 + s.acc * 0.3 + s.hp * 0.1 + s.tu * 0.1;
  const healthy = () => G().c.soldiers.filter((s) => s.wound <= 0).sort((a, b) => soldierValue(b) - soldierValue(a));

  // Gürtel-Vorlage je Profil und Waffe (4 Plätze)
  function beltFor(prof, weapon, medic) {
    const t = prof.tac, gr = prof.name === 'good' && G().has('plasma') && (G().c.stock.alien || 0) > 0 ? 'alien' : 'frag';
    const W = D.WEAPONS[weapon];
    if (prof.name === 'weak') return W.mag ? ['frag', D.defaultLoad(weapon), D.defaultLoad(weapon), 'smoke'] : ['frag', 'smoke', null, null];
    const belt = [];
    const nAmmo = W.mag ? (weapon === 'rifle' ? (t.frags >= 3 ? 1 : 2) : 1) : 0;
    const nMed = medic ? 1 : 0;
    const nGr = Math.min(t.frags + (W.mag ? 0 : 1), 4 - nAmmo - nMed);
    for (let i = 0; i < nGr; i++) belt.push(gr);
    if (nMed) belt.push('medkit');
    for (let i = 0; i < nAmmo; i++) belt.push(D.defaultLoad(weapon));
    while (belt.length < 4) belt.push(null);
    return belt.slice(0, 4);
  }
  // Rüstet den Trupp über equip.setEquip() aus (dieselbe Regel-Funktion wie der Dialog „⚙ Ausrüstung“; Bestand begrenzt)
  function equipSquad(prof, squad) {
    const c = G().c, all = c.soldiers, stock = c.stock;
    const w = bestWeapon(), a = bestArmor();
    // Soldaten, die zu Hause bleiben (z. B. Verwundete), geben Waffe und Rüstung ans Lager zurück
    for (const o of all) if (!squad.includes(o)) { if (o.weapon !== 'rifle') EQ.setEquip(o, 'weapon', 'rifle', all, stock, -1, false, [o]); if (o.armor !== 'none') EQ.setEquip(o, 'armor', 'none', all, stock, -1, false); }
    squad.forEach((s, i) => {
      if (!EQ.setEquip(s, 'weapon', w, all, stock, -1, false, squad) && w === 'plasma') { if (!(G().has('laser') && EQ.setEquip(s, 'weapon', 'laser', all, stock, -1, false, squad))) EQ.setEquip(s, 'weapon', 'rifle', all, stock, -1, false, squad); }
      else if (s.weapon !== w && w === 'laser') EQ.setEquip(s, 'weapon', 'rifle', all, stock, -1, false, squad);
      if (!EQ.setEquip(s, 'armor', a, all, stock, -1, false) && a === 'power') { if (!(G().has('alloys') && EQ.setEquip(s, 'armor', 'personal', all, stock, -1, false))) EQ.setEquip(s, 'armor', 'none', all, stock, -1, false); }
      // Plasma ohne Zelle ist nutzlos → zurück auf Laser/Gewehr
      if (D.WEAPONS[s.weapon].mag && !D.ITEMS[s.load]?.free && EQ.availableCount(s.load, squad, s, stock, 'load') <= 0) { if (!(G().has('laser') && EQ.setEquip(s, 'weapon', 'laser', all, stock, -1, false, squad))) EQ.setEquip(s, 'weapon', 'rifle', all, stock, -1, false, squad); }
      s.items = [null, null, null, null];
    });
    squad.forEach((s, i) => {
      const belt = beltFor(prof, s.weapon, i >= squad.length - prof.tac.medics);
      belt.forEach((id, k) => { if (id && !EQ.setEquip(s, 'items', id, squad, stock, k, false)) { if (id === 'alien' || id === 'medkit') EQ.setEquip(s, 'items', 'frag', squad, stock, k, false); } });
    });
    EQ.clampBelts(squad, stock, false);
  }

  // ======================= Weltkarte =======================
  function menuClick(open, sel) { // Menü öffnen, Knopf klicken, alles schließen; true bei Erfolg
    closeMenus(); open();
    const m = topModal(); if (!m) return false;
    const b = typeof sel === 'function' ? sel(m) : m.querySelector(sel);
    const ok = !!b && !b.disabled;
    if (ok) b.click();
    closeMenus();
    return ok;
  }

  function chooseBase(S) {
    const g = A().geo, c = G().c;
    let best = null, bs = -1;
    for (let k = 0; k < S.prof.baseTries; k++) {
      const p = g.randomLand(0.02, 0.25);
      if (!g.isLand(p.lat, p.lon)) continue;
      const v = U.latLonToVec(p.lat, p.lon);
      let s = 0;
      for (const city of c.cities) if (U.angleBetween(v, U.latLonToVec(city.lat, city.lon)) < 0.9) s += 1; // Städte in Reichweite des Kondors
      for (let i = 0; i < 40; i++) { // Landanteil im Radarkreis (UFO-Wegpunkte liegen zu 60 % an Land)
        const a = S.R() * 6.283, r = 0.32 * Math.sqrt(S.R());
        const q = { lat: Math.max(-1.4, Math.min(1.4, p.lat + Math.sin(a) * r)), lon: p.lon + Math.cos(a) * r / Math.max(0.3, Math.cos(p.lat)) };
        if (g.isLand(q.lat, q.lon)) s += 0.25;
      }
      s -= Math.abs(p.lat) * 2; // Abflugziele/Wegpunkte liegen bei |lat| < 0,93
      if (s > bs) { bs = s; best = p; }
    }
    return best || g.randomLand(0.02, 0.25);
  }

  function pickResearch(S) {
    const c = G().c;
    if (c.research) return;
    const avail = G().researchAvailable().map((r) => r.id);
    if (!avail.length) return;
    const order = [...S.prof.research, ...RESEARCH_REST];
    const id = order.find((x) => avail.includes(x)) || avail[0];
    if (menuClick(() => A().geo.action('research'), `[data-r="${id}"]`)) { S.rec.research.push({ id, start: +(c.time / MONTH_MIN).toFixed(2) }); log('Forschung', id); }
  }

  function buildAndHire(S) {
    const c = G().c, p = S.prof;
    const have = (k) => (c.facilities[k] || 0) + c.building.filter((b) => b.type === k).length;
    const build = (k) => { if (c.credits - D.FACILITIES[k].cost < p.reserve * 0.5) return false; return menuClick(() => A().geo.action('base'), `[data-build="${k}"]`); };
    for (const l of p.labs) if (have('lab') < l.n && c.credits >= Math.max(l.at, D.FACILITIES.lab.cost + p.reserve * 0.5)) { if (build('lab')) log('Bau Labor'); break; }
    if (p.radar != null && have('radar') < 2 && c.credits >= p.radar + D.FACILITIES.radar.cost + p.reserve) { if (build('radar')) log('Bau Radar'); }
    if (p.medbay != null && have('medbay') < 1 && c.credits >= p.medbay + D.FACILITIES.medbay.cost + p.reserve) { if (build('medbay')) log('Bau Lazarett'); }
    // Wissenschaftler bis zur Laborkapazität
    for (let i = 0; i < 4 && c.scientists < G().labCapacity && c.credits >= 150000 + p.reserve; i++) menuClick(() => A().geo.action('base'), '[data-hire="sci"]');
    // Soldaten auffüllen
    for (let i = 0; i < 12 && c.soldiers.length < p.soldiers && c.credits >= GM.HIRE_SOLDIER + p.reserve * 0.25; i++) { if (!menuClick(() => A().geo.action('base'), '[data-hire="soldier"]')) break; S.rec.hired++; }
    // Phantom/Ersatzjäger
    const slots = c.facilities.hangar + 1;
    if (c.crafts.length < Math.min(slots, 2) || (G().has('propulsion') && c.crafts.length < slots)) {
      const k = G().has('propulsion') ? 'phantom' : 'falcon';
      if (c.credits >= D.CRAFTS[k].cost + p.reserve) { if (menuClick(() => A().geo.action('shop'), `[data-craft="${k}"]`)) { S.rec.craftsBought++; log('Kauf Jäger', k); } }
    }
    if (G().has('propulsion') && have('hangar') < 2 && c.credits >= 350000 + 650000 + p.reserve) build('hangar');
  }

  function buy(id, n, S, keep = 1) {
    const c = G().c; let got = 0;
    const price = G().priceOf(id); if (price == null || !G().availableToBuy(id)) return 0;
    while (got < n && c.credits - price >= S.prof.reserve * keep) {
      const pack = D.ITEMS[id] && n - got >= 5 && c.credits - price * 5 >= S.prof.reserve * keep ? 5 : 1;
      if (!menuClick(() => A().geo.action('shop'), `[data-buy="${id}"]${D.ITEMS[id] ? `[data-n="${pack}"]` : ''}`)) break;
      got += pack;
    }
    if (got) S.rec.spentGear += got * price;
    return got;
  }
  function shop(S) {
    const c = G().c, p = S.prof, st = c.stock, n = Math.min(8, Math.max(c.soldiers.length, 6));
    const w = bestWeapon(), a = bestArmor();
    if (w !== 'rifle') buy(w, n - (st[w] || 0), S);
    if (w === 'plasma') buy('pz_cell', n * 2 - (st.pz_cell || 0), S, 0.5);
    if (a !== 'none') buy(a, n - (st[a] || 0), S);
    const gr = p.name === 'good' && G().has('plasma') ? 'alien' : 'frag';
    const want = 8 * (p.tac.frags + (w === 'rifle' ? 0 : 1)) + 4;
    if (p.name === 'weak') { if ((st.frag || 0) < 8) buy('frag', 5, S, 0.3); }
    else { buy('frag', Math.min(want, 40) - (st.frag || 0), S, 0.3); if (gr === 'alien') buy('alien', 16 - (st.alien || 0), S); }
    if (p.tac.medics) buy('medkit', p.tac.medics - (st.medkit || 0), S, 0.3);
  }

  function sell(S) {
    const c = G().c, p = S.prof;
    for (const [name, have] of Object.entries(c.artifacts)) {
      if (!(have > 0) || !D.ARTIFACT_PRICES[name]) continue;
      const need = G().artifactNeededFor(name);
      let keep = 0;
      for (const r of need) for (const a of [...G().researchNeeds(r), ...G().researchNeeds(r, true)]) if (a.name === name) keep = Math.max(keep, a.n);
      // offene Projekte, die das Artefakt erst später brauchen (Voraussetzung fehlt), zählen in artifactNeededFor schon mit
      if (keep > 0 && p.sellNeeded > 0) { // schwacher Spieler: verkauft je Artefaktart einmal mit 50 % trotz Warnung
        if (S.sellFlip[name] === undefined) S.sellFlip[name] = S.R() < p.sellNeeded;
        if (S.sellFlip[name] === true) { keep = 0; S.sellFlip[name] = 'done'; S.rec.soldNeeded.push(name); }
      }
      const n = have - keep;
      if (n <= 0) continue;
      const before = c.credits;
      closeMenus(); A().geo.action('shop');
      for (let i = 0; i < n; i++) { const m = topModal(); const b = m?.querySelector(`[data-sell="${name}"][data-n="${n - i === c.artifacts[name] ? 'all' : '1'}"]`); if (!b) break; const all = b.dataset.n === 'all'; b.click(); if (all) break; }
      closeMenus();
      S.rec.sold += c.credits - before;
    }
  }

  function intercept(S) {
    const g = A().geo, c = G().c, p = S.prof;
    const det = g.ufos.filter((u) => u.detected && u.state !== 'landed');
    for (const u of det) {
      if (S.ufoSeen[u.id] === undefined) { S.ufoSeen[u.id] = S.R() < p.interceptQuota; S.mon.ufosDetected++; }
      if (!S.ufoSeen[u.id]) continue;
      const chasing = c.crafts.filter((cr) => cr.status === 'out' && cr.target === u.id);
      const outAll = c.crafts.filter((cr) => cr.status === 'out').length;
      const ready = c.crafts.filter((cr) => cr.status === 'ready');
      if (!ready.length || outAll >= p.craftsUsed) continue;
      const want = u.type === 'scout' || p.craftsUsed < 2 ? 1 : 2;
      if (chasing.length >= want) continue;
      if (chasing.length === 0 && S.mon.intercepts >= p.intercepts) continue;
      // Wahl des Jägers: Phantom zuerst; durchschnittlich/gut greifen nur an, wenn die eigene Reichweite größer ist
      const cr = ready.sort((x, y) => D.CRAFTS[y.type].dmg - D.CRAFTS[x.type].dmg)[0];
      const own = cr.type === 'phantom' ? 12 : 8, ur = { scout: 4, fighter: 6, freighter: 7, battleship: 11 }[u.type];
      if (p.air.standoff && !(own > ur + 0.6)) continue;
      if (!p.air.standoff && u.type === 'battleship' && S.lostToBattleship) continue;
      closeMenus(); g.ufoMenu(u);
      const m = topModal(); const b = m?.querySelector(`[data-craft="${cr.id}"]`);
      if (b) { b.click(); if (chasing.length === 0) S.mon.intercepts++; log('Abfang', cr.name, '→', u.name, u.type); }
      closeMenus();
    }
  }

  function hiveReady(S, squad) {
    const p = S.prof, c = G().c, h = p.hive;
    const month = c.time / MONTH_MIN;
    if (squad.length < Math.min(h.squad, 8)) return month >= h.latest + 2 && squad.length >= 5;
    if (month >= h.latest) return true;
    const need = TIERS[h.tier];
    const wOk = ['rifle', 'laser', 'plasma'].indexOf(bestWeapon()) >= ['rifle', 'laser', 'plasma'].indexOf(need[0]);
    const aOk = ['none', 'personal', 'power'].indexOf(bestArmor()) >= ['none', 'personal', 'power'].indexOf(need[1]);
    if (!wOk || !aOk) return false;
    // genug Stücke für den Trupp vorhanden?
    const st = c.stock;
    return (need[0] === 'rifle' || (st[bestWeapon()] || 0) >= Math.min(squad.length, h.squad)) && (need[1] === 'none' || (st[bestArmor()] || 0) >= Math.min(squad.length, h.squad));
  }

  function sendMission(S) {
    const g = A().geo, c = G().c, p = S.prof, t = c.transport;
    if (t.status !== 'ready' || !g.sites.length) return;
    const pool = healthy();
    const base = g.baseVec;
    const cand = [];
    for (const s of g.sites) {
      if (S.siteSkip[s.id]) continue;
      const ang = U.angleBetween(base, U.latLonToVec(s.lat, s.lon)), eta = ang / 0.0065; // Flugminuten
      if (s.kind === 'hive') { if (hiveReady(S, pool.slice(0, 8))) cand.push({ s, pr: 100, eta }); continue; }
      if (s.expires != null && eta > s.expires) { continue; }
      if (s.kind === 'landed' && eta > 300 && p.name !== 'weak') { S.siteSkip[s.id] = 'weit'; continue; } // Landung dauert 3–9 h
      const budget = p.ground + (s.kind === 'terror' ? 2 : 0);
      if (S.mon.ground >= budget) { if (!S.siteSkip[s.id]) { S.siteSkip[s.id] = 'budget'; S.mon.skipped++; } continue; }
      if (pool.length < (s.kind === 'terror' ? Math.min(3, p.minSquad) : p.minSquad)) continue;
      cand.push({ s, pr: s.kind === 'terror' ? 50 : s.kind === 'landed' ? 30 : 20 + (s.ufoType === 'freighter' || s.ufoType === 'battleship' ? 5 : 0), eta });
    }
    if (!cand.length) return;
    cand.sort((x, y) => y.pr - x.pr || x.eta - y.eta);
    const { s } = cand[0];
    const squad = pool.slice(0, 8);
    equipSquad(p, squad);
    closeMenus(); g.siteMenu(s);
    let m = topModal(); if (!m || !clickFoot(m, /Einsatztrupp entsenden/)) { closeMenus(); return; }
    m = topModal(); if (!m || !/Einsatztrupp/.test(modalTitle(m))) { closeMenus(); return; }
    // Auswahl anpassen: Standard sind die ersten 8 Einsatzfähigen der Liste
    const want = new Set(squad.map((x) => x.id));
    const state = () => Object.fromEntries([...topModal().querySelectorAll('[data-tog]')].map((b) => [b.dataset.tog, b.textContent.includes('☑')]));
    for (const [id, on] of Object.entries(state())) if (on && !want.has(id)) topModal().querySelector(`[data-tog="${id}"]`).click();
    for (const [id, on] of Object.entries(state())) if (!on && want.has(id)) topModal().querySelector(`[data-tog="${id}"]`).click();
    if (!clickFoot(topModal(), /Start!/)) { closeMenus(); return; }
    S.mon.ground++; S.pendingSite = { id: s.id, kind: s.kind, ufoType: s.ufoType || null };
    log('Einsatz →', s.kind, s.ufoType || '', 'Trupp', squad.length);
    closeMenus();
  }

  function manage(S) {
    const c = G().c, day = Math.floor(c.time / 1440);
    intercept(S);
    if (S.dirty || day !== S.lastDay) {
      S.lastDay = day; S.dirty = false;
      sell(S); pickResearch(S); buildAndHire(S); shop(S);
    }
    sendMission(S);
  }

  // ======================= Luftkampf (3D-Abfangsequenz, Bedienung über die Knöpfe) =======================
  async function pilot(S) {
    const root = () => document.getElementById('aircombat');
    const p = S.prof.air;
    let lastWarn = false, doEvade = false;
    const nm = (sel) => root()?.querySelector(sel)?.textContent.trim() || '';
    S.lastAir = { craft: nm('.ac-hull.own .ac-nm small'), ufo: nm('.ac-hull.ufo .ac-nm small') };
    const num = (t) => parseFloat(String(t || '').replace(',', '.'));
    while (root()) {
      const o = root(), q = (s) => o.querySelector(s);
      const cmd = (c) => q(`[data-cmd="${c}"]`)?.click();
      const intro = q('.ac-intro');
      if (intro && !intro.classList.contains('out')) { q('.ac-go')?.click(); await frame(); continue; }
      const d = num(q('.ac-marker span')?.textContent);
      const own = num((q('.ac-legend .own')?.textContent || '').replace(/[^0-9,]/g, '')), ur = num((q('.ac-legend .ufo')?.textContent || '').replace(/[^0-9,]/g, ''));
      const safe = own > ur + 0.6;
      const man = q('.ac-man b')?.textContent || '';
      const want = p.standoff && safe ? 'standoff' : 'approach';
      if (want === 'standoff' && !/Distanz/.test(man) && !/Ausweichen/.test(man)) cmd('standoff');
      if (want === 'approach' && /Distanz/.test(man)) cmd('approach');
      const warn = q('.ac-warn')?.classList.contains('show');
      if (warn && !lastWarn) doEvade = S.R() < p.evade;
      lastWarn = warn;
      if (warn && doEvade && d <= ur + 0.4 && !q('[data-cmd="evade"]').classList.contains('cool')) { cmd('evade'); doEvade = false; }
      if (q('.ac-reload')?.classList.contains('ready')) cmd('fire');
      await frame();
    }
  }

  // ======================= Bodenkampf =======================
  const DIRS8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  function makeTactician(T, prof, R) {
    const t = prof.tac, W = T.W, H = T.H, N = W * H;
    const st = { deadOwnTurn: 0, shots: 0, hits: 0, grenades: 0, heals: 0, reloads: 0, kneels: 0, moves: 0, retreat: false, retreatTurns: 0, contactTurn: -9, firstContact: null, blacklist: new Set(), objective: null, lastSeen: new Map(), stuck: 0 };
    const squad0 = T.units.filter((u) => u.team === 'player').length;
    const soldiers = () => T.units.filter((u) => u.team === 'player' && u.alive && !u.evac);
    const visAliens = () => T.units.filter((u) => u.team === 'alien' && u.alive && T.isVisibleAlien(u));
    const visCivs = () => T.units.filter((u) => u.team === 'civ' && u.alive && T.vis[u.y * W + u.x]);
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const tr = (...a) => { if (PB.trace) console.log('[bot]   ' + a.join(' ')); };
    const idle = async () => { await waitUntil(() => !T.busy || T.ended, 120000); return !T.ended; };
    const isCover = (x, y) => { const w = T.inb(x, y) && T.wallAt(x, y); return !!(w && T.explored[y * W + x] && TM.WALLS[w.type]?.cover === 1); };
    const isFull = (x, y) => { const w = T.inb(x, y) && T.wallAt(x, y); return !!(w && T.explored[y * W + x] && TM.WALLS[w.type]?.full); };
    const coverNear = (x, y) => DIRS8.some(([dx, dy]) => isCover(x + dx, y + dy) || isFull(x + dx, y + dy));

    function avgDamage(w, a) {
      const dt = w.dtype || 'proj', res = D.ALIENS[a.spec]?.resist?.[dt] ?? 1;
      if (res === 0) return 0;
      const armorEff = a.armor * (dt === 'fire' ? 0.3 : dt === 'stun' ? 0.5 : (w.pierce ?? 1));
      let s = 0; for (let i = 0; i < 5; i++) { const roll = w.dmg * res * (0.6 + 0.2 * i); s += Math.max(Math.round(roll * 0.15), Math.round(roll - armorEff)); }
      return s / 5;
    }
    const threat = (u, a) => { let k = 1; if (a.spec === 'beast' && dist(u, a) < 14) k *= 1.6; if (a.boss) k *= 1.5; if (t.focus && a.hp < a.maxHp) k *= 1.3; return k; };
    // Verbündeter nahe der Schusslinie? (Fehlschüsse treffen andere Einheiten auf der Bahn)
    function allyOnLine(u, a) {
      const dx = a.x - u.x, dy = a.y - u.y, L2 = dx * dx + dy * dy; if (!L2) return false;
      for (const o of T.units) {
        if (o === u || !o.alive || o.team === 'alien') continue;
        if (o.team === 'civ' && !T.vis[o.y * W + o.x]) continue;
        const k = ((o.x - u.x) * dx + (o.y - u.y) * dy) / L2; if (k <= 0.05 || k >= 1.15) continue;
        if (Math.hypot(u.x + dx * k - o.x, u.y + dy * k - o.y) < 0.75) return true;
      }
      return false;
    }
    // beste Schussoption (Ziel + Modus) mit den aktuellen ZE; null = kein Schuss möglich
    function bestShot(u, tu = u.tu) {
      if (T.needsReload(u)) return null;
      const w = T.weaponOf(u); if (!w || w.radius || w.tile) return null;
      let best = null;
      const vis = visAliens().filter((a) => T.canSee(u, a.x, a.y));
      if (!vis.length) return null;
      const nearest = vis.slice().sort((p, q) => dist(u, p) - dist(u, q))[0];
      for (const a of vis) {
        if (t.modes === 'snap' && a !== nearest) continue;
        if (t.safeLine && allyOnLine(u, a)) continue;
        for (const mode of ['snap', 'aimed', 'auto']) {
          const m = w[mode]; if (!m || m.guided) continue;
          if (t.modes === 'snap' && !(mode === 'snap' || (mode === 'auto' && dist(u, a) <= 5))) continue;
          const cost = T.modeCost(u, mode); if (cost > tu) continue;
          const p = T.hitChance(u, a, mode), shots = Math.min(m.shots || 1, u.load ? u.load.rounds : 99);
          const dmg = avgDamage(w, a), E = p * shots * Math.min(dmg, a.hp * 1.2);
          const kill = dmg * (shots > 1 ? 1.6 : 1) >= a.hp ? 1.35 : 1;
          const score = (E / cost) * kill * threat(u, a);
          if (!best || score > best.score) best = { a, mode, cost, p, E, score };
        }
      }
      return best;
    }
    function grenadeOption(u) {
      if (!t.grenade) return null;
      const slot = (u.belt || []).findIndex((b) => b && D.ITEMS[b.id]?.kind === 'grenade'); if (slot < 0) return null;
      const it = D.ITEMS[u.belt[slot].id], cost = T.itemCost(u, u.belt[slot].id); if (cost > u.tu) return null;
      const allies = T.units.filter((o) => o.team === 'player' && (o.alive || o.ko));
      const civs = visCivs();
      let best = null;
      for (const a of visAliens()) {
        const d = dist(u, a); if (d > 12.5 || d < it.radius + 1.6) continue;
        const safeR = it.radius + (t.spacing ? 2.2 : 1.2);
        if (allies.some((o) => dist(o, a) < safeR)) continue;
        if (t.grenadeSmart && civs.some((o) => dist(o, a) < it.radius + 0.5)) continue;
        let E = 0, n = 0;
        for (const b of visAliens()) { const dd = dist(a, b); if (dd > it.radius) continue; const k = 1 - dd / (it.radius + 0.5); const res = D.ALIENS[b.spec]?.resist?.expl ?? 1; const dm = Math.max(0, (it.dmg * k + b.armor * 0.4) * res - b.armor); E += Math.min(dm, b.hp * 1.2); n++; }
        const acc = Math.min(0.95, Math.max(0.3, u.acc / 100 + 0.2));
        const score = (E * (0.55 + 0.45 * acc)) / cost;
        if (!best || score > best.score) best = { a, slot, cost, score, n };
      }
      return best;
    }

    // --- Aktionen (über die Bedienfunktionen des Spiels) ---
    async function sel(u) { if (!(await idle())) return false; if (T.selected !== u) T.select(u, true); if (T.mode === 'belt') T.setMode(T.firstMode(u)); return T.selected === u; }
    async function doShoot(u, opt) {
      if (!(await sel(u))) return false;
      T.setMode(opt.mode); if (T.mode !== opt.mode) return false;
      const tu0 = u.tu, hp0 = opt.a.hp, st0 = opt.a.stun || 0;
      T.clearTarget();
      await T.actAt(opt.a.x, opt.a.y, false); // Ziel markieren
      if (T.target !== opt.a) return false;
      await T.actAt(opt.a.x, opt.a.y, false); // zweiter Klick: Feuer
      await idle();
      if (u.tu < tu0) { st.shots++; if (!opt.a.alive || opt.a.hp < hp0) st.hits++; tr(u.name, 'schießt', opt.mode, Math.round(opt.p * 100) + '%', '→', opt.a.spec, opt.a.alive ? 'LP ' + opt.a.hp : 'TOT'); return true; }
      return false;
    }
    async function doGrenade(u, g) {
      if (!(await sel(u))) return false;
      const tu0 = u.tu;
      T.setBelt(g.slot); if (T.mode !== 'belt') return false;
      await T.actAt(g.a.x, g.a.y, false); await idle();
      if (T.ended) return true;
      if (T.mode === 'belt') { await T.actAt(g.a.x, g.a.y, false); await idle(); }
      if (!T.ended && T.mode === 'belt' && T.selected === u) T.setMode(T.firstMode(u));
      if (u.tu < tu0) { st.grenades++; tr(u.name, 'Granate →', g.a.spec, g.a.alive ? 'LP ' + g.a.hp : 'TOT', 'n=' + g.n); return true; }
      return false;
    }
    async function doMove(u, x, y) {
      if (x === u.x && y === u.y) return false;
      if (!(await sel(u))) return false;
      const tu0 = u.tu, x0 = u.x, y0 = u.y;
      await T.actAt(x, y, false); await idle();
      if (u.x !== x0 || u.y !== y0) { st.moves++; tr(u.name, 'geht', x0 + ',' + y0, '→', u.x + ',' + u.y, 'ZE', u.tu, u.alive ? '' : 'TOT'); return true; }
      return u.tu < tu0;
    }
    async function doKneel(u) { if (u.kneel || u.tu < 4 || !(await sel(u))) return false; T.toggleKneel(); if (u.kneel) st.kneels++; return u.kneel; }
    async function doReload(u) { if (!(await sel(u))) return false; const ok = T.reload(u); if (ok) st.reloads++; return ok; }
    async function doHeal(u, target) {
      const slot = (u.belt || []).findIndex((b) => b && D.ITEMS[b.id]?.kind === 'medkit'); if (slot < 0) return false;
      if (T.itemCost(u, 'medkit') > u.tu || !(await sel(u))) return false;
      const tu0 = u.tu;
      T.setBelt(slot); if (T.mode !== 'belt') return false;
      await T.actAt(target.x, target.y, false); await idle();
      if (!T.ended && T.mode === 'belt' && T.selected === u) T.setMode(T.firstMode(u));
      if (u.tu < tu0) { st.heals++; return true; }
      return false;
    }

    // Distanzkarte (Wegkosten) von einem Zielfeld aus; Einheiten werden ignoriert
    const fieldFrom = (x, y) => T.dijkstra({ x, y, id: -1, team: 'player', kneel: false, flying: false }, Infinity, true).dist;
    const freeCell = (i, u) => { const o = T.occ[i]; return o < 0 || o === u.id || !T.knownBlocker(u, T.units[o]); };
    function exposure(x, y, vis) { let n = 0; for (const a of vis) if (dist({ x, y }, a) <= (a.sight || 20) && T.los(a.x, a.y, x, y)) n++; return n; }
    function coverFrom(x, y, vis) { let n = 0; for (const a of vis) if (T.coverBetween(a, { x, y, flying: false })) n++; return n; }

    // Feld suchen, von dem aus der Soldat schießen kann (mit Rest-ZE für mindestens einen Schnellschuss)
    function shootPosition(u, vis) {
      const w = T.weaponOf(u); if (T.needsReload(u) || !w || w.radius) return null;
      const snap = T.modeCost(u, 'snap');
      const budget = u.tu - snap; if (budget < 4) return null;
      const { dist: dd } = T.dijkstra(u, budget);
      let best = null; const ox = u.x, oy = u.y, kn = u.kneel;
      const allies = soldiers().filter((o) => o !== u);
      const all = soldiers(), ctr = { x: all.reduce((a, o) => a + o.x, 0) / all.length, y: all.reduce((a, o) => a + o.y, 0) / all.length };
      for (let i = 0; i < N; i++) {
        if (!(dd[i] > 0) || dd[i] === Infinity || !freeCell(i, u) || !T.explored[i]) continue;
        const x = i % W, y = (i / W) | 0;
        let bp = 0;
        for (const a of vis) {
          if (Math.hypot(x - a.x, y - a.y) > u.sight || !T.los(x, y, a.x, a.y)) continue;
          u.x = x; u.y = y; u.kneel = false; const p = T.hitChance(u, a, 'snap'); u.x = ox; u.y = oy; u.kneel = kn;
          if (p > bp) bp = p;
        }
        if (bp <= 0) continue;
        let s = bp - dd[i] * 0.004;
        if (t.cover) s += 0.1 * Math.min(1, coverFrom(x, y, vis)) - 0.04 * Math.max(0, exposure(x, y, vis) - 1);
        if (t.spacing && allies.some((o) => Math.hypot(o.x - x, o.y - y) < 2.1)) s -= 0.08;
        // umsichtig: nicht auf Nahkämpfer zulaufen, nicht direkt vor die Mündung, beim Trupp bleiben
        const dmin = Math.min(...vis.map((a) => Math.hypot(a.x - x, a.y - y)));
        if (vis.some((a) => a.spec === 'beast' && Math.hypot(a.x - x, a.y - y) < (t.cover ? 9 : 4))) s -= t.cover ? 0.2 : 0.15;
        if (t.cover && dmin < 5) s -= 0.1;
        if (t.cover) s -= 0.012 * Math.max(0, Math.hypot(x - ctr.x, y - ctr.y) - 6);
        if (!best || s > best.s) best = { x, y, s };
      }
      return best;
    }
    // Feld in Richtung eines Ziels (Distanzkarte df) mit Deckung/Abstand; reserve = ZE, die übrig bleiben sollen
    function stepToward(u, df, reserve, vis = []) {
      const budget = u.tu - reserve; if (budget < 4) return null;
      const { dist: dd } = T.dijkstra(u, budget);
      const allies = soldiers().filter((o) => o !== u);
      const here = df[u.y * W + u.x];
      let best = null;
      for (let i = 0; i < N; i++) {
        if (!(dd[i] > 0) || dd[i] === Infinity || df[i] === Infinity || !freeCell(i, u) || T.fireCells?.[i]) continue;
        const x = i % W, y = (i / W) | 0;
        let s = -df[i];
        if (t.cover && coverNear(x, y)) s += 3;
        if (t.cover && vis.length) s += 4 * Math.min(1, coverFrom(x, y, vis)) - 5 * exposure(x, y, vis);
        if (t.spacing) for (const o of allies) if (Math.hypot(o.x - x, o.y - y) < 2.1) s -= 3;
        if (!best || s > best.s) best = { x, y, s, df: df[i] };
      }
      if (!best || !(best.df < here - 2)) return null;
      return best;
    }
    // nach dem Schießen aus der Sicht gehen (nur wenige Schritte)
    function hidePosition(u, vis) {
      if (u.tu < 4 || !exposure(u.x, u.y, vis)) return null;
      const { dist: dd } = T.dijkstra(u, Math.min(u.tu, 14));
      let best = null;
      for (let i = 0; i < N; i++) {
        if (!(dd[i] > 0) || dd[i] === Infinity || !freeCell(i, u) || !T.explored[i] || T.fireCells?.[i]) continue;
        const x = i % W, y = (i / W) | 0;
        if (exposure(x, y, vis)) continue;
        const s = -dd[i] + (coverNear(x, y) ? 1 : 0);
        if (!best || s > best.s) best = { x, y, s };
      }
      return best;
    }

    // --- Aufklärung: nächstes unerkundetes, begehbares Feld; danach zuletzt gesehene Aliens, dann Streife ---
    function pickObjective() {
      const lead = soldiers()[0]; if (!lead) return null;
      const o = st.objective;
      if (o && !st.blacklist.has(o.y * W + o.x) && (o.kind === 'explore' ? !T.explored[o.y * W + o.x] : dist(lead, o) > 3 && !soldiers().some((s) => dist(s, o) < 2.5)) && T.turn - o.turn < 10) return o;
      const ctr = soldiers().reduce((a, s) => ({ x: a.x + s.x / soldiers().length, y: a.y + s.y / soldiers().length }), { x: 0, y: 0 });
      const dd = T.dijkstra(lead, Infinity, true).dist;
      let best = null;
      for (let i = 0; i < N; i++) {
        if (T.explored[i] || dd[i] === Infinity || st.blacklist.has(i)) continue;
        const x = i % W, y = (i / W) | 0;
        // größere unerkundete Flächen bevorzugen (Einzelfelder hinter Hindernissen kosten nur Züge)
        let un = 0; for (const [dx, dy] of DIRS8) { const nx = x + dx, ny = y + dy; if (T.inb(nx, ny) && !T.explored[ny * W + nx]) un++; }
        const s = dd[i] + Math.hypot(x - ctr.x, y - ctr.y) * 0.5 - un * 2;
        if (!best || s < best.s) best = { x, y, s, kind: 'explore', turn: T.turn };
      }
      if (best) return (st.objective = best);
      // alles erkundet: zuletzt gesehene Aliens aufsuchen
      for (const [id, p] of st.lastSeen) { const a = T.units[id]; if (!a || !a.alive) { st.lastSeen.delete(id); continue; } if (dd[p.y * W + p.x] !== Infinity && dist(lead, p) > 3) return (st.objective = { x: p.x, y: p.y, kind: 'seek', turn: T.turn }); st.lastSeen.delete(id); }
      // Streife: zufälliges, gerade nicht einsehbares Feld
      const cand = []; for (let i = 0; i < N; i++) if (!T.vis[i] && dd[i] !== Infinity && dd[i] > 12) cand.push(i);
      if (!cand.length) return null;
      const i = cand[Math.floor(R() * cand.length)];
      return (st.objective = { x: i % W, y: (i / W) | 0, kind: 'patrol', turn: T.turn });
    }

    // --- ein Soldat handelt, bis ihm nichts Sinnvolles mehr bleibt; true = Lage hat sich geändert (neuer Kontakt) ---
    async function actSoldier(u, done) {
      let guard = 0, changed = false;
      while (!T.ended && u.alive && !u.evac && guard++ < 14) {
        if (!(await idle())) break;
        if (T.phase !== 'player') break;
        const vis = visAliens();
        const nVis0 = vis.length;
        for (const a of vis) st.lastSeen.set(a.id, { x: a.x, y: a.y });
        if (vis.length) { st.contactTurn = T.turn; if (st.firstContact == null) st.firstContact = T.turn; }
        // Nachladen
        if (T.needsReload(u)) { if (T.autoAmmoSlot(u) != null && u.tu >= T.reloadCost(u)) { if (await doReload(u)) continue; } }
        if (st.retreat) { const lz = T.map.lz, onLz = lz.some((p) => p.x === u.x && p.y === u.y); if (onLz) break; const free = lz.filter((p) => T.occ[p.y * W + p.x] < 0); if (!free.length) break; const tg = free.sort((p, q) => dist(u, p) - dist(u, q))[0]; const df = fieldFrom(tg.x, tg.y); const { dist: dd } = T.dijkstra(u, u.tu); let b = null; for (let i = 0; i < N; i++) { if (!(dd[i] > 0) || dd[i] === Infinity || df[i] === Infinity || !freeCell(i, u)) continue; if (!b || df[i] < b.d) b = { i, d: df[i] }; } if (!b || b.d >= df[u.y * W + u.x]) break; if (!(await doMove(u, b.i % W, (b.i / W) | 0))) break; continue; }
        // Medi-Kit: Bewusstlose wecken, Schwerverletzte versorgen
        if (t.medkit && (u.belt || []).some((b) => b && D.ITEMS[b.id]?.kind === 'medkit')) {
          const near = T.units.filter((o) => o.team === 'player' && Math.max(Math.abs(o.x - u.x), Math.abs(o.y - u.y)) <= 1 && ((o.ko && T.occ[o.y * W + o.x] < 0) || (o.alive && o.hp < o.maxHp * 0.55 && o.maxHp - o.hp >= 12)));
          if (near.length && (!vis.length || !exposure(u.x, u.y, vis) || near.some((o) => o.hp < o.maxHp * 0.35))) { if (await doHeal(u, near.sort((p, q) => p.hp / p.maxHp - q.hp / q.maxHp)[0])) continue; }
        }
        if (vis.length) {
          const shot = bestShot(u), gr = grenadeOption(u);
          // Granate, wenn sie pro ZE mehr verspricht als die Waffe (Profil „schwach“: nur gelegentlich)
          if (gr && (t.grenadeSmart ? (!shot || gr.score > shot.score * 1.15) : (dist(u, gr.a) < 9 && R() < t.grenade && !done.has('g' + u.id)))) { done.add('g' + u.id); if (await doGrenade(u, gr)) { if (visAliens().length !== nVis0) changed = true; continue; } }
          if (shot) {
            if (t.kneel && !u.kneel && shot.a.spec !== 'beast') { const n0 = Math.floor(u.tu / shot.cost), n1 = Math.floor((u.tu - 4) / shot.cost); if (n1 >= 1 && n1 * 1.15 >= n0) { await doKneel(u); continue; } }
            if (await doShoot(u, shot)) continue;
          }
          // kein Schuss von hier: Schussposition suchen
          if (!done.has('m' + u.id)) {
            const pos = shootPosition(u, vis);
            if (pos && (!shot || pos.s > shot.p + 0.12)) { done.add('m' + u.id); if (await doMove(u, pos.x, pos.y)) { if (visAliens().length > nVis0) changed = true; continue; } }
            if (!shot && !pos) {
              // vorrücken Richtung nächstem sichtbaren Alien (in Deckung), Rest-ZE für einen Schnellschuss
              const a = vis.slice().sort((p, q) => dist(u, p) - dist(u, q))[0];
              // Nahkämpfer kommen lassen statt ihnen entgegenzulaufen
              const st2 = t.cover && a.spec === 'beast' && dist(u, a) < 18 ? null : stepToward(u, fieldFrom(a.x, a.y), t.reserve ? T.modeCost(u, 'snap') : 0, t.cover ? vis : []);
              done.add('m' + u.id);
              if (st2 && (await doMove(u, st2.x, st2.y))) { if (visAliens().length > nVis0) changed = true; continue; }
            }
          }
          // Rest: aus der Sicht gehen (gut) oder knien
          if (t.hide && !done.has('h' + u.id) && !bestShot(u)) { const h = hidePosition(u, vis); done.add('h' + u.id); if (h && (await doMove(u, h.x, h.y))) continue; }
          if (t.kneel && !u.kneel && u.tu >= 4 && exposure(u.x, u.y, vis)) { await doKneel(u); }
          break;
        }
        // kein Feind sichtbar: aufklären
        if (done.has('x' + u.id)) break;
        const obj = pickObjective(); if (!obj) break;
        const recent = T.turn - st.contactTurn <= 2;
        const reserve = t.reserve ? T.modeCost(u, 'snap') + (recent && t.kneel ? 4 : 0) : 0;
        const stp = stepToward(u, (st._df && st._dfKey === obj.x + ',' + obj.y + ',' + T.turn) ? st._df : (st._dfKey = obj.x + ',' + obj.y + ',' + T.turn, st._df = fieldFrom(obj.x, obj.y)), reserve);
        done.add('x' + u.id);
        if (!stp) break;
        const moved = await doMove(u, stp.x, stp.y);
        if (moved) st.progress = true;
        if (visAliens().length > nVis0) { changed = true; continue; }
        break;
      }
      return changed;
    }

    function estimateAliens() { // was der Spieler weiß: Besatzungsangabe im Menü, früher Terror ~8, Hive laut Anzeige
      const site = T.opts.site;
      if (site.kind === 'hive') return GM.hiveCrew(site, G().c.lastMonth || 0) + 1;
      if (site.kind === 'terror') return 8.5;
      const cr = D.UFOS[site.ufoType]?.crew || [3, 5]; const n = (cr[0] + cr[1]) / 2;
      return site.kind === 'crash' ? n * 0.75 : n;
    }
    async function playerTurn() {
      const sol = soldiers(); if (!sol.length) return;
      const killed = Object.values(T.result.kills).reduce((a, b) => a + b, 0) + T.units.filter((u) => u.team === 'alien' && u.ko).length;
      const remaining = Math.max(visAliens().length, estimateAliens() - killed);
      if (!st.retreat && sol.length <= Math.max(1, Math.floor(squad0 * t.retreat + 1e-9)) && squad0 >= 3 && remaining > sol.length) { st.retreat = true; log('Rückzug eingeleitet, Soldaten', sol.length, 'Rest-Aliens ~', remaining); }
      if (!st.retreat && T.turn > 70) st.retreat = true;
      st.progress = false;
      tr('--- Runde', T.turn, 'Soldaten', sol.length, sol.map((u) => u.x + ',' + u.y + (u.kneel ? 'k' : '')).join(' '), '| sichtbar', visAliens().map((a) => a.spec + '@' + a.x + ',' + a.y).join(' '), '| Aliens gesamt', T.units.filter((u) => u.team === 'alien' && u.alive).length, 'LZ', T.map.lz[0].x + ',' + T.map.lz[0].y);
      const done = new Set();
      for (let pass = 0; pass < 4 && !T.ended; pass++) {
        let changed = false;
        const vis = visAliens();
        const key = new Map();
        for (const u of soldiers()) { if (vis.length) { const b = bestShot(u); key.set(u, b ? -b.p : 1); } else { const o = st.objective; key.set(u, o ? dist(u, o) : 0); } }
        const order = soldiers().sort((p, q) => key.get(p) - key.get(q));
        for (const u of order) { if (T.ended) return; if (await actSoldier(u, done)) { changed = true; for (const k of [...done]) if (k[0] === 'm' || k[0] === 'h') done.delete(k); } }
        if (!changed) break;
      }
      if (T.ended) return;
      if (st.retreat) {
        st.retreatTurns++;
        const all = soldiers(), onLz = all.filter((u) => T.map.lz.some((p) => p.x === u.x && p.y === u.y));
        if (onLz.length === all.length || st.retreatTurns >= 5) { await idle(); const pr = T.abort(); await waitUntil(() => !!topModal() || T.ended, 5000); const m = topModal(); if (m) (m.querySelector('.modal-foot .primary') || m.querySelector('.modal-foot button')).click(); await pr; return; }
      }
      // Aufklärung steckt fest: Ziel sperren
      if (!visAliens().length && !st.progress && st.objective) { st.stuck++; if (st.stuck >= 2) { st.blacklist.add(st.objective.y * W + st.objective.x); st.objective = null; st.stuck = 0; } } else st.stuck = 0;
    }
    return { st, playerTurn, soldiers, squad0 };
  }

  // spielt einen laufenden Bodenkampf bis zum Ende; liefert den Datensatz
  async function playBattle(prof, R) {
    const T = A().tac;
    const c = G().c;
    await waitUntil(() => T.active && !T.busy, 30000);
    const site = T.opts.site, credits0 = c.credits, art0 = { ...c.artifacts };
    const ps = T.units.filter((u) => u.team === 'player');
    const al = T.units.filter((u) => u.team === 'alien');
    const rec = {
      kind: site.kind, ufoType: site.ufoType || null, month: c.lastMonth || 0, night: !!T.map.night, biome: T.map.biome, size: T.W,
      squad: ps.length, tier: Math.min(...ps.map((u) => tierOfSoldier(u.soldier))), weapons: [...new Set(ps.map((u) => u.weapon))].join('+'), rankAvg: +(ps.reduce((a, u) => a + u.soldier.rank, 0) / ps.length).toFixed(2),
      aliens: al.length, roster: al.reduce((o, a) => { o[a.spec] = (o[a.spec] || 0) + 1; return o; }, {}),
    };
    const tc = makeTactician(T, prof, R);
    const real0 = V.real.now();
    let hung = false;
    while (!T.ended) {
      if (!(await waitUntil(() => T.ended || (T.phase === 'player' && !T.busy), 900000))) { hung = true; break; }
      if (T.ended) break;
      const turn = T.turn, alive0 = tc.soldiers().length;
      await tc.playerTurn();
      tc.st.deadOwnTurn += Math.max(0, alive0 - tc.soldiers().length - (T.ended && tc.st.retreat ? 99 : 0));
      if (T.ended) break;
      if (!(await waitUntil(() => !T.busy || T.ended, 120000))) { hung = true; break; }
      if (T.ended) break;
      await T.endTurn();
      if (!T.ended && T.turn === turn && T.phase === 'player') { await vsleep(200); if (T.turn === turn && !T.busy) { hung = true; break; } }
    }
    const r = T.result;
    const dead = ps.filter((u) => !u.alive && !(u.ko && r.won)).length;
    Object.assign(rec, {
      won: !!r.won, aborted: tc.st.retreat && !r.won, hung, turns: T.turn, dead, mia: ps.filter((u) => u.mia).length, evac: ps.filter((u) => u.evac).length,
      survivors: ps.length - dead, woundDays: ps.filter((u) => u.alive || u.evac).reduce((a, u) => a + Math.ceil(Math.max(0, u.dmgTaken - (u.healed || 0)) / 4), 0),
      kills: Object.values(r.kills).reduce((a, b) => a + b, 0), killsBy: { ...r.kills }, captured: { ...r.captured }, civSaved: r.civSaved || 0, civKilled: r.civKilled || 0,
      aliensLeft: al.filter((a) => a.alive).length, score: r.score ?? null, bounty: c.credits - credits0,
      lootValue: Object.entries(c.artifacts).reduce((s, [k, n]) => s + (n - (art0[k] || 0)) * (D.ARTIFACT_PRICES[k] || 0), 0), relay: (c.artifacts['Hyperwellen-Relais'] || 0) - (art0['Hyperwellen-Relais'] || 0), firstContact: tc.st.firstContact,
      deadOwnTurn: tc.st.deadOwnTurn, shots: tc.st.shots, hits: tc.st.hits, grenades: tc.st.grenades, heals: tc.st.heals, reloads: tc.st.reloads, kneels: tc.st.kneels, realMs: Math.round(V.real.now() - real0),
    });
    return rec;
  }

  // ======================= Kampagne =======================
  PB.status = { phase: 'idle', t: 0, turn: 0, tick: 0 };
  PB.runCampaign = async function ({ profile = 'avg', seed = 1, maxMonths = 24, jitter = true, verbose = false } = {}) {
    await mods(); PB.verbose = verbose;
    const R = mkRng(seed * 7919 + 13);
    U.setSeed(seed);
    const prof = instProfile(profile, R, jitter);
    const rec = { type: 'campaign', profile, seed, maxMonths, params: { ground: prof.ground, intercepts: prof.intercepts, quota: +prof.interceptQuota.toFixed(2), research: prof.research }, outcome: null, failCause: null, endMonth: null, months: [], missions: [], air: [], research: [], researched: [], hired: 0, craftsBought: 0, craftsLost: 0, spentGear: 0, sold: 0, soldNeeded: [], hive: { unlocked: null, attempts: 0 }, firsts: {} };
    const S = { prof, R, rec, dirty: true, lastDay: -1, ufoSeen: {}, siteSkip: {}, sellFlip: {}, pendingSite: null, visited: new Set(), ufoAll: new Set(), mon: null, lostToBattleship: false, lastMonth: 0 };
    const newMon = (m) => ({ m, ufosSpawned: 0, ground: 0, won: 0, intercepts: 0, ufosDetected: 0, ufosDown: 0, skipped: 0, dead: 0, terrorIgnored: 0 });
    S.mon = newMon(0);
    try { localStorage.removeItem('aegis_save_v1'); } catch { /* */ }
    document.querySelector('[data-m="new"]').click();
    await waitUntil(() => A().geo && G().c && A().geo.active, 60000);
    const c0 = G().c; let nResearched = 0, crafts0 = c0.crafts.length, real0 = V.real.now();
    let terrorSites = new Map();
    while (!rec.outcome) {
      await frame();
      const c = G().c, g = A().geo;
      PB.status = { phase: A().tac ? 'tac' : 'geo', t: c.time, turn: A().tac?.turn || 0, tick: PB.status.tick + 1 };
      // Forschungsabschlüsse mitschreiben
      if (c.researched.length !== nResearched) { for (const id of c.researched.slice(nResearched)) { rec.researched.push({ id, month: +(c.time / MONTH_MIN).toFixed(2) }); if (id === 'hyperwave') rec.hive.unlocked = +(c.time / MONTH_MIN).toFixed(2); } nResearched = c.researched.length; S.dirty = true; }
      for (const k of ['Hyperwellen-Relais', 'UFO-Navigationsmodul', 'Drohnen-Wrack', 'Alien-Legierung', 'Plasmawaffe']) if (rec.firsts[k] == null && c.artifacts[k] > 0) rec.firsts[k] = +(c.time / MONTH_MIN).toFixed(2);
      const m = topModal();
      if (m) {
        const title = modalTitle(m), text = m.textContent || '';
        if (/Monatsbericht/.test(title)) {
          const num = (re) => { const x = text.match(re); return x ? parseInt(x[1].replace(/[.\s]/g, '').replace('−', '-'), 10) : null; };
          const mi = c.lastMonth - 1;
          rec.months.push({ ...S.mon, m: mi, credits: Math.round(c.credits), score: num(/Monatswertung:\s*(-?[−\d.]+)/), threshold: num(/Wertung unter\s*(-?[−\d.]+)/), funding: Object.values(c.funding).reduce((a, b) => a + b, 0), negMonths: c.negMonths, soldiers: c.soldiers.length, scientists: c.scientists, labs: c.facilities.lab, crafts: c.crafts.length, researched: c.researched.length, tier: bestWeapon() + '/' + bestArmor() });
          log('Monat', mi, rec.months[rec.months.length - 1]);
          S.mon = newMon(c.lastMonth); S.dirty = true; S.siteSkip = {};
          clickFoot(m, /Weiter/);
        } else if (/Forschung abgeschlossen/.test(title)) { S.dirty = true; clickFoot(m, /^OK$/) || closeModal(m); }
        else if (/Kondor am Einsatzort/.test(title)) { clickFoot(m, /Mission starten/); }
        else if (/Luftkampf/.test(title)) {
          const b = footBtn(m, /Weiter/);
          if (b) { const h = m.querySelector('h3')?.textContent || ''; const res = /Abschuss/.test(h) ? 'win' : /verloren/.test(h) ? 'lost' : /entkommen/.test(h) ? 'escaped' : 'flee'; const land = /Absturzstelle/.test(text); rec.air.push({ month: +(c.time / MONTH_MIN).toFixed(2), res, land, craft: S.lastAir?.craft || null, ufo: S.lastAir?.ufo || null }); S.lastAir = null; if (res === 'win') S.mon.ufosDown++; if (res === 'lost') { rec.craftsLost++; S.lostToBattleship = true; } S.dirty = true; b.click(); }
        } else if (/Einsatzbericht/.test(title)) { clickFoot(m, /Zurück zum Hauptquartier/); S.dirty = true; }
        else if (/SIEG/.test(title)) { rec.outcome = 'won'; }
        else if (/PROJEKT BEENDET/.test(title)) { rec.outcome = 'gameover'; }
        else if (/Bestätigen/.test(title)) { (m.querySelector('.modal-foot .primary') || m.querySelector('.modal-foot button')).click(); }
        else closeModal(m);
        continue;
      }
      if (c.won) { rec.outcome = 'won'; break; }
      if (c.lost) { rec.outcome = 'gameover'; break; }
      if (document.getElementById('aircombat')) { await pilot(S); continue; }
      const T = A().tac;
      if (T) {
        if (T.active && !T.ended) {
          S.visited.add(T.opts.site.id);
          const b = await playBattle(prof, R);
          b.t = +(c.time / MONTH_MIN).toFixed(2);
          rec.missions.push(b); S.mon.dead += b.dead; if (b.won) S.mon.won++;
          if (b.kind === 'hive') rec.hive.attempts++;
          log('Einsatz', b.kind, b.ufoType || '', b.won ? 'SIEG' : b.aborted ? 'Rückzug' : 'NIEDERLAGE', 'Runden', b.turns, 'tot', b.dead + '/' + b.squad, 'Aliens', b.kills + '/' + b.aliens, 'ms', b.realMs);
          if (b.hung) { rec.outcome = 'error'; rec.error = 'Bodenkampf hängt'; }
        }
        continue;
      }
      if (!g || !g.active) continue;
      if (!c.base) { const p = chooseBase(S); g.placeBase(p); continue; }
      for (const u of g.ufos) if (!S.ufoAll.has(u.id)) { S.ufoAll.add(u.id); S.mon.ufosSpawned++; } // nur Statistik: alle UFOs, auch unentdeckte
      if (c.time / MONTH_MIN >= maxMonths) { rec.outcome = 'timeout'; break; }
      // ignorierte Terrorangriffe zählen (Ort verschwindet ohne Einsatz)
      for (const s of g.sites) if (s.kind === 'terror' && !terrorSites.has(s.id)) terrorSites.set(s.id, 1);
      for (const id of [...terrorSites.keys()]) if (!g.sites.some((s) => s.id === id)) { terrorSites.delete(id); if (!S.visited.has(id)) S.mon.terrorIgnored++; }
      manage(S);
      if (topModal()) continue;
      const busy = c.crafts.some((cr) => cr.status === 'out') || c.transport.status === 'out' || g.ufos.some((u) => u.detected);
      const want = busy ? 4 : 5;
      if (g.speed !== want) document.querySelector(`#g-speeds [data-sp="${want}"]`)?.click();
    }
    const c = G().c;
    rec.endMonth = +(c.time / MONTH_MIN).toFixed(2);
    rec.final = { credits: Math.round(c.credits), score: c.score, soldiers: c.soldiers.length, scientists: c.scientists, facilities: { ...c.facilities }, crafts: c.crafts.map((x) => x.type), researched: c.researched.slice(), artifacts: { ...c.artifacts }, stats: { ...c.stats }, negMonths: c.negMonths, finalUnlocked: !!c.finalUnlocked, funding: Object.values(c.funding).reduce((a, b) => a + b, 0) };
    rec.partial = { ...S.mon, credits: Math.round(c.credits), score: c.monthScore };
    rec.realMs = Math.round(V.real.now() - real0);
    rec.cheats = Object.keys(G().cheats || {}).filter((k) => G().cheats[k]); // Nachweis: bleibt leer
    // Ursache des Scheiterns
    if (rec.outcome === 'gameover') {
      const last = rec.months.slice(-3);
      const money = last.filter((x) => x.credits < 0).length, score = last.filter((x) => x.score != null && x.threshold != null && x.score < x.threshold).length;
      rec.failCause = money > score ? 'Geld' : 'Wertung';
    } else if (rec.outcome === 'timeout') {
      if (rec.hive.attempts > 0) rec.failCause = 'Finale (Hive-Angriff gescheitert)';
      else if (c.finalUnlocked) rec.failCause = 'Finale (Hive nie angegriffen – Trupp/Ausrüstung fehlte)';
      else if (c.research?.id === 'hyperwave' || c.researchPaid?.hyperwave) rec.failCause = 'Forschung (Dekodierung nicht fertig)';
      else if (!(c.artifacts['Hyperwellen-Relais'] > 0) && c.researched.includes('navigation') && c.researched.includes('drone_tech')) rec.failCause = 'Relais fehlt';
      else rec.failCause = 'Forschung/Artefakte (Vorstufen fehlen)';
    }
    return rec;
  };

  // ======================= Einzel-Bodenkampf (Szenario) =======================
  // Aufbau des Szenarios ist Testgerüst (Monat, Ausrüstungsstufe, Trupp); der Kampf selbst läuft ohne Eingriffe.
  const TIER_TECH = [[], ['laser', 'autopsy_vael'], ['laser', 'autopsy_vael', 'alloys'], ['laser', 'autopsy_vael', 'alloys', 'plasma', 'autopsy_krull'], ['laser', 'autopsy_vael', 'alloys', 'plasma', 'autopsy_krull', 'propulsion', 'powerarmor']];
  PB.ensureGame = async function () {
    await mods();
    if (A().geo && G().c?.base) return;
    try { localStorage.removeItem('aegis_save_v1'); } catch { /* */ }
    document.querySelector('[data-m="new"]').click();
    await waitUntil(() => A().geo && G().c && A().geo.active, 60000);
    await vsleep(300); closeMenus();
    const g = A().geo; g.placeBase(g.randomLand(0.02, 0.2));
    await waitUntil(() => !!topModal(), 3000); const m = topModal(); if (m) (m.querySelector('.modal-foot .primary')).click();
    await vsleep(300); closeMenus(); document.querySelector('#g-speeds [data-sp="0"]')?.click();
  };
  PB.runBattle = async function ({ kind = 'crash', ufoType = 'scout', month = 0, tier = 0, rank = 0, night = false, biome = null, profile = 'avg', seed = 1, squad = 8, hiveKilled = 0, verbose = false, cell = '' } = {}) {
    await PB.ensureGame(); PB.verbose = verbose;
    const R = mkRng(seed * 104729 + 7);
    const prof = instProfile(profile, R, false);
    const c = G().c, g = A().geo;
    closeMenus();
    U.setSeed(seed);
    c.won = false; c.lost = false; c.lastMonth = month; c.credits = 9000000;
    c.researched = TIER_TECH[tier].slice();
    c.soldiers = Array.from({ length: squad }, () => { const s = GM.newSoldier(); if (rank > 0) { s.xp = D.RANK_XP[Math.min(rank, 5)] - 1; G().awardXp(s, 0, true); s.missions = rank * 2; } return s; });
    const [w, a] = TIERS[tier];
    c.stock = { frag: 40, smoke: 8, medkit: 2, pz_cell: 24, alien: tier >= 3 ? 16 : 0 };
    if (w !== 'rifle') c.stock[w] = squad; if (a !== 'none') c.stock[a] = squad;
    if (tier >= 3) c.stock.laser = squad;
    c.transport = { status: 'arrived', pos: { ...g.baseVec }, target: 'pb', squad: c.soldiers.map((s) => s.id) };
    equipSquad(prof, c.soldiers);
    const bio = kind === 'terror' ? 'urban' : kind === 'hive' ? 'hive' : biome || ['farm', 'forest', 'desert', 'arctic'][Math.floor(R() * 4)];
    const site = { id: 'pb' + seed, kind, name: 'Bot-' + kind, ufoType: kind === 'hive' ? undefined : ufoType, region: 'nw', lat: 0, lon: 0 };
    if (kind === 'hive' && hiveKilled) { site.hiveKilled = hiveKilled; site.hiveMonth = month; }
    PB.status = { phase: 'tac', t: 0, turn: 0, tick: PB.status.tick + 1 };
    g.hooks.startMission({ site, squad: c.soldiers.slice(), night: !!night && kind !== 'hive', biome: bio });
    if (!(await waitUntil(() => A().tac && A().tac.active, 120000))) return { type: 'battle', error: 'Mission startet nicht', cell, seed };
    const rec = await playBattle(prof, R);
    Object.assign(rec, { type: 'battle', cell, profile, seed, tierSet: tier, rankSet: rank, cheats: Object.keys(G().cheats || {}).filter((k) => G().cheats[k]) });
    // Bericht schließen, zurück zur Weltkarte; ein Hive-Sieg öffnet den Sieg-Dialog
    for (let i = 0; i < 400; i++) {
      await frame();
      const m = topModal();
      if (m) { if (/Einsatzbericht/.test(modalTitle(m))) clickFoot(m, /Zurück zum Hauptquartier/); else if (/SIEG/.test(modalTitle(m))) clickFoot(m, /Weiterspielen/); else closeModal(m); continue; }
      if (!A().tac && A().geo?.active) break;
    }
    c.won = false; document.querySelector('#g-speeds [data-sp="0"]')?.click();
    return rec;
  };
})();
