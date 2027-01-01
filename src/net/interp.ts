/**
 * Búfer de instantáneas para jugadores remotos (visitantes fantasma y compañeros del modo QR).
 * En vez de perseguir la última posición recibida (que tironea cuando los mensajes llegan a saltos), se dibuja a cada
 * jugador un poco en el pasado (`delay`) y se interpola entre las dos instantáneas que rodean ese momento.
 * Si se acaban las instantáneas se extrapola muy poco (como mucho `maxExtra`) y luego se queda quieto.
 *
 * Los tiempos son milisegundos. `push` recibe la hora del que envía; el desfase con nuestro reloj se estima solo
 * (se queda con el menor visto, que es el de menos retraso de red, y se deja derivar despacio).
 */
export interface InterpOpts {
  /** retraso con el que se dibuja (ms): unas dos veces el intervalo de envío */
  delay: number;
  /** índices de los valores que son ángulos (se interpolan por el camino corto) */
  angles?: number[];
  /** índices que no se interpolan (banderas): valen lo de la instantánea anterior al momento a dibujar */
  steps?: number[];
  /** si entre dos instantáneas pasa más que esto (el otro estuvo quieto y no mandó nada), se parte de la última copiada justo antes */
  gap?: number;
  /** extrapolación máxima (ms) cuando no llegan instantáneas nuevas */
  maxExtra?: number;
}

interface Snap { t: number; v: number[] }

export class Interp {
  private snaps: Snap[] = [];
  private offset = NaN;
  private angles: Set<number>;
  private steps: Set<number>;
  constructor(private o: InterpOpts) { this.angles = new Set(o.angles ?? []); this.steps = new Set(o.steps ?? []); }

  get empty() { return this.snaps.length === 0; }
  /** última instantánea recibida (o null) */
  get latest(): readonly number[] | null { return this.snaps.at(-1)?.v ?? null; }

  push(sendT: number, v: number[], now: number) {
    const off = now - sendT;
    if (Number.isNaN(this.offset) || off < this.offset) this.offset = off;
    else this.offset += (off - this.offset) * 0.01; // deriva lenta por si los relojes se separan
    const last = this.snaps.at(-1);
    if (last && sendT <= last.t) return; // repetida o desordenada
    const gap = this.o.gap ?? Infinity;
    if (last && sendT - last.t > gap) this.snaps.push({ t: sendT - Math.min(gap, this.o.delay), v: last.v.slice() });
    this.snaps.push({ t: sendT, v });
    if (this.snaps.length > 40) this.snaps.splice(0, this.snaps.length - 40);
  }

  /** Escribe en `out` el estado en el momento a dibujar. Devuelve false si aún no hay nada. */
  sample(now: number, out: number[]): boolean {
    const s = this.snaps;
    if (!s.length) return false;
    const rt = now - this.offset - this.o.delay;
    // se descartan las que ya quedaron atrás (se guarda una anterior al momento a dibujar)
    while (s.length > 2 && s[1].t <= rt) s.shift();
    const a = s[0], b = s[1];
    if (!b || rt <= a.t) { this.copy(a.v, out); return true; }
    if (rt <= b.t) { this.mix(a, b, (rt - a.t) / (b.t - a.t), out); return true; }
    // pasado de la última: un poco de extrapolación y luego quieto
    const extra = Math.min(rt - b.t, this.o.maxExtra ?? 100);
    this.mix(a, b, 1 + extra / Math.max(1, b.t - a.t), out);
    return true;
  }

  clear() { this.snaps.length = 0; this.offset = NaN; }

  private copy(v: number[], out: number[]) { for (let i = 0; i < v.length; i++) out[i] = v[i]; }
  private mix(a: Snap, b: Snap, k: number, out: number[]) {
    for (let i = 0; i < b.v.length; i++) {
      if (this.steps.has(i)) { out[i] = k < 1 ? a.v[i] : b.v[i]; continue; }
      let d = b.v[i] - a.v[i];
      if (this.angles.has(i)) d = Math.atan2(Math.sin(d), Math.cos(d));
      out[i] = a.v[i] + d * k;
    }
  }
}
