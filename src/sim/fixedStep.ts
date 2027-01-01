/**
 * Bucle de paso fijo con acumulador: las reglas avanzan siempre en trozos de `1/hz` s, pase lo que pase con los fps,
 * y el dibujo interpola entre los dos últimos estados con la fracción que devuelve `advance`.
 */
export class FixedStep {
  readonly dt: number;
  private acc = 0;
  /** pasos dados en total (sirve de reloj de simulación) */
  steps = 0;

  /** `maxSteps`: tope de pasos por fotograma; si el equipo no llega, el tiempo sobrante se tira en vez de acumular retraso */
  private maxSteps: number;
  constructor(hz = 60, maxSteps = 8) { this.dt = 1 / hz; this.maxSteps = maxSteps; }

  /** Tiempo de simulación en segundos. */
  get time() { return this.steps * this.dt; }

  /** Suma `frameDt` segundos, llama a `step` las veces que toque y devuelve cuánto se ha avanzado hacia el siguiente paso (0–1). */
  advance(frameDt: number, step: (dt: number, time: number) => void): number {
    this.acc += Math.max(0, frameDt);
    let n = 0;
    // el 1e-9 evita perder un paso por redondeo (144 fotogramas de 1/144 s suman 0,99999… s)
    while (this.acc >= this.dt - 1e-9 && n < this.maxSteps) {
      this.acc -= this.dt;
      this.steps++;
      step(this.dt, this.time);
      n++;
    }
    if (n === this.maxSteps && this.acc >= this.dt - 1e-9) this.acc = 0;
    return Math.max(0, this.acc / this.dt);
  }

  reset() { this.acc = 0; }
}
