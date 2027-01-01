import { test, expect, devices, type Page } from '@playwright/test';
import { fakeBroker } from './helpers/broker';

/**
 * Invitado que juega en su propio móvil: el PC abre la sala, el móvil entra por mando.html y elige «Jugar en mi móvil».
 * Los dos corren la isla entera y cada uno ve al otro moverse. Con el broker falso de PeerJS (ver helpers/broker.ts).
 */
const hudReady = (p: Page) => expect.poll(() => p.evaluate(() => document.getElementById('hud')?.hidden === false), { timeout: 200_000, intervals: [2000] }).toBe(true);
type Dbg = { coop: { count: number; guests?: Map<unknown, { puppet?: { group: { position: { x: number; z: number }; visible: boolean } } }>; mates?: Map<string, { group: { position: { x: number; z: number }; visible: boolean } }> }; player: { group: { position: { x: number; y: number; z: number; set(x: number, y: number, z: number): void } } } };

test.describe('jugar en dos pantallas', () => {
  test.skip(({ isMobile }) => !isMobile, 'el invitado es el móvil: se prueba en 390x844');

  test('el invitado elige jugar en su móvil y los dos se ven moverse', async ({ browser, page, context }) => {
    test.setTimeout(500_000);
    const broker = fakeBroker();
    const pc = await browser.newContext({ ...devices['Desktop Chrome'], viewport: { width: 640, height: 360 } }); // ventana pequeña: menos que dibujar con la GPU emulada
    await broker.attach(pc);
    await broker.attach(context);
    for (const p of [pc, context]) await p.addInitScript(() => { try { localStorage.setItem('portfolio-avatar-v1', 'null'); } catch { /* */ } });
    // diario de la conexión (candidatos y estados): se imprime si falla
    for (const c of [pc, context]) await c.addInitScript(() => {
      const log: string[] = ((window as unknown as { __rtc: string[] }).__rtc = []);
      const say = (m: string) => { if (log.length < 60) log.push(`${(performance.now() / 1000).toFixed(1)} ${m}`); };
      // pausa del dibujado (los fotogramas pedidos esperan a que se reanude)
      const raf = window.requestAnimationFrame.bind(window), wait: FrameRequestCallback[] = [];
      let paused = false;
      window.requestAnimationFrame = (cb) => (paused ? wait.push(cb) : raf(cb));
      (window as unknown as { __pause: (on: boolean) => void }).__pause = (on) => { paused = on; say(on ? 'sin dibujar' : 'dibujando'); if (!on) for (const cb of wait.splice(0)) raf(cb); };
      const Real = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Real {
        constructor(c?: RTCConfiguration) {
          super(c); say('nueva');
          this.addEventListener('icecandidate', (e) => say(`cand ${e.candidate ? `${e.candidate.type} ${e.candidate.protocol} ${e.candidate.address?.endsWith('.local') ? 'mdns' : 'ip'}` : 'fin'}`));
          this.addEventListener('icecandidateerror', (e) => say(`cand error ${e.errorCode} ${e.url}`));
          for (const k of ['iceConnectionState', 'connectionState', 'signalingState'] as const) this.addEventListener(k.toLowerCase().replace('state', 'statechange') as 'iceconnectionstatechange', () => say(`${k} ${this[k]}`));
        }
        addIceCandidate(c?: RTCIceCandidateInit | null) { say(`recibe ${c?.candidate?.split(' ').slice(2, 8).join(' ') ?? 'fin'}`); return super.addIceCandidate(c ?? undefined); }
      };
    });
    const host = await pc.newPage();
    await host.goto('./?modo=3d&q=low'); // gráficos bajos: con la GPU emulada de CI las dos islas a la vez van muy justas
    await hudReady(host);
    await host.evaluate(() => (document.getElementById('coopBtn') as HTMLButtonElement).click());
    await expect.poll(() => host.evaluate(() => document.querySelector('.coop-code b')?.textContent ?? ''), { timeout: 30_000 }).toMatch(/^[A-Z0-9]{5}$/);
    const code = await host.evaluate(() => document.querySelector('.coop-code b')!.textContent!);

    // para el informe si algo falla: lo que dicen los dos sobre la conexión
    const logs: string[] = [];
    for (const [who, p] of [['pc', host], ['móvil', page]] as const) { p.on('console', (m) => { if (m.type() !== 'log' || /coop|peer|ice|turn/i.test(m.text())) logs.push(`${who} ${m.type()}: ${m.text().slice(0, 200)}`); }); p.on('pageerror', (e) => logs.push(`${who} error: ${e.message.slice(0, 200)}`)); }
    const diary = async () => { for (const [who, p] of [['pc', host], ['móvil', page]] as const) console.log(`${who}: ${await p.evaluate(() => (window as unknown as { __rtc: string[] }).__rtc.join(' | '))}`); };
    await page.goto(`./mando.html?sala=${code}&q=low`);
    await expect(page.locator('#solo')).toBeVisible();
    await page.fill('#name', 'Lucía');
    await page.click('#solo');
    await page.waitForURL(/unirse=/);
    await hudReady(page);

    // el PC lo lista como jugador en su móvil; el móvil dice con quién juega
    // en la CI, con la GPU emulada, cada fotograma tarda de 1 a 3 s y los pasos de la conexión (uno por hueco) no caben en sus 20 s:
    // las dos islas dejan de dibujar mientras se conectan
    const pause = (on: boolean) => Promise.all([host, page].map((p) => p.evaluate((on) => (window as unknown as { __pause: (on: boolean) => void }).__pause(on), on)));
    await pause(true);
    try { await expect.poll(async () => `${await host.evaluate(() => document.querySelector('.coop-list li')?.textContent ?? '')} | móvil: ${await page.evaluate(() => document.querySelector('.coop-chip span')?.textContent ?? '')} | ${logs.slice(-12).join(' / ')}`, { timeout: 90_000, intervals: [2000] }).toContain('en su móvil'); } catch (e) { await diary(); throw e; }
    await expect(page.locator('.coop-chip span')).toContainText('Jugando con', { timeout: 30_000 });
    await pause(false);

    // el invitado apareció junto al anfitrión, y cada uno ve al otro donde está
    const hostPos = await host.evaluate(() => { const p = (window as unknown as { __dbg: Dbg }).__dbg.player.group.position; return { x: p.x, z: p.z }; });
    const near = async (p: Page, who: 'host' | 'guest') => p.evaluate((who) => {
      const d = (window as unknown as { __dbg: Dbg }).__dbg;
      const other = who === 'guest' ? [...d.coop.mates!.values()][0] : [...d.coop.guests!.values()][0].puppet!;
      const me = d.player.group.position;
      return other?.group.visible ? { x: other.group.position.x, z: other.group.position.z, mx: me.x, mz: me.z } : null;
    }, who);
    await expect.poll(() => near(page, 'guest'), { timeout: 90_000 }).not.toBeNull();
    const seenFromGuest = (await near(page, 'guest'))!;
    expect(Math.hypot(seenFromGuest.x - hostPos.x, seenFromGuest.z - hostPos.z)).toBeLessThan(0.6);
    expect(Math.hypot(seenFromGuest.mx - hostPos.x, seenFromGuest.mz - hostPos.z)).toBeLessThan(4);

    // el invitado se mueve en su pantalla (joystick táctil) y el PC lo ve moverse
    const before = (await near(host, 'host'))!;
    const box = (await page.locator('#gl').boundingBox())!;
    await page.mouse.move(box.width * 0.2, box.height * 0.7);
    const cdp = await context.newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    await touch('touchStart', 80, 600);
    for (let i = 1; i <= 6; i++) await touch('touchMove', 80, 600 - i * 8);
    await page.waitForTimeout(2500);
    await page.screenshot({ path: 'test-results/dos-pantallas-movil.png' });
    await expect.poll(async () => { const n = await near(host, 'host'); return n ? Math.hypot(n.x - before.x, n.z - before.z) : 0; }, { timeout: 60_000 }).toBeGreaterThan(2);
    await touch('touchEnd', 80, 552); // se suelta cuando el PC ya lo ha visto: con la CI a menos de un fotograma por segundo, un tiempo fijo no vale
    await host.screenshot({ path: 'test-results/dos-pantallas-pc.png' });

    // sale de la partida: el PC lo quita y el móvil sigue jugando solo
    await page.click('.coop-chip-x');
    await expect.poll(() => host.evaluate(() => document.querySelectorAll('.coop-list li').length), { timeout: 15_000 }).toBe(0);
    expect(await page.evaluate(() => document.getElementById('hud')?.hidden)).toBe(false);
    await expect(page.locator('.coop-chip')).toHaveCount(0);
    await pc.close();
  });
});
