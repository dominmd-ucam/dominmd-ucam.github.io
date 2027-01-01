import * as THREE from 'three';

/**
 * Reflejo plano (planar reflection) del mar: la escena se dibuja otra vez desde una cámara reflejada en y = 0 y el agua la lee en
 * espacio de pantalla, desplazada por la normal de las olas.
 *  - Plano cercano oblicuo (Lengyel): recorta exactamente lo que hay bajo el agua, sin planos de recorte en los materiales.
 *  - El coste depende de lo que se dibuja, no de los píxeles: va a media resolución, sin hierba ni sombras nuevas, a 30 Hz y solo
 *    cerca de la orilla. Tierra adentro el mar casi no se ve: el reflejo se funde con el color del cielo y deja de dibujarse.
 */
export class SeaReflection {
  readonly target: THREE.WebGLRenderTarget;
  /** del mundo a coordenadas de la textura del reflejo */
  readonly matrix = new THREE.Matrix4();
  private readonly cam = new THREE.PerspectiveCamera();
  private readonly plane = new THREE.Plane();
  private readonly cp = new THREE.Vector4();
  private readonly qv = new THREE.Vector4();
  private readonly look = new THREE.Vector3();
  private readonly size = new THREE.Vector2();

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly scale: number, private readonly hide: THREE.Object3D[]) {
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  }

  /** 0 tierra adentro, 1 en la orilla o en el agua */
  strength = 0;
  enabled = true;
  private odd = false;

  /** `shore`: metros que faltan para la orilla (negativo en el agua). */
  update(scene: THREE.Scene, camera: THREE.PerspectiveCamera, shore: number, uniformSets: Record<string, THREE.IUniform>[]) {
    this.strength = this.enabled ? 1 - THREE.MathUtils.smoothstep(shore, 24, 36) : 0;
    for (const u of uniformSets) u.uReflK.value = this.strength;
    if (!this.strength) { this.odd = false; return; }
    if (!(this.odd = !this.odd)) return;
    this.draw(scene, camera);
    for (const u of uniformSets) { u.uRefl.value = this.target.texture; (u.uReflM.value as THREE.Matrix4).copy(this.matrix); }
  }

  private draw(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const r = this.renderer, t = this.target, c = this.cam;
    r.getDrawingBufferSize(this.size).multiplyScalar(this.scale).floor();
    if (t.width !== this.size.x || t.height !== this.size.y) t.setSize(Math.max(1, this.size.x), Math.max(1, this.size.y));
    // cámara reflejada: posición y dirección con la y invertida
    camera.updateMatrixWorld();
    c.position.copy(camera.position).setY(-camera.position.y);
    camera.getWorldDirection(this.look); this.look.y *= -1;
    c.up.set(0, 1, 0);
    c.lookAt(this.look.add(c.position));
    c.projectionMatrix.copy(camera.projectionMatrix);
    c.updateMatrixWorld();
    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
    // plano cercano oblicuo sobre el agua (Lengyel, «Oblique View Frustum Depth Projection and Clipping»)
    this.plane.set(new THREE.Vector3(0, 1, 0), 0.05).applyMatrix4(c.matrixWorldInverse);
    const cp = this.cp.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant), p = c.projectionMatrix, e = p.elements, q = this.qv;
    q.set((Math.sign(cp.x) + e[8]) / e[0], (Math.sign(cp.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    cp.multiplyScalar(2 / cp.dot(q));
    e[2] = cp.x; e[6] = cp.y; e[10] = cp.z + 1; e[14] = cp.w;
    c.projectionMatrixInverse.copy(p).invert();

    const was = this.hide.map((o) => o.visible), shadow = r.shadowMap.needsUpdate, prev = r.getRenderTarget(), tm = r.toneMapping;
    for (const o of this.hide) o.visible = false;
    r.shadowMap.needsUpdate = false; r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(t); r.clear(); r.render(scene, c);
    r.setRenderTarget(prev);
    r.shadowMap.needsUpdate = shadow; r.toneMapping = tm;
    this.hide.forEach((o, i) => { o.visible = was[i]; });
  }
}
