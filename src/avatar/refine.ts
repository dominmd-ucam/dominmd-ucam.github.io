import * as THREE from 'three';
import type { BodyRig } from './body';

/*
 * Repaso de las piezas al cargarlas. Venían pensadas para brazos y piernas cortísimos: con la malla reducida había triángulos que cruzaban
 * codo o rodilla de lado a lado y, al doblar una extremidad larga, quedaban como una tela tirante. Aquí se parten esas aristas y se
 * reparten los pesos de cada articulación según la distancia a ella.
 */

/** Medio ancho (cm del muñeco) de la zona que dobla y largo máximo de una arista cerca de la articulación. */
const BEND = 3.2, NEAR = 11, EDGE = 3;
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

interface Joint { up: number; low: number; inv: THREE.Matrix4 }

const cache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();

/** `skirt`: tela que cuelga por debajo de la cadera (camisetas largas y vestidos): sigue a los muslos para que no la atraviesen. */
export function refine(src: THREE.BufferGeometry, rig: BodyRig, skirt: boolean): THREE.BufferGeometry {
  const hit = cache.get(src);
  if (hit) return hit;
  const { skinIndex: J, skinWeight: W, position: P } = src.attributes;
  if (!J || !W || !src.index) return src;
  const at = (n: string) => rig.at(n);
  const joints: Joint[] = [];
  for (const s of ['Left', 'Right']) {
    joints.push({ up: at(`${s}Arm`), low: at(`${s}ForeArm`), inv: rig.axes0[at(`${s}ForeArm`)] });
    joints.push({ up: at(`${s}UpLeg`), low: at(`${s}Leg`), inv: rig.axes0[at(`${s}Leg`)] });
  }
  const names = Object.keys(src.attributes).filter((k) => k !== 'skinIndex' && k !== 'skinWeight');
  const data = names.map((k) => { const a = src.attributes[k], out: number[] = []; for (let i = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) out.push(a.getComponent(i, c)); return out; });
  const size = names.map((k) => src.attributes[k].itemSize);
  const pos = data[names.indexOf('position')];
  const skin: Map<number, number>[] = [];
  for (let i = 0; i < P.count; i++) { const m = new Map<number, number>(); for (let k = 0; k < 4; k++) { const w = W.getComponent(i, k); if (w > 0) m.set(J.getComponent(i, k), (m.get(J.getComponent(i, k)) ?? 0) + w); } skin.push(m); }
  let tris = Array.from(src.index.array as ArrayLike<number>);

  // 1) parte las aristas largas junto a codos y rodillas (la decisión depende solo de los dos extremos: los triángulos vecinos coinciden y no se abren grietas)
  const va = new THREE.Vector3(), vb = new THREE.Vector3();
  const bends = joints.filter((j) => skin.some((m) => m.has(j.up) || m.has(j.low)));
  const long = (a: number, b: number) => bends.some((j) => {
    va.fromArray(pos, a * 3).applyMatrix4(j.inv); vb.fromArray(pos, b * 3).applyMatrix4(j.inv);
    if (Math.abs(va.y - vb.y) < EDGE || Math.max(va.y, vb.y) < -NEAR || Math.min(va.y, vb.y) > NEAR) return false;
    return Math.min(Math.hypot(va.x, va.z), Math.hypot(vb.x, vb.z)) < 28; // solo su propia extremidad
  });
  for (let pass = 0; pass < 4 && bends.length; pass++) {
    const mids = new Map<string, number>(), next: number[] = [];
    let cut = false;
    const mid = (a: number, b: number) => {
      const k = a < b ? `${a}_${b}` : `${b}_${a}`;
      let m = mids.get(k);
      if (m === undefined) {
        m = skin.length;
        data.forEach((d, n) => { for (let c = 0; c < size[n]; c++) d.push((d[a * size[n] + c] + d[b * size[n] + c]) / 2); });
        const w = new Map<number, number>();
        for (const s of [skin[a], skin[b]]) for (const [bone, x] of s) w.set(bone, (w.get(bone) ?? 0) + x / 2);
        skin.push(w); mids.set(k, m);
      }
      return m;
    };
    for (let t = 0; t < tris.length; t += 3) {
      const v = [tris[t], tris[t + 1], tris[t + 2]], L = [long(v[0], v[1]), long(v[1], v[2]), long(v[2], v[0])], n = +L[0] + +L[1] + +L[2];
      if (!n) { next.push(...v); continue; }
      cut = true;
      if (n === 3) { const a = mid(v[0], v[1]), b = mid(v[1], v[2]), c = mid(v[2], v[0]); next.push(v[0], a, c, a, v[1], b, c, b, v[2], a, b, c); continue; }
      if (n === 1) { const i = L.indexOf(true), a = v[i], b = v[(i + 1) % 3], c = v[(i + 2) % 3], m = mid(a, b); next.push(a, m, c, m, b, c); continue; }
      const i = L.indexOf(false), a = v[i], b = v[(i + 1) % 3], c = v[(i + 2) % 3], m = mid(b, c), q = mid(c, a); // a–b entera
      next.push(a, b, m, a, m, q, q, m, c);
    }
    tris = next;
    if (!cut) break;
  }

  // 2) pesos por distancia a la articulación
  const hip = rig.rest[at('LeftUpLeg')].elements[13], hips = at('Hips'), legL = at('LeftUpLeg'), legR = at('RightUpLeg');
  skin.forEach((m, i) => {
    for (const j of joints) {
      const w = (m.get(j.up) ?? 0) + (m.get(j.low) ?? 0);
      if (w < 0.02) continue;
      const k = smooth(-BEND, BEND, va.fromArray(pos, i * 3).applyMatrix4(j.inv).y);
      m.set(j.up, w * (1 - k)); m.set(j.low, w * k);
    }
    if (!skirt) return;
    const down = (hip + 0.04 - pos[i * 3 + 1]) * 100;
    const w = m.get(hips) ?? 0;
    if (down <= 0 || w < 0.02) return;
    const take = w * 0.9 * smooth(0, 10, down), l = smooth(-7, 7, pos[i * 3] * 100);
    m.set(hips, w - take); m.set(legL, (m.get(legL) ?? 0) + take * l); m.set(legR, (m.get(legR) ?? 0) + take * (1 - l));
  });

  // 3) hombros: los pesos cambian a saltos de un vértice a otro y la axila salía dentada; se promedian con los vecinos
  const pivots = ['Left', 'Right'].map((s) => va.setFromMatrixPosition(rig.rest[at(`${s}Arm`)]).clone());
  const point = new Map<string, number>(), id = skin.map((_, i) => {
    const k = `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`;
    let p = point.get(k); if (p === undefined) { p = point.size; point.set(k, p); }
    return p;
  });
  const near = new Map<number, Set<number>>(), of = new Map<number, Map<number, number>>();
  skin.forEach((m, i) => { va.fromArray(pos, i * 3); if (pivots.some((p) => p.distanceTo(va) < 0.17)) near.set(id[i], new Set()); of.set(id[i], m); });
  if (near.size) {
    for (let t = 0; t < tris.length; t += 3) for (let k = 0; k < 3; k++) { const a = id[tris[t + k]], b = id[tris[t + (k + 1) % 3]]; if (a !== b) { near.get(a)?.add(b); near.get(b)?.add(a); } }
    for (let pass = 0; pass < 5; pass++) {
      const fresh = new Map<number, Map<number, number>>();
      for (const [p, around] of near) {
        if (!around.size) continue;
        const w = new Map<number, number>();
        for (const [b, x] of of.get(p)!) w.set(b, x / 2);
        for (const q of around) for (const [b, x] of of.get(q)!) w.set(b, (w.get(b) ?? 0) + x / 2 / around.size);
        fresh.set(p, w);
      }
      for (const [p, w] of fresh) of.set(p, w);
    }
    id.forEach((p, i) => { if (near.has(p)) skin[i] = of.get(p)!; });
  }

  const out = new THREE.BufferGeometry(), n = skin.length;
  names.forEach((k, i) => out.setAttribute(k, new THREE.BufferAttribute(new Float32Array(data[i]), size[i])));
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4);
  skin.forEach((m, i) => {
    const top = [...m].sort((a, b) => b[1] - a[1]).slice(0, 4), sum = top.reduce((s, x) => s + x[1], 0) || 1;
    top.forEach(([b, w], k) => { si[i * 4 + k] = b; sw[i * 4 + k] = w / sum; });
  });
  out.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  out.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  out.setIndex(tris);
  cache.set(src, out);
  return out;
}
