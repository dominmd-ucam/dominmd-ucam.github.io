import * as THREE from 'three';
import { Avatar, FULL_SPEED, type Motion } from '../avatar/avatar';
import { CATEGORIES, defaultConfig, type AvatarConfig } from '../avatar/config';
import { cleanBody } from '../avatar/body';
import { cleanHero } from '../avatar/hero';
import { Player } from '../player';
import { heightAt, onDock, caveFloor } from '../world/terrain';
import { RemoteHold } from '../world/carry';
import { Interp } from '../net/interp';
import { FLAG, HELD_SHIFT, type Snap } from './link';

/** Cartel con el nombre y un punto del color del jugador. */
export function nameTag(text: string, color: string): THREE.Sprite {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(15,52,64,.8)';
  g.beginPath(); g.roundRect(4, 8, 248, 48, 24); g.fill();
  g.fillStyle = color; g.beginPath(); g.arc(34, 32, 11, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fbf7ee'; g.textAlign = 'center'; g.textBaseline = 'middle';
  let size = 28;
  do { g.font = `700 ${size}px Fredoka, system-ui, sans-serif`; size -= 2; } while (g.measureText(text).width > 180 && size > 12);
  g.fillText(text, 140, 33);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  s.scale.set(2.2, 0.55, 1);
  s.position.y = 2.25;
  return s;
}

/** Avatar recibido por la red: se rehace con valores conocidos (nada de lo que llegue se usa tal cual). */
function cleanLook(raw: unknown): AvatarConfig | null {
  const r = raw as Partial<AvatarConfig> | null;
  if (!r || typeof r !== 'object' || typeof r.parts !== 'object' || typeof r.colors !== 'object' || !r.parts || !r.colors) return null;
  const cfg = defaultConfig();
  for (const c of CATEGORIES) {
    const v = (r.parts as Record<string, unknown>)[c.name];
    if (v === null ? c.removable : Number.isInteger(v) && (v as number) >= 0 && (v as number) < c.files.length) cfg.parts[c.name] = v as number | null;
    const col = (r.colors as Record<string, unknown>)[c.name];
    if (typeof col === 'string' && /^#[0-9a-f]{6}$/i.test(col)) cfg.colors[c.name] = col;
  }
  cfg.body = cleanBody(r.body);
  cfg.hero = cleanHero(r.hero);
  return cfg;
}

/** El estado de un Player listo para mandarlo (hora en ms de quien lo manda). */
export function snapOf(p: Player, crouch: boolean, sprint: boolean, now: number): Snap {
  const g = p.group.position, r2 = (n: number) => Math.round(n * 100) / 100;
  const f = (p.swimming ? FLAG.swim : 0) | (p.airborne ? FLAG.air : 0) | (crouch && !p.sim.loaded ? FLAG.crouch : 0) | (sprint && !p.sim.loaded ? FLAG.sprint : 0)
    | ((p.carrier?.sim.carrying ? p.carrier.prop!.code : 0) << HELD_SHIFT);
  return [Math.round(now), r2(g.x), r2(g.y), r2(g.z), r2(p.group.rotation.y), r2(p.vel.length()), f];
}

const cur = [0, 0, 0, 0, 0, 0];

/**
 * Otro jugador que se mueve en otra pantalla: no tiene física propia, se coloca donde dicen sus instantáneas
 * (interpoladas ~140 ms en el pasado) y su avatar anda, corre, salta o nada según la velocidad y las banderas recibidas.
 */
export class Puppet {
  readonly group = new THREE.Group();
  private holder = new THREE.Group();
  private stand: THREE.Mesh;
  private avatar: Avatar | null = null;
  private loading: Promise<void> | null = null;
  private look = '';
  private tag: THREE.Sprite;
  private track = new Interp({ delay: 140, angles: [3], steps: [5], gap: 300, maxExtra: 120 });
  private lastR = 0; private lastV = 0;
  private motion: Motion = { speed: 0, swimming: false, t: 0, ground: (x, z) => this.ground(x, z) };
  private flat = false;
  private held: RemoteHold;
  seen = performance.now();

  constructor(private scene: THREE.Scene, readonly name: string, readonly color: string) {
    // mientras llega el avatar, una silueta sencilla del color del jugador
    this.stand = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.9, 4, 10), new THREE.MeshStandardMaterial({ color, roughness: 0.7 }));
    this.stand.position.y = 0.75; this.stand.castShadow = true;
    this.group.add(this.stand);
    this.holder.rotation.y = Player.AVATAR_YAW;
    this.group.add(this.holder);
    this.tag = nameTag(name, color);
    this.group.add(this.tag);
    this.group.visible = false; // hasta la primera instantánea
    scene.add(this.group);
    this.held = new RemoteHold(scene, this.group, () => this.avatar?.height ?? 1.7);
  }

  push(s: Snap, now: number) {
    this.seen = now;
    this.track.push(s[0], [s[1], s[2], s[3], s[4], s[5], s[6]], now);
  }

  /** Su última instantánea, con la hora de quien la reenvía (para pasársela a los demás). */
  snap(now: number): Snap | null {
    const l = this.track.latest;
    return l ? [Math.round(now), l[0], l[1], l[2], l[3], l[4], l[5]] : null;
  }

  /** Pone su avatar (si cambió). Con `cfg` inválido se queda el que tenía. */
  setLook(raw: unknown) {
    const cfg = cleanLook(raw);
    if (!cfg) return;
    const key = JSON.stringify(cfg);
    if (key === this.look) return;
    this.look = key;
    const run = async () => {
      try {
        if (!this.avatar) {
          const a = await Avatar.create();
          if (!this.group.parent) return; // se fue mientras cargaba
          this.avatar = a;
          this.holder.add(a.root);
        }
        await this.avatar.apply(cfg);
        this.stand.visible = false;
      } catch (e) { console.warn('coop: avatar del compañero no disponible', e); }
    };
    this.loading = (this.loading ?? Promise.resolve()).then(run);
  }

  private ground(x: number, z: number) {
    if (this.flat) return 0;
    const p = this.group.position, s = Math.sin(this.group.rotation.y), c = Math.cos(this.group.rotation.y);
    return Math.max(-0.4, heightAt(p.x + x * c + z * s, p.z - x * s + z * c)) - p.y;
  }

  update(dt: number, t: number, now: number) {
    if (!this.track.sample(now, cur)) return;
    const [x, y, z, r, v, f] = cur;
    this.group.visible = true;
    this.group.position.set(x, y, z);
    this.group.rotation.y = r;
    const cf = caveFloor(x, z);
    this.flat = onDock(x, z) || (!Number.isNaN(cf) && y < cf + 1.5);
    const mo = this.motion;
    mo.speed = v / FULL_SPEED; mo.t = t;
    mo.swimming = (f & FLAG.swim) !== 0; mo.airborne = (f & FLAG.air) !== 0;
    mo.crouch = (f & FLAG.crouch) !== 0; mo.sprint = (f & FLAG.sprint) !== 0;
    if (dt > 0) {
      const dr = r - this.lastR;
      mo.turn = Math.atan2(Math.sin(dr), Math.cos(dr)) / dt; mo.accel = (v - this.lastV) / dt;
    }
    this.lastR = r; this.lastV = v;
    mo.hold = this.held.update(dt, f >> HELD_SHIFT);
    if (this.avatar) this.avatar.update(dt, mo); else mo.hold?.pose(0);
  }

  dispose() {
    this.held.clear();
    this.scene.remove(this.group);
    (this.tag.material as THREE.SpriteMaterial).map?.dispose();
    this.stand.geometry.dispose();
    (this.stand.material as THREE.Material).dispose();
  }
}
