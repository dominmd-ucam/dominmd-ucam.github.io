/**
 * Fases de coger, llevar y dejar un objeto, sin three.js ni DOM: solo tiempos y números (se prueba en Node, test-unit/).
 * Avanza con el paso fijo del jugador, así que dura lo mismo a 30, 60 o 144 fps. La vista interpola entre los dos últimos pasos.
 *
 *   free → walk → reach → lift → carry → (walk) → lower → release → free
 *                                   └→ give → free   (el objeto se va solo de las manos: la llave al cofre)
 *
 * Las manos no tocan el objeto hasta el final de `reach` y no lo sueltan hasta que está apoyado (`release`):
 * mientras se levanta, se lleva y se baja, `weight` es siempre 1.
 */
export type CarryPhase = 'free' | 'walk' | 'reach' | 'lift' | 'carry' | 'lower' | 'release' | 'give';

const TIME: Partial<Record<CarryPhase, number>> = { reach: 0.38, lift: 0.5, lower: 0.5, release: 0.3, give: 0.35 };
/** si en este tiempo no se llega al sitio (algo estorba), se deja de intentar */
const WALK_MAX = 1.6;

interface View { weight: number; up: number; bend: number }
const smooth = (k: number) => k * k * (3 - 2 * k);

export class CarrySim {
  phase: CarryPhase = 'free';
  /** segundos en la fase actual */
  private time = 0;
  private next: 'reach' | 'lower' = 'reach';
  private prev: View = { weight: 0, up: 0, bend: 0 };
  private cur: View = { weight: 0, up: 0, bend: 0 };

  /** fase nueva recién empezada (la vista mueve el objeto o lo suelta) */
  onPhase: ((p: CarryPhase) => void) | null = null;

  /** lleva el objeto en las manos y puede andar */
  get carrying() { return this.phase === 'carry'; }
  /** a medias de coger o dejar: el jugador no controla el movimiento */
  get busy() { return this.phase !== 'free' && this.phase !== 'carry'; }
  /** tiene el objeto cogido o a punto: nada de correr, saltar ni agacharse */
  get loaded() { return this.phase !== 'free'; }

  private enter(p: CarryPhase) { this.phase = p; this.time = 0; this.onPhase?.(p); }

  pick(): boolean { if (this.phase !== 'free') return false; this.next = 'reach'; this.enter('walk'); return true; }
  drop(): boolean { if (this.phase !== 'carry') return false; this.next = 'lower'; this.enter('walk'); return true; }
  give(): boolean { if (this.phase !== 'carry') return false; this.enter('give'); return true; }
  /** Suelta sin más (se cae al agua, el jugador se va). */
  cancel() { if (this.phase !== 'free') { this.enter('free'); this.cur = this.view(); this.prev = { ...this.cur }; } }

  /** `arrived`: ya está colocado delante del objeto o del sitio donde lo va a dejar. */
  step(dt: number, arrived: boolean) {
    this.prev = this.cur;
    this.time += dt;
    if (this.phase === 'walk') {
      if (arrived) this.enter(this.next);
      else if (this.time > WALK_MAX) this.enter(this.next === 'reach' ? 'free' : 'carry');
    } else if (this.time >= (TIME[this.phase] ?? Infinity)) {
      this.enter(this.phase === 'reach' ? 'lift' : this.phase === 'lift' ? 'carry' : this.phase === 'lower' ? 'release' : 'free');
    }
    this.cur = this.view();
  }

  private view(): View {
    const k = smooth(Math.min(1, this.time / (TIME[this.phase] ?? 1)));
    switch (this.phase) {
      case 'reach': return { weight: k, up: 0, bend: Math.min(1, smooth(Math.min(1, this.time / (TIME.reach! * 0.8)))) };
      case 'lift': return { weight: 1, up: k, bend: 1 - k };
      case 'carry': return { weight: 1, up: 1, bend: 0 };
      case 'lower': return { weight: 1, up: 1 - k, bend: k };
      case 'release': return { weight: 1 - k, up: 0, bend: 1 - k };
      case 'give': return { weight: 1 - k, up: 1, bend: 0 };
      case 'walk': return this.next === 'lower' ? { weight: 1, up: 1, bend: 0 } : { weight: 0, up: 0, bend: 0 };
      default: return { weight: 0, up: 0, bend: 0 };
    }
  }

  /** Apoyo de las manos, altura (0 en el suelo, 1 en brazos) y cuánto se agacha, entre el paso anterior y el último. */
  sample(alpha: number): View {
    const a = this.prev, b = this.cur, m = (x: number, y: number) => x + (y - x) * alpha;
    return { weight: m(a.weight, b.weight), up: m(a.up, b.up), bend: m(a.bend, b.bend) };
  }
}

/** Qué piedra hay en cada losa (-1 = ninguna). Resuelto cuando cada losa tiene la suya. */
export const slabsSolved = (on: readonly number[]) => on.every((stone, slab) => stone === slab);
