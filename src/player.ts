import * as THREE from 'three';
import { heightAt, onDock, DOCK, caveFloor, caveLocal, CAVE } from './world/terrain';
import { waveHeight } from './world/water';
import type { Obstacle } from './world/props';
import type { Input } from './input';
import { FULL_SPEED, type Avatar, type Motion } from './avatar/avatar';
import { PlayerSim, type SimWorld } from './sim/player';
import type { Carrier } from './world/carry';

/** Lo que el jugador lee de la entrada: el teclado del PC o un mando remoto (src/coop). */
export type Controls = Pick<Input, 'move' | 'yaw' | 'crouch' | 'sprint' | 'roll' | 'jump'>;

/** El mundo real para las reglas (src/sim): terreno, muelle, cueva, olas y obstáculos. */
function simWorld(obstacles: Obstacle[]): SimWorld {
  return {
    height: heightAt, onDock, dockY: DOCK.y, caveFloor, caveDepth: (x, z) => caveLocal(x, z)[0], caveNotch: CAVE.notch,
    wave: waveHeight, obstacles,
  };
}

/**
 * Vista del jugador: las reglas viven en `sim` (src/sim/player.ts) y avanzan a paso fijo con `step`;
 * `render` coloca el cuerpo interpolando entre los dos últimos pasos y mueve las animaciones al ritmo de la pantalla.
 */
export class Player {
  group = new THREE.Group();
  /** velocidad horizontal (x, z) en m/s, del último paso */
  vel = new THREE.Vector2();
  readonly sim: PlayerSim;
  /** estado del paso anterior, para interpolar */
  private prev = { x: 0, y: 0, z: 0, heading: 0, squash: 0 };
  private phase = 0;
  private legL: THREE.Group; private legR: THREE.Group;
  private armL: THREE.Group; private armR: THREE.Group;
  private body: THREE.Group;

  constructor(obstacles: Obstacle[], start: [number, number]) {
    const m = (c: string, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, ...o });
    const skin = m('#f1bb8f'), shirt = m('#ff7a59'), shorts = m('#1f8fa8'), hatM = m('#f4d27f'), band = m('#e0583c');
    const mesh = (g: THREE.BufferGeometry, mat: THREE.Material) => { const o = new THREE.Mesh(g, mat); o.castShadow = true; return o; };

    this.body = new THREE.Group();
    this.group.add(this.body);
    const torso = mesh(new THREE.CapsuleGeometry(0.3, 0.42, 6, 14), shirt); torso.position.y = 1.0; this.body.add(torso);
    const hips = mesh(new THREE.CylinderGeometry(0.34, 0.33, 0.28, 14), shorts); hips.position.y = 0.66; this.body.add(hips);
    const head = mesh(new THREE.SphereGeometry(0.31, 18, 14), skin); head.position.y = 1.64; this.body.add(head);
    const eyeM = m('#1a2a35');
    for (const s of [-1, 1]) { const e = mesh(new THREE.SphereGeometry(0.045, 8, 6), eyeM); e.position.set(0.11 * s, 1.67, 0.28); this.body.add(e); }
    const hat = new THREE.Group(); hat.position.y = 1.87; this.body.add(hat);
    hat.add(mesh(new THREE.CylinderGeometry(0.62, 0.64, 0.05, 20), hatM));
    const crown = mesh(new THREE.SphereGeometry(0.3, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), hatM); crown.position.y = 0.02; hat.add(crown);
    const ring = mesh(new THREE.CylinderGeometry(0.31, 0.31, 0.07, 16), band); ring.position.y = 0.06; hat.add(ring);

    const limb = (w: number, h: number, mat: THREE.Material, x: number, y: number) => {
      const piv = new THREE.Group(); piv.position.set(x, y, 0);
      const l = mesh(new THREE.CapsuleGeometry(w, h, 4, 8), mat); l.position.y = -(h / 2 + w); piv.add(l);
      this.body.add(piv); return piv;
    };
    this.legL = limb(0.09, 0.32, skin, -0.15, 0.55); this.legR = limb(0.09, 0.32, skin, 0.15, 0.55);
    this.armL = limb(0.075, 0.36, skin, -0.4, 1.3); this.armR = limb(0.075, 0.36, skin, 0.4, 1.3);
    this.armL.rotation.z = 0.12; this.armR.rotation.z = -0.12;

    this.body.scale.setScalar(Player.AVATAR_HEIGHT / 2.05); // el muñeco de respaldo mide ~2,05 m con el sombrero
    this.sim = new PlayerSim(simWorld(obstacles), start, FULL_SPEED);
    this.sim.onJump = (x, y, z) => this.onJump?.(x, y, z);
    this.sim.onLand = (x, y, z, power) => this.onLand?.(x, y, z, power);
    this.sim.onRoll = () => { this.motion.roll = 1; };
    this.savePrev();
    this.group.position.set(this.sim.x, this.sim.y, this.sim.z);
  }

  get swimming() { return this.sim.swimming; }
  /** dentro de la cueva (bajo la meseta del suroeste) */
  get inCave() { return this.sim.inCave; }
  get airborne() { return this.sim.airborne; }
  /** aviso de despegue y aterrizaje: `power` 0–1 según la velocidad vertical */
  onLand: ((x: number, y: number, z: number, power: number) => void) | null = null;
  onJump: ((x: number, y: number, z: number) => void) | null = null;
  private motion: Motion = { speed: 0, swimming: false, t: 0, turn: 0, accel: 0, ground: (x, z) => {
    // punto en los ejes del personaje → mundo; en el muelle y la cueva el suelo es llano
    if (this.sim.flat) return 0;
    const p = this.group.position, s = Math.sin(this.group.rotation.y), c = Math.cos(this.group.rotation.y);
    return Math.max(-0.4, heightAt(p.x + x * c + z * s, p.z - x * s + z * c)) - p.y;
  } };
  avatar: Avatar | null = null;
  /** lo que puede llevar en brazos (src/world/carry.ts) */
  carrier: Carrier | null = null;
  private holder = new THREE.Group();
  /** altura del muñeco de respaldo (m; el avatar trae ya la suya, en sus medidas) y giro del avatar para que mire a +Z del jugador (se ajusta según el modelo) */
  static AVATAR_HEIGHT = 1.75;
  static AVATAR_YAW = 0;

  /** Sustituye el cuerpo procedural por el avatar modular cuando termina de cargar. */
  attachAvatar(a: Avatar) {
    this.avatar = a;
    this.body.visible = false;
    this.holder.rotation.y = Player.AVATAR_YAW;
    this.holder.add(a.root);
    this.group.add(this.holder);
  }

  private savePrev() {
    const p = this.prev, s = this.sim;
    p.x = s.x; p.y = s.y; p.z = s.z; p.heading = s.heading; p.squash = s.squash;
  }

  /** Un paso de reglas de `dt` s (paso fijo). `t`: tiempo de simulación. */
  step(dt: number, input: Controls, t: number) {
    this.savePrev();
    this.sim.swimY = this.avatar?.animated ? -0.25 : -0.85; // con los clips de natación el cuerpo va tumbado: flota más arriba
    this.carrier?.step(dt);
    this.sim.step(dt, input, t);
    this.vel.set(this.sim.vx, this.sim.vz);
  }

  /** Teletransporte: sin interpolar desde la posición anterior. */
  place(x: number, z: number) {
    this.sim.x = x; this.sim.z = z; this.sim.y = heightAt(x, z);
    this.jumped();
  }

  /** Las reglas han saltado a otro estado (teletransporte o una repetición que empieza): la vista no interpola desde el anterior. */
  jumped() {
    this.savePrev();
    this.group.position.set(this.sim.x, this.sim.y, this.sim.z);
    this.group.rotation.y = this.sim.heading;
    this.onJumped?.();
  }
  /** aviso de salto de estado (la grabación continua empieza un tramo nuevo) */
  onJumped: (() => void) | null = null;

  /** Paso y dibujo a la vez, a paso variable (los invitados del mando QR). */
  update(dt: number, input: Controls, t: number) {
    this.step(dt, input, t);
    this.render(1, dt, t);
  }

  /**
   * Coloca el cuerpo entre el paso anterior y el último (`alpha` 0–1) y anima. `dt` es el tiempo real del fotograma
   * (las animaciones van suaves aunque en este fotograma no haya tocado ningún paso de reglas).
   */
  render(alpha: number, dt: number, t: number) {
    const s = this.sim, p = this.prev, a = Math.min(1, Math.max(0, alpha));
    this.group.position.set(p.x + (s.x - p.x) * a, p.y + (s.y - p.y) * a, p.z + (s.z - p.z) * a);
    let dh = s.heading - p.heading;
    dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    this.group.rotation.y = p.heading + dh * a;
    const sq = p.squash + (s.squash - p.squash) * a;
    this.group.scale.set(1 + sq * 0.12, 1 - sq * 0.2, 1 + sq * 0.12);

    const speed = s.horizontalSpeed;
    const mo = this.motion; mo.speed = speed / FULL_SPEED; mo.swimming = s.swimming; mo.t = t;
    mo.turn = s.turn; mo.accel = s.accel;
    mo.airborne = s.airborne; mo.crouch = s.crouch; mo.sprint = s.sprint;
    mo.hold = this.carrier?.render(a) ?? null;
    this.avatar?.update(dt, mo);
    if (this.avatar) return; // el muñeco de respaldo está oculto
    mo.hold?.pose(0);
    this.phase += speed * dt * 1.7;
    const k = Math.min(1, speed / FULL_SPEED), sw0 = Math.sin(this.phase) * 0.9 * k;
    if (s.swimming) {
      // braza: cuerpo inclinado hacia delante, brazos en círculo y patada corta
      const sw = Math.sin(t * 5.5);
      this.armL.rotation.x = -2.2 + sw * 0.9 * (0.4 + k); this.armR.rotation.x = -2.2 - sw * 0.9 * (0.4 + k);
      this.legL.rotation.x = sw * 0.35 * (0.4 + k); this.legR.rotation.x = -sw * 0.35 * (0.4 + k);
      this.body.rotation.x = 0.55 * Math.min(1, 0.4 + k);
      this.body.position.y = 0.05 + Math.sin(t * 2.2) * 0.03;
    } else {
      this.legL.rotation.x = sw0; this.legR.rotation.x = -sw0;
      this.armL.rotation.x = -sw0 * 0.8; this.armR.rotation.x = sw0 * 0.8;
      this.body.position.y = Math.abs(Math.cos(this.phase)) * 0.06 * k;
      this.body.rotation.x = 0.06 * k;
      if (mo.hold) this.armL.rotation.x = this.armR.rotation.x = -1.2 * mo.hold.weight;
    }
  }
}
