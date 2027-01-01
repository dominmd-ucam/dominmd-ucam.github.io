import * as THREE from 'three';
import type { SkyUniforms } from './clouds';

/**
 * Agua que levantan los pies al correr: la misma idea que el agua que escupen las ruedas de un coche, repartida por pisada.
 * Partículas balísticas resueltas en la GPU: al nacer se guarda de dónde sale, con qué velocidad y cuándo, y el vertex shader calcula
 * dónde está. La CPU solo escribe al pisar. Dos tipos: gotas (estiradas según su velocidad) y neblina (grande, tenue, se frena con el aire).
 */
export class Spray {
  readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly p: THREE.InstancedBufferAttribute;
  private readonly v: THREE.InstancedBufferAttribute;
  private i = 0;
  private until = -1;
  private readonly u;

  constructor(private readonly max: number, sky: SkyUniforms) {
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.p = new THREE.InstancedBufferAttribute(new Float32Array(max * 4).fill(-99), 4); // origen e instante
    this.v = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4); // velocidad y tamaño (negativo = neblina)
    this.p.setUsage(THREE.DynamicDrawUsage); this.v.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('aP', this.p); this.geo.setAttribute('aV', this.v);
    this.geo.instanceCount = max;
    this.u = { uTime: { value: 0 }, uSkyHorizon: sky.uSkyHorizon, uFlash: sky.uFlash };
    this.mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `attribute vec4 aP, aV; uniform float uTime; varying vec2 vQ; varying vec2 vK;
        void main() {
          float t = uTime - aP.w, mist = step(aV.w, 0.0), life = mix(0.62, 0.8, mist);
          vQ = position.xy; vK = vec2(0.0, mist);
          gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
          if (t < 0.0 || t > life) return;
          float drag = mix(1.2, 5.0, mist), e = (1.0 - exp(-drag * t)) / drag, g = mix(9.8, 0.6, mist);
          vec3 w = aP.xyz + aV.xyz * e - vec3(0.0, 0.5 * g * t * t, 0.0);
          if (w.y < aP.y - 0.06) return;
          vec3 vel = aV.xyz * exp(-drag * t) - vec3(0.0, g * t, 0.0);
          float u = t / life;
          vK.x = mix(1.0 - u * u, (1.0 - u) * smoothstep(0.0, 0.12, u), mist);
          vec3 eye = normalize(cameraPosition - w);
          vec3 along = mix(normalize(vel + 1e-4), vec3(0.0, 1.0, 0.0), mist), side = normalize(cross(along, eye));
          if (mist > 0.5) along = cross(eye, side);
          float s = abs(aV.w) * mix(1.0, 0.5 + 1.6 * u, mist);
          w += side * position.x * s + along * position.y * (s + (1.0 - mist) * length(vel) * 0.011);
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `uniform vec3 uSkyHorizon; uniform vec4 uFlash; varying vec2 vQ; varying vec2 vK;
        void main() {
          float r = dot(vQ, vQ);
          if (r > 1.0) discard;
          float a = vK.y > 0.5 ? (1.0 - r) * (1.0 - r) * 0.13 : (1.0 - r * r) * 0.72;
          // la gota hace de lente: clara abajo (cielo del revés) y oscura arriba
          vec3 c = uSkyHorizon * (vK.y > 0.5 ? 1.5 : mix(2.3, 1.0, vQ.y * 0.5 + 0.5)) + vec3(0.72, 0.82, 1.0) * uFlash.w * 0.5;
          gl_FragColor = vec4(c, a * vK.x);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 7;
  }

  private add(t: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number) {
    const i = (this.i++ % this.max) * 4, P = this.p.array as Float32Array, V = this.v.array as Float32Array;
    P[i] = x; P[i + 1] = y; P[i + 2] = z; P[i + 3] = t;
    V[i] = vx; V[i + 1] = vy; V[i + 2] = vz; V[i + 3] = size;
  }

  /**
   * Una pisada en (x, y, z) yendo a (vx, vz) m/s. `water` 0–1: suelo mojado → charco. El pie empuja el agua hacia atrás y a los lados;
   * al caer de un salto (`power` > 0) sale en corona.
   */
  step(t: number, x: number, y: number, z: number, vx: number, vz: number, water: number, power = 0) {
    const sp = Math.hypot(vx, vz), k = water * Math.min(1, Math.max(power, sp / 9));
    if (k < 0.04) return;
    const dx = sp > 0.1 ? vx / sp : 0, dz = sp > 0.1 ? vz / sp : 1, n = Math.round(3 + 15 * k);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, out = (0.4 + Math.random() * 1.1) * (0.5 + k + power), back = power > 0 ? 0 : (0.1 + Math.random() * 0.32) * sp;
      this.add(t + Math.random() * 0.03, x + Math.cos(a) * 0.08, y + 0.03, z + Math.sin(a) * 0.08,
        Math.cos(a) * out - dx * back, (0.9 + Math.random() * 1.9) * (0.45 + k * 0.8), Math.sin(a) * out - dz * back, 0.008 + Math.random() * 0.014);
    }
    for (let i = 0, m = Math.round(3 * k); i < m; i++) this.add(t, x, y + 0.06, z, (Math.random() - 0.5) * 0.9 - dx * sp * 0.25, 0.5 + Math.random() * 0.5, (Math.random() - 0.5) * 0.9 - dz * sp * 0.25, -(0.1 + Math.random() * 0.12));
    this.p.needsUpdate = this.v.needsUpdate = true;
    this.until = t + 1;
  }

  update(t: number) { this.u.uTime.value = t; this.mesh.visible = t < this.until; }
}
