/**
 * Ruta del paseo guiado: por los caminos de la isla, parando en cada sitio que enseña algo del portafolio.
 * Solo la usa el piloto al GRABAR el paseo (scripts/grabar-paseo.mjs); si la ruta cambia, hay que volver a grabarlo.
 */
import { polar, PLOTS, CAVE, HILL, DOCK, dockStart } from '../world/terrain';
import type { Leg } from '../sim/autopilot';

/** punto a lo largo del muelle, a `u` metros de su arranque */
const dock = (u: number): [number, number] => [Math.cos(DOCK.a) * (dockStart() + u), Math.sin(DOCK.a) * (dockStart() + u)];
const pt = ([x, z]: [number, number], run = true): Leg => ({ x, z, run });
/**
 * Puntos de la vuelta a la isla (f 0,62) de `a` a `b`, por los mismos vértices que el camino de terrain.ts (cada 0,16 rad desde -π):
 * con cuerdas más largas el piloto recortaría las curvas y pasaría junto a árboles que solo existen en algunos niveles de gráficos.
 */
function ring(a: number, b: number): Leg[] {
  const out: Leg[] = [], dir = Math.sign(b - a), step = 0.16;
  let k = dir > 0 ? Math.floor((a + Math.PI) / step) + 1 : Math.ceil((a + Math.PI) / step) - 1;
  for (let v = -Math.PI + k * step; dir > 0 ? v < b - 0.02 : v > b + 0.02; k += dir, v = -Math.PI + k * step) out.push(pt(polar(v, 0.62)));
  out.push(pt(polar(b, 0.62)));
  return out;
}
/** parada delante de una parcela, del lado por el que llega su sendero, mirando a los atriles */
function plot(id: string): Leg[] {
  const p = PLOTS.find((q) => q.id === id)!;
  const a = Math.atan2(p.z, p.x), [rx, rz] = polar(a, 0.62);
  const d = Math.hypot(rx - p.x, rz - p.z), k = (p.r + 1.7) / d;
  const stop: Leg = { x: p.x + (rx - p.x) * k, z: p.z + (rz - p.z) * k, stop: { id, hold: 7, look: [p.x, p.z], pitch: 0.42, dist: 9.5 } };
  return [pt([rx, rz]), stop, pt([rx, rz], false)];
}
const caveOut = (s: number): [number, number] => [CAVE.x + CAVE.dx * s, CAVE.z + CAVE.dz * s];

export function tourRoute(): Leg[] {
  return [
    // salida: el punto de inicio, junto a Misu
    { x: 6.2, z: 12.6, stop: { id: 'hola', hold: 6, look: [7.6, 10.4], pitch: 0.28, dist: 7 } },
    pt([8, 9], false), pt([4, 4], false),
    { x: 1.6, z: 1.4, stop: { id: 'plaza', hold: 5, look: [-1.2, -0.8], pitch: 0.3, dist: 8 } },
    // al faro y vuelta a la plaza
    pt([-5, -4]),
    { x: -6.4, z: -5.6, stop: { id: 'faro', hold: 5, look: HILL, pitch: 0.12, dist: 10 } },
    pt([0, 0]),
    // prado del norte y muelle
    pt(polar(-0.85, 0.35)), pt(polar(-0.85, 0.62)), pt(polar(-0.9, 0.82)), pt(dock(1.2), false),
    { x: dock(DOCK.len - 2)[0], z: dock(DOCK.len - 2)[1], stop: { id: 'muelle', hold: 4, look: dock(DOCK.len + 30), pitch: 0.2, dist: 8 } },
    pt(dock(1), false), pt(polar(-0.9, 0.82)), pt(polar(-0.85, 0.62)),
    // las parcelas de proyectos, dando la vuelta a la isla hacia el oeste
    ...ring(-0.85, -1.35), ...plot('parcela-4'),
    ...ring(-1.35, -1.6), ...plot('parcela-2'),
    ...ring(-1.6, 2.95 - Math.PI * 2), ...plot('parcela-3'),
    // la cueva del bosque retorcido
    ...ring(2.95, 2.42), pt(polar(2.42, 0.8)), pt(polar(2.3, 0.92), false),
    { x: caveOut(-3)[0], z: caveOut(-3)[1], stop: { id: 'cueva', hold: 5, look: caveOut(4), pitch: 0.2, dist: 7.5 } },
    pt(polar(2.3, 0.92), false), pt(polar(2.42, 0.8)), pt(polar(2.42, 0.62)),
    ...ring(2.42, 1.05), ...plot('parcela-1'),
    // de vuelta al centro por el claro del bosque
    ...ring(1.05, 0.72), pt(polar(0.72, 0.35)), pt([4, 4], false), pt([8, 9], false),
    { x: 6.2, z: 12.6, stop: { id: 'fin', hold: 6, look: [7.6, 10.4], pitch: 0.3, dist: 8 } },
  ];
}
