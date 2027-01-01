import { test, expect, devices, type Page } from '@playwright/test';
import { fakeBroker } from './helpers/broker';

const padText = (pad: Page) => pad.evaluate(() => document.getElementById('msg')?.textContent ?? '');

test.describe('mando por QR', () => {
  test.skip(({ isMobile }) => !isMobile, 'el mando es la página del móvil: se prueba en 390x844');

  test('una sala que ya no existe dice que se abra el QR nuevo, no que se vuelva a escanear', async ({ context, page }) => {
    const broker = fakeBroker();
    await broker.attach(context);
    await page.goto('./mando.html?sala=ZZZZZ');
    await page.click('#go');
    await expect.poll(() => padText(page), { timeout: 30_000 }).toContain('ya no está abierta en el PC');
    await expect(page.locator('#go')).toContainText('Reintentar');
  });

  test('sin conexión directa aconseja la misma wifi, y al reintentar entra en la isla', async ({ browser, page, context }) => {
    test.setTimeout(400_000);
    const broker = fakeBroker();
    const pc = await browser.newContext({ ...devices['Desktop Chrome'] });
    await broker.attach(pc);
    await broker.attach(context);
    const host = await pc.newPage();
    await host.addInitScript(() => { try { localStorage.setItem('portfolio-avatar-v1', 'null'); } catch { /* */ } });
    await host.goto('./?modo=3d&q=low'); // aquí se prueba la conexión: con la GPU emulada de la CI, la calidad normal deja al PC sin turno para contestar
    await expect.poll(() => host.evaluate(() => document.getElementById('hud')?.hidden === false), { timeout: 200_000, intervals: [2000] }).toBe(true);
    await host.evaluate(() => (document.getElementById('coopBtn') as HTMLButtonElement).click());
    await expect.poll(() => host.evaluate(() => document.querySelector('.coop-code b')?.textContent ?? ''), { timeout: 30_000 }).toMatch(/^[A-Z0-9]{5}$/);
    const code = await host.evaluate(() => document.querySelector('.coop-code b')!.textContent!);

    // 1) la red no deja conectar directo: el móvil lo reintenta y acaba aconsejando la misma wifi; el PC también lo avisa
    broker.state.drop = true;
    await page.goto(`./mando.html?sala=${code}`);
    await page.click('#go');
    await expect.poll(() => padText(page), { timeout: 30_000 }).toContain('intento 2 de 3');
    await expect.poll(() => padText(page), { timeout: 120_000, intervals: [2000] }).toContain('misma wifi');
    expect(await host.evaluate(() => document.querySelector('.coop-status')?.textContent ?? '')).toContain('no ha podido conectarse');

    // 2) con la red bien, «Reintentar» entra y aparece el invitado en el PC
    broker.state.drop = false;
    await page.click('#go');
    await expect(page.locator('#ctrl')).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => host.evaluate(() => document.querySelectorAll('.coop-list li').length), { timeout: 30_000 }).toBe(1);

    // 3) junto a la caja de la meseta, el botón del mando dice qué hace; al pulsarlo la coge
    await expect(page.locator('#act')).toBeDisabled();
    await host.evaluate(() => {
      type G = { player: { place(x: number, z: number): void; sim: { heading: number } } };
      const d = (window as unknown as { __dbg: { coop: { guests: Map<unknown, G> }; runes: { world: { props: { code: number; x: number; z: number }[] } } } }).__dbg;
      const p = [...d.coop.guests.values()][0].player, crate = d.runes.world.props.find((o) => o.code === 1)!, k = 1 - 0.9 / Math.hypot(crate.x, crate.z);
      p.place(crate.x * k, crate.z * k); p.sim.heading = Math.atan2(crate.x, crate.z);
    });
    await expect(page.locator('#act')).toHaveText('Coger la caja', { timeout: 30_000 });
    await page.screenshot({ path: 'test-results/mando-coger.png' });
    await page.locator('#act').tap();
    // la pulsación llega al PC y empieza a cogerla. Con la GPU emulada la isla va a 1 o 2 fps y el juego avanza como mucho 0,05 s
    // por fotograma: los dos segundos que dura se dan a mano en vez de esperar un minuto largo
    type Picker = { controls: unknown; player: { update(dt: number, c: unknown, t: number): void; carrier: { sim: { phase: string } } } };
    const phase = (run: boolean) => host.evaluate((run) => {
      const g = [...(window as unknown as { __dbg: { coop: { guests: Map<unknown, Picker> } } }).__dbg.coop.guests.values()][0], sim = g.player.carrier.sim;
      for (let i = 0; run && i < 240 && sim.phase !== 'carry'; i++) g.player.update(1 / 60, g.controls, i / 60);
      return sim.phase;
    }, run);
    await expect.poll(() => phase(false), { timeout: 60_000 }).not.toBe('free');
    expect(await phase(true)).toBe('carry');
    await expect(page.locator('#act')).toContainText('Dejar la caja', { timeout: 60_000 });
    await page.screenshot({ path: 'test-results/mando-dejar.png' });
    await pc.close();
  });
});
