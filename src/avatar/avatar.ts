import * as THREE from 'three';
import { loadGLTF } from '../assets/loader';
import { BodyRig, cleanBody, type BodyShape } from './body';
import { HERO_BONES, HERO_BUILD, HERO_FILE, HERO_SKIRT, HERO_ZONES, PAINT_GAIN, cleanHeroBody, heightOf, heroColor, heroHeight, type HeroConfig, type Zone } from './hero';
import { refine } from './refine';
import { Soft } from './soft';
import { Grip, type Hold } from './grip';
import { CATEGORIES, LOCKS, SKIN_COLORS, type AvatarConfig, defaultConfig } from './config';

const BASE = `${import.meta.env.BASE_URL}models/avatar/`;

const AXIS_X = new THREE.Vector3(1, 0, 0), AXIS_Y = new THREE.Vector3(0, 1, 0), AXIS_Z = new THREE.Vector3(0, 0, 1);
/** nodo que recibe el desplazamiento de cadera de los clips: luego se pasa a las piernas del cuerpo elegido */
const DRIVE = 'hipsDrive';
/** huesos que se retocan encima del clip */
const TOUCHED = ['Spine', 'Spine1', 'Spine2', 'Neck', 'Head', ...['Left', 'Right'].flatMap((s) => ['Shoulder', 'Arm', 'ForeArm', 'UpLeg', 'Leg', 'Foot', 'ToeBase'].map((b) => s + b))];
const FOOT_FIX = -9 * Math.PI / 180;

/** La caché de assets/loader.ts hace que cada .glb se descargue y decodifique una sola vez (avatar del juego, invitados y miniaturas del selector). */
const file = (name: string) => loadGLTF(`${BASE}${name}.glb`);
/** Malla de un aventurero tal como sale del archivo: con ella se rehacen las medidas. */
interface HeroMesh { geo: THREE.BufferGeometry; inv: THREE.Matrix4[]; extra: THREE.Bone[]; hang: number[] }
export interface Motion {
  speed: number; swimming: boolean; t: number;
  /** 0–1: saluda con el brazo derecho */ wave?: number;
  /** en el aire (salto o caída) */ airborne?: boolean;
  crouch?: boolean;
  sprint?: boolean;
  /** se pone a 1 para lanzar una voltereta; el avatar lo vuelve a 0 */ roll?: number;
  /** velocidad de giro (rad/s) y aceleración hacia delante (m/s²): el cuerpo se inclina con ellas */ turn?: number; accel?: number;
  /** altura del suelo (m, respecto a los pies del personaje) en un punto dado en sus ejes: los pies se apoyan en las cuestas */
  ground?: (x: number, z: number) => number;
  /** lo que lleva en las manos (o está cogiendo o dejando) */
  hold?: Hold | null;
}

/** Clips de Moves.glb (Universal Animation Library de Quaternius, CC0, pasados al esqueleto Mixamo con scripts/retarget-ual.mjs). */
type Clip = 'Idle' | 'Walk' | 'Run' | 'Sprint' | 'JumpStart' | 'JumpLoop' | 'JumpLand' | 'CrouchIdle' | 'CrouchWalk' | 'Roll' | 'SwimIdle' | 'Swim' | 'Interact' | 'Dance';
const ONCE: Clip[] = ['JumpStart', 'JumpLand', 'Roll', 'Interact'];
/** Paso, carrera y esprint son un solo movimiento continuo (`Gait`): se mezclan según la velocidad con la zancada sincronizada. */
type State = Clip | 'Gait';
/** `stride`: metros que se avanza en un ciclo por metro de pierna (medido en el pie de apoyo), para que los pies no patinen; `rate`: ciclos por segundo naturales; `phase`: desfase del ciclo. */
const GAIT: { clip: Clip; stride: number; rate: number; phase: number }[] = [
  { clip: 'Walk', stride: 1.6, rate: 0.85, phase: 0 },
  { clip: 'Run', stride: 6.27, rate: 1.05, phase: 0 },
  { clip: 'Sprint', stride: 7.2, rate: 1.5, phase: 0 },
];
/** metros por segundo del paso agachado, por metro de pierna */
const CROUCH_STRIDE = 0.82;
/** velocidad (m/s) que equivale a Motion.speed = 1 */
export const FULL_SPEED = 5.5;
/** holgura de la ropa (cm) sobre la piel y sobre la prenda de debajo: al afinar el cuerpo quedaban casi pegadas y asomaba la de abajo */
const LAYER: Record<string, number> = { Bottom: 0.9, Top: 2.1, Shoes: 0.6, Outfit: 0.8, 'Top.003': 3 };
/** y lo que se mete la piel que va por dentro de esas prendas */
const TUCK: Record<string, number> = { Bottom: -0.6, Top: -0.25 };
/** piezas pequeñas que no proyectan sombra */
const NO_SHADOW = new Set(['Eyes', 'EyeBrow', 'Nose', 'Earring', 'Face', 'Glasses', 'FacialHair']);

/**
 * Avatar modular: un esqueleto Mixamo compartido y piezas SkinnedMesh intercambiables.
 * Portado a three "a pelo" desde r3f-ultimate-character-configurator (Wawa Sensei).
 */
export class Avatar {
  /** raíz que se coloca y orienta en el mundo (pies en el origen) */
  readonly root = new THREE.Group();
  private armature = new THREE.Group();
  private skeleton!: THREE.Skeleton;
  private body!: BodyRig;
  private shape = '';
  private drive = new THREE.Object3D();
  /** geometrías con las medidas puestas, por pieza original */
  private baked = new Map<string, THREE.BufferGeometry>();
  private mixer!: THREE.AnimationMixer;
  /** a dos caras, como la ropa: las piezas traen costuras sin soldar y, al estirarlas, se vería el fondo por las rendijas */
  private skin = new THREE.MeshStandardMaterial({ color: SKIN_COLORS[1], roughness: 0.9, side: THREE.DoubleSide });
  private heroMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
  private slots = new Map<string, THREE.Group>();
  private cache = new Map<string, Promise<THREE.Group>>();
  private bones: Record<string, THREE.Object3D> = {};
  private config: AvatarConfig = defaultConfig();
  private applying = Promise.resolve();
  /** puntero a la última petición de apply (descarta las obsoletas) */
  private ticket = 0;
  /** acciones de Moves.glb; vacío si no cargó (se usa entonces el balanceo procedural) */
  private acts = new Map<Clip, THREE.AnimationAction>();
  private curName: State | null = null;
  /** peso de cada movimiento y velocidad (1/s) a la que se funden */
  private mix = new Map<State, number>();
  private fade = 5;
  /** momento de la zancada (0–1) y mezcla de paso (0), carrera (1) y esprint (2) */
  private phase = 0;
  private gait = 0;
  private idleW = 0;
  private wasAir = false;
  /** acción de una sola vez que manda hasta que termina (salto, aterrizaje, voltereta) */
  private once: Clip | null = null;
  get animated() { return this.acts.size > 0; }

  static async create(): Promise<Avatar> {
    const a = new Avatar();
    await a.init();
    return a;
  }

  private async init() {
    this.heroMat.defines = { ...this.heroMat.defines, TOON_FLAT: '' }; // luz más plana y de borde nítido (world/toon.ts)
    const [armGltf, moves] = await Promise.all([
      file('Armature'),
      file('Moves').catch((e) => { console.warn('avatar: sin Moves.glb, uso la pose de Poses.glb', e); return null; }),
    ]);
    // Poses.glb (211 KB) solo hace falta si no llegaron las animaciones
    const poses = moves ? null : await file('Poses').catch(() => null);
    const arm = armGltf.scene; // copia propia de este avatar: los huesos se mueven aquí
    const hips = arm.getObjectByName('mixamorigHips');
    const plane = arm.getObjectByName('Plane') as THREE.SkinnedMesh | undefined;
    if (!hips || !plane) throw new Error('Armature.glb sin Hips o Plane');
    this.body = new BodyRig(plane.skeleton.bones, plane.skeleton.boneInverses);
    this.skeleton = new THREE.Skeleton(plane.skeleton.bones, this.body.inverses);
    this.armature.rotation.x = Math.PI / 2; // el rig viene de Blender (Z arriba), en centímetros
    this.armature.scale.setScalar(0.01);
    this.armature.add(hips);
    this.drive.name = DRIVE;
    this.root.add(this.armature, this.drive);
    this.root.updateMatrixWorld(true);

    for (const b of this.skeleton.bones) this.bones[b.name] = b;
    for (const s of ['Left', 'Right']) this.clavicle[s] = this.bones[`mixamorig${s}Shoulder`].quaternion.clone();
    for (const n of TOUCHED) { const o = this.bones[`mixamorig${n}`]; this.clean.push([o, o.quaternion.clone()]); }
    for (const o of this.extra) { const p = HERO_BONES.find(([n]) => n === o.name)![1]; this.bones[p].add(o); }
    this.drive.position.copy(hips.position);
    this.setBody(cleanBody(this.config.body));

    // animaciones (poses): descartamos pistas de huesos que no existen en este esqueleto
    this.mixer = new THREE.AnimationMixer(this.root);
    for (const c of moves?.animations ?? []) {
      const tracks = this.usable(c);
      const a = this.mixer.clipAction(new THREE.AnimationClip(c.name, c.duration, tracks));
      if (ONCE.includes(c.name as Clip)) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
      this.acts.set(c.name as Clip, a);
    }
    this.mixer.addEventListener('finished', (e) => { if (this.once && e.action === this.acts.get(this.once)) this.once = null; });
    const idle = poses ? poses.animations.find((c) => c.name === 'Idle') ?? poses.animations[0] : undefined;
    if (this.acts.size) this.play('Idle', 0);
    else if (idle) {
      const tracks = this.usable(idle);
      this.mixer.clipAction(new THREE.AnimationClip('Idle', idle.duration, tracks)).play();
    }
  }

  /** Pistas del clip que sirven aquí: giros de huesos que existen y la cadera (a través de DRIVE); el largo de los huesos lo ponen las medidas del cuerpo. */
  private usable(c: THREE.AnimationClip): THREE.KeyframeTrack[] {
    return c.tracks.filter((t) => this.root.getObjectByName(t.name.split('.')[0])).flatMap((t) => {
      if (t.name.endsWith('.quaternion')) return [t];
      if (t.name !== 'mixamorigHips.position') return [];
      const h = t.clone(); h.name = `${DRIVE}.position`;
      return [h];
    });
  }

  /** Cambia las medidas del cuerpo: rehace el esqueleto y las piezas puestas. */
  private setBody(b: BodyShape) {
    const key = JSON.stringify(b);
    if (key === this.shape) return;
    this.shape = key;
    this.body.set(b);
    this.placeBones();
    const old = [...this.baked.values()];
    this.baked.clear();
    for (const g of this.slots.values()) for (const m of g.children as THREE.SkinnedMesh[]) if (m.userData.fit) m.geometry = this.fit(...m.userData.fit as Parameters<Avatar['fit']>);
    for (const g of old) g.dispose();
  }

  private placeBones() {
    this.skeleton.bones.forEach((o, i) => { if (o.name !== 'mixamorigHips') o.position.copy(this.body.local[i]); });
    this.armature.scale.setScalar(0.01 * this.body.scale);
  }

  /** Cambia solo las medidas, al momento (el editor lo llama mientras se arrastra un control). */
  reshape(b: BodyShape) {
    const hero = this.config.hero, mesh = this.slots.get('Hero')?.children[0] as THREE.SkinnedMesh | undefined;
    if (hero) { hero.body = { ...b }; if (mesh) this.fitHero(mesh, hero); return; }
    this.config.body = { ...b };
    this.setBody(cleanBody(b));
  }

  private fit(src: THREE.BufferGeometry, puff: number, legPuff: number): THREE.BufferGeometry {
    const key = `${src.uuid} ${puff} ${legPuff}`;
    let g = this.baked.get(key);
    if (!g) { g = this.body.bake(src, puff, legPuff); this.baked.set(key, g); }
    return g;
  }

  /** Carga (con caché) la pieza `file` y devuelve su escena. */
  private part(name: string): Promise<THREE.Group> {
    let p = this.cache.get(name);
    if (!p) {
      p = file(name).then((g) => g.scene);
      this.cache.set(name, p);
    }
    return p;
  }

  /** Aplica una configuración: carga las piezas que faltan y recompone el cuerpo. */
  apply(config: AvatarConfig): Promise<void> {
    this.config = structuredClone(config);
    const mine = ++this.ticket;
    this.applying = this.applying.then(() => this.build(mine)).catch((e) => console.warn('avatar:', e));
    return this.applying;
  }

  /** Altura del personaje (m). */
  get height() { return heightOf(this.config); }

  /** huesos propios de los aventureros: falda y gesto */
  private extra = HERO_BONES.map(([n]) => { const o = new THREE.Bone(); o.name = n; return o; });
  private skirt = this.extra.slice(0, HERO_SKIRT.length);
  private soft = new Soft(this.extra);

  private clearSlots() {
    for (const [k, g] of this.slots) {
      this.armature.remove(g);
      if (k === 'Hero') { const m = g.children[0] as THREE.SkinnedMesh; m.geometry.dispose(); (m.userData.hero as HeroMesh).geo.dispose(); m.skeleton.dispose(); }
    }
    this.slots.clear();
  }

  /** Un aventurero: una sola malla sobre los mismos huesos, con su propia postura de enlace y los colores de cada zona. */
  private async buildHero(mine: number, hero: HeroConfig) {
    const scene = await this.part(HERO_FILE[hero.age]);
    if (mine !== this.ticket) return;
    let src: THREE.SkinnedMesh | undefined;
    scene.traverse((o) => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) src = o as THREE.SkinnedMesh; });
    if (!src) throw new Error('aventurero sin malla');
    this.clearSlots();
    const geo = new THREE.BufferGeometry(), zones = src.geometry.attributes._zone, names = Object.keys(HERO_ZONES) as Zone[];
    for (const k in src.geometry.attributes) if (k !== '_zone') geo.setAttribute(k, src.geometry.attributes[k]);
    geo.setIndex(src.geometry.index);
    // color de su zona, oscurecido donde una pieza tapa a otra
    const tint = names.map((n) => new THREE.Color(heroColor(hero, n))), rgb = new Float32Array(zones.count * 3);
    for (let i = 0; i < zones.count; i++) { const c = tint[zones.getX(i)], s = zones.getY(i) / 255; rgb.set([c.r * s, c.g * s, c.b * s], i * 3); }
    geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
    // la pintura y el relieve van en texturas; el color de la zona se multiplica por ellas
    const own = src.material as THREE.MeshStandardMaterial, mat = this.heroMat;
    mat.map = own.map; mat.normalMap = own.normalMap; mat.normalScale.copy(own.normalScale); mat.color.setScalar(own.map ? PAINT_GAIN : 1); mat.needsUpdate = true;
    for (const t of [mat.map, mat.normalMap]) if (t) t.anisotropy = 8;
    const mesh = new THREE.SkinnedMesh(geo, mat), sk = src.skeleton;
    // los índices de hueso del archivo siguen el orden de Armature.glb, el mismo que el de este esqueleto; detrás van los de la falda
    const extra = this.extra.filter((b) => sk.bones.some((x) => x.name === b.name)), all: THREE.Object3D[] = [...this.skeleton.bones, ...extra], hang = extra.map((b) => all.indexOf(b.parent as THREE.Object3D));
    const inv = all.map((b) => sk.boneInverses[sk.bones.findIndex((x) => x.name === b.name)]);
    if (inv.some((m) => !m)) throw new Error('aventurero con otro esqueleto');
    mesh.skeleton = new THREE.Skeleton(all as THREE.Bone[], inv.map((m) => m.clone()));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.userData.hero = { geo, inv, extra, hang } satisfies HeroMesh;
    this.fitHero(mesh, hero);
    const g = new THREE.Group();
    g.add(mesh);
    this.slots.set('Hero', g);
    this.armature.add(g);
  }

  /** Pone a la malla del aventurero las medidas del editor (sin cambios, se queda tal como está modelada). */
  private fitHero(mesh: THREE.SkinnedMesh, hero: HeroConfig) {
    const { geo, inv, extra, hang } = mesh.userData.hero as HeroMesh, old = mesh.geometry;
    const r = this.body.hero(geo, inv, cleanHeroBody(hero.body), { ...HERO_BUILD[hero.age], height: heroHeight(hero) }, hang);
    this.shape = ''; // al volver a las piezas hay que rehacer el esqueleto
    this.placeBones();
    extra.forEach((o, i) => o.position.copy(r.extra[i]));
    mesh.geometry = r.geometry;
    mesh.skeleton.boneInverses.forEach((m, i) => m.copy(r.inverses[i]));
    if (old !== geo && old !== mesh.geometry) old.dispose();
  }

  private async build(mine: number) {
    const cfg = this.config;
    if (cfg.hero) return this.buildHero(mine, cfg.hero);
    // piezas bloqueadas por otras (disfraces, calabaza…)
    const locked = new Set<string>();
    for (const c of CATEGORIES) {
      const idx = cfg.parts[c.name];
      if (idx != null) for (const l of LOCKS[c.files[idx]] ?? []) locked.add(l);
    }
    if (this.slots.has('Hero')) {
      // el aventurero se queda hasta tener todas las piezas: si no, se vería el cuerpo a medio montar
      await Promise.all(CATEGORIES.map((c) => { const i = cfg.parts[c.name]; return i == null || locked.has(c.name) ? null : this.part(c.files[i]); }));
      if (mine !== this.ticket) return;
      this.clearSlots();
    }
    this.setBody(cleanBody(cfg.body));
    const skinColor = cfg.colors.Head ?? SKIN_COLORS[1];
    this.skin.color.set(skinColor);

    for (const c of CATEGORIES) {
      const idx = cfg.parts[c.name];
      const old = this.slots.get(c.name);
      if (old) { this.armature.remove(old); this.slots.delete(c.name); }
      if (idx == null || locked.has(c.name)) continue;
      const scene = await this.part(c.files[idx]);
      if (mine !== this.ticket) return; // llegó una configuración más nueva
      const group = new THREE.Group();
      const color = cfg.colors[c.name];
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const src = m.material as THREE.Material;
        let material: THREE.Material = src;
        if (src.name.includes('Skin_')) material = this.skin;
        else if (src.name.includes('Color_')) {
          material = src.clone(); material.side = THREE.DoubleSide;
          if (color) (material as THREE.MeshStandardMaterial).color.set(color);
        }
        const puff = material === this.skin ? TUCK[c.name] ?? 0 : LAYER[c.files[idx]] ?? LAYER[c.name] ?? 0;
        // el vestido trae también sus muslos: con pantalón debajo se esconden para que no asomen por él
        // y la falda de volantes va por fuera de la camiseta
        const under = c.name === 'Top' && (material === this.skin ? this.config.parts.Bottom != null : this.config.parts.Bottom === 2);
        const fit = [refine(m.geometry, this.body, c.name === 'Top' && material !== this.skin), puff, under ? -3 : puff] as const;
        const sm = new THREE.SkinnedMesh(this.fit(...fit), material);
        sm.userData.fit = fit;
        sm.skeleton = this.skeleton;
        sm.castShadow = !NO_SHADOW.has(c.name); // ojos, cejas, nariz… no cambian la sombra y cada pieza es otra llamada en la pasada de sombras
        sm.receiveShadow = true;
        sm.frustumCulled = false;
        group.add(sm);
      });
      this.slots.set(c.name, group);
      this.armature.add(group);
    }
  }

  getConfig(): AvatarConfig { return structuredClone(this.config); }

  /* ---------- animación ---------- */
  private _pw = new THREE.Quaternion();
  private _gq = new THREE.Quaternion();
  private _q = new THREE.Quaternion();
  private _axis = new THREE.Vector3();

  /** Rotación en el mundo del esqueleto (armature) y del avatar: no cambian mientras se aplican los giros de un fotograma. */
  private _armQ = new THREE.Quaternion();

  /** Rotación en el mundo de `o`: producto de las rotaciones locales (la escala es uniforme y no la afecta). */
  private worldQuat(o: THREE.Object3D, out: THREE.Quaternion): THREE.Quaternion {
    if (!o.parent) return out.copy(o.quaternion);
    return this.worldQuat(o.parent, out).multiply(o.quaternion);
  }

  /** Igual, pero sin subir por encima del armature: su rotación ya está calculada en `_armQ`. */
  private boneWorldQuat(o: THREE.Object3D, out: THREE.Quaternion): THREE.Quaternion {
    if (o === this.armature || !o.parent) return out.copy(this._armQ);
    return this.boneWorldQuat(o.parent, out).multiply(o.quaternion);
  }

  /**
   * Gira un hueso `angle` radianes alrededor de un eje del personaje (por defecto, su derecha), en ejes del mundo.
   * Antes se leían las matrices del mundo con getWorldQuaternion (que recorre y recompone la jerarquía entera en cada llamada, ~10 por avatar y fotograma);
   * ahora basta multiplicar las rotaciones locales de la cadena de huesos, que son 5–6 productos.
   */
  private swing(name: string, angle: number, local = AXIS_X) {
    const bone = this.bones[name];
    if (!bone?.parent) return;
    this.boneWorldQuat(bone.parent, this._pw);
    this._axis.copy(local).applyQuaternion(this._gq);
    this._q.setFromAxisAngle(this._axis, angle);
    bone.quaternion.premultiply(this._pw).premultiply(this._q);
    this._pw.invert();
    bone.quaternion.premultiply(this._pw);
  }

  /** Pasa a `name` fundiendo en `fade` segundos. `from` es el punto del clip por el que empieza. */
  private play(name: State, fade = 0.2, from = 0) {
    if (name === this.curName) return;
    this.fade = fade > 0 ? 1 / fade : 1e6;
    if (name === 'Gait') { if (!this.mix.get('Gait')) { this.phase = 0; this.gait = 0; } }
    else {
      const a = this.acts.get(name);
      if (!a) return;
      // un bucle que aún se está desvaneciendo (p. ej. volver a Idle al instante) sigue donde iba: reiniciarlo haría saltar la pose
      if (ONCE.includes(name as Clip) || (this.mix.get(name) ?? 0) < 0.05) { a.reset(); a.time = from; }
      a.play();
    }
    if (!this.mix.has(name)) this.mix.set(name, this.mix.size ? 0 : 1);
    this.curName = name;
  }

  /** Avanza la zancada a la velocidad real: el largo del paso sale de la mezcla y la cadencia, de lo que haga falta para no patinar. */
  private stride(dt: number, v: number, sprint: boolean) {
    const leg = this.body.legLen, speed = (i: number) => GAIT[i].stride * GAIT[i].rate * leg;
    // punto de la mezcla cuya velocidad natural es la actual (entre paso y carrera crecen a la vez zancada y cadencia)
    let want = 0;
    if (v > speed(0)) {
      const [a, b] = GAIT, dl = b.stride - a.stride, dr = b.rate - a.rate, A = dl * dr, B = a.stride * dr + a.rate * dl, C = a.stride * a.rate - v / leg;
      want = Math.min(1, (-B + Math.sqrt(B * B - 4 * A * C)) / (2 * A));
    }
    if (sprint && v > speed(1)) want = 1 + THREE.MathUtils.clamp((v - speed(1)) / (speed(2) - speed(1)), 0, 1);
    this.gait += (want - this.gait) * (1 - Math.exp(-12 * dt));
    const i = this.gait > 1 ? 1 : 0, f = this.gait - i;
    const len = THREE.MathUtils.lerp(GAIT[i].stride, GAIT[i + 1].stride, f) * leg;
    // la cadencia sale de la velocidad real para que el pie apoyado no resbale. Solo mientras se anda de verdad hay un mínimo
    // (para que un paso muy lento no parezca a cámara lenta); al frenar, la zancada se para con el cuerpo y el pie queda plantado
    const lo = this.curName === 'Gait' ? 0.35 : 0;
    this.phase = (this.phase + dt * THREE.MathUtils.clamp(v / len, lo, 3.2)) % 1;
  }

  /** Reparte los pesos entre los clips y avanza el mezclador. */
  private blend(dt: number) {
    let sum = 0;
    for (const [k, w] of this.mix) {
      const n = THREE.MathUtils.clamp(w + (k === this.curName ? 1 : -1) * this.fade * dt, 0, 1);
      if (n === 0 && k !== this.curName) { this.mix.delete(k); if (k !== 'Gait') this.acts.get(k)!.stop(); } else { this.mix.set(k, n); sum += n; }
    }
    for (const [k, w] of this.mix) if (k !== 'Gait') this.acts.get(k)!.setEffectiveWeight(sum ? w / sum : 1);
    this.idleW = sum ? (this.mix.get('Idle') ?? 0) / sum : 0;
    const g = sum ? (this.mix.get('Gait') ?? 0) / sum : 0;
    GAIT.forEach((x, i) => {
      const a = this.acts.get(x.clip); if (!a) return;
      const w = g * Math.max(0, 1 - Math.abs(this.gait - i));
      if (w <= 0) { if (a.isRunning()) a.stop(); return; }
      if (!a.isRunning()) a.reset().play();
      a.setEffectiveWeight(w); a.timeScale = 0;
      a.time = ((this.phase + x.phase) % 1) * a.getClip().duration;
    });
    // three no reescribe las pistas que no cambian de un fotograma a otro: antes de avanzar se quitan los retoques del anterior para que no se acumulen
    for (const [o, q] of this.clean) o.quaternion.copy(q);
    this.mixer.update(dt);
    for (const [o, q] of this.clean) q.copy(o.quaternion);
  }
  private clean: [THREE.Object3D, THREE.Quaternion][] = [];

  /** Elige el clip según el movimiento. */
  private pick(m: Motion) {
    const k = m.speed;
    if (m.roll) { m.roll = 0; this.once = 'Roll'; this.play('Roll', 0.1, 0.05); this.acts.get('Roll')!.timeScale = 1.35; }
    if (m.airborne && !m.swimming) {
      if (!this.wasAir) { this.once = 'JumpStart'; this.play('JumpStart', 0.08, 0.04); this.acts.get('JumpStart')!.timeScale = 1.6; }
      else if (this.once !== 'JumpStart' && this.once !== 'Roll') this.play('JumpLoop', 0.25);
      this.wasAir = true;
      return;
    }
    if (this.wasAir) {
      this.wasAir = false;
      if (this.once !== 'Roll') { this.once = k > 0.3 ? null : 'JumpLand'; if (this.once) { this.play('JumpLand', 0.08, 0.05); this.acts.get('JumpLand')!.timeScale = 1.5; } }
    }
    // la voltereta termina sola; el aterrizaje se corta si ya echas a andar
    if (this.once === 'Roll') return;
    if (this.once === 'JumpLand' && k < 0.15) return;
    this.once = null;
    let want: State, rate = 1;
    const v = k * FULL_SPEED, leg = this.body.legLen;
    if (m.swimming) { want = k > 0.12 ? 'Swim' : 'SwimIdle'; rate = 0.7 + k * 0.6; }
    else if (m.crouch) { want = k > 0.06 ? 'CrouchWalk' : 'CrouchIdle'; if (k > 0.06) rate = THREE.MathUtils.clamp(v / (CROUCH_STRIDE * leg), 0.6, 2.6); }
    else want = k < 0.06 ? 'Idle' : 'Gait';
    // al arrancar, la pose de reposo se quita deprisa: mientras pesa, sus pies quietos se arrastran con el cuerpo
    this.play(want, want === 'Idle' ? 0.3 : 0.12);
    if (want !== 'Gait') this.acts.get(want)!.timeScale = rate;
  }

  /* ---------- cuerpo sobre el clip: cadera, inclinación y apoyo de los pies ---------- */
  private lean = 0; private bank = 0; private look = 0;
  private feet = { on: 0, l: 0, r: 0, pl: 0, pr: 0, drop: 0 };
  private _h = new THREE.Vector3(); private _k = new THREE.Vector3(); private _f = new THREE.Vector3(); private _t = new THREE.Vector3();
  private _d = new THREE.Vector3(); private _n = new THREE.Vector3(); private _v = new THREE.Vector3();
  private _qh = new THREE.Quaternion(); private _qk = new THREE.Quaternion(); private _qf = new THREE.Quaternion();

  /** Coloca la cadera del clip a la altura de las piernas actuales (ejes del esqueleto: −z es arriba, y es delante). */
  private placeHips() {
    const d = this.drive.position, b = this.body, hips = this.bones.mixamorigHips;
    hips.position.set(d.x * b.legK, d.y * b.legK, -b.hipHeight(-d.z));
  }

  /** Posiciones de cadera, rodilla y tobillo de una pierna en los ejes del esqueleto (cm), sin recorrer toda la jerarquía. */
  private leg(side: 'Left' | 'Right') {
    const hips = this.bones.mixamorigHips, up = this.bones[`mixamorig${side}UpLeg`], lo = this.bones[`mixamorig${side}Leg`], ft = this.bones[`mixamorig${side}Foot`];
    this._h.copy(up.position).applyQuaternion(hips.quaternion).add(hips.position);
    this._qh.copy(hips.quaternion).multiply(up.quaternion);
    this._k.copy(lo.position).applyQuaternion(this._qh).add(this._h);
    this._qk.copy(this._qh).multiply(lo.quaternion);
    this._f.copy(ft.position).applyQuaternion(this._qk).add(this._k);
    this._qf.copy(this._qk).multiply(ft.quaternion);
  }

  /** Los clips traen el empeine 9° levantado respecto a la punta (el tobillo de origen era más alto): se endereza el pie y se deja la punta como estaba. */
  private flattenFeet() {
    for (const s of ['Left', 'Right']) {
      const f = this.bones[`mixamorig${s}Foot`], t = this.bones[`mixamorig${s}ToeBase`];
      this._q.setFromAxisAngle(AXIS_X, FOOT_FIX); // la x del pie es −x del personaje
      f.quaternion.multiply(this._q);
      t.quaternion.premultiply(this._q.invert());
    }
  }

  /** De pie: el clip de reposo viene con las piernas muy abiertas, en guardia; se juntan los pies y se estiran las rodillas. */
  private stance(w: number) {
    if (w < 0.01) return;
    const hips = this.bones.mixamorigHips, t = this._stance;
    let lift = Infinity;
    for (const [i, side] of (['Left', 'Right'] as const).entries()) {
      this.leg(side);
      const dx = -0.5 * this._f.x * w, dz = -0.6 * this._f.y * w;
      t[i].set(dx, dz);
      const reach = (this.bones[`mixamorig${side}Leg`].position.length() + this.bones[`mixamorig${side}Foot`].position.length()) * 0.988;
      const hx = this._f.x + dx - this._h.x, hy = this._f.y + dz - this._h.y;
      lift = Math.min(lift, Math.sqrt(Math.max(0, reach * reach - hx * hx - hy * hy)) - (this._f.z - this._h.z));
    }
    hips.position.z -= lift * w;
    this.plant('Left', -lift * w, 0, t[0].x, t[0].y);
    this.plant('Right', -lift * w, 0, t[1].x, t[1].y, 0.42 * w);
    // y los brazos caen junto al cuerpo en vez de quedarse atrás y abiertos
    for (const [side, k] of [['Left', -1], ['Right', 1]] as const) {
      this.swing(`mixamorig${side}Arm`, -0.22 * w);
      this.swing(`mixamorig${side}Arm`, 0.19 * k * w, AXIS_Z);
      this.swing(`mixamorig${side}ForeArm`, 0.12 * w);
    }
  }
  private _stance = [new THREE.Vector2(), new THREE.Vector2()];

  /** Mueve el tobillo (`dy` arriba, `dx` a su izquierda, `dz` adelante; cm) doblando la rodilla (dos huesos) y gira el pie: `pitch` con la pendiente, `yaw` la punta. `open`: la rodilla va hacia delante y abierta hacia fuera. */
  private plant(side: 'Left' | 'Right', dy: number, pitch: number, dx = 0, dz = 0, yaw = 0, open = 0) {
    this.leg(side);
    const { _h: h, _k: k, _f: f, _t: t, _d: d, _n: n, _v: v } = this;
    const hips = this.bones.mixamorigHips, up = this.bones[`mixamorig${side}UpLeg`], lo = this.bones[`mixamorig${side}Leg`], ft = this.bones[`mixamorig${side}Foot`];
    const a = lo.position.length(), b = ft.position.length();
    t.copy(f); t.x += dx; t.y += dz; t.z -= dy;
    d.subVectors(t, h);
    const len = THREE.MathUtils.clamp(d.length(), Math.abs(a - b) + 1, (a + b) * 0.998);
    d.normalize(); t.copy(h).addScaledVector(d, len);
    if (open) n.set(side === 'Left' ? open : -open, 1, 0); else n.subVectors(k, h);
    n.addScaledVector(d, -n.dot(d));
    if (n.lengthSq() < 1) n.set(0, 1, 0).addScaledVector(d, -d.y); // pierna recta: la rodilla dobla hacia delante
    n.normalize();
    const c = THREE.MathUtils.clamp((a * a + len * len - b * b) / (2 * a * len), -1, 1);
    const knee = n.multiplyScalar(a * Math.sqrt(1 - c * c)).addScaledVector(d, a * c).add(h);
    // muslo
    v.subVectors(k, h).normalize(); d.subVectors(knee, h).normalize();
    this._qh.premultiply(this._q.setFromUnitVectors(v, d));
    up.quaternion.copy(this._pw.copy(hips.quaternion).invert().multiply(this._qh));
    // espinilla
    v.copy(ft.position).applyQuaternion(this._qk.copy(this._qh).multiply(lo.quaternion)).normalize(); d.subVectors(t, knee).normalize();
    this._qk.premultiply(this._q.setFromUnitVectors(v, d));
    lo.quaternion.copy(this._pw.copy(this._qh).invert().multiply(this._qk));
    // el pie conserva su giro, más la pendiente
    this._qf.premultiply(this._q.setFromAxisAngle(AXIS_X, pitch));
    if (yaw) this._qf.premultiply(this._q.setFromAxisAngle(AXIS_Z, -yaw));
    ft.quaternion.copy(this._pw.copy(this._qk).invert().multiply(this._qf));
  }

  /** Apoya cada pie en su trozo de suelo: en cuestas y escalones la cadera baja y la rodilla de arriba se dobla. */
  private ground(dt: number, m: Motion) {
    const s = this.feet, e = 1 - Math.exp(-14 * dt), cm = 1 / this.armature.scale.x;
    const want = m.ground && !m.swimming && !m.airborne && this.once !== 'Roll' ? 1 : 0;
    s.on += (want - s.on) * (1 - Math.exp(-10 * dt));
    if (s.on < 0.01 || !m.ground) { s.l = s.r = s.pl = s.pr = s.drop = 0; return; }
    if (want) {
      const probe = (side: 'Left' | 'Right') => {
        this.leg(side);
        const x = this._f.x / cm, z = this._f.y / cm;
        const y = m.ground!(x, z), y2 = m.ground!(x, z + 0.16);
        this._v.set(THREE.MathUtils.clamp(y, -0.28, 0.28), THREE.MathUtils.clamp(-Math.atan2(y2 - y, 0.16), -0.5, 0.5), 0);
      };
      probe('Left'); s.l += (this._v.x - s.l) * e; s.pl += (this._v.y - s.pl) * e;
      probe('Right'); s.r += (this._v.x - s.r) * e; s.pr += (this._v.y - s.pr) * e;
      s.drop += (Math.min(0, s.l, s.r) - s.drop) * e;
    }
    if (Math.max(Math.abs(s.l), Math.abs(s.r)) < 0.006) return; // suelo llano: vale el clip tal cual
    this.bones.mixamorigHips.position.z -= s.drop * s.on * cm;
    this.plant('Left', (s.l - s.drop) * s.on * cm, s.pl * s.on);
    this.plant('Right', (s.r - s.drop) * s.on * cm, s.pr * s.on);
  }

  /** El tronco se adelanta al arrancar, se echa atrás al frenar y se inclina hacia dentro en las curvas; la cabeza mira antes hacia donde gira. */
  private inertia(dt: number, m: Motion) {
    const c = THREE.MathUtils.clamp, e = 1 - Math.exp(-7 * dt), on = m.swimming || m.airborne || this.once === 'Roll' ? 0 : 1;
    const turn = m.turn ?? 0, k = Math.min(1, m.speed);
    this.lean += (c((m.accel ?? 0) * 0.012, -0.16, 0.2) * on - this.lean) * e;
    this.bank += (c(-turn * 0.05 * k, -0.2, 0.2) * on - this.bank) * e;
    this.look += (c(turn * 0.09, -0.4, 0.4) * on - this.look) * e;
    if (Math.abs(this.lean) > 0.002) { this.swing('mixamorigSpine', this.lean * 0.6); this.swing('mixamorigSpine1', this.lean * 0.4); this.swing('mixamorigNeck', -this.lean * 0.5); }
    if (Math.abs(this.bank) > 0.002) { this.swing('mixamorigSpine', this.bank * 0.6, AXIS_Z); this.swing('mixamorigSpine2', this.bank * 0.4, AXIS_Z); this.swing('mixamorigNeck', -this.bank * 0.7, AXIS_Z); }
    if (Math.abs(this.look) > 0.002) { this.swing('mixamorigSpine2', this.look * 0.35, AXIS_Y); this.swing('mixamorigHead', this.look * 0.65, AXIS_Y); }
  }

  /** Los aventureros tienen el hombro redondo y de una pieza con la túnica: la clavícula se mueve menos que en el clip y el brazo conserva su dirección. */
  private shrug() {
    for (const s of ['Left', 'Right']) {
      const c = this.bones[`mixamorig${s}Shoulder`], a = this.bones[`mixamorig${s}Arm`];
      this._q.copy(c.quaternion);
      c.quaternion.slerp(this.clavicle[s], 0.75);
      a.quaternion.premultiply(this._q.premultiply(this._pw.copy(c.quaternion).invert()));
    }
  }
  private clavicle: Record<string, THREE.Quaternion> = {};

  /* ---------- objetos en las manos ---------- */
  /** se crea la primera vez que coge algo */
  grip: Grip | null = null;
  /** Giro de reposo de un hueso respecto a su padre, según la postura de enlace del esqueleto. */
  private bindLocal(name: string): THREE.Quaternion {
    let q = this.bind.get(name);
    if (!q) {
      const i = this.skeleton.bones.findIndex((b) => b.name === name), p = this.skeleton.bones.findIndex((b) => b === this.skeleton.bones[i].parent);
      const turn = (k: number) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(this.skeleton.boneInverses[k])); // ya invertido
      q = turn(p).multiply(turn(i).invert());
      this.bind.set(name, q);
    }
    return q;
  }
  private bind = new Map<string, THREE.Quaternion>();

  /** Flexiona las piernas sin mover los pies del sitio y echa el tronco hacia delante, para llegar a algo que está en el suelo. */
  private crouch(k: number) {
    if (k <= 0.001) return;
    const drop = this.body.legLen / this.armature.scale.x * 0.5 * k, hips = this.bones.mixamorigHips, back = drop * 0.3;
    hips.position.z += drop; hips.position.y -= back;
    this.plant('Left', drop, 0, 0, back, 0, 0.45); this.plant('Right', drop, 0, 0, back, 0, 0.45);
    this.swing('mixamorigSpine', 0.55 * k); this.swing('mixamorigSpine1', 0.35 * k); this.swing('mixamorigSpine2', 0.2 * k);
    this.swing('mixamorigNeck', -0.45 * k);
  }

  private hipAvg = NaN;
  private carry(h: Hold, dt: number) {
    // vaivén de la cadera al andar: el objeto sube y baja con el cuerpo
    const hip = -this.bones.mixamorigHips.position.z;
    this.hipAvg = Number.isNaN(this.hipAvg) ? hip : this.hipAvg + (hip - this.hipAvg) * (1 - Math.exp(-3 * dt));
    this.crouch(h.bend);
    // de pie con el peso delante, el tronco se echa un poco atrás
    const back = h.weight * (1 - h.bend) * 0.07;
    if (back > 0.001) this.swing('mixamorigSpine', -back);
    h.pose((hip - this.hipAvg) * this.armature.scale.x);
    this.grip ??= new Grip(this.bones, (n) => this.bindLocal(n));
    this.armature.updateWorldMatrix(true, false);
    const meshes = [...this.slots.values()].flatMap((g) => g.children as THREE.SkinnedMesh[]);
    // lo que falte para llegar lo pone la espalda, no los brazos estirados: los personajes de brazos cortos se inclinan más
    for (let i = 0, lean = 0; i < 6 && h.weight > 0 && lean < 0.8; i++) {
      const miss = this.grip.missing(h, this.armature, meshes) + 1;
      if (miss <= 0) break;
      const more = Math.min(0.3, miss * 0.022);
      lean += more;
      this.swing('mixamorigSpine', more * 0.5 * h.weight); this.swing('mixamorigSpine1', more * 0.5 * h.weight); this.swing('mixamorigNeck', -more * 0.4 * h.weight);
    }
    this.grip.apply(h, this.armature, meshes);
  }

  /** Los paños de la falda siguen a los muslos: cada mitad a su pierna y algo a la otra, para que la tela no se parta. */
  private sway() {
    const flex = (['Left', 'Right'] as const).map((s) => {
      this._v.copy(this.bones[`mixamorig${s}Leg`].position).applyQuaternion(this.bones[`mixamorig${s}UpLeg`].quaternion);
      return Math.atan2(this._v.z, -this._v.y); // hacia delante, en los ejes de la cadera
    });
    const c = THREE.MathUtils.clamp, D = Math.PI / 180;
    flex.forEach((own, i) => {
      const other = flex[1 - i], fwd = Math.max(own, other * 0.6), bwd = Math.min(own, other * 0.6);
      this.skirt[i].quaternion.setFromAxisAngle(AXIS_X, -c(fwd * 0.75 - 4 * D + Math.max(0, fwd - 45 * D) * 0.7, 4 * D, 125 * D));
      this.skirt[2 + i].quaternion.setFromAxisAngle(AXIS_X, -c(bwd * 0.75 + 3 * D, -60 * D, 0));
    });
  }

  update(dt: number, m: Motion) {
    this.grip?.restore();
    if (this.acts.size) { this.pick(m); this.stride(dt, m.speed * FULL_SPEED, !!m.sprint); this.blend(dt); }
    else this.mixer.update(dt);
    this.placeHips();
    // los giros leen las rotaciones locales (ya actualizadas por el mezclador), así que no hace falta recalcular las matrices del mundo aquí: el render lo hace una vez
    this.worldQuat(this.armature, this._armQ);
    this.worldQuat(this.root, this._gq);
    if (this.slots.has('Hero')) this.shrug();
    if (this.acts.size) { this.flattenFeet(); this.stance(this.idleW); this.inertia(dt, m); this.ground(dt, m); }
    if (m.wave && m.wave > 0.01 && this.acts.size) {
      this.swing('mixamorigRightArm', -2.6 * m.wave + Math.sin(m.t * 9) * 0.25 * m.wave);
      this.swing('mixamorigRightForeArm', -0.5 * m.wave + Math.sin(m.t * 9) * 0.45 * m.wave);
    }
    if (m.hold) { if (this.acts.size) this.carry(m.hold, dt); else m.hold.pose(0); } else this.hipAvg = NaN;
    if (this.slots.has('Hero')) { this.sway(); this.soft.update(dt, !!m.airborne); }
    if (this.acts.size) return; // con clips no hace falta el balanceo de abajo
    const k = Math.min(1, m.speed);
    this.phase += dt * (m.swimming ? 5.5 : 3 + 7 * k);
    const s = Math.sin(this.phase);
    if (m.wave && m.wave > 0.01) {
      this.swing('mixamorigRightArm', -2.6 * m.wave + Math.sin(m.t * 9) * 0.25 * m.wave);
      this.swing('mixamorigRightForeArm', -0.5 * m.wave + Math.sin(m.t * 9) * 0.45 * m.wave);
    }
    if (m.swimming) {
      // braza: brazos por encima de la cabeza alternando, patada corta
      this.swing('mixamorigLeftArm', -2.5 + s * 0.8 * (0.5 + k));
      this.swing('mixamorigRightArm', -2.5 - s * 0.8 * (0.5 + k));
      this.swing('mixamorigLeftUpLeg', s * 0.35);
      this.swing('mixamorigRightUpLeg', -s * 0.35);
      this.root.rotation.x += (0.9 - this.root.rotation.x) * Math.min(1, dt * 6);
    } else {
      const amp = 0.75 * k;
      this.swing('mixamorigLeftUpLeg', s * amp);
      this.swing('mixamorigRightUpLeg', -s * amp);
      this.swing('mixamorigLeftLeg', Math.max(0, -s) * amp * 1.3);
      this.swing('mixamorigRightLeg', Math.max(0, s) * amp * 1.3);
      this.swing('mixamorigLeftArm', -s * amp * 0.7);
      this.swing('mixamorigRightArm', s * amp * 0.7);
      this.swing('mixamorigLeftForeArm', -0.35 * k);
      this.swing('mixamorigRightForeArm', -0.35 * k);
      this.root.rotation.x += (0.06 * k - this.root.rotation.x) * Math.min(1, dt * 8);
    }
  }
}
