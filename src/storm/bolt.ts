import * as THREE from 'three';

const MAX_SEG = 420;

/**
 * Rayo procedural: desplazamiento del punto medio con ramas. Cada tramo se parte por la mitad y el punto se aparta una fracción de su
 * longitud, así que hay quiebros grandes con otros pequeños dentro. Tres brillos, como en la simulación de Kim y Lin (UNC): canal principal,
 * ramas que nacen de él y ramitas casi invisibles.
 * Cada tramo es una cápsula orientada a la cámara con núcleo y halo; se mezclan con MAX y no sumando, para que las uniones no brillen de más.
 */
export class Bolt {
  readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly a: THREE.InstancedBufferAttribute;
  private readonly b: THREE.InstancedBufferAttribute;
  private n = 0;
  readonly u = { uRes: { value: new THREE.Vector2(1, 1) }, uMain: { value: 0 }, uBranch: { value: 0 }, uTip: { value: 1 } };

  constructor() {
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.a = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SEG * 4), 4); // principio y brillo
    this.b = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SEG * 4), 4); // final y avance (0 nube → 1 suelo)
    this.geo.setAttribute('aA', this.a); this.geo.setAttribute('aB', this.b);
    this.geo.instanceCount = 0;
    this.mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      uniforms: this.u, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      vertexShader: /* glsl */ `attribute vec4 aA, aB; uniform vec2 uRes; uniform float uMain, uBranch, uTip;
        varying vec2 vP; varying float vLen, vI, vR;
        void main() {
          vec4 a = projectionMatrix * viewMatrix * vec4(aA.xyz, 1.0), b = projectionMatrix * viewMatrix * vec4(aB.xyz, 1.0);
          float main_ = step(0.9, aA.w);
          vI = aA.w * mix(uBranch, uMain, main_) * step(aB.w, uTip);
          gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
          if (a.w < 0.1 || b.w < 0.1 || vI < 0.002) return;
          vec2 pa = a.xy / a.w * uRes * 0.5, pb = b.xy / b.w * uRes * 0.5;
          float scale = uRes.y / 900.0;
          vR = mix(7.0, 20.0, main_) * scale;
          vec2 d = pb - pa; vLen = length(d); d = vLen > 1e-3 ? d / vLen : vec2(0.0, 1.0);
          vP = vec2(mix(-vR, vLen + vR, position.x), position.y * vR);
          vec2 p = pa + d * vP.x + vec2(-d.y, d.x) * vP.y;
          vec4 c = mix(a, b, position.x);
          gl_Position = vec4(p / (uRes * 0.5) * c.w, c.z, c.w);
        }`,
      fragmentShader: /* glsl */ `varying vec2 vP; varying float vLen, vI, vR;
        void main() {
          float d = length(vec2(vP.x - clamp(vP.x, 0.0, vLen), vP.y)) / vR;
          float core = 1.0 - smoothstep(0.06, 0.13, d), halo = pow(max(1.0 - d, 0.0), 3.0);
          vec3 c = vec3(1.0, 0.98, 0.96) * core * 26.0 + vec3(0.45, 0.55, 1.0) * halo * 2.2;
          gl_FragColor = vec4(c * vI, 0.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.visible = false; this.mesh.renderOrder = 5;
  }

  private seg(p: THREE.Vector3, q: THREE.Vector3, lum: number, tip: number) {
    if (this.n >= MAX_SEG) return;
    const i = this.n++ * 4, A = this.a.array as Float32Array, B = this.b.array as Float32Array;
    A[i] = p.x; A[i + 1] = p.y; A[i + 2] = p.z; A[i + 3] = lum;
    B[i] = q.x; B[i + 1] = q.y; B[i + 2] = q.z; B[i + 3] = tip;
  }

  /** Genera un rayo nuevo entre la nube y el suelo. */
  strike(from: THREE.Vector3, to: THREE.Vector3) {
    this.n = 0;
    const top = from.y, span = Math.max(1, from.y - to.y);
    const jag = (p: THREE.Vector3, q: THREE.Vector3, k: number) => {
      const len = p.distanceTo(q), m = p.clone().lerp(q, 0.42 + Math.random() * 0.16);
      const r = () => (Math.random() + Math.random() - 1) * len * k;
      m.x += r(); m.z += r(); m.y += r() * 0.35;
      return m;
    };
    const grow = (p: THREE.Vector3, q: THREE.Vector3, depth: number, lum: number, level: number) => {
      if (depth === 0) { this.seg(p, q, lum, Math.min(1, (top - q.y) / span)); return; }
      const m = jag(p, q, level === 0 ? 0.17 : 0.22);
      // las ramas salen hacia delante (15–40°) y son más cortas; más cerca de la nube hay más
      if (level < 2 && depth >= 2 && depth <= 5 && Math.random() < (level === 0 ? 0.3 : 0.24)) {
        const d = q.clone().sub(p), ang = (0.26 + Math.random() * 0.44) * (Math.random() < 0.5 ? -1 : 1);
        d.applyAxisAngle(new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.4, Math.random() - 0.5).normalize(), ang).multiplyScalar(0.7 + Math.random() * 1.1);
        d.y = -Math.abs(d.y);
        const end = m.clone().add(d);
        if (end.y > to.y + 8) grow(m, end, depth - 1, level === 0 ? 0.34 : 0.11, level + 1);
      }
      grow(p, m, depth - 1, lum, level);
      grow(m, q, depth - 1, lum, level);
    };
    grow(from, to, 7, 1, 0);
    this.geo.instanceCount = this.n;
    this.a.needsUpdate = this.b.needsUpdate = true;
  }
}
