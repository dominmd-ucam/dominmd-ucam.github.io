// Modela a los aventureros (public/models/avatar/Hero.*.glb): tres personajes propios y sin armas, chico, chica y pequeño.
// Cuerpo y ropa son campos de distancia fundidos (scripts/lib/sdf.mjs) sobre el esqueleto del avatar con las medidas de src/avatar/hero.ts,
// así que brazos y piernas son superficies continuas y les valen todas las animaciones; los mechones del pelo son tubos barridos que acaban en
// punta. Los colores los pone el juego según la zona de cada vértice.
// Uso: node scripts/build-hero.mjs [adult|girl|child]
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createServer } from 'vite';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { statSync } from 'node:fs';
import { smin, capsule, ellipsoid, surface } from './lib/sdf.mjs';

const DIR = 'public/models/avatar/';
/** cuánto se bajan los brazos respecto a la T del esqueleto al modelar: hombros y axilas doblan mejor desde media altura */
const ARM_DOWN = 0.75;

const vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' });
const { BodyRig } = await vite.ssrLoadModule('/src/avatar/body.ts');
const { AGES, HERO_BODY, HERO_FILE, HERO_ZONES } = await vite.ssrLoadModule('/src/avatar/hero.ts');
await vite.close();
const ZONE = Object.fromEntries(Object.keys(HERO_ZONES).map((k, i) => [k, i]));
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder, 'draco3d.decoder': await draco3d.createDecoderModule() });

/* ---------- esqueleto ---------- */
const arm = await io.read(`${DIR}Armature.glb`), skin0 = arm.getRoot().listSkins()[0], joints = skin0.listJoints();
const objs = joints.map((j) => { const o = new THREE.Object3D(); o.name = j.getName().replace(':', ''); return o; });
joints.forEach((j, i) => { const p = joints.indexOf(j.getParentNode()); if (p >= 0) objs[p].add(objs[i]); });
const ibm0 = joints.map((_, i) => new THREE.Matrix4().fromArray(skin0.getInverseBindMatrices().getElement(i, [])));

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t, mix3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
const smax = (a, b, k) => -smin(-a, -b, k);
const box = (p, c, h, r) => { const q = p.map((v, i) => Math.abs(v - c[i]) - h[i] + r); return Math.hypot(...q.map((v) => Math.max(v, 0))) + Math.min(Math.max(...q), 0) - r; };

function build(age) {
  const child = age === 'child', girl = age === 'girl', rig = new BodyRig(objs, ibm0); rig.set(HERO_BODY[age]);
  const N = (n) => objs.findIndex((o) => o.name === `mixamorig${n}`);
  // posiciones de las articulaciones (m), simétricas y con los brazos bajados
  const raw = rig.inverses.map((m) => new THREE.Vector3().setFromMatrixPosition(m.clone().invert()).multiplyScalar(rig.scale));
  const x0 = raw[N('Hips')].x, P = {};
  for (const o of objs) {
    const n = o.name.replace('mixamorig', ''), v = raw[objs.indexOf(o)];
    if (/^Right/.test(n)) continue;
    if (/^Left/.test(n)) { const r = raw[N(n.replace('Left', 'Right'))]; P[n.slice(4)] = [(v.x - r.x) / 2, (v.y + r.y) / 2, (v.z + r.z) / 2]; } else P[n] = [0, v.y, v.z];
  }
  const sh = [...P.Arm], cA = Math.cos(ARM_DOWN), sA = Math.sin(ARM_DOWN), onArm = (n) => /^(Arm|ForeArm|Hand)/.test(n);
  for (const n in P) if (onArm(n)) { const x = P[n][0] - sh[0], y = P[n][1] - sh[1]; P[n] = [sh[0] + x * cA + y * sA, sh[1] - x * sA + y * cA, P[n][2]]; }

  const t = child ? 0.72 : 1;                 // grosor del cuerpo respecto al adulto
  const hh = child ? 0.292 : girl ? 0.294 : 0.3;           // alto de la cabeza con pelo
  const chin = HERO_BODY[age].height - hh, hipY = P.UpLeg[1], kneeY = P.Leg[1], ankleY = P.Foot[1];
  const waist = hipY + 0.125 * t, hem = hipY - 0.092 * t, top = sh[1] + 0.062 * t, L = P.UpLeg[0];
  const V = (a, b) => mix3(P[a], P[b], 0.5);
  const along = (a, b, k) => mix3(P[a], P[b], k);

  /* ----- formas: `p` viene con x ≥ 0 (la mitad izquierda) salvo en lo que no es simétrico ----- */
  // tronco: secciones elípticas [altura, radio x, radio z, centro z]
  const prof = (girl
    ? [[hem - 0.02, 0.17, 0.138, 0.012], [hem + 0.03, 0.156, 0.128, 0.012], [mix(hem, waist, 0.6), 0.122, 0.106, 0.01], [waist, 0.092, 0.08, 0.008], [mix(waist, sh[1], 0.3), 0.096, 0.083, 0.008], [mix(waist, sh[1], 0.68), 0.12, 0.094, 0.004], [sh[1] + 0.008, 0.104, 0.08, -0.002], [top, 0.066, 0.058, -0.004], [top + 0.03, 0.048, 0.048, -0.004]]
    : [[hem - 0.02 * t, 0.182, 0.15, 0.012], [hem + 0.03 * t, 0.168, 0.138, 0.012], [mix(hem, waist, 0.6), 0.137, 0.115, 0.012], [waist, 0.115, 0.093, 0.01], [mix(waist, sh[1], 0.35), 0.124, 0.098, 0.008], [mix(waist, sh[1], 0.75), 0.137, 0.103, 0.004], [sh[1] + 0.01 * t, 0.118, 0.087, -0.002], [top, 0.072, 0.064, -0.004], [top + 0.03 * t, 0.05, 0.05, -0.004]])
    .map(([y, a, b, c]) => [y, a * t * (child ? 1.03 : 1), b * t * (child ? 1.1 : 1), c * t]);
  const sect = (y) => {
    let i = 0; while (i < prof.length - 2 && y > prof[i + 1][0]) i++;
    const a = prof[Math.max(0, i - 1)], b = prof[i], c = prof[i + 1], d = prof[Math.min(prof.length - 1, i + 2)], u = clamp((y - b[0]) / (c[0] - b[0]));
    return [1, 2, 3].map((k) => { const m0 = (c[k] - a[k]) / 2, m1 = (d[k] - b[k]) / 2, u2 = u * u, u3 = u2 * u; return (2 * u3 - 3 * u2 + 1) * b[k] + (u3 - 2 * u2 + u) * m0 + (3 * u2 - 2 * u3) * c[k] + (u3 - u2) * m1; });
  };
  const torso0 = (p) => { const [a, b, c] = sect(p[1]), z = p[2] - c, k = Math.hypot(p[0] / a, z / b), g = Math.hypot(p[0] / a ** 2, z / b ** 2) || 1; return k < 1e-3 ? -b : ((k - 1) * k) / g; };
  const chestY = mix(waist, sh[1], 0.62);
  const torso = (p) => girl ? smin(torso0(p), ellipsoid(p, [0.052, chestY, 0.062], [0.056, 0.058, 0.046]), 0.05) : torso0(p);
  const cap = along('Arm', 'ForeArm', 0.5), capDir = new THREE.Vector3(...P.ForeArm).sub(new THREE.Vector3(...P.Arm)).normalize().toArray();
  const past = (p) => (p[0] - cap[0]) * capDir[0] + (p[1] - cap[1]) * capDir[1] + (p[2] - cap[2]) * capDir[2]; // > 0: más allá del final de la manga corta
  const aw = girl ? 0.9 : 1; // brazos algo más finos
  const cuff = (p) => capsule(p, [0.08 * t, sh[1] + 0.002 * t, sh[2]], along('Arm', 'ForeArm', 0.6), 0.052 * t * aw, 0.06 * t * aw);
  const tunicSolid = (p, cut = past(p)) => smin(Math.max(torso(p), p[1] - top - 0.02 * t), smax(cuff(p), cut, 0.006 * t), 0.045 * t * smooth(0, -0.05 * t, cut));
  const wave = (p) => 0.0075 * t * Math.sin(Math.atan2(p[2] - 0.01, p[0]) * 12) * smooth(waist - 0.02 * t, hem, p[1]); // tablas de la falda
  // escote en pico, por delante, y aberturas a los lados de la falda
  const vy = sh[1] - (child ? 0.04 : 0.062), vneck = (p) => p[2] < 0 ? 1 : (p[0] - 0.008 * t - (p[1] - vy) * 0.42) * 0.92;
  const slit = (p) => p[0] < 0.05 * t ? 1 : Math.abs(p[2] - 0.012 * t) - 0.3 * (hipY - 0.005 * t - p[1]);
  const tunic = (p) => {
    const s = tunicSolid(p) + wave(p);
    let d = smax(s, hem - p[1], 0.006 * t);
    // cuello alto, abierto por el escote
    const n = Math.hypot(p[0], (p[2] + 0.004) * 1.05), r0 = (child ? 0.052 : girl ? 0.05 : 0.058) + 0.16 * (p[1] - top);
    d = smin(d, smax(Math.abs(n - r0) - 0.006, Math.abs(p[1] - top - 0.006 * t) - 0.026 * t, 0.006), 0.012 * t);
    d = smax(d, -vneck(p), 0.006 * t);
    d = smax(d, -slit(p), 0.005 * t);
    return smax(d, -(s + 0.013 + 0.02 * t * smooth(hipY + 0.01, hipY + 0.06 * t, p[1]) + Math.max(0, p[1] - hipY - 0.06 * t)), 0.005 * t); // hueca por abajo
  };
  // la camisa: lo que se ve por el escote y un cuello propio de borde limpio
  const chest = (p) => { const n = Math.hypot(p[0], (p[2] + 0.004) * 1.05); return smin(smax(smax(torso(p) + 0.006 * t, vneck(p) - 0.022 * t, 0.005 * t), Math.max(vy - 0.03 * t - p[1], p[1] - top + 0.004 * t), 0.005 * t), smax(Math.abs(n - (child ? 0.044 : girl ? 0.042 : 0.05) - 0.12 * (p[1] - top)) - 0.005 * t, Math.abs(p[1] - top - 0.002 * t) - 0.02 * t, 0.005 * t), 0.01 * t); };
  const lace = (p) => { const y = vy + 0.028 * t, z = (q) => { const [, b, c] = sect(q); return b + c - 0.002 * t; }, a = 0.013 * t, b = 0.014 * t; return Math.min(capsule(p, [-a, y - b, z(y - b)], [a, y + b, z(y + b)], 0.0028 * t), capsule(p, [a, y - b, z(y - b)], [-a, y + b, z(y + b)], 0.0028 * t)); };
  // ribete del bajo, solo por fuera: por dentro asomaba entre las piernas
  const trim = (p) => { const s = tunicSolid(p) + wave(p); return smax(smax(Math.abs(s - 0.001 * t) - 0.006 * t, Math.abs(p[1] - hem - 0.009 * t) - 0.01 * t, 0.004 * t), -slit(p), 0.005 * t); };
  const belt = (p) => smax(torso(p) - 0.014 * t, Math.abs(p[1] - waist + 0.004 * t) - 0.018 * t, 0.006 * t);
  /** punto pegado a la ropa a la altura y y el giro a (0 = delante, + hacia su izquierda), separado k */
  const onBody = (y, a, k) => { const [x, z, c] = sect(y); return [(x + k) * Math.sin(a), y, c + (z + k) * Math.cos(a)]; };
  const strip = (p, pts, w, th) => { // cinta plana por una serie de puntos, con el ancho hacia los lados
    let d = 1;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], u = clamp(((p[0] - a[0]) * v[0] + (p[1] - a[1]) * v[1] + (p[2] - a[2]) * v[2]) / (v[0] ** 2 + v[1] ** 2 + v[2] ** 2)), c = mix3(a, b, u);
      const l = Math.hypot(c[0], c[2] - 0.01) || 1, nx = c[0] / l, nz = (c[2] - 0.01) / l, dx = p[0] - c[0], dz = p[2] - c[2]; // hacia fuera del cuerpo
      d = Math.min(d, Math.hypot(Math.max(Math.abs(dx * nz - dz * nx) - w * mix(a[3] ?? 1, b[3] ?? 1, u), 0), p[1] - c[1], dx * nx + dz * nz) - th);
    }
    return d;
  };
  // faja con dos vueltas y dos puntas sobre su cadera izquierda (el pequeño lleva bufanda)
  const sy2 = waist + 0.03 * t;
  const sash = (p) => {
    const w = 0.004 * t * Math.sin(Math.atan2(p[2], p[0]) * 3);
    let d = smin(smax(torso(p) - 0.017 * t, Math.abs(p[1] - sy2 - w) - 0.014 * t, 0.012 * t), smax(torso(p) - 0.013 * t, Math.abs(p[1] - sy2 - 0.019 * t + w) - 0.012 * t, 0.01 * t), 0.004 * t);
    d = smin(d, ellipsoid(p, onBody(sy2 - 0.004 * t, 0.62, 0.018 * t), [0.024 * t, 0.026 * t, 0.018 * t]), 0.01 * t);
    const tail = (a0, a1, y1, w1) => strip(p, [[...onBody(sy2 - 0.01 * t, a0, 0.02 * t), 0.55], [...onBody(mix(sy2, y1, 0.5), mix(a0, a1, 0.6), 0.024 * t), 0.85], [...onBody(y1, a1, 0.024 * t), 1.1]], w1, 0.0055 * t);
    return smin(d, Math.min(tail(0.66, 0.78, hem + 0.012 * t, 0.024 * t), tail(0.52, 0.42, hem + 0.07 * t, 0.02 * t)), 0.008 * t);
  };
  // correa cruzada: del hombro derecho a la cadera izquierda, por delante y por detrás
  const sA2 = [-0.062 * t, top - 0.01 * t], sB = [0.098 * t, waist + 0.02 * t], sl = Math.hypot(sB[0] - sA2[0], sB[1] - sA2[1]), sn = [-(sB[1] - sA2[1]) / sl, (sB[0] - sA2[0]) / sl];
  const strap = (p) => { const q = [Math.abs(p[0]), p[1], p[2]]; return smax(smax(Math.abs(tunicSolid(q) - 0.004 * t) - 0.006 * t, Math.abs((p[0] - sA2[0]) * sn[0] + (p[1] - sA2[1]) * sn[1]) - 0.0125 * t, 0.004 * t), waist + 0.005 * t - p[1], 0.004 * t); };
  const buckleAt = (() => { const y = mix(sA2[1], sB[1], 0.46), x = mix(sA2[0], sB[0], 0.46); let z = 0.2; for (let i = 0; i < 60; i++) z -= tunicSolid([Math.abs(x), y, z]); return [x, y, z + 0.009 * t]; })();
  const strapBuckle = (p) => { const d = [p[0] - buckleAt[0], p[1] - buckleAt[1]], q = [d[0] * sn[0] + d[1] * sn[1], d[0] * sn[1] - d[1] * sn[0], p[2] - buckleAt[2] + 0.25 * d[0]]; return Math.max(box(q, [0, 0, 0], [0.021 * t, 0.017 * t, 0.005 * t], 0.004 * t), -box(q, [0, 0, 0], [0.013 * t, 0.009 * t, 0.03], 0.002 * t)); };
  const beltEnd = (p) => strip(p, [[...onBody(waist, -0.3, 0.018 * t), 1], [...onBody(waist - 0.03 * t, -0.42, 0.02 * t), 1], [...onBody(waist - 0.058 * t, -0.42, 0.02 * t), 1]], 0.011 * t, 0.005 * t);
  const front = sect(waist);
  const buckle = (p) => { const c = [0, waist, front[2] + front[1] + 0.012 * t]; return Math.max(box(p, c, [0.03 * t, 0.027 * t, 0.007 * t], 0.006 * t), -box(p, c, [0.019 * t, 0.016 * t, 0.03], 0.004 * t)); };
  const px = -(front[0] + 0.022 * t), py = waist - 0.052 * t; // bolsa, en su cadera derecha
  const pouch = (p) => { const q = [p[0], p[1], p[2] - 0.03 * t]; return Math.min(smin(box(q, [px, py, 0], [0.027 * t, 0.042 * t, 0.045 * t], 0.02 * t), box(q, [px, py + 0.018 * t, 0], [0.032 * t, 0.026 * t, 0.049 * t], 0.018 * t), 0.004 * t)); };
  const pouchPin = (p) => ellipsoid(p, [px - 0.033 * t, py - 0.004 * t, 0.03 * t], [0.006 * t, 0.009 * t, 0.009 * t]);

  // manga larga, brazalete y mano
  const el = P.ForeArm, wr = P.Hand, up = mix3(sh, el, -0.12);
  const fdir = new THREE.Vector3(...wr).sub(new THREE.Vector3(...el)), fl = fdir.length(); fdir.normalize();
  const fpos = (p) => (p[0] - el[0]) * fdir.x + (p[1] - el[1]) * fdir.y + (p[2] - el[2]) * fdir.z;
  /** arruga: un cordón suave alrededor de la extremidad, algo inclinado */
  const fold = (x, w) => Math.exp(-((x / w) ** 2));
  const sleeve = (p) => {
    const f = fpos(p), ti = 0.35 * (p[2] - el[2]);
    return smin(capsule(p, up, el, 0.047 * t * aw, 0.043 * t * aw), capsule(p, el, along('ForeArm', 'Hand', 0.72), 0.043 * t * aw, 0.044 * t * aw), 0.02 * t) - 0.0038 * t * (fold(f + 0.045 * t + ti, 0.011 * t) + fold(f + 0.012 * t - ti, 0.011 * t) + fold(f - 0.03 * t + ti, 0.012 * t));
  };
  const bracer = (p) => { const f = fpos(p) / fl; return smax(capsule(p, along('ForeArm', 'Hand', 0.35), along('ForeArm', 'Hand', 1), 0.053 * t * aw, 0.038 * t * aw) - 0.0035 * t * (fold(f - 0.4, 0.05) + fold(f - 0.6, 0.03) + fold(f - 0.76, 0.03) + fold(f - 0.92, 0.04)), Math.max(0.36 - f, f - 0.95) * fl, 0.007 * t); };
  const fr = child ? 0.0098 : 0.0118;
  const fingers = ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb'].map((n) => [1, 2, 3, 4].map((i) => P[`Hand${n}${i}`]));
  const finger = (p, j) => { const f = fingers[j], r = fr * (j === 3 ? 0.88 : j === 4 ? 1.12 : 1); let d = 1; for (let i = 0; i < 3; i++) d = Math.min(d, capsule(p, f[i], f[i + 1], r * (1 - 0.05 * i))); return d; };
  const hand = (p) => {
    let d = capsule(p, along('ForeArm', 'Hand', 0.8), wr, 0.029 * t, 0.026 * t);
    const palm = Math.min(...[0, 1, 2, 3].map((j) => capsule(p, mix3(wr, fingers[j][0], 0.25), fingers[j][0], fr * 1.45, fr * 1.12)));
    d = smin(d, palm, 0.02 * t);
    const fs = [0, 1, 2, 3].map((j) => finger(p, j)); let f = fs[0]; for (let j = 1; j < 4; j++) f = smin(f, fs[j], 0.0028);
    d = smin(d, f, 0.008 * t);
    return smin(d, Math.min(finger(p, 4), capsule(p, mix3(wr, fingers[4][0], 0.4), fingers[4][0], fr * 1.5, fr * 1.2)), 0.012 * t);
  };

  // pantalón y botas
  const hipP = [L, hipY, P.UpLeg[2] - 0.004 * t], kn = P.Leg, an = P.Foot, lw = girl ? 0.95 : 1;
  const shaft = ankleY + (child ? 0.185 : 0.3) * (kneeY - ankleY) / (child ? 0.216 : 0.391) * (child ? 0.94 : 0.93); // borde de la bota
  const legs = (p) => smax(leg0(p), tunicSolid(p, -9) + 0.024 * t - 0.05 * t * smooth(hem + 0.05 * t, hem - 0.03 * t, p[1]), 0.02 * t); // por dentro de la túnica, más metido
  const leg0 = (p) => {
    const ti = 0.4 * (p[0] - L), d = smin(smin(capsule(p, hipP, kn, 0.074 * t * (girl ? 1.02 : 1), 0.056 * t * lw), capsule(p, kn, [an[0], an[1] + 0.04 * t, an[2] - 0.004], 0.056 * t * lw, 0.047 * t * lw), 0.02 * t), ellipsoid(p, [0, hipY + 0.045 * t, 0.012 * t], [0.11 * t, 0.095 * t, 0.09 * t]), 0.03 * t);
    return d - 0.0034 * t * (fold(p[1] - kneeY - 0.03 * t - ti, 0.012 * t) + fold(p[1] - kneeY + 0.03 * t + ti, 0.012 * t) + fold(p[1] - shaft - 0.03 * t - ti, 0.011 * t) + fold(p[1] - shaft - 0.058 * t + ti, 0.011 * t));
  };
  const legAx = (y) => mix3(an, kn, (y - an[1]) / (kn[1] - an[1]));
  const bootLeg = (p) => capsule(p, legAx(shaft), an, 0.061 * t * lw, 0.049 * t * lw);
  const bt = (child ? 0.8 : 1) * (girl ? 0.93 : 1);
  const boot = (p) => {
    const toe = P.ToeBase, ti = 0.5 * (p[2] - an[2]);
    const foot = smin(ellipsoid(p, [toe[0] + 0.002, 0.03 * bt, toe[2] + 0.028 * bt], [0.05 * bt, 0.045 * bt, 0.078 * bt]), ellipsoid(p, [an[0], 0.03 * bt, an[2] - 0.012 * bt], [0.044 * bt, 0.05 * bt, 0.052 * bt]), 0.05 * bt);
    const d = smin(smax(bootLeg(p), p[1] - shaft, 0.01 * t), foot, 0.05 * bt) - 0.0028 * t * (fold(p[1] - ankleY - 0.028 * t - ti, 0.011 * t) + fold(p[1] - ankleY - 0.058 * t + ti, 0.011 * t) + 0.8 * fold(p[1] - ankleY - 0.09 * t - ti, 0.012 * t));
    return smax(d, 0.004 - p[1], 0.006);
  };
  // vuelta de la bota: abierta hacia arriba y con una muesca en pico por delante
  const flap = (p) => {
    const c = legAx(p[1]), n = Math.hypot(p[0] - c[0], p[2] - c[2]), h = p[1] - shaft, a = Math.atan2(p[0] - c[0], p[2] - c[2]);
    const low = -0.058 * t + Math.max(0, 0.042 * t - Math.abs(a) * 0.075 * t);
    return smax(Math.abs(n - (0.064 + 0.12 * (h / t + 0.05)) * t * lw) * 0.95 - 0.0055 * t, Math.max(h - 0.008 * t, low - h), 0.004 * t);
  };
  const sole = (p) => { const q = [p[0], Math.max(p[1], 0.022), p[2]]; return smax(smax(boot(q) - 0.004, p[1] - 0.02 * bt, 0.004), -p[1], 0.003); };

  // cabeza: q en unidades de cabeza desde su centro
  const C = [0, chin + 0.5 * hh, P.Head[2] + 0.012], H = (p) => [(p[0] - C[0]) / hh, (p[1] - C[1]) / hh, (p[2] - C[2]) / hh];
  const cheek = child ? 1.08 : girl ? 0.95 : 0.97, jaw = child ? 1 : girl ? 0.9 : 0.96;
  const face = (p) => {
    const q = H(p), a = [Math.abs(q[0]), q[1], q[2]];
    let d = smin(ellipsoid(q, [0, 0.05, -0.01], [0.362, 0.375, 0.375]), ellipsoid(q, [0, -0.2, 0.09], [0.25 * jaw, 0.262, 0.255]), 0.16);
    d = smin(d, ellipsoid(a, [0.15, -0.17, 0.2], [0.125 * cheek, 0.12 * cheek, 0.12]), 0.1);   // mejillas
    d = smin(d, ellipsoid(q, [0, -0.41, 0.2], [0.085 * jaw, 0.07, 0.08]), 0.09);                // barbilla
    d = smin(d, capsule(q, [0, -0.05, 0.345], [0, -0.135, 0.396], 0.01, child ? 0.022 : 0.024), 0.055); // nariz
    // orejas en punta, con el hueco por delante
    const e = [a[0], a[1], (a[2] + 0.02 + (a[0] - 0.37) * 0.5) * 1.7];
    d = smin(d, smax(capsule(e, [0.36, -0.1, 0], [0.575, 0.06, 0], 0.072, 0.006), -ellipsoid(e, [0.425, -0.055, 0.075], [0.07, 0.04, 0.05]), 0.015), 0.02);
    return d * hh;
  };
  const head = (p) => smin(face(p), capsule(p, [0, P.Head[1] - 0.005, P.Head[2] - 0.004], [0, top - 0.03 * t, -0.004], 0.046 * (child ? 0.82 : 1), 0.05 * (child ? 0.82 : 1)), 0.03 * t);

  // pelo: casco liso y mechones gruesos que acaban en punta. [raíz, control, punta, ancho, grueso]
  const both = (...l) => l.flatMap(([a, b, c, ...r]) => [[a, b, c, ...r], [[-a[0], a[1], a[2]], [-b[0], b[1], b[2]], [-c[0], c[1], c[2]], ...r]]);
  const swept = [
    // flequillo barrido hacia su izquierda
    [[-0.03, 0.42, 0.06], [-0.22, 0.45, 0.34], [-0.31, 0.1, 0.33], 0.1], [[-0.01, 0.43, 0.08], [-0.13, 0.48, 0.45], [-0.2, 0.07, 0.42], 0.105],
    [[0.01, 0.43, 0.08], [0, 0.49, 0.5], [-0.06, 0.1, 0.455], 0.1], [[0.04, 0.43, 0.08], [0.14, 0.48, 0.48], [0.09, 0.05, 0.45], 0.105], [[0.06, 0.42, 0.06], [0.27, 0.45, 0.4], [0.26, 0.06, 0.38], 0.105],
    // patillas, por delante de las orejas
    ...both([[0.3, 0.26, 0.14], [0.44, 0.08, 0.24], [0.335, -0.33, 0.2], 0.062], [[0.32, 0.24, 0.06], [0.45, 0.1, 0.14], [0.375, -0.2, 0.13], 0.06]),
    // coronilla revuelta
    [[0.03, 0.4, 0.04], [0.14, 0.545, 0.02], [0.35, 0.47, -0.1], 0.1], [[-0.04, 0.4, 0.02], [-0.17, 0.545, 0], [-0.38, 0.42, -0.12], 0.1], [[0, 0.38, -0.06], [0.02, 0.54, -0.22], [0.08, 0.42, -0.5], 0.12],
    // lados y nuca, hacia atrás
    ...both([[0.2, 0.36, 0.04], [0.45, 0.36, -0.02], [0.455, -0.02, -0.17], 0.14], [[0.24, 0.34, 0.14], [0.42, 0.3, 0.2], [0.43, 0.02, 0.06], 0.11], [[0.32, 0.16, -0.12], [0.48, 0.06, -0.24], [0.44, -0.24, -0.33], 0.125], [[0.28, -0.02, -0.18], [0.42, -0.14, -0.28], [0.37, -0.42, -0.28], 0.1],
      [[0.14, 0.3, -0.26], [0.26, 0.26, -0.5], [0.28, -0.04, -0.56], 0.12], [[0.13, 0.05, -0.34], [0.18, -0.14, -0.5], [0.15, -0.46, -0.36], 0.11]),
    [[0, 0.24, -0.34], [0, 0.14, -0.56], [-0.02, -0.18, -0.54], 0.12], [[0, 0, -0.36], [0.01, -0.2, -0.5], [0.03, -0.5, -0.36], 0.1],
  ];
  const tied = [
    // raya al medio, dos mechones largos a cada lado y el resto recogido
    ...both([[0.012, 0.445, 0.08], [0.2, 0.5, 0.42], [0.315, 0.06, 0.315], 0.1], [[0.03, 0.45, 0], [0.34, 0.5, 0.26], [0.4, -0.02, 0.17], 0.105],
      [[0.27, 0.3, 0.2], [0.46, 0.02, 0.32], [0.31, -0.72, 0.24], 0.066], [[0.31, 0.24, 0.1], [0.48, -0.02, 0.2], [0.365, -0.62, 0.14], 0.06],
      [[0.05, 0.42, 0], [0.16, 0.56, -0.24], [0.03, 0.3, -0.48], 0.11, 0.05], [[0.24, 0.34, 0.02], [0.42, 0.42, -0.26], [0.04, 0.27, -0.49], 0.12, 0.05], [[0.34, 0.12, -0.04], [0.48, 0.14, -0.34], [0.04, 0.24, -0.49], 0.12, 0.05],
      [[0.3, -0.12, -0.12], [0.4, -0.08, -0.44], [0.03, 0.22, -0.49], 0.12, 0.05], [[0.1, -0.26, -0.24], [0.16, -0.16, -0.56], [0.02, 0.2, -0.49], 0.11, 0.05]),
    // coleta alta
    [[0, 0.26, -0.46], [0, 0.68, -0.95], [0.02, -1.02, -0.72], 0.15, 0.12], ...both([[0.03, 0.26, -0.46], [0.17, 0.58, -0.88], [0.12, -0.78, -0.72], 0.12, 0.1]), [[0, 0.22, -0.46], [0, 0.4, -0.74], [-0.03, -0.62, -0.6], 0.12, 0.1],
  ];
  const locks = (girl ? tied : swept).map(([a, b, c, w, th = w * 0.62]) => {
    const n = 10, pts = [];
    for (let i = 0; i <= n; i++) { const u = i / n, v = 1 - u, k = Math.min(1, 0.72 + u * 1.1) * (1 - u ** 2.4); pts.push([...[0, 1, 2].map((j) => a[j] * v * v + 2 * b[j] * u * v + c[j] * u * u), w * k, th * k]); }
    return { pts, mid: pts[5], reach: Math.max(...pts.map((q) => Math.hypot(q[0] - pts[5][0], q[1] - pts[5][1], q[2] - pts[5][2]) + q[3])) };
  });
  const scalp = (p) => {
    const q = H(p), a = [Math.abs(q[0]), q[1], q[2]];
    let d = ellipsoid(q, [0, 0.07, -0.025], [0.4, 0.393, 0.425]);
    d = smax(d, -ellipsoid(q, [0, -0.24, 0.42], [0.375, girl ? 0.625 : 0.53, 0.42]), 0.02);   // hueco de la cara
    d = smax(d, -ellipsoid(a, [0.42, -0.12, 0], [0.12, 0.17, 0.12]), 0.02);  // y de las orejas
    return smax(d, -(q[1] + 0.3), 0.05) * hh;
  };
  /** el pelo entero, aproximado: solo para las sombras */
  const hair = (p) => {
    const q = H(p); let d = scalp(p) / hh;
    for (const l of locks) if (Math.hypot(q[0] - l.mid[0], q[1] - l.mid[1], q[2] - l.mid[2]) - l.reach < d) for (let i = 2; i < l.pts.length; i += 2) d = Math.min(d, capsule(q, l.pts[i - 2], l.pts[i], l.pts[i - 2][4], l.pts[i][4]));
    return d * hh;
  };
  /** mechón: tubo de sección ovalada, ancho sobre la cabeza y con el lomo redondeado, que se afila hasta la punta */
  function lockMesh({ pts }) {
    const m = 10, p = [], ix = [], v = (q) => new THREE.Vector3(q[0], q[1], q[2]);
    for (let i = 0; i < pts.length - 1; i++) {
      const c = v(pts[i]), T = v(pts[Math.min(i + 1, pts.length - 1)]).sub(v(pts[Math.max(i - 1, 0)])).normalize();
      const N = c.clone().sub(new THREE.Vector3(0, 0.02, -0.06)); if (c.z < -0.5) N.y *= 0.3; N.addScaledVector(T, -N.dot(T)).normalize();
      const B = T.clone().cross(N);
      for (let j = 0; j < m; j++) { const a = (j / m) * Math.PI * 2, x = Math.cos(a), y = Math.sin(a); const q = c.clone().addScaledVector(B, x * pts[i][3]).addScaledVector(N, (y > 0 ? y : y * 0.7) * pts[i][4]); p.push(C[0] + q.x * hh, C[1] + q.y * hh, C[2] + q.z * hh); }
    }
    const e = pts.at(-1), tip = p.length / 3; p.push(C[0] + e[0] * hh, C[1] + e[1] * hh, C[2] + e[2] * hh);
    const r0 = p.length / 3, s = pts[0]; p.push(C[0] + s[0] * hh, C[1] + s[1] * hh, C[2] + s[2] * hh);
    for (let i = 0; i < pts.length - 2; i++) for (let j = 0; j < m; j++) { const a = i * m + j, b = i * m + (j + 1) % m; ix.push(a, a + m, b, b, a + m, b + m); }
    for (let j = 0; j < m; j++) { const o = (pts.length - 2) * m; ix.push(o + j, tip, o + (j + 1) % m, r0, j, (j + 1) % m); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(ix);
    // hacia fuera
    let vol = 0; const P3 = g.attributes.position, A = new THREE.Vector3(), B3 = new THREE.Vector3(), C3 = new THREE.Vector3(); for (let i = 0; i < ix.length; i += 3) vol += A.fromBufferAttribute(P3, ix[i]).dot(B3.fromBufferAttribute(P3, ix[i + 1]).cross(C3.fromBufferAttribute(P3, ix[i + 2])));
    if (vol < 0) { for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i + 1]] = [ix[i + 1], ix[i]]; g.setIndex(ix); }
    g.computeVertexNormals(); return g;
  }
  const ribbon = (p) => { const q = H(p); return Math.min(capsule(q, [0, 0.3, -0.49], [0, 0.35, -0.535], 0.112), capsule(q, [0.05, 0.4, -0.56], [0.16, 0.3, -0.68], 0.03, 0.05), capsule(q, [-0.05, 0.4, -0.56], [-0.16, 0.3, -0.68], 0.03, 0.05)) * hh; };

  // bufanda del pequeño: dos vueltas y una punta por delante, a su izquierda
  const sr = 0.8, sy = top + 0.016;
  const loop = (p, R, r, y, tilt, sq) => { const z = p[2] + 0.004, a = Math.hypot(p[0], z * 1.06) - R; return Math.hypot(a, (p[1] - y + tilt * z) * sq) - r; };
  const scarf = (p) => {
    let d = smin(loop(p, 0.066 * sr, 0.026 * sr, sy - 0.008, 0.36, 0.9), loop(p, 0.062 * sr, 0.022 * sr, sy + 0.014, 0.26, 0.9), 0.006);
    d = smin(d, ellipsoid(p, [0.026, sy - 0.03, 0.072], [0.02, 0.022, 0.016]), 0.008);
    return smin(d, Math.min(strip(p, [[0.028, sy - 0.03, 0.074, 0.6], [0.04, sy - 0.075, 0.084, 0.9], [0.046, sy - 0.12, 0.088, 1.05]], 0.02, 0.005), strip(p, [[0.024, sy - 0.03, 0.078, 0.6], [0.022, sy - 0.07, 0.094, 0.9]], 0.017, 0.005)), 0.008);
  };

  /* ----- pesos ----- */
  const bis = new THREE.Vector3(...capDir).add(new THREE.Vector3(1, 0, 0)).normalize();
  const trunk = (p) => {
    const y = p[1], s = p[0] < 0 ? 'Right' : 'Left', q = Math.abs(p[0]);
    const cuts = [['Hips', mix(P.Hips[1], P.Spine[1], 0.6)], ['Spine', P.Spine1[1]], ['Spine1', P.Spine2[1]], ['Spine2', 9]], out = [];
    let left = 1; const h = 0.05 * t;
    for (const [n, c] of cuts) { const go = smooth(c - h, c + h, y); out.push([n, left * (1 - go)]); left *= go; }
    const cl = 0.75 * smooth(0.035 * t, 0.13 * t, q) * smooth(P.Spine2[1], sh[1], y), th = 0.97 * smooth(hipY + 0.075 * t, hipY - 0.06 * t, y), l = smooth(-0.065 * t, 0.065 * t, p[0]);
    const w = out.map(([n, v]) => [n, v * (1 - cl) * (1 - th)]);
    w.push([`${s}Shoulder`, cl * (1 - th)], ['LeftUpLeg', th * l], ['RightUpLeg', th * (1 - l)]);
    return w;
  };
  const armW = (p, cloth = false) => {
    const s = p[0] < 0 ? 'Right' : 'Left', q = [Math.abs(p[0]), p[1], p[2]], d = q.map((v, i) => v - sh[i]);
    const reach = Math.max(0, capsule(q, sh, el, 0.062 * t)); // el costado y la falda no van con el brazo
    const on = smooth(-0.06 * t, 0.06 * t, d[0] * bis.x + d[1] * bis.y + d[2] * bis.z) * (cloth ? smooth(0.05 * t, 0.005 * t, reach) : 1);
    const f = fpos(q), k = smooth(-0.05 * t, 0.05 * t, f), h = smooth(fl - 0.024 * t, fl + 0.024 * t, f);
    return [...(on < 1 ? trunk(p).map(([n, v]) => [n, v * (1 - on)]) : []), [`${s}Arm`, on * (1 - k)], [`${s}ForeArm`, on * k * (1 - h)], [`${s}Hand`, on * k * h]];
  };
  const tunicW = (p) => armW(p, true);
  const NAMES = ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb'];
  const handW = (p) => {
    const s = p[0] < 0 ? 'Right' : 'Left', q = [Math.abs(p[0]), p[1], p[2]], ds = NAMES.map((_, j) => finger(q, j)), j = ds.indexOf(Math.min(...ds)), f = fingers[j];
    const past1 = (a, b) => { const v = [0, 1, 2].map((i) => b[i] - a[i]), l = Math.hypot(...v); return v.reduce((x, c, i) => x + (q[i] - a[i]) * c, 0) / l; };
    const b = fr * 0.9, k1 = smooth(-b, b, past1(f[0], f[1])) * smooth(fr * 1.4, fr * 0.3, ds[j]), k2 = smooth(-b, b, past1(f[1], f[2])), k3 = smooth(-b, b, past1(f[2], f[3]));
    const base = armW(p), n = (i) => `${s}Hand${NAMES[j]}${i}`;
    return [...base.map(([m, v]) => [m, v * (1 - k1)]), [n(1), k1 * (1 - k2)], [n(2), k1 * k2 * (1 - k3)], [n(3), k1 * k2 * k3]];
  };
  const legW = (p) => {
    const y = p[1], side = 0.03 * t * smooth(hipY - 0.16 * t, hipY - 0.06 * t, y) + 1e-4, l = smooth(-side, side, p[0]), th = smooth(hipY + 0.075 * t, hipY - 0.06 * t, y), k = smooth(kneeY + 0.06 * t, kneeY - 0.06 * t, y), a = smooth(ankleY + 0.05 * t, ankleY - 0.005 * t, y), o = smooth(P.ToeBase[2] - 0.02, P.ToeBase[2] + 0.02, p[2]);
    return [['Hips', 1 - th], ...[['Left', l], ['Right', 1 - l]].flatMap(([s, w]) => [[`${s}UpLeg`, w * th * (1 - k)], [`${s}Leg`, w * th * k * (1 - a)], [`${s}Foot`, w * th * k * a * (1 - o)], [`${s}ToeBase`, w * th * k * a * o]])];
  };
  const headW = (p) => { const n = smooth(top - 0.02 * t, top + 0.02 * t, p[1]), h = smooth(P.Head[1] - 0.04 * t, P.Head[1] + 0.012 * t, p[1] + 0.35 * Math.max(0, p[2])); return [['Spine2', 1 - Math.max(n, h)], ['Neck', Math.max(n, h) - h], ['Head', h]]; };
  const scarfW = (p) => { const n = 0.55 * smooth(sy - 0.05 * sr, sy + 0.03 * sr, p[1]); return [['Spine2', 1 - n], ['Neck', n]]; };

  /* ----- mallas ----- */
  const pos = [], nor = [], J = [], W = [], zone = [], idx = [];
  const bone = (n) => { const i = N(n); if (i < 0) throw new Error(`hueso ${n}`); return i; };
  function push(g, z, weigh) {
    const o = pos.length / 3, a = g.attributes.position, b = g.attributes.normal;
    for (let i = 0; i < a.count; i++) {
      const p = [a.getX(i), a.getY(i), a.getZ(i)], m = new Map();
      for (const [n, v] of weigh(p)) if (v > 1e-3) m.set(n, (m.get(n) ?? 0) + v);
      const w = [...m].sort((x, y) => y[1] - x[1]).slice(0, 4), s = w.reduce((x, y) => x + y[1], 0);
      for (let k = 0; k < 4; k++) { J.push(w[k] ? bone(w[k][0]) : 0); W.push(w[k] ? w[k][1] / s : 0); }
      pos.push(...p); nor.push(b.getX(i), b.getY(i), b.getZ(i)); zone.push(ZONE[z]);
    }
    for (const i of g.index.array) idx.push(o + i);
  }
  let total = 0;
  /** `tris`: triángulos que se dejan (los dos lados juntos) */
  function shape(name, z, f, lo, hi, cell, weigh, tris, { keep, mirror = true, light } = {}) {
    let g = surface(f, mirror ? [Math.max(lo[0], -2 * cell), lo[1], lo[2]] : lo, hi, cell, keep);
    const n0 = g.index.count / 3;
    // se quitan triángulos donde menos se nota, contando también la luz (normales)
    const [ix] = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(g.index.array), g.attributes.position.array, 3, g.attributes.normal.array, 3, [0.5, 0.5, 0.5], null, Math.min(g.index.count, 3 * Math.round(tris * (child ? 0.85 : 1) / (mirror ? 2 : 1))), 1, keep ? ['LockBorder'] : []);
    g.setIndex([...ix]);
    g = compact(g);
    if (light) { const a = g.attributes.position, b = g.attributes.normal; for (let i = 0; i < a.count; i++) b.setXYZ(i, ...light([a.getX(i), a.getY(i), a.getZ(i)], [b.getX(i), b.getY(i), b.getZ(i)])); }
    push(g, z, weigh);
    if (mirror) { const m = g.clone(); for (const k of ['position', 'normal']) { const a = m.attributes[k]; for (let i = 0; i < a.count; i++) a.setX(i, -a.getX(i)); } const q = m.index.array; for (let i = 0; i < q.length; i += 3) [q[i], q[i + 1]] = [q[i + 1], q[i]]; push(m, z, weigh); }
    if (!g.index.count) throw new Error(`${name}: vacío`);
    total += (g.index.count / 3) * (mirror ? 2 : 1); if (process.env.VERBOSE) console.log(' ', name, n0, '→', g.index.count / 3 * (mirror ? 2 : 1));
  }
  const compact = (g) => { const m = new Map(), p = [], n = [], q = []; for (const i of g.index.array) { if (!m.has(i)) { m.set(i, m.size); p.push(...[0, 1, 2].map((k) => g.attributes.position.getComponent(i, k))); n.push(...[0, 1, 2].map((k) => g.attributes.normal.getComponent(i, k))); } q.push(m.get(i)); } const o = new THREE.BufferGeometry(); o.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); o.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); o.setIndex(q); return o; };
  const sym = (f) => (p) => f([Math.abs(p[0]), p[1], p[2]]);
  const c = child ? 0.0055 : 0.0072, hx = wr[0] + 0.14;
  const F = { tunic: sym(tunic), trim: sym(trim), belt: sym(belt), sleeve: sym(sleeve), bracer: sym(bracer), hand: sym(hand), legs: sym(legs), boot: sym(boot), flap: sym(flap), sole: sym(sole), head, hair, pouch, chest: sym(chest), ...(girl ? { ribbon } : { strap }), ...(child ? { scarf } : { sash }) };
  const zT = 0.2 * t, whole = { mirror: false }, HEAD = () => [['Head', 1]];
  // la cara recibe la luz como un óvalo liso: con dos tonos, los pómulos y la barbilla dibujarían sombras sueltas
  const faceLight = (p, n) => {
    const q = H(p), k = 0.92 * smooth(-0.12, 0.06, q[2]) * smooth(0.4, 0.33, Math.abs(q[0])) * smooth(-0.56, -0.44, q[1]) * (1 - 0.75 * Math.exp(-((q[0] / 0.045) ** 2) - ((q[1] + 0.13) / 0.055) ** 2)), o = new THREE.Vector3(q[0], (q[1] + 0.03) * 0.55, q[2] + 0.08).normalize();
    return new THREE.Vector3(...n).multiplyScalar(1 - k).addScaledVector(o, k).normalize().toArray();
  };
  shape('túnica', 'tunic', F.tunic, [-0.36 * t, hem - 0.02, -zT], [0.36 * t, top + 0.06 * t, zT], c * 0.85, tunicW, 5200, whole);
  shape('camisa', 'shirt', F.chest, [-0.09 * t, vy - 0.05 * t, -0.09 * t], [0.09 * t, top + 0.04 * t, zT], c * 0.6, trunk, 700, whole);
  shape('cordón', 'leather', lace, [-0.03 * t, vy, 0.02 * t], [0.03 * t, vy + 0.06 * t, zT], 0.002 * t, trunk, 100, whole);
  shape('ribete', 'shirt', F.trim, [-0.22 * t, hem - 0.02, -zT], [0.22 * t, hem + 0.04 * t, zT], c * 0.5, tunicW, 1300, whole);
  shape('cinturón', 'leather', F.belt, [-0.2 * t, waist - 0.035 * t, -0.18 * t], [0.2 * t, waist + 0.03 * t, 0.18 * t], c * 0.75, trunk, 640, whole);
  shape('punta', 'leather', beltEnd, [-0.09 * t, waist - 0.08 * t, 0.04 * t], [0, waist + 0.02 * t, zT], 0.004 * t, trunk, 120, whole);
  shape('hebilla', 'gold', buckle, [-0.05 * t, waist - 0.04 * t, 0.02], [0.05 * t, waist + 0.04 * t, 0.18 * t], 0.0035 * t, trunk, 180, whole);
  shape('bolsa', 'leather', pouch, [px - 0.05 * t, py - 0.06 * t, -0.04 * t], [px + 0.05 * t, py + 0.06 * t, 0.1 * t], 0.0055 * t, () => [['Hips', 1]], 300, whole);
  shape('cierre', 'gold', pouchPin, [px - 0.05 * t, py - 0.02 * t, 0.01 * t], [px - 0.015 * t, py + 0.015 * t, 0.05 * t], 0.003 * t, () => [['Hips', 1]], 40, whole);
  if (!girl) {
    shape('correa', 'leather', strap, [-0.15 * t, waist, -zT], [0.17 * t, top + 0.04 * t, zT], 0.0045 * t, trunk, 900, whole);
    shape('hebilla2', 'gold', strapBuckle, [buckleAt[0] - 0.035 * t, buckleAt[1] - 0.035 * t, buckleAt[2] - 0.02 * t], [buckleAt[0] + 0.035 * t, buckleAt[1] + 0.035 * t, buckleAt[2] + 0.02 * t], 0.0028 * t, trunk, 180, whole);
  }
  if (child) shape('bufanda', 'scarf', scarf, [-0.09, sy - 0.14, -0.1], [0.09, sy + 0.06, 0.12], 0.0045, scarfW, 1500, whole);
  else shape('faja', 'scarf', sash, [-0.2, hem - 0.01, -0.18], [0.22, waist + 0.08, 0.2], 0.005, tunicW, 1700, whole);
  shape('mangas', 'shirt', F.sleeve, [sh[0] - 0.05 * t, wr[1] - 0.03 * t, -0.1 * t], [hx, sh[1] + 0.08 * t, 0.12 * t], c * 0.8, armW, 1300, { keep: (p) => past(p) > -0.012 * t && fpos(p) < fl * 0.5 });
  shape('brazaletes', 'leather', F.bracer, [el[0] - 0.05 * t, wr[1] - 0.08 * t, -0.1 * t], [hx, el[1] + 0.05 * t, 0.12 * t], c * 0.65, armW, 1300);
  shape('manos', 'skin', F.hand, [el[0], wr[1] - 0.22 * t, -0.1 * t], [hx + 0.06 * t, wr[1] + 0.08 * t, 0.19 * t], child ? 0.0034 : 0.0043, handW, 3400, { keep: (p) => fpos(p) > fl * 0.86 });
  shape('pantalón', 'trousers', F.legs, [-0.22 * t, shaft - 0.05 * t, -0.16 * t], [0.22 * t, waist, 0.16 * t], c * 0.85, legW, 2800, { ...whole, keep: (p) => p[1] > shaft - 0.03 * t });
  shape('botas', 'boots', F.boot, [0, -0.01, -0.12], [0.24, shaft + 0.03 * t, 0.22], c * 0.8, legW, 2200);
  shape('vueltas', 'cuff', F.flap, [0, shaft - 0.08 * t, -0.12], [0.24, shaft + 0.03 * t, 0.14], c * 0.55, legW, 1100);
  shape('suelas', 'sole', F.sole, [0, -0.01, -0.12], [0.24, 0.035, 0.22], c * 0.8, legW, 440);
  shape('cabeza', 'skin', head, [-0.18, top - 0.035 * t, -0.13], [0.18, C[1] + 0.13, 0.16], 0.0048, headW, 3400, { ...whole, light: faceLight });
  shape('casco', 'hair', scalp, [-0.13, chin, -0.15], [0.13, C[1] + 0.15, 0.13], 0.005, HEAD, 1000, whole);
  for (const l of locks) { const g = lockMesh(l); total += g.index.count / 3; push(g, 'hair', HEAD); }
  if (girl) shape('cinta', 'scarf', ribbon, [-0.08, C[1] + 0.04, -0.22], [0.08, C[1] + 0.15, -0.09], 0.0045, HEAD, 400, whole);
  if (process.env.VERBOSE) console.log('  total', total);

  // rasgos: láminas pegadas a la cara
  const onFace = (x, y, lift) => { // x, y en unidades de cabeza
    const p = [x * hh, C[1] + y * hh, C[2] + 0.55 * hh]; for (let i = 0; i < 60; i++) { const d = face(p); if (d < 1e-5) break; p[2] -= d * 0.8; }
    p[2] += lift; return p;
  };
  const e = 1e-3, nrm = (p) => { const g = [0, 1, 2].map((k) => { const a = [...p], b = [...p]; a[k] += e; b[k] -= e; return face(a) - face(b); }), l = Math.hypot(...g); return g.map((v) => v / l); };
  function decal(z, lift, nu, nv, at) { // at(u, v) → [x, y]; u alrededor o a lo largo, v a lo ancho
    const p = [], n = [], ix = [];
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) { const q = onFace(...at(i / nu, j / nv), 0), m = nrm(q); p.push(q[0] + m[0] * lift, q[1] + m[1] * lift, q[2] + m[2] * lift); n.push(...faceLight(q, m)); }
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const a = i * (nv + 1) + j, b = a + nv + 1; ix.push(a, b, a + 1, b, b + 1, a + 1); }
    // que mire hacia fuera
    const v = (k) => new THREE.Vector3(...p.slice(k * 3, k * 3 + 3)), k = 3 * (nv * 2 * Math.floor(nu / 3) + 2), N3 = v(ix[k + 1]).sub(v(ix[k])).cross(v(ix[k + 2]).sub(v(ix[k])));
    if (N3.z < 0) for (let i = 0; i < ix.length; i += 3) [ix[i], ix[i + 1]] = [ix[i + 1], ix[i]];
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); g.setIndex(ix);
    push(mergeVertices(g, 1e-6), z, () => [['Head', 1]]);
  }
  const ex = 0.158, ey = -0.045, ew = child ? 0.09 : girl ? 0.083 : 0.08, eh = child ? 0.1 : girl ? 0.083 : 0.076;
  const TAU = Math.PI * 2;
  /** contorno del ojo: redondo por arriba, más plano por abajo y con el rabillo algo alto */
  const eye = (s, a) => { const c0 = Math.cos(a), s0 = Math.sin(a); return [s * (ex + ew * c0), ey + eh * (s0 > 0 ? s0 * 0.96 : s0 * 0.86) + 0.012 * c0]; };
  for (const s of [1, -1]) {
    const disc = (z, lift, cx, cy, rx, ry) => decal(z, lift, 28, 4, (u, v) => { // recortado por el contorno del ojo
      const a = u * TAU; let x = cx + rx * v * Math.cos(a), y = cy + ry * v * Math.sin(a);
      const dx = (x * s - ex) / ew, dy = (y - ey - 0.012 * dx) / (eh * (y > ey ? 0.96 : 0.86)), r = Math.hypot(dx, dy); if (r > 0.985) { x = s * (ex + (dx / r) * 0.985 * ew); y = ey + (y - ey) / r * 0.985; } return [x, y]; });
    decal('eyeWhite', 0.0006, 32, 5, (u, v) => { const [x, y] = eye(s, u * TAU); return [mix(s * ex, x, v), mix(ey, y, v)]; });
    const ix = s * (ex - 0.006), ir = ew * 0.76, ih = eh * 0.84;
    disc('dark', 0.001, ix, ey + 0.004, ir, ih); disc('iris', 0.0014, ix, ey - 0.002, ir * 0.86, ih * 0.86); disc('dark', 0.0018, ix, ey + 0.002, ir * 0.45, ih * 0.5);
    disc('eyeWhite', 0.0022, ix + 0.024, ey + 0.036, 0.0165, 0.02); disc('eyeWhite', 0.0022, ix - 0.02, ey - 0.034, 0.008, 0.009);
    // pestañas: raya gruesa por arriba que sale un poco por fuera, y ceja
    decal('dark', 0.0026, 20, 2, (u, v) => { const a = mix(Math.PI * 0.99, -0.03 * Math.PI, u), [x, y] = eye(s, a), k = 0.006 + 0.02 * Math.sin(Math.PI * Math.min(1, u * 0.62 + 0.12)), o = (v - 0.25) * k; return [x + s * Math.cos(a) * o * 1.2 + (u > 0.9 ? s * (u - 0.9) * 0.12 : 0), y + Math.sin(a) * o * 1.3 + (u > 0.9 ? (u - 0.9) * 0.1 : 0)]; });
    decal('hair', 0.0016, 14, 2, (u, v) => { const x = mix(0.075, 0.245, u), k = 0.027 * Math.sin(Math.PI * mix(0.18, 0.97, u)) ** 0.7; return [s * x, ey + eh + 0.052 + 0.03 * Math.sin(Math.PI * u * 0.75) + 0.014 * (1 - u) + (v - 0.5) * k]; });
    decal('blush', 0.0004, 20, 3, (u, v) => [s * 0.222 + 0.042 * v * Math.cos(u * TAU), -0.205 + 0.023 * v * Math.sin(u * TAU)]);
  }
  decal('mouth', 0.0006, 16, 2, (u, v) => { const x = mix(-0.062, 0.062, u), k = 0.013 * Math.sin(Math.PI * mix(0.12, 0.88, u)); return [x + 0.004, -0.272 + 0.9 * x * x * 6 + (v - 0.5) * k]; });

  /* ----- sombra suave entre piezas (tela contra piel, axilas, bajo el pelo…) ----- */
  const all = Object.values(F), ao = pos.length / 3;
  const near = (p) => { let d = 1; for (const f of all) d = Math.min(d, f(p)); return d; };
  const reg = new Uint8Array(ao * 4);
  for (let i = 0; i < ao; i++) {
    let o = 0; for (let k = 1; k <= 4; k++) { const h = k * 0.014; o += Math.max(0, h - near([0, 1, 2].map((a) => pos[i * 3 + a] + nor[i * 3 + a] * h))) / h * 0.5 ** (k - 1); }
    const flat = zone[i] >= ZONE.eyeWhite; // los rasgos no se sombrean
    reg.set([zone[i], flat ? 255 : Math.round(255 * (1 - (zone[i] === ZONE.skin || zone[i] === ZONE.hair ? 0.32 : 0.5) * clamp(o / 1.875))), 0, 0], i * 4);
  }

  /* ----- glTF ----- */
  const doc = new Document(), buf = doc.createBuffer(), acc = (type, a) => doc.createAccessor().setType(type).setArray(a).setBuffer(buf);
  const nodes = joints.map((j) => doc.createNode(j.getName().replace(':', ''))), root = doc.createNode('Hero');
  const ibm = new Float32Array(nodes.length * 16);
  objs.forEach((o, i) => {
    const pi = objs.indexOf(o.parent), n = o.name.replace('mixamorig', ''), side = /^Right/.test(n) ? -1 : 1, base = n.replace(/^(Left|Right)/, ''), q = P[/^(Left|Right)/.test(n) ? base : n];
    (pi < 0 ? root : nodes[pi]).addChild(nodes[i]);
    const m = rig.inverses[i].clone().invert(); m.setPosition(0, 0, 0);
    if (/^(Left|Right)/.test(n) && onArm(base)) m.premultiply(new THREE.Matrix4().makeRotationZ(-side * ARM_DOWN));
    // la malla queda centrada en el eje del esqueleto y en las unidades del avatar
    m.setPosition((q[0] * side + x0) / rig.scale, q[1] / rig.scale, q[2] / rig.scale);
    m.invert().toArray(ibm, i * 16);
  });
  const sk = doc.createSkin('Hero').setInverseBindMatrices(acc('MAT4', ibm)); nodes.forEach((n) => sk.addJoint(n));
  const v = new Float32Array(pos.map((x, i) => (x + (i % 3 ? 0 : x0)) / rig.scale));
  const prim = doc.createPrimitive().setIndices(acc('SCALAR', new Uint32Array(idx))).setMaterial(doc.createMaterial('Hero').setRoughnessFactor(0.85))
    .setAttribute('POSITION', acc('VEC3', v)).setAttribute('NORMAL', acc('VEC3', new Float32Array(nor))).setAttribute('JOINTS_0', acc('VEC4', new Uint8Array(J))).setAttribute('WEIGHTS_0', acc('VEC4', new Float32Array(W))).setAttribute('_ZONE', acc('VEC4', reg));
  doc.createScene().addChild(root.addChild(doc.createNode('HeroMesh').setMesh(doc.createMesh('Hero').addPrimitive(prim)).setSkin(sk)));
  return { doc, tris: idx.length / 3 };
}

for (const age of process.argv[2] ? [process.argv[2]] : AGES) {
  console.log(age);
  const { doc, tris } = build(age), out = `${DIR}${HERO_FILE[age]}.glb`;
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  await io.write(out, doc);
  console.log(out, `${tris} triángulos, ${(statSync(out).size / 1024).toFixed(0)} KB`);
}
process.exit(0);
