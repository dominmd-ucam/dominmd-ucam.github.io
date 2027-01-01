// Banco de rendimiento del modo 3D: el mismo recorrido, la misma resolución y la misma calidad, para comparar antes y después.
// Uso: npm run build && npm run bench -- [--q=high] [--movil] [--out=carpeta] [--sin-pasadas] [--paseo]
//  · --paseo: en vez de todo lo demás, recorre el paseo guiado entero (public/replays/paseo.json) y mide cada fotograma;
//  · llamadas y triángulos del fotograma completo (renderer.info tras la última pasada) en cada punto del recorrido: mediana, p95 y máximo;
//  · coste de cada pasada, apagándola (efectos, sombras, hierba) en el mismo punto;
//  · ms por fotograma (mediana y p95). Sin GPU (CI, contenedores) solo valen para comparar entre sí en la misma máquina;
//  · «saltos» de la hierba: cámara fija, el punto que decide el detalle avanza de 0,1 en 0,1 m y se mide cuánto cambia la imagen en cada paso.
import { chromium, devices } from '@playwright/test';
import { preview } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const flag = (k) => process.argv.includes(`--${k}`);
const mobile = flag('movil'), q = arg('q', mobile ? 'med' : 'high'), out = arg('out', 'bench-out'), PORT = 4179;
// recorrido fijo: [x, z, giro de cámara]. Plaza, prado, vuelta a la isla, bosque y faro
const ROUTE = [[6, 12, 0], [0, 4, 0.6], [12, -14, 2.2], [28, -34, 2.6], [46, -20, 3.4], [50, 12, 4.4], [34, 34, 5.2], [8, 40, 0.2], [-22, 30, 1.1], [-9, -9, 4]];
const STEPS = 3; // puntos por tramo

const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
const sum = (a) => ({ mediana: pct(a, 0.5), p95: pct(a, 0.95), max: Math.max(...a) });

await mkdir(out, { recursive: true });
const server = await preview({ build: { outDir: arg('dist', 'dist') }, preview: { port: PORT, strictPort: true } });
const browser = await chromium.launch({ args: flag('gpu') ? ['--enable-gpu', '--ignore-gpu-blocklist'] : [] });
const result = { q, movil: mobile };
const t0 = Date.now(), log = (m) => console.error(`[${((Date.now() - t0) / 1000).toFixed(0)} s] ${m}`);
try {
  const ctx = await browser.newContext(mobile ? { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 960, height: 540 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => { if (!errors.includes(e.message)) { errors.push(e.message); console.error('pageerror', e.message); } });
  page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); console.error('console', m.text()); } });
  await page.addInitScript(() => {
    localStorage.setItem('portfolio-avatar-v1', 'null');
    // con window.__freeze el reloj del juego se para: nubes, viento y animaciones quietos
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => cb(window.__freeze ?? t));
  });
  await page.goto(`http://localhost:${PORT}/?modo=3d&q=${q}`, { timeout: 300_000 });
  await page.waitForFunction(() => document.getElementById('hud')?.hidden === false, null, { timeout: 600_000, polling: 2000 });
  log('isla cargada');
  await page.evaluate(() => window.__dbg.nature.ready);
  log('vegetación lista');
  await page.evaluate(() => {
    const d = window.__dbg;
    d.settings.set('resolution', 'medium'); // sin resolución adaptativa: todas las medidas con los mismos píxeles
    d.settings.set('storm', 'never'); // sin lluvia: cambiaría la luz y los números entre una pasada y otra
    // cuenta los fotogramas dibujados de verdad y guarda sus contadores
    const render = d.post.render.bind(d.post);
    window.__frames = [];
    d.post.render = (dt) => { render(dt); window.__frames.push({ t: performance.now(), ...d.gfx.stats() }); };
    window.__wait = (n) => new Promise((res) => { const goal = window.__frames.length + n; const id = setInterval(() => { if (window.__frames.length >= goal) { clearInterval(id); res(window.__frames.at(-1)); } }, 20); });
  });
  await page.addStyleTag({ content: '#hud, #hint, #quest, #prompt, .toasts, #toasts, #touch, #debug { display: none !important }' });
  const goTo = (x, z, yaw, frames) => page.evaluate(async ([x, z, yaw, frames]) => {
    const d = window.__dbg;
    d.player.group.position.set(x, d.heightAt(x, z), z);
    d.player.vel.set(0, 0, 0);
    d.input.yaw = yaw; d.input.pitch = 0.22;
    return window.__wait(frames);
  }, [x, z, yaw, frames]);

  if (flag('paseo')) {
    // el paseo guiado como recorrido fijo: la misma entrada paso a paso, así que el personaje y la cámara pasan por los
    // mismos sitios en cada medida. Sin corregir: si el recorrido se aparta (cambió el mundo o las reglas), se dice.
    await page.evaluate(async () => {
      const d = window.__dbg;
      window.__run = await d.tour.start(false);
      window.__where = '';
      const mark = d.driver.onMark;
      d.driver.onMark = (id) => { mark?.(id); if (id !== '-') window.__where = id; };
      window.__frames.length = 0;
    });
    log('paseo en marcha');
    for (;;) {
      const s = await page.evaluate(() => ({ done: window.__run.done, i: window.__run.i, n: window.__run.play.steps }));
      if (s.done) break;
      await page.waitForTimeout(5000);
      log(`paseo ${s.i}/${s.n}`);
    }
    const r = await page.evaluate(() => ({ frames: window.__frames, drift: window.__run.maxDrift, first: window.__run.firstDrift }));
    const ms = r.frames.slice(1).map((v, i) => v.t - r.frames[i].t);
    result.paseo = {
      fotogramas: r.frames.length,
      ms: { mediana: +pct(ms, 0.5).toFixed(1), p95: +pct(ms, 0.95).toFixed(1), max: +Math.max(...ms).toFixed(1) },
      llamadas: sum(r.frames.map((f) => f.calls)), triangulos: sum(r.frames.map((f) => f.triangles)),
      desvioMaxM: +r.drift.toFixed(3), primerPasoDesviado: r.first,
    };
  } else {
    const calls = [], tris = [];
    if (!flag('solo-saltos')) {
    for (let i = 0; i < ROUTE.length - 1; i++) for (let s = 0; s < STEPS; s++) {
      const [a, b] = [ROUTE[i], ROUTE[i + 1]], k = s / STEPS;
      const f = await goTo(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, 3);
      calls.push(f.calls); tris.push(f.triangles);
    }
    log('recorrido hecho');
    result.recorrido = { puntos: calls.length, llamadas: sum(calls), triangulos: sum(tris) };

    // capturas en poses fijas
    for (const [name, x, z, yaw] of [['plaza', 6, 12, 0], ['prado', 28, -34, 2.6], ['bosque', 46, -20, 3.4], ['sur', 8, 40, 0.2]]) {
      await goTo(x, z, yaw, 12);
      await page.screenshot({ path: `${out}/${name}.png` });
    }

    log('capturas hechas');
    await goTo(28, -34, 2.6, 30);
    const times = await page.evaluate(async () => { window.__frames.length = 0; await window.__wait(12); const f = window.__frames; return f.slice(1).map((v, i) => v.t - f[i].t); });
    result.ms = { mediana: +pct(times, 0.5).toFixed(1), p95: +pct(times, 0.95).toFixed(1) };

    log('tiempos hechos');
    if (!flag('sin-pasadas')) {
      const measure = () => page.evaluate(async () => { await window.__wait(4); const f = await window.__wait(1); return { llamadas: f.calls, triangulos: f.triangles }; });
      const all = await measure();
      const without = {};
      for (const [name, off, on] of [
        ['efectos', () => window.__dbg.settings.set('effects', false), () => window.__dbg.settings.set('effects', true)],
        ['sombras', () => window.__dbg.settings.set('shadows', false), () => window.__dbg.settings.set('shadows', true)],
        ['hierba', () => { window.__dbg.grass.group.visible = false; }, () => { window.__dbg.grass.group.visible = true; }],
      ]) {
        await page.evaluate(off);
        const m = await measure();
        without[name] = { llamadas: all.llamadas - m.llamadas, triangulos: all.triangulos - m.triangulos };
        await page.evaluate(on);
      }
      result.pasadas = { total: all, ...without };
    }

    log('pasadas hechas');
    }
    // saltos de la hierba: la cámara no se mueve; solo avanza el punto que manda sobre el nivel de detalle
    await goTo(28, -34, 2.6, 80); // que terminen de generarse los bloques
    log('en la pose de los saltos');
    await page.evaluate(() => {
      const d = window.__dbg, g = d.grass, update = g.update;
      // solo terreno y hierba, y el tiempo congelado
      for (const o of d.scene.children) if (o !== g.group && !o.isLight) o.userData.wasVisible = o.visible, o.visible = o.name === 'terrain';
      window.__freeze = performance.now();
      window.__focus = d.player.group.position.clone();
      window.__off = d.player.group.position.clone().set(0, 0, 0);
      // la cámara que dibuja está quieta; a la hierba se le dice que cámara y personaje avanzan a la vez, como al andar
      g.update = (_t, cam) => update(100, cam.clone().add(window.__off), window.__focus);
    });
    log('escena preparada para los saltos');
    const shots = [];
    const N = 40, PASO = 0.1; // pasos pequeños: un cambio gradual se reparte, un salto se ve entero en uno
    for (let i = 0; i <= N; i++) {
      await page.evaluate(async ([x]) => {
        const d = window.__dbg;
        window.__off.set(x, 0, 0); // de x = 30 a x = 34: cruza un borde de bloque de 16 m (x = 32)
        window.__focus.copy(d.player.group.position).add(window.__off);
        await window.__wait(5); // tiempo para generar los bloques nuevos
      }, [2 + i * PASO]);
      if (i % 10 === 0) log(`saltos ${i}/${N}`);
      shots.push((await page.screenshot({ timeout: 120_000 })).toString('base64'));

    }
    const diffs = await page.evaluate(async (shots) => {
      const load = async (b64) => {
        const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
        c.drawImage(img, 0, 0);
        return c.getImageData(0, 0, img.width, img.height).data;
      };
      const res = [];
      let prev = await load(shots[0]);
      for (const s of shots.slice(1)) {
        const cur = await load(s);
        let n = 0;
        for (let i = 0; i < cur.length; i += 4) if (Math.abs(cur[i + 1] - prev[i + 1]) > 8) n++;
        res.push((100 * n) / (cur.length / 4));
        prev = cur;
      }
      return res;
    }, shots);
    const worst = diffs.indexOf(Math.max(...diffs));
    await writeFile(`${out}/salto-a.png`, Buffer.from(shots[worst], 'base64'));
    await writeFile(`${out}/salto-b.png`, Buffer.from(shots[worst + 1], 'base64'));
    result.saltosHierba = { pasos: diffs.length, peorPaso: worst, porPaso: diffs.map((v) => +v.toFixed(2)), pixelesQueCambianPct: { mediana: +pct(diffs, 0.5).toFixed(2), p95: +pct(diffs, 0.95).toFixed(2), max: +Math.max(...diffs).toFixed(2) } };
  }
  result.errores = errors;
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
await writeFile(`${out}/bench.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
