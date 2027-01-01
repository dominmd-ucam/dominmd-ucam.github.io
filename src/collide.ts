/** Choques en el plano, sin three.js ni DOM: el jugador se desliza alrededor de los obstáculos en vez de quedarse pegado. */
export interface Obstacle {
  x: number; z: number;
  /** radio del círculo de choque (y, en las cajas, el que usan cámara y vegetación) */
  r: number;
  /** si existe, se choca contra un rectángulo girado (medias medidas `hw` × `hd`, giro `rot` en radianes) y no contra el círculo */
  box?: { hw: number; hd: number; rot: number };
  /** no choca: solo aparta vegetación y cámara (las casas los usan junto a su caja) */
  ghost?: boolean;
  /** está en lo alto de la meseta de la cueva: no estorba a quien pasa por dentro */
  top?: boolean;
}

export interface Contact { x: number; z: number; vx: number; vz: number }

/** Normal de salida y penetración de un círculo de radio `radius` en (x, z) contra un obstáculo; null si no se tocan. */
function overlap(o: Obstacle, x: number, z: number, radius: number): [number, number, number] | null {
  if (o.ghost) return null;
  const dx = x - o.x, dz = z - o.z;
  if (!o.box) {
    const d = Math.hypot(dx, dz), min = o.r + radius;
    if (d >= min) return null;
    return d > 1e-6 ? [dx / d, dz / d, min - d] : [1, 0, min];
  }
  const { hw, hd, rot } = o.box, c = Math.cos(rot), s = Math.sin(rot);
  // a ejes de la caja (mismo convenio que rotation.y de three)
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  const ex = lx - Math.max(-hw, Math.min(hw, lx)), ez = lz - Math.max(-hd, Math.min(hd, lz));
  const d = Math.hypot(ex, ez);
  let nx: number, nz: number, depth: number;
  if (d > 1e-6) {
    if (d >= radius) return null;
    nx = ex / d; nz = ez / d; depth = radius - d;
  } else if (hw - Math.abs(lx) < hd - Math.abs(lz)) { // centro dentro: se sale por la cara más cercana
    nx = Math.sign(lx) || 1; nz = 0; depth = hw - Math.abs(lx) + radius;
  } else {
    nx = 0; nz = Math.sign(lz) || 1; depth = hd - Math.abs(lz) + radius;
  }
  return [nx * c + nz * s, -nx * s + nz * c, depth];
}

/** ¿Hay hueco para un círculo de radio `radius` en (x, z)? `under`: dentro de la cueva, lo que hay encima (`top`) no cuenta. */
export const isClear = (obstacles: readonly Obstacle[], x: number, z: number, radius: number, under = false) =>
  obstacles.every((o) => (under && o.top) || !overlap(o, x, z, radius));

/**
 * Avanza un paso de `dt` segundos: saca el círculo de lo que pisa y quita de la velocidad solo lo que entra en el obstáculo,
 * así lo que queda es el deslizamiento a lo largo de su borde. Varias pasadas resuelven los rincones entre dos obstáculos.
 */
export function slide(x: number, z: number, vx: number, vz: number, dt: number, obstacles: readonly Obstacle[], radius: number, under = false): Contact {
  let px = x + vx * dt, pz = z + vz * dt;
  for (let pass = 0; pass < 4; pass++) {
    let touched = false;
    for (const o of obstacles) {
      if (under && o.top) continue;
      const hit = overlap(o, px, pz, radius);
      if (!hit) continue;
      const [nx, nz, depth] = hit;
      px += nx * depth; pz += nz * depth;
      const into = vx * nx + vz * nz;
      if (into < 0) { vx -= nx * into; vz -= nz * into; }
      touched = true;
    }
    if (!touched) return { x: px, z: pz, vx, vz };
  }
  // encajonado entre varios (la última pasada aún empujaba): si queda algo pisado, mejor no moverse
  return isClear(obstacles, px, pz, radius - 0.02, under) ? { x: px, z: pz, vx, vz } : { x, z, vx: 0, vz: 0 };
}
