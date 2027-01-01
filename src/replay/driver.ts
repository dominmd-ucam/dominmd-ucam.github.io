/**
 * Quién lleva al jugador en cada paso de reglas: la persona (y se graba), una repetición o el piloto automático.
 * game.ts llama a `step` desde el paso fijo en lugar de pasar la entrada directamente al jugador.
 */
import type { Player } from '../player';
import type { Input } from '../input';
import { Recorder, Replayer, frameOf, controlsOf, cameraOf, type Recording } from '../sim/replay';
import type { Autopilot } from '../sim/autopilot';
import type { SimControls } from '../sim/player';

/** segundos que se guardan siempre, por si hay que repetir un error que acaba de pasar */
export const KEEP_SECONDS = 60;

export class Driver {
  /** los últimos KEEP_SECONDS de partida (o la grabación del piloto, entera) */
  readonly recorder = new Recorder(KEEP_SECONDS * 60);
  replay: Replayer | null = null;
  /** la última grabación completa del piloto */
  take: Recording | null = null;
  pilot: Autopilot | null = null;
  /** al terminar la repetición o el piloto */
  onEnd: (() => void) | null = null;
  /** rótulo del paso (paseo guiado) */
  onMark: ((id: string) => void) | null = null;
  private ctl: SimControls = { move: { x: 0, y: 0 }, yaw: 0, crouch: false, sprint: false, roll: false, jump: false };
  private player: Player; private input: Input;

  constructor(player: Player, input: Input) {
    this.player = player; this.input = input;
    player.onJumped = () => { if (!this.replay) this.recorder.cut(); };
  }

  /** ¿lleva alguien que no es la persona? */
  get auto() { return !!(this.replay || this.pilot); }

  /** Empieza una repetición (el estado de partida se copia en el primer paso). */
  play(rec: Recording, correct: boolean): Replayer {
    this.pilot = null;
    this.replay = new Replayer(rec, correct);
    return this.replay;
  }

  /** Lleva al jugador con el piloto y lo graba entero (para publicar el paseo). */
  fly(pilot: Autopilot) {
    this.replay = null;
    this.pilot = pilot;
    this.recorder.reset(Infinity);
    pilot.onMark = (id) => { this.recorder.mark(id); this.onMark?.(id); };
  }

  /** Devuelve el mando a la persona (la grabación continua vuelve a los últimos KEEP_SECONDS). */
  stop() {
    if (!this.auto) return;
    if (this.pilot) { this.take = this.recorder.export({ fecha: new Date().toISOString(), atascos: this.pilot.skipped.join(' ') }); this.recorder.reset(KEEP_SECONDS * 60); }
    this.replay = null; this.pilot = null;
    this.recorder.cut();
  }

  /** Un paso de reglas. `t`: reloj de las olas. */
  step(h: number, t: number): void {
    const { player, input } = this;
    if (this.replay) {
      const r = this.replay;
      const n = r.next(player.sim, () => player.jumped());
      if (!n) { this.end(); return this.step(h, t); }
      for (const id of r.play.marks(r.i - 1)) this.onMark?.(id);
      const cam = cameraOf(n.frame);
      input.yaw = cam.yaw; input.pitch = cam.pitch; input.dist = cam.dist;
      player.step(h, n.controls, t);
      return;
    }
    let f;
    if (this.pilot) {
      if (this.pilot.done) { this.end(); return this.step(h, t); }
      f = this.pilot.next(player.sim);
      const cam = cameraOf(f);
      input.yaw = cam.yaw; input.pitch = cam.pitch; input.dist = cam.dist;
    } else f = frameOf(input);
    this.recorder.push(f, player.sim);
    player.step(h, controlsOf(f, this.ctl), t);
    if (!this.pilot) input.jump = input.roll = false; // las pulsaciones se gastan en el primer paso, como antes
  }

  private end() {
    const cb = this.onEnd;
    this.stop();
    cb?.();
  }
}
