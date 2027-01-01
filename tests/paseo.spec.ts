import { test, expect, type Page } from '@playwright/test';

// Paseo guiado (src/replay/tour.ts) y repeticiones (F8/F9): arranca solo con ?paseo, lleva al personaje, pone rótulos,
// devuelve el mando al tocar un control y no cuenta logros que no ha hecho la persona.
const skipCharSelect = (page: Page) => page.addInitScript(() => {
  try { localStorage.setItem('portfolio-avatar-v1', 'null'); localStorage.setItem('portfolio-settings-v1', JSON.stringify({ storm: 'never' })); } catch { /* */ }
});
const pos = (page: Page) => page.evaluate(() => { const p = (window as unknown as { __dbg: { player: { sim: { x: number; z: number } } } }).__dbg.player.sim; return [p.x, p.z]; });

test('el paseo guiado enseña la isla solo y devuelve el mando al tocar un control', async ({ page, isMobile }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await skipCharSelect(page);
  await page.goto('./?modo=3d&paseo');
  await expect.poll(() => page.evaluate(() => document.getElementById('hud')?.hidden === false), { timeout: 200_000, intervals: [2000] }).toBe(true);
  const tour = page.locator('#tour');
  await expect(tour).toBeVisible({ timeout: 60_000 });
  await expect(tour.locator('.tour-title')).toHaveText('Bienvenida a la isla', { timeout: 60_000 });
  await expect(tour.locator('.tour-kick')).toContainText('Paseo guiado · 1/');
  // los botones táctiles se esconden mientras dura
  if (isMobile) await expect(page.locator('#jumpBtn')).toBeHidden();
  const [x0, z0] = await pos(page);
  // la CI dibuja con GPU emulada a muy pocos fps: se acelera el reloj de las reglas (la repetición es la misma, por pasos)
  await page.evaluate(() => (window as unknown as { __dbg: { fast(k: number): void } }).__dbg.fast(8));
  // a la plaza: segunda parada
  await expect(tour.locator('.tour-title')).toHaveText('La plaza', { timeout: 120_000 });
  const [x1, z1] = await pos(page);
  expect(Math.hypot(x1 - x0, z1 - z0)).toBeGreaterThan(5);
  expect(await page.evaluate(() => (window as unknown as { __dbg: { achievements: { has(id: string): boolean } } }).__dbg.achievements.has('steps'))).toBe(false);

  await page.evaluate(() => (window as unknown as { __dbg: { fast(k: number): void } }).__dbg.fast(1));
  // tocar un control: el paseo se para y el personaje se queda donde estaba
  if (isMobile) await page.touchscreen.tap(300, 400); else await page.keyboard.press('KeyW');
  await expect(tour).toBeHidden();
  const auto = await page.evaluate(() => (window as unknown as { __dbg: { driver: { auto: boolean } } }).__dbg.driver.auto);
  expect(auto).toBe(false);
  const [x2, z2] = await pos(page);
  expect(Math.hypot(x2 - x1, z2 - z1)).toBeLessThan(6);
  if (isMobile) await expect(page.locator('#jumpBtn')).toBeVisible();
  expect(errors).toEqual([]);
});

test('F8 guarda los últimos segundos y la repetición da los mismos pasos', async ({ page, isMobile }) => {
  test.skip(!!isMobile, 'es para depurar en el PC');
  await skipCharSelect(page);
  await page.goto('./?modo=3d&q=low');
  await expect.poll(() => page.evaluate(() => document.getElementById('hud')?.hidden === false), { timeout: 200_000, intervals: [2000] }).toBe(true);
  await page.mouse.click(480, 300); // foco en el lienzo
  await page.keyboard.down('KeyW');
  await page.keyboard.down('KeyD');
  await page.waitForTimeout(1500);
  await page.keyboard.press('Space');
  await page.waitForTimeout(1500);
  await page.keyboard.up('KeyD');
  await page.waitForTimeout(800);
  await page.keyboard.up('KeyW');
  await page.waitForTimeout(1500); // que acabe de frenar
  const download = page.waitForEvent('download');
  await page.keyboard.press('F8');
  const file = await download;
  const end = await pos(page);
  expect(file.suggestedFilename()).toMatch(/^repeticion-.*\.json$/);
  const rec = JSON.parse(await (await import('node:fs/promises')).readFile(await file.path(), 'utf8'));
  expect(rec.steps).toBeGreaterThan(60);
  // se repite en la misma página: acaba en el mismo sitio sin desvío
  await page.evaluate((rec) => (window as unknown as { __dbg: { replayKeys: { play(r: unknown): void } } }).__dbg.replayKeys.play(rec), rec);
  await expect(page.locator('.replay-box')).toContainText(/Repetición exacta/, { timeout: 60_000 });
  const again = await pos(page);
  expect(Math.hypot(again[0] - end[0], again[1] - end[1])).toBeLessThan(0.01);
});
