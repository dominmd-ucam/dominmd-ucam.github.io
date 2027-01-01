/**
 * Piloto automático: lleva al jugador por una lista de puntos como lo haría una persona con la palanca, paso a paso.
 * Solo se usa para GRABAR el paseo guiado (scripts/grabar-paseo.mjs): lo que se publica es la repetición de su entrada,
 * no el piloto. Así el paseo es una repetición como cualquier otra y sirve también de recorrido fijo para el banco.
 */
import type { PlayerSim } from './player.ts';
import { HZ, type Frame, type LiveInput, frameOf } from './replay.ts';

export interface Leg {
  x: number; z: number;
  /** esprintar hasta este punto */
  run?: boolean;
  /** parada: se emite `id` al acercarse (el rótulo), se espera `hold` s mirando a `look` y se emite '-' al seguir */
  stop?: { id: string; hold: number; look?: [number, number]; pitch?: number; dist?: number };
}

const DT = 1 / HZ;
const PASS = 1.1;      // a esta distancia un punto de paso se da por alcanzado (poco: así no recorta las curvas del camino)
const ARRIVE = 0.45;   // y una parada
const ANNOUNCE = 9;    // el rótulo de una parada sale a esta distancia

/** diferencia de ángulos en (-π, π] */
const ang = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class Autopilot {
  private route: Leg[];
  private i = 0;
  private wait = -1;
  private announced = -1;
  private best = Infinity;
  private stuck = 0;
  private input: LiveInput;
  private frame: Frame = { mx: 0, my: 0, yaw: 0, pitch: 0, dist: 0, bits: 0 };
  private basePitch: number; private baseDist: number;
  onMark: (id: string) => void = () => {};
  /** tramos que se saltó por atasco (la ruta pasa demasiado cerca de algo) */
  readonly skipped: number[] = [];

  constructor(route: Leg[], yaw: number, pitch = 0.32, dist = 8.5) {
    this.route = route; this.basePitch = pitch; this.baseDist = dist;
    this.input = { move: { x: 0, y: 0 }, yaw, pitch, dist, crouch: false, sprint: false, roll: false, jump: false };
  }

  get done() { return this.i >= this.route.length; }
  /** tramo actual (para diagnosticar dónde se atasca) */
  get leg() { return this.i; }

  next(sim: PlayerSim): Frame {
    const c = this.input;
    c.move.x = c.move.y = 0; c.sprint = c.jump = false;
    const leg = this.route[Math.min(this.i, this.route.length - 1)];
    const dx = leg.x - sim.x, dz = leg.z - sim.z, d = Math.hypot(dx, dz);
    let camYaw = c.yaw, pitch = this.basePitch, dist = this.baseDist, turn = 1.6;

    if (this.done) {
      // al final se queda quieto y la cámara sigue detrás
    } else if (this.wait >= 0) {
      this.wait -= DT;
      const s = leg.stop!;
      if (s.look) camYaw = Math.atan2(s.look[0] - sim.x, s.look[1] - sim.z) + Math.PI;
      pitch = s.pitch ?? pitch; dist = s.dist ?? dist; turn = 1.2;
      if (this.wait < 0) { this.onMark('-'); this.advance(); }
    } else {
      if (leg.stop && this.announced !== this.i && d < ANNOUNCE) { this.announced = this.i; this.onMark(leg.stop.id); }
      if (leg.stop && d < ARRIVE) { this.wait = leg.stop.hold; }
      else if (!leg.stop && d < PASS) this.advance();
      else {
        // rumbo al punto; al llegar a una parada frena (palanca a medias) para no pasarse
        const k = leg.stop ? Math.min(1, Math.max(0.3, d / 2.2)) : 1;
        const wx = (dx / d) * k, wz = (dz / d) * k;
        const sy = Math.sin(c.yaw), cy = Math.cos(c.yaw);
        // inversa de la conversión de PlayerSim.step (palanca relativa a la cámara → mundo)
        c.move.x = wx * cy - wz * sy;
        c.move.y = -(wx * sy + wz * cy);
        c.sprint = !!leg.run && d > 4;
        camYaw = Math.atan2(dx, dz) + Math.PI; // cámara detrás, mirando hacia donde va
        if (leg.stop && d < 4 && leg.stop.look) camYaw = Math.atan2(leg.stop.look[0] - sim.x, leg.stop.look[1] - sim.z) + Math.PI;
        // atasco (un tronco en medio): salta y, si no sale, se salta el punto
        if (d < this.best - 0.05) { this.best = d; this.stuck = 0; }
        else if ((this.stuck += DT) > 1.2 && this.stuck < 1.2 + DT * 1.5) c.jump = true;
        if (this.stuck > 5) { this.skipped.push(this.i); this.advance(); }
      }
    }
    c.yaw += ang(camYaw - c.yaw) * (1 - Math.exp(-turn * DT));
    c.pitch += (pitch - c.pitch) * (1 - Math.exp(-1.5 * DT));
    c.dist += (dist - c.dist) * (1 - Math.exp(-1.5 * DT));
    return frameOf(c, this.frame);
  }

  private advance() { this.i++; this.wait = -1; this.best = Infinity; this.stuck = 0; }
}
