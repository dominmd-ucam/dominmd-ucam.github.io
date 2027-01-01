import * as THREE from 'three';
import { fbm, groundColor, heightAt, pathCover, pathDist } from './terrain';
import { CLOUD_GLSL } from './toon';
import { tagTsl } from '../gfx/tag';

const NEAR_FULL = 18; // con la hoja completa: cuanto mayor, más lejos se convierte en la hoja ligera
const TRAIL_N = 6;
const TRAIL_LIFE = 3.5; // segundos que tarda la hierba pisada en levantarse
/*
 * Nivel de detalle SIN SALTOS: todo se decide hoja a hoja y de forma continua según la distancia al personaje (antes, por
 * bloques enteros de 16 m, y al andar cambiaban de golpe: parecía un "zoom").
 *  - cada hoja tiene un número fijo (`rank`, 0–1). A cada distancia se ve la fracción `keep(d)`; una hoja que deja de caber
 *    encoge poco a poco hasta el suelo, y las que quedan se ensanchan para seguir cubriendo lo mismo;
 *  - la hoja completa se transforma poco a poco en el triángulo de la hoja ligera: cuando un bloque pasa de una malla a otra
 *    las dos dibujan exactamente lo mismo;
 *  - el `rank` viaja en la escala Z de la instancia (1 + rank), así vale igual para WebGL y WebGPU sin atributos nuevos.
 */
const KEEP_NEAR = 1.4, KEEP_FAR = 0.2, KEEP_BAND = 0.4; // con 0,4 cada hoja tarda unos 7 m andando en aparecer del todo
const LEVELS = [0.25, 0.6, 1]; // densidades a las que se genera un bloque
const MARGIN = 6; // metros de adelanto: un bloque tiene sus hojas antes de que se vean
const smooth = THREE.MathUtils.smoothstep;
// degradado por altura: la raíz más oscura (oclusión entre hojas) y la punta más clara y amarilla, como en BotW
const ROOT = new THREE.Color(0.5, 0.56, 0.5), MID = new THREE.Color(0.92, 0.97, 0.86), TIP = new THREE.Color(1.36, 1.3, 0.9);

/**
 * Hoja fina de 7 vértices (5 triángulos), como las de three-grass-demo (James Smyth) y stylized-components (Cortiz):
 * tres tramos que se estrechan con un perfil cóncavo hasta una punta, y que ya nacen curvados hacia delante.
 * Con tres tramos el viento la dobla en curva, no en una sola arista. `position.y` va de 0 (raíz) a 1 (punta).
 */
function bladeFull(): THREE.BufferGeometry {
  const SEG = 3, pos: number[] = [], col: number[] = [], c = new THREE.Color();
  const shade = (t: number) => (t < 0.5 ? c.lerpColors(ROOT, MID, t * 2) : c.lerpColors(MID, TIP, (t - 0.5) * 2));
  for (let i = 0; i < SEG; i++) {
    const t = i / SEG, w = 0.5 * Math.pow(1 - t, 1.25), z = 0.24 * t * t;
    pos.push(-w, t, z, w, t, z);
    shade(t); col.push(c.r, c.g, c.b, c.r, c.g, c.b);
  }
  pos.push(0, 1, 0.24);
  shade(1); col.push(c.r, c.g, c.b);
  const idx: number[] = [];
  for (let i = 0; i < SEG - 1; i++) { const l = i * 2; idx.push(l, l + 1, l + 2, l + 1, l + 3, l + 2); }
  idx.push((SEG - 1) * 2, (SEG - 1) * 2 + 1, SEG * 2);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geo.setIndex(idx);
  return geo;
}

/** Hoja ligera: un solo triángulo. A distancia no se distingue de la completa y cuesta 5 veces menos triángulos. */
function bladeLite(): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.4, 0, 0, 0.4, 0, 0, 0, 1, 0.24], 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute([ROOT, ROOT, TIP].flatMap((c) => [c.r, c.g, c.b]), 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  return geo;
}

/** Flor silvestre: cinco pétalos y el centro, a la altura de la punta de la hierba, con un tallo fino. El color del pétalo lo pone la instancia. */
function flowerGeo(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], idx: number[] = [];
  const v = (x: number, y: number, z: number, r: number, g: number, b: number) => { pos.push(x, y, z); col.push(r, g, b); return pos.length / 3 - 1; };
  const c = v(0, 1.04, 0, 1.25, 0.8, 0.1);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2, at = (o: number, r: number, y: number) => v(Math.cos(a + o) * r, y, Math.sin(a + o) * r, 1.15, 1.15, 1.15);
    idx.push(c, at(0.55, 0.62, 1.02), at(0, 1, 0.98), c, at(0, 1, 0.98), at(-0.55, 0.62, 1.02));
  }
  idx.push(v(-0.12, 0, 0, 0.2, 0.35, 0.12), v(0.12, 0, 0, 0.2, 0.35, 0.12), v(0, 1, 0, 0.3, 0.5, 0.18));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geo.setIndex(idx);
  return geo;
}
const FLOWER_COLORS = ['#ffffff', '#ffe266', '#ff9ec4', '#b9a2ff', '#ffb070'].map((h) => new THREE.Color(h));

/**
 * Hierba instanciada al estilo de Breath of the Wild. Cada bloque de 16 m tiene dos mallas que comparten los mismos datos de instancias:
 * la hoja completa (cerca) y la ligera (lejos). En calidad baja solo existe la ligera.
 *  - cada hoja toma el color del suelo donde crece y se ilumina con la normal del suelo (hacia arriba): la pradera y el terreno se funden;
 *  - el viento son ráfagas que recorren el campo en una dirección (las hojas inclinadas se aclaran, como las olas de hierba de BotW);
 *  - las sombras de las nubes pasan por encima igual que por el terreno;
 *  - la hierba se aparta al paso del personaje;
 *  - se genera por bloques alrededor del jugador (la isla es grande): `density` hojas por m² cerca y cada vez menos lejos,
 *    de forma continua (ver arriba); los bloques que quedan atrás se liberan;
 *  - entre la hierba crecen corros de flores silvestres, con el mismo reparto procedural y el mismo fundido;
 *  - hay manchas de hierba alta (0,9–1,25 m) lejos de los caminos, que tapan lo que hay detrás;
 *  - todas las hojas se iluminan con la normal +Y por las dos caras: antes la cara trasera recibía la normal al revés y salía
 *    oscura, y eso daba el aspecto de polígonos sueltos; ahora el campo se lee como una alfombra continua;
 *  - a contraluz las hojas transmiten luz del sol (más en la punta y en las que miran de canto), como en la demo de Cortiz;
 *  - la sombra se mira una vez por hoja (en su centro): la hoja entera queda a la sombra o al sol y el borde de la sombra
 *    es la propia silueta de la hierba, sin una línea recta que corte las hojas.
 * Con `setInkMask(true)` el fragment shader escribe alfa 0: el postprocesado lo usa para no dibujar contornos en la hierba.
 * Solo debe activarse cuando se dibuja a través del postprocesado: directo al lienzo, el alfa 0 dejaría ver el fondo de la página en algunos navegadores.
 */
export function buildGrass(density: number, liteOnly = false, receiveShadow = false, opts: { maxRing?: number; nearFull?: number; sunDir?: THREE.Vector3; widthMul?: number } = {}): { group: THREE.Group; update(t: number, cam?: THREE.Vector3, player?: THREE.Vector3): void; setInkMask(on: boolean): void } {
  const geoFull = liteOnly ? null : bladeFull(), geoLite = bladeLite();

  const uTime = { value: 0 }, uPlayer = { value: new THREE.Vector3(0, -99, 0) }, uAlpha = { value: 1 };
  // rastro: las últimas pisadas (x, z, instante, y). La hierba pisada tarda unos segundos en levantarse, como en BotW
  const uTrail = { value: Array.from({ length: TRAIL_N }, () => new THREE.Vector4(0, 0, -99, -99)) };
  let trailN = 0;
  // círculo que contiene todas las pisadas vivas (x, z, radio; radio < 0 si no hay ninguna): las hojas fuera de él se saltan el bucle
  const uTrailBox = { value: new THREE.Vector3(0, 0, -1) };
  const lastStep = new THREE.Vector3(1e9, 0, 0);
  // el vector del sol se comparte con dawn.ts (cambia con la hora); el color de la luz que atraviesa la hoja va en lineal
  const uSunDir = { value: opts.sunDir ?? new THREE.Vector3(0.5, 0.25, -0.7).normalize() }, uTrans = { value: new THREE.Color('#d8f06a') };
  const reach = (opts.maxRing ?? (liteOnly ? 2 : 3)) * 16 + 10; // metros hasta los que hay hierba
  const fade0 = reach * 0.3, fade1 = reach * 0.85;
  const nearFull = opts.nearFull ?? NEAR_FULL;
  const morph0 = nearFull * 0.45, morph1 = nearFull * 0.9; // aquí la hoja completa pasa a ser la ligera
  /** fracción de las hojas que se ve a `d` metros (la misma función que en el shader) */
  const keep = (d: number) => THREE.MathUtils.lerp(KEEP_NEAR, KEEP_FAR, smooth(d, fade0, fade1)) * (1 - smooth(d, fade1, reach));
  const uFocus = { value: new THREE.Vector2() }, uFade = { value: new THREE.Vector3(fade0, fade1, reach) }, uMorph = { value: new THREE.Vector2(morph0, morph1) };

  const makeMaterial = (flower: boolean) => {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 1 });
  mat.defines = { TOON_NO_RIM: '', ...(flower ? { FLOWER: '' } : {}) };
  mat.customProgramCacheKey = () => (flower ? 'flower' : 'grass');
  tagTsl(mat, 'grass', { uTime, uPlayer, uAlpha, uSunDir, uTrans, uTrail, uFocus, uFade, uMorph }, { flower });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uFocus = uFocus;
    sh.uniforms.uFade = uFade;
    sh.uniforms.uMorph = uMorph;
    sh.uniforms.uTime = uTime;
    sh.uniforms.uPlayer = uPlayer;
    sh.uniforms.uTrail = uTrail;
    sh.uniforms.uTrailBox = uTrailBox;
    sh.uniforms.uAlpha = uAlpha;
    sh.uniforms.uSunDir = uSunDir;
    sh.uniforms.uTrans = uTrans;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uTime;
        uniform vec3 uPlayer;
        uniform vec4 uTrail[${TRAIL_N}];
        uniform vec3 uTrailBox;
        varying float vGust;
        varying float vCloud;
        varying float vBH;
        varying vec3 vBladeN;
        varying vec3 vWorld;
        uniform vec2 uFocus;
        uniform vec3 uFade;
        uniform vec2 uMorph;
        ${CLOUD_GLSL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        // el desplazamiento se calcula en el mundo y se pasa al espacio de la hoja: así sombras y niebla usan la hoja ya doblada
        mat3 bm = mat3(instanceMatrix);
        vec2 ip = instanceMatrix[3].xz;
        // detalle continuo: cuánto se ve esta hoja a su distancia del personaje
        float zs = length(bm[2]);
        float rank = zs - 1.0;
        float fd = distance(ip, uFocus);
        float keep = mix(${KEEP_NEAR.toFixed(2)}, ${KEEP_FAR.toFixed(2)}, smoothstep(uFade.x, uFade.y, fd)) * (1.0 - smoothstep(uFade.y, uFade.z, fd));
        float grow = clamp((keep - rank) / ${KEEP_BAND.toFixed(2)}, 0.0, 1.0);
        float wide = mix(1.7, 1.0, min(keep, 1.0)) * sqrt(grow);
        float morph = smoothstep(uMorph.x, uMorph.y, fd);
        #ifdef FLOWER
          transformed.z *= length(bm[0]) / zs;
          transformed.xz *= wide;
          transformed.y *= grow;
        #else
          transformed.x = mix(transformed.x, sign(transformed.x) * 0.4 * (1.0 - position.y), morph) * wide;
          transformed.z = mix(transformed.z, 0.24 * position.y, morph) * grow / zs;
          transformed.y *= grow;
          vColor.rgb = mix(vColor.rgb, mix(vec3(${ROOT.toArray().join(', ')}), vec3(${TIP.toArray().join(', ')}), position.y) * instanceColor.rgb, morph);
        #endif
        float bladeH = length(bm[1]) * grow;
        float bend = position.y * position.y;
        const vec2 windDir = vec2(0.8, 0.6);
        float along = dot(ip, windDir);
        // ráfagas: ruido que se desplaza con el viento (antes senos: franjas rectas y regulares)
        float gn = cloudNoise((ip - windDir * uTime * 6.5) * 0.085);
        float gust = smoothstep(0.2, 0.8, gn);
        float wave = 0.5 + 0.5 * sin(along * 0.8 - uTime * 2.3 + gn * 7.0); // ondas cortas dentro de la ráfaga
        float sway = (0.2 + 0.8 * gust) * (0.45 + 0.55 * wave);
        vec2 off = windDir * sway * 0.38 + vec2(-windDir.y, windDir.x) * sin(uTime * 1.7 + ip.x * 1.3 + ip.y * 0.7) * 0.06;
        vec2 dp = ip - uPlayer.xz;
        float dist = length(dp);
        float push = (1.0 - smoothstep(0.2, 1.0, dist)) * step(abs(uPlayer.y - instanceMatrix[3].y), 1.5);
        off += dp / max(dist, 0.001) * push * 0.75;
        // pisadas recientes: la hierba queda tumbada (sin dirección preferente, hacia fuera de la pisada) y se levanta poco a poco
        // casi todas las hojas están lejos de las pisadas: una sola comprobación en vez de recorrerlas todas
        vec2 dtb = ip - uTrailBox.xy;
        if (uTrailBox.z > 0.0 && dot(dtb, dtb) < uTrailBox.z * uTrailBox.z) for (int i = 0; i < ${TRAIL_N}; i++) {
          vec4 tp = uTrail[i];
          vec2 dq = ip - tp.xy;
          float dq2 = dot(dq, dq);
          if (dq2 > 1.0) continue;
          float k = (1.0 - smoothstep(0.1, 0.85, sqrt(dq2))) * (1.0 - smoothstep(0.0, ${TRAIL_LIFE.toFixed(1)}, uTime - tp.z)) * step(abs(tp.w - instanceMatrix[3].y), 1.5) * (1.0 - push);
          off += dq / max(sqrt(dq2), 0.001) * k * 0.55;
          push = max(push, k * 0.6);
        }
        vec3 w = vec3(off.x, -dot(off, off) * 0.45, off.y) * bend * bladeH; // al inclinarse, la punta baja
        transformed += vec3(dot(bm[0], w) / dot(bm[0], bm[0]), dot(bm[1], w) / dot(bm[1], bm[1]), dot(bm[2], w) / dot(bm[2], bm[2]));
        vGust = gust * wave * position.y * (1.0 - push);
        vCloud = cloudShadow(ip, uTime);
        vBH = position.y;
        vBladeN = normalize(bm[2]); // hacia dónde mira la hoja (su cara), solo para la luz a contraluz
        vWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;`)
      // sombra: un solo punto por hoja (a media altura), así la hoja no queda medio al sol y medio a la sombra
      .replace('#include <shadowmap_vertex>', `{
        vec4 worldPosition = modelMatrix * instanceMatrix * vec4(0.0, 0.5, 0.0, 1.0);
        // lejos no se mira la sombra: las hojas van dejando de hacerlo una a una (se sacan del mapa de sombra)
        if (fract(rank * 977.13) < morph) worldPosition.y += 2000.0;
        #include <shadowmap_vertex>
      }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uAlpha;
        uniform vec3 uSunDir;
        uniform vec3 uTrans;
        varying float vGust;
        varying float vCloud;
        varying float vBH;
        varying vec3 vBladeN;
        varying vec3 vWorld;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb += vec3(0.07, 0.08, 0.025) * vGust;
        diffuseColor.rgb *= 1.0 - 0.2 * vCloud;`)
      // la misma normal (+Y) por las dos caras: three la da la vuelta en la cara trasera y la hoja salía oscura
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        normal = normalize(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0));
        nonPerturbedNormal = normal;`)
      // contraluz: mirando hacia el sol a través de la hoja; más en la punta (más fina) y en las hojas de canto al sol
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>
        {
          vec3 V = normalize(cameraPosition - vWorld);
          float back = pow(max(dot(V, -uSunDir), 0.0), 3.0);
          float edge = 1.0 - abs(dot(vBladeN, uSunDir));
          gl_FragColor.rgb += uTrans * back * vBH * vBH * (0.35 + 0.65 * edge) * (1.0 - 0.7 * vCloud) * 0.55;
        }
        gl_FragColor.a = uAlpha;`);
  };
  return mat;
  };
  const mat = makeMaterial(false), flowerMat = makeMaterial(true), geoFlower = flowerGeo();

  const CELL = 16;
  const widthMul = opts.widthMul ?? 1;
  const group = new THREE.Group();
  interface Cell { cx: number; cz: number; gen: number; ranks: Float32Array; flowerRanks: Float32Array; far: THREE.InstancedMesh; near: THREE.InstancedMesh | null; flowers: THREE.InstancedMesh | null }
  const cells = new Map<string, Cell>();
  const key = (cx: number, cz: number) => `${cx},${cz}`;
  /** distancia en planta desde (x, z) al punto más cercano del bloque */
  const nearDist = (cx: number, cz: number, x: number, z: number) => Math.hypot(Math.max(cx * CELL - x, 0, x - (cx + 1) * CELL), Math.max(cz * CELL - z, 0, z - (cz + 1) * CELL));
  /** cuántas instancias (ordenadas por rank) caben en la fracción `f` */
  const countBelow = (ranks: Float32Array, f: number) => {
    let a = 0, b = ranks.length;
    while (a < b) { const m = (a + b) >> 1; if (ranks[m] < f) a = m + 1; else b = m; }
    return a;
  };
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const col = new THREE.Color();

  /** Rejilla de 9×9 puntos por bloque (cada 2 m): color del suelo, inclinación y si puede crecer hierba alta (lejos de los caminos). Las hojas interpolan. */
  const G = 9;
  const gridCol = new Float32Array(G * G * 3), gridTall = new Float32Array(G * G), gridNy = new Float32Array(G * G), gridPatch = new Float32Array(G * G);
  function fillGrid(x0: number, z0: number) {
    const c = new THREE.Color(), e = 0.4;
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
      const x = x0 + (i * CELL) / (G - 1), z = z0 + (j * CELL) / (G - 1), h = heightAt(x, z);
      const ny = 1 / Math.hypot(1, (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e), (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e));
      groundColor(x, z, h, ny, c);
      const k = j * G + i;
      gridCol[k * 3] = c.r; gridCol[k * 3 + 1] = c.g; gridCol[k * 3 + 2] = c.b;
      gridNy[k] = ny;
      gridPatch[k] = fbm(x * 0.07 - 7, z * 0.07 + 3); // manchas grandes de hierba más jugosa o más seca
      gridTall[k] = THREE.MathUtils.smoothstep(pathDist(x, z), 2.2, 4) * THREE.MathUtils.smoothstep(fbm(x * 0.045 + 20, z * 0.045 - 11), 0.56, 0.64);
    }
  }
  let sampledNy = 1, sampledPatch = 0.5;
  /** Interpola la rejilla en (u, v): devuelve la "altura" de hierba, deja el color en `out` y la inclinación del suelo en `sampledNy`. */
  function sampleGrid(u: number, v: number, out: THREE.Color): number {
    const fx = u * (G - 1), fz = v * (G - 1), i = Math.min(G - 2, Math.floor(fx)), j = Math.min(G - 2, Math.floor(fz)), a = fx - i, b = fz - j;
    const k00 = j * G + i, k10 = k00 + 1, k01 = k00 + G, k11 = k01 + 1;
    const w00 = (1 - a) * (1 - b), w10 = a * (1 - b), w01 = (1 - a) * b, w11 = a * b;
    out.setRGB(
      gridCol[k00 * 3] * w00 + gridCol[k10 * 3] * w10 + gridCol[k01 * 3] * w01 + gridCol[k11 * 3] * w11,
      gridCol[k00 * 3 + 1] * w00 + gridCol[k10 * 3 + 1] * w10 + gridCol[k01 * 3 + 1] * w01 + gridCol[k11 * 3 + 1] * w11,
      gridCol[k00 * 3 + 2] * w00 + gridCol[k10 * 3 + 2] * w10 + gridCol[k01 * 3 + 2] * w01 + gridCol[k11 * 3 + 2] * w11);
    sampledNy = gridNy[k00] * w00 + gridNy[k10] * w10 + gridNy[k01] * w01 + gridNy[k11] * w11;
    sampledPatch = gridPatch[k00] * w00 + gridPatch[k10] * w10 + gridPatch[k01] * w01 + gridPatch[k11] * w11;
    return gridTall[k00] * w00 + gridTall[k10] * w10 + gridTall[k01] * w01 + gridTall[k11] * w11;
  }

  /** Malla instanciada con sus matrices y colores. */
  function instanced(geo: THREE.BufferGeometry, material: THREE.Material, mats: number[], cols: number[]) {
    const count = cols.length / 3;
    const mesh = new THREE.InstancedMesh(geo, material, Math.max(1, count));
    mesh.instanceMatrix.array.set(mats);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(3, cols.length)).fill(1), 3);
    (mesh.instanceColor.array as Float32Array).set(cols);
    mesh.count = count;
    mesh.computeBoundingSphere();
    mesh.boundingSphere!.radius += 1.2; // margen para el movimiento del viento
    group.add(mesh);
    return mesh;
  }

  /**
   * Crea (o rehace con más hojas) el bloque (cx, cz) con la fracción `frac` de la densidad. Determinista: el mismo bloque sale
   * siempre igual, y al rehacerlo las hojas que ya estaban no se mueven (solo se añaden otras con `rank` mayor).
   * Es un generador: se pausa cada 400 hojas para repartir el trabajo entre fotogramas (antes un bloque entero podía tardar más
   * que el presupuesto y dar un tirón al cruzar de bloque, sobre todo en móvil). La inclinación del suelo sale de la rejilla:
   * una llamada a heightAt por hoja en vez de cinco.
   */
  function* build(cx: number, cz: number, frac: number): Generator<void, void, void> {
    let seed = (cx * 73856093) ^ (cz * 19349663) ^ 0x5bd1e995;
    const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    const x0 = cx * CELL, z0 = cz * CELL;
    fillGrid(x0, z0);
    const total = Math.round(density * CELL * CELL), tries = Math.round(total * frac);
    const mats: number[] = [], cols: number[] = [], ranks: number[] = [];
    for (let n = 0; n < tries; n++) {
      if (n % 400 === 399) yield;
      const u = rnd(), v = rnd(), x = x0 + u * CELL, z = z0 + v * CELL, h = heightAt(x, z);
      if (h < 1.0 || pathCover(x, z) > 0.32) continue;
      const tallness = sampleGrid(u, v, col);
      if (sampledNy < 0.8) continue; // en las rocas no crece
      const tall = tallness > rnd() * 0.6 + 0.3;
      const hh = tall ? 0.9 + rnd() * 0.35 : 0.34 + rnd() * 0.36;
      const rank = n / total;
      p.set(x, h - 0.02, z);
      q.setFromAxisAngle(up, rnd() * Math.PI * 2);
      sc.set((tall ? 0.075 + rnd() * 0.03 : 0.05 + rnd() * 0.025) * widthMul, hh, 1 + rank); // hojas finas: 7–10 veces más altas que anchas
      m4.compose(p, q, sc);
      mats.push(...m4.elements);
      ranks.push(rank);
      // cada hoja algo distinta de sus vecinas (lo que en la demo de Smyth da la textura) y manchas secas/jugosas a lo grande
      const dry = THREE.MathUtils.smoothstep(sampledPatch, 0.42, 0.62);
      col.offsetHSL((rnd() - 0.5) * 0.035 - dry * 0.025, 0.03 - dry * 0.05, (rnd() - 0.5) * 0.11 + dry * 0.03 + (tall ? -0.03 : 0));
      cols.push(col.r, col.g, col.b);
    }
    // flores: corros donde lo dice el ruido, con un color dominante en cada zona
    const fm: number[] = [], fc: number[] = [], franks: number[] = [];
    const flowerTries = Math.round(CELL * CELL * 2.2);
    // semilla propia: si siguiera la de la hierba, las flores cambiarían de sitio al rehacer el bloque con más hojas
    seed = (cx * 19349663) ^ (cz * 83492791) ^ 0x2545f491;
    for (let n = 0; n < flowerTries; n++) {
      if (n % 200 === 199) yield;
      const x = x0 + rnd() * CELL, z = z0 + rnd() * CELL, size = rnd(), turn = rnd(), tone = rnd();
      if (fbm(x * 0.16 + 31, z * 0.16 - 17) < 0.6 || pathCover(x, z) > 0.2) continue;
      const h = heightAt(x, z);
      if (h < 1.15 || Math.abs(heightAt(x + 0.4, z) - h) > 0.25 || Math.abs(heightAt(x, z + 0.4) - h) > 0.25) continue;
      const rank = n / flowerTries;
      p.set(x, h - 0.02, z);
      q.setFromAxisAngle(up, turn * Math.PI * 2);
      sc.set(0.045 + size * 0.035, 0.34 + size * 0.22, 1 + rank);
      m4.compose(p, q, sc);
      fm.push(...m4.elements);
      franks.push(rank);
      const pick = Math.floor(fbm(x * 0.05 - 9, z * 0.05 + 4) * 11 + (tone < 0.15 ? 1 : 0));
      const fcol = FLOWER_COLORS[((pick % FLOWER_COLORS.length) + FLOWER_COLORS.length) % FLOWER_COLORS.length];
      fc.push(fcol.r, fcol.g, fcol.b);
    }
    const old = cells.get(key(cx, cz));
    if (old) dispose(old); // el bloque anterior se quita al final: así no hay huecos mientras se rehace
    const far = instanced(geoLite, mat, mats, cols);
    let near: THREE.InstancedMesh | null = null;
    if (geoFull) {
      near = new THREE.InstancedMesh(geoFull, mat, Math.max(1, ranks.length));
      near.instanceMatrix = far.instanceMatrix; near.instanceColor = far.instanceColor; // mismos datos, otra geometría
      near.count = ranks.length;
      near.boundingSphere = far.boundingSphere!.clone();
      near.receiveShadow = receiveShadow; // solo de cerca: lejos la sombra apenas se ve y es lo que más cuesta por píxel
      group.add(near);
    }
    const flowers = franks.length ? instanced(geoFlower, flowerMat, fm, fc) : null;
    cells.set(key(cx, cz), { cx, cz, gen: frac, ranks: Float32Array.from(ranks), flowerRanks: Float32Array.from(franks), far, near, flowers });
  }
  function dispose(c: Cell) {
    group.remove(c.far); c.far.dispose();
    if (c.near) { group.remove(c.near); c.near.dispose(); }
    if (c.flowers) { group.remove(c.flowers); c.flowers.dispose(); }
    cells.delete(key(c.cx, c.cz));
  }

  let planX = 1e9, planZ = 1e9;
  let job: Generator<void, void, void> | null = null, jobKey = '', jobDist = 0;
  const queue: [number, number, number, number][] = []; // cx, cz, fracción, distancia
  /** Bloques que faltan o que necesitan más hojas, ordenados del más cercano al más lejano. */
  function plan(x: number, z: number) {
    queue.length = 0;
    for (const c of [...cells.values()]) if (nearDist(c.cx, c.cz, x, z) > reach + 2 * CELL) dispose(c);
    const r = reach + MARGIN;
    for (let cz = Math.floor((z - r) / CELL); cz <= Math.floor((z + r) / CELL); cz++) for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++) {
      const d = nearDist(cx, cz, x, z);
      if (d >= r) continue;
      const need = keep(Math.max(0, d - MARGIN));
      const frac = LEVELS.find((l) => l >= need) ?? 1, c = cells.get(key(cx, cz));
      if (!c || c.gen < frac) queue.push([cx, cz, frac, d]);
    }
    queue.sort((a, b) => a[3] - b[3]);
  }

  return {
    group,
    setInkMask: (on: boolean) => { uAlpha.value = on ? 0 : 1; },
    update: (t: number, cam?: THREE.Vector3, player?: THREE.Vector3) => {
      uTime.value = t;
      if (player) {
        uPlayer.value.copy(player);
        if (player.distanceToSquared(lastStep) > 0.5 * 0.5) {
          lastStep.copy(player);
          uTrail.value[trailN++ % TRAIL_N].set(player.x, player.z, t, player.y);
        }
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
        for (const tp of uTrail.value) if (t - tp.z < TRAIL_LIFE) { x0 = Math.min(x0, tp.x); x1 = Math.max(x1, tp.x); z0 = Math.min(z0, tp.y); z1 = Math.max(z1, tp.y); }
        if (x0 === Infinity) uTrailBox.value.set(0, 0, -1);
        else uTrailBox.value.set((x0 + x1) / 2, (z0 + z1) / 2, Math.hypot(x1 - x0, z1 - z0) / 2 + 0.9); // 0,85 m: alcance de una pisada
      }
      const focus = player ?? cam;
      if (!focus) return;
      const { x, z } = focus;
      uFocus.value.set(x, z);
      if (Math.hypot(x - planX, z - planZ) > 2) { planX = x; planZ = z; plan(x, z); }
      // los bloques se generan poco a poco (unos 4 ms por fotograma) para no dar tirones; los que rodean al personaje, de golpe
      // (al empezar, detrás de la pantalla de carga)
      const t0 = performance.now();
      for (;;) {
        if (!job) {
          const next = queue.shift();
          if (!next) break;
          const [cx, cz, frac, d] = next;
          if ((cells.get(key(cx, cz))?.gen ?? 0) >= frac) continue;
          job = build(cx, cz, frac); jobKey = key(cx, cz); jobDist = d;
        }
        if (performance.now() - t0 >= 4 && !(jobDist < MARGIN && !cells.has(jobKey))) break;
        if (job.next().done) job = null;
      }
      // cada bloque dibuja solo las hojas que alguna de sus partes puede enseñar (van ordenadas por rank). Se usa la hoja
      // completa si alguna queda dentro de la zona de transformación: fuera de ella las dos mallas son idénticas
      for (const c of cells.values()) {
        const d = nearDist(c.cx, c.cz, x, z), f = keep(d);
        const k = countBelow(c.ranks, f), useNear = c.near !== null && d < morph1;
        if (c.near) { c.near.count = k; c.near.visible = k > 0 && useNear; }
        c.far.count = k; c.far.visible = k > 0 && !useNear;
        if (c.flowers) { c.flowers.count = countBelow(c.flowerRanks, f); c.flowers.visible = c.flowers.count > 0; }
      }
    },
  };
}
