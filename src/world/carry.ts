import * as THREE from 'three';
import { CHEST, caveFloor, heightAt, onDock } from './terrain';
import { isClear, type Obstacle } from '../collide';
import { CarrySim, type CarryPhase } from '../sim/carry';
import type { Contact, Hold } from '../avatar/grip';
import type { Player } from '../player';
import { PROPS, buildProp } from './carryProps';
import { t } from '../i18n';

/*
 * Coger, llevar y dejar objetos con las dos manos. Las fases y sus tiempos están en src/sim/carry.ts; aquí, dónde se coloca el
 * personaje, dónde está el objeto y en qué puntos de su superficie se apoyan las palmas (un rayo por mano contra la malla).
 * El objeto lo mueve el juego, nunca las manos: los brazos lo siguen (src/avatar/grip.ts).
 */

/** Losa donde se puede dejar algo encajado. */
export interface Slab { x: number; z: number; y: number; name: string; prop: Prop | null }

export interface Prop {
  code: number;
  object: THREE.Group;
  /** donde descansa (la base) */
  x: number; y: number; z: number; yaw: number;
  obstacle: Obstacle;
  owner: Carrier | null;
  /** ya no se puede coger (piedra en su losa con el puzle resuelto, llave usada) */
  locked: boolean;
}

const UP = new THREE.Vector3(0, 1, 0);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const BODY_R = 0.35;
/** distancia máxima (m) a la que se ofrece coger algo o una losa */
const REACH = 1.45, SLAB_REACH = 1.9;
/** lo que el choque se queda por dentro del objeto, para poder arrimarse a cogerlo (m) */
const SNUG = 0.07;
/** distancia del cuerpo al centro del objeto cuando está en el suelo */
const standOff = (code: number) => PROPS[code].r - SNUG + BODY_R + 0.03;
const height = (p: Player) => p.avatar?.height ?? 1.7;

const ray = new THREE.Raycaster(), from = new THREE.Vector3(), dir = new THREE.Vector3(), inv = new THREE.Matrix4(), nm = new THREE.Matrix3();
/** Apoyo de cada palma para quien mira al objeto con giro `heading`: rayo desde fuera contra la malla, guardado en los ejes del objeto. */
function contacts(object: THREE.Object3D, code: number, heading: number, tall: number): [Contact, Contact] {
  // los bajitos lo cogen más arriba y más cerca del cuerpo: tienen los brazos cortos
  const d = PROPS[code], small = THREE.MathUtils.clamp((1.7 - tall) / 0.55, 0, 1);
  object.updateWorldMatrix(true, true);
  inv.copy(object.matrixWorld).invert();
  const one = (s: 1 | -1): Contact => {
    if (d.grip === 'side') { from.set(s, d.gripY + small * 0.05, -0.03 - small * 0.08); dir.set(-s, 0, 0); }
    else { from.set(s * 0.15, d.gripY - 1, 0); dir.set(0, 1, 0); }
    from.applyAxisAngle(UP, heading).add(object.position); dir.applyAxisAngle(UP, heading);
    ray.set(from, dir);
    const hit = ray.intersectObject(object, true).find((h) => h.face && h.object.userData.grip);
    const point = hit ? hit.point.clone() : from.clone().addScaledVector(dir, 1 - d.r);
    const normal = hit ? hit.face!.normal.clone().applyNormalMatrix(nm.getNormalMatrix(hit.object.matrixWorld)) : dir.clone().negate();
    // de lado, los dedos van hacia delante y algo hacia arriba; por debajo, hacia delante
    const fingers = new THREE.Vector3(0, d.grip === 'side' ? 0.35 : 0, 1).applyAxisAngle(UP, heading);
    return { point: point.applyMatrix4(inv), normal: normal.transformDirection(inv), fingers: fingers.transformDirection(inv) };
  };
  return [one(1), one(-1)]; // la izquierda del personaje es +x
}

/** Sitio del objeto en brazos de un cuerpo en `g`, de altura `h`. */
function inArms(g: THREE.Object3D, h: number, code: number, bob: number, out: THREE.Vector3) {
  const d = PROPS[code];
  return out.set(0, h * d.carryY - d.h / 2 + bob, d.depth / 2 + h * 0.115 + 0.03).applyAxisAngle(UP, g.rotation.y).add(g.position);
}

/** Lo que ofrece el juego ahora mismo a quien puede coger o lleva algo. */
export interface CarryAction { d: number; label: string; run: () => void }

/** Las manos de un jugador: lo que coge, lleva y deja. */
export class Carrier implements Hold {
  readonly sim = new CarrySim();
  prop: Prop | null = null;
  /* Hold */
  object!: THREE.Object3D;
  hands!: [Contact, Contact];
  curl = 0; weight = 0; bend = 0;
  private up = 0;
  /** giro del objeto respecto al cuerpo mientras va en brazos */
  private rel = 0;
  private slab: Slab | null = null;
  private to = { x: 0, y: 0, z: 0, yaw: 0 };
  private act: CarryAction = { d: 0, label: '', run: () => {} };

  constructor(private world: CarryWorld, readonly player: Player) {
    this.sim.onPhase = (p) => this.phase(p);
  }

  get loaded() { return this.sim.loaded; }

  private phase(p: CarryPhase) {
    const s = this.player.sim, o = this.prop!;
    if (p === 'lift') {
      this.rel = wrap(o.yaw - s.heading);
      o.obstacle.ghost = true;
      this.world.lifted(o);
    } else if (p === 'carry') s.stand = null;
    else if (p === 'release') this.world.rest(o, this.to, this.slab);
    else if (p === 'free') {
      s.stand = null; o.owner = null; this.prop = null;
    }
    s.loaded = this.sim.loaded;
  }

  /** Un paso de reglas; se llama antes que el del jugador. */
  step(dt: number) {
    if (!this.sim.loaded) return;
    if (this.player.swimming) { this.drown(); return; }
    this.sim.step(dt, this.player.sim.arrived);
  }

  /** En el agua no se puede llevar nada: vuelve a donde se cogió. */
  private drown() {
    const o = this.prop!, held = o.obstacle.ghost;
    this.sim.cancel();
    if (!held) return;
    this.world.rest(o, o, null);
    this.world.onNote(t('Al agua no', 'Not in the water'), t('Nadando no puedes cargar con nada: lo que llevabas ha vuelto a donde lo cogiste.', "You can't carry anything while swimming: it is back where you picked it up."));
  }

  /** Se va de la partida: lo que llevaba se queda donde lo cogió. */
  leave() { const o = this.prop; if (!o) return; this.sim.cancel(); this.world.rest(o, o, null); }

  /** Coloca al jugador a `standOff` del centro (x, z), del lado en el que está o del más parecido que esté libre. */
  private approach(code: number, x: number, y: number, z: number, yaw: number): boolean {
    const s = this.player.sim, d = standOff(code), turns = PROPS[code].turns;
    const now = Math.atan2(x - s.x, z - s.z);
    const options = turns
      ? Array.from({ length: turns }, (_, i) => yaw + (i * Math.PI * 2) / turns)
      : [0, 0.35, -0.35, 0.7, -0.7].map((a) => now + a);
    options.sort((a, b) => Math.abs(wrap(a - now)) - Math.abs(wrap(b - now)));
    for (const h of options) {
      const px = x - Math.sin(h) * d, pz = z - Math.cos(h) * d;
      if (Math.abs(wrap(h - now)) > (turns === 2 ? 1.7 : 1) || Math.abs(heightAt(px, pz) - y) > 0.45 || !isClear(this.world.obstacles, px, pz, BODY_R - 0.01)) continue;
      s.stand = { x: px, z: pz, heading: wrap(h) };
      return true;
    }
    return false;
  }

  private pick(o: Prop) {
    if (o.owner || this.sim.loaded || !this.approach(o.code, o.x, o.y - PROPS[o.code].hover, o.z, o.yaw)) return;
    o.owner = this; this.prop = o; this.object = o.object; this.curl = PROPS[o.code].curl;
    this.hands = contacts(o.object, o.code, this.player.sim.stand!.heading, height(this.player));
    this.sim.pick();
  }

  /** Dónde se puede dejar lo que lleva: la losa libre de al lado o el suelo de delante. null si no cabe. */
  private spot(): { x: number; y: number; z: number; slab: Slab | null } | null {
    const s = this.player.sim, code = this.prop!.code;
    if (s.airborne || s.flat) return null; // ni en el muelle ni en la cueva
    let slab: Slab | null = null, best = SLAB_REACH;
    if (code !== KEY) for (const b of this.world.slabs) {
      const d = Math.hypot(b.x - s.x, b.z - s.z);
      if (!b.prop && d < best && d > 0.2 && Math.abs(b.y - s.y) < 1) { best = d; slab = b; }
    }
    if (slab) return { x: slab.x, y: slab.y, z: slab.z, slab };
    const d = standOff(code), x = s.x + Math.sin(s.heading) * d, z = s.z + Math.cos(s.heading) * d, y = heightAt(x, z);
    if (y < 0.1 || Math.abs(y - s.y) > 0.3 || onDock(x, z) || !isClear(this.world.obstacles, x, z, PROPS[code].r + 0.02)) return null;
    // tampoco a medias sobre una losa ocupada
    if (this.world.slabs.some((b) => Math.hypot(b.x - x, b.z - z) < 0.5)) return null;
    return { x, y, z, slab: null };
  }

  private drop() {
    const at = this.spot();
    if (!at || !this.sim.carrying) return;
    const s = this.player.sim;
    if (at.slab) { if (!this.approach(0, at.x, at.y, at.z, 0)) return; } // (0: sin caras, vale cualquier lado)
    else s.stand = { x: s.x, z: s.z, heading: s.heading };
    this.slab = at.slab;
    this.to = { x: at.x, y: at.y + PROPS[this.prop!.code].hover, z: at.z, yaw: wrap(s.stand!.heading + this.rel) };
    this.sim.drop();
  }

  private giveKey() {
    const key = this.prop!;
    if (!this.sim.give()) return;
    this.player.sim.stand = { x: this.player.sim.x, z: this.player.sim.z, heading: Math.atan2(CHEST.x - this.player.sim.x, CHEST.z - this.player.sim.z) };
    key.locked = true;
    this.world.onKey(key);
  }

  /** Qué puede hacer ahora con el botón de interactuar; null si nada. */
  action(): CarryAction | null {
    const a = this.act, s = this.player.sim;
    if (this.sim.busy || s.stand) return null;
    if (this.sim.carrying) {
      const code = this.prop!.code;
      a.d = 0;
      if (code === KEY && Math.hypot(CHEST.x - s.x, CHEST.z - s.z) < 2.3 && this.world.chestReady()) {
        a.label = t('Abrir el cofre con la llave', 'Open the chest with the key'); a.run = () => this.giveKey(); return a;
      }
      const at = this.spot(), name = PROPS[code].name;
      a.label = !at ? t('Aquí no cabe', 'No room here') : at.slab ? t(`Dejar ${name} en la losa ${at.slab.name}`, `Put ${name} on the ${at.slab.name} slab`) : t(`Dejar ${name}`, `Put down ${name}`);
      a.run = () => this.drop();
      return a;
    }
    if (s.airborne || s.swimming || s.rolling || s.inCave) return null;
    let o: Prop | null = null, best = REACH;
    for (const p of this.world.props) {
      if (p.owner || p.locked || !p.object.visible || Math.abs(p.y - PROPS[p.code].hover - s.y) > 0.7) continue;
      const d = Math.hypot(p.x - s.x, p.z - s.z);
      if (d < best) { best = d; o = p; }
    }
    if (!o) return null;
    const target = o;
    a.d = best; a.label = t(`Coger ${PROPS[o.code].name}`, `Pick up ${PROPS[o.code].name}`); a.run = () => this.pick(target);
    return a;
  }

  /** Para el fotograma que se dibuja: null con las manos libres. */
  render(alpha: number): Hold | null {
    if (!this.sim.loaded) return null;
    const v = this.sim.sample(alpha);
    this.weight = v.weight; this.up = v.up;
    this.bend = v.bend * PROPS[this.prop!.code].bend;
    return this;
  }

  pose(bob: number) {
    const o = this.prop, g = this.player.group;
    if (!o || !o.obstacle.ghost) return; // aún (o ya) descansa en su sitio
    const lowering = this.sim.phase === 'lower', r = lowering ? this.to : o, e = this.up;
    const p = inArms(g, height(this.player), o.code, bob, from);
    // primero sube y luego se arrima al cuerpo (al bajar, al revés): así no roza las rodillas
    const near = e * e;
    o.object.position.set(r.x + (p.x - r.x) * near, r.y + (p.y - r.y) * e, r.z + (p.z - r.z) * near);
    const held = g.rotation.y + this.rel;
    o.object.rotation.y = r.yaw + wrap(held - r.yaw) * e;
  }
}

/** Código de la llave del cofre (ver PROPS). */
export const KEY = 2;

/** Todo lo que se puede coger en la isla y quién lo lleva. */
export class CarryWorld {
  readonly props: Prop[] = [];
  readonly slabs: Slab[] = [];
  onNote: (title: string, body: string) => void = () => {};
  /** se ha dejado algo (también en una losa) o se ha levantado */
  onRest: (o: Prop, slab: Slab | null) => void = () => {};
  /** alguien usa la llave delante del cofre */
  onKey: (o: Prop) => void = () => {};
  chestReady: () => boolean = () => false;

  constructor(private scene: THREE.Object3D, readonly obstacles: Obstacle[]) {}

  add(code: number, x: number, z: number, yaw = 0, y = heightAt(x, z)): Prop {
    const d = PROPS[code], object = buildProp(code);
    const o: Prop = { code, object, x, y, z, yaw, obstacle: { x, z, r: d.r - SNUG }, owner: null, locked: false };
    if (d.turns === 4) o.obstacle.box = { hw: d.depth / 2 - SNUG, hd: d.depth / 2 - SNUG, rot: yaw };
    this.scene.add(object);
    this.props.push(o); this.obstacles.push(o.obstacle);
    this.settle(o, { x, y: y + d.hover, z, yaw });
    return o;
  }

  private settle(o: Prop, at: { x: number; y: number; z: number; yaw: number }) {
    o.x = at.x; o.y = at.y; o.z = at.z; o.yaw = at.yaw;
    o.object.position.set(at.x, at.y, at.z); o.object.rotation.y = at.yaw;
    const b = o.obstacle;
    b.x = at.x; b.z = at.z; if (b.box) b.box.rot = at.yaw;
    b.ghost = PROPS[o.code].hover > 0; // lo que flota no estorba
    b.top = !Number.isNaN(caveFloor(at.x, at.z));
  }

  rest(o: Prop, at: { x: number; y: number; z: number; yaw: number }, slab: Slab | null) {
    this.settle(o, at);
    slab ??= this.slabs.find((s) => !s.prop && Math.hypot(s.x - o.x, s.z - o.z) < 0.1) ?? null; // devuelto a la losa de la que salió
    if (slab) slab.prop = o;
    this.onRest(o, slab);
  }

  lifted(o: Prop) { for (const s of this.slabs) if (s.prop === o) s.prop = null; }
}

/** Lo que lleva en brazos un jugador que juega en otra pantalla: solo se dibuja (src/coop/puppet.ts). */
export class RemoteHold implements Hold {
  object: THREE.Object3D = new THREE.Group();
  hands!: [Contact, Contact];
  curl = 0; weight = 0; bend = 0;
  private code = 0;
  constructor(private scene: THREE.Object3D, private body: THREE.Object3D, private tall: () => number) {}

  /** `code`: lo que dice su pantalla que lleva (0 = nada). */
  update(dt: number, code: number): Hold | null {
    if (!PROPS[code]) code = 0;
    if (code !== this.code) {
      this.clear();
      this.code = code;
      if (code) {
        this.object = buildProp(code); this.scene.add(this.object);
        this.hands = contacts(this.object, code, 0, this.tall()); this.curl = PROPS[code].curl; this.weight = 0;
      }
    }
    if (!code) return null;
    this.weight = Math.min(1, this.weight + dt * 5);
    return this;
  }

  pose(bob: number) {
    inArms(this.body, this.tall(), this.code, bob, this.object.position);
    this.object.rotation.y = this.body.rotation.y;
  }

  clear() { if (this.code) this.scene.remove(this.object); this.code = 0; }
}
