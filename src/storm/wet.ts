import * as THREE from 'three';
import { CAVE, WORLD_SIZE, heightAt, pathCover } from '../world/terrain';
import { HASH_GLSL, RIPPLE_GLSL } from './glsl';

/**
 * Estado del agua sobre el mundo, compartido por TODOS los materiales PBR. Son Float32Array a propósito: three clona los uniformes de
 * cada material, pero a un array tipado lo copia por referencia, así que se escribe una vez y lo ven todos sin recorrer la escena.
 */
export const wetA = new Float32Array(4); // humedad (oscurece), película de agua (brilla), nivel de los charcos, lluvia
export const wetB = new Float32Array(4); // tiempo, charcos dibujados por el postprocesado (1) o aquí (0), luz ambiente del cielo, sin uso
export const wetFlash = new Float32Array(4); // dirección hacia el rayo e intensidad

/**
 * Superficies mojadas según su porosidad (Lagarde, "Water drop 3b"): el material poroso (rugoso) absorbe agua y se oscurece; el liso casi
 * no cambia de color; en los dos, la película de agua sube el brillo. Se aplica a la vez a terreno, rocas, árboles, casas, hierba y personajes.
 * Además suma la luz del relámpago, con dirección, sin añadir otra luz a la escena (obligaría a recompilar todos los shaders).
 * Debe llamarse después de `installToon` y antes de compilar el primer material.
 */
export function installWet() {
  const u = THREE.ShaderLib.physical.uniforms as Record<string, THREE.IUniform>;
  u.uWetA = { value: wetA }; u.uWetB = { value: wetB }; u.uWetFlash = { value: wetFlash };
  const C = THREE.ShaderChunk;
  C.lights_physical_pars_fragment = /* glsl */ `
uniform vec4 uWetA, uWetB, uWetFlash;
float stormPuddle = 0.0;
${HASH_GLSL}
#ifdef STORM_PUDDLES
uniform sampler2D uPuddles;
${RIPPLE_GLSL}
#endif
` + C.lights_physical_pars_fragment;
  C.lights_physical_fragment = /* glsl */ `
if (uWetA.x + uWetA.y + uWetA.z > 0.001) {
  vec3 stW = transpose(mat3(viewMatrix)) * -vViewPosition + cameraPosition;
  vec3 stN = transpose(mat3(viewMatrix)) * normal;
  // dentro de la cueva no llueve
  vec2 stO = stW.xz - vec2(${CAVE.x.toFixed(3)}, ${CAVE.z.toFixed(3)});
  float stS = dot(stO, vec2(${CAVE.dx.toFixed(5)}, ${CAVE.dz.toFixed(5)})), stV = dot(stO, vec2(${(-CAVE.dz).toFixed(5)}, ${CAVE.dx.toFixed(5)}));
  float stDry = smoothstep(${(CAVE.notch - 0.6).toFixed(2)}, ${(CAVE.notch + 1).toFixed(2)}, stS) * step(stS, ${(CAVE.room.s + CAVE.room.r + 1).toFixed(2)}) * step(abs(stV), ${(CAVE.room.r + 1).toFixed(2)}) * step(stW.y, ${(CAVE.f0 + CAVE.h + 0.6).toFixed(2)});
  // lo que mira hacia abajo se moja mucho menos
  float stUp = mix(0.35, 1.0, smoothstep(-0.5, 0.35, stN.y)) * (1.0 - stDry);
  float wet = uWetA.x * stUp, film = uWetA.y * stUp;
  float porosity = clamp((roughnessFactor - 0.5) / 0.4, 0.0, 1.0) * (1.0 - metalnessFactor);
  float dark = mix(1.0, 0.58, porosity);
  diffuseColor.rgb *= mix(1.0, dark, wet);
  // el agua dentro de los poros también satura el color
  float stL = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  diffuseColor.rgb = max(mix(vec3(stL), diffuseColor.rgb, 1.0 + 0.18 * wet * porosity), 0.0);
  roughnessFactor = 1.0 - mix(1.0, 1.0 - roughnessFactor, mix(1.0, dark, film * 0.75));
  #ifdef STORM_PUDDLES
    // el mapa dice dónde se acumula agua; el ruido recorta la orilla; el nivel sube con la lluvia y baja al secarse
    float stPot = texture2D(uPuddles, stW.xz / ${WORLD_SIZE.toFixed(1)} + 0.5).r;
    float stRim = (stNoise(stW.xz * 0.55) - 0.5) * 0.55 + (stNoise(stW.xz * 2.1) - 0.5) * 0.16;
    float stFill = stPot + stRim - (1.0 - uWetA.z * 0.62);
    stormPuddle = smoothstep(0.0, 0.09, stFill) * smoothstep(0.93, 0.985, stN.y) * (1.0 - stDry) * smoothstep(0.3, 0.55, stW.y);
    // barro oscuro en la orilla: empapado pero sin lámina de agua
    diffuseColor.rgb *= 1.0 - 0.22 * smoothstep(-0.14, 0.0, stFill) * (1.0 - stormPuddle) * step(0.01, uWetA.z);
    diffuseColor.rgb *= mix(1.0, 0.72, stormPuddle);
    roughnessFactor = mix(roughnessFactor, 0.07, stormPuddle);
    vec2 stR = vec2(0.0);
    float stDist = length(vViewPosition);
    if (stDist < 32.0 && uWetA.w > 0.01) stR = rainRipples(stW.xz, uWetB.x, uWetA.w) * (1.0 - smoothstep(14.0, 32.0, stDist));
    // en el charco la normal es la del agua (plana) más las ondas; fuera queda un resto sobre la película de agua
    vec3 stNw = normalize(mix(stN, vec3(0.0, 1.0, 0.0), stormPuddle) + vec3(stR.x, 0.0, stR.y) * mix(0.12 * film, 0.3, stormPuddle));
    normal = normalize(mat3(viewMatrix) * stNw);
    // sin postprocesado no hay reflejos de verdad: cielo liso con Fresnel
    if (uWetB.y < 0.5 && stormPuddle > 0.0) {
      float stF = 0.05 + 0.95 * pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 5.0);
      totalEmissiveRadiance += vec3(0.62, 0.72, 0.85) * uWetB.z * stF * stormPuddle;
      diffuseColor.rgb *= 1.0 - stF * stormPuddle;
    }
  #endif
}
` + C.lights_physical_fragment + /* glsl */ `
if (uWetFlash.w > 0.001) {
  vec3 stFd = mat3(viewMatrix) * uWetFlash.xyz;
  float stNL = smoothstep(-0.05, 0.25, dot(normal, stFd)) * 0.85 + 0.15;
  reflectedLight.directDiffuse += vec3(0.72, 0.82, 1.0) * uWetFlash.w * stNL * BRDF_Lambert(material.diffuseColor);
}
`;
  // los charcos se marcan en el alfa (1 + charco): el postprocesado los encuentra sin otro búfer. En el lienzo el alfa se recorta a 1
  C.opaque_fragment += '\n#ifdef STORM_PUDDLES\ngl_FragColor.a += stormPuddle * uWetB.y;\n#endif\n';
}

/** Mapa de charcos de la isla: se calcula una vez, a trozos, la primera vez que se acerca una tormenta. */
export class PuddleMap {
  readonly tex: THREE.DataTexture;
  private readonly data: Uint8Array;
  private job: Generator<void, void, void> | null = null;
  ready = false;

  constructor(private readonly size = 512) {
    this.data = new Uint8Array(size * size);
    this.tex = new THREE.DataTexture(this.data, size, size, THREE.RedFormat, THREE.UnsignedByteType);
    this.tex.minFilter = this.tex.magFilter = THREE.LinearFilter;
    this.tex.unpackAlignment = 1;
    this.tex.needsUpdate = true;
  }

  /** Añade el mapa al material del terreno por encima de lo que ya le haga terrain.ts. */
  attach(mat: THREE.MeshStandardMaterial) {
    const prev = mat.onBeforeCompile, uPuddles = { value: this.tex };
    mat.defines = { ...mat.defines, STORM_PUDDLES: '' };
    mat.onBeforeCompile = (sh, r) => { prev.call(mat, sh, r); sh.uniforms.uPuddles = uPuddles; };
    mat.customProgramCacheKey = () => 'storm|' + prev.toString();
  }

  /** Trabaja como mucho `ms` milisegundos. Devuelve true cuando está listo. */
  work(ms: number): boolean {
    if (this.ready) return true;
    this.job ??= this.bake();
    const t0 = performance.now();
    while (performance.now() - t0 < ms) if (this.job.next().done) { this.tex.needsUpdate = true; this.ready = true; return true; }
    return false;
  }

  /**
   * El agua se queda en las hondonadas: se compara cada punto con la media de los de alrededor (a 2 y a 6 m). Los caminos, de tierra pisada,
   * encharcan más; en cuesta no se acumula.
   */
  private *bake(): Generator<void, void, void> {
    const n = this.size, cell = WORLD_SIZE / (n - 1), h = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) h[j * n + i] = heightAt(i * cell - WORLD_SIZE / 2, j * cell - WORLD_SIZE / 2);
      yield;
    }
    const at = (i: number, j: number) => h[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
    const ring = (i: number, j: number, r: number) => (at(i - r, j) + at(i + r, j) + at(i, j - r) + at(i, j + r)) / 4;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const c = at(i, j);
        if (c < 0.2) continue;
        const slope = Math.hypot(at(i + 1, j) - at(i - 1, j), at(i, j + 1) - at(i, j - 1)) / (2 * cell);
        const hollow = (ring(i, j, 2) - c) * 1.6 + (ring(i, j, 6) - c) * 0.5;
        const path = pathCover(i * cell - WORLD_SIZE / 2, j * cell - WORLD_SIZE / 2);
        const v = (0.34 + THREE.MathUtils.clamp(hollow, -0.25, 0.4) + 0.3 * path) * (1 - THREE.MathUtils.smoothstep(slope, 0.07, 0.26));
        this.data[j * n + i] = Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255);
      }
      yield;
    }
  }

  /** Cuánto encharca (x, z), 0–1 (para las salpicaduras de las pisadas). */
  at(x: number, z: number): number {
    const i = Math.round((x / WORLD_SIZE + 0.5) * (this.size - 1)), j = Math.round((z / WORLD_SIZE + 0.5) * (this.size - 1));
    return i < 0 || j < 0 || i >= this.size || j >= this.size ? 0 : this.data[j * this.size + i] / 255;
  }
}
