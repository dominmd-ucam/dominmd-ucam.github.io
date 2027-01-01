import * as THREE from 'three';
import { t } from '../i18n';

/* Símbolos y colores que comparten los puzles de la isla (tótems, losas y piedras rúnicas). */

export type Glyph = 0 | 1 | 2 | 3; // sol, luna, ola, hoja
export const GLYPH_NAME = () => [t('sol', 'sun'), t('luna', 'moon'), t('ola', 'wave'), t('hoja', 'leaf')];
export const COLORS = ['#2fd3c4', '#ff7a59', '#ffc857', '#a77bff']; // turquesa, coral, oro, violeta
export const COLOR_NAME = () => [t('turquesa', 'teal'), t('coral', 'coral'), t('dorado', 'gold'), t('violeta', 'violet')];

/** Dibuja un símbolo con trazo grueso centrado en (cx, cy). */
export function glyph(g: CanvasRenderingContext2D, k: Glyph, cx: number, cy: number, s: number, color: string) {
  g.save(); g.translate(cx, cy); g.strokeStyle = color; g.fillStyle = color; g.lineWidth = s * 0.12; g.lineCap = 'round'; g.lineJoin = 'round';
  g.beginPath();
  if (k === 0) { // sol
    g.arc(0, 0, s * 0.22, 0, Math.PI * 2); g.fill(); g.beginPath();
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; g.moveTo(Math.cos(a) * s * 0.33, Math.sin(a) * s * 0.33); g.lineTo(Math.cos(a) * s * 0.46, Math.sin(a) * s * 0.46); }
    g.stroke();
  } else if (k === 1) { // luna
    g.arc(0, 0, s * 0.4, 0.35 * Math.PI, 1.65 * Math.PI, false);
    g.arc(s * 0.16, -s * 0.02, s * 0.3, 1.5 * Math.PI, 0.5 * Math.PI, true);
    g.closePath(); g.fill();
  } else if (k === 2) { // ola: dos ondas
    for (const y of [-0.13, 0.17]) {
      g.moveTo(-s * 0.42, y * s);
      for (let i = 1; i <= 16; i++) { const x = -0.42 + (i / 16) * 0.84; g.lineTo(x * s, (y + Math.sin(i / 16 * Math.PI * 2) * 0.1) * s); }
    }
    g.stroke();
  } else { // hoja
    g.moveTo(0, -s * 0.44); g.quadraticCurveTo(s * 0.38, 0, 0, s * 0.4); g.quadraticCurveTo(-s * 0.38, 0, 0, -s * 0.44); g.fill();
    g.strokeStyle = 'rgba(40,30,20,.55)'; g.lineWidth = s * 0.05; g.beginPath(); g.moveTo(0, -s * 0.3); g.lineTo(0, s * 0.46); g.stroke();
  }
  g.restore();
}

export function canvasTex(c: HTMLCanvasElement) { const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 4; return tx; }
