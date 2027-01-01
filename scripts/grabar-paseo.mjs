// Graba el paseo guiado: el piloto automático recorre la ruta de src/replay/route.ts dentro del juego de verdad y se guarda
// la entrada de cada paso en public/replays/paseo.json. Después lo repite en la misma página y en móvil para comprobar
// cuánto se aparta (si pasa de unos centímetros, algo del mundo depende del nivel de gráficos y conviene mirarlo).
// Uso: npm run build && node scripts/grabar-paseo.mjs [--q=high] [--capturas=carpeta]
// Volver a grabarlo cuando cambie la ruta, las reglas del jugador (src/sim/player.ts) o lo que hay junto a los caminos.
import { chromium, devices } from '@playwright/test';
import { preview } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const q = arg('q', 'high'), shots = arg('capturas', ''), PORT = 4181, OUT = 'public/replays/paseo.json';
const t0 = Date.now(), log = (m) => console.error(`[${((Date.now() - t0) / 1000).toFixed(0)} s] ${m}`);

const server = await preview({ preview: { port: PORT, strictPort: true } });
const browser = await chromium.launch();

async function open(mobile, quality, small = false) {
  const ctx = await browser.newContext(mobile ? { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
    : { viewport: small ? { width: 320, height: 180 } : { width: 960, height: 540 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.addInitScript(() => {
    localStorage.setItem('portfolio-avatar-v1', 'null'); // sin selector de personaje
    localStorage.setItem('portfolio-settings-v1', JSON.stringify({ storm: 'never' }));
  });
  await page.goto(`http://localhost:${PORT}/?modo=3d&q=${quality}`, { timeout: 300_000 });
  await page.waitForFunction(() => document.getElementById('hud')?.hidden === false, null, { timeout: 600_000, polling: 1000 });
  await page.evaluate(() => window.__dbg.nature.ready);
  await page.evaluate(() => { window.__dbg.settings.set('storm', 'never'); window.__dbg.charSelect()?.toggle?.(false); });
  return page;
}

/** repite la grabación sin corregir y devuelve el desvío; con `shots`, captura cada parada */
async function check(page, rec, tag) {
  if (!shots) await page.evaluate(() => window.__dbg.fast(6));
  await page.evaluate((rec) => {
    const d = window.__dbg;
    window.__run = d.driver.play(rec, false);
    window.__marks = [];
    d.driver.onMark = (id) => window.__marks.push(id);
  }, rec);
  let taken = 0;
  for (;;) {
    const s = await page.evaluate(() => ({ done: window.__run.done, i: window.__run.i, marks: window.__marks.length, last: window.__marks.at(-1) }));
    if (shots && s.marks > taken && s.last !== '-') {
      taken = s.marks;
      await page.waitForTimeout(2500);
      await page.screenshot({ path: `${shots}/${tag}-${String(taken).padStart(2, '0')}-${s.last}.png` });
    } else if (shots) taken = s.marks;
    if (s.done) break;
    await page.waitForTimeout(1000);
  }
  return page.evaluate(() => ({ primerDesvio: window.__run.firstDrift, desvioMax: +window.__run.maxDrift.toFixed(3) }));
}

try {
  if (shots) await mkdir(shots, { recursive: true });
  // se graba en una ventana diminuta y con el reloj de las reglas acelerado: el dibujo es lo lento, no las reglas
  const page = await open(false, q, !shots);
  await page.evaluate(() => window.__dbg.fast(6));
  log('isla cargada; grabando con el piloto');
  const timer = setInterval(() => page.evaluate(() => {
    const d = window.__dbg, p = d.player.sim;
    return `tramo ${d.driver.pilot?.leg} · (${p.x.toFixed(1)}, ${p.z.toFixed(1)}) · ${d.driver.recorder.length} pasos`;
  }).then(log).catch(() => {}), 15000);
  const rec = await page.evaluate(() => window.__dbg.recordTour());
  clearInterval(timer);
  const json = JSON.stringify(rec);
  await mkdir('public/replays', { recursive: true });
  await writeFile(OUT, json);
  log(`${OUT}: ${rec.steps} pasos (${(rec.steps / 60).toFixed(0)} s), ${(json.length / 1024).toFixed(0)} KB, paradas ${rec.marks.filter((m) => m[1] !== '-').map((m) => m[1]).join(', ')}`);
  log(`misma página: ${JSON.stringify(await check(page, rec, 'escritorio'))}`);
  await page.evaluate(() => window.__dbg.fast(1));
  const mob = await open(true, 'med');
  log(`móvil 390x844 (q=med): ${JSON.stringify(await check(mob, rec, 'movil'))}`);
} finally {
  await browser.close();
  server.httpServer.close();
}
