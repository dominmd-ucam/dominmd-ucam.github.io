// Hornea la luz rebotada de la cueva en un volumen de sondas: public/light/cave.bin (lo lee src/world/bounce.ts).
// Uso: npm run light:bake. Repetir si cambian la cueva, sus setas o cristales, o la dirección del sol.
// Trazado de caminos en la CPU sobre la malla real del juego: cada sonda lanza rayos en todas direcciones, que rebotan hasta cuatro veces.
// En cada choque se pregunta al sol y a las luces de la cueva si llegan (con sombra). El cielo vale 1: en el juego lo multiplica el de verdad.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { mkdir, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';

const RAYS = Number(process.argv[2] ?? 256), BOUNCES = 4, SUN = 2.5, GLOW = 8;

if (isMainThread) {
  const { createServer } = await import('vite');
  const { chromium } = await import('@playwright/test');
  const server = await createServer({ server: { port: 5299 }, logLevel: 'error' });
  await server.listen();
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  let scene;
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 200 } });
    await page.goto('http://localhost:5299/?modo=3d&q=low&gpu=webgl', { timeout: 120_000 });
    await page.waitForFunction(() => window.__dbg?.dawn, null, { timeout: 120_000 });
    scene = await page.evaluate(async () => {
      const { CAVE } = await import('/src/world/terrain.ts');
      const { CAVE_GRID } = await import('/src/world/bounceGrid.ts');
      const { glowLights } = await import('/src/glow.ts');
      const { caveInterior } = await import('/src/world/zones.ts');
      const glows = glowLights.map((l) => ({ p: l.pos.toArray(), c: l.color.toArray(), k: l.power }));
      const root = new window.__dbg.scene.constructor(), sun = window.__dbg.dawn.sunDir;
      caveInterior(root, 'low', true);
      const g = root.getObjectByName('cave').geometry;
      return {
        cave: { ...CAVE }, grid: CAVE_GRID, sun: [sun.x, sun.y, sun.z],
        pos: [...g.attributes.position.array], col: [...g.attributes.color.array], idx: [...g.index.array],
        glows,
      };
    });
  } finally { await browser.close(); await server.close(); }
  const { cave, grid: G } = scene;
  // solo las luces que están dentro
  scene.glows = scene.glows.filter(({ p, k }) => { const ox = p[0] - cave.x, oz = p[2] - cave.z, s = ox * cave.dx + oz * cave.dz; return k > 0 && s > 1 && s < 15 && Math.abs(-ox * cave.dz + oz * cave.dx) < 4 && p[1] < cave.f0 + 4; });
  const total = G.s * G.v * G.y, n = Math.max(1, availableParallelism() - 1);
  console.log(`${total} sondas × ${RAYS} rayos, ${scene.idx.length / 3} triángulos, ${scene.glows.length} luces, ${n} hilos`);
  const probes = new Array(total);
  await Promise.all(Array.from({ length: n }, (_, w) => new Promise((ok, ko) => {
    const t = new Worker(new URL(import.meta.url), { workerData: { scene, w, n }, argv: [String(RAYS)] });
    t.on('message', (m) => { probes[m.i] = m.r; }); t.on('error', ko); t.on('exit', ok);
  })));
  // las sondas que caen dentro de la roca no ven nada: toman la media de las vecinas buenas para que la interpolación no oscurezca las paredes
  const at = (s, v, y) => (s < 0 || v < 0 || y < 0 || s >= G.s || v >= G.v || y >= G.y ? null : probes[(y * G.v + v) * G.s + s]);
  for (let pass = 0; pass < 30; pass++) {
    const fill = [];
    for (let i = 0; i < total; i++) {
      if (probes[i]) continue;
      const s = i % G.s, v = Math.floor(i / G.s) % G.v, y = Math.floor(i / (G.s * G.v));
      const near = [at(s - 1, v, y), at(s + 1, v, y), at(s, v - 1, y), at(s, v + 1, y), at(s, v, y - 1), at(s, v, y + 1)].filter(Boolean);
      if (near.length) fill.push([i, near[0].map((_, k) => near.reduce((a, b) => a + b[k], 0) / near.length)]);
    }
    if (!fill.length) break;
    for (const [i, r] of fill) probes[i] = r;
  }
  const out = new Uint8Array(total * 3 * 4), b = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  let maxDay = 0, maxGlow = 0;
  probes.forEach((r, i) => {
    for (let c = 0; c < 3; c++) {
      maxDay = Math.max(maxDay, r[c]); maxGlow = Math.max(maxGlow, r[6 + c]);
      out[i * 3 + c] = b(Math.sqrt(r[c] / G.dayMax));
      out[(total + i) * 3 + c] = b((r[3 + c] + 2) / 4);
      out[(total * 2 + i) * 3 + c] = b(Math.sqrt(r[6 + c] / G.glowMax));
      out[(total * 3 + i) * 3 + c] = b((r[9 + c] + 2) / 4);
    }
  });
  await mkdir('public/light', { recursive: true });
  await writeFile('public/light/cave.bin', out);
  console.log(`public/light/cave.bin: ${out.length} bytes · máximos: día ${maxDay.toFixed(2)} de ${G.dayMax}, luces ${maxGlow.toFixed(2)} de ${G.glowMax}`);
} else {
  const { scene, w, n } = workerData, { cave, grid: G, pos, col, idx, glows, sun } = scene;
  const T = idx.length / 3, tri = new Float64Array(T * 9), nor = new Float64Array(T * 3), alb = new Float64Array(T * 3), box = new Float64Array(T * 4);
  for (let t = 0; t < T; t++) {
    const p = [0, 1, 2].map((k) => [0, 1, 2].map((c) => pos[idx[t * 3 + k] * 3 + c]));
    const e1 = p[1].map((v, c) => v - p[0][c]), e2 = p[2].map((v, c) => v - p[0][c]);
    tri.set([...p[0], ...e1, ...e2], t * 9);
    const N = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(...N) || 1;
    nor.set(N.map((v) => v / l), t * 3);
    for (let c = 0; c < 3; c++) alb[t * 3 + c] = (col[idx[t * 3] * 3 + c] + col[idx[t * 3 + 1] * 3 + c] + col[idx[t * 3 + 2] * 3 + c]) / 3;
    // esfera envolvente, para descartar deprisa
    const m = [0, 1, 2].map((c) => (p[0][c] + p[1][c] + p[2][c]) / 3);
    box.set([...m, Math.max(...p.map((q) => (q[0] - m[0]) ** 2 + (q[1] - m[1]) ** 2 + (q[2] - m[2]) ** 2))], t * 4);
  }
  let hitT = 0;
  /** triángulo más cercano (o cualquiera si `any`); deja la distancia en hitT */
  const cast = (ox, oy, oz, dx, dy, dz, max, any) => {
    let best = -1; hitT = max;
    for (let t = 0; t < T; t++) {
      const b = t * 4, mx = box[b] - ox, my = box[b + 1] - oy, mz = box[b + 2] - oz, al = mx * dx + my * dy + mz * dz;
      if (mx * mx + my * my + mz * mz - al * al > box[b + 3]) continue;
      const o = t * 9, e1x = tri[o + 3], e1y = tri[o + 4], e1z = tri[o + 5], e2x = tri[o + 6], e2y = tri[o + 7], e2z = tri[o + 8];
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x, det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-9) continue;
      const tx = ox - tri[o], ty = oy - tri[o + 1], tz = oz - tri[o + 2], u = (tx * px + ty * py + tz * pz) / det;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (dx * qx + dy * qy + dz * qz) / det;
      if (v < 0 || u + v > 1) continue;
      const d = (e2x * qx + e2y * qy + e2z * qz) / det;
      if (d > 1e-3 && d < hitT) { hitT = d; best = t; if (any) return t; }
    }
    return best;
  };
  let seed = 1234567 + w * 7919;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const sphere = () => { const z = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - z * z); return [r * Math.cos(a), z, r * Math.sin(a)]; };
  const sunC = [1, 0.82, 0.6];
  const total = G.s * G.v * G.y;
  for (let i = w; i < total; i += n) {
    const s = G.s0 + (((i % G.s) + 0.5) / G.s) * (G.s1 - G.s0), v = (((Math.floor(i / G.s) % G.v) + 0.5) / G.v - 0.5) * 2 * G.v1, y = ((Math.floor(i / (G.s * G.v)) + 0.5) / G.y) * G.y1;
    const P = [cave.x + cave.dx * s - cave.dz * v, cave.f0 + 0.05 * s + y, cave.z + cave.dz * s + cave.dx * v];
    const day = [0, 0, 0], dayD = [0, 0, 0], glow = [0, 0, 0], glowD = [0, 0, 0];
    const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    let inside = 0;
    for (const d of [[0, 1, 0], [0.5, 0.86, 0], [-0.5, 0.86, 0], [0, 0.86, 0.5], [0, 0.86, -0.5]]) if (cast(...P, ...d, 20, true) >= 0 && cast(...P, d[0], -d[1], d[2], 20, true) >= 0) inside++;
    if (inside < 3 && s > cave.s0) continue; // dentro de la roca
    // luces de la cueva, directas: exactas, sin ruido. Radiancia media sobre la esfera = E / 4π; su primer armónico, ×3 (×2/3 al iluminar)
    for (const g of glows) {
      const D = g.p.map((q, c) => q - P[c]), r = Math.max(0.25, Math.hypot(...D)), d = D.map((q) => q / r);
      if (cast(...P, ...d, r - 0.3, true) >= 0) continue;
      const E = (g.k * GLOW) / (r * r) / 4;
      for (let c = 0; c < 3; c++) { glow[c] += E * g.c[c]; glowD[c] += 2 * d[c] * E * lum(g.c); }
    }
    for (let k = 0; k < RAYS; k++) {
      const d0 = sphere(); let d = d0, o = P, th = [1, 1, 1]; const Ld = [0, 0, 0], Lg = [0, 0, 0];
      for (let b = 0; b <= BOUNCES; b++) {
        const t = cast(...o, ...d, 60, false);
        if (t < 0) { const sky = d[1] > 0 ? 1 : 0.3; for (let c = 0; c < 3; c++) Ld[c] += th[c] * sky; break; }
        if (b === BOUNCES) break;
        const N = [nor[t * 3], nor[t * 3 + 1], nor[t * 3 + 2]], f = N[0] * d[0] + N[1] * d[1] + N[2] * d[2] > 0 ? -1 : 1;
        const nn = N.map((q) => q * f), h = o.map((q, c) => q + d[c] * hitT + nn[c] * 0.01);
        for (let c = 0; c < 3; c++) th[c] *= alb[t * 3 + c];
        const ndl = nn[0] * sun[0] + nn[1] * sun[1] + nn[2] * sun[2];
        if (ndl > 0 && cast(...h, ...sun, 60, true) < 0) for (let c = 0; c < 3; c++) Ld[c] += th[c] * SUN * ndl * sunC[c];
        const g = glows[Math.floor(rnd() * glows.length)];
        if (g) {
          const D = g.p.map((q, c) => q - h[c]), r = Math.max(0.25, Math.hypot(...D)), cos = (D[0] * nn[0] + D[1] * nn[1] + D[2] * nn[2]) / r;
          if (cos > 0 && cast(...h, D[0] / r, D[1] / r, D[2] / r, r - 0.3, true) < 0) for (let c = 0; c < 3; c++) Lg[c] += (th[c] * glows.length * g.k * GLOW * g.c[c] * cos) / (r * r);
        }
        const q = sphere(), m = nn.map((a, c) => a + q[c] * 0.999), l = Math.hypot(...m); d = m.map((a) => a / l); o = h; // rebote difuso (coseno)
      }
      for (let c = 0; c < 3; c++) { day[c] += Ld[c] / RAYS; dayD[c] += (2 * d0[c] * lum(Ld)) / RAYS; glow[c] += Lg[c] / RAYS; glowD[c] += (2 * d0[c] * lum(Lg)) / RAYS; }
    }
    const ld = Math.max(lum(day), 1e-4), lg = Math.max(lum(glow), 1e-4);
    parentPort.postMessage({ i, r: [...day, ...dayD.map((q) => q / ld), ...glow, ...glowD.map((q) => q / lg)] });
  }
}
