import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Avatar, FULL_SPEED } from './avatar';
import type { AvatarConfig } from './config';

/*
 * Escenario del selector de personaje: una escena propia con pedestal y luz de tres puntos. Los personajes entran corriendo, se suben al pedestal y saludan.
 * No sabe nada del DOM ni del renderer: quien la usa llama a `update`, coloca el encuadre con `frame` y dibuja `scene` con `camera`.
 */
export type Place = 'mirador' | 'templo' | 'hoguera';
/** `solo`: uno en el pedestal; `grupo`: los vecinos esperan detrás. */
export type Layout = 'solo' | 'grupo';

interface Look {
  sky: [string, string, string]; fog: [string, number, number]; hemi: [string, string, number];
  /** color, intensidad y posición de la luz principal, la de relleno y la de contorno */
  key: [string, number, number[]]; fill: [string, number, number[]]; rim: [string, number, number[]];
  ground: string; stone: string;
}
const LOOKS: Record<Place, Look> = {
  mirador: { sky: ['#3f86cf', '#f2a07c', '#ffd98f'], fog: ['#f0ad86', 14, 60], hemi: ['#ffe3d6', '#6d8a6a', 1.15], key: ['#ffdcae', 2.5, [-3.4, 2.6, 3.8]], fill: ['#9cc4ff', 0.7, [4, 2, 3]], rim: ['#ff9a5c', 3, [3, 2.6, -4]], ground: '#6f9a45', stone: '#a5957e' },
  templo: { sky: ['#071a22', '#0e3038', '#14444a'], fog: ['#0d2d35', 5, 19], hemi: ['#a9dfe2', '#16343a', 0.95], key: ['#fff0d0', 2.3, [-2.6, 3.2, 3.8]], fill: ['#4ad0d8', 0.7, [4, 1, 2]], rim: ['#58f0e6', 2.8, [2, 2.4, -4]], ground: '#22403f', stone: '#566b68' },
  hoguera: { sky: ['#0b1236', '#2a2f66', '#6a4a7a'], fog: ['#2c2c58', 7, 30], hemi: ['#8f9ae0', '#4a3a3a', 0.95], key: ['#ffbd7d', 2.6, [3, 1.9, 3.6]], fill: ['#6f8cff', 0.95, [-4, 3, 2]], rim: ['#9fb6ff', 2.6, [-3, 4, -4]], ground: '#4b6244', stone: '#77717f' },
};
const STEP = 0.16, R = 0.82;

/**
 * Color que, tras el tone mapping ACES de three, se ve como el pedido: cielo, sol y luces se pintan a mano y deben salir tal cual,
 * se dibuje directamente o con postprocesado (donde `toneMapped: false` no sirve).
 */
const ACES_IN = new THREE.Matrix3(0.59719, 0.35458, 0.04823, 0.076, 0.90834, 0.01566, 0.0284, 0.13383, 0.83777).invert();
const ACES_OUT = new THREE.Matrix3(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602).invert();
function untone(c: THREE.Color): THREE.Color {
  const v = new THREE.Vector3(Math.min(c.r, 0.94), Math.min(c.g, 0.94), Math.min(c.b, 0.94)).applyMatrix3(ACES_OUT);
  const solve = (y: number) => { const a = 1 - 0.983729 * y, b = 0.0245786 - 0.432951 * y, k = -(0.000090537 + 0.238081 * y); return (-b + Math.sqrt(b * b - 4 * a * k)) / (2 * a); };
  v.set(solve(v.x), solve(v.y), solve(v.z)).applyMatrix3(ACES_IN).multiplyScalar(0.6).max(new THREE.Vector3());
  return c.setRGB(v.x, v.y, v.z);
}

/** Números al azar repetibles: el escenario es siempre el mismo. */
function dice(seed: number) { return () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }; }

/** Un personaje en escena: va andando o corriendo hasta su sitio y luego mira al frente. */
class Actor {
  x = 0; z = 0; y = 0; yaw = 0; v = 0;
  tx = 0; tz = 0; face = 0;
  leaving = false; hello = 0; private greeted = false;
  constructor(readonly avatar: Avatar, readonly id: number) {}
  goto(x: number, z: number, face = 0) { this.tx = x; this.tz = z; this.face = face; }
  get far() { return Math.hypot(this.tx - this.x, this.tz - this.z); }
  greet() { this.greeted = false; }
  update(dt: number, t: number, main: boolean, turn: number) {
    const d = this.far, top = this.leaving ? 4.6 : 4;
    const want = d < 0.02 ? 0 : Math.min(top, d * 5 + 0.25);
    this.v += THREE.MathUtils.clamp(want - this.v, -22 * dt, 14 * dt);
    let to = this.face + (main ? turn : 0);
    if (d > 0.02) {
      const s = Math.min(d, this.v * dt); this.x += (this.tx - this.x) / d * s; this.z += (this.tz - this.z) / d * s;
      if (d > 0.14) to = Math.atan2(this.tx - this.x, this.tz - this.z);
    }
    const k = Math.atan2(Math.sin(to - this.yaw), Math.cos(to - this.yaw));
    const moving = d > 0.14; this.yaw += k * (1 - Math.exp(-dt * (moving ? 14 : 9)));
    const r = Math.hypot(this.x, this.z), floor = STEP * (1 - THREE.MathUtils.smoothstep(r, R - 0.05, R + 0.28));
    this.y = floor;
    if (main && !moving && !this.greeted) { this.greeted = true; this.hello = 1.9; }
    this.hello = Math.max(0, this.hello - dt);
    const wave = THREE.MathUtils.smoothstep(this.hello, 0, 0.35) * (1 - THREE.MathUtils.smoothstep(this.hello, 1.5, 1.9));
    const g = this.avatar.root; g.position.set(this.x, this.y, this.z); g.rotation.y = this.yaw;
    this.avatar.update(dt, { speed: this.v < 0.12 ? 0 : this.v / FULL_SPEED, swimming: false, t, wave, turn: moving ? THREE.MathUtils.clamp(k * 6, -4, 4) : 0, accel: 0 });
  }
}

export class Stage {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(26, 1, 0.1, 120);
  /** giro que pide el usuario al arrastrar (rad) y acercamiento (0–1) */
  turn = 0; zoom = 0;
  private decor = new THREE.Group();
  private lights = new THREE.Group();
  private fire: THREE.PointLight | null = null;
  private tick: ((t: number, dt: number) => void)[] = [];
  private actors: Actor[] = [];
  private pool: Avatar[] = [];
  private t = 0; private intro = 1; private aspect = 1; private free = 1; private tall = 1.7; private seen = 1.7;
  private dir = 1; private ticket = 0;
  layout: Layout = 'solo';
  /** luz principal, la que da sombra */
  key: THREE.DirectionalLight | null = null;

  constructor(place: Place, private shadows = 2048) {
    this.scene.add(this.decor, this.lights);
    this.setPlace(place);
  }

  /* ---------- personajes ---------- */
  /**
   * Saca a `list[i]`; `dir`: por qué lado entra. En grupo también coloca a los vecinos.
   * Los modelos se cargan antes de mover a nadie, así que nunca se ve el pedestal vacío.
   */
  async show(list: AvatarConfig[], i: number, dir = 1) {
    const mine = ++this.ticket; this.dir = dir;
    const n = list.length, ids = this.layout === 'solo' || n < 3 ? [i] : [i, (i + 1) % n, (i + n - 1) % n];
    const fresh: Actor[] = [];
    for (const id of ids) if (!this.actors.some((a) => a.id === id && !a.leaving)) {
      const av = this.pool.pop() ?? await Avatar.create();
      await av.apply(list[id]);
      fresh.push(new Actor(av, id));
      if (mine !== this.ticket) { this.pool.push(...fresh.map((a) => a.avatar)); return; }
    }
    const W = 1.35 + 2.2 * Math.max(0.5, this.aspect);
    for (const a of this.actors) if (!ids.includes(a.id) && !a.leaving) { a.leaving = true; a.goto(-dir * W, -0.9); }
    for (const a of fresh) {
      const first = !this.actors.length && a.id === i;
      a.x = first ? 0 : dir * W; a.z = first ? -3.4 : -0.9; a.yaw = first ? 0 : -dir * Math.PI / 2;
      a.avatar.root.visible = true; this.scene.add(a.avatar.root); this.actors.push(a);
    }
    const gap = Math.min(1.25, 0.35 + 0.65 * this.aspect), deep = this.aspect < 0.8 ? -2.1 : -1.25;
    for (const a of this.actors) {
      if (a.leaving) continue;
      if (a.id === i) { if (a.tx || a.tz || fresh.includes(a)) a.greet(); a.goto(0, 0); }
      else { const s = a.id === ids[1] ? 1 : -1; a.goto(s * gap, deep, -s * 0.35); }
    }
    this.tall = this.actors.find((a) => a.id === i && !a.leaving)?.avatar.height ?? 1.7;
    this.turn = 0;
  }
  /** Quita a todos (al cambiar de modelos). */
  clear() { for (const a of this.actors) { this.scene.remove(a.avatar.root); this.pool.push(a.avatar); } this.actors = []; this.ticket++; }
  replay() { this.intro = 1; }

  update(dt: number) {
    dt = Math.min(dt, 0.05); this.t += dt;
    const main = this.actors.find((a) => !a.leaving && a.tx === 0 && a.tz === 0);
    for (const a of [...this.actors]) {
      a.update(dt, this.t, a === main, this.turn);
      if (a.leaving && a.far < 0.1) { this.scene.remove(a.avatar.root); this.actors.splice(this.actors.indexOf(a), 1); this.pool.push(a.avatar); }
    }
    for (const f of this.tick) f(this.t, dt);
    this.intro = Math.max(0, this.intro - dt / 1.8);
    this.seen += (this.tall - this.seen) * (1 - Math.exp(-dt * 5));
    this.aim();
  }

  /** `dx`, `dy`: cuánto se aparta el personaje del centro del lienzo (fracción de su ancho y alto), para dejar sitio a los textos; `free`: parte del alto que le queda libre. */
  frame(w: number, h: number, dx = 0, dy = 0, free = 1) {
    this.free = free; this.aspect = w / h; this.camera.aspect = this.aspect;
    this.camera.setViewOffset(w, h, -dx * w, -dy * h, w, h);
  }

  private aim() {
    const e = this.intro * this.intro * (3 - 2 * this.intro), h = this.seen, near = this.zoom, half = Math.tan(THREE.MathUtils.degToRad(13));
    const fit = 1.42 * h / 2 / half / this.free, d = THREE.MathUtils.lerp(Math.max(fit, 0.62 / half / Math.max(this.aspect, 0.3) * 0.8), 0.42 * h / half / 1.15, near);
    const a = Math.sin(this.t * 0.25) * 0.05 + e * 0.9 * this.dir, y = STEP + THREE.MathUtils.lerp(h * 0.5, h * 0.84, near);
    this.camera.position.set(Math.sin(a) * (d + e * 5), y + 0.16 * h * (1 - near) + e * 2.2, Math.cos(a) * (d + e * 5));
    this.camera.lookAt(0, y, 0);
    this.camera.updateMatrixWorld();
  }

  /* ---------- decorado ---------- */
  setPlace(place: Place) {
    this.decor.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh || (o as THREE.Points).isPoints) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
    this.decor.clear(); this.lights.clear(); this.tick = []; this.fire = null;
    const L = LOOKS[place], rnd = dice(place.length * 977);
    this.scene.fog = new THREE.Fog(L.fog[0], L.fog[1], L.fog[2]); this.scene.background = new THREE.Color(L.fog[0]);
    this.lights.add(new THREE.HemisphereLight(L.hemi[0], L.hemi[1], L.hemi[2]));
    for (const [n, [c, k, p]] of [L.key, L.fill, L.rim].entries()) {
      const l = new THREE.DirectionalLight(c, k); l.position.set(p[0], p[1], p[2]);
      if (n === 0) this.key = l;
      if (n === 0 && this.shadows) { l.castShadow = true; l.shadow.mapSize.setScalar(this.shadows); l.shadow.normalBias = 0.02; l.shadow.bias = -0.0004; l.shadow.radius = 3; Object.assign(l.shadow.camera, { left: -3, right: 3, top: 3, bottom: -2, near: 0.5, far: 14 }); }
      this.lights.add(l, l.target);
    }
    this.sky(L.sky);
    this.dais(L.stone, rnd, place === 'templo');
    this[place](L, rnd);
  }

  private add(g: THREE.BufferGeometry, color: string | THREE.Material, shadow = true) {
    const m = new THREE.Mesh(g, typeof color === 'string' ? new THREE.MeshStandardMaterial({ color, roughness: 1 }) : color); m.castShadow = shadow; m.receiveShadow = true; this.decor.add(m); return m;
  }
  private basic(color: THREE.ColorRepresentation, o: THREE.MeshBasicMaterialParameters = {}) { return new THREE.MeshBasicMaterial({ color: o.vertexColors ? color : untone(new THREE.Color(color)), fog: false, ...o }); }

  /** Cúpula con degradado por vértice: sin texturas ni shaders propios (vale igual en WebGPU). */
  private sky([top, mid, low]: [string, string, string]) {
    const g = new THREE.SphereGeometry(70, 24, 24), c = new Float32Array(g.attributes.position.count * 3), a = new THREE.Color(top), b = new THREE.Color(mid), d = new THREE.Color(low), o = new THREE.Color();
    for (let i = 0; i < c.length / 3; i++) { const y = g.attributes.position.getY(i) / 70; (y > 0.16 ? o.copy(b).lerp(a, Math.min(1, (y - 0.16) / 0.5)) : o.copy(d).lerp(b, Math.max(0, y) / 0.16)); untone(o).toArray(c, i * 3); }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    this.add(g, this.basic('#fff', { vertexColors: true, side: THREE.BackSide, depthWrite: false }), false).renderOrder = -1;
  }

  /** Mueve los vértices al azar: piedra tallada a mano. */
  private rough(g: THREE.BufferGeometry, k: number, rnd: () => number) {
    const p = g.attributes.position, seen = new Map<string, number[]>();
    for (let i = 0; i < p.count; i++) { const key = [p.getX(i), p.getY(i), p.getZ(i)].map((v) => Math.round(v * 1e3)).join(); let d = seen.get(key); if (!d) seen.set(key, d = [0, 0, 0].map(() => (rnd() - 0.5) * k)); p.setXYZ(i, p.getX(i) + d[0], p.getY(i) + d[1], p.getZ(i) + d[2]); }
    g.deleteAttribute('normal'); g.deleteAttribute('uv'); const m = mergeVertices(g, 1e-3); m.computeVertexNormals(); return m;
  }

  /** Pedestal: un disco central y un anillo de losas sueltas. */
  private dais(stone: string, rnd: () => number, runes: boolean) {
    const base = new THREE.Color(stone);
    const top = this.add(new THREE.CylinderGeometry(R - 0.1, R - 0.06, STEP, 48), stone); top.position.y = STEP / 2;
    const groove = this.add(new THREE.RingGeometry(R - 0.24, R - 0.215, 64), runes ? this.basic(new THREE.Color('#7ffff0').multiplyScalar(1.6)) : base.clone().multiplyScalar(0.55).getStyle(), false); groove.rotation.x = -Math.PI / 2; groove.position.y = STEP + 0.002;
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, s = new THREE.Shape(), w = Math.PI / n - 0.025, r0 = R - 0.085, r1 = R + 0.17 + rnd() * 0.05;
      s.absarc(0, 0, r1, -w, w, false); s.absarc(0, 0, r0, w, -w, true);
      const g = new THREE.ExtrudeGeometry(s, { depth: STEP * (0.55 + rnd() * 0.2), bevelSize: 0.012, bevelThickness: 0.014, bevelSegments: 2, curveSegments: 6 });
      const m = this.add(g, base.clone().multiplyScalar(0.84 + rnd() * 0.24).getStyle()); m.rotation.set(-Math.PI / 2, 0, a);
    }
    if (runes) {
      const pts: THREE.Mesh[] = [];
      for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2, m = this.add(new THREE.PlaneGeometry(0.035, 0.09 + 0.04 * (i % 3)), this.basic(new THREE.Color('#7ffff0').multiplyScalar(1.5), { transparent: true }), false); m.rotation.set(-Math.PI / 2, 0, -a); m.position.set(Math.sin(a) * (R - 0.16), STEP + 0.003, Math.cos(a) * (R - 0.16)); pts.push(m); }
      this.tick.push((t) => pts.forEach((m, i) => { (m.material as THREE.MeshBasicMaterial).opacity = 0.45 + 0.55 * Math.max(0, Math.sin(t * 1.6 - i * 0.52)); }));
    }
  }

  /** Suelo ondulado con color por vértice. */
  private land(color: string, size: number, hill: (x: number, z: number) => number, rnd: () => number) {
    const g = new THREE.PlaneGeometry(size, size, 72, 72).rotateX(-Math.PI / 2), p = g.attributes.position, c = new Float32Array(p.count * 3), b = new THREE.Color(color), o = new THREE.Color();
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), y = hill(x, z); p.setY(i, y); o.copy(b).multiplyScalar(0.86 + 0.14 * Math.sin(x * 1.7 + Math.sin(z * 1.3) * 2) + rnd() * 0.08).toArray(c, i * 3); }
    g.computeVertexNormals(); g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const m = this.add(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }), false); (m.material as THREE.Material).defines = { TOON_NO_RIM: '' }; return m;
  }

  /** Matas de hierba en una sola malla instanciada. */
  private tufts(color: string, n: number, r0: number, r1: number, hill: (x: number, z: number) => number, rnd: () => number) {
    const g = new THREE.BufferGeometry(), pos: number[] = [], nor: number[] = [];
    for (let i = 0; i < 7; i++) { const a = i * 2.4, r = 0.02 + 0.045 * (i / 7), x = Math.cos(a) * r, z = Math.sin(a) * r, h = 0.16 + 0.12 * ((i * 37 % 7) / 7), w = 0.014, px = -Math.sin(a) * w, pz = Math.cos(a) * w; pos.push(x - px, -0.02, z - pz, x + px, -0.02, z + pz, x * 2.6, h, z * 2.6); nor.push(0, 1, 0, 0, 1, 0, 0, 1, 0); }
    g.setIndex(Array.from({ length: 7 }, (_, i) => [i * 3, i * 3 + 1, i * 3 + 2, i * 3 + 1, i * 3, i * 3 + 2]).flat()); // las dos caras con la misma luz
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    const m = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ color: '#fff', roughness: 1 }), n), o = new THREE.Object3D(), b = new THREE.Color(color), c = new THREE.Color();
    (m.material as THREE.Material).defines = { TOON_NO_RIM: '' };
    for (let i = 0; i < n; i++) { const a = rnd() * 6.283, r = r0 + (r1 - r0) * rnd() ** 0.8, x = Math.sin(a) * r, z = Math.cos(a) * r; o.position.set(x, hill(x, z), z); o.rotation.y = rnd() * 6.283; o.scale.setScalar(0.6 + rnd() * 0.9); o.updateMatrix(); m.setMatrixAt(i, o.matrix); m.setColorAt(i, c.copy(b).multiplyScalar(0.85 + rnd() * 0.5)); }
    m.receiveShadow = true; this.decor.add(m);
  }

  /** Motas que flotan: pétalos, polvo o chispas. */
  private motes(n: number, color: THREE.Color, size: number, box: [number, number, number], move: (i: number, t: number, p: number[]) => void, rnd: () => number) {
    const g = new THREE.BufferGeometry(), home = Array.from({ length: n }, () => [(rnd() - 0.5) * box[0], rnd() * box[1], (rnd() - 0.5) * box[2]]), at = new THREE.Float32BufferAttribute(home.flat(), 3); g.setAttribute('position', at);
    const p = new THREE.Points(g, new THREE.PointsMaterial({ color, size, transparent: true, opacity: 0.85, depthWrite: false, fog: false })); p.frustumCulled = false; this.decor.add(p);
    const q = [0, 0, 0]; this.tick.push((t) => { for (let i = 0; i < n; i++) { q[0] = home[i][0]; q[1] = home[i][1]; q[2] = home[i][2]; move(i, t, q); at.setXYZ(i, q[0], q[1], q[2]); } at.needsUpdate = true; });
  }

  private rocks(color: string, list: number[][], rnd: () => number) {
    for (const [x, y, z, s, k = 1] of list) { const m = this.add(this.rough(new THREE.IcosahedronGeometry(s, 2), s * 0.16, rnd), color); m.position.set(x, y, z); m.scale.y = k; m.rotation.y = rnd() * 6; }
  }

  private pine(x: number, y: number, z: number, h: number, color: string, rnd: () => number) {
    const t = this.add(new THREE.CylinderGeometry(h * 0.02, h * 0.035, h * 0.4, 7), '#5b4334'); t.position.set(x, y + h * 0.15, z);
    for (let i = 0; i < 4; i++) { const m = this.add(this.rough(new THREE.ConeGeometry(h * (0.24 - i * 0.045), h * 0.34, 9, 2), h * 0.025, rnd), new THREE.Color(color).multiplyScalar(0.85 + i * 0.1).getStyle()); m.position.set(x, y + h * (0.36 + i * 0.18), z); m.rotation.y = rnd() * 6; }
  }

  /** Cima sobre el mar al atardecer. */
  private mirador(L: Look, rnd: () => number) {
    const hill = (x: number, z: number) => { const r = Math.hypot(x * 0.8, z); return -0.02 - Math.max(0, r - 3.6) ** 1.7 * 0.55 + 0.05 * Math.sin(x * 2) * Math.min(1, Math.max(0, r - 1)); };
    this.land(L.ground, 16, hill, rnd); this.tufts('#9cc65a', 900, 1.12, 4.4, hill, rnd);
    const sea = this.add(new THREE.CircleGeometry(68, 48), new THREE.MeshStandardMaterial({ color: '#4f93b4', roughness: 1 }), false); (sea.material as THREE.Material).defines = { TOON_NO_RIM: '' }; sea.rotation.x = -Math.PI / 2; sea.position.y = -7;
    const sun = this.add(new THREE.CircleGeometry(3.4, 48), this.basic(new THREE.Color('#fff3c8').multiplyScalar(1.5)), false); sun.position.set(-13, 7, -60); sun.lookAt(0, 1, 0);
    const halo = this.add(new THREE.CircleGeometry(8, 48), this.basic('#ffdf9a', { transparent: true, opacity: 0.28, depthWrite: false }), false); halo.position.set(-13, 7, -60.5); halo.lookAt(0, 1, 0);
    for (const [x, z, s, c] of [[-28, -50, 7, '#a98aa0'], [20, -48, 10, '#9a86a6'], [34, -56, 8, '#b094a8'], [5, -62, 6, '#c29daa']] as const) { const m = this.add(this.rough(new THREE.ConeGeometry(s, s * 1.1, 9, 4), s * 0.16, rnd), this.basic(c), false); m.position.set(x, -7 + s * 0.45, z); m.scale.y = 0.8; }
    this.rocks('#b9ab97', [[-2.5, 0, -1.6, 0.55, 0.8], [-3.1, -0.1, -0.9, 0.34], [2.9, 0, -2.2, 0.8, 1.2], [2.2, -0.05, -2.9, 0.4], [3.5, -0.2, 0.4, 0.35]], rnd);
    for (let i = 0; i < 7; i++) { const c = new THREE.Group(), x = -36 + i * 12 + rnd() * 5, y = 15 + rnd() * 9; for (let j = 0; j < 4; j++) { const m = new THREE.Mesh(new THREE.SphereGeometry(1.5 + rnd() * 1.5, 12, 8), this.basic(j % 2 ? '#ffd9bd' : '#ffe9d2')); m.position.set(j * 2.1 - 3, rnd() * 0.8, rnd()); m.scale.y = 0.5; c.add(m); } c.position.set(x, y, -58); this.decor.add(c); this.tick.push((_, dt) => { c.position.x += dt * 0.12; }); }
    this.motes(46, new THREE.Color('#ffd0c0'), 0.045, [9, 3.4, 7], (i, t, p) => { p[0] = ((p[0] + t * 0.45 + 4.5) % 9) - 4.5; p[1] = (((p[1] - t * (0.08 + i % 5 * 0.02)) % 3.4) + 3.4) % 3.4 + Math.sin(t + i) * 0.1; }, rnd);
  }

  /** Sala de piedra con un haz de luz. */
  private templo(L: Look, rnd: () => number) {
    const floor = this.add(new THREE.CircleGeometry(16, 48), L.ground, false); floor.rotation.x = -Math.PI / 2; (floor.material as THREE.Material).defines = { TOON_NO_RIM: '' };
    for (let i = 0; i < 26; i++) { const r = 1.5 + rnd() * 5, a = rnd() * 6.28, m = this.add(new THREE.BoxGeometry(0.5 + rnd() * 0.6, 0.03, 0.4 + rnd() * 0.5), new THREE.Color(L.stone).multiplyScalar(0.55 + rnd() * 0.25).getStyle(), false); m.position.set(Math.sin(a) * r, 0.004, Math.cos(a) * r); m.rotation.y = a; }
    for (const [i, a] of [-1.15, -0.62, 0.62, 1.15].entries()) {
      const x = Math.sin(a) * 5, z = -Math.cos(a) * 5 + 0.6, c = new THREE.Color(L.stone).multiplyScalar(0.8).getStyle(), h = i === 3 ? 2.2 : 7;
      const col = this.add(this.rough(new THREE.CylinderGeometry(0.42, 0.5, h, 10, 9), 0.05, rnd), c); col.position.set(x, h / 2, z);
      const foot = this.add(this.rough(new THREE.BoxGeometry(1.35, 0.4, 1.35, 3, 1, 3), 0.05, rnd), c); foot.position.set(x, 0.2, z); foot.rotation.y = a;
      const line = this.add(new THREE.PlaneGeometry(0.05, Math.min(h - 0.6, 3.2)), this.basic(new THREE.Color('#5ff0e6').multiplyScalar(1.3)), false); line.position.set(x - Math.sin(a) * 0.53, 1.9 - (i === 3 ? 0.7 : 0), z + Math.cos(a) * 0.53); line.rotation.y = -a; if (i === 3) line.scale.y = 0.6;
    }
    const wall = this.add(new THREE.CylinderGeometry(8.5, 8.5, 9, 40, 1, true), new THREE.MeshStandardMaterial({ color: '#2d4b4c', roughness: 1, side: THREE.BackSide }), false); wall.position.y = 4.5;
    const ring = this.add(new THREE.TorusGeometry(1.75, 0.045, 8, 72), this.basic(new THREE.Color('#67fff2').multiplyScalar(1.25)), false); ring.position.set(0, 2.1, -6.4);
    const ring2 = this.add(new THREE.TorusGeometry(1.35, 0.022, 8, 64), this.basic('#3fb9b4'), false); ring2.position.set(0, 2.1, -6.4); this.tick.push((t) => { ring2.scale.setScalar(1 + Math.sin(t * 0.9) * 0.03); });
    for (const [r, o] of [[0.7, 0.03], [0.9, 0.025], [1.1, 0.022], [1.35, 0.018], [1.6, 0.015]]) { const m = this.add(new THREE.CylinderGeometry(r * 0.55, r, 7, 32, 1, true), this.basic('#fff0cf', { transparent: true, opacity: o, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }), false); m.position.y = 3.5; m.receiveShadow = false; }
    this.motes(70, new THREE.Color('#d9fff6'), 0.022, [4.5, 3.6, 4], (i, t, p) => { p[0] += Math.sin(t * 0.3 + i) * 0.25; p[1] = (p[1] + t * 0.07) % 3.6; }, rnd);
  }

  /** Claro del bosque de noche, junto al fuego. */
  private hoguera(L: Look, rnd: () => number) {
    const hill = (x: number, z: number) => { const r = Math.hypot(x, z); return -0.02 + Math.max(0, r - 5) * 0.12 + 0.04 * Math.sin(x * 1.7 + z) * Math.min(1, Math.max(0, r - 1)); };
    this.land(L.ground, 34, hill, rnd); this.tufts('#67854f', 800, 1.15, 6.5, hill, rnd);
    for (let i = 0; i < 20; i++) { const a = -1.5 + i / 19 * 3, r = 11 + rnd() * 8, x = Math.sin(a) * r, z = -Math.cos(a) * r; this.pine(x, hill(x, z), z, 4 + rnd() * 3.5, '#4d7f68', rnd); }
    this.rocks('#7c7887', [[-2.7, 0, -1.9, 0.5, 0.8], [3.4, 0, -2.4, 0.6]], rnd);
    // hoguera a la derecha y tienda al fondo
    const fx = 1.5, fz = -1.15;
    for (let i = 0; i < 8; i++) { const a = i / 8 * 6.28, m = this.add(this.rough(new THREE.IcosahedronGeometry(0.1, 1), 0.03, rnd), '#77727c'); m.position.set(fx + Math.cos(a) * 0.36, 0.04, fz + Math.sin(a) * 0.36); }
    for (let i = 0; i < 4; i++) { const m = this.add(new THREE.CylinderGeometry(0.04, 0.05, 0.62, 7), '#5a3b28'); m.position.set(fx, 0.14, fz); m.rotation.set(1.15, i * 0.8, 0, 'YXZ'); }
    const flames = [['#ff7a2a', 0.2, 0.62], ['#ffb040', 0.14, 0.46], ['#fff0a8', 0.08, 0.28]].map(([c, r, h]) => { const m = this.add(new THREE.ConeGeometry(r as number, h as number, 9, 3).translate(0, (h as number) / 2, 0), this.basic(new THREE.Color(c as string).multiplyScalar(1.5), { transparent: true, opacity: 0.92 }), false); m.receiveShadow = false; m.position.set(fx, 0.08, fz); return m; });
    const fire = this.fire = new THREE.PointLight('#ff9a4a', 9, 9, 1.8); fire.position.set(fx, 0.75, fz); this.decor.add(fire);
    this.tick.push((t) => { const f = 1 + 0.16 * Math.sin(t * 11) + 0.1 * Math.sin(t * 23.7); fire.intensity = 9 * f; flames.forEach((m, i) => { m.scale.set(1 - 0.1 * Math.sin(t * 13 + i), f * (1 + 0.12 * Math.sin(t * 9 + i * 2)), 1); m.rotation.y = t * (1 + i); m.rotation.z = 0.08 * Math.sin(t * 7 + i); }); });
    const tent = this.add(new THREE.ConeGeometry(1.25, 1.75, 4, 1, true), new THREE.MeshStandardMaterial({ color: '#c96b52', roughness: 1, side: THREE.DoubleSide, flatShading: true })); tent.position.set(-3, 0.86, -4.4); tent.rotation.y = 0.5;
    const door = this.add(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-0.33, 0, 0), new THREE.Vector3(0.33, 0, 0), new THREE.Vector3(0, 1.05, -0.5)]), this.basic('#ffc67a', { side: THREE.DoubleSide }), false); door.position.set(-2.52, 0.03, -3.52); door.rotation.y = 0.5;
    this.motes(160, new THREE.Color('#dfe6ff'), 0.28, [110, 1, 1], (i, t, p) => { const a = (i * 2.399) % 3.1 - 1.55, e = 0.16 + ((i * 0.618) % 1) * 0.9; p[0] = Math.sin(a) * Math.cos(e) * 62; p[1] = Math.sin(e) * 62 + Math.sin(t + i) * 0.02; p[2] = -Math.cos(a) * Math.cos(e) * 62; }, rnd);
    this.motes(34, new THREE.Color('#ffb45a').multiplyScalar(1.6), 0.028, [0.5, 2.4, 0.5], (i, t, p) => { const k = (p[1] + t * (0.35 + i % 4 * 0.1)) % 2.4; p[0] = fx + p[0] * (1 + k) + Math.sin(t * 2 + i) * 0.1 * k; p[2] += fz; p[1] = 0.3 + k; }, rnd);
    this.motes(22, new THREE.Color('#d8ff8a').multiplyScalar(1.3), 0.04, [8, 1.6, 5], (i, t, p) => { p[0] += Math.sin(t * 0.5 + i * 2) * 0.6; p[1] += 0.2 + Math.sin(t * 0.8 + i) * 0.25; p[2] += Math.cos(t * 0.4 + i) * 0.5; }, rnd);
  }

  dispose() { this.clear(); this.decor.clear(); void this.fire; }
}
