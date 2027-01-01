// Presupuesto de tamaño del build: falla si lo que baja quien visita la web crece más de la cuenta. Se lanza tras `npm run build`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const KB = 1024;
const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => join(f.parentPath, f.name).replaceAll('\\', '/'));

const gz = (list) => list.reduce((n, f) => n + gzipSync(readFileSync(f)).length, 0);
const raw = (list) => list.reduce((n, f) => n + statSync(f).size, 0);
const js = files.filter((f) => f.endsWith('.js'));

/** [qué se mide, bytes, límite en KB]. Los límites dejan en torno a un 15 % de margen sobre lo que había al ponerlos. */
const budgets = [
  ['código del juego (game-*.js, gzip)', gz(js.filter((f) => /\/game-[^/]*\.js$/.test(f))), 145],
  ['three.js (three-*.js, gzip, sin WebGPU)', gz(js.filter((f) => /\/three-(?!webgpu)[^/]*\.js$/.test(f))), 210],
  ['todo el JavaScript (gzip)', gz(js), 1100], // incluye la oclusión ambiental (n8ao, 106 KB), que solo se descarga en escritorio
  ['modelos 3D (.glb)', raw(files.filter((f) => f.endsWith('.glb'))), 9800],
  ['web completa (dist/)', raw(files), 14600],
];

let failed = false;
for (const [name, bytes, limit] of budgets) {
  const over = !bytes || bytes > limit * KB;
  failed ||= over;
  console.log(`${over ? '✗' : '✓'} ${name}: ${Math.round(bytes / KB)} KB (límite ${limit} KB)`);
}
if (failed) {
  console.error('Presupuesto de tamaño superado (o falta un archivo). Si el aumento es a propósito, sube el límite en scripts/size-budget.mjs.');
  process.exit(1);
}
