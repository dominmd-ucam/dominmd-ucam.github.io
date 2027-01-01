import * as THREE from 'three';
import type { Gfx } from '../gfx';
import { getTsl } from '../gfx/tag';
import type { Dawn } from '../world/dawn';
import type { Post } from '../post';
import { STORM_GRADE } from '../grade';
import type { Quality } from '../quality';
import type { Ambience } from '../audio';
import type { StormMode } from '../settings';
import { heightAt, onDock } from '../world/terrain';
import { setSwell } from '../world/water';
import { StormClouds, skyUniforms } from './clouds';
import { RainCover, RainSplashes, RainStreaks } from './rain';
import { Bolt } from './bolt';
import { Spray } from './spray';
import { CameraShake } from './shake';
import { PuddleMap, wetA, wetB, wetFlash } from './wet';

/** Alguien que corre por la isla: el jugador o un invitado. */
export interface Runner { group: THREE.Object3D; vel: THREE.Vector2; airborne: boolean; swimming: boolean; inCave: boolean }

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const toward = (v: number, to: number, step: number) => (v < to ? Math.min(to, v + step) : Math.max(to, v - step));
const C = (h: string) => new THREE.Color(h);
/** Aspecto de la isla bajo la tormenta; el de siempre se lee de la escena al empezar. */
const LOOK = {
  sun: C('#9fb4d6'), sunI: 0.95, hemiSky: C('#8fa6c6'), hemiGround: C('#5c6a72'), hemiI: 0.95, env: 0.22, fog: C('#7f8f9f'), fogD: 0.0105, shadow: 0.35,
  sunWater: C('#5f6f86'), zenith: C('#3f566e'), horizon: C('#7f8f9f'), light: 0.4, haze: C('#7f8f9f'),
};

/**
 * La tormenta: decide cuándo llega, mezcla la luz de la isla con la suya y reparte el trabajo entre las piezas de esta carpeta.
 * En calma no dibuja nada ni calcula nada; lo caro (ruido de las nubes, mapa de charcos, shaders) se prepara a trozos antes de que llegue.
 */
export class Storm {
  readonly shake = new CameraShake();
  readonly puddles: PuddleMap;
  readonly sky = skyUniforms();
  /** nubes y oscuridad (0–1), lluvia (0–1) */
  cover = 0; rain = 0;
  private active = false;
  private clock = 150;           // segundos hasta el próximo cambio: la primera impresión de la isla es con sol
  private cycles = 0;
  private mode: StormMode = 'auto';
  private flashes = true;
  private readonly clouds: StormClouds;
  private readonly coverMap: RainCover;
  private readonly streaks: RainStreaks;
  private readonly splashes: RainSplashes;
  private readonly bolt = new Bolt();
  private readonly spray: Spray;
  private readonly wind = new THREE.Vector2(2.2, 1.2);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly base;
  private warm: Promise<unknown> | null = null;
  private ready = false;
  private dirty = false;
  /** relámpago en curso: segundos desde que empezó, descargas y distancia */
  private strikeT = -1;
  private strokes: { t: number; a: number }[] = [];
  private nextStrike = 6;
  private shakeIn = -1; private shakeAmt = 0;
  private readonly strides = new WeakMap<object, { d: number; x: number; z: number; foot: number }>();
  private readonly size = new THREE.Vector2();

  constructor(private readonly scene: THREE.Scene, private readonly camera: THREE.PerspectiveCamera, gfx: Gfx, q: Quality,
    private readonly dawn: Dawn, private readonly post: Post, private readonly audio: Ambience, terrain: THREE.Mesh, solids: THREE.Object3D[]) {
    this.renderer = gfx.renderer as THREE.WebGLRenderer;
    const lvl = q.tier === 'low' ? 0 : q.mobile ? 1 : q.tier === 'med' ? 2 : q.ultra ? 4 : 3;
    const keep = new Set<THREE.Object3D>([terrain, ...solids]);
    this.puddles = new PuddleMap(q.mobile || lvl === 0 ? 384 : 512);
    this.puddles.attach(terrain.material as THREE.MeshStandardMaterial);
    this.clouds = new StormClouds(this.sky, dawn.sunDir, [384, 512, 768, 1024, 1024][lvl], [18, 24, 32, 40, 48][lvl]);
    this.coverMap = new RainCover(lvl < 2 ? 192 : 384, (o) => keep.has(o) || (o as THREE.BatchedMesh).isBatchedMesh === true);
    this.streaks = new RainStreaks([500, 1400, 3000, 5000, 8000][lvl], this.coverMap, this.sky);
    this.splashes = new RainSplashes([0, 140, 320, 520, 800][lvl], this.coverMap, this.sky);
    this.spray = new Spray(lvl < 2 ? 110 : 260, this.sky);
    scene.add(this.clouds.dome, this.streaks.mesh, this.splashes.mesh, this.bolt.mesh, this.spray.mesh);
    post.attachStorm?.(this.sky);
    post.setMood?.(STORM_GRADE, 0); // hornea ya su LUT: hacerlo al llegar la tormenta daría un tirón
    const fog = scene.fog as THREE.FogExp2;
    this.base = {
      sun: dawn.sun.color.clone(), sunI: dawn.sun.intensity, hemiSky: dawn.hemi.color.clone(), hemiGround: dawn.hemi.groundColor.clone(), hemiI: dawn.hemi.intensity,
      env: scene.environmentIntensity, fog: fog.color.clone(), fogD: fog.density, shadow: dawn.sun.shadow.intensity,
      sunWater: dawn.waterEnv.sunColor.clone(), zenith: dawn.waterEnv.zenith.clone(), horizon: dawn.waterEnv.horizon.clone(), light: dawn.waterEnv.light, haze: C('#9fc7e6'),
    };
    this.haze = this.base.haze.clone();
    post.setHaze?.(this.haze);
  }
  private readonly haze: THREE.Color;
  private through: { value: THREE.Color } | null = null;
  private readonly through0 = new THREE.Color();
  /** El contraluz de la hierba viene del sol: con el cielo cubierto se apaga (el uniforme lo publica grass.ts en su etiqueta). */
  dimBacklight(grass: THREE.Object3D) { this.grass = grass; }
  private grass: THREE.Object3D | null = null;

  /** Ajustes: cuándo hay tormenta y si se permiten destellos fuertes y sacudidas. */
  configure(mode: StormMode, flashes: boolean) {
    if (mode !== this.mode) { this.mode = mode; if (mode === 'auto' && !this.active) this.clock = 150; }
    this.flashes = flashes; this.shake.enabled = flashes;
  }
  /** lo que solo se ve de cerca: no se dibuja en el reflejo del mar */
  get nearOnly(): THREE.Object3D[] { return [this.streaks.mesh, this.splashes.mesh, this.spray.mesh]; }
  get on() { return this.active; }
  /** Cuánta agua hay en el suelo (0–1): decide si una pisada levanta polvo o salpica. */
  get wetness() { return wetA[0]; }

  /** Salta directamente a un estado (pruebas y ?storm). */
  jump(k: number) {
    this.active = k > 0; this.clock = 1e9;
    while (!this.puddles.work(50)); while (!this.clouds.work(50));
    this.cover = k; this.rain = k; wetA[0] = wetA[1] = wetA[2] = k; this.ready = true;
    this.coverMap.invalidate();
  }

  private prepare(): boolean {
    if (this.ready) return true;
    if (!this.clouds.work(3) || !this.puddles.work(3)) return false;
    // los shaders se compilan en paralelo antes de encender nada: sin esto habría un tirón al llegar la tormenta
    this.warm ??= Promise.all([this.post.warmStorm?.(), this.renderer.compileAsync?.(this.scene, this.camera)]).catch(() => {}).finally(() => { this.ready = true; });
    return false;
  }

  /** Golpe al caer de un salto sobre suelo mojado. */
  land(t: number, x: number, y: number, z: number, power: number) { this.spray.step(t, x, y, z, 0, 0, this.waterAt(x, z), power); }

  private waterAt(x: number, z: number) { return clamp01(wetA[1] * 0.4 + (this.puddles.ready ? clamp01((this.puddles.at(x, z) - 0.42) * 3) * wetA[2] : 0) * 0.7); }

  /** Descarga un rayo ahora. `dist` en metros (por defecto, al azar); los lejanos a veces solo encienden la nube. */
  strike(dist = 90 + Math.random() ** 1.4 * 260, inCloud = Math.random() < 0.25) {
    // delante de la cámara casi siempre: un rayo a la espalda no se ve
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.aspect); // en vertical se ve mucho menos ancho
    const yaw = Math.atan2(-this.camera.matrixWorld.elements[10], -this.camera.matrixWorld.elements[8]) + (Math.random() - 0.5) * 1.5 * half;
    const p = this.camera.position, x = p.x + Math.cos(yaw) * dist, z = p.z + Math.sin(yaw) * dist;
    const to = new THREE.Vector3(x, Math.max(0, heightAt(x, z)), z), from = new THREE.Vector3(x + (Math.random() - 0.5) * 90, 190 + dist * 0.35, z + (Math.random() - 0.5) * 90);
    const visible = !inCloud && this.flashes;
    if (visible) this.bolt.strike(from, to);
    this.bolt.mesh.visible = visible;
    const d = from.clone().lerp(to, 0.35).sub(p).normalize();
    this.sky.uFlash.value.set(d.x, d.y, d.z, 0);
    // una descarga de retorno y una o dos más por el mismo canal: el parpadeo de un rayo de verdad. Nunca más de tres en un segundo
    this.strokes = [{ t: 0.09, a: 1 }];
    if (this.flashes) { let t = 0.09; for (let i = 0, n = Math.random() < 0.6 ? 2 : 1; i < n; i++) { t += 0.05 + Math.random() * 0.07; this.strokes.push({ t, a: 0.75 - i * 0.2 }); } }
    this.strikeT = 0;
    const near = clamp01(1 - (dist - 60) / 320), delay = dist / 343; // el trueno llega después: el sonido va a 343 m/s
    this.audio.thunder(delay, near);
    this.shakeIn = delay; this.shakeAmt = 0.25 + 0.5 * near;
  }

  private updateBolt(dt: number): number {
    if (this.shakeIn >= 0 && (this.shakeIn -= dt) < 0) this.shake.add(this.shakeAmt);
    if (this.strikeT < 0) return 0;
    const t = (this.strikeT += dt);
    if (t > 1.1) { this.strikeT = -1; this.bolt.mesh.visible = false; return 0; }
    if (!this.flashes) return 0.3 * THREE.MathUtils.smoothstep(t, 0, 0.25) * (1 - THREE.MathUtils.smoothstep(t, 0.3, 1.1)); // destello suave, sin parpadeo
    let f = 0, glow = 0;
    for (const s of this.strokes) if (t >= s.t) { f += s.a * Math.exp(-(t - s.t) / 0.06); glow = Math.max(glow, Math.exp(-(t - s.t) / 0.28)); }
    const u = this.bolt.u;
    // guía escalonada: baja de la nube tenue y con sus ramas; luego, la descarga de retorno enciende el canal entero
    const leader = t < 0.09;
    u.uTip.value = leader ? t / 0.09 : 1;
    u.uMain.value = leader ? 0.05 : Math.min(1.2, f) + 0.12 * glow;
    u.uBranch.value = leader ? 0.12 : Math.exp(-(t - 0.09) / 0.07); // solo la primera descarga enciende las ramas
    this.renderer.getDrawingBufferSize(u.uRes.value);
    return Math.min(1.3, f + 0.18 * glow);
  }

  private light(k: number, flash: number) {
    const b = this.base, L = LOOK, d = this.dawn, f = this.scene.fog as THREE.FogExp2, m = THREE.MathUtils.lerp;
    d.sun.color.lerpColors(b.sun, L.sun, k); d.sun.intensity = m(b.sunI, L.sunI, k); d.sun.shadow.intensity = m(b.shadow, L.shadow, k);
    d.hemi.color.lerpColors(b.hemiSky, L.hemiSky, k); d.hemi.groundColor.lerpColors(b.hemiGround, L.hemiGround, k); d.hemi.intensity = m(b.hemiI, L.hemiI, k) + flash * 0.5;
    this.scene.environmentIntensity = m(b.env, L.env, k);
    f.color.lerpColors(b.fog, L.fog, k); f.density = m(b.fogD, L.fogD, k);
    this.haze.lerpColors(b.haze, L.haze, k);
    if (!this.through && this.grass) {
      const blade = this.grass.children[0] as THREE.Mesh | undefined;
      const u = blade && getTsl(blade.material)?.u.uTrans as { value: THREE.Color } | undefined;
      if (u) { this.through = u; this.through0.copy(u.value); }
    }
    this.through?.value.copy(this.through0).multiplyScalar(1 - 0.9 * k);
    const w = d.waterEnv;
    w.sunColor.lerpColors(b.sunWater, L.sunWater, k); w.zenith.lerpColors(b.zenith, L.zenith, k); w.horizon.lerpColors(b.horizon, L.horizon, k);
    w.light = m(b.light, L.light, k) + flash * 0.35;
    if (flash > 0) { f.color.offsetHSL(0, 0, flash * 0.06); w.horizon.offsetHSL(0, 0, flash * 0.1); w.zenith.offsetHSL(0, 0, flash * 0.06); }
  }

  update(dt: number, t: number, player: Runner, guests: Iterable<Runner>) {
    // ¿toca cambiar?
    if (this.mode === 'always') this.active = true;
    else if (this.mode === 'never') this.active = false;
    else if ((this.clock -= dt) <= 0) { this.active = !this.active; this.cycles++; this.clock = this.active ? 130 : 240 + Math.random() * 120; }
    const soon = this.active || (this.mode === 'auto' && this.clock < 25);
    if (soon && !this.prepare() && !this.cover) return;
    const live = this.active && this.ready;

    // primero se nubla, luego llueve; al irse, para la lluvia antes que las nubes
    this.cover = toward(this.cover, live || this.rain > 0.3 ? 1 : 0, dt / 14);
    this.rain = toward(this.rain, live && this.cover > 0.6 ? 1 : 0, dt / (live ? 9 : 7));
    // el suelo se empapa rápido y los charcos tardan en llenarse. Al secarse, el brillo se va antes que el oscuro
    wetA[0] = clamp01(wetA[0] + (this.rain > 0.05 ? this.rain / 9 : -1 / 75) * dt);
    wetA[1] = clamp01(wetA[1] + (this.rain > 0.05 ? this.rain / 7 : -1 / 28) * dt);
    wetA[2] = clamp01(wetA[2] + (this.rain > 0.05 ? this.rain / 26 : -1 / 60) * dt);
    wetA[3] = this.rain;
    const any = this.cover > 0 || wetA[0] > 0 || wetA[2] > 0;
    if (!any) {
      if (this.dirty) { this.dirty = false; this.light(0, 0); setSwell(0, 0); this.post.setStorm?.(0, 0, 0); this.post.setMood?.(STORM_GRADE, 0); this.clouds.dome.visible = this.streaks.mesh.visible = this.splashes.mesh.visible = false; this.audio.setRain(0, false); }
      this.shake.enabled = this.flashes;
      return;
    }
    this.dirty = true;
    const k = THREE.MathUtils.smoothstep(this.cover, 0, 1), cave = player.inCave, p = player.group.position;

    // rayos
    if (this.rain > 0.5 && live && (this.nextStrike -= dt) <= 0) { this.nextStrike = 7 + Math.random() * 11; this.strike(); }
    const flash = this.updateBolt(dt), fl = this.sky.uFlash.value;
    fl.w = flash;
    wetFlash[0] = fl.x; wetFlash[1] = Math.max(0.25, fl.y); wetFlash[2] = fl.z; wetFlash[3] = cave ? 0 : flash * 3.4;

    this.light(k, flash);
    wetB[0] = t % 3600; wetB[1] = this.post.stormActive?.() ? 1 : 0; wetB[2] = 0.55 + flash;
    setSwell(k, this.rain);
    this.clouds.uCover.value = THREE.MathUtils.smoothstep(this.cover, 0.02, 0.55);
    this.clouds.dome.visible = this.cover > 0.02;
    if (this.cover > 0) this.clouds.update(this.renderer, t, THREE.MathUtils.lerp(0.4, 0.56, k));

    // ráfagas: la lluvia se inclina más o menos
    const gust = 0.7 + 0.3 * Math.sin(t * 0.5) + 0.25 * Math.sin(t * 1.3 + 1);
    this.wind.set(2.4 * gust, 1.3 * gust);
    if (this.rain > 0) this.coverMap.update(this.renderer, this.scene, p.x, p.z, dt);
    this.renderer.getDrawingBufferSize(this.size);
    this.streaks.update(dt, this.rain, this.wind, this.camera, this.size.y);
    this.splashes.update(t, this.rain, p);

    this.feet(t, player);
    for (const g of guests) this.feet(t, g);
    this.spray.update(t);
    this.audio.setRain(this.rain, cave);
    this.post.setStorm?.(Math.max(k, wetA[2] > 0 ? 0.001 : 0), cave ? 0 : this.rain, cave ? 0 : flash);
    this.post.setMood?.(STORM_GRADE, k);
  }

  /** Cada 0,8 m recorridos es una pisada, alternando pies. */
  private feet(t: number, r: Runner) {
    const p = r.group.position;
    let s = this.strides.get(r);
    if (!s) this.strides.set(r, (s = { d: 0, x: p.x, z: p.z, foot: 1 }));
    s.d += Math.min(1, Math.hypot(p.x - s.x, p.z - s.z)); s.x = p.x; s.z = p.z;
    const sp = r.vel.length();
    if (s.d < 0.8 || r.airborne || r.swimming || r.inCave || sp < 1.5) { if (r.airborne) s.d = 0; return; }
    s.d = 0; s.foot = -s.foot;
    if (onDock(p.x, p.z) || p.y < 0.1) return;
    const side = s.foot * 0.13;
    this.spray.step(t, p.x + (r.vel.y / sp) * side, p.y, p.z - (r.vel.x / sp) * side, r.vel.x, r.vel.y, this.waterAt(p.x, p.z));
  }
}
