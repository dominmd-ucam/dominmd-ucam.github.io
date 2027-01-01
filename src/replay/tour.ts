/**
 * Paseo guiado: una repetición grabada de antemano (public/replays/paseo.json, ver scripts/grabar-paseo.mjs) que lleva al
 * personaje por la isla y va poniendo rótulos sobre lo que se ve. La persona recupera el mando en cuanto toca cualquier
 * control, justo donde esté el personaje: la partida sigue desde ahí.
 */
import { t } from '../i18n';
import type { Recording } from '../sim/replay';
import type { Driver } from './driver';
import type { Replayer } from '../sim/replay';
import { PLOT_THEMES, type Project } from '../interactables';

interface Caption { title: string; body: string }

/** «Título: subtítulo» y «Título (nota)» → «Título», para que la lista de proyectos quepa en el rótulo */
const short = (s: string) => s.split(/[:(]/)[0].trim();

function captions(projects: readonly Project[]): Record<string, Caption> {
  const open = t('Acércate a un atril y pulsa E (o toca el botón) para abrir su ficha y probar la demo.', 'Walk up to a stand and press E (or tap the button) to open its card and try the demo.');
  const plot = (id: string): Caption => ({
    title: PLOT_THEMES[id]?.name ?? id,
    body: `${projects.filter((p) => p.plot === id).map((p) => short(p.title)).join(' · ')}. ${open}`,
  });
  return {
    hola: { title: t('Bienvenida a la isla', 'Welcome to the island'), body: t('Esta isla es el portafolio de Domin: cada rincón enseña algo suyo. Te la enseño en unos minutos; toca cualquier control para jugar por tu cuenta.', 'This island is Domin\'s portfolio: every corner shows something of his. I\'ll show you around in a few minutes; touch any control to play on your own.') },
    plaza: { title: t('La plaza', 'The square'), body: t('Claudito, el robot, pasea por aquí. De la plaza salen los caminos de piedra a toda la isla.', 'Claudito the robot strolls around here. Stone paths lead from the square to the whole island.') },
    faro: { title: t('El faro', 'The lighthouse'), body: t('Desde la colina se ve toda la isla. En el menú, Misiones tiene siete retos: desde subir aquí hasta abrir el cofre de la playa.', 'From the hill you can see the whole island. Quests in the menu has seven challenges, from climbing up here to opening the beach chest.') },
    muelle: { title: t('El muelle', 'The dock'), body: t('Se puede nadar hasta el islote. Con un QR, otra persona se une desde su móvil: como mando o con su propia pantalla.', 'You can swim to the islet. With a QR code, someone else can join from their phone, as a controller or on their own screen.') },
    'parcela-1': plot('parcela-1'), 'parcela-2': plot('parcela-2'), 'parcela-3': plot('parcela-3'), 'parcela-4': plot('parcela-4'),
    cueva: { title: t('La cueva', 'The cave'), body: t('Al fondo hay una tablilla con la pista de los tótems. Resuelve los puzles de las dos mesetas y se abre el cofre de la playa.', 'At the back there is a tablet with the clue for the totems. Solve the puzzles on both plateaus and the beach chest opens.') },
    fin: { title: t('Ahora te toca', 'Your turn'), body: t('Ya conoces la isla. Visita los atriles, habla con Misu o busca el tesoro. El paseo está en el menú si quieres repetirlo.', 'Now you know the island. Visit the stands, talk to Misu or look for the treasure. The tour is in the menu if you want to see it again.') },
  };
}

export class Tour {
  private driver: Driver;
  private caps: Record<string, Caption>;
  private el: HTMLElement;
  private titleEl: HTMLElement; private bodyEl: HTMLElement; private kickEl: HTMLElement; private bar: HTMLElement;
  private rec: Recording | null = null;
  private run: Replayer | null = null;
  private stops = 0; private stop = 0;
  onStart: () => void = () => {};
  onEnd: () => void = () => {};
  /** en cada parada de parcela: que brillen las balizas */
  onPlot: () => void = () => {};

  constructor(driver: Driver, projects: readonly Project[]) {
    this.driver = driver;
    this.caps = captions(projects);
    this.el = document.createElement('div');
    this.el.id = 'tour'; this.el.hidden = true;
    this.el.innerHTML = `<div class="tour-card" role="status" aria-live="polite"><span class="tour-kick"></span><b class="tour-title"></b><p class="tour-body"></p>
      <div class="tour-foot"><div class="tour-bar" aria-hidden="true"><i></i></div><button type="button" class="tour-exit">${t('Jugar yo', 'Let me play')}</button></div></div>`;
    document.getElementById('game')?.appendChild(this.el);
    const q = <T extends HTMLElement>(s: string) => this.el.querySelector(s) as T;
    this.titleEl = q('.tour-title'); this.bodyEl = q('.tour-body'); this.kickEl = q('.tour-kick'); this.bar = q('.tour-bar i');
    q('.tour-exit').addEventListener('click', () => this.stopTour());
  }

  get active() { return !!this.run && this.driver.replay === this.run; }

  /** Descarga el paseo (solo la primera vez) y lo empieza. `correct` = false en el banco: se mide el desvío en vez de corregirlo. */
  async start(correct = true): Promise<Replayer> {
    this.rec ??= await (await fetch(`${import.meta.env.BASE_URL}replays/paseo.json`)).json() as Recording;
    this.stops = this.rec.marks.filter(([, id]) => id !== '-').length;
    this.stop = 0;
    this.onStart(); // antes de empezar: suelta lo que lleve en brazos
    this.run = this.driver.play(this.rec, correct);
    this.driver.onMark = (id) => this.mark(id);
    this.driver.onEnd = () => this.finish();
    this.el.hidden = false;
    this.el.classList.remove('quiet');
    document.body.classList.add('touring');
    return this.run;
  }

  /** Cada fotograma: la barra de avance; si otro ha parado la repetición (la persona tocó un control), se recoge el rótulo. */
  update() {
    if (!this.run) return;
    if (this.driver.replay !== this.run) { this.finish(); return; }
    this.bar.style.transform = `scaleX(${this.run.progress.toFixed(4)})`;
  }

  stopTour() {
    if (this.active) this.driver.stop();
    this.finish();
  }

  private mark(id: string) {
    if (id === '-') { this.el.classList.add('quiet'); return; } // entre paradas el rótulo se encoge
    const c = this.caps[id];
    if (!c) return;
    this.stop++;
    this.kickEl.textContent = `${t('Paseo guiado', 'Guided tour')} · ${this.stop}/${this.stops}`;
    this.titleEl.textContent = c.title; this.bodyEl.textContent = c.body;
    this.el.classList.remove('quiet');
    // reinicia la animación de entrada
    this.el.classList.remove('in'); void this.el.offsetWidth; this.el.classList.add('in');
    if (id.startsWith('parcela')) this.onPlot();
  }

  private finish() {
    if (!this.run) return;
    this.run = null;
    this.driver.onMark = null; this.driver.onEnd = null;
    this.el.hidden = true;
    document.body.classList.remove('touring');
    this.onEnd();
  }
}
