import * as THREE from 'three';

/**
 * Texturas PBR de detalle (relieve y rugosidad) generadas al arrancar, sin descargas: un mosaico de 256² por material.
 * RG = pendiente (normal), B = rugosidad, A = cavidad. Se proyectan en el mundo por los tres ejes (triplanar), así que sirven para
 * piezas sin UV, y al fusionar mallas no cambia nada.
 */
const N = 256;
/** ruido de valor que se repite cada `p` celdas */
function tileNoise(x: number, y: number, p: number, seed: number) {
  const h = (i: number, j: number) => { const n = Math.sin((((i % p) + p) % p) * 127.1 + (((j % p) + p) % p) * 311.7 + seed * 74.7) * 43758.5453; return n - Math.floor(n); };
  const i = Math.floor(x), j = Math.floor(y), s = (t: number) => t * t * (3 - 2 * t), u = s(x - i), v = s(y - j);
  return (h(i, j) * (1 - u) + h(i + 1, j) * u) * (1 - v) + (h(i, j + 1) * (1 - u) + h(i + 1, j + 1) * u) * v;
}
function fbm(x: number, y: number, p: number, seed: number, oct = 4) { let a = 0.5, s = 0; for (let o = 0; o < oct; o++) { s += a * tileNoise(x, y, p, seed + o); x *= 2; y *= 2; p *= 2; a *= 0.5; } return s; }

export type Relief = 'rock' | 'wood';
function bake(kind: Relief): THREE.DataTexture {
  const H = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const u = i / N, v = j / N;
    if (kind === 'rock') {
      const w = fbm(u * 4, v * 4, 4, 9) * 1.2;
      const crack = Math.abs(fbm(u * 4 + w, v * 4 + w, 4, 3) - 0.47); // grietas: donde el ruido cruza su media
      H[j * N + i] = fbm(u * 6, v * 6, 6, 1, 5) * 0.8 - Math.max(0, 1 - crack / 0.03) * 0.28;
    } else {
      const g = fbm(u * 24, v * 2, 2 * 12, 5, 3) ; // vetas alargadas en v
      H[j * N + i] = g * 0.6 + Math.pow(Math.abs(Math.sin((u * 8 + fbm(u * 4, v * 2, 4, 7) * 1.4) * Math.PI)), 0.35) * 0.35;
    }
  }
  const d = new Uint8Array(N * N * 4), at = (i: number, j: number) => H[((j + N) % N) * N + ((i + N) % N)];
  const b = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const o = (j * N + i) * 4, h = at(i, j);
    const around = (at(i - 3, j) + at(i + 3, j) + at(i, j - 3) + at(i, j + 3)) / 4;
    d[o] = b(0.5 - (at(i + 1, j) - at(i - 1, j)) * 2.2);
    d[o + 1] = b(0.5 - (at(i, j + 1) - at(i, j - 1)) * 2.2);
    d[o + 2] = b(0.75 - h * 0.45);
    d[o + 3] = b(0.5 + (h - around) * 3);
  }
  const t = new THREE.DataTexture(d, N, N);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}
const cache = new Map<Relief, { value: THREE.Texture }>();

/** Añade el relieve a un material estándar, conservando lo que ya haga su onBeforeCompile. */
export function addRelief(m: THREE.MeshStandardMaterial, kind: Relief, strength: number, scale: number) {
  if (m.userData.relief) return;
  m.userData.relief = true;
  let tex = cache.get(kind); if (!tex) cache.set(kind, (tex = { value: bake(kind) }));
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
  const had = prev !== THREE.Material.prototype.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    if (had) prev.call(m, sh, r);
    sh.uniforms.uRelief = tex;
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', `uniform sampler2D uRelief;
vec4 reliefS;
void main() {`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  // posición y normal del mundo sin varyings nuevos: se deshace la vista
  mat3 rInv = transpose(mat3(viewMatrix));
  vec3 rP = (cameraPosition - rInv * vViewPosition) * ${scale.toFixed(3)};
  vec3 rN = normalize(rInv * cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  vec3 rW = pow(abs(rN), vec3(6.0)); rW /= rW.x + rW.y + rW.z;
  vec4 rX = texture2D(uRelief, rP.zy), rY = texture2D(uRelief, rP.xz), rZ = texture2D(uRelief, rP.xy);
  reliefS = rX * rW.x + rY * rW.y + rZ * rW.z;
  float rFade = 1.0 - smoothstep(18.0, 45.0, length(vViewPosition));
  diffuseColor.rgb *= mix(1.0, 0.72 + 0.56 * reliefS.a, ${Math.min(1, strength * 0.9).toFixed(3)} * rFade);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = clamp(mix(roughnessFactor, reliefS.b, ${Math.min(1, strength).toFixed(3)}), 0.2, 1.0);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec3 d = vec3(0.0, rX.y - 0.5, rX.x - 0.5) * rW.x + vec3(rY.x - 0.5, 0.0, rY.y - 0.5) * rW.y + vec3(rZ.x - 0.5, rZ.y - 0.5, 0.0) * rW.z;
    normal = normalize(normal + mat3(viewMatrix) * d * ${(strength * 2.4).toFixed(3)} * rFade);
  }`);
  };
  m.customProgramCacheKey = () => `${had ? key.call(m) + prev.toString() : ''}relief${kind}${strength}${scale}`;
  m.needsUpdate = true;
}

/** Qué relieve lleva un material, o ninguno: hojas, telas, pintura, metal, cristal y lo que brilla se quedan lisos. */
function reliefFor(m: THREE.MeshStandardMaterial): Relief | null {
  const d = m.defines ?? {};
  if ('TERRAIN_DETAIL' in d || 'TOON_SSS' in d || 'TOON_FLAT' in d) return null; // el suelo y las plantas llevan su propio detalle
  if (/bark|wood|trunk|log_|stump|BigTree/i.test(m.name) && !/moss/i.test(m.name)) return 'wood';
  if (/leaves|grass|moss|mushroom|cloth|plant|flower|nature|vine|glass/i.test(m.name)) return null;
  if (!m.isMeshStandardMaterial || m.transparent || m.alphaTest > 0 || m.metalness > 0.3 || (m.emissive.getHex() && m.emissiveIntensity > 1.5)) return null;
  if (m.name || m.vertexColors) return 'rock'; // modelos con nombre (tejas, ladrillo, piedra) y rocas pintadas por vértice
  const { h, s, l } = m.color.getHSL({ h: 0, s: 0, l: 0 });
  if (l > 0.8 || l < 0.02) return null; // pintura clara, papel, ojos
  if (h > 0.03 && h < 0.12 && s > 0.3) return 'wood';
  return s < 0.3 ? 'rock' : null;       // los colores vivos son pintura o tela
}

/** Recorre el mundo y da relieve a la madera y la piedra. Se puede llamar otra vez cuando llegan más modelos. */
export function reliefWorld(root: THREE.Object3D, skip: THREE.Object3D[]) {
  const visit = (o: THREE.Object3D) => {
    if (skip.includes(o) || o.name.startsWith('nature:leaves')) return;
    const me = o as THREE.Mesh;
    if (me.isMesh && !(me as THREE.SkinnedMesh).isSkinnedMesh) for (const m of (Array.isArray(me.material) ? me.material : [me.material]) as THREE.MeshStandardMaterial[]) {
      const kind = m.isMeshStandardMaterial ? reliefFor(m) : null;
      if (kind) addRelief(m, kind, 0.7, kind === 'wood' ? 0.7 : 0.55);
    }
    for (const c of o.children) visit(c);
  };
  visit(root);
}
