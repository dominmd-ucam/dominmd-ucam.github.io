import * as THREE from 'three';

/*
 * Textura de suelo "pintada a mano", generada al arrancar (sin descargas) y repetible sin costuras. Tres capas en los canales:
 *  R: matas de hierba vistas desde arriba (trazos cortos en abanico, claros y oscuros), para que el suelo no sea una lámina lisa
 *     ni de cerca (entre las hojas) ni de lejos (donde ya no hay hierba);
 *  G: grano y piedrecitas (caminos y arena);
 *  B: manchas de ruido suaves (rompen la repetición y dan variación a la roca).
 * La media de cada canal es 0,5: multiplicar por ella no cambia el color medio del terreno (la hierba usa ese mismo color).
 * Al ser una textura con mipmaps y filtrado anisótropo no parpadea a lo lejos ni en ángulo rasante, al contrario que el ruido
 * calculado por píxel.
 */
const SIZE = 512;

function rng(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** Ruido de valor que se repite cada `SIZE` píxeles, con `cells` celdas por lado. */
function valueNoise(cells: number, rnd: () => number): (x: number, y: number) => number {
  const g = Float32Array.from({ length: cells * cells }, rnd);
  const at = (i: number, j: number) => g[(j % cells) * cells + (i % cells)];
  return (x, y) => {
    const fx = (x / SIZE) * cells, fy = (y / SIZE) * cells, i = Math.floor(fx), j = Math.floor(fy);
    const a = fx - i, b = fy - j, u = a * a * (3 - 2 * a), v = b * b * (3 - 2 * b);
    const top = at(i, j) + (at(i + 1, j) - at(i, j)) * u, bottom = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * u;
    return top + (bottom - top) * v;
  };
}

/** Pinta una marca (de `len` píxeles, que se estrecha) repitiendo por los bordes. */
function stroke(layer: Float32Array, x: number, y: number, ang: number, len: number, width: number, value: number) {
  const dx = Math.cos(ang), dy = Math.sin(ang);
  for (let s = 0; s <= len; s += 0.7) {
    const w = width * (1 - (s / len) * 0.85), r = Math.ceil(w);
    const cx = x + dx * s, cy = y + dy * s;
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
      const px = Math.round(cx + i), py = Math.round(cy + j);
      const k = Math.min(1, Math.max(0, w + 0.5 - Math.hypot(px - cx, py - cy)));
      if (k <= 0) continue;
      const o = ((py & (SIZE - 1)) * SIZE) + (px & (SIZE - 1));
      layer[o] += (value - layer[o]) * k;
    }
  }
}

function centre(layer: Float32Array, contrast: number) {
  let mean = 0;
  for (const v of layer) mean += v;
  mean /= layer.length;
  for (let i = 0; i < layer.length; i++) layer[i] = Math.min(1, Math.max(0, 0.5 + (layer[i] - mean) * contrast));
}

export function groundTexture(): THREE.DataTexture {
  const rnd = rng(4242);
  const grass = new Float32Array(SIZE * SIZE), grit = new Float32Array(SIZE * SIZE), soft = new Float32Array(SIZE * SIZE);
  const n1 = valueNoise(6, rnd), n2 = valueNoise(17, rnd), n3 = valueNoise(48, rnd), n4 = valueNoise(128, rnd);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const o = y * SIZE + x;
    soft[o] = n1(x, y) * 0.55 + n2(x, y) * 0.3 + n3(x, y) * 0.15;
    grass[o] = 0.42 + n2(x, y) * 0.16;
    grit[o] = n3(x, y) * 0.35 + n4(x, y) * 0.65;
  }
  // matas: abanicos de 3–6 briznas, primero las oscuras (raíces) y encima las claras
  for (let pass = 0; pass < 2; pass++) for (let n = 0; n < 1300; n++) {
    const x = rnd() * SIZE, y = rnd() * SIZE, dir = -Math.PI / 2 + (rnd() - 0.5) * 2.4;
    const value = pass === 0 ? 0.18 + rnd() * 0.2 : 0.62 + rnd() * 0.33;
    for (let b = 3 + Math.floor(rnd() * 4); b > 0; b--) stroke(grass, x + (rnd() - 0.5) * 5, y + (rnd() - 0.5) * 5, dir + (rnd() - 0.5) * 1.3, 7 + rnd() * 11, 1 + rnd() * 1.1, value);
  }
  // piedrecitas: una mancha oscura y encima otra clara algo desplazada (luz desde arriba)
  for (let n = 0; n < 650; n++) {
    const x = rnd() * SIZE, y = rnd() * SIZE, r = 1.5 + rnd() * rnd() * 5;
    stroke(grit, x + r * 0.4, y + r * 0.5, 0, 1, r, 0.12);
    stroke(grit, x, y, rnd() * 6.28, r * 0.5, r, 0.72 + rnd() * 0.25);
  }
  centre(grass, 1.25); centre(grit, 1); centre(soft, 1.4);
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) { data[i * 4] = grass[i] * 255; data[i * 4 + 1] = grit[i] * 255; data[i * 4 + 2] = soft[i] * 255; data[i * 4 + 3] = 255; }
  const tex = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}
