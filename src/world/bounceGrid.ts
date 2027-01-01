/** Rejilla de sondas de la cueva, en sus ejes: `s` hacia dentro, `v` de lado e `y` sobre el suelo (metros). La comparten el juego y scripts/bake-cave.mjs. */
export const CAVE_GRID = { s: 28, v: 16, y: 10, s0: 1, s1: 15, v1: 3.9, y1: 3.7, dayMax: 1.5, glowMax: 6 };

/** Copa de un árbol como esfera, en el mundo. */
export interface Canopy { x: number; y: number; z: number; r: number }
