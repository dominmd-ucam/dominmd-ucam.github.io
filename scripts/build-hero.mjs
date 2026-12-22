// Monta a los aventureros (public/models/avatar/Hero.*.glb): tres personajes propios y sin armas, chico, chica y pequeño.
// Las piezas se diseñan aparte, en 3D Builds, y se exportan a STL, una por pieza y en sus propios ejes, con los nombres `adulto_torso.stl`,
// `chica_pelo.stl`, `nino_bota_izq.stl`… Los STL no están en el repositorio.
// Aquí se colocan en las articulaciones del diseño, se reflejan las del lado izquierdo, se aligeran, se pesan sobre los huesos del avatar (más cuatro
// huesos para la falda, que en el juego siguen a los muslos) y se guardan con el número de zona de cada vértice; los colores los pone el juego.
// Uso: node scripts/build-hero.mjs <carpeta con los STL> [adult|girl|child]
import { readFileSync, statSync } from 'node:fs';
import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import draco3d from 'draco3dgltf';
import { createServer } from 'vite';

const DIR = 'public/models/avatar/', STL = process.argv[2], ARM_OUT = Math.PI / 6; // brazos separados 30° al enlazar: ni pegados al cuerpo ni en cruz
if (!STL) throw new Error('Uso: node scripts/build-hero.mjs <carpeta con los STL> [adult|girl|child]');
const vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error' });
const { AGES, HERO_FILE, HERO_SKIRT, HERO_ZONES } = await vite.ssrLoadModule('/src/avatar/hero.ts');
await vite.close();
const ZONE = Object.fromEntries(Object.keys(HERO_ZONES).map((k, i) => [k, i]));
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder, 'draco3d.decoder': await draco3d.createDecoderModule() });

/* ---------- huesos del avatar: de aquí salen los nombres, el árbol y la orientación de cada uno en reposo ---------- */
const arm = await io.read(`${DIR}Armature.glb`), skin0 = arm.getRoot().listSkins()[0], joints = skin0.listJoints();
const bones = joints.map((j, i) => ({ name: j.getName().replace(':', '').replace('mixamorig', ''), parent: joints.indexOf(j.getParentNode()), rest: new THREE.Matrix4().fromArray(skin0.getInverseBindMatrices().getElement(i, [])).invert() }));
const hipsAt = bones.findIndex((b) => b.name === 'Hips');

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const add = (a, b) => a.map((v, i) => v + b[i]), sub = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0), mul = (a, k) => a.map((v) => v * k), mix3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const unit = (a) => mul(a, 1 / Math.hypot(...a));

/** Medidas del diseño (mm), las mismas que las del ensamblaje main.asm. */
const DESIGN = {
  adult: { id: 'adulto', H: 1700, tob: 105, m: 345, p: 420, c: 1.02, top: 265.8, hx: 170, ca: 86, ua: 270, la: 240, g: 1, hand: 1.06, foot: 1.1667, wide: 1.17 },
  girl: { id: 'chica', H: 1660, tob: 98, m: 345, p: 407, c: 0.98, top: 247.6, hx: 136, ca: 80, ua: 258, la: 230, g: 0.88, hand: 0.88, foot: 1.0889, wide: 1 },
  child: { id: 'nino', H: 1150, tob: 78, m: 214, p: 238, c: 0.81, top: 272.7, hx: 113, ca: 86 * 0.74, ua: 168, la: 150, g: 0.74, hand: 0.76, foot: 0.8667, wide: 1.17 },
};
DESIGN.adult.ca *= 1; DESIGN.girl.ca *= 0.88;

function build(age) {
  const D = DESIGN[age], girl = age === 'girl', child = age === 'child', a = D.g;
  const e = (D.H - (D.tob + D.m * 0.978 + D.p) - D.top * D.c) / 578, c = D.c; // e: escala de alto del tronco
  const hip = D.tob + D.m + D.p; // con las piernas rectas
  /* ----- articulaciones, en mm y en los ejes del diseño (x a su izquierda, −y delante, z arriba) ----- */
  const waist = hip + 130 * e, sh = [D.hx, 0, waist + 278 * e], neck = [0, 4 * a, waist + 388 * e], nape = [0, 4 * a, neck[2] + 60 * e];
  const down = [Math.sin(ARM_OUT), 0, -Math.cos(ARM_OUT)], el = add(sh, mul(down, D.ua)), wr = add(el, mul(down, D.la));
  const kn = [D.ca + 36 * a, 0, hip - D.m], an = [kn[0] + 34 * a, 0, D.tob], side = [Math.cos(ARM_OUT), 0, Math.sin(ARM_OUT)];
  const onArm = (o, [x, y, z]) => add(o, add(mul(side, x), add([0, y, 0], mul(down, -z)))); // punto de los ejes de una pieza del brazo
  const turn = 8 * Math.PI / 180, w = D.foot * D.wide, ball = [an[0] + Math.sin(turn) * 92 * w, -Math.cos(turn) * 92 * w, 30 * D.foot];
  const h = D.hand, FINGERS = { Index: [-33, 54], Middle: [-11, 64], Ring: [12, 58], Pinky: [33, 44] }, fingers = {};
  for (const [n, [y, l]] of Object.entries(FINGERS)) fingers[n] = [[1.8, y, -62], [1.8, y * 1.1, -66 - l * 0.5], [-10.8, y * 1.12, -66 - l * 0.92], [-27, y * 1.08, -60 - l]];
  fingers.Thumb = [[-2, -26, -14], [-8, -46, -34], [-14, -55, -56], [-20, -56, -76]];
  for (const n in fingers) fingers[n] = fingers[n].map((p) => onArm(wr, mul(p, h)));
  const P = { Hips: [0, 0, hip + 0.05 * D.H], Spine: [0, 0, waist], Spine1: [0, 4 * a, waist + 120 * e], Spine2: [0, 6 * a, waist + 235 * e], Neck: neck, Head: nape, Head_end: [0, 0, D.H],
    Shoulder: [0.3 * D.hx, 4 * a, waist + 290 * e], Arm: sh, ForeArm: el, Hand: wr, UpLeg: [D.ca, 0, hip], Leg: kn, Foot: an, ToeBase: ball, Toe_End: add(ball, [10 * w, -70 * w, 0]) };
  for (const n in fingers) for (let i = 0; i < 4; i++) P[`Hand${n}${i + 1}`] = fingers[n][i];
  const skirt = { SkirtFront: [0, -60 * a, hip + 110 * e], SkirtBack: [0, 60 * a, hip + 110 * e] };

  /* ----- pesos: dependen solo del sitio, así dos piezas que se tocan se mueven igual y no se abren ----- */
  const trunk = ([, , z]) => { const t = z - waist, s = smooth(-24 * e, 34 * e, t), s1 = smooth(80 * e, 160 * e, t), s2 = smooth(190 * e, 280 * e, t); return [['Hips', 1 - s], ['Spine', s - Math.min(s, s1)], ['Spine1', Math.min(s, s1) - s2], ['Spine2', s2]]; };
  const S = (x) => x < 0 ? 'Right' : 'Left', L = (p) => [Math.abs(p[0]), p[1], p[2]];
  const out = unit(add(down, [1, 0, 0])), r = 58 * a;
  const armW = (p, cloth) => {
    const s = S(p[0]), q = L(p), d = sub(q, sh), v = clamp(dot(d, down) / D.ua, 0, 1), reach = Math.hypot(...sub(d, mul(down, v * D.ua))) - r;
    const on = smooth(-0.55 * r, 0.55 * r, dot(d, out)) * (cloth ? smooth(0.6 * r, 0.12 * r, reach) : 1), f = dot(sub(q, el), down), k = smooth(-42 * a, 42 * a, f), hd = smooth(-20 * h, 14 * h, f - D.la);
    return [...(on < 1 ? trunk(p).map(([n, x]) => [n, x * (1 - on)]) : []), [`${s}Arm`, on * (1 - k)], [`${s}ForeArm`, on * k * (1 - hd)], [`${s}Hand`, on * k * hd]];
  };
  const seg = (p, u, v) => { const d = sub(v, u), t = clamp(dot(sub(p, u), d) / dot(d, d)); return Math.hypot(...sub(p, mix3(u, v, t))); };
  const handW = (p) => {
    const s = S(p[0]), q = L(p), base = armW(p);
    const near = Object.entries(fingers).map(([n, f]) => [n, Math.min(seg(q, f[0], f[1]), seg(q, f[1], f[2]), seg(q, f[2], f[3]))]).sort((x, y) => x[1] - y[1]), [n, d] = near[0], f = fingers[n];
    const past = (i) => dot(sub(q, f[i]), unit(sub(f[i + 1], f[i]))), b = 9 * h;
    const k1 = 0.8 * smooth(-b, b, past(0)) * smooth(26 * h, 14 * h, d), k2 = smooth(-b, b, past(1)), k3 = smooth(-b, b, past(2)), N = (i) => `${s}Hand${n}${i}`;
    return [...base.map(([m, v]) => [m, v * (1 - k1)]), [N(1), k1 * (1 - k2)], [N(2), k1 * k2 * (1 - k3)], [N(3), k1 * k2 * k3]];
  };
  const legW = (p) => {
    const [x, y, z] = p, W = 26 * a * smooth(hip - 90 * a, hip - 20 * a, z) + 0.01, l = smooth(-W, W, x), th = smooth(hip + 46 * a, hip - 50 * a, z), k = smooth(kn[2] + 48 * a, kn[2] - 48 * a, z), f = smooth(an[2] + 34 * a, an[2] - 14 * a, z);
    const t = smooth(-22 * w, 22 * w, -(y - ball[1])) * f;
    return [['Hips', 1 - th], ...[['Left', l], ['Right', 1 - l]].flatMap(([s, v]) => [[`${s}UpLeg`, v * th * (1 - k)], [`${s}Leg`, v * th * k * (1 - f)], [`${s}Foot`, v * th * k * f * (1 - t)], [`${s}ToeBase`, v * th * k * t]])];
  };
  const headW = ([, y, z]) => { const n = smooth(neck[2] - 20 * e, neck[2] + 24 * e, z), k = smooth(nape[2] - 34 * a, nape[2] + 14 * a, z - 0.35 * y); return [['Spine2', 1 - Math.max(n, k)], ['Neck', Math.max(n, k) - k], ['Head', k]]; };
  const HEAD = () => [['Head', 1]], CHEST = ([, , z]) => { const n = 0.5 * smooth(neck[2] - 40 * e, neck[2] + 30 * e, z); return [['Spine2', 1 - n], ['Neck', n]]; };
  // por delante, el costado del bajo va cosido al muslo: con la pierna doblada la esquina se queda fuera
  const skirtW = (n) => ([x, , z]) => {
    const l = smooth(-78 * a, 78 * a, x), k = smooth(hip + 122 * e, hip + 78 * e, z), u = n === 'SkirtFront' ? smooth(50 * a, 105 * a, Math.abs(x)) * smooth(hip + 95 * e, hip + 45 * e, z) : 0;
    return [['Hips', 1 - k], [`Left${n}`, k * l * (1 - u)], [`Right${n}`, k * (1 - l) * (1 - u)], [`${S(x)}UpLeg`, k * u]];
  };

  /* ----- piezas ----- */
  const pos = [], nor = [], J = [], W = [], zone = [], idx = [], names = [...bones.map((b) => b.name), ...HERO_SKIRT];
  const bone = (n) => { const i = names.indexOf(n); if (i < 0) throw new Error(`hueso ${n}`); return i; };
  let total = 0;
  /** la cara recibe la luz como un óvalo liso: con dos tonos, los pómulos y la barbilla dibujarían sombras sueltas */
  const faceLight = (p, n) => {
    const q = [p[0] / (100 * c), (p[2] - nape[2]) / (100 * c) - 0.72, -(p[1] - nape[1]) / (100 * c)];
    const k = 0.9 * smooth(0.05, 0.4, q[2]) * smooth(1, 0.82, Math.abs(q[0])) * smooth(-1.32, -1.08, q[1]) * (1 - 0.8 * Math.exp(-((q[0] / 0.11) ** 2) - ((q[1] + 0.33) / 0.14) ** 2));
    return unit(add(mul(n, 1 - k), mul(unit([q[0] * 0.9, -(q[2] + 0.35), q[1] * 0.55 + 0.05]), k)));
  };
  /**
   * `at`: lleva un punto de la pieza a su sitio (mm); `tris`: triángulos que se dejan (los dos lados juntos); `drop(p, n)`: caras que nunca se ven;
   * `mirror`: se repite reflejada en el otro lado.
   */
  function part(name, z, at, weigh, tris, { mirror = false, drop, light, lift = 0, from = D.id } = {}) {
    const buf = readFileSync(`${STL}/${from}_${name}.stl`);
    let g = new STLLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)); g.deleteAttribute('normal');
    g = mergeVertices(g, 1e-3);
    const A = g.attributes.position; for (let i = 0; i < A.count; i++) A.setXYZ(i, ...at([A.getX(i), A.getY(i), A.getZ(i)]));
    g.computeVertexNormals();
    const V = A.array, N = g.attributes.normal.array, get = (T, i) => [T[i * 3], T[i * 3 + 1], T[i * 3 + 2]];
    let ix = [...g.index.array];
    if (drop) { const keep = []; for (let i = 0; i < ix.length; i += 3) { const t = [ix[i], ix[i + 1], ix[i + 2]]; if (!t.every((k) => drop(get(V, k), get(N, k)))) keep.push(...t); } ix = keep; }
    const n0 = ix.length / 3, scale = 1 / Math.max(...[0, 1, 2].map((k) => { let lo = 1e9, hi = -1e9; for (let i = k; i < V.length; i += 3) { lo = Math.min(lo, V[i]); hi = Math.max(hi, V[i]); } return hi - lo; }));
    // se quitan triángulos donde menos se nota, contando también la luz (normales); el peso, a la misma escala en todas las piezas
    const want = 3 * Math.round(tris / (mirror ? 2 : 1)), nw = 9 * scale;
    if (ix.length > want) ix = [...MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(ix), V, 3, N, 3, [nw, nw, nw], null, want, 1, [])[0]];
    for (const s of mirror ? [1, -1] : [1]) {
      const map = new Map(), o = pos.length / 3;
      for (const i of ix) if (!map.has(i)) {
        map.set(i, map.size);
        let n = get(N, i); const p0 = get(V, i), p = [p0[0] * s + 0, p0[1], p0[2]];
        if (lift) { p[0] += n[0] * lift * s; p[1] += n[1] * lift; p[2] += n[2] * lift; }
        n = [n[0] * s, n[1], n[2]]; if (light) n = light(p, n);
        const m = new Map(); for (const [b, v] of weigh(p)) if (v > 1e-3) m.set(b, (m.get(b) ?? 0) + v);
        const top = [...m].sort((x, y) => y[1] - x[1]).slice(0, 4), sum = top.reduce((x, y) => x + y[1], 0);
        for (let k = 0; k < 4; k++) { J.push(top[k] ? bone(top[k][0]) : 0); W.push(top[k] ? top[k][1] / sum : 0); }
        pos.push(...p); nor.push(...n); zone.push(ZONE[z]);
      }
      for (let i = 0; i < ix.length; i += 3) { const t = [ix[i], ix[i + 1], ix[i + 2]].map((k) => o + map.get(k)); idx.push(...(s < 0 ? [t[1], t[0], t[2]] : t)); }
    }
    total += (ix.length / 3) * (mirror ? 2 : 1);
    if (process.env.VERBOSE) console.log(' ', name, n0 * (mirror ? 2 : 1), '→', ix.length / 3 * (mirror ? 2 : 1));
  }
  const move = (o) => (p) => add(p, o), both = { mirror: true }, base = move([0, 0, hip]), chest = move([0, 0, waist]), face = move(nape), throat = move(neck);
  const q = child ? 0.9 : 1, T = (n) => Math.round(n * q), leg = (o) => move(o), eyes = { drop: (_, n) => n[1] > 0.1, light: faceLight };
  // oreja redonda y pegada a la cabeza
  const ear = ([x, y, z]) => { const u = Math.abs(x) / c, k = u - 93; return k <= 0 || y < 0 ? [x, y, z] : [Math.sign(x) * (93 + 0.3 * k) * c, y - 0.5 * k * c, z - 0.69 * k * c]; };
  // la falda es solo el bajo corto del chaleco
  const HEM = 0.62, hem = ([x, y, z]) => { const top = 110 * e, k = z < top ? HEM : 1; return base([x, y, top + (z - top) * k]); };
  const inTorso = (p) => p[2] > waist + 26 * e;
  // tronco
  part('pelvis', 'trousers', base, legW, T(500));
  part('torso', 'tunic', chest, (p) => armW(p, true), T(3600), { lift: 7 * a, drop: (p) => Math.hypot(...sub(L(p), sh)) < 40 * a });
  part('solapa', 'tunic', throat, CHEST, T(700));
  part('camisa', 'shirt', chest, (p) => p[2] > neck[2] - 60 * e ? CHEST(p) : trunk(p), T(500));
  part('cinturon', 'leather', base, trunk, T(1100)); part('hebilla', 'gold', base, trunk, T(340));
  for (const [d, n] of [['delante', 'SkirtFront'], ['detras', 'SkirtBack']]) {
    part(`faldon_${d}`, 'tunic', hem, skirtW(n), T(1300), { drop: inTorso }); part(`ribete_${d}`, 'cuff', hem, skirtW(n), T(560));
  }
  if (girl) part('faja', 'scarf', base, trunk, T(600));
  else { const k = a / DESIGN.child.g; part('bufanda', 'scarf', (p) => throat(mul(p, k)), CHEST, 1700, { from: 'nino' }); }
  // cabeza
  part('cuello', 'skin', throat, headW, T(200));
  part('rostro', 'skin', (p) => face(ear(p)), HEAD, 3400, { light: faceLight });
  part('pelo', 'hair', face, HEAD, girl ? 5200 : 7600);
  part('ojos', 'eyeWhite', face, HEAD, 500, { ...eyes, lift: 0.3 }); part('iris', 'iris', face, HEAD, 1300, { ...eyes, lift: 0.6 }); part('pupilas', 'dark', face, HEAD, 2200, { ...eyes, lift: 0.9 }); part('boca', 'mouth', face, HEAD, 260, { ...eyes, lift: 0.4 });
  if (girl) { part('coleta', 'hair', face, HEAD, 1900); part('cinta', 'scarf', face, HEAD, 300); }
  // brazos y piernas
  const shoulder = (p) => onArm(sh, p), elbow = (p) => onArm(el, p), wrist = (p) => onArm(wr, p), aw = (p) => armW(p);
  part('manga_izq', 'shirt', shoulder, aw, T(2000), both); part('brazo_izq', 'shirt', shoulder, aw, T(1100), { ...both, drop: (p) => dot(sub(p, sh), down) < 0.42 * D.ua });
  part('antebrazo_izq', 'shirt', elbow, aw, T(1200), both);
  part('mano_izq', 'skin', wrist, handW, T(2600), both);
  const hipL = [D.ca, 0, hip], noInside = (lim) => ({ ...both, drop: (p) => p[2] < lim });
  part('muslo_izq', 'trousers', leg(hipL), legW, T(1900), both); part('pierna_izq', 'trousers', leg(kn), legW, T(900), noInside(kn[2] - 0.42 * D.p));
  part('cana_izq', 'boots', leg(kn), legW, T(1700), both); part('vuelta_izq', 'cuff', leg(kn), legW, T(800), both);
  part('bota_izq', 'boots', leg(an), legW, T(2000), both); part('suela_izq', 'sole', leg(an), legW, T(600), both);
  if (process.env.VERBOSE) console.log('  total', total);

  /* ----- sombra suave entre piezas: rayos cortos contra la superficie en vóxeles ----- */
  const cell = 5, R = 60, solid = new Set(), key = (x, y, z) => (Math.floor(x / cell) + 512) * 2 ** 20 + (Math.floor(y / cell) + 512) * 1024 + Math.floor(z / cell) + 64, at = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  for (let i = 0; i < idx.length; i += 3) {
    const [u, v, t] = [at(idx[i]), at(idx[i + 1]), at(idx[i + 2])], n = Math.ceil(Math.max(Math.hypot(...sub(v, u)), Math.hypot(...sub(t, u)), Math.hypot(...sub(t, v))) / (cell * 0.7));
    for (let x = 0; x <= n; x++) for (let y = 0; y <= n - x; y++) solid.add(key(...add(u, add(mul(sub(v, u), x / n), mul(sub(t, u), y / n)))));
  }
  const DIRS = Array.from({ length: 48 }, (_, i) => { const z = 1 - (2 * i + 1) / 48, s = Math.sqrt(1 - z * z), f = i * 2.39996; return [s * Math.cos(f), s * Math.sin(f), z]; });
  const n = pos.length / 3, reg = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const p = at(i), m = [nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]], flat = zone[i] >= ZONE.eyeWhite; let hit = 0, sum = 0;
    if (!flat) for (const d of DIRS) { const k = dot(d, m); if (k < 0.2) continue; sum += k; for (let s = cell * 2.4; s < R; s += cell) if (solid.has(key(...add(p, mul(d, s))))) { hit += k * (1 - s / R); break; } }
    reg.set([zone[i], flat ? 255 : Math.round(255 * (1 - (zone[i] === ZONE.skin || zone[i] === ZONE.hair ? 0.5 : 0.7) * Math.min(1, hit / (sum || 1)))), 0, 0], i * 4);
  }

  /* ----- glTF: metros y Y arriba, como el juego ----- */
  const doc = new Document(), bufr = doc.createBuffer(), acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(bufr), Y = ([x, y, z]) => [x, z, -y];
  const nodes = names.map((s) => doc.createNode(HERO_SKIRT.includes(s) ? s : `mixamorig${s}`)), root = doc.createNode('Hero'), ibm = new Float32Array(nodes.length * 16);
  names.forEach((name, i) => {
    const b = bones[i], cut = HERO_SKIRT.includes(name), sd = /^Right/.test(name) ? -1 : 1, key = name.replace(/^(Left|Right)/, ''), p = (cut ? skirt : P)[key];
    if (!p && !/_?end$/i.test(name)) throw new Error(`sin sitio para ${name}`);
    (b && b.parent < 0 ? root : nodes[b ? b.parent : hipsAt]).addChild(nodes[i]);
    const m = (cut ? bones[hipsAt] : b).rest.clone(); m.setPosition(0, 0, 0);
    if (/^(Arm|ForeArm|Hand)/.test(key)) m.premultiply(new THREE.Matrix4().makeRotationZ(-sd * (Math.PI / 2 - ARM_OUT)));
    const o = Y(p ?? P.Head_end); m.setPosition(o[0] * (cut ? 1 : sd) / 1000, o[1] / 1000, o[2] / 1000);
    m.invert().toArray(ibm, i * 16);
  });
  const sk = doc.createSkin('Hero').setInverseBindMatrices(acc('MAT4', ibm)); nodes.forEach((x) => sk.addJoint(x));
  const yUp = (arr, k) => { const o = new Float32Array(arr.length); for (let i = 0; i < arr.length; i += 3) o.set(Y([arr[i] * k, arr[i + 1] * k, arr[i + 2] * k]), i); return o; };
  const prim = doc.createPrimitive().setIndices(acc('SCALAR', new Uint32Array(idx))).setMaterial(doc.createMaterial('Hero').setRoughnessFactor(1))
    .setAttribute('POSITION', acc('VEC3', yUp(pos, 1e-3))).setAttribute('NORMAL', acc('VEC3', yUp(nor, 1))).setAttribute('JOINTS_0', acc('VEC4', new Uint8Array(J))).setAttribute('WEIGHTS_0', acc('VEC4', new Float32Array(W))).setAttribute('_ZONE', acc('VEC4', reg));
  doc.createScene().addChild(root.addChild(doc.createNode('HeroMesh').setMesh(doc.createMesh('Hero').addPrimitive(prim)).setSkin(sk)));
  return { doc, tris: idx.length / 3 };
}

for (const age of process.argv[3] ? [process.argv[3]] : AGES) {
  console.log(age);
  const { doc, tris } = build(age), out = `${DIR}${HERO_FILE[age]}.glb`;
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'high', quantizePosition: 16 }));
  await io.write(out, doc);
  console.log(out, `${tris} triángulos, ${(statSync(out).size / 1024).toFixed(0)} KB`);
}
process.exit(0);
