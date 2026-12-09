# Spieltest-Bot (tools/playbot)

Der Bot spielt ganze Kampagnen und einzelne Bodenkämpfe des echten Spiels und misst, wie schwer es ist. Er steuert nur die Spielerseite, über dieselben Menüs, Knöpfe und Aktionsfunktionen wie Maus und Touch. Er nutzt keine Cheats und greift nicht in den Alienzug ein. Deshalb läuft er mit jeder Alien-KI ohne Anpassung.

## Aufruf

Voraussetzung: Playwright unter `/opt/node-tools/node_modules`.

```bash
cd /home/user/Ufo/tools/playbot
export NODE_PATH=/opt/node-tools/node_modules

# 30 Kampagnen je Profil, höchstens 24 Monate, 4 Chromium-Instanzen
node run.cjs campaign --profiles weak,avg,good --n 30 --months 24 --workers 4 --out ../../orchestrator/fable/data/F1-campaigns.jsonl

# Einzel-Bodenkämpfe nach Zellenliste (Art, UFO, Monat, Ausrüstungsstufe, Rang)
node run.cjs battle --cells cells-baseline.json --profiles weak,avg,good --workers 4 --out ../../orchestrator/fable/data/F1-battles.jsonl

# eine Zelle ad hoc
node run.cjs battle --kind terror --month 1 --tier 0 --n 20 --out /tmp/x.jsonl

# Tabellen und Zusammenfassung
node report.cjs --campaigns ../../orchestrator/fable/data/F1-campaigns.jsonl --battles ../../orchestrator/fable/data/F1-battles.jsonl \
  --cells cells-baseline.json --md /tmp/tabellen.md --json ../../orchestrator/fable/data/F1-summary.json
```

Weitere Schalter von `run.cjs`:

| Schalter | Bedeutung |
|---|---|
| `--root <Ordner>` | Spielstand aus einem anderen Ordner laden, z. B. aus einem eingefrorenen Abzug (`git archive HEAD`). Wichtig, solange andere am Arbeitsverzeichnis arbeiten. |
| `--ai <0–3>` | Stufe der Gegner-KI (Spieleinstellung „Gegner-KI“: 0 Klassisch, 1 Taktisch, 2 Erfahren, 3 Elite). Ohne Angabe gilt der Standard des Spiels. |
| `--scale <f>` | Stichprobe je Zelle skalieren, z. B. `0.5` |
| `--seed <n>` | erster Startwert; Lauf i nutzt `seed + i` |
| `--fresh` | Ausgabedatei neu beginnen. Ohne den Schalter werden vorhandene Läufe übersprungen (fortsetzbar). |
| `--nojitter` | Profilwerte ohne Streuung je Kampagne |
| `--frame <ms>` | simulierter Bildschritt, Standard 50 |
| `--limit <min>` | Zeitlimit je Kampagne in echten Minuten, Standard 45 |
| `--verbose` | Protokoll des Bots (`[bot] …`) ausgeben |

## Dateien

| Datei | Inhalt |
|---|---|
| `run.cjs` | Runner: verteilt Läufe auf Chromium-Instanzen, Wächter gegen Hänger, eine JSON-Zeile je Lauf |
| `report.cjs` | Auswertung: Tabellen (Markdown) und Zusammenfassung (JSON) |
| `harness.cjs` | statischer Server, Chromium mit SwiftShader, lädt `vclock.js` und `bot.js` in die Seite |
| `page/vclock.js` | virtuelle Uhr (siehe unten) |
| `page/bot.js` | der Bot: Weltkarte, Luftkampf, Bodenkampf, Profile, Messwerte |
| `cells-baseline.json` | 24 Szenarien für Einzel-Bodenkämpfe, mit den Annahmen aus E1, soweit vorhanden |

## So läuft das Spiel schnell

Das Spiel läuft unverändert im Browser, aber ohne Bild und mit eigener Uhr:

1. **Kein Zeichnen.** `engine.headless = true` (zwei Zeilen in `js/engine.js`, Standard aus) überspringt nur `renderFrame()`. Spiellogik, Animationen und Wartezeiten laufen weiter.
2. **Virtuelle Uhr.** `vclock.js` ersetzt `setTimeout`, `setInterval`, `requestAnimationFrame` und `performance.now` durch eine simulierte Zeit. Das Spiel sieht feste Bildschritte von 50 ms (20 Bilder pro Sekunde). Ein Monat Weltkarte dauert so wenige Sekunden, ein Bodenkampf etwa 1–2 Sekunden.
3. **Einstellungen wie ein Spieler:** einfache Figuren, Schatten und Effekte aus, Animationstempo „Sehr schnell“.
4. Der Weichzeichner des 2D-Canvas ist abgeschaltet. Er kostet ohne Grafikkarte 15 Sekunden je Karte und beeinflusst nur die Bodentextur.

Die Regeln von `tactical.js`, `geoscape.js`, `aircombat.js` und `game.js` werden nicht nachgebaut, sondern ausgeführt.

## Was der Bot kann

**Weltkarte:** Basis setzen, Labore, Radar, Lazarett und Hangar bauen, Wissenschaftler und Soldaten einstellen, Forschung wählen, UFOs abfangen (3D-Luftkampf mit Annähern, Distanz, Ausweichen, Feuer), Kondor schicken, Trupp wählen und ausrüsten, Waffen, Rüstungen, Granaten, Medi-Kits und Jäger kaufen, überzählige Artefakte verkaufen, Zeitraffer.

**Bodenkampf:** Aufklären, in Deckung vorrücken, Schussposition suchen, Knien, Schussmodus nach Trefferchance und Zeiteinheiten, Granaten, Nachladen, Medi-Kit (auch Bewusstlose wecken), nach dem Schuss aus der Sicht gehen, Rückzug zur Landezone mit Abbruch. Er zielt nur auf sichtbare Aliens.

**Profile** (analog E1 §3.3, `PROFILES` in `page/bot.js`):

| | schwach | durchschnittlich | gut |
|---|---|---|---|
| Bodeneinsätze/Monat (Terror +2) | 4 | 6 | 8 |
| Abfänge/Monat, Quote, Jäger | 6, 60 %, 1 | 10, 85 %, 2 | 14, 100 %, 2 |
| Labore | 2. Labor ab 3 Mio. ¢ | 2. sofort, 3. ab 2,5 Mio. | 2. sofort, 3. ab 1,2 Mio.; Radar, Lazarett |
| Soldaten halten auf | 8 | 10 | 12 |
| Hive-Angriff | Laser + Legierung, 6 Soldaten | Plasma + Legierung, 7; spätestens Monat 14 | Plasma + Legierung, 8; spätestens Monat 12 |
| Luftkampf | nähert sich immer an, weicht in 40 % der Fälle aus | bleibt auf sicherer Distanz, weicht aus | wie durchschnittlich |
| Bodenkampf | Schnellschuss auf das nächste Ziel, keine Deckung, kein Knien, Granate selten, keine Reserve, Rückzug bei ≤ 25 % | Deckung, Knien, Modus nach Trefferchance, Granaten, Medi-Kit, Reserve für einen Schnellschuss, Rückzug bei ≤ 35 % | zusätzlich Abstand im Trupp, Feuer bündeln, nach dem Schuss verstecken, Rückzug bei ≤ 40 % |

Je Kampagne streuen die Werte wie in E1: Einsatzbudget ±30 %, Abfangquote ±0,1, Bauschwelle ×0,7–1,5, drei Tausche in der Forschungsfolge.

## Rohdaten

Kampagne (eine Zeile): `outcome` (`won`, `gameover`, `timeout`, `error`), `failCause`, `endMonth`, `months[]` (Kasse, Wertung, Schwelle, Einsätze, Tote), `missions[]` (jeder Bodenkampf), `air[]`, `researched[]`, `firsts{}`, `hive{}`, `final{}`.

Bodenkampf: `kind`, `ufoType`, `month`, `tier`, `night`, `biome`, `squad`, `aliens`, `roster`, `won`, `aborted`, `turns`, `dead`, `deadOwnTurn`, `woundDays`, `kills`, `shots`, `hits`, `grenades`, `bounty`, `score`.

## Grenzen

- Einzel-Bodenkämpfe setzen Monat, Forschung, Lager und Trupp direkt. Das ist Testgerüst. Der Kampf selbst läuft ohne Eingriff.
- Der Bot kennt die Wegkosten der ganzen Karte, auch durch unerkundetes Gebiet. Aliens sieht er nur, wenn das Spiel sie zeigt.
- Nicht genutzt: Nebel, Fackeln, Minen, Sprengladungen, Raketenwerfer, Betäubung und Gefangene, Scanner, schwere Waffen.
- Der Bot speichert und lädt nicht neu. Ein Mensch, der nach einem schlechten Einsatz neu lädt, schneidet besser ab.
