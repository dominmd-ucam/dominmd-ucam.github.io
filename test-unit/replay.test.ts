// Repeticiones (src/sim/replay.ts) y piloto del paseo guiado (src/sim/autopilot.ts), sin navegador: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlayerSim, type SimWorld } from '../src/sim/player.ts';
import { FixedStep } from '../src/sim/fixedStep.ts';
import { Recorder, Replayer, pack, unpack, frameOf, controlsOf, type LiveInput, type Recording } from '../src/sim/replay.ts';
import { Autopilot, type Leg } from '../src/sim/autopilot.ts';

/** isla de mentira con colinas suaves y algunos troncos */
const hilly = (extra: SimWorld['obstacles'] = []): SimWorld => ({
  height: (x, z) => Math.sin(x * 0.2) * 0.8 + Math.cos(z * 0.15) * 0.6,
  onDock: () => false, dockY: 0.5, caveFloor: () => NaN, caveDepth: () => 0, caveNotch: 0, wave: () => 0,
  obstacles: [{ x: 6, z: 4, r: 0.8 }, { x: -3, z: 9, r: 1.2 }, { x: 10, z: 14, r: 0.6 }, ...extra],
});

/** «jugador» pseudoaleatorio pero fijo: gira, corre, salta, se agacha y hace volteretas */
function player(seed: number) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const c: LiveInput = { move: { x: 0, y: 1 }, yaw: 0.6, pitch: 0.4, dist: 8.5, crouch: false, sprint: false, roll: false, jump: false };
  return (frame: number) => {
    if (frame % 20 === 0) { const a = rnd() * Math.PI * 2; c.move.x = Math.sin(a); c.move.y = Math.cos(a); }
    c.yaw += (rnd() - 0.5) * 0.05;
    c.sprint = frame % 300 < 150;
    if (rnd() < 0.02) c.jump = true;
    if (rnd() < 0.004) c.roll = true;
    if (frame % 500 === 490) c.crouch = !c.crouch;
    return c;
  };
}

/** partida grabada a `fps` como en el juego: la entrada se lee por fotograma y cada paso de reglas se graba */
function playAndRecord(fps: number, seconds: number, rec: Recorder, world = hilly()) {
  const sim = new PlayerSim(world, [0, 0]);
  const loop = new FixedStep(60), who = player(7);
  const ctl = controlsOf(frameOf(who(0)), { move: { x: 0, y: 0 }, yaw: 0, crouch: false, sprint: false, roll: false, jump: false });
  for (let f = 0; f < Math.round(seconds * fps); f++) {
    const live = who(f);
    loop.advance(1 / fps, (dt, t) => {
      const fr = frameOf(live);
      rec.push(fr, sim);
      sim.step(dt, controlsOf(fr, ctl), t);
      live.jump = live.roll = false; // las pulsaciones se gastan en el primer paso, como en el juego
    });
  }
  return sim;
}

/** repite una grabación sobre unas reglas nuevas, con otro ritmo de fotogramas */
function replay(rec: Recording, fps: number, world = hilly(), correct = false) {
  const sim = new PlayerSim(world, [50, 50]); // empieza en otra parte: el estado de partida lo pone la repetición
  const r = new Replayer(rec, correct), loop = new FixedStep(60);
  while (!r.done) loop.advance(1 / fps, (dt, t) => { const n = r.next(sim); if (n) sim.step(dt, n.controls, t); });
  return { sim, r };
}

test('pack y unpack devuelven los mismos enteros', () => {
  const v = [0, 0, 0, 5, 10, 15, 20, 20, -3, 7, 7, 7, 7, 1_000_000, -42];
  assert.deepEqual([...unpack(pack(v), v.length)], v);
  assert.equal(pack([0, 0, 0, 0]), '0*4');
  assert.throws(() => unpack('1,2', 5));
});

test('una partida repetida da exactamente los mismos pasos, aunque se grabe a 30 fps y se repita a 144', () => {
  const rec = new Recorder();
  const original = playAndRecord(30, 25, rec);
  const recording = JSON.parse(JSON.stringify(rec.export({ prueba: true }))) as Recording; // como si se guardara en un archivo
  for (const fps of [30, 60, 144]) {
    const { sim, r } = replay(recording, fps);
    assert.deepEqual(sim.snapshot(), original.snapshot(), `a ${fps} fps acaba en otro sitio`);
    assert.equal(r.maxDrift, 0);
  }
  assert.ok(Math.hypot(original.x, original.z) > 10, 'el jugador de prueba debería haberse movido');
});

test('los últimos 10 s: la ventana empieza en un estado exacto y se repite igual', () => {
  const rec = new Recorder(600);
  const original = playAndRecord(60, 40, rec);
  const recording = rec.export();
  assert.ok(recording.steps >= 600 && recording.steps <= 660, `${recording.steps} pasos`);
  assert.equal(recording.keys[0].step, 0);
  assert.ok(recording.keys[0].cut);
  const { sim } = replay(recording, 60);
  assert.deepEqual(sim.snapshot(), original.snapshot());
});

test('si el mundo cambia, la repetición dice dónde se aparta; el paseo se corrige solo', () => {
  const rec = new Recorder();
  const original = playAndRecord(60, 25, rec);
  const recording = rec.export();
  const changed = () => hilly([{ x: original.x * 0.5, z: original.z * 0.5, r: 2 }, { x: 3, z: 3, r: 1.5 }]);
  const strict = replay(recording, 60, changed());
  const fixed = replay(recording, 60, changed(), true);
  // sin corregir no tiene por qué acabar lejos (puede rodear el obstáculo), pero sí debe avisar del desvío
  assert.ok(strict.r.firstDrift >= 0 && strict.r.maxDrift > 0.01, `desvío ${strict.r.maxDrift}`);
  const end = Math.hypot(fixed.sim.x - original.x, fixed.sim.z - original.z);
  assert.ok(end < 0.6, `corrigiendo acaba a ${end.toFixed(2)} m`);
});

test('el piloto recorre la ruta, sortea un tronco y marca las paradas en orden', () => {
  const route: Leg[] = [
    { x: 0, z: 12, run: true },
    { x: 12, z: 12, stop: { id: 'a', hold: 1, look: [20, 20] } },
    { x: 12, z: -6 },
    { x: -8, z: -6, stop: { id: 'b', hold: 0.5 } },
  ];
  const world = hilly([{ x: 0, z: 6, r: 0.7 }]);
  const sim = new PlayerSim(world, [0, 0]);
  const rec = new Recorder(), pilot = new Autopilot(route, Math.PI);
  pilot.onMark = (id) => rec.mark(id);
  const loop = new FixedStep(60);
  const ctl = { move: { x: 0, y: 0 }, yaw: 0, crouch: false, sprint: false, roll: false, jump: false };
  for (let f = 0; f < 60 * 40 && !pilot.done; f++) loop.advance(1 / 60, (dt, t) => {
    const fr = pilot.next(sim);
    rec.push(fr, sim);
    sim.step(dt, controlsOf(fr, ctl), t);
  });
  assert.ok(pilot.done, `se quedó en el tramo ${pilot.leg}, en (${sim.x.toFixed(1)}, ${sim.z.toFixed(1)})`);
  assert.ok(Math.hypot(sim.x + 8, sim.z + 6) < 0.8, `acaba en (${sim.x.toFixed(2)}, ${sim.z.toFixed(2)})`);
  const recording = rec.export();
  assert.deepEqual(recording.marks.map((m) => m[1]), ['a', '-', 'b', '-']);
  // y su grabación se repite igual
  assert.deepEqual(replay(recording, 50, world).sim.snapshot(), sim.snapshot());
});
