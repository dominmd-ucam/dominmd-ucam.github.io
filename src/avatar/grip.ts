import * as THREE from 'three';

/*
 * Manos apoyadas en un objeto que se mueve (contact rigging). El objeto manda: aquí solo se doblan hombro, codo y muñeca para que
 * la palma quede justo en el punto elegido de su superficie, mirando hacia dentro. El punto sale de un rayo contra la malla de
 * verdad (ver src/world/carry.ts) y la palma, de los vértices de la mano que lleva puesta el avatar, así que vale para cualquier talla.
 * Método de la skill threejs-contact-rigging (marginsystems/threejs-game-rendering, MIT), reescrito en los ejes del esqueleto (cm).
 */

/** Apoyo de una mano, en los ejes del objeto (m): punto de la superficie, normal hacia fuera y hacia dónde apuntan los dedos. */
export interface Contact { point: THREE.Vector3; normal: THREE.Vector3; fingers: THREE.Vector3 }
export interface Hold {
  object: THREE.Object3D;
  /** mano izquierda y derecha */
  hands: [Contact, Contact];
  /** cuánto se cierran los dedos sobre el objeto (rad por falange; 0 = mano plana) */
  curl: number;
  /** 0 = brazos del clip, 1 = palmas en el objeto */
  weight: number;
  /** 0–1: cuánto se agacha para llegar */
  bend: number;
  /** Coloca el objeto en el mundo. `bob`: lo que sube o baja la cadera respecto a estar de pie (m). Se llama antes de doblar los brazos. */
  pose(bob: number): void;
}

const P = 'mixamorig', SIDES = ['Left', 'Right'] as const;
type Side = (typeof SIDES)[number];
const FINGERS = ['Index', 'Middle', 'Ring', 'Pinky'];
const SPINE = ['Hips', 'Spine', 'Spine1', 'Spine2'];

/** Palma en los ejes de la muñeca (cm): punto de la piel, normal que sale de ella y dirección de los dedos. */
interface Palm { point: THREE.Vector3; normal: THREE.Vector3; along: THREE.Vector3 }

const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion();
const m1 = new THREE.Matrix4(), m2 = new THREE.Matrix4();

/** Giro que lleva la pareja de ejes (a, b) a (c, d). */
function frame(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, out: THREE.Quaternion) {
  const basis = (x: THREE.Vector3, y: THREE.Vector3, m: THREE.Matrix4) => {
    const e1 = x.clone().normalize(), e2 = y.clone().addScaledVector(e1, -y.dot(e1)).normalize();
    return m.makeBasis(e1, e2, e1.clone().cross(e2));
  };
  basis(a, b, m1).transpose();
  return out.setFromRotationMatrix(basis(c, d, m2).multiply(m1));
}

export class Grip {
  private palms: Record<Side, Palm> | null = null;
  private key = '';
  /** dedos y muñecas tal como los dejó el clip, para devolverlos antes del fotograma siguiente */
  private saved: [THREE.Object3D, THREE.Quaternion][] = [];
  private held = false;
  /** lo que le faltó a cada brazo para llegar (cm), de la última vez */
  readonly short = [0, 0];

  constructor(private bones: Record<string, THREE.Object3D>, private rest: (name: string) => THREE.Quaternion) {
    for (const s of SIDES) for (const n of ['', ...FINGERS.flatMap((f) => [1, 2, 3].map((i) => f + i))]) {
      const b = bones[`${P}${s}Hand${n}`];
      if (b) this.saved.push([b, new THREE.Quaternion()]);
    }
  }

  /** Antes de avanzar los clips: three no reescribe las pistas que no cambian, así que lo retocado se quita a mano. */
  restore() {
    if (!this.held) return;
    for (const [b, q] of this.saved) b.quaternion.copy(q);
    this.held = false;
  }

  /** Mide las palmas sobre las mallas puestas (solo cuando cambian). */
  private measure(meshes: THREE.SkinnedMesh[]) {
    const key = meshes.map((m) => m.geometry.uuid).join();
    if (this.palms && key === this.key) return this.palms;
    this.key = key;
    return (this.palms = { Left: this.palm('Left', meshes), Right: this.palm('Right', meshes) });
  }

  private palm(side: Side, meshes: THREE.SkinnedMesh[]): Palm {
    const at = (n: string) => this.bones[`${P}${side}Hand${n}`].position; // los nudillos cuelgan de la muñeca
    const along = at('Middle1').clone().normalize();
    const normal = new THREE.Vector3().subVectors(at('Index1'), at('Pinky1')).cross(along).multiplyScalar(side === 'Left' ? 1 : -1).normalize();
    const center = at('Middle1').clone().multiplyScalar(0.62), size = at('Middle1').length();
    let depth = 0;
    for (const mesh of meshes) {
      const g = mesh.geometry, pos = g.attributes.position, idx = g.attributes.skinIndex, wgt = g.attributes.skinWeight;
      const k = mesh.skeleton.bones.findIndex((b) => b.name === `${P}${side}Hand`);
      if (k < 0 || !idx) continue;
      const toWrist = mesh.skeleton.boneInverses[k].clone().multiply(mesh.bindMatrix);
      for (let i = 0; i < pos.count; i++) {
        let w = 0;
        for (let j = 0; j < 4; j++) if (idx.getComponent(i, j) === k) w += wgt.getComponent(i, j);
        if (w < 0.5) continue;
        v1.fromBufferAttribute(pos, i).applyMatrix4(toWrist).sub(center);
        const d = v1.dot(normal);
        if (v1.addScaledVector(normal, -d).length() < size * 0.35) depth = Math.max(depth, d);
      }
    }
    return { point: center.addScaledVector(normal, depth || size * 0.2), normal, along };
  }

  /** `armature`: nodo del que cuelga la cadera (con su matriz del mundo al día). */
  apply(h: Hold, armature: THREE.Object3D, meshes: THREE.SkinnedMesh[]) {
    if (h.weight <= 0) return;
    const palms = this.measure(meshes), toRig = this.toRig(h, armature);
    for (const [b, q] of this.saved) q.copy(b.quaternion);
    this.held = true;
    SIDES.forEach((s, i) => { this.short[i] = this.arm(s, h.hands[i], h, palms[s], toRig); });
  }

  private toRig(h: Hold, armature: THREE.Object3D) {
    h.object.updateWorldMatrix(true, false);
    return new THREE.Matrix4().copy(armature.matrixWorld).invert().multiply(h.object.matrixWorld);
  }

  /** Lo que le falta al brazo que menos llega con la postura actual del tronco (cm; negativo = le sobra). */
  missing(h: Hold, armature: THREE.Object3D, meshes: THREE.SkinnedMesh[]): number {
    const palms = this.measure(meshes), toRig = this.toRig(h, armature);
    return Math.max(...SIDES.map((s, i) => { const g = this.goal(s, h.hands[i], palms[s], toRig); return g.goal.distanceTo(g.start) - g.a - g.b; }));
  }

  /** Hombro y sitio de la muñeca (con su giro) para que la palma toque el punto, en los ejes del esqueleto. */
  private goal(side: Side, c: Contact, palm: Palm, toRig: THREE.Matrix4) {
    const get = (n: string) => this.bones[`${P}${side}${n}`];
    const qp = new THREE.Quaternion(), start = new THREE.Vector3();
    for (const b of [...SPINE.map((n) => this.bones[P + n]), get('Shoulder')]) { start.add(v1.copy(b.position).applyQuaternion(qp)); qp.multiply(b.quaternion); }
    start.add(v1.copy(get('Arm').position).applyQuaternion(qp));
    const hit = c.point.clone().applyMatrix4(toRig), normal = c.normal.clone().transformDirection(toRig), along = c.fingers.clone().transformDirection(toRig);
    const qw = frame(palm.normal, palm.along, normal.negate(), along, new THREE.Quaternion());
    const goal = hit.sub(v1.copy(palm.point).applyQuaternion(qw));
    return { qp, start, qw, goal, a: get('ForeArm').position.length(), b: get('Hand').position.length() };
  }

  private arm(side: Side, c: Contact, h: Hold, palm: Palm, toRig: THREE.Matrix4): number {
    const get = (n: string) => this.bones[`${P}${side}${n}`];
    const arm = get('Arm'), fore = get('ForeArm'), hand = get('Hand');
    const { qp, start, qw, goal, a, b } = this.goal(side, c, palm, toRig);
    const qa = qp.clone().multiply(arm.quaternion), qf = qa.clone().multiply(fore.quaternion);
    const axis = goal.clone().sub(start), dist = axis.length();
    axis.normalize();
    const reach = THREE.MathUtils.clamp(dist, Math.abs(a - b) + 0.5, (a + b) * 0.998);
    // el codo cae hacia fuera y abajo (+x es la izquierda del personaje, −y su espalda, +z el suelo)
    const pole = v2.set(side === 'Left' ? 0.55 : -0.55, -0.35, 1); pole.addScaledVector(axis, -pole.dot(axis)).normalize();
    const along1 = (a * a - b * b + reach * reach) / (2 * reach);
    const elbow = start.clone().addScaledVector(axis, along1).addScaledVector(pole, Math.sqrt(Math.max(0, a * a - along1 * along1)));
    const wrist = start.clone().addScaledVector(axis, reach);
    const aim = (q: THREE.Quaternion, child: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) =>
      q.premultiply(q1.setFromUnitVectors(v1.copy(child.position).applyQuaternion(q).normalize(), v3.subVectors(to, from).normalize()));
    const base = [arm.quaternion.clone(), fore.quaternion.clone(), hand.quaternion.clone()];
    aim(qa, fore, start, elbow);
    qf.copy(qa).multiply(fore.quaternion); aim(qf, hand, elbow, wrist);
    // medio giro de la muñeca se lo lleva el antebrazo, como en un brazo de verdad: si no, la manga se retuerce en un punto
    const rest = this.rest(hand.name), bone = v1.copy(hand.position).normalize();
    q2.copy(rest).invert().premultiply(q1.copy(qf).invert().multiply(qw)); // giro de más sobre el reposo, en los ejes del antebrazo
    const half = Math.atan2(q2.x * bone.x + q2.y * bone.y + q2.z * bone.z, q2.w);
    qf.multiply(q1.setFromAxisAngle(bone, THREE.MathUtils.clamp(Math.atan2(Math.sin(half * 2), Math.cos(half * 2)) / 2, -1.2, 1.2)));
    arm.quaternion.copy(qp.invert().multiply(qa));
    fore.quaternion.copy(q1.copy(qa).invert().multiply(qf));
    hand.quaternion.copy(q1.copy(qf).invert().multiply(qw));
    [arm, fore, hand].forEach((o, i) => o.quaternion.slerp(base[i], 1 - h.weight));
    this.fingers(side, palm, h);
    return Math.max(0, dist - reach);
  }

  /** Dedos rectos sobre la cara plana o cerrados alrededor del objeto. */
  private fingers(side: Side, palm: Palm, h: Hold) {
    for (const f of FINGERS) {
      const q = new THREE.Quaternion(); // giro del hueso padre respecto a la muñeca
      for (let i = 1; i <= 3; i++) {
        const o = this.bones[`${P}${side}Hand${f}${i}`], tip = this.bones[`${P}${side}Hand${f}${i + 1}`];
        if (!o || !tip) break;
        const want = q.clone().multiply(this.rest(o.name)), ang = h.curl * (i - 0.5);
        const dir = v2.copy(palm.along).multiplyScalar(Math.cos(ang)).addScaledVector(palm.normal, Math.sin(ang));
        want.premultiply(q1.setFromUnitVectors(v1.copy(tip.position).applyQuaternion(want).normalize(), dir));
        o.quaternion.slerp(q.invert().multiply(want), h.weight);
        q.copy(want);
      }
    }
  }
}
