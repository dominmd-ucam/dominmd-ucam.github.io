import { test, expect, type Page } from '@playwright/test';

// un mando «standard» falso: la prueba mueve sus ejes y botones
const fakePad = () => {
  const pad = { connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false })) };
  (window as unknown as { __pad: typeof pad }).__pad = pad;
  navigator.getGamepads = () => [pad as unknown as Gamepad];
  try { localStorage.setItem('portfolio-avatar-v1', 'null'); } catch { /* */ }
};
type W = { __pad: { axes: number[]; buttons: { pressed: boolean }[] }; __dbg: { menu: { open: boolean }; input: { yaw: number }; player: { airborne: boolean; group: { position: { x: number; z: number } } } } };
const button = (page: Page, i: number, pressed: boolean) => page.evaluate(([i, p]) => { (window as unknown as W).__pad.buttons[i as number].pressed = p as boolean; }, [i, pressed]);
const menuOpen = (page: Page) => page.evaluate(() => (window as unknown as W).__dbg.menu.open);

test('el mando de consola mueve, gira la cámara, salta y maneja el menú', async ({ page }, info) => {
  test.skip(info.project.name !== 'escritorio', 'el mando de consola se usa en el PC');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(fakePad);
  await page.goto('./?modo=3d');
  await expect.poll(() => page.evaluate(() => document.getElementById('hud')?.hidden === false), { timeout: 200_000, intervals: [2000] }).toBe(true);
  const state = () => page.evaluate(() => { const d = (window as unknown as W).__dbg; return { x: d.player.group.position.x, z: d.player.group.position.z, yaw: d.input.yaw }; });
  const start = await state();
  await page.evaluate(() => { (window as unknown as W).__pad.axes = [0, -1, 1, 0]; });
  await expect.poll(async () => { const s = await state(); return Math.hypot(s.x - start.x, s.z - start.z) > 1 && s.yaw < start.yaw - 0.3; }, { timeout: 60_000 }).toBe(true);
  await page.evaluate(() => { (window as unknown as W).__pad.axes = [0, 0, 0, 0]; });
  await button(page, 0, true);
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__dbg.player.airborne), { timeout: 30_000, intervals: [50] }).toBe(true);
  await button(page, 0, false);
  await button(page, 9, true); // Start abre la pausa
  await expect.poll(() => menuOpen(page), { timeout: 30_000 }).toBe(true);
  await button(page, 9, false);
  await page.waitForTimeout(1000);
  await button(page, 1, true); // B la cierra
  await expect.poll(() => menuOpen(page), { timeout: 30_000 }).toBe(false);
  expect(errors).toEqual([]);
});
