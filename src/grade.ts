import * as THREE from 'three';

/**
 * Gradación de color (color grading) horneada en un LUT 3D, como en los motores profesionales: todas las operaciones de color
 * (balance de blancos, ACES, saturación, lift/gamma/gain, tonos partidos y contraste) se calculan una vez en la CPU y en pantalla
 * solo cuestan una lectura de textura, por muchas que sean.
 *  - La entrada es la escena en HDR, así que se codifica en logaritmo (Alexa LogC EI1000, el mismo que usa Unity): un LUT lineal
 *    de 32³ gastaría casi todas sus celdas en las luces altas y dejaría bandas en las sombras.
 *  - La salida va en gamma 2,2 para que la interpolación entre celdas sea uniforme a la vista.
 *  - Hay dos LUT y una mezcla: un ambiente (noche, tormenta) es otro `Grade` y basta con mover la mezcla de 0 a 1.
 */
export interface Grade {
  /** -1 frío … 1 cálido; se aplica en lineal, antes del tone mapping, como si cambiara la luz */
  temp: number;
  /** -1 verde … 1 magenta */
  tint: number;
  /** multiplicador de luz antes del tone mapping */
  exposure: number;
  /** sombras, medios y luces altas por canal (neutro: 0, 1 y 1) */
  lift: [number, number, number];
  gamma: [number, number, number];
  gain: [number, number, number];
  /** tonos partidos: color hacia el que se van las sombras y las luces (gris medio = neutro) */
  shadows: string;
  highlights: string;
  /** cuánto pesan los tonos partidos, 0–1 */
  split: number;
  /** -1…1, 0 = sin cambio */
  saturation: number;
  contrast: number;
  /** noche americana, 0–1: ver `nightVision` */
  night?: number;
}

/** Amanecer de la isla: la misma saturación y contraste de siempre, con sombras algo azuladas y luces doradas. */
export const DAWN_GRADE: Grade = {
  temp: 0, tint: 0, exposure: 1,
  lift: [0, 0, 0], gamma: [1, 1, 1], gain: [1, 1, 1],
  shadows: '#6a80a8', highlights: '#b08c62', split: 0.28,
  saturation: 0.16, contrast: 0.08,
};

/** Tormenta: noche americana y luces sin dorar. La mezcla con la de la isla la mueve src/storm. */
export const STORM_GRADE: Grade = { ...DAWN_GRADE, highlights: '#84898f', split: 0.16, night: 1 };

export const LUT_SIZE = 32;
/** LogC EI1000: y = c·log10(a·x + b) + d. Cubre de 0 a ~59 en lineal. */
export const LOGC = { a: 5.555556, b: 0.047996, c: 0.244161, d: 0.386036 };

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const toSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const fit = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);

/** ACES de three.js (ACESFilmicToneMapping con exposición 1), para que el resultado neutro sea idéntico al de antes. */
function aces(c: number[]): number[] {
  const r = c[0] / 0.6, g = c[1] / 0.6, b = c[2] / 0.6;
  const x = fit(0.59719 * r + 0.35458 * g + 0.04823 * b), y = fit(0.076 * r + 0.90834 * g + 0.01566 * b), z = fit(0.0284 * r + 0.13383 * g + 0.83777 * b);
  return [clamp01(1.60475 * x - 0.53108 * y - 0.07367 * z), clamp01(-0.10208 * x + 1.10813 * y - 0.00605 * z), clamp01(-0.00327 * x - 0.07276 * y + 1.07602 * z)];
}

/**
 * Noche americana («day for night»): con poca luz el ojo pierde el color y vira al azul. Visión escotópica de Jensen y otros (2000);
 * lo que brilla de verdad (faro, ventanas, rayo) conserva su color. Va en lineal, antes del tone mapping.
 */
function nightVision(c: number[], k: number): number[] {
  const X = 0.4124 * c[0] + 0.3576 * c[1] + 0.1805 * c[2], Y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], Z = 0.0193 * c[0] + 0.1192 * c[1] + 0.9505 * c[2];
  const V = Y * Math.max(1.33 * (1 + (Y + Z) / Math.max(X, 1e-4)) - 1.68, 0); // luminancia escotópica
  const lg = Math.log10(Math.max(Y, 1e-5)), ss = THREE.MathUtils.smoothstep;
  const s = ss(lg, -1.9, -0.25);                                              // 0 = solo bastones, 1 = color pleno
  const rod = 0.4468 * V * (1 - s) + Y * s, dim = 0.86 + 0.14 * ss(lg, -0.5, 0.3); // y subexpuesta
  // gris azulado de la visión nocturna (cromaticidad 0,25 0,25) en RGB lineal con luminancia 1
  return [0.8, 0.98, 1.78].map((n, i) => c[i] + ((rod * n * (1 - s) + c[i] * s) * dim - c[i]) * k);
}

/** Un color de la escena (HDR lineal, ya expuesto) → color final lineal de pantalla. */
export function applyGrade(rgb: readonly [number, number, number], g: Grade, sh = srgbOf(g.shadows), hi = srgbOf(g.highlights)): number[] {
  const wb = [1 + g.temp * 0.25, 1 - g.tint * 0.15, 1 - g.temp * 0.25];
  const lit = rgb.map((v, i) => v * g.exposure * wb[i]);
  let c = aces(g.night ? nightVision(lit, g.night) : lit);
  // saturación con la fórmula de la librería postprocessing (en lineal): conserva el aspecto que ya tenía la isla
  const avg = (c[0] + c[1] + c[2]) / 3, k = g.saturation > 0 ? 1 - 1 / (1.001 - g.saturation) : -g.saturation;
  c = c.map((v) => clamp01(v + (avg - v) * k));
  // el resto va en valores de pantalla, donde trabajan los coloristas
  c = c.map(toSrgb);
  const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return c.map((v, i) => {
    v = Math.pow(clamp01(v * g.gain[i] + g.lift[i] * (1 - v)), 1 / g.gamma[i]);
    const s = (1 - lum) * (1 - lum), h = lum * lum;
    v += ((sh[i] - 0.5) * s + (hi[i] - 0.5) * h) * g.split * 4 * v * (1 - v); // no ensucia ni el negro ni el blanco puros
    v = g.contrast > 0 ? (v - 0.5) / (1 - g.contrast) + 0.5 : (v - 0.5) * (1 + g.contrast) + 0.5;
    return toLinear(clamp01(v));
  });
}

/** Tinte en sRGB centrado en gris: solo cuenta el color, no lo claro u oscuro que sea. */
function srgbOf(hex: string): number[] {
  const n = parseInt(hex.slice(1), 16), c = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return c.map((v) => v - l + 0.5);
}

export function bakeGrade(g: Grade, tex = makeLut()): THREE.Data3DTexture {
  const N = LUT_SIZE, data = tex.image.data as unknown as Uint16Array, sh = srgbOf(g.shadows), hi = srgbOf(g.highlights);
  const axis = Array.from({ length: N }, (_, i) => Math.max(0, (Math.pow(10, (i / (N - 1) - LOGC.d) / LOGC.c) - LOGC.b) / LOGC.a));
  let o = 0;
  for (let b = 0; b < N; b++) for (let gr = 0; gr < N; gr++) for (let r = 0; r < N; r++) {
    const c = applyGrade([axis[r], axis[gr], axis[b]], g, sh, hi);
    for (let i = 0; i < 3; i++) data[o++] = THREE.DataUtils.toHalfFloat(Math.pow(c[i], 1 / 2.2));
    data[o++] = 0x3c00; // 1.0
  }
  tex.needsUpdate = true;
  return tex;
}

function makeLut(): THREE.Data3DTexture {
  const N = LUT_SIZE, t = new THREE.Data3DTexture(new Uint16Array(N * N * N * 4), N, N, N);
  t.format = THREE.RGBAFormat; t.type = THREE.HalfFloatType;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false; t.unpackAlignment = 2;
  return t;
}
