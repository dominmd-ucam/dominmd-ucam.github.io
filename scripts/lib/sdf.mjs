// Modelado con campos de distancia: las formas se funden entre sí y se mallan con «surface nets», así que no quedan costuras entre piezas.
import * as THREE from 'three';

/** Unión suave: k es el ancho de la mezcla */
export const smin = (a, b, k) => { if (k < 1e-6) return Math.min(a, b); const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
/** Cápsula de a a b; con `r2`, el radio cambia de un extremo al otro */
export const capsule = (p, a, b, r, r2 = r) => {
  const d0 = b[0] - a[0], d1 = b[1] - a[1], d2 = b[2] - a[2], q0 = p[0] - a[0], q1 = p[1] - a[1], q2 = p[2] - a[2];
  const t = Math.min(1, Math.max(0, (q0 * d0 + q1 * d1 + q2 * d2) / (d0 * d0 + d1 * d1 + d2 * d2 || 1)));
  return Math.hypot(q0 - d0 * t, q1 - d1 * t, q2 - d2 * t) - r - (r2 - r) * t;
};
export const ellipsoid = (p, c, r) => {
  const x = p[0] - c[0], y = p[1] - c[1], z = p[2] - c[2], k0 = Math.hypot(x / r[0], y / r[1], z / r[2]), k1 = Math.hypot(x / r[0] ** 2, y / r[1] ** 2, z / r[2] ** 2);
  return k1 < 1e-6 ? -Math.min(...r) : (k0 * (k0 - 1)) / k1;
};
/** Malla la superficie f = 0 dentro de la caja lo–hi; `keep(p)` descarta lo que no hace falta. */
export function surface(f, lo, hi, cell, keep = () => true) {
  const n = lo.map((v, i) => Math.ceil((hi[i] - v) / cell) + 1), at = (i, j, k) => i + n[0] * (j + n[1] * k), val = new Float32Array(n[0] * n[1] * n[2]);
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) val[at(i, j, k)] = f([lo[0] + i * cell, lo[1] + j * cell, lo[2] + k * cell]);
  const id = new Int32Array(val.length).fill(-1), pos = [], nor = [], ok = [], idx = [], e = 5e-4;
  const grad = (p) => { const g = [0, 1, 2].map((a) => { const u = [...p], v = [...p]; u[a] += e; v[a] -= e; return f(u) - f(v); }), l = Math.hypot(...g) || 1; return g.map((x) => x / l); };
  for (let k = 0; k < n[2] - 1; k++) for (let j = 0; j < n[1] - 1; j++) for (let i = 0; i < n[0] - 1; i++) {
    let c = 0; const m = [0, 0, 0];
    for (let q = 0; q < 8; q++) for (let ax = 0; ax < 3; ax++) {
      if (q & (1 << ax)) continue;
      const u = [q & 1, (q >> 1) & 1, q >> 2], v = [...u]; v[ax] = 1;
      const a = val[at(i + u[0], j + u[1], k + u[2])], b = val[at(i + v[0], j + v[1], k + v[2])];
      if (a < 0 === b < 0) continue;
      const t = a / (a - b); c++; for (let x = 0; x < 3; x++) m[x] += u[x] + (v[x] - u[x]) * t;
    }
    if (!c) continue;
    const p = m.map((x, a) => lo[a] + ([i, j, k][a] + x / c) * cell);
    for (let it = 0; it < 4; it++) { const g = grad(p), d = Math.max(-cell, Math.min(cell, f(p))); for (let a = 0; a < 3; a++) p[a] -= g[a] * d * 0.9; }
    id[at(i, j, k)] = pos.length / 3; pos.push(...p); nor.push(...grad(p)); ok.push(keep(p));
  }
  for (let k = 1; k < n[2] - 1; k++) for (let j = 1; j < n[1] - 1; j++) for (let i = 1; i < n[0] - 1; i++) for (let ax = 0; ax < 3; ax++) {
    const o = [i, j, k], w = [...o]; w[ax]++;
    const a = val[at(...o)] < 0; if (a === val[at(...w)] < 0) continue;
    const u = [0, 0, 0], v = [0, 0, 0]; u[(ax + 1) % 3] = 1; v[(ax + 2) % 3] = 1;
    const c = (s, t) => id[at(i - u[0] * s - v[0] * t, j - u[1] * s - v[1] * t, k - u[2] * s - v[2] * t)];
    const q = [c(1, 1), c(0, 1), c(0, 0), c(1, 0)]; if (q.some((x) => x < 0 || !ok[x])) continue;
    if (!a) q.reverse();
    idx.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
  return g;
}
