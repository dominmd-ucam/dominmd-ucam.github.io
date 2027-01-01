import * as THREE from 'three';
import { tagTsl } from '../gfx/tag';
import { Delaunay } from 'd3-delaunay';
import { HEIGHT_RANGE, WORLD_SIZE, buildHeightTexture, heightAt } from './terrain';
import { HASH_GLSL, RIPPLE_GLSL } from '../storm/glsl';

const vert = /* glsl */ `
uniform float uTime;
uniform float uSwell;
uniform sampler2D uHeight;
uniform float uWorld;
uniform vec2 uRange;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vCrest;

void wave(vec2 p, vec2 dir, float amp, float k, float speed, inout float h, inout vec2 g) {
  vec2 d = normalize(dir);
  float ph = dot(d, p) * k + uTime * speed;
  h += amp * sin(ph);
  g += amp * k * cos(ph) * d;
}

void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  float h = 0.0; vec2 g = vec2(0.0);
  wave(w.xz, vec2(1.0, 0.3), 0.16, 0.35, 1.1, h, g);
  wave(w.xz, vec2(-0.6, 1.0), 0.09, 0.62, 1.5, h, g);
  wave(w.xz, vec2(0.2, -1.0), 0.04, 1.3, 2.1, h, g);
  // las olas se atenúan con la distancia a la cámara: la malla lejana es gruesa y así no parpadea al moverse
  float fadeW = 1.0 - smoothstep(60.0, 240.0, length(w.xz - cameraPosition.xz));
  // mar de tormenta: olas de Gerstner (GPU Gems, cap. 1). El vértice también se mueve hacia la cresta, que queda afilada en vez de
  // redonda. Q·k·A suma menos de 1 para que no se doblen; solo en agua honda (si no, inundarían la playa) y con longitudes de al menos 4 triángulos
  vCrest = 0.0;
  if (uSwell > 0.0) {
    float bed = texture2D(uHeight, w.xz / uWorld + 0.5).r * (uRange.y - uRange.x) + uRange.x;
    float s = uSwell * smoothstep(0.4, 3.0, -bed) * fadeW;
    vec2 q0 = w.xz; float sharp = 0.0;
    #define STORM_WAVE(D, A, K, S) { float ph = dot(D, q0) * K + uTime * S; h += A * s * sin(ph); g += A * s * K * cos(ph) * D; w.xz += 0.75 / 3.0 / K * s * cos(ph) * D; sharp += sin(ph) / 3.0; }
    STORM_WAVE(vec2(0.9285, 0.3714), 0.34, 0.27, 1.63)
    STORM_WAVE(vec2(0.5547, 0.8321), 0.24, 0.41, 2.01)
    STORM_WAVE(vec2(0.9806, -0.1961), 0.15, 0.66, 2.54)
    vCrest = s * sharp;
  }
  w.y += h * fadeW;
  vWorld = w.xyz;
  vNormal = normalize(vec3(-g.x * fadeW, 1.0, -g.y * fadeW));
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const frag = /* glsl */ `
uniform float uTime;
uniform sampler2D uHeight;
uniform float uWorld;
uniform vec2 uRange;
uniform vec3 uShallow;
uniform vec3 uDeep;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform float uLight;
uniform float uOuter;
uniform vec4 uRipple[6]; // x, z, instante de inicio, intensidad
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uRain;
uniform sampler2D uRefl;
uniform mat4 uReflM;
uniform float uReflK; // 0 = sin reflejo plano (se usa el color del cielo)
varying vec3 vWorld;
varying vec3 vNormal;
varying float vCrest;
${HASH_GLSL}
${RIPPLE_GLSL}

void main() {
  float dist0 = length(cameraPosition.xz - vWorld.xz);
  if (uOuter > 0.5 && dist0 < 430.0) discard;
  vec2 uv = vWorld.xz / uWorld + 0.5;
  float hs = texture2D(uHeight, uv).r * (uRange.y - uRange.x) + uRange.x;
  if (hs > 0.3) discard;
  float depth = -hs;

  vec3 fn = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
  if (fn.y < 0.0) fn = -fn;
  vec3 N = normalize(mix(vNormal, fn, 0.55));
  // impactos de la lluvia en el mar: las mismas ondas que en los charcos
  if (uRain > 0.0 && dist0 < 45.0) { vec2 rr = rainRipples(vWorld.xz, uTime, uRain) * (1.0 - smoothstep(18.0, 45.0, dist0)); N = normalize(N + vec3(rr.x, 0.0, rr.y) * 0.35); }
  vec3 V = normalize(cameraPosition - vWorld);
  // estilo BotW: el color va por bandas de profundidad (con el borde ondulado) en vez de un degradado continuo
  float dq = smoothstep(0.0, 4.5, depth + sin(vWorld.x * 0.9 + uTime * 0.4) * sin(vWorld.z * 0.8 - uTime * 0.3) * 0.35);
  vec3 col = mix(uShallow, uDeep, mix(floor(dq * 3.0 + 0.5) / 3.0, dq, 0.25));

  col *= uLight;
  vec3 R = reflect(-V, N);
  vec3 skyRef = mix(uHorizon, uZenith, pow(clamp(R.y, 0.0, 1.0), 0.45));
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  if (uReflK > 0.0) {
    // se lee en pantalla y se desplaza con la pendiente de la ola, más cerca de la cámara que lejos
    vec4 rp = uReflM * vec4(vWorld.x, 0.0, vWorld.z, 1.0);
    vec2 ruv = rp.xy / rp.w + N.xz * vec2(0.35, 0.5) / (1.0 + dist0 * 0.06);
    vec2 e = smoothstep(vec2(0.0), vec2(0.04), ruv) * smoothstep(vec2(1.0), vec2(0.96), ruv);
    vec3 rc = texture2D(uRefl, clamp(ruv, 0.0, 1.0)).rgb;
    skyRef = mix(skyRef, rc * 0.5, uReflK * e.x * e.y);
    fres = max(fres, 0.6 * uReflK);
  }
  col = mix(col, skyRef, 0.12 + fres * 0.6);
  float sunR = max(dot(reflect(-uSunDir, N), V), 0.0);
  col += uSunColor * smoothstep(0.3, 0.45, pow(sunR, 60.0)) * 0.7; // brillo del sol recortado, como pintado
  // destellos: puntos que se encienden y apagan sobre el agua profunda, más hacia el sol
  float glint = step(0.9, sin(vWorld.x * 3.1 + uTime * 1.7 + sin(vWorld.z * 2.3)) * sin(vWorld.z * 3.7 - uTime * 1.3 + sin(vWorld.x * 1.9)));
  col += uSunColor * glint * (0.25 + pow(sunR, 4.0)) * smoothstep(1.0, 3.0, depth) * (1.0 - smoothstep(40.0, 120.0, dist0));

  float n = sin(vWorld.x * 1.7 + uTime * 1.2) * sin(vWorld.z * 1.9 - uTime);
  float edge = 1.0 - smoothstep(0.0, 0.5 + 0.14 * n + 0.12 * sin(uTime * 1.3 + depth * 6.0), depth);
  float bands = smoothstep(0.55, 0.7, sin(depth * 18.0 - uTime * 1.6) * 0.5 + 0.5) * (1.0 - smoothstep(0.4, 1.4, depth)) * 0.35;
  float foam = clamp(edge + bands, 0.0, 1.0);
  // Olas capilares: anillos que se expanden y se apagan desde donde algo toca el agua
  for (int i = 0; i < 6; i++) {
    float age = uTime - uRipple[i].z;
    if (age > 0.0 && age < 2.6) {
      float d = distance(vWorld.xz, uRipple[i].xy);
      float r = age * 1.7;
      float w = 0.11 + age * 0.07;
      float ring = exp(-pow((d - r) / w, 2.0)) + 0.45 * exp(-pow((d - r * 0.62) / (w * 1.3), 2.0));
      foam = max(foam, ring * (1.0 - age / 2.6) * uRipple[i].w);
    }
  }
  foam = max(foam, smoothstep(0.52, 0.8, vCrest + n * 0.1) * 0.8); // borreguitos en las crestas de tormenta
  foam = smoothstep(0.4, 0.55, foam); // espuma de borde nítido
  col = mix(col, vec3(0.2 + 0.8 * uLight), foam * 0.9);

  float alpha = max(mix(0.72, 0.97, smoothstep(0.0, 2.2, depth)), foam);
  float dist = length(cameraPosition - vWorld);
  col = mix(col, uHorizon, smoothstep(250.0, 1800.0, dist));
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const WAVES: [number, number, number, number, number][] = [[1, 0.3, 0.16, 0.35, 1.1], [-0.6, 1, 0.09, 0.62, 1.5], [0.2, -1, 0.04, 1.3, 2.1]];
/** Misma altura de ola que calcula el shader: sirve para barcas, nado y criaturas. */
export function waveHeight(x: number, z: number, t: number): number {
  let h = 0;
  for (let i = 0; i < WAVES.length; i++) { const w = WAVES[i], l = Math.hypot(w[0], w[1]); h += w[2] * Math.sin(((w[0] * x + w[1] * z) / l) * w[3] + t * w[4]); }
  if (swell > 0) {
    const s = swell * THREE.MathUtils.smoothstep(-heightAt(x, z), 0.4, 3);
    if (s > 0) for (const [dx, dz, a, k, v] of STORM_WAVES) h += a * s * Math.sin((dx * x + dz * z) * k + t * v);
  }
  return h;
}
/** Oleaje de tormenta (las mismas olas que STORM_WAVE en el vertex shader, sin su desplazamiento lateral). */
const STORM_WAVES: [number, number, number, number, number][] = [[0.9285, 0.3714, 0.34, 0.27, 1.63], [0.5547, 0.8321, 0.24, 0.41, 2.01], [0.9806, -0.1961, 0.15, 0.66, 2.54]];
let swell = 0, rainOnSea = 0;
/** Fuerza del oleaje y de la lluvia sobre el mar (0–1); los pone src/storm. */
export function setSwell(s: number, rain: number) { swell = s; rainOnSea = rain; }

export interface WaterEnv { sunDir: THREE.Vector3; sunColor: THREE.Color; zenith: THREE.Color; horizon: THREE.Color; light: number }

export interface Water {
  mesh: THREE.Mesh;
  /** Nueva onda en (x, z) en el instante t; `amp` 0–1. Se guardan las 6 más recientes. */
  ripple(x: number, z: number, t: number, amp?: number): void;
  update(t: number, center: THREE.Vector3, env: WaterEnv): void;
  /** Uniformes de la malla interior y del anillo exterior (para ajustarlos en vivo con ?tune). */
  uniformSets: Record<string, THREE.IUniform>[];
}

/**
 * Malla del agua: anillos de puntos con separación creciente (2,3 m junto al jugador → 28 m en el horizonte), triangulados con Delaunay.
 * Mismo principio que el terreno: los triángulos van donde se ven. Pasa de ~115.000 triángulos de rejilla a unos 6.000.
 */
function radialWaterGeometry(): THREE.BufferGeometry {
  let seed = 31337;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pts: [number, number][] = [[0, 0]];
  const maxR = 450;
  for (let rho = 2.3; rho <= maxR + 20; ) {
    const step = THREE.MathUtils.lerp(2.3, 28, THREE.MathUtils.smoothstep(rho, 52, 420));
    const n = Math.max(6, Math.round((2 * Math.PI * rho) / step));
    const off = rnd() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const a = off + (i / n) * Math.PI * 2 + (rnd() - 0.5) * (Math.PI * 2 / n) * 0.55;
      const r = rho + (rnd() - 0.5) * step * 0.55;
      pts.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    rho += step;
  }
  const tri = Delaunay.from(pts).triangles;
  const pos = new Float32Array(pts.length * 3);
  pts.forEach(([x, z], i) => { pos[i * 3] = x; pos[i * 3 + 2] = z; });
  const index = new Uint32Array(tri.length);
  for (let i = 0; i < tri.length; i += 3) {
    const a = tri[i], b = tri[i + 1], c = tri[i + 2];
    const cross = (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
    if (cross > 0) { index[i] = a; index[i + 1] = c; index[i + 2] = b; } else { index[i] = a; index[i + 1] = b; index[i + 2] = c; }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  return g;
}

export function buildWater(sunDir: THREE.Vector3): Water {
  const geo = radialWaterGeometry();
  const uniforms = {
    uTime: { value: 0 },
    uHeight: { value: buildHeightTexture() },
    uWorld: { value: WORLD_SIZE },
    uRange: { value: new THREE.Vector2(HEIGHT_RANGE[0], HEIGHT_RANGE[1]) },
    uShallow: { value: new THREE.Color('#5be6d6') },
    uDeep: { value: new THREE.Color('#1aa5cc') },
    uZenith: { value: new THREE.Color('#6fb7ee') },
    uHorizon: { value: new THREE.Color('#cfe6f3') },
    uLight: { value: 1 },
    uSwell: { value: 0 },
    uRain: { value: 0 },
    uOuter: { value: 0 },
    uRipple: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, -99, 0)) },
    uSunDir: { value: sunDir.clone() },
    uSunColor: { value: new THREE.Color('#fff2cf') },
    uRefl: { value: null as THREE.Texture | null },
    uReflM: { value: new THREE.Matrix4() },
    uReflK: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: vert, fragmentShader: frag, transparent: true, depthWrite: false });
  tagTsl(mat, 'water', uniforms);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  // anillo exterior grueso hasta el horizonte (mismo shader, sin descartar la zona cercana)
  const outerGeo = new THREE.PlaneGeometry(6000, 6000, 80, 80);
  outerGeo.rotateX(-Math.PI / 2);
  const outerMat = mat.clone();
  outerMat.uniforms.uOuter.value = 1;
  tagTsl(outerMat, 'water', outerMat.uniforms); // clone() no copia la etiqueta
  const outer = new THREE.Mesh(outerGeo, outerMat);
  outer.position.y = -0.06;
  outer.frustumCulled = false;
  mesh.add(outer);
  const all = [uniforms, outerMat.uniforms];
  let ripN = 0;
  return {
    mesh,
    uniformSets: all,
    ripple(x, z, t, amp = 1) {
      for (const u of all) (u.uRipple.value as THREE.Vector4[])[ripN % 6].set(x, z, t, amp);
      ripN++;
    },
    update(t, center, env) {
      for (const u of all) {
        u.uTime.value = t; u.uSwell.value = swell; u.uRain.value = rainOnSea;
        u.uSunDir.value.copy(env.sunDir);
        u.uSunColor.value.copy(env.sunColor);
        u.uZenith.value.copy(env.zenith);
        u.uHorizon.value.copy(env.horizon);
        u.uLight.value = env.light;
      }
      // el plano sigue al jugador (en pasos de 3 m) para mantener la densidad de olas cerca de la cámara
      mesh.position.x = Math.round(center.x / 3) * 3;
      mesh.position.z = Math.round(center.z / 3) * 3;
    },
  };
}
