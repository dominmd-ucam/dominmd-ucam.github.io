// Uso: node scripts/hero/pack.mjs dump <trabajo> <carpeta> · vuelca para build.py los Hero.*.glb SIN vestir de esa carpeta (los de build-hero.mjs; están en git en 8d16742)
//      node scripts/hero/pack.mjs pack <trabajo> <adult|girl|child>.<versión> <salida.glb> [lado de la textura] · guarda el resultado de build.py
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { dequantize, meshopt } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [, , mode, dir, tag, out, side = '1024'] = process.argv;
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
if (mode === 'dump') for (const a of ['adult', 'girl', 'child']) {
  const d = await io.read(`${tag}/Hero.${a}.glb`); await d.transform(dequantize({ pattern: /.*/ }));
  const n = d.getRoot().listNodes().find((x) => x.getMesh()), p = n.getMesh().listPrimitives()[0], J = n.getSkin().listJoints();
  const o = { names: J.map((j) => j.getName()), parents: J.map((j) => J.indexOf(j.getParentNode())), ibm: [...n.getSkin().getInverseBindMatrices().getArray()], idx: [...p.getIndices().getArray()] };
  for (const s of p.listSemantics()) { const A = p.getAttribute(s); o[s] = Array.from({ length: A.getCount() }, (_, i) => A.getElement(i, [])).flat(); }
  writeFileSync(`${dir}/${a}.json`, JSON.stringify(o));
} else {
  const m = JSON.parse(readFileSync(`${dir}/${tag}.mesh.json`, 'utf8')), doc = new Document(), buf = doc.createBuffer();
  const acc = (type, arr) => doc.createAccessor().setType(type).setArray(arr).setBuffer(buf), nodes = m.names.map((n) => doc.createNode(/Skirt|^(Eyes|Brows|Cape)/.test(n) ? n : `mixamorig${n}`)), root = doc.createNode('Hero');
  nodes.forEach((n, i) => (m.parents[i] < 0 ? root : nodes[m.parents[i]]).addChild(n));
  const skin = doc.createSkin('Hero').setInverseBindMatrices(acc('MAT4', new Float32Array(m.ibm))); nodes.forEach((n) => skin.addJoint(n));
  doc.createExtension(EXTTextureWebP).setRequired(true);
  const tex = (k, q) => {
    const f = `${dir}/${tag}.${k}.webp`; // los PNG de build.py se reducen y comprimen con Pillow, que ya hace falta para generarlos
    execFileSync('python3', ['-c', 'import sys;from PIL import Image;a=sys.argv;i=Image.open(a[1]);s=int(a[3]);i.resize((s,s),Image.LANCZOS).save(a[2],quality=int(a[4]),method=6)', `${dir}/${tag}.${k}.png`, f, side, q]);
    return doc.createTexture(k).setImage(readFileSync(f)).setMimeType('image/webp');
  };
  const mat = doc.createMaterial('Hero').setRoughnessFactor(1).setMetallicFactor(0).setBaseColorTexture(tex('color', '82')).setNormalTexture(tex('normal', '84'));
  const zone = new Uint8Array(m.zone.length * 4); m.zone.forEach((z, i) => zone.set([z, 255, 0, 0], i * 4));
  const prim = doc.createPrimitive().setMaterial(mat).setIndices(acc('SCALAR', new Uint32Array(m.idx))).setAttribute('POSITION', acc('VEC3', new Float32Array(m.pos))).setAttribute('NORMAL', acc('VEC3', new Float32Array(m.nor)))
    .setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array(m.uv))).setAttribute('JOINTS_0', acc('VEC4', new Uint8Array(m.j))).setAttribute('WEIGHTS_0', acc('VEC4', new Float32Array(m.w))).setAttribute('_ZONE', acc('VEC4', zone));
  doc.createScene().addChild(root.addChild(doc.createNode('HeroMesh').setMesh(doc.createMesh('Hero').addPrimitive(prim)).setSkin(skin)));
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'high', quantizePosition: 15, quantizeTexcoord: 14 }));
  await io.write(out, doc); console.log(tag, `alto ${m.tall}`, `${m.idx.length / 3} triángulos`, `${(statSync(out).size / 1024).toFixed(0)} KB`);
}
