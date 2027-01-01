/**
 * Repeticiones: en cada paso de reglas (60 por segundo) se guarda la entrada que recibió el jugador, en enteros.
 *
 * Como las reglas (src/sim/player.ts) avanzan a paso fijo y solo dependen de esa entrada y del mundo, volver a darles los
 * mismos números desde el mismo estado repite la partida paso a paso, a cualquier fps. Sirve para tres cosas:
 *  · repetir un error: el juego guarda siempre los últimos 60 s y se pueden descargar (F8) y volver a cargar (F9);
 *  · medir el rendimiento siempre en el mismo recorrido (npm run bench -- --paseo);
 *  · el paseo guiado, que es una repetición grabada de antemano (public/replays/paseo.json).
 *
 * Sin three.js ni DOM: se prueba en Node (test-unit/replay.test.ts).
 */
import type { PlayerSim, SimControls } from './player.ts';

export const HZ = 60;
/** cada cuántos pasos se guarda el estado completo (para comprobar que la repetición no se desvía y para empezar a mitad) */
export const KEY_EVERY = HZ;

const CROUCH = 1, SPRINT = 2, ROLL = 4, JUMP = 8;
/** escalas de los enteros: palanca en milésimas, ángulos de cámara en diezmilésimas de radián, distancia en centímetros */
const MOVE_K = 1000, ANGLE_K = 10000, DIST_K = 100;

/** Entrada de un paso, en enteros: así se guarda sin perder nada y la partida y su repetición ven exactamente los mismos números. */
export interface Frame { mx: number; my: number; yaw: number; pitch: number; dist: number; bits: number }
const COLS = ['mx', 'my', 'yaw', 'pitch', 'dist', 'bits'] as const;

/** Lo que se graba de la entrada: los controles de las reglas y la cámara (que no cambia las reglas, pero sí lo que se ve). */
export interface LiveInput { move: { x: number; y: number }; yaw: number; pitch: number; dist: number; crouch: boolean; sprint: boolean; roll: boolean; jump: boolean }

export function frameOf(c: LiveInput, out: Frame = { mx: 0, my: 0, yaw: 0, pitch: 0, dist: 0, bits: 0 }): Frame {
  out.mx = Math.round(c.move.x * MOVE_K); out.my = Math.round(c.move.y * MOVE_K);
  out.yaw = Math.round(c.yaw * ANGLE_K); out.pitch = Math.round(c.pitch * ANGLE_K); out.dist = Math.round(c.dist * DIST_K);
  out.bits = (c.crouch ? CROUCH : 0) | (c.sprint ? SPRINT : 0) | (c.roll ? ROLL : 0) | (c.jump ? JUMP : 0);
  return out;
}

/** Controles para las reglas a partir de un paso grabado. */
export function controlsOf(f: Frame, out: SimControls): SimControls {
  out.move.x = f.mx / MOVE_K; out.move.y = f.my / MOVE_K; out.yaw = f.yaw / ANGLE_K;
  out.crouch = !!(f.bits & CROUCH); out.sprint = !!(f.bits & SPRINT); out.roll = !!(f.bits & ROLL); out.jump = !!(f.bits & JUMP);
  return out;
}
export const cameraOf = (f: Frame) => ({ yaw: f.yaw / ANGLE_K, pitch: f.pitch / ANGLE_K, dist: f.dist / DIST_K });

/** Estado guardado en el paso `step` (antes de aplicarle su entrada). `cut`: la partida saltó aquí (inicio o teletransporte): la repetición lo copia tal cual. */
export interface Key { step: number; state: number[]; cut?: boolean }

export interface Recording {
  v: 1;
  hz: number;
  steps: number;
  /** de dónde sale: nivel de gráficos, fecha, versión… (informativo) */
  meta: Record<string, string | number | boolean>;
  /** una columna por campo de Frame, en diferencias y con repeticiones comprimidas (ver `pack`) */
  cols: Record<(typeof COLS)[number], string>;
  keys: Key[];
  /** avisos en pasos concretos (los rótulos del paseo guiado) */
  marks: [number, string][];
}

/** Enteros → texto: diferencias con el anterior y «valor*veces» cuando se repiten (quieto o andando recto son casi todo ceros). */
export function pack(values: ArrayLike<number>): string {
  const out: string[] = [];
  let prev = 0;
  for (let i = 0; i < values.length;) {
    const d = values[i] - prev;
    let n = 1;
    while (i + n < values.length && values[i + n] - values[i + n - 1] === d) n++;
    out.push(n > 1 ? `${d}*${n}` : `${d}`);
    prev = values[i + n - 1];
    i += n;
  }
  return out.join(',');
}
export function unpack(s: string, length: number): Int32Array {
  const out = new Int32Array(length);
  let i = 0, v = 0;
  if (s) for (const tok of s.split(',')) {
    const star = tok.indexOf('*');
    const d = Number(star < 0 ? tok : tok.slice(0, star)), n = star < 0 ? 1 : Number(tok.slice(star + 1));
    for (let k = 0; k < n && i < length; k++) { v += d; out[i++] = v; }
  }
  if (i !== length) throw new Error(`repetición dañada: ${i} de ${length} pasos`);
  return out;
}

/** redondea un estado a lo que basta para comprobar el desvío (los de corte se guardan exactos) */
const trim = (s: number[]) => s.map((v) => Math.round(v * 1e5) / 1e5);

/**
 * Graba paso a paso. Con `maxSteps` guarda solo los últimos (el juego lleva siempre 60 s, para poder guardar un error
 * justo después de verlo). Llamar a `push` ANTES de cada paso, con el estado de antes.
 */
export class Recorder {
  private frames: Frame[] = [];
  private keys: Key[] = [];
  private marks: [number, string][] = [];
  /** paso absoluto del primer fotograma guardado */
  private first = 0;
  private next = 0;
  private cutNext = true;
  private maxSteps: number;
  constructor(maxSteps = Infinity) { this.maxSteps = maxSteps; }

  get length() { return this.frames.length; }

  /** Empieza de cero (el siguiente paso guarda el estado exacto). */
  reset(maxSteps = this.maxSteps) {
    this.frames = []; this.keys = []; this.marks = []; this.first = this.next = 0; this.cutNext = true; this.maxSteps = maxSteps;
  }

  /** La partida ha saltado (teletransporte, otro personaje…): el siguiente paso guarda el estado exacto. */
  cut() { this.cutNext = true; }

  mark(id: string) { this.marks.push([this.next, id]); }

  push(f: Frame, sim: PlayerSim) {
    const step = this.next++;
    if (this.cutNext) { this.keys.push({ step, state: sim.snapshot(), cut: true }); this.cutNext = false; }
    else if ((step - this.first) % KEY_EVERY === 0) this.keys.push({ step, state: sim.snapshot() }); // exactos: cualquiera puede acabar siendo el primero
    this.frames.push({ ...f });
    // ventana de los últimos `maxSteps`: se tira de segundo en segundo para que siempre empiece en un estado guardado
    if (this.frames.length > this.maxSteps + KEY_EVERY) {
      const from = this.keys.find((k) => k.step > this.first && k.step >= this.next - this.maxSteps);
      if (from) {
        this.frames.splice(0, from.step - this.first);
        this.first = from.step;
        this.keys = this.keys.filter((k) => k.step >= from.step);
        this.marks = this.marks.filter(([s]) => s >= from.step);
      }
    }
  }

  /** La grabación, con los pasos contados desde 0. */
  export(meta: Recording['meta'] = {}): Recording {
    const n = this.frames.length, first = this.first;
    const cols = {} as Recording['cols'];
    for (const c of COLS) cols[c] = pack(this.frames.map((f) => f[c]));
    // el primero y los cortes, exactos (se copian tal cual); el resto solo sirve para comprobar el desvío
    const keys = this.keys.map((k, i) => (k.cut || i === 0 ? { step: k.step - first, state: k.state, cut: true } : { step: k.step - first, state: trim(k.state) }));
    return { v: 1, hz: HZ, steps: n, meta, cols, keys, marks: this.marks.map(([s, id]) => [s - first, id]) };
  }
}

/** Reproduce una grabación: `frame(i)` da la entrada del paso i; `key(i)`, el estado guardado en ese paso, si lo hay. */
export class Playback {
  readonly rec: Recording;
  readonly steps: number;
  private data: Record<(typeof COLS)[number], Int32Array>;
  private keyAt = new Map<number, Key>();
  private markAt = new Map<number, string[]>();
  private out: Frame = { mx: 0, my: 0, yaw: 0, pitch: 0, dist: 0, bits: 0 };

  constructor(rec: Recording) {
    if (rec.v !== 1 || rec.hz !== HZ) throw new Error(`repetición no compatible (v${rec.v}, ${rec.hz} Hz)`);
    if (!rec.keys[0]?.cut || rec.keys[0].step !== 0) throw new Error('la repetición no empieza en un estado guardado');
    this.rec = rec; this.steps = rec.steps;
    this.data = {} as typeof this.data;
    for (const c of COLS) this.data[c] = unpack(rec.cols[c], rec.steps);
    for (const k of rec.keys) this.keyAt.set(k.step, k);
    for (const [s, id] of rec.marks) this.markAt.set(s, [...(this.markAt.get(s) ?? []), id]);
  }

  frame(i: number): Frame {
    const o = this.out, d = this.data;
    o.mx = d.mx[i]; o.my = d.my[i]; o.yaw = d.yaw[i]; o.pitch = d.pitch[i]; o.dist = d.dist[i]; o.bits = d.bits[i];
    return o;
  }
  key(i: number): Key | undefined { return this.keyAt.get(i); }
  marks(i: number): readonly string[] { return this.markAt.get(i) ?? NONE; }
  /** último rótulo puesto antes del paso i (para empezar el paseo a mitad) */
  markBefore(i: number): string | null {
    let best: [number, string] | null = null;
    for (const m of this.rec.marks) if (m[0] <= i && (!best || m[0] >= best[0])) best = m;
    return best?.[1] ?? null;
  }
}
const NONE: readonly string[] = [];

/**
 * Lleva una repetición sobre unas reglas: restaura los estados de corte, da la entrada de cada paso y mide cuánto se aparta
 * de lo grabado. Con `correct` (el paseo guiado) empuja al jugador hacia la posición grabada si algo del mundo ha cambiado
 * (un árbol nuevo, otro nivel de gráficos con más vegetación) en vez de dejar que se pierda; sin él (errores, banco) solo lo cuenta.
 */
export class Replayer {
  readonly play: Playback;
  i = 0;
  correct: boolean;
  /** mayor desvío (m) y primer paso en que pasó de 1 cm */
  maxDrift = 0;
  firstDrift = -1;
  private ctl: SimControls = { move: { x: 0, y: 0 }, yaw: 0, crouch: false, sprint: false, roll: false, jump: false };
  constructor(rec: Recording | Playback, correct = false) {
    this.play = rec instanceof Playback ? rec : new Playback(rec);
    this.correct = correct;
  }
  get done() { return this.i >= this.play.steps; }
  get progress() { return this.i / this.play.steps; }

  /**
   * Prepara el paso siguiente: devuelve sus controles y su entrada (para la cámara) o null si ha terminado.
   * `jumped` se llama si hay que copiar el estado guardado (inicio o corte): la vista no debe interpolar desde donde estaba.
   */
  next(sim: PlayerSim, jumped?: () => void): { controls: SimControls; frame: Frame } | null {
    if (this.done) return null;
    const k = this.play.key(this.i);
    if (k) {
      if (k.cut) { sim.restore(k.state); jumped?.(); }
      else {
        const dx = sim.x - k.state[0], dz = sim.z - k.state[2];
        const drift = Math.hypot(dx, dz) < 1e-4 ? 0 : Math.hypot(dx, dz); // por debajo es el redondeo con el que se guardan
        if (drift > this.maxDrift) this.maxDrift = drift;
        if (drift > 0.01 && this.firstDrift < 0) this.firstDrift = this.i;
        if (this.correct && drift > 0.02) {
          // lejos (atascado detrás de algo nuevo): se copia el estado; cerca, se corrige la mitad cada segundo y no se nota
          if (drift > 2.5) { sim.restore(k.state); jumped?.(); }
          else { sim.x -= dx * 0.5; sim.z -= dz * 0.5; }
        }
      }
    }
    const frame = this.play.frame(this.i++);
    return { controls: controlsOf(frame, this.ctl), frame };
  }
}
