import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { AnimalKind } from '../game/SkaterAvatar';
import {
  AnimalRigInstance,
  buildSkinnedAnimalTemplate,
  instantiateAnimalRig,
  RiggedAnimalId,
  SkinnedAnimalTemplate,
} from '../game/AnimalRig';

export type PropAssetId =
  | 'lamp'
  | 'squirrel'
  | 'tree_1'
  | 'tree_2'
  | 'tree_3'
  | 'rock_1'
  | 'rock_2'
  | 'rock_3'
  | 'rock_4'
  | 'log_1'
  | 'log_2'
  | 'shrub_1'
  | 'shrub_2'
  | 'shrub_3'
  | 'ice_1'
  | 'ice_2'
  | 'ice_3';

export type ModelAssetId = AnimalKind | PropAssetId;

export interface InstancedPropAsset {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshPhysicalMaterial;
}

const templateCache = new Map<string, THREE.Group | null>();
const inflightCache = new Map<string, Promise<THREE.Group | null>>();
const propCache = new Map<PropAssetId, InstancedPropAsset | null>();
const skinnedTemplateCache = new Map<RiggedAnimalId, SkinnedAnimalTemplate | null>();
const skinnedInflightCache = new Map<
  RiggedAnimalId,
  Promise<SkinnedAnimalTemplate | null>
>();

const ALL_SKATER_KINDS: readonly AnimalKind[] = [
  'penguin',
  'polar_bear',
  'seal',
  'reindeer',
  'arctic_fox',
  'arctic_wolf',
  'arctic_bunny',
  'arctic_owl',
];
let skaterPreloadStarted = false;

let sharedLoader: GLTFLoader | null = null;

function getLoader(): GLTFLoader {
  if (!sharedLoader) {
    sharedLoader = new GLTFLoader();
    sharedLoader.setMeshoptDecoder(MeshoptDecoder);
  }
  return sharedLoader;
}

function modelUrl(id: string): string {
  const base =
    typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
      ? import.meta.env.BASE_URL
      : '/';
  const cleanBase = base.endsWith('/') ? base : `${base}/`;
  return `${cleanBase}models/${id}.glb`;
}

/**
 * Upgrade imported MeshStandardMaterial into a cozy plush/winter MeshPhysicalMaterial
 * preserving the WebP base color texture while adding subtle moonlight velvet sheen.
 */
function enhanceWinterMaterial(
  src: THREE.Material,
  isSkater: boolean,
  id: string
): THREE.MeshPhysicalMaterial {
  const std = src as THREE.MeshStandardMaterial;
  const map = std.map ?? null;
  if (map) {
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    map.needsUpdate = true;
  }

  const isLamp = id === 'lamp';
  const isRock = id.startsWith('rock_');
  const isIce = id.startsWith('ice_');

  const mat = new THREE.MeshPhysicalMaterial({
    map,
    color: std.color ? std.color.clone() : new THREE.Color(0xffffff),
    roughness: isIce ? 0.32 : isLamp ? 0.44 : isRock ? 0.72 : isSkater ? 0.86 : 0.84,
    metalness: isIce ? 0.06 : isLamp ? 0.24 : isRock ? 0.04 : 0.0,
    clearcoat: isIce ? 0.65 : 0.0,
    clearcoatRoughness: isIce ? 0.18 : 0.5,
    sheen: isIce ? 0.35 : isSkater ? 0.62 : isLamp ? 0.15 : 0.5,
    sheenRoughness: isSkater ? 0.58 : 0.62,
    sheenColor: new THREE.Color(isLamp ? 0xffe4b5 : isIce ? 0xc8f0ff : 0xdcf2ff),
    envMapIntensity: isIce ? 0.92 : isSkater ? 0.78 : 0.74,
  });

  return mat;
}

/**
 * Convert quantized Int16/Int8/Uint16 normalized BufferAttributes into Float32BufferAttribute
 * so downstream geo.applyMatrix4() / geo.scale() never clamp vertices into [-1, 1].
 */
function dequantizeGeometryToFloat32(geo: THREE.BufferGeometry): void {
  for (const attrName of ['position', 'normal', 'uv'] as const) {
    const attr = geo.getAttribute(attrName);
    if (!attr) continue;
    const isFloat32 =
      attr instanceof THREE.BufferAttribute &&
      attr.array instanceof Float32Array &&
      !attr.normalized;
    if (isFloat32) continue;

    const itemSize = attr.itemSize;
    const count = attr.count;
    const out = new Float32Array(count * itemSize);
    for (let i = 0; i < count; i++) {
      out[i * itemSize] = attr.getX(i);
      if (itemSize > 1) out[i * itemSize + 1] = attr.getY(i);
      if (itemSize > 2) out[i * itemSize + 2] = attr.getZ(i);
      if (itemSize > 3) out[i * itemSize + 3] = attr.getW(i);
    }
    geo.setAttribute(attrName, new THREE.BufferAttribute(out, itemSize, false));
  }
}

async function loadRawTemplate(
  id: string,
  isSkater: boolean
): Promise<THREE.Group | null> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') {
    return null;
  }
  if (templateCache.has(id)) {
    return templateCache.get(id) ?? null;
  }
  const existing = inflightCache.get(id);
  if (existing) {
    return existing;
  }

  const promise = (async () => {
    try {
      const url = modelUrl(id);
      const gltf = await getLoader().loadAsync(url);
      const root = gltf.scene;
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          if (mesh.geometry && !mesh.geometry.attributes.normal) {
            mesh.geometry.computeVertexNormals();
          }
          if (Array.isArray(mesh.material)) {
            mesh.material = mesh.material.map((m) =>
              enhanceWinterMaterial(m, isSkater, id)
            );
          } else if (mesh.material) {
            mesh.material = enhanceWinterMaterial(mesh.material, isSkater, id);
          }
          mesh.frustumCulled = true;
        }
      });
      templateCache.set(id, root);
      return root;
    } catch {
      templateCache.set(id, null);
      return null;
    } finally {
      inflightCache.delete(id);
    }
  })();

  inflightCache.set(id, promise);
  return promise;
}

/**
 * Preloads and caches the auto-skinned template for a skater or critter animal.
 * Skin weights are computed once per species; all spawned instances share the geometry.
 */
export async function preloadRiggedAnimalTemplate(
  id: RiggedAnimalId
): Promise<SkinnedAnimalTemplate | null> {
  if (skinnedTemplateCache.has(id)) {
    return skinnedTemplateCache.get(id) ?? null;
  }
  const inflight = skinnedInflightCache.get(id);
  if (inflight) {
    return inflight;
  }
  const promise = (async () => {
    try {
      const tpl = await loadRawTemplate(id, true);
      if (!tpl) {
        skinnedTemplateCache.set(id, null);
        return null;
      }
      const skinned = buildSkinnedAnimalTemplate(tpl, id);
      skinnedTemplateCache.set(id, skinned);
      return skinned;
    } finally {
      skinnedInflightCache.delete(id);
    }
  })();
  skinnedInflightCache.set(id, promise);
  return promise;
}

/**
 * Synchronously instantiates an independent rigged SkinnedMesh if the animal's
 * GLB template has already been loaded and cached; otherwise returns null.
 */
export function getCachedRiggedAnimal(
  id: RiggedAnimalId,
  liftAboveIce = true
): AnimalRigInstance | null {
  const skinned = skinnedTemplateCache.get(id);
  if (!skinned) return null;
  return instantiateAnimalRig(id, skinned, liftAboveIce);
}

/**
 * Quietly preloads all 8 selectable skater GLB templates in the background
 * (2 concurrent fetches at a time) so character switching is instantaneous.
 */
export function preloadAllSkaterModels(priority?: AnimalKind): void {
  if (
    skaterPreloadStarted ||
    typeof window === 'undefined' ||
    typeof fetch === 'undefined'
  ) {
    return;
  }
  skaterPreloadStarted = true;

  const queue: AnimalKind[] = priority
    ? [priority, ...ALL_SKATER_KINDS.filter((k) => k !== priority)]
    : [...ALL_SKATER_KINDS];

  let cursor = 0;
  const runWorker = async (): Promise<void> => {
    while (cursor < queue.length) {
      const next = queue[cursor++];
      if (skinnedTemplateCache.has(next)) continue;
      await preloadRiggedAnimalTemplate(next);
    }
  };

  void Promise.all([runWorker(), runWorker()]);
}

/**
 * Instantiates an independent rigged SkinnedMesh (own 10-bone Skeleton + cloned materials)
 * for a skater animal or the snowball-throwing squirrel.
 */
export async function loadRiggedAnimal(
  id: RiggedAnimalId,
  liftAboveIce = true
): Promise<AnimalRigInstance | null> {
  const skinned = await preloadRiggedAnimalTemplate(id);
  if (!skinned) return null;
  return instantiateAnimalRig(id, skinned, liftAboveIce);
}

/**
 * Loads and returns an independent clone of a skater GLB model (with cloned materials
 * so combo emissive pulses can animate per-skater independently).
 */
export async function loadSkaterModel(
  kind: AnimalKind
): Promise<THREE.Group | null> {
  const tpl = await loadRawTemplate(kind, true);
  if (!tpl) return null;

  const clone = tpl.clone(true);
  clone.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map((m) => m.clone());
      } else if (mesh.material) {
        mesh.material = mesh.material.clone();
      }
    }
  });
  return clone;
}

/**
 * Loads a prop GLB and returns its primary BufferGeometry + enhanced material
 * ready to drop directly into a THREE.InstancedMesh.
 */
export async function loadInstancedProp(
  id: PropAssetId
): Promise<InstancedPropAsset | null> {
  if (propCache.has(id)) {
    return propCache.get(id) ?? null;
  }
  const tpl = await loadRawTemplate(id, false);
  if (!tpl) {
    propCache.set(id, null);
    return null;
  }

  let foundMesh: THREE.Mesh | null = null;
  tpl.updateMatrixWorld(true);
  tpl.traverse((obj) => {
    if (!foundMesh && (obj as THREE.Mesh).isMesh) {
      foundMesh = obj as THREE.Mesh;
    }
  });

  if (!foundMesh) {
    propCache.set(id, null);
    return null;
  }

  const mesh = foundMesh as THREE.Mesh;
  const geo = mesh.geometry.clone();
  dequantizeGeometryToFloat32(geo);
  // Bake the quantized node transform (translation + scale) into Float32 vertices cleanly
  if (!mesh.matrixWorld.equals(new THREE.Matrix4())) {
    geo.applyMatrix4(mesh.matrixWorld);
  }
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  const rawMat = Array.isArray(mesh.material)
    ? mesh.material[0]
    : mesh.material;
  const mat =
    rawMat instanceof THREE.MeshPhysicalMaterial
      ? rawMat
      : enhanceWinterMaterial(rawMat, false, id);

  const asset: InstancedPropAsset = { geometry: geo, material: mat };
  propCache.set(id, asset);
  return asset;
}
