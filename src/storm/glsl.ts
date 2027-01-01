/** Trozos de GLSL que comparten el suelo mojado, el mar, los charcos y el cielo de la tormenta. */

/** Hash sin seno (Dave Hoskins, MIT): da lo mismo en todas las GPU y no se degrada en móviles con posiciones grandes. */
export const HASH_GLSL = /* glsl */ `
vec3 stHash3(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yzz) * q.zyx);
}
float stNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(stHash3(i).x, stHash3(i + vec2(1.0, 0.0)).x, f.x), mix(stHash3(i + vec2(0.0, 1.0)).x, stHash3(i + 1.0).x, f.x), f.y);
}`;

/**
 * Normales de las ondas de la lluvia ("ripple normals"). Es el método de Sébastien Lagarde (Water drop 2b, Remember Me):
 * cuatro capas de gotas desfasadas, y cada capa entra cuando la lluvia pasa de un cuarto, la mitad, tres cuartos…
 * Él guarda en una textura la distancia a la gota, la dirección y el desfase; aquí salen del hash de cada celda, así no hay
 * textura que se repita y cada gota cae en otro sitio en cada ciclo. Devuelve la inclinación (xz) de la normal.
 */
export const RIPPLE_GLSL = /* glsl */ `
vec2 stDrop(vec2 p, float t, float w) {
  if (w <= 0.0) return vec2(0.0);
  vec2 cell = floor(p);
  float ph = stHash3(cell).z + t, n = floor(ph), frac_ = ph - n;
  vec3 h = stHash3(cell + mod(n, 97.0) * vec2(17.0, 31.0));
  vec2 d = fract(p) - 0.5 - (h.xy - 0.5) * 0.3;            // centro al azar, sin salirse de la celda: no hay que mirar las vecinas
  float r = length(d), fall = clamp(1.0 - r / 0.35, 0.0, 1.0);
  float timeFrac = frac_ - 1.0 + fall;                     // el anillo viaja hacia fuera
  float amp = clamp(0.2 + w * 0.8 - frac_, 0.0, 1.0);      // y se apaga
  return d / max(r, 1e-3) * amp * fall * sin(clamp(timeFrac * 9.0, 0.0, 3.0) * 3.14159265);
}
vec2 rainRipples(vec2 xz, float t, float rain) {
  vec4 w = clamp((rain - vec4(0.0, 0.25, 0.5, 0.75)) * 4.0, 0.0, 1.0);
  vec4 T = (t * vec4(1.0, 0.85, 0.93, 1.13) + vec4(0.0, 0.2, 0.45, 0.7)) * 1.6;
  return stDrop(xz * 2.6, T.x, w.x) * w.x + stDrop(xz * 3.1 + vec2(-0.55, 0.3), T.y, w.y) * w.y
       + stDrop(xz * 2.2 + vec2(0.6, 0.85), T.z, w.z) * w.z + stDrop(xz * 3.7 + vec2(0.5, -0.75), T.w, w.w) * w.w;
}`;

/**
 * Cielo de tormenta leído del mapa de nubes (clouds.ts). Lo usan la cúpula, los reflejos de los charcos y las gotas.
 * El mapa guarda por dirección: R luz del sol dispersada, G luz ambiente, B nube iluminable por un rayo, A lo que se ve a través.
 */
export const SKY_GLSL = /* glsl */ `
uniform sampler2D uClouds;
uniform vec3 uSkyHorizon, uSkyZenith, uSkyLit, uSkyAmb;
uniform vec4 uFlash;      // dirección del rayo e intensidad
vec2 domeUv(vec3 d) { return d.xz / (1.0 + max(d.y, 0.0)) * 0.5 + 0.5; }
vec3 stormSky(vec3 d) {
  float y = max(d.y, 0.0);
  vec4 c = texture2D(uClouds, domeUv(normalize(vec3(d.x, y, d.z))));
  float toBolt = max(dot(d, uFlash.xyz), 0.0);
  float glow = uFlash.w * (0.16 + 0.5 * pow(toBolt, 5.0) + 2.2 * pow(toBolt, 48.0));
  vec3 flash = vec3(0.72, 0.82, 1.0) * glow;
  vec3 col = mix(uSkyHorizon, uSkyZenith, pow(y, 0.5)) * c.a + uSkyLit * c.r + uSkyAmb * c.g + flash * (0.15 + c.b);
  return mix(uSkyHorizon * (1.0 + glow * 1.5), col, smoothstep(0.0, 0.16, d.y)); // bruma de lluvia en el horizonte
}`;
