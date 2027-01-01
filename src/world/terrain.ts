import * as THREE from 'three';
import { tagTsl } from '../gfx/tag';
import { Delaunay } from 'd3-delaunay';
import { CLOUD_GLSL } from './toon';
import { groundTexture } from './groundtex';
import zones from '../data/zones.json';

export const WORLD_SIZE = 470;
export const ISLAND_R = 105;
/** la isla creció de 38 a 70 y luego a 105 m de radio: la forma de la costa escala con ella (todo lo colocado en polares, también) */
const GROW = ISLAND_R / 38;
const HMIN = -4;
const HMAX = 4;

function hash(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function vnoise(x: number, y: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x: number, y: number): number {
  let amp = 0.5, f = 1, s = 0;
  for (let i = 0; i < 4; i++) { s += vnoise(x * f, y * f) * amp; f *= 2; amp *= 0.5; }
  return s;
}

const BAY_A = 1.75;   // cala al sur
const HEAD_A = -2.35; // promontorio rocoso con el faro
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

export function islandRadius(a: number): number {
  let r = ISLAND_R + (3 * Math.sin(3 * a) + 2 * Math.cos(5 * a + 1)) * GROW;
  r -= 11 * GROW * Math.exp(-((angDiff(a, BAY_A) / 0.34) ** 2));
  r += 4 * GROW * Math.exp(-((angDiff(a, HEAD_A) / 0.5) ** 2));
  return r;
}

/** Colina del faro. */
export const HILL: [number, number] = [-9, -9];
/** Islote cercano, alcanzable a nado. */
export const ISLET: [number, number] = [-80 * GROW / (70 / 38), 48 * GROW / (70 / 38)];

/** Punto a una fracción `f` del radio de la costa en el ángulo `a`. */
export function polar(a: number, f: number): [number, number] {
  const r = islandRadius(a) * f;
  return [Math.cos(a) * r, Math.sin(a) * r];
}

/* ---------- biomas ----------
   El centro (pueblo, faro, punto de inicio) es pradera abierta. Alrededor, por sectores:
   bosque (al este), bosque retorcido (junto a la cueva, al suroeste), zona seca (oeste), pinar (en el promontorio del faro)
   y un prado de flores (norte, junto al muelle). La cala del sur se queda en playa. */
export type Biome = 'forest' | 'mystic' | 'dry' | 'pine' | 'meadow';
export const BIOMES: { name: Biome; a: number; w: number }[] = [
  { name: 'forest', a: 0.7, w: 0.62 },
  { name: 'mystic', a: 2.5, w: 0.45 },
  { name: 'dry', a: 3.33, w: 0.38 },
  { name: 'pine', a: -2.3, w: 0.55 },
  { name: 'meadow', a: -0.85, w: 0.75 },
];
/** Peso de cada bioma en un punto (0–1; fuera del centro suman ~1). El borde entre sectores se deforma con ruido para que no sea recto. */
export function biomeWeights(x: number, z: number, out: Record<Biome, number>): Record<Biome, number> {
  const a = Math.atan2(z, x) + (fbm(x * 0.06 + 3.1, z * 0.06 - 7.7) - 0.5) * 0.6;
  const f = Math.hypot(x, z) / islandRadius(Math.atan2(z, x));
  const inland = THREE.MathUtils.smoothstep(f, 0.4, 0.52);
  for (const b of BIOMES) out[b.name] = (1 - THREE.MathUtils.smoothstep(Math.abs(angDiff(a, b.a)), b.w - 0.12, b.w + 0.12)) * inland;
  return out;
}

/** Claros rodeados de árboles (centro y radio). Los caminos entran por los huecos. */
export const CLEARINGS: { x: number; z: number; r: number; biome: Biome }[] = [
  { ...xz(polar(0.72, 0.62)), r: 6, biome: 'forest' },
  { ...xz(polar(2.55, 0.6)), r: 5.5, biome: 'mystic' },
  { ...xz(polar(-2.05, 0.64)), r: 4.5, biome: 'pine' },
];
function xz(p: [number, number]) { return { x: p[0], z: p[1] }; }

/**
 * Mesetas: zonas elevadas con borde de roca y una rampa que baja hacia el centro de la isla (`ramp` = ángulo de bajada).
 * Están entre la vuelta a la isla y la playa, así los caminos principales no tienen que subirlas: ahí van los caminos secundarios.
 * La del suroeste tiene la cueva en su cara al mar.
 */
export const PLATEAUS: { x: number; z: number; r: number; h: number; ramp: number; rampL: number }[] = [
  { ...xz(polar(0.25, 0.8)), r: 8, h: 3.5, ramp: 0, rampL: 0 },
  { ...xz(polar(3.35, 0.8)), r: 7.5, h: 3, ramp: 0, rampL: 0 },
  { ...xz(polar(2.12, 0.775)), r: 7.5, h: 4.5, ramp: 0, rampL: 0 },
];
// la rampa baja hacia el centro y termina justo en la vuelta a la isla (RING), así el sendero sube por ella
for (const p of PLATEAUS) {
  p.ramp = Math.atan2(-p.z, -p.x);
  p.rampL = Math.hypot(p.x, p.z) - p.r - islandRadius(Math.atan2(p.z, p.x)) * 0.62 + 2.5;
}
const RAMP_W = 2.4;
function plateauHeight(x: number, z: number): number {
  let best = 0;
  for (const p of PLATEAUS) {
    const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz);
    if (d > p.r + p.rampL + 2) continue;
    // borde irregular (ruido según el ángulo) y caída corta: parece un escalón de roca
    const edge = p.r + (vnoise(Math.atan2(dz, dx) * 2.2 + p.x, p.z * 0.1) - 0.5) * 2.4;
    let k = 1 - THREE.MathUtils.smoothstep(d, edge - 1.6, edge + 0.4);
    // rampa: franja hacia el centro de la isla que baja en línea recta
    const u = dx * Math.cos(p.ramp) + dz * Math.sin(p.ramp), v = -dx * Math.sin(p.ramp) + dz * Math.cos(p.ramp);
    if (u > 0) {
      const along = 1 - THREE.MathUtils.clamp((u - (edge - 2)) / p.rampL, 0, 1);
      const across = 1 - THREE.MathUtils.smoothstep(Math.abs(v), RAMP_W - 0.8, RAMP_W + 0.6);
      k = Math.max(k, THREE.MathUtils.smoothstep(along, 0, 1) * across);
    }
    best = Math.max(best, k * p.h);
  }
  return best;
}

/**
 * Cueva explorable en la cara al mar de la meseta del suroeste. `s` = metros hacia dentro desde la boca, `v` = de lado.
 * El terreno solo se rebaja en la entrada (la muesca); el túnel y la sala van por debajo de la meseta (zones.ts los dibuja
 * y el jugador camina sobre `caveFloor` en vez de sobre el terreno).
 */
const CP = PLATEAUS[2], C_OUT = Math.atan2(CP.z, CP.x);
export const CAVE = {
  x: CP.x + Math.cos(C_OUT) * (CP.r + 0.3), z: CP.z + Math.sin(C_OUT) * (CP.r + 0.3),
  /** dirección hacia dentro */
  dx: -Math.cos(C_OUT), dz: -Math.sin(C_OUT),
  /** medio ancho del túnel, final de la muesca abierta, final del túnel, sala del fondo y altura del techo */
  w: 1.7, notch: 2.6, len: 9.2, room: { s: 11, r: 3 }, h: 2.9,
  /** donde empieza el tubo de roca (asoma un poco por delante de la pared, como un arco) */
  s0: 2.1,
  f0: NaN,
};
export function caveLocal(x: number, z: number): [number, number] {
  const ox = x - CAVE.x, oz = z - CAVE.z;
  return [ox * CAVE.dx + oz * CAVE.dz, -ox * CAVE.dz + oz * CAVE.dx];
}
export function caveFloorY(s: number) { return CAVE.f0 + 0.05 * Math.max(0, s); }
/** Altura del suelo de la cueva si (x, z) cae dentro del túnel o de la sala (con `margin` de holgura hacia dentro); si no, NaN. */
export function caveFloor(x: number, z: number, margin = 0): number {
  const [s, v] = caveLocal(x, z);
  if (s < CAVE.notch - 1 || s > CAVE.room.s + CAVE.room.r) return NaN;
  const inside = (s <= CAVE.len + 0.5 && Math.abs(v) < CAVE.w - margin) || Math.hypot(s - CAVE.room.s, v) < CAVE.room.r - margin;
  return inside ? caveFloorY(s) : NaN;
}
function caveNotch(x: number, z: number, h: number): number {
  if (Number.isNaN(CAVE.f0)) return h;
  const [s, v] = caveLocal(x, z);
  if (s < -2 || s > CAVE.notch + 1.4 || Math.abs(v) > CAVE.w + 1.6) return h;
  const k = (1 - THREE.MathUtils.smoothstep(Math.abs(v), CAVE.w - 0.2, CAVE.w + 1.4)) * (1 - THREE.MathUtils.smoothstep(s, CAVE.notch, CAVE.notch + 1.2));
  return h + (Math.min(h, caveFloorY(s)) - h) * k; // solo rebaja
}
CAVE.f0 = Math.max(0.75, heightAt(CAVE.x - CAVE.dx * 2.5, CAVE.z - CAVE.dz * 2.5)); // el suelo arranca a la altura de la playa delante de la boca

/** Caminos: polilíneas. Los de piedra se empiedran con las losas del MegaKit; debajo, la tierra se pinta de color camino. */
const RING = 0.62;
const ring: [number, number][] = [];
for (let a = -Math.PI; a <= Math.PI + 1e-6; a += 0.16) ring.push(polar(a, RING));
const PATHS: [number, number][][] = [
  [[6, 13], [8, 9], [4, 4], [0, 0]],          // desde el punto de inicio a la plaza
  [[0, 0], [-7, -6]],                         // al faro
  ring,                                       // la vuelta a la isla, que pasa por los claros
  [[0, 0], polar(0.72, 0.35), polar(0.72, RING)],   // plaza → claro del bosque
  [[0, 0], polar(2.5, 0.35), polar(2.55, RING)],    // plaza → bosque retorcido
  [[0, 0], polar(-0.85, 0.35), polar(-0.85, RING), polar(-0.9, 0.86)], // plaza → prado → muelle
];
export const STONE_PATHS = PATHS;
/** Zonas reservadas (src/data/zones.json): parcelas, cofre y senderos de tierra sin losas que llevan a ellas. */
export interface Plot { id: string; kind: string; x: number; z: number; r: number }
export const PLOTS: Plot[] = zones.plots.map((p) => {
  const c = 'plateau' in p ? PLATEAUS[p.plateau as number] : null;
  const [x, z] = c ? [c.x, c.z] : polar(p.a as number, p.f as number);
  return { id: p.id, kind: p.kind, x, z, r: p.r };
});
export const CHEST = { id: zones.chest.id, ...xz(polar(zones.chest.a, zones.chest.f)) };
const caveOut = (s: number): [number, number] => [CAVE.x + CAVE.dx * s, CAVE.z + CAVE.dz * s];
export const TRAILS: [number, number][][] = zones.trails.map((t) => {
  const pts = t.pts.map(([a, f]) => polar(a, f));
  if (t.to === 'cave') pts.push(caveOut(-4), caveOut(0.5));
  return pts;
});
/** Finales de los senderos sin salida (llevan una valla). */
export const DEAD_ENDS = zones.trails.filter((t) => t.end === 'fence').map((t) => {
  const p = t.pts.map(([a, f]) => polar(a, f)), [ax, az] = p[p.length - 2], [bx, bz] = p[p.length - 1];
  return { x: bx, z: bz, dir: Math.atan2(bx - ax, bz - az) };
});
/** Sitios que la vegetación deja libres (centro y radio). */
export const RESERVED: [number, number, number][] = [
  ...PLOTS.map((p): [number, number, number] => [p.x, p.z, p.r + 1.2]),
  [CHEST.x, CHEST.z, 2.2],
  [...polar(1.38, 0.88), 7], // barco varado
  [...caveOut(0.5), 3.4], [...caveOut(2.8), 3.2],
  ...DEAD_ENDS.map((d): [number, number, number] => [d.x, d.z, 1.6]),
];
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}
/** Distancia al camino más cercano. */
export function pathDist(x: number, z: number): number {
  let d = 99;
  for (const poly of PATHS) for (let i = 0; i < poly.length - 1; i++) d = Math.min(d, segDist(x, z, poly[i][0], poly[i][1], poly[i + 1][0], poly[i + 1][1]));
  for (const poly of TRAILS) for (let i = 0; i < poly.length - 1; i++) d = Math.min(d, segDist(x, z, poly[i][0], poly[i][1], poly[i + 1][0], poly[i + 1][1]) + 0.35); // más estrechos
  return d;
}
/** 1 sobre el camino, 0 fuera (con borde suave). */
export function pathMask(x: number, z: number): number {
  return 1 - THREE.MathUtils.smoothstep(pathDist(x, z), 0.45, 1.15);
}

/** Muelle: sale de la costa en el ángulo DOCK.a y se adentra DOCK.len metros. */
export const DOCK = { a: -0.9, len: 11, width: 1.7, y: 0.55 };
export function dockStart() { return islandRadius(DOCK.a) - 2.2; }
export function onDock(x: number, z: number): boolean {
  const c = Math.cos(DOCK.a), s = Math.sin(DOCK.a);
  const u = x * c + z * s - dockStart(), v = -x * s + z * c;
  return u >= 0 && u <= DOCK.len && Math.abs(v) <= DOCK.width / 2;
}

/** Altura del terreno (el nivel del mar es y = 0). */
export function heightAt(x: number, z: number): number {
  const a = Math.atan2(z, x), r = Math.hypot(x, z);
  const t = 1 - r / islandRadius(a);
  let h: number;
  if (t < 0) h = Math.max(HMIN, t * 10 - 0.3);
  else h = Math.pow(t, 0.33) * 2.6 - 0.3; // la isla creció: playa más estrecha y más prado
  const k = Math.min(1, Math.max(0, t * 3));
  // colina rocosa del faro (con meseta arriba)
  const hd = ((x - HILL[0]) ** 2 + (z - HILL[1]) ** 2);
  h += 7.2 * Math.exp(-hd / 44) * k;
  h += (fbm(x * 0.12, z * 0.12) - 0.5) * 1.2 * k;
  // lomas suaves por el interior (el pueblo del centro queda llano y la playa sin tocar)
  const hills = THREE.MathUtils.smoothstep(r, 20, 34) * THREE.MathUtils.smoothstep(t, 0.04, 0.22);
  // más lejos del centro el relieve crece (la isla de 105 m tiene lomas altas entre el anillo y la costa)
  if (hills > 0) {
    const f = fbm(x * 0.022 + 5.3, z * 0.022 - 3.1);
    // solo hacia arriba: si las lomas también hundieran más el suelo, saldrían charcos y arena tierra adentro
    h += ((f - 0.42) * 5 + Math.max(0, f - 0.45) * 7 * THREE.MathUtils.smoothstep(r, 45, 75)) * hills;
    // tierra adentro, las hondonadas se quedan en pradera llana (sin esto, en la isla grande salían manchas de arena lejos de la playa)
    h = Math.max(h, 1.35 * THREE.MathUtils.smoothstep(t, 0.1, 0.24));
  }
  if (t > -0.05) h += plateauHeight(x, z) * THREE.MathUtils.smoothstep(t, -0.02, 0.06);
  // islote de arena
  const isd = (x - ISLET[0]) ** 2 + (z - ISLET[1]) ** 2;
  // el islote solo levanta su entorno (con un pequeño arrecife alrededor): si el max se aplicara en todo el mapa, el mar entero tendría el fondo en −0,5 m
  const isW = 1 - THREE.MathUtils.smoothstep(isd, 25, 110);
  h += (Math.max(h, 1.7 * Math.exp(-isd / 22) - 0.5) - h) * isW;
  return caveNotch(x, z, h);
}

const C_WET = new THREE.Color('#cfae72');
const C_SAND = new THREE.Color('#f1d28b');
const C_GRASS = new THREE.Color('#86d14c');
const C_GRASS_Y = new THREE.Color('#b9dc5a');
const C_GRASS2 = new THREE.Color('#58b448');
const C_ROCK = new THREE.Color('#b98260');

/**
 * Color del suelo en un punto (`ny` = componente vertical de la normal). Lo usa el terreno por vértice
 * y la hierba para que cada hoja tenga el color del suelo donde crece y se funda con él (como en BotW).
 */
export function groundColor(x: number, z: number, h: number, ny: number, c: THREE.Color): THREE.Color {
  const n = fbm(x * 0.5, z * 0.5);
  c.copy(C_WET).lerp(C_SAND, THREE.MathUtils.smoothstep(h, -0.4, 0.35));
  const patch = fbm(x * 0.07 + 11.3, z * 0.07 - 4.1); // manchas grandes de hierba más amarilla
  c.lerp(tmpC.copy(C_GRASS).lerp(C_GRASS_Y, THREE.MathUtils.smoothstep(patch, 0.45, 0.65)), THREE.MathUtils.smoothstep(h, 0.85, 1.25));
  c.lerp(C_GRASS2, THREE.MathUtils.smoothstep(h, 1.6, 3.2) * 0.55 + n * 0.25);
  const nearHill = 1 - THREE.MathUtils.smoothstep(Math.hypot(x - HILL[0], z - HILL[1]), 6, 9);
  c.lerp(C_ROCK, Math.max(THREE.MathUtils.smoothstep(1 - ny, 0.3, 0.5) * (h > 0.6 ? 1 : 0), THREE.MathUtils.smoothstep(h, 5.2, 7.2) * 0.8 * nearHill));
  // tinte de cada bioma sobre la hierba
  const land = THREE.MathUtils.smoothstep(h, 0.9, 1.4);
  biomeWeights(x, z, bw);
  c.lerp(C_FOREST, bw.forest * 0.55 * land).lerp(C_MYSTIC, bw.mystic * 0.6 * land).lerp(C_DRY, bw.dry * 0.65 * land)
    .lerp(C_PINE, bw.pine * 0.5 * land).lerp(C_MEADOW, bw.meadow * 0.35 * land);
  return c.multiplyScalar(0.94 + n * 0.12);
}
const tmpC = new THREE.Color();
const bw = {} as Record<Biome, number>;
const C_FOREST = new THREE.Color('#4f9a3a');
const C_MYSTIC = new THREE.Color('#3f9c78');
const C_DRY = new THREE.Color('#c9b061');
const C_PINE = new THREE.Color('#477f3a');
const C_MEADOW = new THREE.Color('#a8dc4e');

/**
 * Cuánto detalle necesita cada punto del mapa (0 = llano y sin interés, 1 = máximo).
 * Los triángulos deben ir donde hacen falta: costa y orilla, pendientes, la transición arena→hierba y los caminos
 * (el color de los caminos se pinta por vértice). El fondo marino llano y lejano casi no necesita ninguno.
 */
function importance(x: number, z: number): number {
  const h = heightAt(x, z), e = 0.8;
  const slope = Math.hypot(heightAt(x + e, z) - heightAt(x - e, z), heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
  const shore = 1 - THREE.MathUtils.smoothstep(Math.abs(h), 0.15, 1.3);          // orilla: espuma, arena mojada
  const grassLine = 1 - THREE.MathUtils.smoothstep(Math.abs(h - 1.05), 0.15, 0.5); // paso de arena a hierba
  const land = h > 0.5 ? 0.22 : 0; // el interior de la isla tiene algo de detalle para el relieve suave (los caminos se pintan por píxel)
  return Math.min(1, Math.max(shore, grassLine, Math.min(1, slope * 3), land));
}
const R_MIN = 0.7, R_MAX = 8.5;

/** Reparto de puntos "como una multitud": cada uno guarda su distancia según la importancia del lugar (disco de Poisson variable). */
function samplePoints(): [number, number][] {
  const half = WORLD_SIZE / 2;
  let seed = 90210;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const cand: { x: number; z: number; r: number }[] = [];
  const step = 0.6;
  let iz = 0;
  for (let gz = -half + step; gz < half - step; gz += step, iz++) {
    let ix = 0;
    for (let gx = -half + step; gx < half - step; gx += step, ix++) {
      const x = gx + (rnd() - 0.5) * step, z = gz + (rnd() - 0.5) * step;
      // mar abierto (lejos de la costa y del islote): llano y sin detalle. Basta un candidato de cada 49, sin calcular la importancia
      // (con la isla de 105 m, el mar es la mayor parte del mapa y esto era la mitad del tiempo de carga del terreno)
      if (Math.hypot(x, z) > islandRadius(Math.atan2(z, x)) + 22 && Math.hypot(x - ISLET[0], z - ISLET[1]) > 30) {
        if (ix % 7 === 0 && iz % 7 === 0) cand.push({ x, z, r: R_MAX });
        continue;
      }
      cand.push({ x, z, r: THREE.MathUtils.lerp(R_MAX, R_MIN, importance(x, z)) });
    }
  }
  cand.sort((a, b) => a.r - b.r); // primero las zonas de más detalle
  const cell = R_MIN, cols = Math.ceil(WORLD_SIZE / cell) + 1;
  const grid = new Map<number, { x: number; z: number; r: number }[]>();
  const key = (cx: number, cz: number) => cz * cols + cx;
  const pts: [number, number][] = [];
  for (const c of cand) {
    const cx = Math.floor((c.x + half) / cell), cz = Math.floor((c.z + half) / cell), reach = Math.ceil(c.r / cell);
    let ok = true;
    for (let dz = -reach; dz <= reach && ok; dz++) {
      for (let dx = -reach; dx <= reach && ok; dx++) {
        const list = grid.get(key(cx + dx, cz + dz));
        if (!list) continue;
        for (const o of list) if (Math.hypot(o.x - c.x, o.z - c.z) < (c.r + o.r) / 2) { ok = false; break; } // transición gradual entre zonas densas y dispersas
      }
    }
    if (!ok) continue;
    const k = key(cx, cz);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(c);
    pts.push([c.x, c.z]);
  }
  return pts;
}

/** Malla del terreno: Delaunay (los triángulos más "gordos" posibles) sobre puntos de densidad variable, con relajación de Lloyd. */
function terrainGeometry(): THREE.BufferGeometry {
  const half = WORLD_SIZE / 2;
  const fixed: [number, number][] = [];
  for (let t = -half; t <= half; t += 6.4) { fixed.push([t, -half], [t, half], [-half, t], [half, t]); }
  const interior = samplePoints();
  const pts = [...fixed, ...interior];
  const nFixed = fixed.length;
  // relajación de Lloyd suave: separa cada punto de sus vecinos sin borrar el gradiente de densidad
  for (let it = 0; it < 2; it++) {
    const vor = Delaunay.from(pts).voronoi([-half, -half, half, half]);
    for (let i = nFixed; i < pts.length; i++) {
      const poly = vor.cellPolygon(i);
      if (!poly) continue;
      let cx = 0, cz = 0, a = 0;
      for (let k = 0; k < poly.length - 1; k++) {
        const [x0, z0] = poly[k], [x1, z1] = poly[k + 1], cr = x0 * z1 - x1 * z0;
        a += cr; cx += (x0 + x1) * cr; cz += (z0 + z1) * cr;
      }
      if (Math.abs(a) < 1e-6) continue;
      const mx = cx / (3 * a), mz = cz / (3 * a);
      pts[i] = [pts[i][0] + (mx - pts[i][0]) * 0.45, pts[i][1] + (mz - pts[i][1]) * 0.45];
    }
  }
  const tri = Delaunay.from(pts).triangles;
  const position = new Float32Array(pts.length * 3);
  pts.forEach(([x, z], i) => { position[i * 3] = x; position[i * 3 + 1] = heightAt(x, z); position[i * 3 + 2] = z; });
  const index = new Uint32Array(tri.length);
  for (let i = 0; i < tri.length; i += 3) {
    const a = tri[i], b = tri[i + 1], c = tri[i + 2];
    // orientación hacia arriba (+Y): si el triángulo sale al revés, se invierte
    const cross = (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
    if (cross > 0) { index[i] = a; index[i + 1] = c; index[i + 2] = b; } else { index[i] = a; index[i + 1] = b; index[i + 2] = c; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  return g;
}

/* ---------- caminos pintados por píxel ----------
   Los caminos se dibujan en un lienzo que cubre el mundo (1024 px para 470 m: 0,46 m por píxel; con más píxeles el desenfoque del lienzo tardaba segundos en móviles lentos). El shader del terreno lo lee con
   un umbral que se mueve con ruido: el borde sale nítido e irregular, como tierra pisada, en vez de la mancha de color por vértice. */
const PATH_PX = 1024;
let pathCanvas: { tex: THREE.CanvasTexture; data: Uint8ClampedArray } | null = null;
function pathLayer() {
  if (pathCanvas) return pathCanvas;
  const c = document.createElement('canvas'); c.width = c.height = PATH_PX;
  const g = c.getContext('2d')!;
  const k = PATH_PX / WORLD_SIZE, half = WORLD_SIZE / 2;
  g.fillStyle = '#000'; g.fillRect(0, 0, PATH_PX, PATH_PX);
  g.filter = 'blur(1.5px)'; // sin soporte (Safari antiguo) queda algo más dentado, pero el umbral con ruido lo disimula
  g.strokeStyle = '#fff'; g.lineCap = g.lineJoin = 'round';
  const draw = (polys: [number, number][][], w: number) => {
    g.lineWidth = w * k;
    for (const poly of polys) {
      g.beginPath();
      poly.forEach(([x, z], i) => (i ? g.lineTo : g.moveTo).call(g, (x + half) * k, (z + half) * k));
      g.stroke();
    }
  };
  draw(PATHS, 2.0);
  draw(TRAILS, 1.3);
  draw([[caveOut(-1), caveOut(CAVE.notch + 0.8)]], CAVE.w * 1.6); // suelo de tierra en la entrada de la cueva
  g.fillStyle = '#fff';
  for (const p of PLOTS) { g.beginPath(); g.arc((p.x + half) * k, (p.z + half) * k, p.r * 0.8 * k, 0, Math.PI * 2); g.fill(); }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace; tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
  tex.flipY = false; // fila 0 del lienzo = z mínima, igual que pathCover
  pathCanvas = { tex, data: g.getImageData(0, 0, PATH_PX, PATH_PX).data };
  return pathCanvas;
}
/** Cuánto camino pintado hay en (x, z): 0 hierba, 1 centro del camino (lo usa la hierba para no crecer encima). */
export function pathCover(x: number, z: number): number {
  const { data } = pathLayer();
  const i = Math.floor((x / WORLD_SIZE + 0.5) * PATH_PX), j = Math.floor((z / WORLD_SIZE + 0.5) * PATH_PX);
  if (i < 0 || j < 0 || i >= PATH_PX || j >= PATH_PX) return 0;
  return data[(j * PATH_PX + i) * 4] / 255;
}

/** `detail`: textura pintada del suelo (calidad media y alta); en baja solo los colores por vértice y los caminos. */
export function buildTerrain(detail = true): THREE.Mesh {
  const geo = terrainGeometry();
  geo.computeVertexNormals();
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nor = geo.attributes.normal as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    groundColor(pos.getX(i), pos.getZ(i), pos.getY(i), nor.getY(i), c);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  mat.defines = { TOON_NO_RIM: '' }; // visto de lado, el suelo entero se encendería con la luz de borde
  const uTime = { value: 0 };
  const uCaus = { value: 0.55 };
  if (detail) mat.defines.TERRAIN_DETAIL = '';
  const uGround = { value: detail ? groundTexture() : null };
  const uPath = { value: pathLayer().tex };
  const uCaveA = { value: new THREE.Vector4(CAVE.x, CAVE.z, CAVE.dx, CAVE.dz) };
  const uCaveB = { value: new THREE.Vector4(CAVE.f0, CAVE.w + 0.35, CAVE.h, CAVE.s0) };
  const uCaveC = { value: new THREE.Vector2(CAVE.room.s, CAVE.room.r + 0.4) };
  tagTsl(mat, 'terrain', { uTime, uCaus, uGround, uPath, uCaveA, uCaveB, uCaveC }, { detail, world: WORLD_SIZE });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uTime;
    sh.uniforms.uCaus = uCaus;
    sh.uniforms.uPath = uPath;
    sh.uniforms.uGround = uGround;
    sh.uniforms.uCaveA = uCaveA;
    sh.uniforms.uCaveB = uCaveB;
    sh.uniforms.uCaveC = uCaveC;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying float vUp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(position, 1.0)).xyz;\nvUp = normal.y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWPos;
varying float vUp;
uniform float uTime;
uniform float uCaus;
uniform sampler2D uPath;
uniform sampler2D uGround;
uniform vec4 uCaveA, uCaveB;
uniform vec2 uCaveC;
// la pared de la meseta tapa la boca de la cueva: se recorta lo que quede dentro del tubo de roca (misma forma que en zones.ts, algo menor)
void caveClip() {
  vec2 o = vWPos.xz - uCaveA.xy;
  float s = dot(o, uCaveA.zw), v = -o.x * uCaveA.w + o.y * uCaveA.z;
  if (s < uCaveB.w || s > uCaveC.x + uCaveC.y) return;
  float fl = uCaveB.x + 0.05 * s, y = vWPos.y - fl;
  if (y < 0.08) return;
  float room = sqrt(max(0.0, uCaveC.y * uCaveC.y - (s - uCaveC.x) * (s - uCaveC.x)));
  float hw = s < uCaveC.x ? max(uCaveB.y, room) : room;
  float hh = s < uCaveC.x ? max(uCaveB.z, hw * 0.95) : hw * 0.95;
  vec2 e = vec2(v / (hw * 0.84), y / (hh * 0.84));
  if (dot(e, e) < 1.0) discard;
}
float gHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float gNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), u.x), mix(gHash(i + vec2(0.0, 1.0)), gHash(i + 1.0), u.x), u.y);
}
// Ruido de Worley: distancia al punto más cercano (F1) y al segundo (F2). Donde F2 - F1 ≈ 0 estás en un borde de Voronoi.
vec2 hash2(vec2 p) { p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3))); return fract(sin(p) * 43758.5453); }
vec2 worley(vec2 p) {
  vec2 i = floor(p), f = fract(p); float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = 0.5 + 0.5 * sin(uTime * 0.55 + 6.2831 * hash2(i + g)); // los puntos bailan: la red se deforma
    float d = length(g + o - f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return vec2(d1, d2);
}
float causticNet(vec2 p) { vec2 w = worley(p); return 1.0 - smoothstep(0.0, 0.17, w.y - w.x); } // líneas finas brillantes alrededor de parches oscuros
${CLOUD_GLSL}`)
      .replace('#include <color_fragment>', `caveClip();
#include <color_fragment>
        float land = smoothstep(0.55, 1.05, vWPos.y);
        #ifdef TERRAIN_DETAIL
          // suelo pintado a mano: manchas grandes de dos tonos con borde de pincel y trazos cortos en la dirección del viento
          vec2 sp = vWPos.xz;
          float big = gNoise(sp * 0.18) * 0.65 + gNoise(sp * 0.55 + 7.3) * 0.35;
          float tone = smoothstep(0.48, 0.56, big);
          // matas pintadas (groundtex.ts) a dos escalas giradas entre sí, para que no se note la repetición
          mat2 turn = mat2(0.8, -0.6, 0.6, 0.8);
          vec4 g1 = texture2D(uGround, turn * sp / 5.5);
          vec4 g2 = texture2D(uGround, sp / 23.0);
          float tuft = (g1.r - 0.5) * 0.75 + (g2.r - 0.5) * 0.45 + (g2.b - 0.5) * 0.2;
          float grassy = land * smoothstep(0.75, 0.9, vUp);
          diffuseColor.rgb *= mix(1.0, mix(0.92, 1.06, tone) * (1.0 + tuft * 0.55), grassy);
          // las puntas claras de las matas tiran a amarillo y los huecos a verde azulado
          diffuseColor.rgb *= 1.0 + grassy * tuft * vec3(0.16, 0.06, -0.16);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.06, 1.04, 0.86), tone * grassy * 0.5);
          // arena: ondas suaves y granos
          float sandy = (1.0 - land) * smoothstep(-0.3, 0.2, vWPos.y);
          float ripple = sin(dot(sp, vec2(0.9, 0.45)) * 3.0 + gNoise(sp * 0.7) * 5.0);
          diffuseColor.rgb *= 1.0 + sandy * (ripple * 0.035 + (g1.g - 0.5) * 0.22);
          // roca de las laderas: vetas horizontales
          float rocky = land * (1.0 - smoothstep(0.62, 0.8, vUp));
          float strata = smoothstep(0.35, 0.5, fract(vWPos.y * 1.6 + gNoise(sp * 0.6) * 0.8));
          diffuseColor.rgb *= 1.0 - rocky * (strata * 0.14 + (g1.b - 0.5) * 0.25);
        #endif
        // camino: tierra con borde irregular y alguna piedrecita
        float pm = texture2D(uPath, vWPos.xz / ${WORLD_SIZE.toFixed(1)} + 0.5).r;
        float pv = pm + (gNoise(vWPos.xz * 1.4) - 0.5) * 0.28;
        float pEdge = smoothstep(0.4, 0.47, pv);
        vec3 dirt = mix(vec3(0.56, 0.42, 0.27), vec3(0.72, 0.58, 0.4), gNoise(vWPos.xz * 0.9));
        #ifdef TERRAIN_DETAIL
          dirt *= 1.0 + (texture2D(uGround, vWPos.xz / 3.2).g - 0.5) * 0.55; // piedrecitas
        #else
          dirt *= 0.92 + 0.16 * gHash(floor(vWPos.xz * 6.0));
        #endif
        dirt = mix(dirt * 0.8, dirt, smoothstep(0.47, 0.58, pv)); // borde algo más oscuro
        diffuseColor.rgb = mix(diffuseColor.rgb, dirt, pEdge * land);
        // Cáusticas = la luz del sol enfocada por las ondas. No se simula la luz: se dibujan los bordes de Voronoi.
        // Dos redes que se deslizan una sobre otra no se repiten; se desvanecen con la profundidad y junto a la orilla.
        float depthFade = smoothstep(-0.12, -0.55, vWPos.y) * (1.0 - smoothstep(-1.4, -3.4, vWPos.y));
        float net1 = causticNet(vWPos.xz * 0.42 + vec2(uTime * 0.05, 0.0));
        float net2 = causticNet(vWPos.xz * 0.63 + vec2(7.3, -uTime * 0.045));
        float caus = (net1 + net2) * 0.5 * (0.55 + 0.9 * net1 * net2);
        diffuseColor.rgb += vec3(0.50, 0.85, 0.80) * caus * depthFade * uCaus;
        // sombras de nubes en tierra firme (bajo el agua no se notarían)
        diffuseColor.rgb *= 1.0 - 0.2 * cloudShadow(vWPos.xz, uTime) * smoothstep(-0.2, 0.3, vWPos.y);`);
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'terrain';
  mesh.receiveShadow = true;
  mesh.userData.uTime = uTime;
  mesh.userData.uCaus = uCaus;
  return mesh;
}

/** Mapa de alturas de 8 bits para que el shader del agua pinte espuma y profundidad. */
export function buildHeightTexture(size = 512): THREE.DataTexture {
  const data = new Uint8Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const x = (i / (size - 1) - 0.5) * WORLD_SIZE;
      const z = (j / (size - 1) - 0.5) * WORLD_SIZE;
      const n = (THREE.MathUtils.clamp(heightAt(x, z), HMIN, HMAX) - HMIN) / (HMAX - HMIN);
      data[j * size + i] = Math.round(n * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}
export const HEIGHT_RANGE: [number, number] = [HMIN, HMAX];
