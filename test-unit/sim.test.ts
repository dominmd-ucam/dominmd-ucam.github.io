// Pruebas rápidas de las reglas del jugador (src/sim), sin navegador: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlayerSim, type SimWorld, type SimControls } from '../src/sim/player.ts';
import { FixedStep } from '../src/sim/fixedStep.ts';
import { CarrySim, slabsSolved } from '../src/sim/carry.ts';
import { slide } from '../src/collide.ts';

/** isla llana de mentira, sin cueva ni muelle, con obstáculos opcionales */
const flat = (obstacles: SimWorld['obstacles'] = []): SimWorld => ({
  height: () => 0, onDock: () => false, dockY: 0.5, caveFloor: () => NaN, caveDepth: () => 0, caveNotch: 0,
  wave: () => 0, obstacles,
});
const controls = (o: Partial<SimControls> = {}): SimControls => ({ move: { x: 0, y: 0 }, yaw: 0, crouch: false, sprint: false, roll: false, jump: false, ...o });
const RATES = [30, 60, 120, 144];

/** Corre `seconds` a `fps` como el juego: el reloj de pantalla alimenta el paso fijo. `each` se llama en cada fotograma. */
function run(fps: number, seconds: number, sim: PlayerSim, c: SimControls, each?: (frame: number, time: number) => void) {
  const loop = new FixedStep(60);
  const frames = Math.round(seconds * fps);
  for (let f = 0; f < frames; f++) {
    each?.(f, f / fps);
    loop.advance(1 / fps, (dt, t) => sim.step(dt, c, t));
  }
  return loop;
}

test('el salto sube lo mismo y dura lo mismo a 30, 60, 120 y 144 fps', () => {
  const out = RATES.map((fps) => {
    const sim = new PlayerSim(flat(), [0, 0]);
    const c = controls({ jump: true });
    let apex = 0, landedAt = -1;
    sim.onLand = () => { if (landedAt < 0) landedAt = sim.y; };
    let airFrames = 0;
    run(fps, 1.2, sim, c, () => { apex = Math.max(apex, sim.y); if (sim.airborne) airFrames++; });
    return { fps, apex, air: airFrames / fps };
  });
  for (const o of out) {
    assert.ok(Math.abs(o.apex - out[1].apex) < 0.02, `altura a ${o.fps} fps: ${o.apex.toFixed(3)} frente a ${out[1].apex.toFixed(3)}`);
    assert.ok(Math.abs(o.air - out[1].air) < 1 / 30 + 1e-9, `tiempo en el aire a ${o.fps} fps: ${o.air.toFixed(3)} s`);
  }
  // con la integración por media de velocidades, el pico es el teórico v²/2g (≈1,18 m)
  assert.ok(Math.abs(out[1].apex - (7.2 * 7.2) / (2 * 22)) < 0.03, `pico ${out[1].apex}`);
});

test('andar y esprintar recorren lo mismo a cualquier fps', () => {
  for (const sprint of [false, true]) {
    const d = RATES.map((fps) => {
      const sim = new PlayerSim(flat(), [0, 0]);
      run(fps, 2, sim, controls({ move: { x: 0, y: -1 }, sprint }));
      return Math.hypot(sim.x, sim.z);
    });
    for (const x of d) assert.ok(Math.abs(x - d[1]) < 0.1, `distancias ${d.map((v) => v.toFixed(2)).join(' / ')}`);
  }
});

test('una pulsación de salto no se pierde aunque en ese fotograma no toque paso', () => {
  const sim = new PlayerSim(flat(), [0, 0]);
  const loop = new FixedStep(60);
  const c = controls();
  loop.advance(0.004, (dt, t) => sim.step(dt, c, t)); // a 240 fps: menos de un paso
  c.jump = true;
  const alpha = loop.advance(0.004, (dt, t) => sim.step(dt, c, t));
  assert.equal(sim.airborne, false);
  assert.equal(c.jump, true, 'la pulsación sigue guardada');
  assert.ok(alpha >= 0 && alpha < 1);
  for (let i = 0; i < 4; i++) loop.advance(0.004, (dt, t) => sim.step(dt, c, t));
  assert.equal(sim.airborne, true);
  assert.equal(c.jump, false, 'la consumió el paso');
});

test('el búfer de salto: pulsar justo antes de aterrizar vuelve a saltar', () => {
  const sim = new PlayerSim(flat(), [0, 0]);
  const c = controls({ jump: true });
  let jumps = 0;
  sim.onJump = () => jumps++;
  let pressed = false;
  run(60, 2, sim, c, () => {
    if (!pressed && sim.airborne && sim.vy < 0 && sim.y < 0.2) { c.jump = true; pressed = true; }
  });
  assert.equal(jumps, 2);
});

test('un obstáculo para al jugador', () => {
  const sim = new PlayerSim(flat([{ x: 0, z: 3, r: 1 }]), [0, 0]);
  run(60, 3, sim, controls({ move: { x: 0, y: -1 } })); // hacia +Z con la cámara en yaw 0
  assert.ok(sim.z < 3 - 1 - 0.3, `z final ${sim.z}`);
});

test('el paso fijo tira el retraso en vez de acumularlo tras un tirón largo', () => {
  const loop = new FixedStep(60, 8);
  let n = 0;
  const alpha = loop.advance(1, () => n++);
  assert.equal(n, 8);
  assert.ok(alpha < 1);
  n = 0;
  loop.advance(1 / 60, () => n++);
  assert.equal(n, 1);
});

test('coger y dejar dura lo mismo a cualquier fps y las manos no sueltan el objeto hasta que está apoyado', () => {
  const at = RATES.map((fps) => {
    const c = new CarrySim(), loop = new FixedStep(60), log: string[] = [];
    let time = 0, lifted = 0, rested = 0;
    c.onPhase = (p) => { log.push(p); if (p === 'lift') lifted = time; if (p === 'release') rested = time; };
    c.pick();
    for (let f = 0; f < 4 * fps; f++) {
      if (f === 2 * fps) assert.ok(c.drop());
      loop.advance(1 / fps, (dt) => {
        time += dt; c.step(dt, true);
        if (['lift', 'carry', 'lower'].includes(c.phase)) assert.equal(c.sample(1).weight, 1);
      });
    }
    assert.deepEqual(log, ['walk', 'reach', 'lift', 'carry', 'walk', 'lower', 'release', 'free']);
    return [lifted, rested];
  });
  for (const [a, b] of at) { assert.ok(Math.abs(a - at[1][0]) < 0.04); assert.ok(Math.abs(b - at[1][1]) < 0.04); }
});

test('si algo impide llegar al objeto, se deja de intentar; al dejarlo, sigue en brazos', () => {
  const c = new CarrySim();
  c.pick(); for (let i = 0; i < 120; i++) c.step(1 / 60, false);
  assert.equal(c.phase, 'free');
  c.pick(); for (let i = 0; i < 90; i++) c.step(1 / 60, true);
  c.drop(); for (let i = 0; i < 120; i++) c.step(1 / 60, false);
  assert.equal(c.phase, 'carry');
});

test('cargado no se corre, salta ni rueda; y el jugador va solo hasta el sitio que se le pide', () => {
  const sim = new PlayerSim(flat(), [0, 0]), c = controls({ move: { x: 0, y: -1 }, sprint: true });
  sim.loaded = true;
  let high = 0;
  run(60, 1, sim, c, () => { c.jump = c.roll = true; high = Math.max(high, sim.y); });
  assert.ok(sim.horizontalSpeed < 3 && high < 0.01 && !sim.rolling, `v ${sim.horizontalSpeed} y ${high}`);
  sim.stand = { x: sim.x + 0.6, z: sim.z, heading: 1 };
  run(60, 1, sim, c);
  assert.ok(sim.arrived, `${sim.x} ${sim.z} ${sim.heading}`);
});

test('lo que está en lo alto de la meseta no estorba dentro de la cueva', () => {
  const o = [{ x: 0, z: 1, r: 0.5, top: true }];
  assert.ok(slide(0, 0, 0, 5, 0.1, o, 0.35).z < 0.2);
  assert.equal(slide(0, 0, 0, 5, 0.1, o, 0.35, true).z, 0.5);
});

test('las piedras solo valen cada una en su losa', () => {
  assert.ok(slabsSolved([0, 1, 2]));
  assert.ok(!slabsSolved([1, 0, 2]));
  assert.ok(!slabsSolved([0, 1, -1]));
});
