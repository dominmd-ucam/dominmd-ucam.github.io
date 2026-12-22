import { tr } from '../i18n';
import { CATEGORIES, defaultConfig, randomConfig, randomHero, saveConfig, type AvatarConfig } from './config';
import { HERO_BUILD, HERO_BODY_FIELDS, HERO_FIELDS, HERO_REST, cleanHeroBody, heroColor, type Age } from './hero';
import { BODY_DEFAULT, BODY_FIELDS, BODY_PRESETS, cleanBody, type BodyShape } from './body';
import type { Avatar } from './avatar';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** pestañas de personaje y de medidas (las demás son categorías de piezas o zonas de color del aventurero) */
const WHO = 'Who', BODY = 'Body';

/** Panel lateral para personalizar el avatar. El mundo sigue visible y la cámara se pone delante del personaje. */
export class AvatarUI {
  open = false;
  onToggle: (open: boolean) => void = () => {};
  private panel = document.getElementById('avatarPanel') as HTMLElement;
  private cfg: AvatarConfig;
  private current = WHO;
  private tabs = el('div', 'av-tabs');
  private grid = el('div', 'av-grid');
  private swatches = el('div', 'av-swatches');
  private sliders = el('div', 'av-body');
  private frame = 0;
  private status = el('span', 'av-status');
  private busy = 0;

  constructor(private avatar: Avatar) {
    this.cfg = avatar.getConfig();
    const head = el('div', 'av-head');
    head.append(el('h3', '', 'Tu avatar'), this.status);
    const close = el('button', 'av-close', '✕');
    close.setAttribute('aria-label', 'Cerrar');
    close.addEventListener('click', () => this.toggle(false));
    head.append(close);

    const foot = el('div', 'av-foot');
    const rnd = el('button', '', '🎲 Aleatorio');
    rnd.addEventListener('click', () => void this.set(this.cfg.hero ? { ...this.cfg, hero: { ...randomHero(this.cfg.hero.age), body: this.cfg.hero.body } } : randomConfig()));
    const rst = el('button', '', 'Restablecer');
    rst.addEventListener('click', () => void this.set(this.cfg.hero ? { ...this.cfg, hero: { age: this.cfg.hero.age, colors: {} } } : defaultConfig()));
    foot.append(rnd, rst);

    const credit = el('p', 'av-credit');
    credit.innerHTML = `${tr('Sistema y modelos del avatar:')} <a href="https://github.com/wass08/r3f-ultimate-character-configurator" target="_blank" rel="noopener">Wawa Sensei</a>`;
    this.panel.append(head, this.tabs, this.grid, this.swatches, this.sliders, foot, credit);
    this.renderTabs();
    this.renderGrid();
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.open) this.toggle(false); });
  }

  toggle(open = !this.open) {
    this.open = open;
    if (open) { this.cfg = this.avatar.getConfig(); this.current = WHO; this.renderTabs(); this.renderGrid(); } // puede haber cambiado en el selector de personaje
    this.panel.hidden = !open;
    this.onToggle(open);
  }

  private async set(cfg: AvatarConfig) {
    this.cfg = cfg;
    saveConfig(cfg);
    this.renderGrid();
    this.busy++;
    this.status.textContent = 'cargando…';
    await this.avatar.apply(cfg);
    if (--this.busy === 0) this.status.textContent = '';
  }

  private renderTabs() {
    this.tabs.replaceChildren(...[{ name: WHO, label: 'Personaje' }, { name: BODY, label: 'Cuerpo' }, ...(this.cfg.hero ? HERO_FIELDS.map((f) => ({ name: f.key as string, label: f.label })) : CATEGORIES)].map((c) => {
      const b = el('button', c.name === this.current ? 'on' : '', c.label);
      b.addEventListener('click', () => { this.current = c.name; this.renderTabs(); this.renderGrid(); });
      return b;
    }));
  }

  /** Medidas nuevas: el cuerpo cambia mientras se arrastra (como mucho una vez por fotograma) y se guarda al soltar. */
  private reshape(b: BodyShape, save: boolean) {
    this.cfg = this.cfg.hero ? { ...this.cfg, hero: { ...this.cfg.hero, body: b } } : { ...this.cfg, body: b };
    if (save) saveConfig(this.cfg);
    this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.avatar.reshape(this.shape); });
  }
  /** Medidas que se están editando: las del avatar por piezas o, relativas a las suyas, las del aventurero. */
  private get shape(): BodyShape { return this.cfg.hero ? cleanHeroBody(this.cfg.hero.body) : cleanBody(this.cfg.body); }

  private renderBody() {
    const body = this.shape, hero = this.cfg.hero, fields = hero ? HERO_BODY_FIELDS : BODY_FIELDS, own = hero ? HERO_BUILD[hero.age].tall : 1;
    this.grid.replaceChildren(...BODY_PRESETS.map((p) => {
      const to = !hero ? p.body : p.body === BODY_DEFAULT ? HERO_REST : cleanHeroBody({ ...p.body, height: p.body.height / BODY_DEFAULT.height });
      const b = el('button', BODY_FIELDS.every((f) => Math.abs(to[f.key] - body[f.key]) < 0.001) ? 'on' : '', p.name);
      b.addEventListener('click', () => { this.reshape({ ...to }, true); this.renderBody(); });
      return b;
    }));
    this.sliders.replaceChildren(...fields.map((f) => {
      const row = el('label', 'av-slider'), out = el('output'), input = el('input');
      const show = (v: number) => { out.textContent = f.key === 'height' ? `${(v * own).toFixed(2)} m` : `${Math.round(v * 100)} %`; };
      input.type = 'range'; input.min = String(f.min); input.max = String(f.max); input.step = String(f.step); input.value = String(body[f.key]);
      show(body[f.key]);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        show(v);
        this.reshape({ ...this.shape, [f.key]: v }, false);
        this.grid.querySelector('.on')?.classList.remove('on');
      });
      input.addEventListener('change', () => saveConfig(this.cfg));
      // las flechas mueven el control, no al personaje
      input.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
      row.append(el('span', '', f.label), input, out);
      return row;
    }));
  }

  /** Uno de los aventureros o el avatar por piezas; al cambiar no se pierde lo que se hubiera hecho en el otro. */
  private renderWho() {
    const hero = this.cfg.hero, options: [string, Age | null][] = [['Chico trotamundos', 'adult'], ['Chica trotamundos', 'girl'], ['Peque trotamundos', 'child'], ['Por piezas', null]];
    this.grid.replaceChildren(...options.map(([label, age]) => {
      const b = el('button', (hero?.age ?? null) === age ? 'on' : '', label);
      b.addEventListener('click', () => {
        if (hero) this.last = hero;
        void this.set({ ...this.cfg, hero: age && { ...this.last, age } });
        this.renderTabs();
      });
      return b;
    }));
  }
  private last: Omit<NonNullable<AvatarConfig['hero']>, 'age'> = { colors: {} };

  private renderGrid() {
    this.grid.hidden = false;
    if (this.current === WHO) { this.sliders.hidden = this.swatches.hidden = true; this.renderWho(); return; }
    const zone = this.cfg.hero && HERO_FIELDS.find((f) => f.key === this.current);
    if (zone) {
      const hero = this.cfg.hero!, now = heroColor(hero, zone.key);
      this.sliders.hidden = this.grid.hidden = true;
      this.swatches.hidden = false;
      this.swatches.replaceChildren(...zone.colors.map((hex) => this.swatch(hex, now === hex, () => void this.set({ ...this.cfg, hero: { ...hero, colors: { ...hero.colors, [zone.key]: hex } } }))));
      return;
    }
    const isBody = this.current === BODY;
    this.sliders.hidden = !isBody;
    if (isBody) { this.swatches.hidden = true; this.renderBody(); return; }
    const c = CATEGORIES.find((x) => x.name === this.current)!;
    const items: HTMLElement[] = [];
    if (c.removable) {
      const none = el('button', this.cfg.parts[c.name] == null ? 'on' : '', 'Ninguno');
      none.addEventListener('click', () => void this.set({ ...this.cfg, parts: { ...this.cfg.parts, [c.name]: null } }));
      items.push(none);
    }
    c.files.forEach((_, i) => {
      const b = el('button', this.cfg.parts[c.name] === i ? 'on' : '', String(i + 1));
      b.addEventListener('click', () => void this.set({ ...this.cfg, parts: { ...this.cfg.parts, [c.name]: i } }));
      items.push(b);
    });
    this.grid.replaceChildren(...items);

    this.swatches.replaceChildren(...(c.colors ?? []).map((hex) => this.swatch(hex, this.cfg.colors[c.name] === hex, () => void this.set({ ...this.cfg, colors: { ...this.cfg.colors, [c.name]: hex } }))));
    this.swatches.hidden = !c.colors;
  }

  private swatch(hex: string, on: boolean, pick: () => void) {
    const s = el('button', on ? 'sw on' : 'sw');
    s.style.background = hex;
    s.setAttribute('aria-label', hex);
    s.addEventListener('click', pick);
    return s;
  }
}
