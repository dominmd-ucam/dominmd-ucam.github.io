import * as THREE from 'three';

/**
 * Sombreado "cel" inspirado en Breath of the Wild, aplicado a todos los MeshStandardMaterial a la vez.
 * No hace falta cambiar ningún material: se reescribe el trozo de shader de la luz directa de three.
 *  - la luz del sol pasa de gradiente continuo a dos tonos con un borde suave (conserva algo de gradiente para que no quede plano);
 *  - luz de borde cálida en las siluetas que miran al sol (el brillo lateral típico de BotW);
 *  - el relleno del cielo (luz hemisférica) se queda como está: es lo que tiñe de azul el lado en sombra.
 * Un material puede quitarse la luz de borde con `defines: { TOON_NO_RIM: '' }` (terreno y hierba: vistos de lado se iluminaría todo el suelo).
 * `defines: { TOON_FLAT: '' }` lo deja más plano y con el borde más nítido, como un dibujo (los aventureros).
 * `toonEdge` desplaza la frontera luz/sombra: un material puede darle ruido en su fragment shader (antes de las luces) para que el borde
 * de la sombra parezca una pincelada (lo usan las rocas). Vale 0 en el resto.
 * `defines: { TOON_SSS: '' }` añade dispersión interna (hojas: a contraluz el sol las atraviesa), con la aproximación de Barré-Brisebois
 * y Bouchard (GDC 2011): la luz entra por detrás, se desvía hacia la normal y sale hacia la cámara.
 * Debe llamarse antes de compilar el primer material.
 */
export function installToon(softShadows: boolean) {
  if (softShadows) {
    // Sombras que se ablandan con la distancia (PCSS, Fernando 2005): nítidas al pie de lo que las da y suaves lejos. El mapa usa un
    // muestreador de comparación y no deja leer la profundidad, así que en vez de medir la del que tapa se pregunta a cuatro puntos
    // «¿hay algo que tape a más de 2 m? ¿y a más de 9?», y la penumbra crece con la respuesta. 149 m es el fondo de la cámara del sol.
    const c = THREE.ShaderChunk.shadowmap_pars_fragment, a = 'float radius = shadowRadius * texelSize.x;';
    if (!c.includes(a)) console.warn('sombra suave: el shader de three ha cambiado, se queda el borde de siempre');
    THREE.ShaderChunk.shadowmap_pars_fragment = c.replace(a, `
        float phiB = interleavedGradientNoise( gl_FragCoord.yx ) * PI2, far1 = 0.0, far2 = 0.0;
        for ( int b = 0; b < 4; b ++ ) {
          vec2 o = shadowCoord.xy + vogelDiskSample( b, 4, phiB ) * 9.0 * texelSize.x;
          far1 += 1.0 - texture( shadowMap, vec3( o, shadowCoord.z - 2.0 / 149.0 ) );
          far2 += 1.0 - texture( shadowMap, vec3( o, shadowCoord.z - 9.0 / 149.0 ) );
        }
        float radius = ( shadowRadius + far1 + far2 * 1.75 ) * texelSize.x;`);
  }
  const chunk = THREE.ShaderChunk.lights_physical_pars_fragment;
  const from = 'vec3 irradiance = dotNL * directLight.color;';
  if (!chunk.includes(from)) { console.warn('toon: el shader de three ha cambiado, se usa el sombreado normal'); return; }
  THREE.ShaderChunk.lights_physical_pars_fragment = 'float toonEdge = 0.0;\n' + chunk.replace(from, `
    // dos tonos: casi todo lo iluminado recibe la misma luz y el paso a la sombra es corto
    #ifdef TOON_FLAT
      float toonNL = smoothstep(0.02, 0.06, dotNL + toonEdge) * (0.78 + 0.12 * dotNL);
    #else
      float toonNL = smoothstep(0.0, 0.08, dotNL + toonEdge) * (0.5 + 0.5 * dotNL);
    #endif
    vec3 irradiance = toonNL * directLight.color;
    #ifndef TOON_NO_RIM
      float rimV = 1.0 - saturate(dot(geometryNormal, geometryViewDir));
      float rim = smoothstep(0.55, 0.65, rimV) * smoothstep(-0.2, 0.25, dot(geometryNormal, directLight.direction));
      reflectedLight.directDiffuse += directLight.color * material.diffuseColor * rim * 0.7;
    #endif
    #if defined( TOON_SSS ) && NUM_DIR_LIGHTS > 0
      // una hoja es fina: aunque otra le dé sombra le llega parte del sol, por eso se mezcla con la luz sin sombra
      float sssB = pow(saturate(dot(geometryViewDir, -normalize(directLight.direction + geometryNormal * 0.35))), 4.0);
      vec3 sssL = mix(directionalLights[0].color, directLight.color, 0.65);
      reflectedLight.directDiffuse += sssL * material.diffuseColor * vec3(1.1, 1.1, 0.5) * sssB * 0.35;
    #endif`);
  // la sombra del sol cubre un cuadrado alrededor de la cámara: sin esto se corta en línea recta; así se funde en el último 15 %
  const sm = THREE.ShaderChunk.shadowmap_pars_fragment, end = 'return mix( 1.0, shadow, shadowIntensity );';
  if (sm.includes(end)) THREE.ShaderChunk.shadowmap_pars_fragment = sm.replace(end, `vec2 shEdge = abs( shadowCoord.xy * 2.0 - 1.0 );
			return mix( 1.0, shadow, shadowIntensity * ( 1.0 - smoothstep( 0.85, 1.0, max( shEdge.x, shEdge.y ) ) ) );`);
}

/**
 * Sombras de nubes que se deslizan sobre la isla (ruido de valor en 2 octavas). Devuelve 0 al sol y 1 bajo una nube.
 * La comparten el terreno (por píxel) y la hierba (por hoja, en el vertex shader) para que coincidan.
 */
export const CLOUD_GLSL = /* glsl */ `
float cloudHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float cloudNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(cloudHash(i), cloudHash(i + vec2(1.0, 0.0)), u.x), mix(cloudHash(i + vec2(0.0, 1.0)), cloudHash(i + 1.0), u.x), u.y);
}
float cloudShadow(vec2 xz, float t) {
  vec2 q = xz * 0.045 + vec2(t * 0.022, t * 0.011);
  float n = cloudNoise(q) * 0.65 + cloudNoise(q * 2.3 + 5.1) * 0.35;
  return smoothstep(0.56, 0.66, n);
}`;

/** Ruido de valor 3D y fbm de 4 octavas para los shaders (vetas y musgo de las rocas, motas de las hojas). */
export const NOISE3_GLSL = /* glsl */ `
float n3Hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float n3(vec3 x) {
  vec3 i = floor(x), f = fract(x), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(n3Hash(i), n3Hash(i + vec3(1, 0, 0)), u.x), mix(n3Hash(i + vec3(0, 1, 0)), n3Hash(i + vec3(1, 1, 0)), u.x), u.y),
             mix(mix(n3Hash(i + vec3(0, 0, 1)), n3Hash(i + vec3(1, 0, 1)), u.x), mix(n3Hash(i + vec3(0, 1, 1)), n3Hash(i + vec3(1, 1, 1)), u.x), u.y), u.z);
}
float fbm3(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * n3(p); p *= 2.03; a *= 0.5; } return s; }`;
