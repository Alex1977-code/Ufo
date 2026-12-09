// Einstieg im WebGPU-Pfad (von js/gfxboot.js gewählt): Renderer anlegen + Selbsttest, erst dann das Spiel laden.
// Jeder Fehler bis hierhin (Modul fehlt, init() scheitert, Selbsttest-Bild falsch) → Rückfall auf WebGL2 mit Hinweis.
const fail = (e) => {
  console.error(e);
  globalThis.AegisGfx?.fail(String(e?.message || e));
  return new Promise(() => {}); // Seite lädt neu – nichts weiter ausführen
};
try {
  const { initGpu } = await import('./runtime.js');
  await initGpu();
} catch (e) { await fail(e); }
try {
  await import('../main.js');
} catch (e) { await fail(e); }
