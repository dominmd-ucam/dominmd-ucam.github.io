import type { BodyShape } from './body';

/*
 * El aventurero: un personaje propio de una sola pieza (scripts/build-hero.mjs lo modela), en versión pequeña y adulta, sobre el mismo
 * esqueleto que el avatar por piezas. Cada vértice lleva el número de su zona, así que los colores se eligen en el editor.
 */
export type Age = 'child' | 'adult';

/** Medidas de su esqueleto: 1,70 m y 6 cabezas de mayor; 1,15 m y 4 cabezas de pequeño. */
export const HERO_BODY: Record<Age, BodyShape> = {
  adult: { height: 1.7, build: 1, shoulders: 1, hips: 1, legs: 1, arms: 1, head: 1 },
  child: { height: 1.15, build: 1, shoulders: 0.88, hips: 0.95, legs: 0.8, arms: 0.86, head: 1.5 },
};
export const HERO_FILE: Record<Age, string> = { adult: 'Hero.adult', child: 'Hero.child' };

/** Zonas del modelo, en el orden en que las numera el generador, con su color de serie. */
export const HERO_ZONES = {
  skin: '#f0bf98', hair: '#8a4a2c', tunic: '#2b8a8c', shirt: '#f3e7cf', scarf: '#ef6f5a', leather: '#7d4f32', gold: '#d9a94a',
  trousers: '#d8c6a0', boots: '#8a5a3a', sole: '#4a3528', eyeWhite: '#fbf8f2', iris: '#2f8f7a', dark: '#2a1a18', mouth: '#a8564a', blush: '#eca585',
};
export type Zone = keyof typeof HERO_ZONES;

/** Lo que se puede cambiar en el editor. */
export const HERO_FIELDS: { key: Zone; label: string; colors: string[] }[] = [
  { key: 'skin', label: 'Piel', colors: ['#fbe0cf', '#f0bf98', '#e0a57c', '#c58a60', '#a56b43', '#7d5033', '#543420'] },
  { key: 'hair', label: 'Pelo', colors: ['#8a4a2c', '#2a1d18', '#5a3a26', '#c9803f', '#e6c06a', '#d8d8d8', '#b0473a', '#4a6f8f'] },
  { key: 'iris', label: 'Ojos', colors: ['#2f8f7a', '#3f7fc0', '#7a4a28', '#6a8f3a', '#7a5fb0', '#4a4a55'] },
  { key: 'tunic', label: 'Túnica', colors: ['#2b8a8c', '#3f6fb0', '#8f3f4f', '#c98a2f', '#6a5a9a', '#5a6470', '#e0d6c0'] },
  { key: 'scarf', label: 'Bufanda', colors: ['#ef6f5a', '#ffc857', '#4cc9f0', '#b388ff', '#f3e7cf', '#2b3a55'] },
  { key: 'trousers', label: 'Pantalón', colors: ['#d8c6a0', '#8f7f68', '#4a5568', '#6b4f3a', '#efe9dc'] },
];

/** Personaje elegido y colores cambiados (los que faltan son los de serie) */
export interface HeroConfig { age: Age; colors: Partial<Record<Zone, string>> }

/** Valida lo guardado; null si el avatar es el de piezas (también los guardados antes de que existiera el aventurero). */
export function cleanHero(h?: Partial<HeroConfig> | null): HeroConfig | null {
  if (h?.age !== 'child' && h?.age !== 'adult') return null;
  const colors: HeroConfig['colors'] = {};
  for (const f of HERO_FIELDS) { const c = h.colors?.[f.key]; if (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)) colors[f.key] = c; }
  return { age: h.age, colors };
}
