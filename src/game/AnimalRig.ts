import * as THREE from 'three';
import type { AnimalKind } from './SkaterAvatar';

export type RiggedAnimalId = AnimalKind | 'squirrel';

export const RIG_BONE_INDEX = {
  ROOT: 0,
  HIPS: 1,
  SPINE: 2,
  HEAD: 3,
  LEFT_ARM: 4,
  RIGHT_ARM: 5,
  LEFT_LEG: 6,
  RIGHT_LEG: 7,
  TAIL: 8,
  RIGHT_HAND: 9,
} as const;

export interface SkateFitProfile {
  bootHex: number;
  cuffHex: number;
  bladeLength: number;
  bootScale: number;
  /** World-space Y lift of animal soles so they nest snugly inside the boot cuffs (or sit flush on blade mounts) */
  modelLiftY: number;
  /** Boot Z offsets in world units along each rail (1 for bipeds, 2 for quadrupeds) */
  bootZOffsets: readonly number[];
  /** True when the GLB already includes sculpted boots and only needs chrome blades + stanchions mounted underneath */
  bladeOnly?: boolean;
}

export interface AnimalAnatomyProfile {
  /** Recentering offset in raw normalized GLB space so body centers squarely on (0, 0) */
  centerX: number;
  centerZ: number;
  /** World scale for the skater/critter model */
  worldScale: number;
  /** True when the GLB already includes sculpted laced skates (seal) */
  hasBuiltInSkates: boolean;
  /** True for 4-paw quadruped stance (arctic_wolf) */
  isQuadruped: boolean;
  skate: SkateFitProfile;
  /** Rest foot centers in centered normalized model space (y = 0) */
  footX: number;
  footZ: number;
  /** Vertical skinning landmarks (normalized y in [0, 1]) */
  hipsY: number;
  spineY: number;
  neckY: number;
  footFullY: number;
  footBlendTopY: number;
  /** Optional Z cutoff for feet so rear tail isn't weighted as feet (seal) */
  footMaxZ?: number;
  /** Arm / wing region (normalized space) — shoulderX tuned outside torso/scarf */
  armMinY: number;
  armMaxY: number;
  shoulderX: number;
  armPivotY: number;
  armMaxZ: number;
  /** Right hand socket offset relative to rightArm pivot (e.g. squirrel mitten) */
  handOffset: [number, number, number];
  /** Tail attachment & weight zone */
  hasTail: boolean;
  tailPivot: [number, number, number];
  tailStartZ: number;
  tailMaxY: number;
  /** Optional +X side threshold for wrapped tails (arctic_fox) */
  tailSideX?: number;
}

/**
 * Empirically measured anatomy profiles for all 9 local GLB animals
 * (each GLB normalized to unit height y in [0, 1], facing -Z).
 */
export const ANIMAL_ANATOMY: Record<RiggedAnimalId, AnimalAnatomyProfile> = {
  penguin: {
    centerX: 0.01,
    centerZ: -0.045,
    worldScale: 1.54,
    hasBuiltInSkates: false,
    isQuadruped: false,
    skate: {
      bootHex: 0x8f1e35,
      cuffHex: 0xf4f9ff,
      bladeLength: 0.64,
      bootScale: 0.98,
      modelLiftY: 0.19,
      bootZOffsets: [0],
    },
    footX: 0.098,
    footZ: 0.008,
    hipsY: 0.24,
    spineY: 0.43,
    neckY: 0.57,
    footFullY: 0.075,
    footBlendTopY: 0.21,
    armMinY: 0.21,
    armMaxY: 0.47,
    shoulderX: 0.24,
    armPivotY: 0.42,
    armMaxZ: 0.13,
    handOffset: [0.12, -0.09, -0.02],
    hasTail: false,
    tailPivot: [0, 0.2, 0.16],
    tailStartZ: 0.18,
    tailMaxY: 0.35,
  },
  polar_bear: {
    centerX: 0.008,
    centerZ: -0.02,
    worldScale: 1.62,
    hasBuiltInSkates: false,
    isQuadruped: false,
    skate: {
      bootHex: 0x244e3c,
      cuffHex: 0xf6fafc,
      bladeLength: 0.66,
      bootScale: 1.04,
      modelLiftY: 0.2,
      bootZOffsets: [0],
    },
    footX: 0.1,
    footZ: 0.022,
    hipsY: 0.24,
    spineY: 0.44,
    neckY: 0.59,
    footFullY: 0.085,
    footBlendTopY: 0.22,
    armMinY: 0.23,
    armMaxY: 0.51,
    shoulderX: 0.27,
    armPivotY: 0.44,
    armMaxZ: 0.12,
    handOffset: [0.12, -0.08, -0.02],
    hasTail: false,
    tailPivot: [0, 0.22, 0.16],
    tailStartZ: 0.18,
    tailMaxY: 0.34,
  },
  seal: {
    centerX: 0.003,
    centerZ: -0.119,
    worldScale: 1.56,
    hasBuiltInSkates: false,
    isQuadruped: false,
    skate: {
      bootHex: 0xd8bd9a,
      cuffHex: 0xf9f1e4,
      bladeLength: 0.66,
      bootScale: 1.12,
      modelLiftY: 0.215,
      bootZOffsets: [0],
    },
    footX: 0.12,
    footZ: 0.018,
    hipsY: 0.24,
    spineY: 0.43,
    neckY: 0.57,
    footFullY: 0.085,
    footBlendTopY: 0.21,
    footMaxZ: 0.17,
    armMinY: 0.27,
    armMaxY: 0.51,
    shoulderX: 0.265,
    armPivotY: 0.45,
    armMaxZ: 0.16,
    handOffset: [0.12, -0.09, -0.02],
    hasTail: true,
    tailPivot: [0, 0.16, 0.22],
    tailStartZ: 0.21,
    tailMaxY: 0.34,
  },
  reindeer: {
    centerX: 0.0,
    centerZ: -0.025,
    worldScale: 1.68,
    hasBuiltInSkates: false,
    isQuadruped: false,
    skate: {
      bootHex: 0x722038,
      cuffHex: 0xf8efe2,
      bladeLength: 0.62,
      bootScale: 0.94,
      modelLiftY: 0.19,
      bootZOffsets: [0],
    },
    footX: 0.094,
    footZ: 0.018,
    hipsY: 0.23,
    spineY: 0.4,
    neckY: 0.53,
    footFullY: 0.085,
    footBlendTopY: 0.21,
    armMinY: 0.27,
    armMaxY: 0.47,
    shoulderX: 0.225,
    armPivotY: 0.41,
    armMaxZ: 0.1,
    handOffset: [0.11, -0.05, -0.02],
    hasTail: true,
    tailPivot: [0, 0.22, 0.16],
    tailStartZ: 0.17,
    tailMaxY: 0.36,
  },
  arctic_fox: {
    centerX: -0.113,
    centerZ: -0.108,
    worldScale: 1.62,
    hasBuiltInSkates: false,
    isQuadruped: false,
    skate: {
      bootHex: 0x265c96,
      cuffHex: 0xe6f4ff,
      bladeLength: 0.6,
      bootScale: 0.94,
      modelLiftY: 0.2,
      bootZOffsets: [0],
    },
    footX: 0.074,
    footZ: 0.0,
    hipsY: 0.21,
    spineY: 0.37,
    neckY: 0.49,
    footFullY: 0.08,
    footBlendTopY: 0.19,
    footMaxZ: 0.12,
    armMinY: 0.22,
    armMaxY: 0.42,
    shoulderX: 0.19,
    armPivotY: 0.37,
    armMaxZ: 0.07,
    handOffset: [0.09, -0.07, -0.02],
    hasTail: true,
    tailPivot: [0.1, 0.18, 0.12],
    tailStartZ: 0.13,
    tailMaxY: 0.46,
    tailSideX: 0.16,
  },
  arctic_wolf: {
    centerX: -0.002,
    centerZ: -0.103,
    worldScale: 1.66,
    hasBuiltInSkates: false,
    isQuadruped: false,
    skate: {
      bootHex: 0xecf3fa,
      cuffHex: 0xf8fcff,
      bladeLength: 0.66,
      bootScale: 1.12,
      modelLiftY: 0.215,
      bootZOffsets: [0],
    },
    footX: 0.123,
    footZ: 0.006,
    hipsY: 0.24,
    spineY: 0.41,
    neckY: 0.56,
    footFullY: 0.09,
    footBlendTopY: 0.22,
    footMaxZ: 0.14,
    armMinY: 0.21,
    armMaxY: 0.49,
    shoulderX: 0.225,
    armPivotY: 0.44,
    armMaxZ: 0.12,
    handOffset: [0.14, -0.1, -0.02],
    hasTail: true,
    tailPivot: [0.05, 0.22, 0.17],
    tailStartZ: 0.16,
    tailMaxY: 0.44,
    tailSideX: 0.22,
  },
  arctic_bunny: {
    centerX: -0.01,
    centerZ: 0.0,
    worldScale: 1.72,
    hasBuiltInSkates: false,
    isQuadruped: false,
    skate: {
      bootHex: 0x8e5678,
      cuffHex: 0xfff0f7,
      bladeLength: 0.6,
      bootScale: 0.9,
      modelLiftY: 0.19,
      bootZOffsets: [0],
    },
    footX: 0.082,
    footZ: -0.032,
    hipsY: 0.21,
    spineY: 0.36,
    neckY: 0.48,
    footFullY: 0.075,
    footBlendTopY: 0.18,
    armMinY: 0.23,
    armMaxY: 0.41,
    shoulderX: 0.205,
    armPivotY: 0.36,
    armMaxZ: 0.09,
    handOffset: [0.09, -0.06, -0.02],
    hasTail: true,
    tailPivot: [0, 0.2, 0.14],
    tailStartZ: 0.15,
    tailMaxY: 0.35,
  },
  arctic_owl: {
    centerX: 0.001,
    centerZ: -0.005,
    worldScale: 1.48,
    hasBuiltInSkates: false,
    isQuadruped: false,
    skate: {
      bootHex: 0x3b261d,
      cuffHex: 0x5c3e30,
      bladeLength: 0.62,
      bootScale: 1.0,
      modelLiftY: 0.115,
      bootZOffsets: [0],
      bladeOnly: true,
    },
    footX: 0.11,
    footZ: 0.015,
    hipsY: 0.22,
    spineY: 0.44,
    neckY: 0.57,
    footFullY: 0.09,
    footBlendTopY: 0.19,
    footMaxZ: 0.15,
    armMinY: 0.1,
    armMaxY: 0.54,
    shoulderX: 0.285,
    armPivotY: 0.46,
    armMaxZ: 0.22,
    handOffset: [0.14, -0.18, 0.0],
    hasTail: true,
    tailPivot: [0, 0.2, 0.2],
    tailStartZ: 0.24,
    tailMaxY: 0.42,
  },
  squirrel: {
    centerX: 0.0,
    centerZ: -0.21,
    worldScale: 1.42,
    hasBuiltInSkates: false,
    isQuadruped: false,
    skate: {
      bootHex: 0x8c2e28,
      cuffHex: 0xf9ebd8,
      bladeLength: 0.58,
      bootScale: 0.9,
      modelLiftY: 0.0,
      bootZOffsets: [0],
    },
    footX: 0.115,
    footZ: 0.01,
    hipsY: 0.24,
    spineY: 0.39,
    neckY: 0.5,
    footFullY: 0.085,
    footBlendTopY: 0.2,
    footMaxZ: 0.14,
    armMinY: 0.22,
    armMaxY: 0.45,
    shoulderX: 0.235,
    armPivotY: 0.39,
    armMaxZ: 0.1,
    handOffset: [0.14, -0.04, -0.04],
    hasTail: true,
    tailPivot: [0, 0.24, 0.15],
    tailStartZ: 0.14,
    tailMaxY: 0.95,
  },
};

export interface SkinnedAnimalTemplate {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  profile: AnimalAnatomyProfile;
}

/**
 * Exact world-space half-width (m) between left and right skate blades in upright stance
 * for a given animal — keeps orb collection hitboxes 1:1 with each animal's visual blades.
 */
export function getAnimalStanceHalfWidth(id: RiggedAnimalId): number {
  const profile = ANIMAL_ANATOMY[id];
  return profile.footX * profile.worldScale;
}

export interface AnimalRigInstance {
  readonly id: RiggedAnimalId;
  readonly profile: AnimalAnatomyProfile;
  /** Top-level group placed at ice level (y = 0); contains scaled rig + mesh */
  readonly root: THREE.Group;
  /** Scaled normalized model container (shifted up by modelLiftY) */
  readonly modelGroup: THREE.Group;
  readonly mesh: THREE.SkinnedMesh;
  readonly skeleton: THREE.Skeleton;
  readonly materials: THREE.MeshPhysicalMaterial[];
  readonly bones: {
    root: THREE.Bone;
    hips: THREE.Bone;
    spine: THREE.Bone;
    head: THREE.Bone;
    leftArm: THREE.Bone;
    rightArm: THREE.Bone;
    /** Hip-pivoted left leg bone (rotates smoothly from hip joint — no horizontal shearing!) */
    leftLeg: THREE.Bone;
    /** Hip-pivoted right leg bone (rotates smoothly from hip joint — no horizontal shearing!) */
    rightLeg: THREE.Bone;
    tail: THREE.Bone;
    rightHand: THREE.Bone;
  };
  /** Sole-level skate mount sockets under leftLeg / rightLeg so skates stay flat on ice */
  readonly sockets: {
    leftSkate: THREE.Group;
    rightSkate: THREE.Group;
  };
  /** Rest local positions of every bone so procedural animation applies clean deltas */
  readonly rest: {
    hipsPos: THREE.Vector3;
    spinePos: THREE.Vector3;
    headPos: THREE.Vector3;
    leftArmPos: THREE.Vector3;
    rightArmPos: THREE.Vector3;
    leftLegPos: THREE.Vector3;
    rightLegPos: THREE.Vector3;
    tailPos: THREE.Vector3;
  };
  dispose(): void;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes smooth anatomical skin weights (4 bones/vertex) for a normalized animal geometry.
 * Operates once per cached species template; all spawned skaters & squirrels share this geometry.
 */
export function buildSkinnedAnimalTemplate(
  rawScene: THREE.Group,
  id: RiggedAnimalId
): SkinnedAnimalTemplate | null {
  const profile = ANIMAL_ANATOMY[id];
  rawScene.updateMatrixWorld(true);

  let sourceMesh: THREE.Mesh | null = null;
  rawScene.traverse((obj) => {
    if (!sourceMesh && (obj as THREE.Mesh).isMesh) {
      sourceMesh = obj as THREE.Mesh;
    }
  });
  if (!sourceMesh) return null;

  const mesh = sourceMesh as THREE.Mesh;
  const srcGeo = mesh.geometry;
  const posAttr = srcGeo.getAttribute('position');
  if (!posAttr) return null;

  const count = posAttr.count;
  const geo = new THREE.BufferGeometry();

  // Bake world matrix + recentering into clean Float32 buffers so skeleton space is exact
  const worldMat = mesh.matrixWorld;
  const normalMat = new THREE.Matrix3().getNormalMatrix(worldMat);

  const positions = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    positions[i * 3] = v.x - profile.centerX;
    positions[i * 3 + 1] = v.y;
    positions[i * 3 + 2] = v.z - profile.centerZ;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

  const normAttr = srcGeo.getAttribute('normal');
  if (normAttr) {
    const normals = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      v.fromBufferAttribute(normAttr, i).applyMatrix3(normalMat).normalize();
      normals[i * 3] = v.x;
      normals[i * 3 + 1] = v.y;
      normals[i * 3 + 2] = v.z;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  } else {
    geo.computeVertexNormals();
  }

  const uvAttr = srcGeo.getAttribute('uv');
  if (uvAttr) {
    const uvs = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      uvs[i * 2] = uvAttr.getX(i);
      uvs[i * 2 + 1] = uvAttr.getY(i);
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }

  const index = srcGeo.getIndex();
  if (index) {
    geo.setIndex(index.clone());
  }

  // Compute smooth top-4 skin indices & weights per vertex
  const skinIndices = new Uint16Array(count * 4);
  const skinWeights = new Float32Array(count * 4);
  const weights = new Float32Array(10);

  for (let i = 0; i < count; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];

    weights.fill(0);

    // 1. Tail weight (isolated first so fluffy/upright tails don't bleed into legs, arms, or head)
    let tailW = 0;
    if (profile.hasTail && y <= profile.tailMaxY + 0.08) {
      const yFade = 1 - smoothstep(profile.tailMaxY - 0.04, profile.tailMaxY + 0.08, y);
      const backTail = smoothstep(profile.tailStartZ - 0.045, profile.tailStartZ + 0.08, z);
      let sideTail = 0;
      if (profile.tailSideX !== undefined) {
        sideTail =
          smoothstep(profile.tailSideX - 0.035, profile.tailSideX + 0.065, x) *
          smoothstep(-0.05, 0.08, z);
      }
      tailW = Math.max(backTail, sideTail) * yFade;
    }
    const nonTail = 1 - tailW;

    // 2. Left & Right Leg weights (smooth hip-to-sole blend, cleanly split across x = 0)
    const legV = 1 - smoothstep(profile.footFullY, profile.footBlendTopY, y);
    const footZGuard =
      profile.footMaxZ !== undefined
        ? 1 - smoothstep(profile.footMaxZ - 0.04, profile.footMaxZ + 0.06, z)
        : 1;
    const legEnv = legV * footZGuard * nonTail;
    const leftSide = smoothstep(0.015, -0.035, x);
    const rightSide = smoothstep(-0.015, 0.035, x);
    const leftLegW = legEnv * leftSide;
    const rightLegW = legEnv * rightSide;

    // 3. Arms / Wings — tightened outward boundary so torso, sweater, and scarf stay completely clean!
    let leftArmW = 0;
    let rightArmW = 0;
    if (!profile.isQuadruped) {
      const armV =
        smoothstep(profile.armMinY - 0.035, profile.armMinY + 0.025, y) *
        (1 - smoothstep(profile.armMaxY - 0.03, profile.armMaxY + 0.035, y));
      const armOut = smoothstep(profile.shoulderX - 0.025, profile.shoulderX + 0.045, Math.abs(x));
      const armZGuard = 1 - smoothstep(profile.armMaxZ - 0.025, profile.armMaxZ + 0.06, z);
      const armEnv = armV * armOut * armZGuard * nonTail * (1 - legV * 0.9);
      if (x < 0) leftArmW = armEnv;
      else rightArmW = armEnv;
    }

    // 4. Head (above neck, excluding tall back tails)
    const headZGuard =
      profile.isQuadruped
        ? 1 - smoothstep(0.08, 0.22, z)
        : 1 - smoothstep(0.19, 0.32, z);
    const headW =
      smoothstep(profile.neckY - 0.04, profile.neckY + 0.07, y) *
      nonTail *
      headZGuard *
      (1 - Math.max(leftArmW, rightArmW));

    // 5. Remainder split smoothly between hips (lower torso) and spine (upper torso)
    const assigned = tailW + leftLegW + rightLegW + leftArmW + rightArmW + headW;
    const rem = Math.max(0, 1 - assigned);
    const spineFrac = smoothstep(profile.hipsY - 0.03, profile.spineY + 0.07, y);
    const spineW = rem * spineFrac;
    const hipsW = rem * (1 - spineFrac);

    weights[RIG_BONE_INDEX.HIPS] = hipsW;
    weights[RIG_BONE_INDEX.SPINE] = spineW;
    weights[RIG_BONE_INDEX.HEAD] = headW;
    weights[RIG_BONE_INDEX.LEFT_ARM] = leftArmW;
    weights[RIG_BONE_INDEX.RIGHT_ARM] = rightArmW;
    weights[RIG_BONE_INDEX.LEFT_LEG] = leftLegW;
    weights[RIG_BONE_INDEX.RIGHT_LEG] = rightLegW;
    weights[RIG_BONE_INDEX.TAIL] = tailW;

    // Pick top 4 bone influences and normalize
    let i0 = 1, i1 = 2, i2 = 3, i3 = 0;
    let w0 = -1, w1 = -1, w2 = -1, w3 = -1;
    for (let b = 0; b < 9; b++) {
      const wb = weights[b];
      if (wb > w0) {
        w3 = w2; i3 = i2;
        w2 = w1; i2 = i1;
        w1 = w0; i1 = i0;
        w0 = wb; i0 = b;
      } else if (wb > w1) {
        w3 = w2; i3 = i2;
        w2 = w1; i2 = i1;
        w1 = wb; i1 = b;
      } else if (wb > w2) {
        w3 = w2; i3 = i2;
        w2 = wb; i2 = b;
      } else if (wb > w3) {
        w3 = wb; i3 = b;
      }
    }

    w0 = Math.max(0, w0);
    w1 = Math.max(0, w1);
    w2 = Math.max(0, w2);
    w3 = Math.max(0, w3);
    const sum = w0 + w1 + w2 + w3;
    const inv = sum > 1e-6 ? 1 / sum : 1;

    const base = i * 4;
    skinIndices[base] = i0;
    skinIndices[base + 1] = i1;
    skinIndices[base + 2] = i2;
    skinIndices[base + 3] = i3;
    skinWeights[base] = sum > 1e-6 ? w0 * inv : 1;
    skinWeights[base + 1] = sum > 1e-6 ? w1 * inv : 0;
    skinWeights[base + 2] = sum > 1e-6 ? w2 * inv : 0;
    skinWeights[base + 3] = sum > 1e-6 ? w3 * inv : 0;
  }

  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  return {
    geometry: geo,
    material: mesh.material,
    profile,
  };
}

/**
 * Instantiates an independent rigged SkinnedMesh from a cached template,
 * with hip-pivoted legs, sole-level skate sockets, and cloned materials.
 */
export function instantiateAnimalRig(
  id: RiggedAnimalId,
  template: SkinnedAnimalTemplate,
  liftAboveIce = true
): AnimalRigInstance {
  const { profile } = template;

  const clonedMaterials: THREE.MeshPhysicalMaterial[] = [];
  let material: THREE.Material | THREE.Material[];
  if (Array.isArray(template.material)) {
    material = template.material.map((m) => {
      const c = m.clone();
      if (c instanceof THREE.MeshPhysicalMaterial) clonedMaterials.push(c);
      return c;
    });
  } else {
    const c = template.material.clone();
    if (c instanceof THREE.MeshPhysicalMaterial) clonedMaterials.push(c);
    material = c;
  }

  // Construct 10-bone hierarchy with hip-pivoted legs (natural arc swing, zero shearing!)
  const rootBone = new THREE.Bone();
  rootBone.name = 'root';

  const hipsBone = new THREE.Bone();
  hipsBone.name = 'hips';
  hipsBone.position.set(0, profile.hipsY, 0);

  const spineBone = new THREE.Bone();
  spineBone.name = 'spine';
  spineBone.position.set(0, profile.spineY - profile.hipsY, 0);

  const headBone = new THREE.Bone();
  headBone.name = 'head';
  headBone.position.set(0, profile.neckY - profile.spineY, profile.isQuadruped ? -0.22 : 0);

  const leftArmBone = new THREE.Bone();
  leftArmBone.name = 'leftArm';
  leftArmBone.position.set(-profile.shoulderX, profile.armPivotY - profile.spineY, 0);

  const rightArmBone = new THREE.Bone();
  rightArmBone.name = 'rightArm';
  rightArmBone.position.set(profile.shoulderX, profile.armPivotY - profile.spineY, 0);

  const rightHandBone = new THREE.Bone();
  rightHandBone.name = 'rightHand';
  rightHandBone.position.set(
    profile.handOffset[0],
    profile.handOffset[1],
    profile.handOffset[2]
  );

  // Hip-pivoted leg bones sit at the hip joint (children of hips!)
  const leftLegBone = new THREE.Bone();
  leftLegBone.name = 'leftLeg';
  leftLegBone.position.set(-profile.footX, 0, profile.footZ);

  const rightLegBone = new THREE.Bone();
  rightLegBone.name = 'rightLeg';
  rightLegBone.position.set(profile.footX, 0, profile.footZ);

  // Sole-level skate sockets sit at the bottom of each leg (y = -hipsY relative to hip joint)
  const leftSkateSocket = new THREE.Group();
  leftSkateSocket.name = 'leftSkateSocket';
  leftSkateSocket.position.set(0, -profile.hipsY, 0);
  leftLegBone.add(leftSkateSocket);

  const rightSkateSocket = new THREE.Group();
  rightSkateSocket.name = 'rightSkateSocket';
  rightSkateSocket.position.set(0, -profile.hipsY, 0);
  rightLegBone.add(rightSkateSocket);

  const tailBone = new THREE.Bone();
  tailBone.name = 'tail';
  tailBone.position.set(
    profile.tailPivot[0],
    profile.tailPivot[1] - profile.hipsY,
    profile.tailPivot[2]
  );

  rootBone.add(hipsBone);
  hipsBone.add(spineBone, tailBone, leftLegBone, rightLegBone);
  spineBone.add(headBone, leftArmBone, rightArmBone);
  rightArmBone.add(rightHandBone);

  const boneArray: THREE.Bone[] = [
    rootBone,
    hipsBone,
    spineBone,
    headBone,
    leftArmBone,
    rightArmBone,
    leftLegBone,
    rightLegBone,
    tailBone,
    rightHandBone,
  ];

  const skinnedMesh = new THREE.SkinnedMesh(template.geometry, material);
  skinnedMesh.frustumCulled = false;
  skinnedMesh.add(rootBone);

  const skeleton = new THREE.Skeleton(boneArray);
  skinnedMesh.updateMatrixWorld(true);
  skinnedMesh.bind(skeleton);

  const modelGroup = new THREE.Group();
  modelGroup.scale.setScalar(profile.worldScale);
  modelGroup.position.set(0, liftAboveIce ? profile.skate.modelLiftY : 0, 0);
  modelGroup.add(skinnedMesh);

  const root = new THREE.Group();
  root.add(modelGroup);

  return {
    id,
    profile,
    root,
    modelGroup,
    mesh: skinnedMesh,
    skeleton,
    materials: clonedMaterials,
    bones: {
      root: rootBone,
      hips: hipsBone,
      spine: spineBone,
      head: headBone,
      leftArm: leftArmBone,
      rightArm: rightArmBone,
      leftLeg: leftLegBone,
      rightLeg: rightLegBone,
      tail: tailBone,
      rightHand: rightHandBone,
    },
    sockets: {
      leftSkate: leftSkateSocket,
      rightSkate: rightSkateSocket,
    },
    rest: {
      hipsPos: hipsBone.position.clone(),
      spinePos: spineBone.position.clone(),
      headPos: headBone.position.clone(),
      leftArmPos: leftArmBone.position.clone(),
      rightArmPos: rightArmBone.position.clone(),
      leftLegPos: leftLegBone.position.clone(),
      rightLegPos: rightLegBone.position.clone(),
      tailPos: tailBone.position.clone(),
    },
    dispose(): void {
      for (const m of clonedMaterials) {
        m.dispose();
      }
      skeleton.dispose();
    },
  };
}
