import * as THREE from 'three';
import { loadGLTF } from '../assets/loader';
import { heightAt } from './terrain';
import type { Obstacle } from './props';
import { ClipBlender, naturalSpeed } from './clipBlend';

/*
 * Robot "Claude" (Claudito): cubo blanco con pantalla OLED plana por cara (ojos y sonrisa naranjas de píxeles) y tres botones, también blancos, en un costado.
 * El modelo, su esqueleto (hombro, codo, muñeca, cadera, rodilla y tobillo) e Idle/Walk/Wave los construye scripts/build-robot.mjs
 * a partir del diseño de Domingo. La cara se pinta encima en un lienzo para que parpadee y cambie de gesto.
 * Pasea cerca de su sitio y saluda cuando te acercas.
 */

const URL = `${import.meta.env.BASE_URL}models/characters/robot.glb`;
/** velocidad al andar (m/s); el clip Walk se acelera o frena para que a esta velocidad los pies no patinen */
const SPEED = 0.9;
/** giro sin andar: empieza a girarse cuando le falta más que esto (rad) y para al quedar de frente; mientras, da pasitos */
const TURN_START = 0.55, TURN_STOP = 0.06;

type Face = 'calm' | 'blink' | 'happy';

/** Cara de píxeles: 32 × 24 en naranja, sobre fondo transparente (el negro es el cristal del propio modelo). */
function drawFace(g: CanvasRenderingContext2D, face: Face) {
  g.clearRect(0, 0, 32, 24);
  g.fillStyle = '#ff8a2a';
  if (face === 'calm') { g.fillRect(8, 7, 4, 6); g.fillRect(20, 7, 4, 6); }
  else if (face === 'blink') { g.fillRect(7, 11, 6, 2); g.fillRect(19, 11, 6, 2); }
  else { // ojos en ^
    for (const ox of [7, 19]) { g.fillRect(ox, 10, 2, 2); g.fillRect(ox + 2, 8, 2, 2); g.fillRect(ox + 4, 10, 2, 2); }
  }
  // sonrisa
  g.fillRect(12, 16, 8, 2); g.fillRect(10, 14, 2, 2); g.fillRect(20, 14, 2, 2);
}

export class Robot {
  readonly group = new THREE.Group();
  private clips: ClipBlender | null = null;
  /** velocidad a la que el clip Walk no patina, medida al cargar */
  private walkSpeed = SPEED;
  private turning = false;
  private faceCtx: CanvasRenderingContext2D | null = null;
  private faceTex: THREE.CanvasTexture | null = null;
  private face: Face = 'calm';
  private target = new THREE.Vector2();
  private waitT = 2;
  private waveT = 0;
  private nextBlink = 2;
  private greeted = false;
  private readonly body: Obstacle;
  /**
   * El jugador choca con él. Durante una repetición o el paseo guiado no: el robot pasea a su aire (no va a paso fijo ni
   * se graba), así que chocar con él haría que la repetición se apartase de lo grabado. Él ya se aparta del jugador.
   */
  set solid(v: boolean) { this.body.ghost = !v; } // aquí y no en update: hasta que carga el modelo, update no hace nada

  constructor(scene: THREE.Scene, private obstacles: Obstacle[], private home: [number, number], private range = 4) {
    this.group.position.set(home[0], heightAt(home[0], home[1]), home[1]);
    this.target.set(home[0], home[1]);
    this.body = { x: home[0], z: home[1], r: 0.35 };
    obstacles.push(this.body); // el jugador choca con él (se actualiza al moverse)
    scene.add(this.group);
  }

  async load() {
    const gltf = await loadGLTF(URL);
    const root = gltf.scene;
    root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false; } });
    this.group.add(root);
    root.updateMatrixWorld(true);
    const body = root.getObjectByName('body');
    if (body) this.decorate(root, body);
    const walk = gltf.animations.find((c) => c.name === 'Walk');
    const feet = ['footL', 'footR'].map((n) => root.getObjectByName(n)).filter((o): o is THREE.Object3D => !!o);
    if (walk) this.walkSpeed = naturalSpeed(root, walk, feet) || SPEED;
    const mixer = new THREE.AnimationMixer(root), actions: Record<string, THREE.AnimationAction> = {};
    for (const clip of gltf.animations) actions[clip.name] = mixer.clipAction(clip);
    actions.Wave?.setLoop(THREE.LoopOnce, 1);
    if (actions.Walk) actions.Walk.timeScale = SPEED / this.walkSpeed;
    this.clips = new ClipBlender(mixer, actions);
    this.clips.play('Idle');
  }

  /** Pantalla con cara animada (medidas de scripts/build-robot.mjs, en metros). */
  private decorate(root: THREE.Object3D, body: THREE.Object3D) {
    const c = document.createElement('canvas'); c.width = 32; c.height = 24;
    this.faceCtx = c.getContext('2d')!;
    drawFace(this.faceCtx, 'calm');
    this.faceTex = new THREE.CanvasTexture(c);
    this.faceTex.magFilter = THREE.NearestFilter; this.faceTex.minFilter = THREE.NearestFilter; this.faceTex.colorSpace = THREE.SRGBColorSpace;
    // un poco por encima de 1: con bloom, la pantalla brilla
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.405), new THREE.MeshBasicMaterial({ map: this.faceTex, color: new THREE.Color(1.35, 1.35, 1.35), toneMapped: false, transparent: true, depthWrite: false }));
    screen.position.set(0, 0.655, 0.2345); // justo delante del cristal (z 0.233)
    root.add(screen); screen.updateMatrixWorld(true); body.attach(screen); // colgada del hueso del cuerpo: se mueve con él
  }

  private play(name: string, fade = 0.25) { this.clips?.play(name, fade); }

  private setFace(f: Face) {
    if (f === this.face || !this.faceCtx || !this.faceTex) return;
    this.face = f; drawFace(this.faceCtx, f); this.faceTex.needsUpdate = true;
  }

  private pickTarget() {
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2, r = 1 + Math.random() * this.range;
      const x = this.home[0] + Math.cos(a) * r, z = this.home[1] + Math.sin(a) * r;
      if (this.obstacles.some((o) => o !== this.body && Math.hypot(o.x - x, o.z - z) < o.r + 0.6)) continue;
      this.target.set(x, z); return;
    }
  }

  /** Gira hacia `face`: andando, siempre; parado, a golpes (con pasitos) para que los pies no resbalen girando en el sitio. */
  private turnTo(face: number, dt: number, walking: boolean) {
    const diff = Math.atan2(Math.sin(face - this.group.rotation.y), Math.cos(face - this.group.rotation.y));
    if (!walking) {
      if (!this.turning && Math.abs(diff) > TURN_START) this.turning = true;
      else if (this.turning && Math.abs(diff) < TURN_STOP) this.turning = false;
      if (!this.turning) return;
      // parado gira a 3 rad/s como mucho: un giro en el sitio rápido arrastra los pies
      this.group.rotation.y += THREE.MathUtils.clamp(diff * Math.min(1, dt * 6), -3 * dt, 3 * dt);
      return;
    }
    this.turning = false;
    this.group.rotation.y += diff * Math.min(1, dt * 6);
  }

  update(dt: number, t: number, player: THREE.Vector3) {
    if (!this.clips) return;
    const p = this.group.position;
    const toPlayer = Math.hypot(player.x - p.x, player.z - p.z);
    // saluda al acercarte (y otra vez si te vas lejos y vuelves)
    if (toPlayer > 9) this.greeted = false;
    if (!this.greeted && toPlayer < 4) { this.greeted = true; this.waveT = 2.6; this.clips.play('Wave', 0.2, true); }
    let face: number | null = null, walking = false;
    if (this.waveT > 0) {
      this.waveT -= dt;
      this.play('Wave', 0.2);
      face = Math.atan2(player.x - p.x, player.z - p.z);
    } else if (toPlayer < 2.5) {
      face = Math.atan2(player.x - p.x, player.z - p.z); // se queda mirándote
      if (this.turning && this.clips.actions.Walk) this.clips.actions.Walk.timeScale = 0.8 * SPEED / this.walkSpeed; // pasitos al girar
      this.play(this.turning ? 'Walk' : 'Idle', 0.2);
    } else {
      const dx = this.target.x - p.x, dz = this.target.y - p.z, d = Math.hypot(dx, dz);
      if (d < 0.15) {
        this.play('Idle');
        if ((this.waitT -= dt) < 0) { this.waitT = 2 + Math.random() * 4; this.pickTarget(); }
      } else {
        this.play('Walk', 0.3);
        walking = true;
        // avanza en proporción al peso de Walk (al arrancar el cuerpo va al ritmo de los pies) y frena al llegar,
        // con la cadencia del clip al mismo ritmo: así el pie apoyado no resbala
        const slow = Math.min(1, d / 0.45 + 0.25), walkA = this.clips.actions.Walk;
        if (walkA) walkA.timeScale = (SPEED * slow) / this.walkSpeed;
        const step = Math.min(d, SPEED * slow * this.clips.weight('Walk') * dt);
        const nx = p.x + (dx / d) * step, nz = p.z + (dz / d) * step;
        if (this.obstacles.some((o) => o !== this.body && Math.hypot(o.x - nx, o.z - nz) < o.r + 0.35) || Math.hypot(player.x - nx, player.z - nz) < 0.8) this.target.set(p.x, p.z);
        else { p.x = nx; p.z = nz; }
        face = Math.atan2(dx, dz);
      }
    }
    if (face !== null) this.turnTo(face, dt, walking);
    p.y += (heightAt(p.x, p.z) - p.y) * Math.min(1, dt * 12);
    this.body.x = p.x; this.body.z = p.z;
    // gestos de la pantalla: contento al saludar, parpadeo de vez en cuando
    if (this.waveT > 0) this.setFace('happy');
    else if (t > this.nextBlink) { this.setFace('blink'); if (t > this.nextBlink + 0.14) { this.nextBlink = t + 2 + Math.random() * 3; this.setFace('calm'); } }
    else this.setFace('calm');
    this.clips.update(dt);
  }
}
