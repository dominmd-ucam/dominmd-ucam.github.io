/** Mando de consola (Gamepad API, disposición estándar de Xbox y PlayStation): lee el estado y separa lo mantenido de las pulsaciones. */

/** Índices de la disposición «standard». */
export const BTN = { a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, lt: 6, rt: 7, back: 8, start: 9, l3: 10, up: 12, down: 13, left: 14, right: 15 } as const;

const STICK_DEAD = 0.15;

export interface PadState {
  /** stick izquierdo (x derecha, y adelante) y derecho (x derecha, y abajo), ya con zona muerta */
  move: { x: number; y: number };
  look: { x: number; y: number };
  sprint: boolean;
  /** botones recién pulsados desde la lectura anterior */
  pressed: number[];
}

function axis(x: number, y: number): { x: number; y: number } {
  const len = Math.hypot(x, y);
  if (len < STICK_DEAD) return { x: 0, y: 0 };
  const k = (Math.min(1, len) - STICK_DEAD) / (1 - STICK_DEAD) / len;
  return { x: x * k, y: y * k };
}

export class Pad {
  /** botones que estaban pulsados; null = hay que anotar el estado sin contar pulsaciones */
  private held: boolean[] | null = null;

  /** Al perder el foco: lo que siga apretado al volver no cuenta como pulsación nueva. */
  reset() { this.held = null; }

  /** null si no hay ningún mando. */
  read(): PadState | null {
    const pads = navigator.getGamepads?.() ?? [];
    const pad = [...pads].find((p) => p?.connected && p.mapping === 'standard');
    if (!pad) { this.held = null; return null; }
    const down = pad.buttons.map((b) => b.pressed);
    const before = this.held ?? down;
    this.held = down;
    const move = axis(pad.axes[0] ?? 0, pad.axes[1] ?? 0);
    return {
      move: { x: move.x, y: -move.y },
      look: axis(pad.axes[2] ?? 0, pad.axes[3] ?? 0),
      sprint: !!(down[BTN.rt] || down[BTN.rb] || down[BTN.l3]),
      pressed: down.flatMap((d, i) => (d && !before[i] ? [i] : [])),
    };
  }
}
