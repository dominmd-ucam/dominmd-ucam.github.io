import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { roughen } from './stone';
import { COLORS, canvasTex, glyph, type Glyph } from './glyphs';
import { t } from '../i18n';

/** Medidas y forma de coger cada objeto (m). El origen está en el centro de la base. */
interface PropDef {
  name: string;
  /** radio que ocupa en el suelo, alto y fondo */
  r: number; h: number; depth: number;
  /** las palmas a los lados, o por debajo con los dedos cerrados */
  grip: 'side' | 'under';
  gripY: number; curl: number;
  /** altura del centro en brazos, en fracción de la altura del personaje */
  carryY: number;
  /** cuánto se agacha para cogerlo del suelo (0–1) */
  bend: number;
  /** caras por las que se coge (4 la caja, 2 la llave); 0 = por cualquier lado */
  turns: number;
  /** altura a la que flota */
  hover: number;
}

const stone = (name: string): PropDef => ({ name, r: 0.2, h: 0.34, depth: 0.38, grip: 'side', gripY: 0.21, curl: 0.3, carryY: 0.55, bend: 1, turns: 0, hover: 0 });
/** Por código (el que viaja por la red): 0 nada, 1 caja, 2 llave, 3–5 piedras rúnicas. */
export const PROPS: readonly PropDef[] = [
  stone(''),
  { name: t('la caja', 'the crate'), r: 0.21, h: 0.36, depth: 0.4, grip: 'side', gripY: 0.22, curl: 0.06, carryY: 0.55, bend: 1, turns: 4, hover: 0 },
  { name: t('la llave del cofre', 'the chest key'), r: 0.1, h: 0.1, depth: 0.1, grip: 'under', gripY: 0.05, curl: 0.75, carryY: 0.6, bend: 0.3, turns: 2, hover: 0.72 },
  stone(t('la piedra del sol', 'the sun stone')), stone(t('la piedra de la luna', 'the moon stone')), stone(t('la piedra de la ola', 'the wave stone')),
];
/** código de la primera piedra rúnica */
export const STONE = 3;

const wood = new THREE.MeshStandardMaterial({ color: '#c48a52', roughness: 0.85, flatShading: true });
const woodD = new THREE.MeshStandardMaterial({ color: '#8a5530', roughness: 0.85, flatShading: true });
const rock = new THREE.MeshStandardMaterial({ color: '#a89a8a', roughness: 0.95 });
const gold = new THREE.MeshStandardMaterial({ color: '#f0b840', emissive: '#c07a10', emissiveIntensity: 0.55, roughness: 0.35, metalness: 0.4 });

/** Símbolo que brilla, sobre fondo transparente. */
export function glyphMaterial(k: Glyph, color: string): THREE.MeshStandardMaterial {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  glyph(c.getContext('2d')!, k, 64, 64, 116, '#ffffff');
  const map = canvasTex(c);
  return new THREE.MeshStandardMaterial({ map, color, emissive: color, emissiveMap: map, emissiveIntensity: 0.6, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, roughness: 0.6 });
}

const at = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);
function crate(): [THREE.BufferGeometry, THREE.Material][] {
  const W = 0.4, H = 0.36, b = 0.05, bars: THREE.BufferGeometry[] = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) bars.push(at(new THREE.BoxGeometry(b, H, b), sx * (W - b) / 2, H / 2, sz * (W - b) / 2));
  for (const y of [b / 2, H - b / 2]) for (const s of [-1, 1]) {
    bars.push(at(new THREE.BoxGeometry(W - 2 * b, b, b), 0, y, s * (W - b) / 2), at(new THREE.BoxGeometry(b, b, W - 2 * b), s * (W - b) / 2, y, 0));
  }
  for (const s of [-1, 1]) bars.push(at(new THREE.BoxGeometry(0.06, 0.012, W - 2 * b), s * 0.09, H - 0.018, 0)); // listones de la tapa
  return [[at(new THREE.BoxGeometry(W - 0.03, H - 0.03, W - 0.03), 0, H / 2, 0), wood], [mergeGeometries(bars), woodD]];
}
function key(): [THREE.BufferGeometry, THREE.Material][] {
  const R = 0.026, y = 0.05;
  const shaft = new THREE.CylinderGeometry(R, R, 0.56, 10).rotateZ(Math.PI / 2);
  const ring = new THREE.TorusGeometry(0.085, 0.024, 8, 18);
  const parts = [at(shaft, 0.02, y, 0), at(ring, -0.33, y, 0), at(new THREE.CylinderGeometry(0.042, 0.042, 0.03, 10).rotateZ(Math.PI / 2), -0.23, y, 0),
    at(new THREE.BoxGeometry(0.035, 0.11, 0.026), 0.27, y - 0.06, 0), at(new THREE.BoxGeometry(0.035, 0.08, 0.026), 0.21, y - 0.045, 0)];
  return [[mergeGeometries(parts), gold]];
}
const cache = new Map<number, [THREE.BufferGeometry, THREE.Material][]>();

/** Malla nueva de un objeto (la geometría se comparte). */
export function buildProp(code: number): THREE.Group {
  const g = new THREE.Group();
  let parts = cache.get(code);
  if (!parts) {
    parts = code === 1 ? crate() : code === 2 ? key() : [[roughen(at(new THREE.CylinderGeometry(0.165, 0.2, 0.34, 14, 4), 0, 0.17, 0), 0.3, 0.05, code * 5), rock]];
    cache.set(code, parts);
  }
  for (const [geo, m] of parts) {
    const o = new THREE.Mesh(geo, m); o.castShadow = o.receiveShadow = true; o.userData.grip = true; g.add(o);
  }
  if (code >= STONE) {
    const k = (code - STONE) as Glyph, m = glyphMaterial(k, COLORS[k]);
    const top = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), m); top.rotation.x = -Math.PI / 2; top.position.y = 0.352; g.add(top);
    for (const s of [0, Math.PI]) { // y en dos costados, para reconocerla de lejos
      const side = new THREE.Mesh(new THREE.PlaneGeometry(0.19, 0.19), m);
      side.position.set(0, 0.18, 0.187).applyAxisAngle(new THREE.Vector3(0, 1, 0), s); side.rotation.set(-0.1, s, 0, 'YXZ'); g.add(side);
    }
    g.userData.glow = m;
  }
  return g;
}
