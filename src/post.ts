import * as THREE from 'three';
import { BloomEffect, Effect, EffectAttribute, EffectComposer, EffectPass, FXAAEffect, RenderPass, SMAAEffect, ToneMappingEffect, ToneMappingMode, VignetteEffect } from 'postprocessing';
import type { Quality } from './quality';
import { GodRaysEffect } from './godrays';
import { DAWN_GRADE, LOGC, LUT_SIZE, bakeGrade, type Grade } from './grade';
import { GlowSet } from './glow';
import { StormEffect } from './storm/post';
import type { SkyUniforms } from './storm/clouds';

/** Multiplica el color por una exposición ajustable (el ciclo día/noche la mueve). */
class ExposureEffect extends Effect {
  constructor() {
    super('ExposureEffect', 'uniform float exposure; void mainImage(const in vec4 i, const in vec2 uv, out vec4 o){ o = vec4(i.rgb * exposure, i.a); }',
      { uniforms: new Map<string, THREE.Uniform>([['exposure', new THREE.Uniform(0.6)]]) });
  }
  set exposure(v: number) { (this.uniforms.get('exposure') as THREE.Uniform).value = v; }
}

/**
 * Contornos de dibujo animado a partir de la profundidad (sin pasadas de geometría extra).
 * Se usa la laplaciana de 1/z: en una superficie plana 1/z varía de forma lineal en pantalla y da 0, así que solo
 * aparecen las siluetas y los pliegues convexos, y la línea cae del lado del objeto cercano.
 * La línea no es negra: oscurece y enfría el color de debajo (más suave, como en BotW). Se desvanece con la distancia
 * y no se dibuja sobre la hierba (que escribe alfa 0), que si no se llenaría de ruido.
 */
class InkEffect extends Effect {
  constructor() {
    super('InkEffect', /* glsl */ `
      uniform float strength;
      float invZ(const in vec2 uv) { return -1.0 / getViewZ(readDepth(uv)); }
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        outputColor = vec4(inputColor.rgb, 1.0);
        if (depth >= 1.0 || inputColor.a < 0.5) return;
        float w0 = -1.0 / getViewZ(depth);
        vec2 o = texelSize * max(1.0, resolution.y / 900.0); // mismo grosor aparente a cualquier resolución (antes, en 2K o 4K era un hilo)
        float lx = 2.0 * w0 - invZ(uv + vec2(o.x, 0.0)) - invZ(uv - vec2(o.x, 0.0));
        float ly = 2.0 * w0 - invZ(uv + vec2(0.0, o.y)) - invZ(uv - vec2(0.0, o.y));
        float z0 = 1.0 / w0;
        float edge = smoothstep(0.035, 0.17, max(lx, ly) / w0) * (1.0 - smoothstep(22.0, 60.0, z0));
        outputColor.rgb = mix(inputColor.rgb, inputColor.rgb * vec3(0.3, 0.28, 0.38), edge * strength);
      }`, { attributes: EffectAttribute.DEPTH, uniforms: new Map<string, THREE.Uniform>([['strength', new THREE.Uniform(0.85)]]) });
  }
}

/**
 * Perspectiva aérea (BotW): lo lejano se funde con el azul del horizonte según la profundidad, antes de los contornos.
 * Más suave que la niebla y solo en la lejanía: las montañas y los bosques del fondo se ven azulados, como en Hyrule.
 */
class AerialEffect extends Effect {
  constructor(strength: number) {
    super('AerialEffect', /* glsl */ `
      uniform vec3 haze;
      uniform float strength;
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        outputColor = inputColor;
        if (depth >= 1.0) return;
        float z = -getViewZ(depth);
        float k = smoothstep(35.0, 260.0, z) * strength;
        outputColor.rgb = mix(inputColor.rgb, haze, k);
      }`, { attributes: EffectAttribute.DEPTH, uniforms: new Map<string, THREE.Uniform>([['haze', new THREE.Uniform(new THREE.Color('#9fc7e6'))], ['strength', new THREE.Uniform(strength)]]) });
  }
  set color(c: THREE.Color) { (this.uniforms.get('haze') as THREE.Uniform).value = c; }
}

/**
 * Color final en una sola lectura de LUT (ver grade.ts): tone mapping ACES, saturación, tonos partidos y contraste.
 * Con `mix` > 0 se funde con el LUT de otro ambiente (noche, tormenta).
 */
class GradeEffect extends Effect {
  constructor() {
    super('GradeEffect', /* glsl */ `
      uniform sampler3D lutA;
      uniform sampler3D lutB;
      uniform float mood;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec3 v = ${LOGC.c} * log(${LOGC.a} * max(inputColor.rgb, 0.0) + ${LOGC.b}) * 0.4342944819 + ${LOGC.d}; // LogC
        v = clamp(v, 0.0, 1.0) * ${((LUT_SIZE - 1) / LUT_SIZE).toFixed(6)} + ${(0.5 / LUT_SIZE).toFixed(6)};
        vec3 c = texture(lutA, v).rgb;
        if (mood > 0.0) c = mix(c, texture(lutB, v).rgb, mood);
        outputColor = vec4(pow(c, vec3(2.2)), inputColor.a);
      }`, { uniforms: new Map<string, THREE.Uniform>([['lutA', new THREE.Uniform(bakeGrade(DAWN_GRADE))], ['lutB', new THREE.Uniform(null)], ['mood', new THREE.Uniform(0)]]) });
  }
  private u(k: string) { return this.uniforms.get(k) as THREE.Uniform; }
  private moodGrade: Grade | null = null;
  setBase(g: Grade) { bakeGrade(g, this.u('lutA').value as THREE.Data3DTexture); }
  setMood(g: Grade | null, k: number) {
    if (g && g !== this.moodGrade) { this.u('lutB').value = bakeGrade(g, (this.u('lutB').value as THREE.Data3DTexture | null) ?? undefined); this.moodGrade = g; }
    this.u('mood').value = this.moodGrade ? k : 0;
  }
  dispose() { this.u('lutA').value?.dispose(); this.u('lutB').value?.dispose(); super.dispose(); }
}

/** Halo volumétrico de las luces pequeñas (ver glow.ts): integral exacta de la luz en el aire, cortada en la profundidad de la escena. */
class GlowEffect extends Effect {
  private readonly set: GlowSet;
  constructor(private readonly cam: THREE.PerspectiveCamera, max: number) {
    const set = new GlowSet(max);
    super('GlowEffect', /* glsl */ `
      uniform vec4 gPos[${max}];
      uniform vec3 gColor[${max}];
      uniform vec2 gTan;
      uniform int gCount;
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        outputColor = inputColor;
        if (gCount == 0) return;
        vec3 ray = vec3((uv * 2.0 - 1.0) * gTan, -1.0);
        float len = length(ray);
        vec3 rd = ray / len;
        float far = -getViewZ(depth) * len;
        vec3 sum = vec3(0.0);
        for (int i = 0; i < ${max}; i++) {
          if (i >= gCount) break;
          vec3 L = gPos[i].xyz;
          float along = dot(L, rd), h2 = dot(L, L) - along * along, r = gPos[i].w;
          if (h2 > r * r) continue;
          float h = sqrt(h2 + 0.01);                                   // 10 cm de fuente: sin esto el centro sería infinito
          float a = (atan((far - along) / h) + atan(along / h)) / h;   // de la cámara a lo primero que tapa
          float w = 1.0 - sqrt(h2) / r;
          sum += gColor[i] * a * w * w;
        }
        outputColor.rgb += sum;
      }`, { attributes: EffectAttribute.DEPTH, uniforms: new Map<string, THREE.Uniform>([['gPos', new THREE.Uniform(set.pos)], ['gColor', new THREE.Uniform(set.color)], ['gTan', new THREE.Uniform(set.tan)], ['gCount', new THREE.Uniform(0)]]) });
    this.set = set;
  }
  update() { this.set.update(this.cam); (this.uniforms.get('gCount') as THREE.Uniform).value = this.set.active; }
}

/**
 * Bloom solo de lo que emite luz. El umbral se mide en el canal más alto y no en la luminancia: un violeta o un azul puros tienen
 * poca luminancia y nunca llegaban a brillar. El rojo y el verde pesan menos porque el sol es anaranjado: la madera clara al sol
 * pasa de 3 en rojo sin emitir nada. Además se limita el valor (al estilo de la media de Karis) para que un píxel
 * suelto muy brillante, como un destello del agua, no parpadee en todo el halo.
 */
function emissiveBloom(): BloomEffect {
  const b = new BloomEffect({ intensity: 0.55, luminanceThreshold: 2.4, luminanceSmoothing: 0.9, mipmapBlur: true, radius: 0.72 });
  const m = b.luminanceMaterial, from = 'float l=luminance(texel.rgb);';
  if (m.fragmentShader.includes(from)) m.fragmentShader = m.fragmentShader.replace(from, 'float l=max(max(texel.r*0.55,texel.g*0.9),texel.b);texel.rgb*=min(1.0,6.0/max(l,1e-4));');
  return b;
}

export interface Post {
  render(dt: number): void;
  setSize(w: number, h: number): void;
  setExposure(v: number): void;
  /** activa o desactiva bloom, viñeta y antialiasing (a nivel bajo siempre está desactivado) */
  setEnabled(on: boolean): void;
  /** dirección hacia el sol para los rayos de luz (se guarda la referencia: basta llamarlo una vez) */
  setSun(dir: THREE.Vector3): void;
  /** color del horizonte para la perspectiva aérea (se guarda la referencia) */
  setHaze?(c: THREE.Color): void;
  /** gradación de color de la isla (se vuelve a hornear el LUT: no llamarlo cada fotograma) */
  setGrade?(g: Grade): void;
  /** funde hacia la gradación de otro ambiente (noche, tormenta): `k` de 0 a 1, se puede mover cada fotograma */
  setMood?(g: Grade | null, k: number): void;
  /** tormenta (src/storm): crea su pase, lo compila antes de que llegue, lo regula y dice si está dibujando. Solo WebGL en calidad media o más */
  attachStorm?(sky: SkyUniforms): void;
  warmStorm?(): Promise<unknown>;
  setStorm?(k: number, lensRain: number, flash: number): void;
  stormActive?(): boolean;
  storm?: StormEffect | null;
  /** efectos ajustables en vivo (solo niveles medio/alto) */
  fx?: { bloom: BloomEffect; vignette: VignetteEffect; ink: Effect };
}

/** Nivel bajo: render directo con el tone mapping nativo. Medio/alto: contornos, bloom, viñeta y SMAA. */
export function createPost(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, q: Quality): Post {
  if (q.tier === 'low') {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    return {
      render: () => renderer.render(scene, camera),
      setSize: () => {},
      setExposure: (v) => { renderer.toneMappingExposure = v; },
      setEnabled: () => {},
      setSun: () => {},
    };
  }
  const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 0 });
  composer.addPass(new RenderPass(scene, camera));
  const ink = new InkEffect(); // va primero: así lee el color y el alfa de la escena tal cual salen del render
  const exposure = new ExposureEffect();
  const bloom = emissiveBloom();
  const glow = new GlowEffect(camera, q.mobile ? 4 : 8);
  const grade = new GradeEffect();
  const vignette = new VignetteEffect({ offset: 0.35, darkness: 0.28 });
  // rayos de sol entre los árboles: solo en escritorio (en móvil es otra máscara y 32 lecturas de textura por píxel)
  const rays = q.mobile ? null : new GodRaysEffect(camera, q.tier === 'high' ? 40 : 28);
  const aerial = new AerialEffect(q.ultra ? 0.5 : q.tier === 'high' ? 0.42 : 0.32);
  composer.addPass(new EffectPass(camera, aerial, ink, ...(rays ? [rays] : []), glow, exposure, bloom, grade, vignette));
  // en móvil la densidad de píxeles ya disimula los dientes de sierra: el SMAA es un pase de pantalla completa más (tres, con sus texturas de búsqueda)
  // en móvil, FXAA: una sola pasada, que quita la mayor parte del parpadeo de bordes finos
  composer.addPass(new EffectPass(camera, q.mobile ? new FXAAEffect() : new SMAAEffect()));
  let enabled = true, expo = 0.5;
  let storm: StormEffect | null = null, stormPass: EffectPass | null = null;
  return {
    get storm() { return storm; },
    attachStorm: (sky) => {
      storm = new StormEffect(camera, sky, q.mobile ? 14 : q.tier === 'high' ? 26 : 20, q.mobile);
      stormPass = new EffectPass(camera, storm);
      stormPass.enabled = false; // en calma no cuesta nada
      composer.addPass(stormPass, 1); // justo después de la escena: lee el color y el alfa (marca de los charcos) sin tocar
    },
    warmStorm: () => {
      if (!stormPass) return Promise.resolve();
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(composer.inputBuffer);
      const job = renderer.compileAsync((stormPass as unknown as { scene: THREE.Scene }).scene, camera);
      renderer.setRenderTarget(prev);
      return job;
    },
    setStorm: (k, lensRain, flash) => { if (!storm || !stormPass) return; stormPass.enabled = k > 0; storm.set(k, lensRain, flash); },
    stormActive: () => enabled && !!stormPass?.enabled,
    render: (dt) => {
      if (enabled) { renderer.toneMapping = THREE.NoToneMapping; composer.render(dt); }
      else { renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = expo * 1.1; renderer.render(scene, camera); }
    },
    setSize: (w, h) => composer.setSize(w, h, false),
    setExposure: (v) => { expo = v; exposure.exposure = v; },
    setEnabled: (on) => { enabled = on; },
    setSun: (dir) => { if (rays) rays.sunDir = dir; },
    setHaze: (c) => { aerial.color = c; },
    setGrade: (g) => grade.setBase(g),
    setMood: (g, k) => grade.setMood(g, k),
    fx: { bloom, vignette, ink },
  };
}

/** Otra escena en el mismo lienzo: antialiasing por multimuestreo y el mismo tone mapping, sin el resto de efectos de la isla. */
export function createView(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, q: Quality) {
  let composer: EffectComposer | null = null;
  if (q.tier !== 'low') { // en nivel bajo el lienzo ya lleva antialiasing
    composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 4 });
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(new EffectPass(camera, new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC })));
  }
  return {
    render: () => {
      const tone = renderer.toneMapping, expo = renderer.toneMappingExposure;
      renderer.toneMapping = composer ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1;
      if (composer) composer.render(0); else renderer.render(scene, camera);
      renderer.toneMapping = tone; renderer.toneMappingExposure = expo;
    },
    setSize: (w: number, h: number) => composer?.setSize(w, h, false),
  };
}
