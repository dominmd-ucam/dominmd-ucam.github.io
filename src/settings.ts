export type Resolution = 'auto' | 'high' | 'medium' | 'low';
/** Motor gráfico del modo 3D. WebGPU es experimental: si el navegador no lo admite se usa WebGL. */
export type Backend = 'webgl' | 'webgpu';
/** Nivel de gráficos del modo 3D (densidad de vegetación, sombras, efectos, distancia de dibujo). Se aplica al recargar. */
export type Graphics = 'auto' | 'low' | 'med' | 'high' | 'ultra';

export interface Settings {
  sound: boolean;
  /** 0–8 */
  volume: number;
  shadows: boolean;
  effects: boolean;
  /** ver a otros visitantes conectados */
  ghosts: boolean;
  resolution: Resolution;
  /** 0 cerca, 1 media, 2 lejos */
  camera: number;
  /** se aplica al recargar la página */
  backend: Backend;
  /** se aplica al recargar la página */
  graphics: Graphics;
  /** contador de fps y tiempos por fotograma (también con F3 o ?debug) */
  fps: boolean;
  /** índice en LOOK_SENS: velocidad de giro de la cámara con el dedo o el ratón */
  lookSens: number;
  /** invertir el eje vertical de la cámara */
  invertY: boolean;
  /** tormenta: de vez en cuando, siempre o nunca */
  storm: StormMode;
  /** relámpagos con parpadeo y sacudidas de cámara (apagado de serie con «reducir movimiento») */
  flashes: boolean;
}

export type StormMode = 'auto' | 'always' | 'never';
export const STORM_MODES: StormMode[] = ['auto', 'always', 'never'];
export const LOOK_SENS = [0.5, 0.75, 1, 1.5, 2];
export const CAMERA_DIST = [5.5, 8.5, 13];
export const BACKENDS: Backend[] = ['webgl', 'webgpu'];
export const RESOLUTIONS: Resolution[] = ['auto', 'high', 'medium', 'low'];
export const RESOLUTION_LABEL: Record<Resolution, string> = { auto: 'AUTO', high: 'ALTA', medium: 'MEDIA', low: 'BAJA' };

const KEY = 'portfolio-settings-v1';
const defaults: Settings = { sound: true, volume: 6, shadows: true, effects: true, ghosts: true, resolution: 'auto', camera: 1, backend: 'webgl', graphics: 'auto', fps: false, lookSens: 2, invertY: false, storm: 'auto', flashes: !matchMedia('(prefers-reduced-motion: reduce)').matches };

type Listener = (s: Settings, key: keyof Settings) => void;

class Store {
  value: Settings = { ...defaults };
  private listeners: Listener[] = [];

  constructor() {
    try { Object.assign(this.value, JSON.parse(localStorage.getItem(KEY) ?? '{}')); } catch { /* sin almacenamiento */ }
  }

  set<K extends keyof Settings>(key: K, v: Settings[K]) {
    this.value[key] = v;
    try { localStorage.setItem(KEY, JSON.stringify(this.value)); } catch { /* ignorar */ }
    for (const l of this.listeners) l(this.value, key);
  }

  onChange(l: Listener) { this.listeners.push(l); }
}

export const settings = new Store();
