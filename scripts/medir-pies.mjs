import { chromium } from 'playwright';
const b = await chromium.launch();
// Uso: npm run build && npx vite preview --port 4173, y en otra terminal: node scripts/medir-pies.mjs [nombre=puerto ...]
// Mide cuánto resbala el pie apoyado del protagonista (m/s, mediana/p90) al arrancar, andar, correr y frenar, en un tramo llano de la isla.
const ports = process.argv.slice(2).length ? process.argv.slice(2).map(x => x.split("=")) : [["local", "4173"]];
for (const [label, port] of ports) {
  const p = await b.newPage({ viewport: { width: 640, height: 480 } });
  await p.addInitScript(() => { try { localStorage.setItem('portfolio-avatar-v1', 'null'); } catch {} });
  await p.goto(`http://localhost:${port}/?modo=3d`);
  await p.waitForFunction(() => document.getElementById('hud')?.hidden === false, null, { timeout: 200000, polling: 2000 });
  await p.waitForFunction(() => window.__dbg.player.avatar?.animated, null, { timeout: 60000 });
  const r = await p.evaluate(() => {
    const d = window.__dbg; d.renderer.setAnimationLoop(null);
    const pl = d.player, V = pl.group.position.constructor;
    const root = pl.avatar.root;
    const feet = ['mixamorigLeftToeBase', 'mixamorigRightToeBase'].map(n => root.getObjectByName(n));
    // sitio llano y despejado: el centro de la plaza
    const c = { move: { x: 0, y: 0 }, yaw: 0, crouch: false, sprint: false, roll: false, jump: false };
    const out = {}; let t = 0, prev = null;
    const phase = (name, frames, set, fps = 60) => {
      set(); const arr = out[name] = [];
      for (let i = 0; i < frames; i++) {
        pl.update(1 / fps, c, t += 1 / fps);
        pl.group.updateMatrixWorld(true);
        const cur = feet.map(f => f.getWorldPosition(new V()));
        if (prev) for (let k = 0; k < 2; k++) { const g1 = d.heightAt(cur[k].x, cur[k].z), g0 = d.heightAt(prev[k].x, prev[k].z);
          if (cur[k].y - g1 < 0.03 && prev[k].y - g0 < 0.03) arr.push(Math.hypot(cur[k].x - prev[k].x, cur[k].z - prev[k].z) * fps); }
        prev = cur;
      }
      out[name + '_pos'] = [pl.group.position.x.toFixed(1), pl.group.position.z.toFixed(1), pl.vel.length().toFixed(2)];
    };
    const s = pl.sim ?? null;
    if (pl.place) pl.place(32, -30); else pl.group.position.set(32, d.heightAt(32, -30), -30);
    phase('orientar', 20, () => { c.move.y = 1; }); phase('quieto', 90, () => { c.move.y = 0; }); delete out.orientar; delete out.orientar_pos;
    phase('arrancar', 30, () => { c.move.y = 1; });
    phase('andar', 120, () => {});
    phase('correr', 120, () => { c.sprint = true; });
    phase('parar', 45, () => { c.move.y = 0; c.sprint = false; });
    phase('volver a andar', 60, () => { c.move.y = 1; });
    phase('parar andando', 45, () => { c.move.y = 0; });
    return out;
  });

  const st = (a) => { const s = [...a].sort((x, y) => x - y); return `${(s[s.length >> 1] ?? 0).toFixed(2)}/${(s[Math.floor(s.length * 0.9)] ?? 0).toFixed(2)} n${s.length}`; };
  console.log(label, Object.entries(r).map(([k, v]) => k.endsWith('_pos') ? `(${v.join(',')})` : `${k} ${st(v)}`).join(' · '));
  await p.close();
}
await b.close();
