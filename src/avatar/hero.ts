import { BODY_DEFAULT, BODY_FIELDS, cleanBody, type BodyShape } from './body';

/*
 * Los aventureros: tres personajes propios (chico, chica y pequeño), cada uno una sola malla que modela scripts/build-hero.mjs sobre el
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
export const HERO_FILE: Record<Age, string> = { adult: 'Hero.adult', girl: 'Hero.girl', child: 'Hero.child' };

/** Zonas del modelo, en el orden en que las numera el generador, con su color de serie. */
export const HERO_ZONES = {
  skin: '#f2c4a0', hair: '#38303f', tunic: '#a8433a', shirt: '#dde2e6', scarf: '#e8b23a', leather: '#5d4636', gold: '#c9ccd2',
  trousers: '#3f4d68', boots: '#4d3f3f', cuff: '#8f7a68', sole: '#2f2a2c', eyeWhite: '#fbfaf6', iris: '#8a5a2c', dark: '#3a2620', mouth: '#b0645a',
};
export type Zone = keyof typeof HERO_ZONES;
const OWN: Partial<Record<Age, Partial<Record<Zone, string>>>> = {
  girl: { hair: '#8c3f2c', tunic: '#5a4a8c', scarf: '#f0a08a', trousers: '#8a8f98', iris: '#3f7f7a' },
  child: { hair: '#7a4a34', tunic: '#df7a35', scarf: '#3f6fb0', trousers: '#6b5648', iris: '#6a7f3f' },
};

/** Color de una zona: el elegido o el de serie de ese personaje. */
export const heroColor = (h: HeroConfig, z: Zone) => h.colors[z] ?? OWN[h.age]?.[z] ?? HERO_ZONES[z];

/** Lo que se puede cambiar en el editor. */
export const HERO_FIELDS: { key: Zone; label: string; colors: string[] }[] = [
  { key: 'skin', label: 'Piel', colors: ['#fbe0cf', '#f2c4a0', '#e0a57c', '#c58a60', '#a56b43', '#7d5033', '#543420'] },
  { key: 'hair', label: 'Pelo', colors: ['#38303f', '#8c3f2c', '#d9a95c', '#6d4838', '#e6c06a', '#d8d8d8', '#b0473a', '#4a6f8f'] },
  { key: 'iris', label: 'Ojos', colors: ['#8a5a2c', '#3f7f7a', '#4a5f8f', '#5a9a4a', '#2f8f7a', '#7a4a28', '#7a5fb0', '#4a4a55'] },
  { key: 'tunic', label: 'Chaleco', colors: ['#a8433a', '#5a4a8c', '#df7a35', '#d9943a', '#3f6fb0', '#8f3f4f', '#6a5a9a', '#5a6470', '#e0d6c0'] },
  { key: 'scarf', label: 'Pañuelo', colors: ['#e8b23a', '#f0a08a', '#3f6fb0', '#3a9a98', '#ffc857', '#4cc9f0', '#b388ff', '#f3e7cf', '#2b3a55'] },
  { key: 'trousers', label: 'Pantalón', colors: ['#3f4d68', '#8a8f98', '#6b5648', '#77785c', '#8f7f68', '#4a5568', '#6b4f3a', '#efe9dc'] },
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
