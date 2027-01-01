import * as THREE from 'three';
import { CAVE, CHEST, PLATEAUS, heightAt, pathDist } from './terrain';
import { isClear, type Obstacle } from '../collide';
import { slabsSolved } from '../sim/carry';
import { stoneMaterial } from './stone';
import { addGlow, type GlowLight } from '../glow';
import { CarryWorld, KEY, type Prop, type Slab } from './carry';
import { STONE, glyphMaterial } from './carryProps';
import { COLORS, type Glyph } from './glyphs';
import type { PuzzleState } from './puzzles';
import { t } from '../i18n';

/*
 * Meseta del sur (encima de la cueva), «Las piedras rúnicas»: tres losas con un símbolo y tres piedras a juego que hay que
 * llevar en brazos hasta la suya. Una caja tapa la tercera losa: primero hay que apartarla. Con las tres en su sitio aparece la
 * llave del cofre de la playa, que también se lleva en las manos.
 */
const P = PLATEAUS[2];
/** punto de la meseta a `r` metros del centro y `a` radianes de la rampa */
const at = (r: number, a: number): [number, number] => [P.x + Math.cos(P.ramp + a) * r, P.z + Math.sin(P.ramp + a) * r];

interface RuneSlab { slab: Slab; mark: THREE.MeshStandardMaterial; glow: GlowLight; lit: number }

export class Runes {
  readonly world: CarryWorld;
  readonly stones: Prop[] = [];
  onSolve: () => void = () => {};
  /** la llave ha entrado en el cofre */
  onUnlock: () => void = () => {};
  private slabs: RuneSlab[] = [];
  private key: Prop | null = null;
  private keyGlow: GlowLight;
  /** segundos desde que aparece la llave, y vuelo hasta el cofre (0–1; -1 = no vuela) */
  private born = 0;
  private fly = -1;
  private flyFrom = new THREE.Vector3();

  constructor(scene: THREE.Scene, obstacles: Obstacle[], private state: PuzzleState, private save: () => void) {
    const root = new THREE.Group(); root.name = 'runes'; scene.add(root);
    const world = this.world = new CarryWorld(root, obstacles);
    world.chestReady = () => state.east && state.west && !state.chest;
    const names = [t('del sol', 'sun'), t('de la luna', 'moon'), t('de la ola', 'wave')];
    const rock = stoneMaterial('#b3a28f', 0.25), disc = new THREE.CylinderGeometry(0.5, 0.56, 0.12, 9);
    for (let i = 0; i < 3; i++) {
      const [x, z] = at(2.2, Math.PI / 2 + (i * Math.PI) / 2), y = heightAt(x, z);
      const base = new THREE.Mesh(disc, rock); base.position.set(x, y, z); base.receiveShadow = true; root.add(base);
      const mark = glyphMaterial(i as Glyph, COLORS[i]);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.72), mark);
      face.position.set(x, y + 0.066, z); face.rotation.set(-Math.PI / 2, 0, Math.atan2(-Math.cos(P.ramp), -Math.sin(P.ramp))); root.add(face); // se lee llegando por la rampa
      const slab: Slab = { x, y: y + 0.06, z, name: names[i], prop: null };
      world.slabs.push(slab);
      this.slabs.push({ slab, mark, glow: addGlow(new THREE.Vector3(x, y + 0.5, z), COLORS[i], 0, 2.4), lit: 0 });
    }
    this.keyGlow = addGlow(new THREE.Vector3(), '#ffcc66', 0, 2.6);

    if (state.stones) {
      // ya resuelto: cada piedra en su losa y la caja apartada
      this.slabs.forEach((s, i) => { this.stones.push(this.onSlab(STONE + i, s.slab, true)); });
      world.add(1, ...this.free(...at(3.6, 2.4)), 0.4);
      if (!state.chest) this.bornKey();
    } else {
      // una arriba, junto a la rampa; otra al pie de la cuesta; la tercera, cerca de la boca de la cueva
      const side = (s: number, v: number): [number, number] => [CAVE.x + CAVE.dx * s - CAVE.dz * v, CAVE.z + CAVE.dz * s + CAVE.dx * v];
      const spots: [number, number][] = [at(4.4, -0.75), at(P.r + P.rampL - 1, 0.24), side(-2.6, 3.4)];
      spots.forEach((p, i) => { this.stones.push(world.add(STONE + i, ...this.free(...p), i * 2.1)); });
      this.onSlab(1, this.slabs[2].slab, false);
    }
    world.onRest = () => this.check();
    world.onKey = () => { this.fly = 0; };
  }

  /** Sitio libre, seco, llano y fuera del camino más cercano a (x, z). */
  private free(x: number, z: number): [number, number] {
    for (let i = 0; i < 60; i++) {
      const a = i * 2.4, r = 0.28 * Math.sqrt(i) * 1.6, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r, h = heightAt(px, pz);
      const flat = Math.max(Math.abs(heightAt(px + 0.5, pz) - h), Math.abs(heightAt(px, pz + 0.5) - h)) < 0.14;
      if (h > 0.5 && flat && pathDist(px, pz) > 0.5 && isClear(this.world.obstacles, px, pz, 1)) return [px, pz];
    }
    return [x, z];
  }

  private onSlab(code: number, slab: Slab, locked: boolean): Prop {
    const o = this.world.add(code, slab.x, slab.z, Math.atan2(Math.cos(P.ramp), Math.sin(P.ramp)), slab.y);
    slab.prop = o; o.locked = locked;
    return o;
  }

  /** Qué piedra hay en cada losa, por número (-1 = nada o la caja). */
  get placed() { return this.slabs.map((s) => this.stones.indexOf(s.slab.prop!)); }

  private check() {
    if (this.state.stones || !slabsSolved(this.placed)) return;
    this.state.stones = true; this.save();
    for (const s of this.stones) s.locked = true;
    this.bornKey();
    this.onSolve();
  }

  private bornKey() {
    this.key = this.world.add(KEY, ...at(1.55, 0), Math.atan2(-Math.cos(P.ramp), -Math.sin(P.ramp)));
    this.born = 0;
  }

  /** Adónde apunta la misión: la llave si ya ha salido, o la meseta. */
  target(out: THREE.Vector3): THREE.Vector3 {
    if (this.key) return out.copy(this.key.object.position);
    return out.set(P.x, heightAt(P.x, P.z), P.z);
  }
  get keyHeld() { return !!this.key?.owner; }

  update(time: number, dt: number) {
    const on = this.placed;
    this.slabs.forEach((s, i) => {
      const ok = on[i] === i, wrong = on[i] >= 0 && !ok;
      s.lit += ((ok ? 1 : 0) - s.lit) * Math.min(1, dt * 5);
      s.mark.emissiveIntensity = wrong ? 0.15 + Math.abs(Math.sin(time * 6)) * 0.3 : 0.6 + s.lit * 2.4 + Math.sin(time * 2 + i) * 0.1;
      s.glow.power = s.lit * 0.07;
      const m = this.stones[i].object.userData.glow as THREE.MeshStandardMaterial;
      m.emissiveIntensity = 0.6 + s.lit * 2.4;
    });
    const k = this.key;
    if (!k) return;
    this.born = Math.min(1, this.born + dt * 1.2);
    const obj = k.object;
    if (this.fly < 0 || k.owner) { obj.scale.setScalar(Math.max(0.01, this.born * (2 - this.born))); this.flyFrom.copy(obj.position); }
    else {
      // de las manos a la cerradura
      this.fly = Math.min(1, this.fly + dt * 1.5);
      const e = this.fly * this.fly * (3 - 2 * this.fly), y = heightAt(CHEST.x, CHEST.z) + 0.35;
      obj.position.set(this.flyFrom.x + (CHEST.x - this.flyFrom.x) * e, this.flyFrom.y + (y - this.flyFrom.y) * e + Math.sin(e * Math.PI) * 0.35, this.flyFrom.z + (CHEST.z - this.flyFrom.z) * e);
      obj.rotation.y += dt * 9 * (1 - e); obj.scale.setScalar(1 - 0.75 * e);
      if (this.fly === 1) { obj.visible = false; this.key = null; this.keyGlow.power = 0; this.onUnlock(); return; }
    }
    this.keyGlow.pos.copy(obj.position);
    this.keyGlow.power = 0.05 + Math.sin(time * 2.4) * 0.012;
  }
}
