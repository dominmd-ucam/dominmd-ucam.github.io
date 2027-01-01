import type * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader, DRACO_GLTF_CONFIG } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

let loader: GLTFLoader | null = null;

/**
 * Carga progresiva: lo que no hace falta para empezar a jugar (modelos de Sketchfab, isla flotante y el robot) espera a que se quite
 * la pantalla de carga. Así el avatar y el MegaKit no comparten la conexión con ellos.
 */
let reveal!: () => void;
export const afterReveal = new Promise<void>((ok) => { reveal = ok; });
export function markRevealed() { reveal(); }

/**
 * Decodificadores: Draco (geometría del avatar) y meshopt (animaciones). El decodificador Draco es el que Vite ya empaqueta desde three
 * (con hash en el nombre, así se cachea para siempre); antes se copiaba además a public/draco y se desplegaba dos veces. Las texturas de los modelos son WebP/PNG, que el navegador lee solo.
 * No hay soporte KTX2: ningún modelo lo usa y el transcodificador pesaba 585 KB en cada despliegue. Si un día hace falta (p. ej. modelos HQ de tu servidor con texturas KTX2),
 * hay que importar KTX2Loader, llamar a setTranscoderPath(`${BASE}basis/`) y detectSupport(renderer) y copiar basis_transcoder.{js,wasm} de three/examples/jsm/libs/basis a public/basis.
 */
export function initAssets() {
  const draco = new DRACOLoader().setDecoderPath(DRACO_GLTF_CONFIG);
  loader = new GLTFLoader().setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder);
}

/** Una promesa por URL, guardada antes del primer await: dos peticiones a la vez comparten descarga y decodificación. */
const cache = new Map<string, Promise<GLTF>>();

/**
 * Carga un glTF. Cada llamada recibe su propia copia de la escena (nodos y esqueleto); geometrías, materiales y texturas
 * se comparten, así que quien quiera repintar un material tiene que clonarlo antes.
 * Con `keep: false` el archivo se olvida al terminar de cargar: para los kits grandes que se copian a otras geometrías.
 */
export function loadGLTF(url: string, { keep = true } = {}): Promise<GLTF> {
  if (!loader) return Promise.reject(new Error('initAssets() no se ha llamado'));
  let file = cache.get(url);
  if (!file) {
    const p = loader.loadAsync(url);
    // si falla, el siguiente intento vuelve a pedirlo
    p.then(() => { if (!keep) cache.delete(url); }, () => cache.delete(url));
    cache.set(url, p);
    file = p;
  }
  return file.then((g) => ({ ...g, scene: cloneSkinned(g.scene) as THREE.Group }));
}
