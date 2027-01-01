import * as THREE from 'three';
import type { SkyUniforms } from './clouds';
import { HASH_GLSL } from './glsl';

/**
 * Mapa de alturas visto desde arriba alrededor del jugador ("rain occlusion map"): lo primero que toca la lluvia al caer, sea suelo, tejado
 * o copa. Con él, ni las gotas atraviesan los techos ni las salpicaduras salen debajo de un árbol. Solo se rehace al alejarse unos metros.
 */
export class RainCover {
  readonly rect = new THREE.Vector4(0, 0, 60, 0); // centro x, z y lado (m)
  readonly target: THREE.WebGLRenderTarget;
  private readonly cam = new THREE.OrthographicCamera();
  private readonly mat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, uniforms: { uRect: { value: this.rect } },
    vertexShader: /* glsl */ `#include <common>
      #include <batching_pars_vertex>
      uniform vec4 uRect; varying float vY;
      void main() {
        #include <batching_vertex>
        vec4 p = vec4(position, 1.0);
        #ifdef USE_BATCHING
          p = batchingMatrix * p;
        #endif
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
        #endif
        p = modelMatrix * p; vY = p.y;
        gl_Position = vec4((p.xz - uRect.xy) / (uRect.z * 0.5), 1.0 - clamp((p.y + 10.0) / 50.0, 0.0, 1.0) * 2.0, 1.0);
      }`,
    fragmentShader: 'varying float vY; void main() { gl_FragColor = vec4(vY + 100.0, 0.0, 0.0, 1.0); }',
  });
  private stale = true;
  private age = 0;

  constructor(size: number, private readonly solids: (o: THREE.Object3D) => boolean) {
    this.target = new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  }

  invalidate() { this.stale = true; }

  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, x: number, z: number, dt: number) {
    this.age += dt;
    if (!this.stale && Math.hypot(x - this.rect.x, z - this.rect.y) < 9 && this.age < 20) return;
    this.stale = false; this.age = 0;
    this.rect.x = x; this.rect.y = z;
    const s = this.rect.z / 2, c = this.cam;
    c.left = -s; c.right = s; c.top = s; c.bottom = -s; c.near = 0.1; c.far = 60;
    c.position.set(x, 40, z); c.rotation.set(-Math.PI / 2, 0, 0); c.updateProjectionMatrix(); c.updateMatrixWorld();
    const hidden: THREE.Object3D[] = [];
    for (const o of scene.children) if (o.visible && !this.solids(o)) { o.visible = false; hidden.push(o); }
    const prev = renderer.getRenderTarget(), need = renderer.shadowMap.needsUpdate, clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    renderer.shadowMap.needsUpdate = false;
    scene.overrideMaterial = this.mat;
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 1);
    renderer.render(scene, c);
    scene.overrideMaterial = null;
    renderer.setRenderTarget(prev);
    renderer.setClearColor(clear, alpha);
    renderer.shadowMap.needsUpdate = need;
    for (const o of hidden) o.visible = true;
  }
}

const COVER_GLSL = /* glsl */ `
uniform sampler2D uTop; uniform vec4 uTopRect;
float topY(vec2 xz) {
  vec2 uv = (xz - uTopRect.xy) / uTopRect.z + 0.5;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
  return max(texture2D(uTop, uv).r - 100.0, 0.0);
}`;

const BOX = new THREE.Vector3(34, 20, 34);

/**
 * Lluvia por instancing: una sola llamada de dibujo para miles de gotas y nada que calcular en la CPU. Cada gota es una semilla fija; el vertex
 * shader la deja caer, la envuelve en una caja que acompaña a la cámara (el mundo se mueve, la gota no "viaja" contigo) y la estira a lo
 * largo de su velocidad lo que avanza en el tiempo de exposición. Una gota lejana mediría menos de un píxel: se ensancha hasta un píxel y
 * baja su opacidad en la misma proporción, y así la cortina del fondo no parpadea.
 * Cada gota refracta el cielo del revés: clara abajo y oscura arriba.
 */
export class RainStreaks {
  readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly u;

  constructor(private readonly max: number, cover: RainCover, sky: SkyUniforms) {
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    const seed = new Float32Array(max * 4);
    for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
    this.geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
    this.u = {
      uTop: { value: cover.target.texture }, uTopRect: { value: cover.rect }, uBox: { value: BOX }, uFall: { value: new THREE.Vector3() },
      uVel: { value: new THREE.Vector3(1.5, -9, 0.8) }, uPx: { value: 0.001 }, uRain: { value: 0 },
      uSkyHorizon: sky.uSkyHorizon, uFlash: sky.uFlash,
    };
    this.mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `attribute vec4 aSeed;
        uniform vec3 uBox, uFall, uVel; uniform float uPx, uRain;
        varying vec2 vQ; varying float vA;
        ${COVER_GLSL}
        void main() {
          vQ = position.xy; vA = 0.0;
          float k = 1.0 + floor(aSeed.w * 4.0) * 0.25;                 // cuatro velocidades: las gotas gordas caen antes
          vec3 p = mod(aSeed.xyz * uBox + uFall * k - cameraPosition + uBox * 0.5, uBox) - uBox * 0.5;
          float dist = length(p);
          vec3 w = p + cameraPosition;
          gl_Position = vec4(0.0, 0.0, 2.0, 1.0);                       // fuera de la pantalla si no se ve
          if (w.y < topY(w.xz) || dist < 0.6) return;
          vec3 v = uVel * k, dir = normalize(v);
          float width = 0.005 + 0.005 * aSeed.w, minW = dist * uPx * 0.7, wd = max(width, minW);
          float len = length(v) * (0.022 + 0.012 * aSeed.w);
          vec3 side = normalize(cross(dir, p / dist));
          w += side * position.x * wd - dir * position.y * len;
          vec2 e = abs(p.xz) / (uBox.xz * 0.5);
          vA = (width / wd) * smoothstep(0.6, 2.2, dist) * (1.0 - smoothstep(0.75, 1.0, max(e.x, e.y))) * (0.45 + 0.55 * aSeed.w);
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `uniform vec3 uSkyHorizon; uniform vec4 uFlash; varying vec2 vQ; varying float vA;
        void main() {
          float a = (1.0 - vQ.x * vQ.x) * smoothstep(0.0, 0.15, vQ.y) * (1.0 - smoothstep(0.35, 1.0, vQ.y));
          vec3 c = uSkyHorizon * mix(2.1, 1.1, vQ.y) + vec3(0.72, 0.82, 1.0) * uFlash.w * 0.55;
          gl_FragColor = vec4(c, min(a * vA * 1.1, 0.85));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 8; this.mesh.visible = false;
  }

  update(dt: number, rain: number, wind: THREE.Vector2, camera: THREE.PerspectiveCamera, heightPx: number) {
    const n = Math.round(this.max * Math.min(1, rain));
    this.geo.instanceCount = n; this.mesh.visible = n > 0;
    const v = this.u.uVel.value.set(wind.x, -9, wind.y), f = this.u.uFall.value;
    // se acumula lo recorrido y se envuelve a 4 cajas: vale para las cuatro velocidades y no pierde precisión con las horas
    f.addScaledVector(v, dt);
    f.set(f.x % (BOX.x * 4), f.y % (BOX.y * 4), f.z % (BOX.z * 4));
    this.u.uPx.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / Math.max(1, heightPx);
    this.u.uRain.value = rain;
  }
}

/** Impactos de la lluvia en lo que tenga debajo: una coronita de gotas por impacto, también por instancing y colocada con el mapa de alturas. */
export class RainSplashes {
  readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly u;

  constructor(private readonly max: number, cover: RainCover, sky: SkyUniforms) {
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    const seed = new Float32Array(max * 2);
    for (let i = 0; i < max; i++) { seed[i * 2] = i; seed[i * 2 + 1] = Math.random(); }
    this.geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 2));
    this.u = {
      uTop: { value: cover.target.texture }, uTopRect: { value: cover.rect }, uTime: { value: 0 }, uFocus: { value: new THREE.Vector3() },
      uSkyHorizon: sky.uSkyHorizon, uFlash: sky.uFlash,
    };
    this.mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `attribute vec2 aSeed; uniform float uTime; uniform vec3 uFocus;
        varying vec2 vQ; varying vec2 vLife;
        ${COVER_GLSL}
        ${HASH_GLSL}
        void main() {
          float ph = uTime * (2.3 + aSeed.y) + aSeed.y * 7.0, n = floor(ph);
          vec3 h = stHash3(vec2(aSeed.x, mod(n, 1021.0)));               // otro sitio en cada ciclo
          float r = 15.0 * sqrt(h.x), a = h.y * 6.2831853;
          vec2 xz = uFocus.xz + vec2(cos(a), sin(a)) * r;
          float y = topY(xz);
          vQ = position.xy; vLife = vec2(ph - n, h.z);
          gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
          if (y < 0.02 || y > uFocus.y + 6.0) return;                     // en el mar ya hay ondas
          vec3 w = vec3(xz.x, y + 0.01, xz.y), toCam = normalize(cameraPosition - w);
          vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
          float s = 0.07 + 0.07 * h.z;
          w += side * position.x * s + vec3(0.0, 1.0, 0.0) * position.y * s * 1.3;
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `uniform vec3 uSkyHorizon; uniform vec4 uFlash; varying vec2 vQ; varying vec2 vLife;
        void main() {
          float t = vLife.x * 1.6, a = 0.0;
          if (t > 1.0) discard;
          for (int i = 0; i < 5; i++) {                                   // cinco gotas en parábola, más abiertas las de fuera
            float k = (float(i) - 2.0) * 0.5 + (vLife.y - 0.5) * 0.3;
            vec2 c = vec2(k * t * 0.85, (1.25 - abs(k) * 0.45) * 2.6 * t * (1.0 - t));
            a = max(a, 1.0 - smoothstep(0.05, 0.12, distance(vQ, c)));
          }
          float base = (1.0 - smoothstep(0.0, 0.16, abs(length(vQ * vec2(1.0, 3.0)) - t * 0.8))) * 0.45;
          a = max(a, base) * (1.0 - t);
          if (a < 0.02) discard;
          gl_FragColor = vec4(uSkyHorizon * 2.0 + vec3(0.72, 0.82, 1.0) * uFlash.w * 0.4, a * 0.6);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 7; this.mesh.visible = false;
  }

  update(t: number, rain: number, focus: THREE.Vector3) {
    const n = Math.round(this.max * Math.min(1, rain));
    this.geo.instanceCount = n; this.mesh.visible = n > 0;
    this.u.uTime.value = t; this.u.uFocus.value.copy(focus);
  }
}
