import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import type { SkyUniforms } from './clouds';
import { HASH_GLSL, RIPPLE_GLSL, SKY_GLSL } from './glsl';
import { wetA, wetB } from './wet';

const QUAD_VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/**
 * Bloom anamórfico: la raya horizontal de las lentes de cine. Mismo esquema que KinoStreak (Keijiro Takahashi): se recorta lo que pasa del
 * umbral, se reduce varias veces SOLO en horizontal (seis lecturas por pase) y se vuelve a ampliar mezclando cada nivel con el anterior.
 * Al encoger solo el ancho, la luz se estira a los lados y no en vertical.
 */
class Streak {
  private readonly rts: THREE.WebGLRenderTarget[] = [];
  private readonly ups: THREE.WebGLRenderTarget[] = [];
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;
  private readonly pre; private readonly down; private readonly up;

  constructor(private readonly levels: number) {
    const mat = (fs: string, u: Record<string, THREE.IUniform>) => new THREE.ShaderMaterial({ uniforms: { uTex: { value: null }, uTexel: { value: new THREE.Vector2() }, ...u }, vertexShader: QUAD_VS, fragmentShader: 'varying vec2 vUv; uniform sampler2D uTex; uniform vec2 uTexel;' + fs, depthTest: false, depthWrite: false });
    this.pre = mat(/* glsl */ `uniform float uThreshold;
      void main() {
        vec3 c = min((texture2D(uTex, vUv - vec2(0.0, uTexel.y * 0.75)).rgb + texture2D(uTex, vUv + vec2(0.0, uTexel.y * 0.75)).rgb) * 0.5, vec3(40.0));
        float b = max(c.r, max(c.g, c.b));
        gl_FragColor = vec4(c * max(0.0, b - uThreshold) / max(b, 1e-5), 1.0);
      }`, { uThreshold: { value: 2.6 } });
    this.down = mat(/* glsl */ `void main() {
        vec3 c = vec3(0.0);
        for (int i = 0; i < 6; i++) c += texture2D(uTex, vUv + vec2((float(i) * 2.0 - 5.0) * uTexel.x * 1.25, 0.0)).rgb;
        gl_FragColor = vec4(c / 6.0, 1.0);
      }`, {});
    this.up = mat(/* glsl */ `uniform sampler2D uHigh;
      void main() { gl_FragColor = vec4(mix(texture2D(uHigh, vUv).rgb, texture2D(uTex, vUv).rgb, 0.72), 1.0); }`, { uHigh: { value: null } });
    for (let i = 0; i < levels; i++) this.rts.push(this.rt());
    for (let i = 0; i < levels - 1; i++) this.ups.push(this.rt());
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.pre);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }
  private rt() { return new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }); }
  get texture() { return this.ups[0].texture; }
  get materials() { return [this.pre, this.down, this.up]; }

  setSize(w: number, h: number) {
    this.rts.forEach((r, i) => r.setSize(Math.max(2, w >> (i + 1)), Math.max(1, h >> 2)));
    this.ups.forEach((r, i) => r.setSize(Math.max(2, w >> (i + 1)), Math.max(1, h >> 2)));
  }

  private pass(r: THREE.WebGLRenderer, m: THREE.ShaderMaterial, src: THREE.Texture, size: { width: number; height: number }, to: THREE.WebGLRenderTarget) {
    m.uniforms.uTex.value = src; (m.uniforms.uTexel.value as THREE.Vector2).set(1 / size.width, 1 / size.height);
    this.quad.material = m;
    r.setRenderTarget(to);
    r.render(this.scene, this.cam);
  }

  render(r: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget) {
    const prev = r.getRenderTarget(), n = this.levels;
    this.pass(r, this.pre, input.texture, this.rts[0], this.rts[0]);
    for (let i = 1; i < n; i++) this.pass(r, this.down, this.rts[i - 1].texture, this.rts[i - 1], this.rts[i]);
    let last = this.rts[n - 1];
    for (let i = n - 2; i >= 0; i--) { this.up.uniforms.uHigh.value = this.rts[i].texture; this.pass(r, this.up, last.texture, last, this.ups[i]); last = this.ups[i]; }
    r.setRenderTarget(prev);
  }

  dispose() { for (const t of [...this.rts, ...this.ups]) t.dispose(); for (const m of this.materials) m.dispose(); this.quad.geometry.dispose(); }
}

/**
 * Postprocesado de la tormenta: va en su propio pase, justo después de la escena, y solo existe mientras llueve. Tres partes que se
 * pueden apagar por separado (`refraction`, `reflections`, `streak`):
 *  - gotas en la lente, que refractan: cada una muestra la escena del revés, como las de verdad (MotoGP, Shawn Hargreaves);
 *  - charcos: Fresnel entre el fondo refractado y un reflejo por raymarching en pantalla; si el rayo no choca con nada, refleja las nubes;
 *  - bloom anamórfico.
 * La noche americana va en la gradación de color (STORM_GRADE en src/grade.ts): así todo el color se decide en un solo sitio.
 */
export class StormEffect extends Effect {
  refraction = 1; reflections = 1; streak = 1;
  private readonly streakFx: Streak;
  private readonly vp = new THREE.Matrix4();
  private readonly inv = new THREE.Matrix4();
  private get<T>(k: string) { return this.uniforms.get(k) as THREE.Uniform<T>; }

  constructor(private readonly cam: THREE.PerspectiveCamera, sky: SkyUniforms, steps: number, private readonly mobile: boolean) {
    super('StormEffect', /* glsl */ `
      uniform mat4 uVP, uInvVP;
      uniform vec3 uCam;
      uniform vec4 uWet, uWet2;
      uniform vec3 uParts;       // refracción, reflejos, raya anamórfica
      uniform sampler2D uStreak;
      ${SKY_GLSL}
      ${HASH_GLSL}
      ${RIPPLE_GLSL}
      #define SSR_STEPS ${steps}

      // gotas de la lente: rejilla con una gota por celda, que aparece, resbala un poco y se seca. Devuelve la normal (xy) y el grosor
      vec3 lensLayer(vec2 uv, float cells, float t, float amount) {
        vec2 p = uv * vec2(aspect, 1.0) * cells * (aspect < 1.0 ? 1.5 : 1.0), id = floor(p);
        vec3 h = stHash3(id + cells);
        float ph = t * (0.05 + 0.08 * h.z) + h.x * 9.0, n = floor(ph), life = ph - n;
        h = stHash3(id + cells + mod(n, 53.0) * 7.0);
        if (h.z > amount) return vec3(0.0);
        vec2 c = vec2(0.5 + (h.x - 0.5) * 0.5, 0.68 - 0.34 * life * life + (h.y - 0.5) * 0.2);
        vec2 d = fract(p) - c;
        d.y *= d.y > 0.0 ? 0.72 : 1.0;                           // forma de huevo: más fina por arriba
        float r = 0.07 + 0.15 * h.x * h.y + 0.05 * h.y, k = length(d) / r;
        float on = smoothstep(0.0, 0.04, life) * (1.0 - smoothstep(0.7, 1.0, life));
        if (k > 1.0) return vec3(0.0);
        return vec3(d / r, (1.0 - smoothstep(0.82, 1.0, k)) * on);
      }
      void mainUv(inout vec2 uv) {
        if (uParts.x <= 0.001) return;
        vec3 a = lensLayer(uv, 5.0, time, uParts.x * 0.2), b = lensLayer(uv + 0.37, 11.0, time, uParts.x * 0.16);
        vec3 l = a.z > b.z ? a : b;
        // el centro, donde va el personaje, queda despejado
        vec2 q = (uv - vec2(0.5, 0.45)) * vec2(1.0, 0.85);
        float k = l.z * smoothstep(0.2, 0.42, length(q));
        uv = clamp(uv - vec2(l.x / aspect, l.y) * k * 0.17, 0.002, 0.998);
      }

      vec3 worldAt(vec2 uv, float d) { vec4 p = uInvVP * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0); return p.xyz / p.w; }

      // raymarching en pantalla: se avanza por el rayo reflejado con pasos cada vez más largos hasta quedar detrás de algo, y se afina
      vec4 marchReflection(vec3 P, vec3 R, float jitter) {
        float s = 0.12, prev = 0.0;
        for (int i = 0; i < SSR_STEPS; i++) {
          float at = s * (1.0 + jitter * 0.28);
          vec4 c = uVP * vec4(P + R * at, 1.0);
          if (c.w <= 0.05) break;
          vec2 q = c.xy / c.w * 0.5 + 0.5;
          if (q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) break;
          float gap = c.w + getViewZ(readDepth(q));             // > 0: el rayo ha pasado por detrás
          if (gap > 0.0 && gap < 0.35 + at * 0.35) {
            float lo = prev, hi = at;
            for (int k = 0; k < 4; k++) {
              float m = (lo + hi) * 0.5;
              c = uVP * vec4(P + R * m, 1.0); q = c.xy / c.w * 0.5 + 0.5;
              if (c.w + getViewZ(readDepth(q)) > 0.0) hi = m; else lo = m;
            }
            vec2 e = smoothstep(vec2(0.0), vec2(0.08), q) * smoothstep(vec2(1.0), vec2(0.92), q);
            return vec4(texture2D(inputBuffer, q).rgb, e.x * e.y);
          }
          prev = at; s *= 1.32;
        }
        return vec4(0.0);
      }

      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        vec3 c = inputColor.rgb;
        float lens = step(1e-5, distance(uv, vUv));
        float puddle = inputColor.a - 1.0;
        if (puddle > 0.02 && uParts.y > 0.0) {
          vec3 P = worldAt(uv, depth), V = P - uCam; float dist = length(V); V /= dist;
          vec2 r = dist < 32.0 ? rainRipples(P.xz, uWet2.x, uWet.w) * (1.0 - smoothstep(12.0, 32.0, dist)) : vec2(0.0);
          r += (vec2(stNoise(P.xz * 1.7 + time * 0.6), stNoise(P.xz * 1.7 - time * 0.5 + 9.0)) - 0.5) * 0.035; // el viento riza el agua
          vec3 N = normalize(vec3(r.x * 0.3, 1.0, r.y * 0.3));
          vec3 R = reflect(V, N); R.y = max(R.y, 0.02);
          // fondo: se ve a través del agua, desplazado por las ondas (refracción) y teñido por el barro
          vec4 under = texture2D(inputBuffer, uv + N.xz * 0.14 / max(dist, 1.5));
          vec3 ground = (under.a > 1.0 ? under.rgb : c) * vec3(0.72, 0.78, 0.8);
          float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          vec4 hit = marchReflection(P + vec3(0.0, 0.02, 0.0), R, ign);
          vec3 refl = mix(stormSky(R), hit.rgb, hit.a);
          float F = 0.02 + 0.98 * pow(1.0 - max(dot(-V, N), 0.0), 5.0);
          F = clamp(F * 1.5 + 0.07, 0.0, 1.0);                  // algo por encima de lo físico: con la cámara alta casi no reflejaría
          c = mix(c, mix(ground, refl, F), min(puddle, 1.0) * uParts.y);
        }
        if (lens > 0.5) c *= 1.04;
        if (uParts.z > 0.0) c += texture2D(uStreak, vUv).rgb * vec3(0.42, 0.62, 1.0) * uParts.z;
        outputColor = vec4(c, lens > 0.5 ? 0.0 : min(inputColor.a, 1.0)); // sin contornos dentro de las gotas
      }`, {
      blendFunction: BlendFunction.SRC, attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['uVP', new THREE.Uniform(new THREE.Matrix4())], ['uInvVP', new THREE.Uniform(new THREE.Matrix4())], ['uCam', new THREE.Uniform(new THREE.Vector3())],
        ['uWet', new THREE.Uniform(wetA)], ['uWet2', new THREE.Uniform(wetB)], ['uParts', new THREE.Uniform(new THREE.Vector3())],
        ['uStreak', new THREE.Uniform(null)],
        ...Object.entries(sky) as [string, THREE.Uniform][],
      ]),
    });
    this.streakFx = new Streak(mobile ? 5 : 6);
    this.get('uStreak').value = this.streakFx.texture;
  }

  /** k: fuerza de la tormenta; rain: lluvia sobre la lente; flash: relámpago. */
  set(k: number, lensRain: number, flash: number) {
    // en móvil la raya solo se calcula mientras hay relámpago: son varios pases más
    const streak = this.streak * (this.mobile && flash < 0.02 ? 0 : k) * 2.4;
    this.get<THREE.Vector3>('uParts').value.set(this.refraction * lensRain, this.reflections, streak);
  }

  setSize(w: number, h: number) { this.streakFx.setSize(w, h); }

  update(renderer: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget) {
    const c = this.cam;
    this.vp.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
    this.inv.copy(this.vp).invert();
    this.get<THREE.Matrix4>('uVP').value.copy(this.vp); this.get<THREE.Matrix4>('uInvVP').value.copy(this.inv);
    this.get<THREE.Vector3>('uCam').value.copy(c.position);
    if (this.get<THREE.Vector3>('uParts').value.z > 0) this.streakFx.render(renderer, input);
  }

  dispose() { this.streakFx.dispose(); super.dispose(); }
}
