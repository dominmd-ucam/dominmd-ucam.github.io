import { BODY_DEFAULT, BODY_FIELDS, cleanBody, type BodyShape } from './body';

/*
 * Los aventureros: tres personajes propios (chico, chica y pequeño), cada uno una sola malla que modela scripts/build-hero.mjs y visten y pintan scripts/hero sobre el
 * mismo esqueleto que el avatar por piezas. Cada vértice lleva el número de su zona, así que los colores se eligen en el editor.
 */
export type Age = 'adult' | 'girl' | 'child';
export const AGES: Age[] = ['adult', 'girl', 'child'];

/** Altura (m) de la coronilla y del tobillo de cada uno en el diseño: 5,5, 6 y 4,5 cabezas. */
export const HERO_BUILD: Record<Age, { tall: number; ankle: number }> = {
  adult: { tall: 1.7, ankle: 0.105 },
  girl: { tall: 1.66, ankle: 0.098 },
  child: { tall: 1.15, ankle: 0.078 },
};
/** Huesos de más, hijos de la cadera: los dos paños de la falda, cada uno con su mitad izquierda y derecha. */
export const HERO_SKIRT = ['LeftSkirtFront', 'RightSkirtFront', 'LeftSkirtBack', 'RightSkirtBack'];
/** Más huesos propios que puede traer un modelo, con el hueso del que cuelgan: ojos y cejas. Los mueve soft.ts. */
export const HERO_BONES: [name: string, parent: string][] = [
  ...HERO_SKIRT.map((n): [string, string] => [n, 'mixamorigHips']), ['Eyes', 'mixamorigHead'], ['Brows', 'mixamorigHead'],
];
/** Cuánto aclara el material a la pintura de la textura, que así también puede subir el color de la zona. */
export const PAINT_GAIN = 1.35;
export const HERO_FILE: Record<Age, string> = { adult: 'Hero.adult', girl: 'Hero.girl', child: 'Hero.child' };

/** Zonas del modelo, en el orden en que las numera el generador, con su color de serie. */
export const HERO_ZONES = {
  skin: '#f2c4a0', hair: '#a3562f', tunic: '#2b8a8c', shirt: '#f3e7cf', scarf: '#ef6f5a', leather: '#7d4f32', gold: '#d9a94a',
  trousers: '#d8c6a0', boots: '#8a5a3a', cuff: '#b98455', sole: '#5a4336', eyeWhite: '#fbfaf6', iris: '#2f7fa8', dark: '#3a2620', mouth: '#b0645a',
};
export type Zone = keyof typeof HERO_ZONES;
const OWN: Partial<Record<Age, Partial<Record<Zone, string>>>> = {
  girl: { hair: '#6d4838', tunic: '#d9943a', scarf: '#3a9a98', trousers: '#77785c', iris: '#5a9a4a' },
};

/** Color de una zona: el elegido o el de serie de ese personaje. */
export const heroColor = (h: HeroConfig, z: Zone) => h.colors[z] ?? OWN[h.age]?.[z] ?? HERO_ZONES[z];

/** Lo que se puede cambiar en el editor. */
export const HERO_FIELDS: { key: Zone; label: string; colors: string[] }[] = [
  { key: 'skin', label: 'Piel', colors: ['#fbe0cf', '#f2c4a0', '#e0a57c', '#c58a60', '#a56b43', '#7d5033', '#543420'] },
  { key: 'hair', label: 'Pelo', colors: ['#a3562f', '#6d4838', '#38303f', '#8c3f2c', '#e6c06a', '#d8d8d8', '#b0473a', '#4a6f8f'] },
  { key: 'iris', label: 'Ojos', colors: ['#2f7fa8', '#5a9a4a', '#2f8f7a', '#7a4a28', '#8a5a2c', '#4a5f8f', '#7a5fb0', '#4a4a55'] },
  { key: 'tunic', label: 'Túnica', colors: ['#2b8a8c', '#d9943a', '#a8433a', '#5a4a8c', '#3f6fb0', '#df7a35', '#8f3f4f', '#5a6470', '#e0d6c0'] },
  { key: 'scarf', label: 'Pañuelo', colors: ['#ef6f5a', '#3a9a98', '#e8b23a', '#3f6fb0', '#f0a08a', '#4cc9f0', '#b388ff', '#f3e7cf', '#2b3a55'] },
  { key: 'trousers', label: 'Pantalón', colors: ['#d8c6a0', '#77785c', '#3f4d68', '#8a8f98', '#6b5648', '#4a5568', '#6b4f3a', '#efe9dc'] },
];

/** Personaje elegido, colores cambiados (los que faltan son los de serie) y medidas relativas a las suyas (1 = como viene, también la altura). */
export interface HeroConfig { age: Age; colors: Partial<Record<Zone, string>>; body?: BodyShape }

/** Límites de las medidas del aventurero; la altura es relativa. */
export const HERO_BODY_FIELDS = BODY_FIELDS.map((f) => f.key === 'height' ? { ...f, min: 0.88, max: 1.14, step: 0.01 } : f.key === 'head' ? { ...f, min: 0.85, max: 1.2 } : f);
export const HERO_REST: BodyShape = { ...BODY_DEFAULT, height: 1 };

export function cleanHeroBody(b?: Partial<BodyShape> | null): BodyShape {
  const out = { ...HERO_REST };
  for (const f of HERO_BODY_FIELDS) { const v = b?.[f.key]; if (typeof v === 'number' && Number.isFinite(v)) out[f.key] = Math.min(f.max, Math.max(f.min, v)); }
  return out;
}

/** Altura (m) de un aventurero con sus medidas. */
export const heroHeight = (h: HeroConfig) => HERO_BUILD[h.age].tall * cleanHeroBody(h.body).height;

/** Altura (m) de cualquier avatar. */
export const heightOf = (c: { hero?: HeroConfig | null; body?: BodyShape }) => c.hero ? heroHeight(c.hero) : cleanBody(c.body).height;

/** Valida lo guardado; null si el avatar es el de piezas (también los guardados antes de que existieran los aventureros). */
export function cleanHero(h?: Partial<HeroConfig> | null): HeroConfig | null {
  if (!h || !AGES.includes(h.age as Age)) return null;
  const colors: HeroConfig['colors'] = {};
  for (const f of HERO_FIELDS) { const c = h.colors?.[f.key]; if (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)) colors[f.key] = c; }
  return { age: h.age as Age, colors, body: cleanHeroBody(h.body) };
}
