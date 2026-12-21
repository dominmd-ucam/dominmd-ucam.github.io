// Construye a Claudito (public/models/characters/robot.glb) desde cero: cubo blanco con pantalla enmarcada, tres botones en su costado
// izquierdo, brazos y piernas finos de una sola pieza (salen del cuerpo y se doblan sin que se vea ninguna articulación) y las
// animaciones Idle, Walk y Wave. Todo es del mismo blanco menos la pantalla.
// Sustituye al modelo generado por IA, que traía la superficie rugosa, el borde de la pantalla dentado y brazos de un solo hueso.
// La cara la pinta src/world/robot.ts. Todas las medidas, en metros: cámbialas aquí y vuelve a ejecutar.
// Uso: node scripts/build-robot.mjs
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import { statSync } from 'node:fs';
import { smin, capsule, ellipsoid, surface } from './lib/sdf.mjs';

const OUT = 'public/models/characters/robot.glb';

/* ---------- medidas ---------- */
const W = 0.7, H = 0.72, D = 0.46, R = 0.095;          // cuerpo
const BASE = 0.28;                                     // altura a la que empieza
const MID = BASE + H / 2, FRONT = D / 2;
const SCREEN = { w: 0.575, h: 0.595, r: 0.085 };       // hueco de la pantalla
const SHOULDER = [W / 2 + 0.03, 0.5], UPPER = 0.165, FORE = 0.155, ARM_R = 0.028;
const HIP = [0.16, 0.275], THIGH = 0.115, SHIN = 0.115, LEG_R = 0.033;
const ANKLE = HIP[1] - THIGH - SHIN;
const ARM_BIND = 0.8;                                  // el brazo se modela a media altura: así dobla igual de bien colgando que levantado
const SPEED = 0.9;                                     // m/s al andar (el mismo que en src/world/robot.ts)

/* ---------- esqueleto: en reposo todos los huesos tienen los ejes del mundo; mira a +Z, así que su derecha es −X ---------- */
const BONES = [['root', null, [0, 0, 0]], ['body', 'root', [0, BASE, 0]]];
for (const [s, x] of [['R', -1], ['L', 1]]) {
  BONES.push([`arm.${s}`, 'body', [x * SHOULDER[0], SHOULDER[1], 0]], [`fore.${s}`, `arm.${s}`, [x * SHOULDER[0], SHOULDER[1] - UPPER, 0]], [`hand.${s}`, `fore.${s}`, [x * SHOULDER[0], SHOULDER[1] - UPPER - FORE, 0]]);
  BONES.push([`leg.${s}`, 'body', [x * HIP[0], HIP[1], 0]], [`shin.${s}`, `leg.${s}`, [x * HIP[0], HIP[1] - THIGH, 0]], [`foot.${s}`, `shin.${s}`, [x * HIP[0], ANKLE, 0]]);
}
const boneId = Object.fromEntries(BONES.map(([n], i) => [n, i])), bonePos = Object.fromEntries(BONES.map(([n, , p]) => [n, p]));

/* ---------- geometría ---------- */
const parts = { shell: [], glass: [] };
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Añade una pieza; `weigh(x, y, z)` devuelve [[hueso, peso]…] */
function add(mat, geo, weigh) {
  let g = geo; g.deleteAttribute('uv');
  g = mergeVertices(g.index ? g : g, 1e-5);
  const p = g.attributes.position, J = new Uint16Array(p.count * 4), Wt = new Float32Array(p.count * 4);
  for (let i = 0; i < p.count; i++) {
    const w = (typeof weigh === 'string' ? [[weigh, 1]] : weigh(p.getX(i), p.getY(i), p.getZ(i))).filter((x) => x[1] > 0.001).slice(0, 4);
    w.forEach(([b, v], k) => { J[i * 4 + k] = boneId[b]; Wt[i * 4 + k] = v; });
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(J, 4)); g.setAttribute('skinWeight', new THREE.BufferAttribute(Wt, 4));
  parts[mat].push(g);
}
const rounded = (w, h, r) => {
  const s = new THREE.Shape(), x = w / 2, y = h / 2;
  s.moveTo(-x + r, -y); s.lineTo(x - r, -y); s.absarc(x - r, -y + r, r, -Math.PI / 2, 0); s.lineTo(x, y - r); s.absarc(x - r, y - r, r, 0, Math.PI / 2);
  s.lineTo(-x + r, y); s.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI); s.lineTo(-x, -y + r); s.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5);
  return s;
};

// cuerpo y marco: un aro biselado que sobresale un poco, con el cristal hundido dentro
add('shell', new RoundedBoxGeometry(W, H, D, 6, R).translate(0, MID, 0), 'body');
{
  const ring = rounded(W - 0.05, H - 0.05, R - 0.01);
  ring.holes.push(rounded(SCREEN.w, SCREEN.h, SCREEN.r));
  add('shell', new THREE.ExtrudeGeometry(ring, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelOffset: -0.012, bevelSegments: 4, curveSegments: 10 }).translate(0, MID, FRONT - 0.012), 'body');
  add('glass', new THREE.ShapeGeometry(rounded(SCREEN.w + 0.02, SCREEN.h + 0.02, SCREEN.r + 0.01), 10).translate(0, MID, FRONT + 0.003), 'body');
}
// tres botones en su costado izquierdo: base cuadrada y pulsador redondo
for (const y of [0.86, 0.73, 0.6]) {
  add('shell', new RoundedBoxGeometry(0.03, 0.1, 0.1, 3, 0.014).translate(W / 2 + 0.008, y, 0), 'body');
  const cap = new THREE.LatheGeometry([[0, 0.05], [0.026, 0.05], [0.0315, 0.0475], [0.034, 0.042], [0.034, 0]].map(([x, z]) => new THREE.Vector2(x, z)).reverse(), 24);
  add('shell', cap.rotateZ(-Math.PI / 2).translate(W / 2 + 0.018, y, 0), 'body');
}

/* Brazos y piernas: cada uno es una sola superficie, fundida con la pared del cuerpo, sin costuras, bolas ni cortes en las articulaciones. */
/** Copia reflejada en X (la extremidad derecha) */
function mirrored(g) {
  const m = g.clone(), n = m.attributes.normal, p = m.attributes.position, ix = m.index.array;
  for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i + 1]] = [ix[i + 1], ix[i]];
  for (let i = 0; i < n.count; i++) { n.setX(i, -n.getX(i)); p.setX(i, -p.getX(i)); }
  return m;
}
const FILLET = 0.05, CELL = 0.0085; // cuánto se abre la extremidad al fundirse con el cuerpo, y tamaño de malla
{
  // brazo izquierdo. `hang` lleva un punto a la postura de brazo colgando, donde están dadas las medidas
  const [sx, sy] = SHOULDER, ca = Math.cos(ARM_BIND), sa = Math.sin(ARM_BIND), elbow = sy - UPPER, wrist = elbow - FORE;
  const hang = (p) => { const x = p[0] - sx, y = p[1] - sy; return [sx + x * ca + y * sa, sy - x * sa + y * ca, p[2]]; };
  const bow = 0.05, path = [[sx - 0.09, sy, 0]]; // sale recto de la pared y se curva
  for (let i = 0; i <= 6; i++) { const t = i / 6, a = (1 - t) ** 2, c = t * t; path.push([sx - bow * a + bow * sa * c, sy - bow * ca * c, 0]); }
  const limb = (p) => {
    let d = 1; for (let i = 1; i < path.length; i++) d = Math.min(d, capsule(p, path[i - 1], path[i], ARM_R));
    const h = hang(p);
    d = smin(d, capsule(h, [sx, sy - bow, 0], [sx, wrist - 0.02, 0], ARM_R), 0.004);
    // mano: palma, tres dedos cortos y pulgar. Colgando, la palma mira al cuerpo y el pulgar va delante
    let hand = ellipsoid(h, [sx, wrist - 0.045, 0], [0.029, 0.046, 0.044]);
    for (const [z, a, l] of [[0.026, 0.24, 0.05], [0, 0, 0.058], [-0.026, -0.24, 0.05]]) hand = smin(hand, capsule(h, [sx, wrist - 0.06, z], [sx, wrist - 0.06 - l * Math.cos(a), z + l * Math.sin(a)], 0.0145), 0.012);
    hand = smin(hand, capsule(h, [sx, wrist - 0.035, 0.03], [sx, wrist - 0.062, 0.068], 0.0145), 0.014);
    return smin(d, hand, 0.03);
  };
  const wall = W / 2 - 0.0006, f = (p) => smin(limb(p), p[0] - wall, FILLET);
  const arm = surface(f, [W / 2 - 0.03, 0.1, -0.13], [W / 2 + 0.4, 0.6, 0.14], CELL, (p) => limb(p) < FILLET * 1.02 && p[0] > wall - 0.004);
  const bx = 1 + sa, by = -ca, bl = Math.hypot(bx, by); // plano que parte en dos la curva del hombro
  for (const [s, side, g] of [['L', 1, arm], ['R', -1, mirrored(arm)]]) add('shell', g, (x, y, z) => {
    const px = x * side, h = hang([px, y, z])[1];
    const out = smooth(-0.045, 0.055, ((px - sx) * bx + (y - sy) * by) / bl) * smooth(0, 0.028, px - W / 2);
    const k = smooth(elbow + 0.045, elbow - 0.045, h), e = smooth(wrist + 0.026, wrist - 0.026, h);
    return [['body', 1 - out], [`arm.${s}`, out * (1 - k)], [`fore.${s}`, out * k * (1 - e)], [`hand.${s}`, out * k * e]];
  });
  // pierna izquierda, con el zapato fundido en la misma pieza
  const [lx, ly] = HIP, knee = ly - THIGH;
  const leg = (p) => {
    const shoe = ellipsoid(p, [lx, 0.026, 0.03], [0.056, 0.046, 0.088]);
    return -smin(-smin(capsule(p, [lx, BASE + 0.05, 0], [lx, ANKLE - 0.01, 0], LEG_R), shoe, 0.045), p[1], 0.012); // suela plana en y = 0
  };
  const under = BASE + 0.0006, lf = (p) => smin(leg(p), under - p[1], FILLET);
  const left = surface(lf, [lx - 0.12, -0.02, -0.12], [lx + 0.12, BASE + 0.03, 0.15], CELL, (p) => leg(p) < FILLET * 1.02 && p[1] < under + 0.004);
  for (const [s, g] of [['L', left], ['R', mirrored(left)]]) add('shell', g, (x, y) => {
    const out = smooth(BASE - 0.002, BASE - 0.05, y), k = smooth(knee + 0.036, knee - 0.036, y), e = smooth(ANKLE + 0.026, ANKLE - 0.014, y);
    return [['body', 1 - out], [`leg.${s}`, out * (1 - k)], [`shin.${s}`, out * k * (1 - e)], [`foot.${s}`, out * k * e]];
  });
}

/* ---------- animaciones ---------- */
const FPS = 30, TAU = Math.PI * 2;
const E = (x = 0, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
/** Pose de una pierna (dos huesos) para llevar el tobillo a (z, y) con el cuerpo desplazado `dy`; `pitch` = giro del pie. */
function step(pose, s, z, y, dy, pitch) {
  const ty = y - (HIP[1] + dy), d = Math.min(Math.hypot(z, ty), (THIGH + SHIN) * 0.999);
  const a = Math.acos(THREE.MathUtils.clamp((THIGH ** 2 + d * d - SHIN ** 2) / (2 * THIGH * d), -1, 1));
  const b = Math.PI - Math.acos(THREE.MathUtils.clamp((THIGH ** 2 + SHIN ** 2 - d * d) / (2 * THIGH * SHIN), -1, 1));
  const dir = Math.atan2(z, -ty), thigh = -(dir + a);
  pose[`leg.${s}`] = E(thigh); pose[`shin.${s}`] = E(b); pose[`foot.${s}`] = E(pitch - thigh - b);
}
const clips = {
  // respira, cambia el peso de lado y los brazos cuelgan con un poco de retraso
  Idle: { dur: 3, fn(t) {
    const p = {}, w = t * TAU, dy = -0.009 + 0.005 * Math.sin(w * 2), roll = 0.018 * Math.sin(w);
    p.y = dy; p.body = E(0.012 * Math.sin(w * 2 + 0.6), 0, roll);
    for (const [s, k] of [['R', -1], ['L', 1]]) {
      step(p, s, 0, ANKLE - k * HIP[0] * Math.sin(roll), dy, 0);
      p[`arm.${s}`] = E(0.05 * Math.sin(w - 0.7), 0, k * (0.2 + 0.03 * Math.sin(w * 2 - 0.8)) - roll);
      p[`fore.${s}`] = E(-0.28 + 0.05 * Math.sin(w * 2 - 1.3), 0, -k * 0.1);
      p[`hand.${s}`] = E(-0.08 + 0.05 * Math.sin(w * 2 - 1.8));
    }
    return p;
  } },
  // el pie de apoyo retrocede justo a la velocidad del robot (no patina) y el otro pasa por el aire en arco
  Walk: { dur: 0.52, fn(t) {
    const p = {}, half = (SPEED * 0.52) / 4, w = t * TAU, dy = -0.032 + 0.009 * Math.cos(w * 2 - 0.4);
    p.y = dy; p.body = E(0.05 + 0.015 * Math.sin(w * 2), 0.09 * Math.cos(w), 0.045 * Math.sin(w));
    for (const [s, off, k] of [['L', 0, 1], ['R', 0.5, -1]]) {
      const u = (t + off) % 1, stance = u < 0.5, v = stance ? u * 2 : (u - 0.5) * 2;
      const z = stance ? half - 2 * half * v : -half + 2 * half * smooth(0, 1, v);
      const lift = stance ? 0 : 0.05 * Math.sin(Math.PI * v);
      step(p, s, z, ANKLE + lift, dy, stance ? -0.22 * (1 - smooth(0, 0.2, v)) + 0.4 * smooth(0.72, 1, v) : 0.4 * (1 - smooth(0, 0.45, v)) - 0.22 * smooth(0.6, 1, v));
      const a = Math.cos((t + off) * TAU); // brazo contrario a la pierna, y antebrazo y mano con retraso
      p[`arm.${s}`] = E(0.55 * a, 0, k * 0.2);
      p[`fore.${s}`] = E(-0.55 + 0.25 * Math.cos((t + off) * TAU - 0.6));
      p[`hand.${s}`] = E(0.2 * Math.cos((t + off) * TAU - 1.2));
    }
    return p;
  } },
  // coge impulso, levanta el brazo por el lado, saluda desde el codo con la muñeca detrás y lo baja
  Wave: { dur: 2.6, fn(t) {
    const p = clips.Idle.fn(0), s = t * 2.6;
    const dip = smooth(0, 0.16, s) * (1 - smooth(0.16, 0.36, s));
    const lift = (x) => smooth(0.14, 0.52, x) * (1 - smooth(2.08, 2.5, x));
    const up = lift(s), upFore = lift(s - 0.06), over = 0.16 * Math.exp(-(((s - 0.56) / 0.1) ** 2)); // se pasa un poco y vuelve
    const env = smooth(0.42, 0.62, s) * (1 - smooth(1.95, 2.15, s)), osc = (lag) => Math.sin((s - 0.5 - lag) * TAU * 1.9) * env;
    const roll = 0.05 * up + 0.02 * osc(0.05), dy = -0.012 - 0.026 * dip + 0.004 * up + 0.004 * Math.abs(osc(0));
    p.y = dy; p.body = E(-0.03 * up + 0.05 * dip, -0.07 * up, -roll);
    for (const [q, k] of [['R', -1], ['L', 1]]) step(p, q, 0, ANKLE + k * HIP[0] * Math.sin(roll), dy, 0);
    p['arm.R'] = E(0.25 * dip - 0.16 * up, 0, -0.2 - (1.42 + over) * up - 0.06 * osc(0) + roll);
    p['fore.R'] = E(-0.28 * (1 - upFore), 0, 0.1 * (1 - upFore) - (1.45 + 0.5 * over) * upFore - 0.42 * osc(0.03)).multiply(E(0, -1.45 * upFore, 0));
    p['hand.R'] = E(-0.08 * (1 - upFore), 0, 0).premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.32 * osc(0.12)));
    p['arm.L'] = E(0.06 * up + 0.1 * dip, 0, 0.2 + 0.1 * up + roll);
    p['fore.L'] = E(-0.28 - 0.14 * up + 0.05 * osc(0.15), 0, -0.1);
    return p;
  } },
};

/* ---------- glTF ---------- */
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene();
const acc = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buf);
const nodes = {};
for (const [n, parent, p] of BONES) {
  const q = parent ? bonePos[parent] : [0, 0, 0];
  nodes[n] = doc.createNode(n).setTranslation(p.map((v, i) => v - q[i]));
  if (parent) nodes[parent].addChild(nodes[n]);
}
const ibm = new Float32Array(BONES.length * 16);
BONES.forEach(([n, , p], i) => {
  const m = new THREE.Matrix4().makeTranslation(p[0], p[1], p[2]);
  if (/^(arm|fore|hand)/.test(n)) { // el brazo se modeló girado ARM_BIND hacia fuera alrededor del hombro
    const k = Math.sign(p[0]), x = k * SHOULDER[0], y = SHOULDER[1];
    m.premultiply(new THREE.Matrix4().makeTranslation(-x, -y, 0)).premultiply(new THREE.Matrix4().makeRotationZ(k * ARM_BIND)).premultiply(new THREE.Matrix4().makeTranslation(x, y, 0));
  }
  m.invert().toArray(ibm, i * 16);
});
const skin = doc.createSkin('RobotRig').setInverseBindMatrices(acc('MAT4', ibm)).setSkeleton(nodes.root);
for (const [n] of BONES) skin.addJoint(nodes[n]);
const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b, 1]; };
const mats = {
  shell: doc.createMaterial('Shell').setBaseColorFactor(lin('#f4f2ec')).setRoughnessFactor(0.42).setMetallicFactor(0),
  glass: doc.createMaterial('Glass').setBaseColorFactor(lin('#0b0c0f')).setRoughnessFactor(0.12).setMetallicFactor(0),
};
const mesh = doc.createMesh('Robot');
let tris = 0;
for (const [k, list] of Object.entries(parts)) {
  const g = mergeGeometries(list.map((x) => { for (const a of Object.keys(x.attributes)) if (!['position', 'normal', 'skinIndex', 'skinWeight'].includes(a)) x.deleteAttribute(a); return x; }));
  tris += g.index.count / 3;
  mesh.addPrimitive(doc.createPrimitive().setMaterial(mats[k]).setIndices(acc('SCALAR', new Uint16Array(g.index.array)))
    .setAttribute('POSITION', acc('VEC3', new Float32Array(g.attributes.position.array))).setAttribute('NORMAL', acc('VEC3', new Float32Array(g.attributes.normal.array)))
    .setAttribute('JOINTS_0', acc('VEC4', new Uint8Array(g.attributes.skinIndex.array))).setAttribute('WEIGHTS_0', acc('VEC4', new Float32Array(g.attributes.skinWeight.array))));
}
scene.addChild(doc.createNode('RobotRig').addChild(nodes.root).addChild(doc.createNode('RobotMesh').setMesh(mesh).setSkin(skin)));
for (const [name, { dur, fn }] of Object.entries(clips)) {
  const n = Math.round(dur * FPS * (name === 'Walk' ? 2 : 1)), times = new Float32Array(n + 1).map((_, i) => (i / n) * dur);
  const poses = [...times].map((_, i) => fn(name === 'Wave' ? i / n : (i / n) % 1)), anim = doc.createAnimation(name), input = acc('SCALAR', times);
  const track = (node, path, type, arr) => { const s = doc.createAnimationSampler().setInput(input).setOutput(acc(type, arr)).setInterpolation('LINEAR'); anim.addSampler(s).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(s)); };
  for (const [b] of BONES) {
    if (b === 'root') continue;
    const a = new Float32Array((n + 1) * 4);
    poses.forEach((p, i) => (p[b] ?? E()).toArray(a, i * 4));
    track(nodes[b], 'rotation', 'VEC4', a);
  }
  const a = new Float32Array((n + 1) * 3); poses.forEach((p, i) => { a[i * 3 + 1] = BASE + p.y; });
  track(nodes.body, 'translation', 'VEC3', a);
}
await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'high' }));
await new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder }).write(OUT, doc);
console.log(OUT, `${tris} triángulos, ${(statSync(OUT).size / 1024).toFixed(0)} KB`);
