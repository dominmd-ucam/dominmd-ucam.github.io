import * as THREE from 'three';

const hash = (n: number) => { const s = Math.sin(n * 127.1) * 43758.5453; return (s - Math.floor(s)) * 2 - 1; };
/** Ruido de Perlin 1D (gradientes), −1 a 1. */
function perlin(x: number, seed: number) {
  const i = Math.floor(x), f = x - i, u = f * f * f * (f * (f * 6 - 15) + 10);
  const a = hash(i + seed * 71) * f, b = hash(i + 1 + seed * 71) * (f - 1);
  return (a + (b - a) * u) * 2;
}

/**
 * Sacudida de cámara por "trauma" (Squirrel Eiserloh, GDC 2016): los golpes suman trauma (0–1), que baja solo; la sacudida es su cuadrado,
 * así que uno flojo apenas se nota y uno fuerte pega. Ruido suave y no números al azar, para que vibre en vez de saltar.
 * En 3D solo gira la cámara, no la mueve: moverla la metería en las paredes. Se aplica después de colocar la cámara, que se vuelve a
 * orientar en cada fotograma, así que no deja rastro en el control ni en el seguimiento.
 */
export class CameraShake {
  enabled = true;
  private trauma = 0;
  private t = 0;
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();

  add(v: number) { this.trauma = Math.min(1, this.trauma + v); }
  get amount() { return this.trauma; }

  apply(camera: THREE.Camera, dt: number) {
    if (this.trauma <= 0) return;
    this.t += dt;
    const s = this.enabled ? this.trauma * this.trauma : 0, f = this.t * 13;
    this.trauma = Math.max(0, this.trauma - 0.8 * dt);
    if (!s) return;
    this.e.set(perlin(f, 1) * 0.03 * s, perlin(f, 2) * 0.026 * s, perlin(f, 3) * 0.045 * s);
    camera.quaternion.multiply(this.q.setFromEuler(this.e));
  }
}
