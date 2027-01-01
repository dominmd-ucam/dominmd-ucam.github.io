/**
 * Reglas de movimiento del jugador, sin three.js ni DOM: solo números.
 *
 * El juego lo avanza a paso fijo (ver `FixedStep`), así el salto, la gravedad y los choques dan lo mismo a 30, 60 o 144 fps,
 * y se puede probar en Node sin navegador (test-unit/). La vista (src/player.ts) solo lee el estado y lo dibuja interpolado.
 */
import { isClear, slide, type Obstacle } from '../collide.ts'; // con extensión: Node lo carga tal cual en las pruebas

/** Lo que las reglas necesitan saber del mundo: el juego le pasa las funciones del terreno; las pruebas, un mundo de mentira. */
export interface SimWorld {
  height(x: number, z: number): number;
  onDock(x: number, z: number): boolean;
  dockY: number;
  /** suelo de la cueva en (x, z), o NaN si ahí no hay cueva (con `margin` se exige estar a esa distancia de las paredes) */
  caveFloor(x: number, z: number, margin?: number): number;
  /** coordenada a lo largo de la cueva (la que se compara con `caveNotch`) */
  caveDepth(x: number, z: number): number;
  caveNotch: number;
  wave(x: number, z: number, t: number): number;
  obstacles: readonly Obstacle[];
}

/** Entrada que leen las reglas. `jump` y `roll` son pulsaciones: se ponen a false cuando un paso las consume. */
export interface SimControls {
  move: { x: number; y: number };
  yaw: number;
  crouch: boolean;
  sprint: boolean;
  roll: boolean;
  jump: boolean;
}

const MAX_DEPTH = -3.4;  // límite de profundidad a nado
const SWIM_FROM = -0.55; // por debajo de esto, nada en vez de andar
const LIMIT = 125;       // borde del mundo
const SPRINT = 1.45;     // multiplicador de velocidad al esprintar
const CROUCH = 0.38;     // y al ir agachado
const JUMP_V = 7.2, GRAVITY = 22; // salto de ~1,2 m
const ROLL_T = 0.75, ROLL_V = 9;   // voltereta: duración y velocidad
const JUMP_BUFFER = 0.12; // si pulsas saltar un poco antes de tocar el suelo, el salto se guarda y sale al aterrizar
const COYOTE = 0.1;       // tras caminar por un borde aún puedes saltar durante este tiempo
const LOADED = 0.5;        // y al llevar algo en brazos
const LEDGE = 0.7;        // desnivel (m) a partir del cual se deja de pegar al suelo y se cae
const BODY_R = 0.35;      // radio del jugador contra los obstáculos

export class PlayerSim {
  x: number; y: number; z: number;
  /** velocidad horizontal (m/s) y vertical */
  vx = 0; vz = 0; vy = 0;
  /** hacia dónde mira (rad, 0 = +Z) */
  heading = 0;
  airborne = false;
  swimming = false;
  /** dentro de la cueva (bajo la meseta del suroeste) */
  inCave = false;
  /** sobre el muelle o dentro de la cueva: el suelo es llano */
  flat = false;
  crouch = false;
  sprint = false;
  /** aplastamiento al aterrizar (0–1) y estiramiento al saltar (negativo): se relaja solo */
  squash = 0;
  /** giro (rad/s) y aceleración (m/s²) del último paso, para inclinar el cuerpo */
  turn = 0; accel = 0;
  /** lleva algo en brazos: anda despacio y no corre, salta, rueda ni se agacha */
  loaded = false;
  /** sitio y orientación que debe tomar para coger o dejar algo: mientras no es null, va solo hasta ahí y espera */
  stand: { x: number; z: number; heading: number } | null = null;
  /** altura a la que flota nadando (el avatar animado va tumbado y flota más arriba) */
  swimY = -0.85;
  private rollT = 0;
  private jumpBuf = 0;
  private coyote = 0;

  onJump: ((x: number, y: number, z: number) => void) | null = null;
  onLand: ((x: number, y: number, z: number, power: number) => void) | null = null;
  onRoll: (() => void) | null = null;

  private world: SimWorld;
  private speed: number;

  // sin propiedades en el constructor: así Node puede cargar el archivo tal cual en las pruebas (solo quita los tipos)
  constructor(world: SimWorld, start: [number, number], speed = 5.5) {
    this.world = world; this.speed = speed;
    this.x = start[0]; this.z = start[1]; this.y = world.height(start[0], start[1]);
  }

  get rolling() { return this.rollT > 0; }

  /**
   * Estado completo de las reglas, en números. Con `restore` se vuelve exactamente al mismo punto: así una repetición
   * (src/sim/replay.ts) puede empezar en cualquier momento de la partida y dar los mismos pasos que la original.
   */
  snapshot(): number[] {
    return [this.x, this.y, this.z, this.vx, this.vz, this.vy, this.heading, +this.airborne, +this.swimming, +this.inCave, +this.flat,
      +this.crouch, +this.sprint, this.squash, this.turn, this.accel, this.swimY, this.rollT, this.jumpBuf, this.coyote, this.lastSpeed,
      +this.loaded, this.stand ? 1 : 0, this.stand?.x ?? 0, this.stand?.z ?? 0, this.stand?.heading ?? 0];
  }

  restore(s: readonly number[]) {
    [this.x, this.y, this.z, this.vx, this.vz, this.vy, this.heading] = s;
    this.airborne = !!s[7]; this.swimming = !!s[8]; this.inCave = !!s[9]; this.flat = !!s[10]; this.crouch = !!s[11]; this.sprint = !!s[12];
    [this.squash, this.turn, this.accel, this.swimY, this.rollT, this.jumpBuf, this.coyote, this.lastSpeed] = s.slice(13, 21);
    // llevar objetos (src/sim/carry.ts); las grabaciones anteriores no lo guardaban
    this.loaded = !!s[21];
    this.stand = s[22] ? { x: s[23], z: s[24], heading: s[25] } : null;
  }
  get horizontalSpeed() { return Math.hypot(this.vx, this.vz); }

  /** ya está en `stand`, quieto y mirando hacia donde toca */
  get arrived() {
    const s = this.stand;
    if (!s) return false;
    const d = s.heading - this.heading;
    return Math.hypot(s.x - this.x, s.z - this.z) < 0.03 && Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) < 0.05;
  }

  /** sitios a los que no se puede ir (borde del mundo, paredes de la cueva, agua honda); los objetos los resuelve slide() */
  private allowed(nx: number, nz: number): boolean {
    const w = this.world;
    if (Math.hypot(nx, nz) > LIMIT) return false;
    if (this.inCave && w.caveDepth(nx, nz) > w.caveNotch - 0.6 && Number.isNaN(w.caveFloor(nx, nz, 0.35))) return false;
    if (!w.onDock(nx, nz) && w.height(nx, nz) < MAX_DEPTH) return false;
    return true;
  }

  /** Avanza `dt` segundos. `t` es el tiempo de simulación (para las olas). */
  step(dt: number, input: SimControls, t: number) {
    const w = this.world;
    const stand = this.stand;
    if (stand || this.loaded) input.jump = input.roll = false;
    const sy = Math.sin(input.yaw), cy = Math.cos(input.yaw);
    // dirección relativa a la cámara
    const wx = input.move.x * cy - input.move.y * sy;
    const wz = -input.move.x * sy - input.move.y * cy;
    const crouch = this.crouch = input.crouch && !this.swimming && !this.loaded && !stand;
    const sprint = this.sprint = input.sprint && !this.loaded && !stand;
    const mult = this.swimming ? 0.6 : this.loaded ? LOADED : crouch ? CROUCH : sprint ? SPRINT : 1;
    let tx = wx * this.speed * mult, tz = wz * this.speed * mult;
    if (stand) {
      // se acerca andando y frena al llegar
      const dx = stand.x - this.x, dz = stand.z - this.z, d = Math.hypot(dx, dz), v = Math.min(2, d * 9);
      tx = d > 0.01 ? (dx / d) * v : 0; tz = d > 0.01 ? (dz / d) * v : 0;
    }
    // voltereta: impulso hacia delante que no se puede frenar hasta que acaba
    if (input.roll) {
      input.roll = false;
      if (!this.swimming && !this.airborne && this.rollT <= 0) { this.rollT = ROLL_T; this.onRoll?.(); }
    }
    if (this.rollT > 0) {
      this.rollT -= dt;
      const v = ROLL_V * Math.min(1, this.rollT / ROLL_T + 0.35);
      tx = Math.sin(this.heading) * v; tz = Math.cos(this.heading) * v;
    }
    const speeding = tx * tx + tz * tz > this.vx * this.vx + this.vz * this.vz;
    const k = 1 - Math.exp(-(stand ? 25 : this.airborne ? 4 : speeding ? 9 : 12) * dt); // arranca con algo más de peso del que frena
    this.vx += (tx - this.vx) * k; this.vz += (tz - this.vz) * k;

    // dentro de la cueva se camina por su suelo (por debajo de la meseta) y no se puede salir por las paredes
    const cf = w.caveFloor(this.x, this.z);
    this.inCave = !Number.isNaN(cf) && this.y < cf + 1.5;
    const c = slide(this.x, this.z, this.vx, this.vz, dt, w.obstacles, BODY_R, this.inCave);
    this.vx = c.vx; this.vz = c.vz;
    const clear = (x: number, z: number) => isClear(w.obstacles, x, z, BODY_R - 0.02, this.inCave);
    if (this.allowed(c.x, c.z)) { this.x = c.x; this.z = c.z; }
    else if (this.allowed(c.x, this.z) && clear(c.x, this.z)) { this.x = c.x; this.vz = 0; }
    else if (this.allowed(this.x, c.z) && clear(this.x, c.z)) { this.z = c.z; this.vx = 0; }
    else { this.vx = 0; this.vz = 0; }

    const cave = this.inCave ? w.caveFloor(this.x, this.z) : NaN;
    const h = Number.isNaN(cave) ? w.height(this.x, this.z) : cave;
    const dock = w.onDock(this.x, this.z);
    this.swimming = !dock && h < SWIM_FROM;
    this.flat = dock || this.inCave;
    const targetY = dock ? w.dockY : this.swimming ? w.wave(this.x, this.z, t) * 0.7 + this.swimY : Math.max(h, -0.4);
    if (input.jump) { input.jump = false; this.jumpBuf = JUMP_BUFFER; }
    else if (this.jumpBuf > 0) this.jumpBuf -= dt;
    if (this.coyote > 0) this.coyote -= dt;
    // al caminar por un borde alto se cae en vez de pegarse al suelo (y queda un instante para saltar)
    if (!this.airborne && !this.swimming && !dock && !this.inCave && this.y - targetY > LEDGE) { this.airborne = true; this.vy = 0; this.coyote = COYOTE; }
    if (this.jumpBuf > 0 && !this.swimming && this.rollT <= 0 && (!this.airborne || (this.coyote > 0 && this.vy <= 0))) {
      this.jumpBuf = 0; this.coyote = 0;
      this.airborne = true; this.vy = JUMP_V; this.squash = -0.5;
      this.onJump?.(this.x, this.y, this.z);
    }
    if (this.airborne) {
      // integración semi-implícita con la media de velocidades: la altura del salto no depende del tamaño del paso
      const vy0 = this.vy;
      this.vy -= GRAVITY * dt;
      this.y += (vy0 + this.vy) * 0.5 * dt;
      if (this.y <= targetY && this.vy < 0) {
        const impact = -this.vy;
        this.y = targetY; this.airborne = false; this.vy = 0; this.coyote = 0;
        if (impact > 3 && !this.swimming) {
          const power = Math.min(1, impact / 12);
          this.squash = Math.max(this.squash, power);
          this.onLand?.(this.x, this.y, this.z, power);
        }
      }
    } else this.y += (targetY - this.y) * (1 - Math.exp(-(dock || this.swimming ? 10 : 40) * dt));
    // squash & stretch: se relaja como un muelle amortiguado
    this.squash -= this.squash * (1 - Math.exp(-14 * dt));
    if (Math.abs(this.squash) < 0.002) this.squash = 0;

    const speed = this.horizontalSpeed;
    const lastHeading = this.heading;
    if (stand || speed > 0.4) {
      let d = (stand ? stand.heading : Math.atan2(this.vx, this.vz)) - this.heading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.heading += d * (1 - Math.exp(-(this.loaded ? 9 : 14) * dt));
    }
    if (dt > 0) {
      const dh = this.heading - lastHeading;
      this.turn = Math.atan2(Math.sin(dh), Math.cos(dh)) / dt;
      this.accel = (speed - this.lastSpeed) / dt;
    }
    this.lastSpeed = speed;
  }
  private lastSpeed = 0;
}
