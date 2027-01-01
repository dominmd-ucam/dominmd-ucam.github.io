import * as THREE from 'three';

/**
 * Mezcla de clips para los NPC (Misu y Claudito) con las mismas reglas que el protagonista:
 * - el clip nuevo entra desde el peso que ya tenía (si aún se estaba desvaneciendo no se reinicia: no hay salto de pose);
 * - los pesos se reparten cada fotograma y siempre suman 1 (nunca asoma la pose de reposo del esqueleto);
 * - los clips de una vez (saludo) se quedan en su último fotograma mientras se desvanecen.
 */
export class ClipBlender {
  private w = new Map<string, number>();
  private fade = 0.25;
  current = '';

  constructor(private mixer: THREE.AnimationMixer, readonly actions: Record<string, THREE.AnimationAction>) {
    for (const a of Object.values(actions)) if (a.loop === THREE.LoopOnce) a.clampWhenFinished = true;
  }

  /** Pasa a `name` en `fade` segundos. `restart`: vuelve a empezar el clip aunque siga sonando (un saludo nuevo). */
  play(name: string, fade = 0.25, restart = false) {
    const a = this.actions[name];
    if (!a || (this.current === name && !restart)) return;
    const had = this.w.get(name) ?? 0;
    if (!a.isRunning() || restart && had < 0.05 || a.loop === THREE.LoopOnce && had < 0.05) a.reset();
    a.play();
    this.w.set(name, had);
    this.current = name;
    this.fade = Math.max(0.01, fade);
  }

  /** Peso actual (0–1) de un clip. */
  weight(name: string) { return this.w.get(name) ?? 0; }

  update(dt: number) {
    const step = dt / this.fade;
    if (!this.w.has(this.current) && this.actions[this.current]) this.w.set(this.current, 0);
    let sum = 0;
    for (const [k, v] of this.w) {
      const n = THREE.MathUtils.clamp(v + (k === this.current ? step : -step), 0, 1);
      if (n === 0 && k !== this.current) { this.w.delete(k); this.actions[k].stop(); } else { this.w.set(k, n); sum += n; }
    }
    for (const [k, v] of this.w) this.actions[k].setEffectiveWeight(sum > 0 ? v / sum : 1);
    this.mixer.update(dt);
  }
}

/**
 * Velocidad (m/s, en los ejes del modelo) a la que el clip de andar no patina: se reproduce el clip solo,
 * se sigue el pie que está más bajo (el apoyado) y se mide cuánto retrocede por segundo.
 */
export function naturalSpeed(root: THREE.Object3D, clip: THREE.AnimationClip, feet: THREE.Object3D[], samples = 48): number {
  if (feet.length < 2) return 0;
  const mixer = new THREE.AnimationMixer(root), a = mixer.clipAction(clip);
  a.play();
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert(), v = new THREE.Vector3();
  const pos = (t: number) => {
    mixer.setTime(t);
    root.updateMatrixWorld(true);
    return feet.map((f) => f.getWorldPosition(v).applyMatrix4(inv).clone());
  };
  const dt = clip.duration / samples;
  let dist = 0, time = 0;
  let prev = pos(0);
  for (let i = 1; i <= samples; i++) {
    const cur = pos(i * dt);
    // el pie apoyado es el más bajo en los dos instantes
    const k = cur[0].y + prev[0].y <= cur[1].y + prev[1].y ? 0 : 1;
    const dz = prev[k].z - cur[k].z;
    if (dz > 0) { dist += dz; time += dt; }
    prev = cur;
  }
  a.stop(); mixer.uncacheRoot(root);
  return time > 0 ? dist / time : 0;
}
