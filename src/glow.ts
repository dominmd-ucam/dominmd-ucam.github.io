import * as THREE from 'three';

/**
 * Halo volumétrico (volumetric bloom): la luz de una lámpara, un cristal o una seta ilumina también el aire que la rodea.
 * En vez de marchar por el rayo (raymarching) se usa la integral exacta de una luz puntual en niebla homogénea:
 *   ∫ dx / (h² + x²) = (atan(b/h) − atan(a/h)) / h
 * con h = distancia de la luz al rayo de la cámara y el tramo cortado en la profundidad de la escena. Así una pared tapa el halo
 * que queda detrás, no hay grano ni pasos que contar, y cada luz cuesta dos arcotangentes por píxel.
 */
export interface GlowLight {
  pos: THREE.Vector3;
  color: THREE.Color;
  /** fuerza del halo; se puede cambiar cada fotograma (0 = apagada) */
  power: number;
  /** alcance en metros: a esa distancia del centro el halo ya es 0 */
  range: number;
}

const lights: GlowLight[] = [];
/** Todas las luces con halo (las usa scripts/bake-cave.mjs). @public */
export { lights as glowLights };
/** Registra una luz con halo. Se guarda la referencia: basta con cambiar `power` o `pos`. */
export function addGlow(pos: THREE.Vector3, color: THREE.ColorRepresentation, power: number, range: number): GlowLight {
  const l = { pos, color: new THREE.Color(color), power, range };
  lights.push(l);
  return l;
}

/** Distancia a la que un halo se apaga del todo (m). */
const FAR = 45;

/**
 * Elige cada fotograma las luces más importantes para la cámara y las deja en uniformes (posición en espacio de cámara).
 * A todas se les resta la importancia de la primera que se queda fuera: al cambiar el grupo elegido ninguna aparece de golpe.
 */
export class GlowSet {
  /** xyz = posición en espacio de cámara, w = alcance */
  readonly pos: THREE.Vector4[];
  readonly color: THREE.Vector3[];
  /** tangente del medio campo de visión (x, y), para reconstruir el rayo */
  readonly tan = new THREE.Vector2(1, 1);
  active = 0;
  private readonly rank: { l: GlowLight; k: number }[] = [];
  private readonly v = new THREE.Vector3();

  constructor(readonly max: number) {
    this.pos = Array.from({ length: max }, () => new THREE.Vector4(0, 0, 0, 1));
    this.color = Array.from({ length: max }, () => new THREE.Vector3());
  }

  update(camera: THREE.PerspectiveCamera) {
    const p = camera.projectionMatrix.elements;
    this.tan.set(1 / p[0], 1 / p[5]);
    let n = 0;
    for (const l of lights) {
      if (l.power <= 0) continue;
      const d = camera.position.distanceTo(l.pos);
      if (d > FAR) continue;
      this.v.copy(l.pos).applyMatrix4(camera.matrixWorldInverse);
      if (this.v.z > l.range) continue; // entera detrás de la cámara
      const slot = (this.rank[n++] ??= { l, k: 0 });
      slot.l = l; slot.k = (l.power * l.range * (1 - THREE.MathUtils.smoothstep(d, FAR * 0.6, FAR))) / (4 + d);
    }
    for (let i = n; i < this.rank.length; i++) this.rank[i].k = -1;
    this.rank.sort((a, b) => b.k - a.k);
    const out = n > this.max ? this.rank[this.max].k : 0;
    this.active = Math.min(n, this.max);
    for (let i = 0; i < this.max; i++) {
      if (i >= this.active) { this.color[i].set(0, 0, 0); continue; }
      const { l, k } = this.rank[i], d = camera.position.distanceTo(l.pos);
      const s = l.power * (1 - THREE.MathUtils.smoothstep(d, FAR * 0.6, FAR)) * (k > 0 ? 1 - out / k : 0);
      this.v.copy(l.pos).applyMatrix4(camera.matrixWorldInverse);
      this.pos[i].set(this.v.x, this.v.y, this.v.z, l.range);
      this.color[i].set(l.color.r * s, l.color.g * s, l.color.b * s);
    }
  }
}
