import * as THREE from 'three';
import { SKY_GLSL } from './glsl';

const N = 48;

/** Ruido 3D repetible para las nubes: R = Perlin-Worley (masas), G = Worley fino (bordes deshilachados). Se genera a trozos. */
function* noiseVolume(out: Uint8Array): Generator<void, void, void> {
  const hash = (x: number, y: number, z: number, s: number) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ Math.imul(s, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const w = (a: number, p: number) => ((a % p) + p) % p;
  const value = (x: number, y: number, z: number, p: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z), s = (t: number) => t * t * (3 - 2 * t);
    const fx = s(x - xi), fy = s(y - yi), fz = s(z - zi), c = (a: number, b: number, d: number) => hash(w(xi + a, p), w(yi + b, p), w(zi + d, p), p);
    const l = (a: number, b: number, t: number) => a + (b - a) * t;
    return l(l(l(c(0, 0, 0), c(1, 0, 0), fx), l(c(0, 1, 0), c(1, 1, 0), fx), fy), l(l(c(0, 0, 1), c(1, 0, 1), fx), l(c(0, 1, 1), c(1, 1, 1), fx), fy), fz);
  };
  const worley = (x: number, y: number, z: number, p: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    let m = 9;
    for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const i = w(xi + a, p), j = w(yi + b, p), k = w(zi + c, p);
      const dx = xi + a + hash(i, j, k, 1) - x, dy = yi + b + hash(i, j, k, 2) - y, dz = zi + c + hash(i, j, k, 3) - z;
      m = Math.min(m, dx * dx + dy * dy + dz * dz);
    }
    return 1 - Math.min(1, Math.sqrt(m));
  };
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N, t = z / N;
      const perlin = value(u * 4, v * 4, t * 4, 4) * 0.55 + value(u * 8, v * 8, t * 8, 8) * 0.3 + value(u * 16, v * 16, t * 16, 16) * 0.15;
      const wor = worley(u * 4, v * 4, t * 4, 4) * 0.65 + worley(u * 8, v * 8, t * 8, 8) * 0.35;
      const o = (z * N * N + y * N + x) * 2;
      // "Perlin-Worley": el Perlin se reescala con el Worley como suelo; salen masas redondas pero unidas entre sí
      out[o] = Math.round(255 * THREE.MathUtils.clamp((perlin - (wor - 1)) / (2 - wor), 0, 1));
      out[o + 1] = Math.round(255 * (worley(u * 12, v * 12, t * 12, 12) * 0.7 + worley(u * 6, v * 6, t * 6, 6) * 0.3));
    }
    if (y % 6 === 5) yield;
  }
}

/** Colores del cielo de tormenta, compartidos por la cúpula, los charcos y las gotas. */
export function skyUniforms() {
  return {
    uClouds: { value: null as THREE.Texture | null },
    uSkyHorizon: { value: new THREE.Color('#8a99a8') }, uSkyZenith: { value: new THREE.Color('#2c3c50') },
    uSkyLit: { value: new THREE.Color('#d9c8b8') }, uSkyAmb: { value: new THREE.Color('#6f87a3') },
    uFlash: { value: new THREE.Vector4(0, 1, 0, 0) },
  };
}
export type SkyUniforms = ReturnType<typeof skyUniforms>;

/**
 * Nubes de tormenta volumétricas por raymarching (método de Horizon Zero Dawn / Nubis): densidad = masas de Perlin-Worley recortadas por
 * un perfil de altura y erosionadas con detalle fino; luz = Beer (absorción) × "powder" (bordes oscuros) × Henyey-Greenstein (el filo
 * brillante hacia el sol), con muestras en cono hacia el sol e integración que conserva la energía en cada paso (Hillaire).
 *
 * Para que quepa en un móvil no se dibujan en pantalla: se pintan en un mapa del cielo (una cúpula vista desde el suelo) y en cada
 * fotograma solo se recalcula 1 de cada 16 píxeles, mezclado con lo anterior, así que el ruido del muestreo desaparece. Girar la cámara
 * no cuesta nada, no hay estelas de reproyección y los charcos pueden reflejar el mismo mapa.
 */
export class StormClouds {
  readonly dome: THREE.Mesh;
  private readonly target: THREE.WebGLRenderTarget;
  private readonly volume = new Uint8Array(N * N * N * 2);
  private readonly tex: THREE.Data3DTexture;
  private job: Generator<void, void, void> | null = null;
  private readonly mat: THREE.ShaderMaterial;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private frame = 0;
  noiseReady = false;
  readonly uCover = { value: 0 };

  constructor(readonly sky: SkyUniforms, sunDir: THREE.Vector3, size: number, steps: number) {
    this.target = new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    sky.uClouds.value = this.target.texture;
    this.tex = new THREE.Data3DTexture(this.volume, N, N, N);
    this.tex.format = THREE.RGFormat; this.tex.type = THREE.UnsignedByteType;
    this.tex.minFilter = this.tex.magFilter = THREE.LinearFilter;
    this.tex.wrapS = this.tex.wrapT = this.tex.wrapR = THREE.RepeatWrapping;
    this.tex.unpackAlignment = 1;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uNoise: { value: this.tex }, uSun: { value: sunDir }, uTime: { value: 0 }, uTile: { value: 0 }, uJit: { value: 0 }, uCoverage: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        precision highp sampler3D;
        uniform sampler3D uNoise; uniform vec3 uSun; uniform float uTime, uTile, uJit, uCoverage;
        varying vec2 vUv;
        #define STEPS ${steps}
        const float BASE = 260.0, TOP = 1100.0;
        float remap(float v, float a, float b) { return clamp((v - a) / (b - a), 0.0, 1.0); }
        float density(vec3 p, bool fine) {
          float low = texture(uNoise, vec3(p.xz / 1300.0 + uTime * 0.0016, 0.71).xzy).r - 0.6;
          float h = (p.y - BASE - low * 420.0) / (TOP - BASE);           // la base cuelga en bolsas, no es un techo plano
          if (h <= 0.0 || h >= 1.0) return 0.0;
          vec3 q = p + vec3(uTime * 9.0, 0.0, uTime * 4.0);
          q.xz += h * 160.0;                                            // las cimas van por delante: el viento sopla más fuerte arriba
          float shape = texture(uNoise, q / 1500.0).r;
          float cover = uCoverage * (0.82 + 0.36 * texture(uNoise, vec3(q.xz / 7400.0, 0.37).xzy).r);
          float profile = smoothstep(0.0, 0.08, h) * (1.0 - smoothstep(0.55, 1.0, h));
          float d = remap(smoothstep(0.42, 0.88, shape) * profile, 1.0 - cover, 1.0);
          if (fine && d > 0.0) {
            float e = texture(uNoise, q / 410.0 + vec3(0.0, uTime * 0.004, 0.0)).g;
            d = remap(d, e * 0.32 * (1.0 - h * 0.5), 1.0);              // el detalle solo muerde los bordes
          }
          return d;
        }
        float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
        float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
        void main() {
          ivec2 px = ivec2(gl_FragCoord.xy);
          // orden de Bayer 4×4: los 16 grupos de píxeles se reparten por igual
          int b = ((px.x ^ px.y) & 1) * 8 + (px.y & 1) * 4 + (((px.x ^ px.y) >> 1) & 1) * 2 + ((px.y >> 1) & 1);
          if (uTile >= 0.0 && b != int(uTile)) discard;
          vec2 p = vUv * 2.0 - 1.0;
          float r2 = dot(p, p);
          if (r2 > 1.06) discard;
          vec3 d = vec3(2.0 * p.x, 1.0 - r2, 2.0 * p.y) / (1.0 + r2);
          float y = max(d.y, 0.0) + 0.07;                              // curvatura: cerca del horizonte las nubes no se van al infinito
          float t0 = BASE / y, t1 = min(TOP / y, t0 + 4200.0), dt = (t1 - t0) / float(STEPS);
          float t = t0 + dt * fract(ign(gl_FragCoord.xy) + uJit);
          vec3 dir = vec3(d.x, y, d.z);
          float c = dot(d, uSun);
          float phase = mix(hg(c, 0.62), hg(c, -0.18), 0.45) * 12.566;
          float T = 1.0, sun = 0.0, amb = 0.0, core = 0.0;
          for (int i = 0; i < STEPS; i++) {
            vec3 q = dir * t;
            float de = density(q, true);
            if (de > 0.002) {
              float od = 0.0, ls = 45.0; vec3 lq = q;
              vec3 ld = normalize(uSun + vec3(0.0, 0.35, 0.0));         // el sol está muy bajo: se levanta para que la luz entre en la capa
              for (int k = 0; k < 4; k++) { lq += ld * ls; od += density(lq, false) * ls; ls *= 1.9; }
              float ext = de * 0.0105;                                  // nube de lluvia: absorbe más de lo normal
              float beer = max(exp(-od * 0.0085), exp(-od * 0.0021) * 0.35);
              float powder = 1.0 - exp(-de * 9.0);
              float h = (q.y - BASE) / (TOP - BASE);
              float st = exp(-ext * dt), w = T * (1.0 - st);            // integral exacta del paso: el brillo no depende de cuántos pasos haya
              sun += w * beer * mix(powder, 1.0, 0.35 + 0.35 * c) * phase;
              amb += w * mix(0.22, 1.0, h) * mix(0.35, 1.25, exp(-de * 7.0)); // lo denso queda oscuro; los bordes finos dejan pasar el cielo
              core += w * (0.45 + 0.55 * (1.0 - h));
              T *= st;
              if (T < 0.02) { T = 0.0; break; }
            }
            t += dt;
          }
          float fade = smoothstep(-0.02, 0.1, d.y);
          gl_FragColor = vec4(vec3(sun, amb, core) * fade, mix(1.0, T, fade));
        }`,
      depthTest: false, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendSrc: THREE.ConstantAlphaFactor, blendDst: THREE.OneMinusConstantAlphaFactor, blendAlpha: 1,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    quad.frustumCulled = false;
    this.scene.add(quad);

    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.ShaderMaterial({
      uniforms: { ...sky, uCover: this.uCover },
      side: THREE.BackSide, transparent: true, depthWrite: false, fog: false,
      vertexShader: 'varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; gl_Position.z = gl_Position.w; }',
      fragmentShader: /* glsl */ `varying vec3 vW; uniform float uCover; ${SKY_GLSL}
        void main() {
          gl_FragColor = vec4(stormSky(normalize(vW - cameraPosition)), uCover);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.dome.scale.setScalar(3900);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -0.9; // justo después del cielo pintado
    this.dome.visible = false;
  }

  /** Genera el ruido 3D poco a poco. */
  work(ms: number): boolean {
    if (this.noiseReady) return true;
    this.job ??= noiseVolume(this.volume);
    const t0 = performance.now();
    while (performance.now() - t0 < ms) if (this.job.next().done) { this.tex.needsUpdate = true; this.noiseReady = true; return true; }
    return false;
  }

  /** Recalcula su parte del cielo. `coverage` 0–1. */
  update(renderer: THREE.WebGLRenderer, t: number, coverage: number) {
    const u = this.mat.uniforms, boot = this.frame < 16;
    u.uTime.value = t; u.uCoverage.value = coverage;
    u.uTile.value = this.frame % 16;
    u.uJit.value = ((this.frame >> 4) * 0.61803) % 1;
    this.mat.blendAlpha = boot ? 1 : 0.4; // tras la primera vuelta se promedia con lo anterior: quita el grano del salto aleatorio
    const prev = renderer.getRenderTarget(), auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.cam);
    renderer.setRenderTarget(prev);
    renderer.autoClear = auto;
    this.frame++;
  }
}
