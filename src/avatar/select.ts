import * as THREE from 'three';
import type { Gfx, View } from '../gfx';
import type { Quality } from '../quality';
import { Avatar } from './avatar';
import { cleanBody, type BodyShape } from './body';
import { wetA, wetFlash } from '../storm/wet';
import { Stage, type Layout, type Place } from './stage';
import { defaultConfig, newConfig, saveConfig, CLOTH_COLORS, HAIR_COLORS, SKIN_COLORS, type AvatarConfig } from './config';

export interface Preset { name: string; desc: string; cfg: AvatarConfig }

/** Crea una configuración a partir de la de por defecto: solo se indican las piezas y colores que cambian. */
const preset = (name: string, desc: string, parts: AvatarConfig['parts'], colors: AvatarConfig['colors'], body: Partial<BodyShape>): Preset => {
  const cfg = defaultConfig();
  Object.assign(cfg.parts, parts);
  Object.assign(cfg.colors, colors);
  cfg.body = cleanBody(body);
  return { name, desc, cfg };
};

/** Personajes listos para jugar: los tres aventureros y cuatro hechos por piezas: dos de aspecto masculino y dos femenino (índices dentro de CATEGORIES). */
export const PRESETS: Preset[] = [
  { name: 'Chico trotamundos', desc: 'Túnica, faja y a explorar', cfg: newConfig() },
  { name: 'Chica trotamundos', desc: 'Coleta alta y paso ligero', cfg: { ...newConfig(), hero: { age: 'girl', colors: {} } } },
  { name: 'Peque trotamundos', desc: 'Bufanda y mucha curiosidad', cfg: { ...newConfig(), hero: { age: 'child', colors: {} } } },
  preset('Explorador', 'Barba y ganas de playa',
    { Head: 0, Eyes: 1, EyeBrow: 1, Nose: 1, Hair: 1, FacialHair: 0, Top: 0, Bottom: 1, Shoes: 2 },
    { Head: SKIN_COLORS[2], EyeBrow: HAIR_COLORS[1], Hair: HAIR_COLORS[1], FacialHair: HAIR_COLORS[1], Top: CLOTH_COLORS[2], Bottom: CLOTH_COLORS[8], Shoes: CLOTH_COLORS[0] },
    { height: 1.8, build: 1.08, shoulders: 1.08 }),
  preset('Aventurera', 'Lista para la cueva',
    { Head: 1, Eyes: 3, EyeBrow: 2, Nose: 2, Hair: 10, Earring: 0, Top: 2, Bottom: 1, Shoes: 0 },
    { Head: SKIN_COLORS[1], EyeBrow: HAIR_COLORS[3], Hair: HAIR_COLORS[3], Top: CLOTH_COLORS[0], Bottom: CLOTH_COLORS[4], Shoes: CLOTH_COLORS[7] },
    { height: 1.7, build: 0.92, shoulders: 0.93, hips: 1.08 }),
  preset('Navegante', 'Gafas y rumbo fijo',
    { Head: 2, Eyes: 5, EyeBrow: 4, Nose: 0, Hair: 2, Glasses: 0, Top: 1, Bottom: 0, Shoes: 1 },
    { Head: SKIN_COLORS[6], EyeBrow: HAIR_COLORS[0], Hair: HAIR_COLORS[0], Glasses: CLOTH_COLORS[1], Top: CLOTH_COLORS[3], Bottom: CLOTH_COLORS[7], Shoes: CLOTH_COLORS[8] },
    { height: 1.78, build: 0.98, shoulders: 1.05 }),
  preset('Inventora', 'Con lazo y mil ideas',
    { Head: 3, Eyes: 7, EyeBrow: 3, Nose: 3, Hair: 6, Bow: 0, Earring: 2, Top: 0, Bottom: 1, Shoes: 2 },
    { Head: SKIN_COLORS[4], EyeBrow: HAIR_COLORS[0], Hair: HAIR_COLORS[0], Bow: CLOTH_COLORS[6], Top: CLOTH_COLORS[5], Bottom: CLOTH_COLORS[8], Shoes: CLOTH_COLORS[1] },
    { height: 1.66, build: 0.96, shoulders: 0.94, hips: 1.1 }),
];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** Lado de las miniaturas (px). */
const TS = 144;
/** Escenario y composición del selector (ver stage.ts). */
const PLACE: Place = 'mirador', LAYOUT: Layout = 'grupo';
/** Dibuja sin la lluvia ni los relámpagos de la isla, que llegan a todos los materiales. */
function dry<T>(draw: () => T): T {
  const wet = wetA.slice(), flash = wetFlash.slice();
  wetA.fill(0); wetFlash.fill(0);
  try { return draw(); } finally { wetA.set(wet); wetFlash.set(flash); }
}
const wait = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });

/**
 * Pantalla de elección de personaje (primera visita y "Cambiar de personaje" del menú): una escena propia (stage.ts) que ocupa el lienzo del juego
 * mientras está abierta, con el nombre, las flechas y la tira de caras por encima. Todo se dibuja con el renderer del juego, sin otro contexto gráfico.
 * Si la escena no se puede montar, queda la tira de caras sobre la isla y se puede elegir igual.
 */
export class CharacterSelect {
  open = false;
  /** se llama al elegir un personaje ya hecho; la isla espera a que esté puesto */
  onPick: (cfg: AvatarConfig) => Promise<void> | void = () => {};
  /** se llama con "Crear el mío" */
  onCustom: () => void = () => {};
  /** la pantalla se ha cerrado con un personaje elegido: la cámara entra en la isla */
  onEnter: () => void = () => {};
  /** personaje que lleva puesto el jugador, para abrir la pantalla por él */
  current: () => AvatarConfig | null = () => null;
  private root = el('div', 'cs');
  private name = el('h2');
  private desc = el('p');
  private go = el('button', 'cs-go', '¡A la isla!');
  private strip = el('div', 'cs-strip');
  private foot = el('div', 'cs-foot');
  private items: HTMLButtonElement[] = [];
  private close = el('button', 'av-close cs-close', '✕');
  private sel = 0;
  private justOpened = false;
  private leaving = false;
  private thumbs: Promise<void> | null = null;
  private stage: Stage | null = null;
  private view: View | null = null;
  private loading: Promise<void> | null = null;
  private size = '';
  private drag = { id: -1, x: 0 };

  constructor(private gfx: Gfx, private q: Quality) {
    const r = this.root;
    r.hidden = true;
    r.setAttribute('role', 'dialog');
    r.setAttribute('aria-modal', 'true');
    r.setAttribute('aria-labelledby', 'csTitle');
    const title = el('p', 'cs-title', 'Elige tu personaje');
    title.id = 'csTitle';
    this.close.setAttribute('aria-label', 'Cerrar');
    this.close.addEventListener('click', () => this.toggle(false));
    const info = el('div', 'cs-info');
    info.setAttribute('aria-live', 'polite');
    info.append(this.name, this.desc);
    const arrow = (cls: string, label: string, dir: number) => {
      const b = el('button', `cs-arrow ${cls}`);
      b.setAttribute('aria-label', label);
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4 7 12l8 8" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      b.addEventListener('click', (e) => { this.step(dir); if (e.detail) this.go.focus({ preventScroll: true }); }); // con ratón, Enter sigue siendo «entrar»
      return b;
    };
    PRESETS.forEach((p, i) => {
      const b = el('button', 'cs-item');
      b.setAttribute('aria-label', p.name);
      const cv = el('canvas');
      cv.width = cv.height = TS;
      b.append(cv);
      b.addEventListener('click', () => { this.select(i); this.go.focus({ preventScroll: true }); });
      this.items.push(b);
    });
    const custom = el('button', 'cs-custom', 'Crear el mío');
    custom.addEventListener('click', () => void this.leave(null));
    this.strip.append(...this.items);
    this.go.addEventListener('click', () => void this.leave(PRESETS[this.sel].cfg));
    const row = el('div', 'cs-row');
    row.append(this.go, custom);
    this.foot.append(this.strip, row, el('p', 'hint2', '← → cambiar · Enter aceptar · arrastra para girarlo'));
    r.append(title, this.close, info, arrow('cs-prev', 'Personaje anterior', -1), arrow('cs-next', 'Personaje siguiente', 1), this.foot, el('div', 'cs-cover', 'Vistiendo al personaje…'));
    document.body.append(r);
    addEventListener('keydown', (e) => this.key(e));
    // arrastrar en el fondo gira al personaje; la rueda lo acerca
    r.addEventListener('pointerdown', (e) => { if (e.target === r) { this.drag = { id: e.pointerId, x: e.clientX }; r.setPointerCapture(e.pointerId); } });
    r.addEventListener('pointermove', (e) => { if (e.pointerId === this.drag.id && this.stage) { this.stage.turn += (e.clientX - this.drag.x) * 0.011; this.drag.x = e.clientX; } });
    const drop = () => { this.drag.id = -1; };
    r.addEventListener('pointerup', drop); r.addEventListener('pointercancel', drop);
    r.addEventListener('wheel', (e) => { if (this.stage) this.stage.zoom = THREE.MathUtils.clamp(this.stage.zoom - e.deltaY * 0.0012, 0, 1); }, { passive: true });
  }

  /** ¿El lienzo es ahora de esta pantalla? (si no, se dibuja la isla) */
  get staged() { return this.open && this.view !== null && this.root.classList.contains('on'); }

  /** ¿Está puesta la cortina mientras se monta la escena? (no hace falta dibujar nada debajo) */
  get covered() { return this.open && !this.root.classList.contains('on'); }

  /** Monta la escena con el primer personaje. Se llama ya en la pantalla de carga de la primera visita para que esté lista al terminar. */
  prepare(): Promise<void> {
    return this.loading ??= (async () => {
      this.pickCurrent();
      const stage = new Stage(PLACE, this.q.shadows ? Math.min(2048, this.q.shadowMap) : 0);
      stage.layout = LAYOUT;
      this.stage = stage;
      this.frame();
      await stage.show(PRESETS.map((p) => p.cfg), this.sel);
      this.view = this.gfx.createView(stage.scene, stage.camera, this.q);
      this.size = '';
    })().catch((e) => { this.stage = null; console.warn('selector: sin escena 3D', e); });
  }

  /** `closable`: en la primera visita no hay botón de cerrar (hay que elegir). */
  toggle(open = !this.open, closable = true) {
    if (open === this.open) return;
    this.open = open;
    this.root.hidden = !open;
    this.root.classList.remove('on', 'out');
    document.body.classList.toggle('cs-open', open);
    if (!open) return;
    this.close.hidden = !closable;
    this.justOpened = true; // la pulsación que abre la pantalla (Enter en el menú) no debe elegir
    setTimeout(() => { this.justOpened = false; }, 0);
    const ready = this.loading !== null;
    this.pickCurrent();
    this.paint();
    this.go.focus({ preventScroll: true });
    void this.prepare().then(() => {
      if (!this.open) return;
      if (this.stage) { if (ready) void this.stage.show(PRESETS.map((p) => p.cfg), this.sel); this.stage.replay(); this.stage.zoom = 0; }
      this.root.classList.add('on');
      this.thumbs ??= this.drawThumbs().catch((e) => console.warn('selector: sin miniaturas', e));
    });
  }

  /** Dibuja la escena en el lienzo del juego (en vez de la isla). */
  render(dt: number) {
    if (!this.stage || !this.view) return;
    this.frame();
    this.stage.update(dt);
    if (this.stage.key && this.q.shadows) this.gfx.requestShadow(this.stage.key);
    dry(() => this.view!.render());
  }

  /** Encuadre: en horizontal el personaje queda a la derecha del texto; en vertical, entre el nombre y los botones. */
  private frame() {
    const w = innerWidth, h = innerHeight, foot = this.foot.offsetHeight, size = `${w}x${h}x${foot}x${this.view !== null}`;
    if (size === this.size || !this.stage) return;
    this.size = size;
    if (w > h * 1.05) this.stage.frame(w, h, 0.175, -0.01, 0.94);
    else { const low = (foot || h * 0.28) / h, top = 0.15; this.stage.frame(w, h, 0, (top - low) / 2, 1.06 - low - top); }
    this.view?.setSize(w, h);
  }

  private pickCurrent() {
    const cfg = this.current();
    const same = (p: AvatarConfig) => cfg?.hero || p.hero ? cfg?.hero?.age === p.hero?.age : JSON.stringify(cfg?.parts) === JSON.stringify(p.parts);
    const i = cfg ? PRESETS.findIndex((p) => same(p.cfg)) : -1;
    if (i >= 0) this.sel = i;
  }

  private step(dir: number) { this.select((this.sel + dir + PRESETS.length) % PRESETS.length, dir); }

  private select(i: number, dir = i >= this.sel ? 1 : -1) {
    if (i === this.sel || this.leaving) return;
    this.sel = i;
    this.paint();
    void this.stage?.show(PRESETS.map((p) => p.cfg), i, dir).catch((e) => console.warn('selector:', e));
  }

  private paint() {
    const p = PRESETS[this.sel];
    this.name.textContent = p.name;
    this.desc.textContent = p.desc;
    for (const e of [this.name, this.desc]) { e.classList.remove('in'); void e.offsetWidth; e.classList.add('in'); }
    this.items.forEach((b, k) => { b.classList.toggle('sel', k === this.sel); b.setAttribute('aria-pressed', String(k === this.sel)); });
    const b = this.items[this.sel], s = this.strip;
    s.scrollTo({ left: b.offsetLeft - (s.clientWidth - b.offsetWidth) / 2, behavior: 'smooth' });
  }

  /** Cierra con fundido. `cfg` null: se abre el editor en vez de entrar en la isla. */
  private async leave(cfg: AvatarConfig | null) {
    if (this.leaving) return;
    this.leaving = true;
    this.root.classList.add('out');
    try {
      const mine = cfg && structuredClone(cfg);
      if (mine) saveConfig(mine);
      await Promise.all([wait(380), mine ? this.onPick(mine) : undefined]);
    } catch (e) { console.warn('selector:', e); }
    this.leaving = false;
    this.toggle(false);
    if (cfg) this.onEnter(); else this.onCustom();
  }

  private key(e: KeyboardEvent) {
    if (!this.open || this.justOpened || this.leaving) return;
    const k = e.key, on = document.activeElement;
    if (k === 'ArrowRight' || k === 'ArrowDown') this.step(1);
    else if (k === 'ArrowLeft' || k === 'ArrowUp') this.step(-1);
    else if (k === 'Enter' || k === ' ') {
      if (e.repeat) return;
      // con Tab se puede llegar a cualquier botón; si no hay ninguno enfocado, entra en la isla
      if (on instanceof HTMLButtonElement && this.root.contains(on)) on.click(); else this.go.click();
    } else if (k === 'Escape' && !this.close.hidden) { this.toggle(false); return; }
    else return;
    e.preventDefault();
  }

  /** Dibuja las caras con un único avatar de muestra que va cambiando de ropa. */
  private async drawThumbs() {
    const avatar = await Avatar.create();
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xfff4e0, 0x7fb5c0, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(2, 4, 5);
    scene.add(sun, avatar.root);
    avatar.root.rotation.y = -0.35; // de tres cuartos
    const cam = new THREE.PerspectiveCamera(20, 1, 0.1, 20);
    for (let i = 0; i < PRESETS.length; i++) {
      await avatar.apply(PRESETS[i].cfg);
      avatar.update(1 / 60, { speed: 0, swimming: false, t: 0 }); // pose de reposo
      const y = avatar.height * (avatar.height < 1.4 ? 0.8 : 0.86);
      cam.position.set(0, y, 1.9);
      cam.lookAt(0, y, 0);
      const img = new ImageData(TS, TS);
      img.data.set(await dry(() => this.gfx.snapshot(scene, cam, TS, TS)));
      const cv = this.items[i].querySelector('canvas') as HTMLCanvasElement;
      cv.getContext('2d')?.putImageData(img, 0, 0);
      cv.classList.add('on');
      await wait(0); // deja respirar al bucle del juego entre miniatura y miniatura
    }
  }
}
