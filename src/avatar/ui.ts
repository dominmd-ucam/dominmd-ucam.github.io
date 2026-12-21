import { CATEGORIES, defaultConfig, randomConfig, saveConfig, type AvatarConfig } from './config';
import { BODY_FIELDS, BODY_PRESETS, cleanBody, type BodyShape } from './body';
import type { Avatar } from './avatar';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

/** pestaña de medidas (las demás son categorías de piezas) */
const BODY = 'Body';

/** Panel lateral para personalizar el avatar. El mundo sigue visible y la cámara se pone delante del personaje. */
export class AvatarUI {
  open = false;
  onToggle: (open: boolean) => void = () => {};
  private panel = document.getElementById('avatarPanel') as HTMLElement;
  private cfg: AvatarConfig;
  private current = BODY;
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
    rnd.addEventListener('click', () => void this.set(randomConfig()));
    const rst = el('button', '', 'Restablecer');
    rst.addEventListener('click', () => void this.set(defaultConfig()));
    foot.append(rnd, rst);

    const credit = el('p', 'av-credit');
    credit.innerHTML = 'Sistema y modelos del avatar: <a href="https://github.com/wass08/r3f-ultimate-character-configurator" target="_blank" rel="noopener">Wawa Sensei</a>';
    this.panel.append(head, this.tabs, this.grid, this.swatches, this.sliders, foot, credit);
    this.renderTabs();
    this.renderGrid();
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.open) this.toggle(false); });
  }

  toggle(open = !this.open) {
    this.open = open;
    if (open) { this.cfg = this.avatar.getConfig(); this.renderGrid(); } // puede haber cambiado en el selector de personaje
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
    this.tabs.replaceChildren(...[{ name: BODY, label: 'Cuerpo' }, ...CATEGORIES].map((c) => {
      const b = el('button', c.name === this.current ? 'on' : '', c.label);
      b.addEventListener('click', () => { this.current = c.name; this.renderTabs(); this.renderGrid(); });
      return b;
    }));
  }

  /** Medidas nuevas: el cuerpo cambia mientras se arrastra (como mucho una vez por fotograma) y se guarda al soltar. */
  private reshape(b: BodyShape, save: boolean) {
    this.cfg = { ...this.cfg, body: b };
    if (save) saveConfig(this.cfg);
    this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.avatar.reshape(cleanBody(this.cfg.body)); });
  }

  private renderBody() {
    const body = cleanBody(this.cfg.body);
    this.grid.replaceChildren(...BODY_PRESETS.map((p) => {
      const b = el('button', BODY_FIELDS.every((f) => Math.abs(p.body[f.key] - body[f.key]) < 0.001) ? 'on' : '', p.name);
      b.addEventListener('click', () => { this.reshape({ ...p.body }, true); this.renderBody(); });
      return b;
    }));
    this.sliders.replaceChildren(...BODY_FIELDS.map((f) => {
      const row = el('label', 'av-slider'), out = el('output'), input = el('input');
      const show = (v: number) => { out.textContent = f.key === 'height' ? `${v.toFixed(2)} m` : `${Math.round(v * 100)} %`; };
      input.type = 'range'; input.min = String(f.min); input.max = String(f.max); input.step = String(f.step); input.value = String(body[f.key]);
      show(body[f.key]);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        show(v);
        this.reshape({ ...cleanBody(this.cfg.body), [f.key]: v }, false);
        this.grid.querySelector('.on')?.classList.remove('on');
      });
      input.addEventListener('change', () => saveConfig(this.cfg));
      // las flechas mueven el control, no al personaje
      input.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
      row.append(el('span', '', f.label), input, out);
      return row;
    }));
  }

  private renderGrid() {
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

    this.swatches.replaceChildren(...(c.colors ?? []).map((hex) => {
      const s = el('button', this.cfg.colors[c.name] === hex ? 'sw on' : 'sw');
      s.style.background = hex;
      s.setAttribute('aria-label', hex);
      s.addEventListener('click', () => void this.set({ ...this.cfg, colors: { ...this.cfg.colors, [c.name]: hex } }));
      return s;
    }));
    this.swatches.hidden = !c.colors;
  }
}
