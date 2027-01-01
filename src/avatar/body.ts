import * as THREE from 'three';

/*
 * Medidas del cuerpo. Las piezas del avatar vienen modeladas sobre un muñeco de 2,5 cabezas (piernas de 42 cm y cabeza de 85);
 * aquí se pasan a proporciones más humanas (unas 6 cabezas) sin tocar los .glb: cada hueso estira su parte a lo largo y a lo ancho, y tanto
 * el esqueleto como los vértices se rehacen con la misma mezcla de pesos que usa la animación, así que todas las piezas siguen encajando entre sí.
 */

export interface BodyShape {
  /** altura en metros, de la suela a la coronilla */ height: number;
  /** complexión: grosor de torso, brazos y piernas */ build: number;
  shoulders: number; hips: number; legs: number; arms: number; head: number;
}
export type BodyKey = keyof BodyShape;

export const BODY_DEFAULT: BodyShape = { height: 1.75, build: 1, shoulders: 1, hips: 1, legs: 1, arms: 1, head: 1 };

/** Controles del editor. Las medidas relativas se enseñan en %. */
export const BODY_FIELDS: { key: BodyKey; label: string; min: number; max: number; step: number }[] = [
  { key: 'height', label: 'Altura', min: 1.5, max: 2, step: 0.01 },
  { key: 'build', label: 'Complexión', min: 0.8, max: 1.35, step: 0.01 },
  { key: 'shoulders', label: 'Hombros', min: 0.85, max: 1.2, step: 0.01 },
  { key: 'hips', label: 'Cadera', min: 0.85, max: 1.25, step: 0.01 },
  { key: 'arms', label: 'Brazos', min: 0.9, max: 1.12, step: 0.01 },
  { key: 'legs', label: 'Piernas', min: 0.88, max: 1.12, step: 0.01 },
  { key: 'head', label: 'Cabeza', min: 0.75, max: 1.5, step: 0.01 },
];

export const BODY_PRESETS: { name: string; body: BodyShape }[] = [
  { name: 'Equilibrado', body: BODY_DEFAULT },
  { name: 'Realista', body: { height: 1.78, build: 0.95, shoulders: 1.04, hips: 0.96, legs: 1.04, arms: 1.02, head: 0.8 } },
  { name: 'Robusto', body: { height: 1.78, build: 1.24, shoulders: 1.12, hips: 1.06, legs: 0.97, arms: 1, head: 1 } },
  { name: 'Dibujo animado', body: { height: 1.55, build: 1.15, shoulders: 1, hips: 1, legs: 0.9, arms: 0.95, head: 1.45 } },
];

/** Completa y limita unas medidas guardadas (los avatares antiguos no las traen: salen las normales). */
export function cleanBody(b?: Partial<BodyShape> | null): BodyShape {
  const out = { ...BODY_DEFAULT };
  for (const f of BODY_FIELDS) { const v = b?.[f.key]; if (typeof v === 'number' && Number.isFinite(v)) out[f.key] = Math.min(f.max, Math.max(f.min, v)); }
  return out;
}

/** Longitudes (cm) para una persona de 1,75 m. */
const THIGH = 43.5, SHIN = 41.5, UPPER_ARM = 29.5, FOREARM = 25.5;
/** alto de la coronilla sobre el hueso de la cabeza en el modelo original (cm) */
const CROWN = 78;
/** los clips se pasaron al muñeco encogiendo los desplazamientos de cadera a 0,57: esto los devuelve a unas piernas de 85 cm */
const CLIP_K = 1.76;
/** tramo del muslo (cm del muñeco) que ocupa la entrepierna y cuánto se estira */
const CROTCH = 13, CROTCH_K = 1.3;
const P = 'mixamorig';
const m4 = new THREE.Matrix4(), ONE = new THREE.Vector3(1, 1, 1);

const LEG = /(UpLeg|Leg)$/;
/** ejes con la y hacia abajo y en cm, con origen en `p` */
const down = (p: THREE.Vector3) => new THREE.Matrix4().makeRotationZ(Math.PI).scale(new THREE.Vector3(0.01, 0.01, 0.01)).setPosition(p);

export class BodyRig {
  /** posición local de cada hueso con las medidas actuales */
  readonly local: THREE.Vector3[];
  /** matrices inversas de enlace nuevas (las usa el Skeleton) */
  readonly inverses: THREE.Matrix4[];
  /** escala del conjunto para que la altura salga exacta */
  scale = 1;
  /** cuánto crecen los desplazamientos de cadera de los clips con las piernas nuevas */
  legK = 1;
  private hipY = 0;
  /** longitud real de la pierna en metros: marca el largo de la zancada */
  legLen = 1;
  /** reposo del muñeco original */
  readonly rest: THREE.Matrix4[];
  private readonly raw: THREE.Vector3[];
  private readonly parent: number[];
  /** ejes en los que se estira cada parte (inversos, muñeco original) y los mismos en el cuerpo nuevo */
  readonly axes0: THREE.Matrix4[];
  private axes: THREE.Matrix4[] = [];
  /** estirado de cada parte */
  private S: THREE.Vector3[] = [];
  /** tramos a lo largo del hueso: [desde (cm), cm nuevos ahí, estirado]; null = estirado uniforme */
  private spans: ([number, number, number][] | null)[] = [];
  private readonly idx = new Map<string, number>();

  constructor(private bones: THREE.Object3D[], inv0: THREE.Matrix4[]) {
    bones.forEach((b, i) => this.idx.set(b.name.replace(P, ''), i));
    this.rest = inv0.map((m) => m.clone().invert());
    this.parent = bones.map((b) => bones.indexOf(b.parent as THREE.Object3D));
    this.raw = bones.map((_, i) => {
      const v = new THREE.Vector3().setFromMatrixPosition(this.rest[i]);
      return this.parent[i] < 0 ? v : v.applyMatrix4(inv0[this.parent[i]]);
    });
    // las piernas se estiran en vertical y no a lo largo del hueso, que va algo inclinado: así los bajos quedan horizontales
    this.axes0 = bones.map((b, i) => LEG.test(b.name) ? down(new THREE.Vector3().setFromMatrixPosition(this.rest[i])).invert() : inv0[i]);
    this.local = this.raw.map((v) => v.clone());
    this.inverses = inv0.map((m) => m.clone());
  }

  /** Altura (cm) del hueso de la cadera que corresponde a la del clip `h`. */
  hipHeight(h: number) {
    return this.hipY * 100 + (h - this.rest[this.at('Hips')].elements[13] * 100) * this.legK;
  }

  /** Posición de un hueso en el esqueleto (nombre sin «mixamorig»). */
  at(name: string) { return this.idx.get(name)!; }

  private len(name: string) { return this.raw[this.idx.get(name)!].y; }

  /** Estirado de cada hueso en sus ejes: x = lateral, y = a lo largo, z = fondo (en la clavícula y el brazo, x es el fondo y z el alto). */
  private stretch(name: string, b: BodyShape, out: THREE.Vector3): THREE.Vector3 {
    const g = b.build, limb = 0.4 + 0.6 * g; // brazos, manos y cuello engordan menos que la barriga
    const side = name.startsWith('Left') ? 'Left' : 'Right', part = name.replace(/^(Left|Right)/, '');
    if (part.startsWith('Hand')) return out.setScalar(0.57 * (0.75 + 0.25 * g));
    switch (part) {
      case 'Hips': return out.set(0.47 * g * b.hips, 0.72, 0.35 * g);
      case 'Spine': return out.set(0.44 * g * (0.5 + 0.5 * b.hips), 0.84, 0.335 * g);
      case 'Spine1': return out.set(0.48 * g * (0.6 + 0.4 * b.shoulders), 0.84, 0.35 * g);
      case 'Spine2': return out.set(0.54 * b.shoulders * (0.6 + 0.4 * g), 0.84, 0.38 * g);
      case 'Neck': return out.set(0.45 * limb, 0.42, 0.45 * limb);
      case 'Head': return out.set(0.31 * b.head, 0.34 * b.head, 0.325 * b.head);
      case 'Shoulder': return out.set(0.38 * limb, 0.52 * b.shoulders, 0.48 * limb);
      case 'Arm': return out.set(0.5 * limb, UPPER_ARM * b.arms / this.len(`${side}ForeArm`), 0.5 * limb);
      case 'ForeArm': return out.set(0.47 * limb, FOREARM * b.arms / this.len(`${side}Hand`), 0.47 * limb);
      case 'UpLeg': return out.set(0.47 * g * (0.5 + 0.5 * b.hips), THIGH * b.legs / this.len(`${side}Leg`), 0.365 * g);
      case 'Leg': return out.set(0.44 * limb, SHIN * b.legs / this.len(`${side}Foot`), 0.4 * limb);
      case 'Foot': case 'ToeBase': return out.set(0.45, 0.72, 0.72); // igual a lo largo y a lo alto: la suela sigue plana
      default: return out.setScalar(1);
    }
  }

  /** Recalcula esqueleto y transformaciones para unas medidas. */
  set(b: BodyShape) {
    const S = this.bones.map((x) => this.stretch(x.name.replace(P, ''), b, new THREE.Vector3()));
    // los extremos (Head_end, ToeBase_end) siguen a su hueso
    this.bones.forEach((x, i) => { if (/_end$/.test(x.name) && this.parent[i] >= 0) S[i].copy(S[this.parent[i]]); });
    const at = (n: string) => this.idx.get(n)!;
    this.S = S;
    const root = at('Hips');
    /*
     * Más allá de una articulación se sigue con el estirado del hueso vecino. Así dos vértices a la misma altura bajan lo mismo aunque
     * repartan distinto sus pesos (bajos de pantalón rectos), y el talón o la cadera no se alargan como la pierna.
     */
    const span = (from: [number, number], ...rest: [number, number][]) => { // [desde, estirado]…; el 0 del hueso se queda en 0
      const out: [number, number, number][] = [[-1e3, -1e3 * from[1], from[1]]];
      let y = 0;
      rest.forEach(([at, k], n) => { if (n) y += (at - rest[n - 1][0]) * rest[n - 1][1]; out.push([at, y, k]); });
      return out;
    };
    this.spans = this.bones.map((x) => {
      const name = x.name.replace(P, ''), [, side, part] = /^(Left|Right)(UpLeg|Leg|Arm|ForeArm)$/.exec(name) ?? [];
      const L = (n: string) => this.len(side + n), k = (n: string) => S[at(side + n)].y;
      // la entrepierna baja menos que el resto del muslo
      if (name === 'Hips' || part === 'UpLeg') {
        const len = this.len('LeftLeg'), low = (len * S[at('LeftUpLeg')].y - CROTCH * CROTCH_K) / (len - CROTCH), hip = S[root].y;
        if (part) return span([0, hip], [0, CROTCH_K], [CROTCH, low], [len, k('Leg')]);
        const j = this.raw[at('LeftUpLeg')].y; // negativo: por debajo de la cadera
        return [[-1e3, j * hip - CROTCH * CROTCH_K - (1e3 + j - CROTCH) * low, low], [j - CROTCH, j * hip - CROTCH * CROTCH_K, CROTCH_K], [j, j * hip, hip]];
      }
      if (part === 'Leg') return span([0, k('UpLeg')], [0, k('Leg')], [L('Foot'), 0.72]);
      if (part === 'Arm') return span([0, 0.6], [0, k('Arm')], [L('ForeArm'), k('ForeArm')]);
      if (part === 'ForeArm') return span([0, k('Arm')], [0, k('ForeArm')], [L('Hand'), k('Hand')]);
      return null;
    });

    // esqueleto nuevo: cada articulación va donde la lleva el estirado de su hueso padre (la raíz se ajusta al final para pisar el suelo)
    const now: THREE.Matrix4[] = [], v = new THREE.Vector3(), scale = new THREE.Vector3();
    this.axes = [];
    const layout = (hipY: number) => {
      now.length = 0;
      this.bones.forEach((b, i) => {
        const p = this.parent[i], m = this.rest[i].clone();
        v.setFromMatrixPosition(m);
        if (p >= 0) this.warp(p, v.applyMatrix4(this.axes0[p]), scale).applyMatrix4(this.axes[p]); else v.y = hipY;
        this.axes[i] = LEG.test(b.name) ? down(v) : m;
        m.setPosition(v); now.push(m);
      });
    };
    const Y = (n: string) => now[at(n)].elements[13];
    layout(1);
    const hipY = this.hipY = 1 - Y('LeftFoot') + this.rest[at('LeftFoot')].elements[13] * S[at('LeftFoot')].y;
    layout(hipY);
    this.bones.forEach((_, i) => {
      v.setFromMatrixPosition(now[i]);
      this.local[i].copy(this.parent[i] < 0 ? v : v.applyMatrix4(m4.copy(now[this.parent[i]]).invert()));
      this.inverses[i].copy(now[i]).invert();
    });
    const thigh = this.local[at('LeftLeg')].length(), shin = this.local[at('LeftFoot')].length();
    this.legK = CLIP_K * (thigh + shin) / 85;
    const head = at('Head');
    this.scale = b.height / (now[head].elements[13] + CROWN / 100 * S[head].y);
    this.legLen = (thigh + shin) / 100 * this.scale;
  }

  /** Lleva un punto (en los ejes de la parte `b`, cm) a su sitio en el cuerpo nuevo; `scale` recibe el estirado que se le ha aplicado. */
  private warp(b: number, v: THREE.Vector3, scale: THREE.Vector3): THREE.Vector3 {
    const y = v.y, spans = this.spans[b];
    scale.copy(this.S[b]);
    v.multiply(scale);
    if (spans) {
      let s = spans[0];
      for (const x of spans) if (y >= x[0]) s = x;
      v.y = s[1] + (y - s[0]) * s[2]; scale.y = s[2];
    }
    return v;
  }

  /**
   * Pone el esqueleto de un aventurero, que trae sus propias articulaciones en la postura de enlace del archivo, con las medidas `b` (relativas a
   * las suyas) y le ajusta la malla: cada punto se estira en los ejes de sus huesos y vuelve a la postura de enlace, ya con las articulaciones en
   * su sitio. `inv0`: inversas de enlace del archivo, en el orden de este esqueleto y detrás los huesos de más, hijos de la cadera; `ankle` y
   * `tall`: altura (m) del tobillo y de la coronilla en el diseño; `height`: altura final. Devuelve la geometría, las inversas y el sitio de los huesos de más.
   */
  hero(src: THREE.BufferGeometry, inv0: THREE.Matrix4[], b: BodyShape, { ankle, tall, height }: { ankle: number; tall: number; height: number }, hang: number[]) {
    // `hang`: padre de cada hueso de más (los que van detrás de los del avatar); se estira como el hueso del que cuelga
    const nb = this.bones.length, root = this.at('Hips'), up = (i: number) => this.parent[i] ?? hang[i - nb], base = (i: number): number => i < nb ? i : base(hang[i - nb]), name = (i: number) => this.bones[base(i)].name.replace(P, '');
    const one = { ...BODY_DEFAULT }, K = inv0.map((_, i) => this.stretch(name(i), b, new THREE.Vector3()).divide(this.stretch(name(i), one, new THREE.Vector3())));
    this.bones.forEach((x, i) => { if (/_end$/i.test(x.name) && this.parent[i] >= 0) K[i].copy(K[this.parent[i]]); });
    const bind0 = inv0.map((m) => m.clone().invert()), v = new THREE.Vector3();
    /** posición de cada hueso en los ejes del suyo (cm), tal como viene */
    const t0 = inv0.map((_, i) => up(i) < 0 ? new THREE.Vector3() : new THREE.Vector3().setFromMatrixPosition(m4.copy(inv0[up(i)]).multiply(bind0[i])));
    // a lo largo de brazos y piernas, más allá de la articulación manda el hueso vecino: la bota no se alarga con la pierna
    const limb = inv0.map((_, i) => {
      const [, side, part] = /^(Left|Right)(.*)$/.exec(name(i)) ?? [], next = { UpLeg: 'Leg', Leg: 'Foot', Arm: 'ForeArm', ForeArm: 'Hand' }[part], c = next ? this.at(side + next) : -1;
      return c < 0 ? null : { len: t0[c].y, before: K[up(i)].y, after: K[c].y };
    });
    const pull = (i: number, q: THREE.Vector3) => {
      const y = q.y, s = K[i], l = limb[i];
      q.multiply(s);
      if (l) q.y = y < 0 ? y * l.before : y < l.len ? y * s.y : l.len * s.y + (y - l.len) * l.after;
      return q;
    };
    const t1 = t0.map((t, i) => up(i) < 0 ? t : pull(up(i), t.clone())), bind: THREE.Matrix4[] = [];
    inv0.forEach((_, i) => {
      if (up(i) < 0) { bind.push(bind0[i].clone()); return; }
      const m = inv0[up(i)].clone().multiply(bind0[i]);
      bind.push(m.setPosition(t1[i]).premultiply(bind[up(i)]));
    });
    // alturas (cm) desde la cadera
    const drop = (B: THREE.Matrix4[], n: string) => v.setFromMatrixPosition(m4.copy(B[root]).invert().multiply(B[this.at(n)])).y;
    this.hipY = ankle - drop(bind, 'LeftFoot') / 100;
    const crown = tall - (ankle - drop(bind0, 'LeftFoot') / 100 + drop(bind0, 'Head') / 100);
    const thigh = t1[this.at('LeftLeg')].length(), shin = t1[this.at('LeftFoot')].length();
    this.legK = CLIP_K * (thigh + shin) / 85;
    this.scale = height / (this.hipY + drop(bind, 'Head') / 100 + crown * K[this.at('Head')].y);
    this.legLen = (thigh + shin) / 100 * this.scale;
    this.bones.forEach((_, i) => this.local[i].copy(t1[i]));
    const extra = t1.slice(this.bones.length);

    if (K.every((k) => k.distanceToSquared(ONE) < 1e-8)) return { geometry: src, inverses: inv0, extra };
    const pos = src.attributes.position, nor = src.attributes.normal, J = src.attributes.skinIndex, W = src.attributes.skinWeight, n = pos.count;
    const p2 = new Float32Array(n * 3), n2 = new Float32Array(n * 3), q = new THREE.Vector3(), nq = new THREE.Vector3(), sum = new THREE.Vector3(), nsum = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      q.fromBufferAttribute(pos, i); nq.fromBufferAttribute(nor, i); sum.set(0, 0, 0); nsum.set(0, 0, 0);
      let total = 0;
      for (let k = 0; k < 4; k++) {
        const w = W.getComponent(i, k); if (!w) continue;
        const x = J.getComponent(i, k);
        total += w;
        sum.addScaledVector(pull(x, v.copy(q).applyMatrix4(inv0[x])).applyMatrix4(bind[x]), w);
        // las normales se estiran al revés
        nsum.addScaledVector(v.copy(nq).transformDirection(inv0[x]).divide(K[x]).transformDirection(bind[x]), w);
      }
      sum.divideScalar(total || 1).toArray(p2, i * 3);
      nsum.normalize().toArray(n2, i * 3);
    }
    const geometry = new THREE.BufferGeometry();
    for (const k in src.attributes) geometry.setAttribute(k, src.attributes[k]);
    geometry.setIndex(src.index);
    geometry.setAttribute('position', new THREE.BufferAttribute(p2, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(n2, 3));
    return { geometry, inverses: bind.map((m) => m.invert()), extra };
  }

  /** Copia de una pieza con las medidas puestas (posiciones y normales; lo demás se comparte con el original). `puff` la separa del cuerpo esos cm (`legPuff`, en la parte de las piernas). */
  bake(src: THREE.BufferGeometry, puff = 0, legPuff = puff): THREE.BufferGeometry {
    const pos = src.attributes.position, nor = src.attributes.normal, J = src.attributes.skinIndex, W = src.attributes.skinWeight;
    const out = new THREE.BufferGeometry();
    for (const k in src.attributes) out.setAttribute(k, src.attributes[k]);
    out.setIndex(src.index);
    for (const g of src.groups) out.addGroup(g.start, g.count, g.materialIndex);
    if (!J || !W) return out;
    const n = pos.count, p2 = new Float32Array(n * 3), n2 = nor ? new Float32Array(n * 3) : null;
    // para separar la tela se usa una normal común a los vértices repetidos de las costuras: si no, se abrirían
    const seam = new Map<string, [THREE.Vector3, number]>(), keys: string[] = [];
    const m = new THREE.Matrix4(), e = m.elements, one = new THREE.Matrix4(), n3 = new THREE.Matrix3(), v = new THREE.Vector3(), q = new THREE.Vector3(), sum = new THREE.Vector3(), scale = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      e.fill(0); sum.set(0, 0, 0);
      let total = 0, legs = 0;
      q.fromBufferAttribute(pos, i);
      for (let k = 0; k < 4; k++) {
        const w = W.getComponent(i, k); if (!w) continue;
        const b = J.getComponent(i, k);
        total += w; if (LEG.test(this.bones[b].name)) legs += w;
        sum.addScaledVector(this.warp(b, v.copy(q).applyMatrix4(this.axes0[b]), scale).applyMatrix4(this.axes[b]), w);
        // parte lineal, para las normales
        one.copy(this.axes[b]).scale(scale).multiply(this.axes0[b]);
        for (let c = 0; c < 11; c++) e[c] += one.elements[c] * w;
      }
      if (!total) { m.identity(); sum.copy(q); total = 1; }
      e[15] = 1;
      sum.divideScalar(total).toArray(p2, i * 3);
      if (!nor || !n2) continue;
      v.fromBufferAttribute(nor, i).applyMatrix3(n3.getNormalMatrix(m)).normalize().toArray(n2, i * 3);
      if (!puff && !legPuff) continue;
      v.multiplyScalar(puff + (legPuff - puff) * (total ? legs / total : 0));
      const k = `${Math.round(q.x * 1e4)},${Math.round(q.y * 1e4)},${Math.round(q.z * 1e4)}`, s = seam.get(k);
      keys.push(k); if (s) { s[0].add(v); s[1]++; } else seam.set(k, [v.clone(), 1]);
    }
    if (keys.length) {
      for (const [s, c] of seam.values()) s.multiplyScalar(0.01 / c);
      for (let i = 0; i < n; i++) { const s = seam.get(keys[i])![0]; p2[i * 3] += s.x; p2[i * 3 + 1] += s.y; p2[i * 3 + 2] += s.z; }
    }
    out.setAttribute('position', new THREE.BufferAttribute(p2, 3));
    if (n2) out.setAttribute('normal', new THREE.BufferAttribute(n2, 3));
    return out;
  }
}
