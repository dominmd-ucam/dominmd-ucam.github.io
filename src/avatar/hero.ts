import { BODY_DEFAULT, BODY_FIELDS, cleanBody, type BodyShape } from './body';

/*
 * Los aventureros: tres personajes propios (chico, chica y pequeño), cada uno una sola malla que modela scripts/build-hero.mjs sobre el
 * mismo esqueleto que el avatar por piezas. Cada vértice lleva el número de su zona, así que los colores se eligen en el editor.
 */
export type Age = 'adult' | 'girl' | 'child';
export const AGES: Age[] = ['adult', 'girl', 'child'];

/** Medidas con las que está modelado cada uno: 1,70 y 1,66 m (6 cabezas) y 1,15 m (4 cabezas). Las del editor se aplican encima. */
export const HERO_BODY: Record<Age, BodyShape> = {
  adult: { height: 1.7, build: 1, shoulders: 0.9, hips: 0.88, legs: 1, arms: 0.95, head: 1 },
  girl: { height: 1.66, build: 1, shoulders: 0.8, hips: 0.88, legs: 1.02, arms: 0.93, head: 1 },
  child: { height: 1.15, build: 1, shoulders: 0.82, hips: 0.9, legs: 0.8, arms: 0.84, head: 1.5 },
};
export const HERO_FILE: Record<Age, string> = { adult: 'Hero.adult', girl: 'Hero.girl', child: 'Hero.child' };

/** Zonas del modelo, en el orden en que las numera el generador, con su color de serie. */
export const HERO_ZONES = {
  skin: '#f2c4a0', hair: '#a3562f', tunic: '#2b8a8c', shirt: '#f3e7cf', scarf: '#ef6f5a', leather: '#7d4f32', gold: '#d9a94a',
  trousers: '#d8c6a0', boots: '#8a5a3a', cuff: '#b98455', sole: '#5a4336', eyeWhite: '#fbf8f2', iris: '#2f7fa8', dark: '#2a1a18', mouth: '#b8604f', blush: '#eda98a',
};
export type Zone = keyof typeof HERO_ZONES;
const GIRL: Partial<Record<Zone, string>> = { hair: '#6d4838', tunic: '#d9943a', scarf: '#3a9a98', trousers: '#77785c', iris: '#5a9a4a' };

/** Color de una zona: el elegido o el de serie de ese personaje. */
export const heroColor = (h: HeroConfig, z: Zone) => h.colors[z] ?? (h.age === 'girl' ? GIRL[z] : undefined) ?? HERO_ZONES[z];

/** Lo que se puede cambiar en el editor. */
export const HERO_FIELDS: { key: Zone; label: string; colors: string[] }[] = [
  { key: 'skin', label: 'Piel', colors: ['#fbe0cf', '#f2c4a0', '#e0a57c', '#c58a60', '#a56b43', '#7d5033', '#543420'] },
  { key: 'hair', label: 'Pelo', colors: ['#a3562f', '#6d4838', '#2a1d18', '#c9803f', '#e6c06a', '#d8d8d8', '#b0473a', '#4a6f8f'] },
  { key: 'iris', label: 'Ojos', colors: ['#2f7fa8', '#5a9a4a', '#2f8f7a', '#7a4a28', '#7a5fb0', '#4a4a55'] },
  { key: 'tunic', label: 'Túnica', colors: ['#2b8a8c', '#d9943a', '#3f6fb0', '#8f3f4f', '#6a5a9a', '#5a6470', '#e0d6c0'] },
  { key: 'scarf', label: 'Pañuelo', colors: ['#ef6f5a', '#3a9a98', '#ffc857', '#4cc9f0', '#b388ff', '#f3e7cf', '#2b3a55'] },
  { key: 'trousers', label: 'Pantalón', colors: ['#d8c6a0', '#77785c', '#8f7f68', '#4a5568', '#6b4f3a', '#efe9dc'] },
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

/** Medidas reales del esqueleto: las del personaje por las del editor. */
export function heroBody(h: HeroConfig): BodyShape {
  const own = HERO_BODY[h.age], b = cleanHeroBody(h.body), out = { ...own };
  for (const f of BODY_FIELDS) out[f.key] = own[f.key] * b[f.key];
  return out;
}

/** Altura (m) de cualquier avatar. */
export const heightOf = (c: { hero?: HeroConfig | null; body?: BodyShape }) => c.hero ? heroBody(c.hero).height : cleanBody(c.body).height;

/** Valida lo guardado; null si el avatar es el de piezas (también los guardados antes de que existieran los aventureros). */
export function cleanHero(h?: Partial<HeroConfig> | null): HeroConfig | null {
  if (!h || !AGES.includes(h.age as Age)) return null;
  const colors: HeroConfig['colors'] = {};
  for (const f of HERO_FIELDS) { const c = h.colors?.[f.key]; if (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)) colors[f.key] = c; }
  return { age: h.age as Age, colors, body: cleanHeroBody(h.body) };
}
