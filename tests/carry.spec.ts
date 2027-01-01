import { test, expect } from '@playwright/test';

/**
 * Llevar objetos en brazos: se resuelve el puzle de las piedras rúnicas entero (apartar la caja, tres piedras a sus losas), se
 * coge la llave y se abre el cofre, con los mismos pasos de reglas que el juego. Y en cada objeto se mide que las palmas llegan.
 */
test('piedras rúnicas: las manos llegan al objeto, las losas se encienden y la llave abre el cofre', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => { try {
    localStorage.setItem('portfolio-avatar-v1', 'null');
    localStorage.setItem('portfolio-quests-v1', JSON.stringify({ puzzles: { east: true, west: true } }));
  } catch { /* */ } });
  await page.goto('./?modo=3d&q=low');
  type Prop = { code: number; x: number; y: number; z: number; locked: boolean; object: { visible: boolean } };
  type Act = { label: string; run(): void } | null;
  type Dbg = {
    renderer: { setAnimationLoop(f: null): void }; __frame(t: number): void; heightAt(x: number, z: number): number;
    player: { place(x: number, z: number): void; step(dt: number, c: unknown, t: number): void; render(a: number, dt: number, t: number): void; sim: { heading: number }; avatar: { animated: boolean; grip: { short: number[] } | null } | null };
    carrier: { action(): Act; sim: { phase: string }; weight: number };
    runes: { world: { props: Prop[]; slabs: { x: number; z: number }[] }; placed: number[]; update(t: number, dt: number): void };
    puzzles: { state: Record<string, boolean>; spots: { x: number; z: number }[] };
  };
  await expect.poll(() => page.evaluate(() => document.getElementById('hud')?.hidden === false && !!(window as unknown as { __dbg: Dbg }).__dbg.player.avatar?.animated), { timeout: 200_000, intervals: [2000] }).toBe(true);
  const r = await page.evaluate(() => {
    const d = (window as unknown as { __dbg: Dbg }).__dbg;
    d.renderer.setAnimationLoop(null); // los pasos se dan a mano: no hace falta dibujar
    const c = { move: { x: 0, y: 0 }, yaw: 0, crouch: false, sprint: false, roll: false, jump: false }, log: string[] = [];
    let t = 100, short = 0, worst = '';
    const until = (phase: string) => {
      for (let i = 0; i < 400; i++) {
        d.player.step(1 / 60, c, t += 1 / 60); d.player.render(1, 1 / 60, t); d.runes.update(t, 1 / 60);
        if (d.carrier.weight === 1 && d.carrier.sim.phase !== 'free') { const m = Math.max(...d.player.avatar!.grip!.short); if (m > short) { short = m; worst = `${d.carrier.sim.phase} tras ${log.at(-1)}`; } }
        if (d.carrier.sim.phase === phase) return true;
      }
      return false;
    };
    /** se acerca desde donde haya sitio y pulsa el botón */
    const act = (at: { x: number; z: number }, dist: number, want: RegExp, end: string) => {
      for (let k = 0; k < 12; k++) {
        const a = (k * Math.PI) / 6;
        d.player.place(at.x - Math.sin(a) * dist, at.z - Math.cos(a) * dist); d.player.sim.heading = a;
        const x = d.carrier.action();
        if (!x || !want.test(x.label)) continue;
        const label = x.label;
        x.run();
        if (d.carrier.sim.phase !== 'free' && d.carrier.sim.phase !== 'carry' && until(end)) { log.push(label); return; }
      }
      log.push(`no: ${want}`);
    };
    const w = d.runes.world, s = w.slabs, prop = (code: number) => w.props.find((p) => p.code === code)!;
    act(prop(1), 0.9, /caja/, 'carry');
    act({ x: s[2].x * 1.07, z: s[2].z * 1.07 }, 0.6, /^Dejar la caja$/, 'free'); // en el suelo, lejos de las losas
    for (let i = 0; i < 3; i++) {
      act(prop(3 + i), 0.9, /piedra/, 'carry');
      act(s[i], 1, /en la losa/, 'free');
    }
    const placed = d.runes.placed, stones = d.puzzles.state.stones;
    for (let i = 0; i < 90; i++) d.runes.update(t += 1 / 60, 1 / 60);
    act(prop(2), 0.9, /llave/, 'carry');
    act(d.puzzles.spots.at(-1)!, 1.7, /Abrir el cofre/, 'free');
    for (let i = 0; i < 120; i++) d.runes.update(t += 1 / 60, 1 / 60);
    d.__frame(performance.now() + 50);
    return { log, placed, stones, chest: d.puzzles.state.chest, key: prop(2).object.visible, short, worst, saved: JSON.parse(localStorage.getItem('portfolio-quests-v1')!).puzzles };
  });
  expect(r.log).toEqual(['Coger la caja', 'Dejar la caja', 'Coger la piedra del sol', 'Dejar la piedra del sol en la losa del sol', 'Coger la piedra de la luna', 'Dejar la piedra de la luna en la losa de la luna',
    'Coger la piedra de la ola', 'Dejar la piedra de la ola en la losa de la ola', 'Coger la llave del cofre', 'Abrir el cofre con la llave']);
  expect(r.placed).toEqual([0, 1, 2]);
  expect(r.stones).toBe(true);
  expect(r.chest).toBe(true);
  expect(r.key).toBe(false);
  expect(r.saved).toEqual({ east: true, west: true, stones: true, chest: true });
  expect(r.short, r.worst).toBeLessThan(3); // cm que le faltan al brazo en el peor momento
  expect(errors).toEqual([]);
});
