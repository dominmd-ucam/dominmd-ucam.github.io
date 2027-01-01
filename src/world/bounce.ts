import * as THREE from 'three';
import { CAVE, ISLAND_R, heightAt } from './terrain';
import { CAVE_GRID as G, type Canopy } from './bounceGrid';

/**
 * Luz rebotada (sondas): cuánta luz del cielo llega a cada sitio y con qué color. La sombra directa del sol ya la da el mapa de sombra;
 * esto corrige el relleno (cielo y entorno), que antes era el mismo al aire libre, bajo los árboles y dentro de la cueva.
 *  - Cueva: volumen de sondas horneado con trazado de caminos (scripts/bake-cave.mjs). Dos capas, cada una con su color y su dirección:
 *    la luz del día que entra por la boca, que multiplica al cielo y por eso se apaga sola con la tormenta, y la de setas y cristales.
 *  - Bosque: mapa de la isla vista desde arriba con el cielo que tapan las copas y hacia dónde queda el hueco, calculado al plantar.
 * Lo leen todos los materiales estándar (ShaderChunk), así que personaje, invitados, suelo y hierba se oscurecen igual.
 */
const CANOPY_N = 256, CANOPY_HALF = ISLAND_R + 11, GROUND = 24;

/**
 * three clona las texturas de los uniformes de cada material, y los clones no verían los datos que llegan después. Sin la marca
 * `isTexture` las copia por referencia: una sola textura para todos.
 */
function shared<T extends THREE.Texture>(t: T): T {
  Object.defineProperty(t, 'isTexture', { value: false });
  t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}
const canopyData = new Uint8Array(CANOPY_N * CANOPY_N * 4);
for (let i = 0; i < canopyData.length; i += 4) { canopyData[i] = 255; canopyData[i + 1] = canopyData[i + 2] = 128; }
const canopyTex = shared(new THREE.DataTexture(canopyData, CANOPY_N, CANOPY_N));
const caveData = new Uint8Array(G.s * G.v * G.y * 4 * 4); // en negro hasta que llega el horneado
const caveTex = shared(new THREE.Data3DTexture(caveData, G.s, G.v, G.y * 4));
/** 0 hasta que se carga el horneado de la cueva */
const ready = new Float32Array(1);

/** Debe llamarse después de `installToon` e `installWet` y antes de compilar el primer material. */
export function installBounce() {
  const u = THREE.ShaderLib.physical.uniforms as Record<string, THREE.IUniform>;
  u.uCanopy = { value: canopyTex }; u.uCaveGI = { value: caveTex }; u.uCaveOn = { value: ready };
  const f = (v: number) => v.toFixed(5), C = THREE.ShaderChunk;
  C.lights_physical_pars_fragment = /* glsl */ `
uniform sampler2D uCanopy;
uniform sampler3D uCaveGI;
uniform float uCaveOn[1];
vec4 caveProbe(vec3 q, float layer) { q.z = (layer + clamp(q.z, ${f(0.5 / G.y)}, ${f(1 - 0.5 / G.y)})) * 0.25; return texture(uCaveGI, q); }
` + C.lights_physical_pars_fragment;
  C.lights_fragment_maps += /* glsl */ `
#if defined( RE_IndirectDiffuse )
{
  mat3 giInv = transpose(mat3(viewMatrix));
  vec3 giP = giInv * -vViewPosition + cameraPosition, giN = giInv * geometryNormal;
  vec3 giSky = vec3(1.0), giGlow = vec3(0.0);
  // copas de los árboles: se nota a ras de suelo y se pierde al subir hacia ellas
  vec4 giC = texture2D(uCanopy, giP.xz / ${f(CANOPY_HALF * 2)} + 0.5);
  float giOpen = max(giC.r * (1.0 + dot(giN.xz, giC.gb * 2.0 - 1.0)), 0.0);
  giOpen = mix(giOpen, 1.0, smoothstep(1.5, 6.0, giP.y - giC.a * ${f(GROUND)}));
  giSky = mix(vec3(0.20, 0.27, 0.19), vec3(1.0), min(giOpen, 1.0));   // lo que falta de cielo lo pone, verde y flojo, la luz que atraviesa las hojas
  // cueva
  vec2 giO = giP.xz - vec2(${f(CAVE.x)}, ${f(CAVE.z)});
  float giS = dot(giO, vec2(${f(CAVE.dx)}, ${f(CAVE.dz)})), giV = dot(giO, vec2(${f(-CAVE.dz)}, ${f(CAVE.dx)}));
  vec3 giQ = vec3((giS - ${f(G.s0)}) / ${f(G.s1 - G.s0)}, giV / ${f(G.v1 * 2)} + 0.5, (giP.y - ${f(CAVE.f0)} - 0.05 * max(giS, 0.0)) / ${f(G.y1)});
  if (uCaveOn[0] > 0.0 && giQ.x > 0.0 && giQ.x < 1.0 && abs(giQ.y - 0.5) < 0.5 && giQ.z > -0.15 && giQ.z < 1.1) {
    vec3 day = caveProbe(giQ, 0.0).rgb, dayD = caveProbe(giQ, 1.0).rgb * 4.0 - 2.0, glow = caveProbe(giQ, 2.0).rgb, glowD = caveProbe(giQ, 3.0).rgb * 4.0 - 2.0;
    float giIn = smoothstep(${f(CAVE.s0 - 0.7)}, ${f(CAVE.s0 + 0.9)}, giS) * (1.0 - smoothstep(1.0, 1.1, giQ.z));
    day = day * day * ${f(G.dayMax)} * max(1.0 + dot(dayD, giN), 0.0);
    giSky = mix(giSky, max(day, vec3(0.2)), giIn);
    giGlow = glow * glow * ${f(G.glowMax * 3)} * max(1.0 + dot(glowD, giN), 0.0) * giIn;
  }
  irradiance = irradiance * giSky + giGlow;
  iblIrradiance *= giSky;
  #if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
    radiance *= dot(giSky, vec3(0.2126, 0.7152, 0.0722));
  #endif
}
#endif
`;
}

/** Trae el horneado de la cueva. Si falla, la cueva se queda como al aire libre. */
export async function loadCaveLight(url: string) {
  const r = await fetch(url);
  const b = new Uint8Array(await r.arrayBuffer());
  if (!r.ok || b.length * 4 !== caveData.length * 3) throw new Error('horneado de la cueva con otro tamaño: npm run light:bake');
  for (let i = 0, o = 0; o < caveData.length; o += 4) { caveData[o] = b[i++]; caveData[o + 1] = b[i++]; caveData[o + 2] = b[i++]; }
  caveTex.needsUpdate = true;
  ready[0] = 1;
}

/**
 * Cielo tapado por las copas en cada punto de la isla. Cada copa es una esfera: tapa un disco de cielo de seno r/d, que pesa según lo
 * alto que esté (coseno), y deja pasar parte de la luz entre las hojas.
 */
export function bakeCanopy(crowns: Canopy[]) {
  const cell = (CANOPY_HALF * 2) / CANOPY_N, open = new Float32Array(CANOPY_N * CANOPY_N).fill(1), bx = new Float32Array(open.length), bz = new Float32Array(open.length);
  const ground = new Float32Array(open.length);
  for (let j = 0; j < CANOPY_N; j++) for (let i = 0; i < CANOPY_N; i++) ground[j * CANOPY_N + i] = heightAt((i + 0.5) * cell - CANOPY_HALF, (j + 0.5) * cell - CANOPY_HALF);
  for (const c of crowns) {
    const reach = c.r * 2.6, lo = (v: number) => Math.max(0, Math.floor((v - reach + CANOPY_HALF) / cell)), hi = (v: number) => Math.min(CANOPY_N - 1, Math.ceil((v + reach + CANOPY_HALF) / cell));
    for (let j = lo(c.z), j1 = hi(c.z); j <= j1; j++) for (let i = lo(c.x), i1 = hi(c.x); i <= i1; i++) {
      const o = j * CANOPY_N + i, dx = c.x - ((i + 0.5) * cell - CANOPY_HALF), dz = c.z - ((j + 0.5) * cell - CANOPY_HALF), dy = Math.max(0.5, c.y - ground[o] - 1);
      const d = Math.hypot(dx, dy, dz), sin = Math.min(1, c.r / d), occ = 0.8 * sin * sin * (dy / d);
      open[o] *= 1 - occ;
      bx[o] -= (dx / d) * occ; bz[o] -= (dz / d) * occ; // el hueco queda al otro lado
    }
  }
  const b = (v: number) => Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255);
  for (let o = 0; o < open.length; o++) {
    canopyData[o * 4] = b(open[o]); canopyData[o * 4 + 1] = b(bx[o] * 0.5 + 0.5); canopyData[o * 4 + 2] = b(bz[o] * 0.5 + 0.5); canopyData[o * 4 + 3] = b(ground[o] / GROUND);
  }
  canopyTex.needsUpdate = true;
}
