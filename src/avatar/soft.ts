import type * as THREE from 'three';

/** Gesto del aventurero, encima del clip: parpadeo y cejas que se levantan en el aire. */
export class Soft {
  private eyes?: THREE.Bone;
  private brows?: THREE.Bone;
  private blinkAt = 1.5;
  private clock = 0;
  private brow = 0;

  constructor(bones: THREE.Bone[]) {
    this.eyes = bones.find((b) => b.name === 'Eyes');
    this.brows = bones.find((b) => b.name === 'Brows');
  }

  update(dt: number, airborne: boolean) {
    this.clock += dt;
    // cierra y abre en 0,16 s, cada 2–5 s; a veces, doble
    const since = this.clock - this.blinkAt, shut = since > 0 ? Math.max(0, 1 - Math.abs(since / 0.08 - 1)) : 0;
    if (since > 0.16) this.blinkAt = this.clock + (Math.random() < 0.15 ? 0.1 : 2 + Math.random() * 3);
    this.eyes?.scale.set(1, 1 - 0.93 * shut, 1);
    this.brow += ((airborne ? 1 : 0) - this.brow) * Math.min(1, dt * 12);
    this.brows?.scale.set(1, 1 + 0.12 * this.brow, 1);
  }
}
