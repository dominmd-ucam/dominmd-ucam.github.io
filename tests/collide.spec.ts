import { test, expect } from '@playwright/test';
import { slide, isClear, type Obstacle } from '../src/collide';

// lógica pura: no necesita navegador y basta con una pasada
test.skip(({ isMobile }) => !!isMobile, 'no depende de la pantalla');

const R = 0.35, DT = 1 / 60;
function walk(obstacles: Obstacle[], from: [number, number], vel: [number, number], steps: number) {
  let [x, z] = from;
  for (let i = 0; i < steps; i++) {
    const c = slide(x, z, vel[0], vel[1], DT, obstacles, R);
    x = c.x; z = c.z;
    expect(isClear(obstacles, x, z, R - 0.03)).toBe(true);
  }
  return [x, z];
}

test('rodea un tronco en vez de quedarse pegado', () => {
  const [x, z] = walk([{ x: 0, z: 0, r: 0.55 }], [0.2, -3], [0, 5.5], 90);
  expect(z).toBeGreaterThan(2);
  expect(x).toBeGreaterThan(0.2);
});

test('de frente se para sin atravesar', () => {
  const [, z] = walk([{ x: 0, z: 0, r: 1 }], [0, -3], [0, 5.5], 90);
  expect(z).toBeCloseTo(-1.35, 2);
});

test('las casas son rectángulos: las esquinas también chocan y se resbala por la pared', () => {
  const house: Obstacle[] = [{ x: 0, z: 0, r: 2.15, box: { hw: 2, hd: 2, rot: 0 } }];
  expect(isClear(house, 1.9, 1.9, R)).toBe(false);
  const [x, z] = walk(house, [-1, -4], [1, 5], 60);
  expect(z).toBeCloseTo(-2.35, 2);
  expect(x).toBeCloseTo(0, 1);
});

test('una caja girada empuja según su giro', () => {
  const wall: Obstacle[] = [{ x: 0, z: 0, r: 1, box: { hw: 3, hd: 0.2, rot: Math.PI / 2 } }];
  expect(isClear(wall, 0, 2.5, R)).toBe(false); // el lado largo queda a lo largo de z
  expect(isClear(wall, 2.5, 0, R)).toBe(true);
});

test('en un rincón entre dos obstáculos no tiembla ni se cuela', () => {
  walk([{ x: -0.7, z: 0, r: 0.5 }, { x: 0.7, z: 0, r: 0.5 }], [0, -2], [0, 8], 120);
});
