import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  ANIMAL_ANATOMY,
  buildSkinnedAnimalTemplate,
  getAnimalStanceHalfWidth,
  instantiateAnimalRig,
  RIG_BONE_INDEX,
  RiggedAnimalId,
} from '../AnimalRig';
import { SkaterAnimator } from '../SkaterAnimator';
import {
  REGULAR_STANCE_HALF_WIDTH,
  SkaterController,
  SkaterState,
} from '../SkaterController';
import { updateSquirrelThrowPose } from '../SquirrelAnimator';

function createSyntheticAnimalGroup(): THREE.Group {
  const geo = new THREE.BoxGeometry(0.7, 1.0, 0.7, 8, 12, 8);
  geo.translate(0, 0.5, 0);
  const mat = new THREE.MeshPhysicalMaterial({ color: 0xffffff });
  const mesh = new THREE.Mesh(geo, mat);
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

function makeSkaterState(overrides: Partial<SkaterState> = {}): SkaterState {
  return {
    s: 0,
    d: 0,
    worldHeading: 0,
    lateralVel: 0,
    speed: 18,
    tucking: false,
    tuckBlend: 0,
    bladeHalfSpan: REGULAR_STANCE_HALF_WIDTH,
    crossoverActive: false,
    leanAngleRad: 0,
    glidePhase: 0,
    carveIntensity: 0,
    inSnowBank: false,
    collectedOrbs: [],
    orbHandPoints: 0,
    activeCombo: 'none',
    activeComboBand: -1,
    comboLevel: 0,
    comboProgressIndex: 0,
    comboShieldTimer: 0,
    comboShieldDuration: 0,
    comboStackCount: 0,
    comboStackTimer: 0,
    trickKind: 'none',
    trickBandIndex: -1,
    trickName: '',
    trickTimer: 0,
    trickDuration: 0,
    boostIsUltimate: false,
    isDrafting: false,
    catchUpActive: false,
    onActiveRibbon: false,
    activeRibbonBand: -1,
    didCarveBite: false,
    didOrbCollect: false,
    didTriggerTrick: false,
    didTriggerUltimate: false,
    didStackBoost: false,
    didBreakCombo: false,
    ...overrides,
  };
}

describe('AnimalRig & SkaterAnimator', () => {
  const allIds = Object.keys(ANIMAL_ANATOMY) as RiggedAnimalId[];

  it('builds normalized 4-weight skin attributes summing to 1.0 for every animal', () => {
    for (const id of allIds) {
      const tpl = buildSkinnedAnimalTemplate(createSyntheticAnimalGroup(), id);
      expect(tpl).not.toBeNull();
      const skinIdx = tpl!.geometry.getAttribute('skinIndex');
      const skinW = tpl!.geometry.getAttribute('skinWeight');
      expect(skinIdx).toBeDefined();
      expect(skinW).toBeDefined();

      let leftLegSum = 0;
      let rightLegSum = 0;
      let headSum = 0;

      for (let i = 0; i < skinW.count; i++) {
        const w0 = skinW.getX(i);
        const w1 = skinW.getY(i);
        const w2 = skinW.getZ(i);
        const w3 = skinW.getW(i);
        expect(w0 + w1 + w2 + w3).toBeCloseTo(1.0, 4);

        const idxs = [
          skinIdx.getX(i),
          skinIdx.getY(i),
          skinIdx.getZ(i),
          skinIdx.getW(i),
        ];
        const ws = [w0, w1, w2, w3];
        for (let k = 0; k < 4; k++) {
          if (idxs[k] === RIG_BONE_INDEX.LEFT_LEG) leftLegSum += ws[k];
          if (idxs[k] === RIG_BONE_INDEX.RIGHT_LEG) rightLegSum += ws[k];
          if (idxs[k] === RIG_BONE_INDEX.HEAD) headSum += ws[k];
        }
      }

      expect(leftLegSum).toBeGreaterThan(0);
      expect(rightLegSum).toBeGreaterThan(0);
      expect(headSum).toBeGreaterThan(0);

      const rig = instantiateAnimalRig(id, tpl!, true);
      expect(rig.mesh.isSkinnedMesh).toBe(true);
      expect(rig.skeleton.bones).toHaveLength(10);
      rig.dispose();
    }
  });

  it('swings hip-hinged legs from parallel stance into inline glide with grounded blades', () => {
    const tpl = buildSkinnedAnimalTemplate(createSyntheticAnimalGroup(), 'penguin')!;
    const rig = instantiateAnimalRig('penguin', tpl, true);
    const animator = new SkaterAnimator();
    const lp = new THREE.Vector3();
    const rp = new THREE.Vector3();

    // Regular upright stance
    const upright = makeSkaterState({ speed: 0, tucking: false, tuckBlend: 0 });
    for (let i = 0; i < 30; i++) {
      animator.update(rig, 0.03, upright, {
        showcaseActive: false,
        showcaseProgress: 0,
        timeSec: i * 0.03,
      });
    }
    rig.root.updateMatrixWorld(true);
    rig.sockets.leftSkate.getWorldPosition(lp);
    rig.sockets.rightSkate.getWorldPosition(rp);
    const parallelGapX = Math.abs(rp.x - lp.x);
    expect(parallelGapX).toBeGreaterThan(0.25);

    // Inline glide / tuck mode
    const tucked = makeSkaterState({ speed: 24, tucking: true, tuckBlend: 1 });
    for (let i = 0; i < 40; i++) {
      animator.update(rig, 0.03, tucked, {
        showcaseActive: false,
        showcaseProgress: 0,
        timeSec: 1 + i * 0.03,
      });
    }
    rig.root.updateMatrixWorld(true);
    rig.sockets.leftSkate.getWorldPosition(lp);
    rig.sockets.rightSkate.getWorldPosition(rp);
    const inlineGapX = Math.abs(rp.x - lp.x);
    const inlineStaggerZ = rp.z - lp.z;

    expect(inlineGapX).toBeLessThan(parallelGapX * 0.35);
    expect(inlineStaggerZ).toBeGreaterThan(0.2);
    // Spine pitches forward aerodynamically while head lifts to look down-river
    expect(rig.bones.spine.rotation.x).toBeLessThan(-0.18);
    expect(rig.bones.head.rotation.x).toBeGreaterThan(0.15);

    rig.dispose();
  });

  it('raises paw to wave during character-select showcase twizzle', () => {
    const tpl = buildSkinnedAnimalTemplate(createSyntheticAnimalGroup(), 'reindeer')!;
    const rig = instantiateAnimalRig('reindeer', tpl, true);
    const animator = new SkaterAnimator();
    const state = makeSkaterState({ speed: 4 });

    for (let i = 0; i < 30; i++) {
      animator.update(rig, 0.03, state, {
        showcaseActive: true,
        showcaseProgress: 0.5,
        timeSec: i * 0.03,
      });
    }

    expect(rig.bones.rightArm.rotation.z).toBeGreaterThan(0.5);
    expect(Math.abs(rig.bones.head.rotation.z)).toBeGreaterThan(0.1);
    rig.dispose();
  });

  it('animates squirrel overhead wind-up -> forward throw whip -> cheeky wave', () => {
    const tpl = buildSkinnedAnimalTemplate(createSyntheticAnimalGroup(), 'squirrel')!;
    const rig = instantiateAnimalRig('squirrel', tpl, false);

    updateSquirrelThrowPose(rig, 0.13, 0.14);
    const windupArmZ = rig.bones.rightArm.rotation.z;
    const windupArmY = rig.bones.rightArm.rotation.y;
    const windupSpineX = rig.bones.spine.rotation.x;

    updateSquirrelThrowPose(rig, 0.34, 0.14);
    const followArmY = rig.bones.rightArm.rotation.y;
    const followSpineX = rig.bones.spine.rotation.x;

    updateSquirrelThrowPose(rig, 0.72, 0.14);
    const waveArmZ = rig.bones.rightArm.rotation.z;

    expect(windupArmZ).toBeGreaterThan(0.85);
    expect(windupArmY).toBeLessThan(-0.3);
    expect(windupSpineX).toBeGreaterThan(0.15);
    expect(followArmY).toBeGreaterThan(0.6);
    expect(followSpineX).toBeLessThan(-0.2);
    expect(waveArmZ).toBeGreaterThan(0.5);

    rig.dispose();
  });

  it('matches SkaterController bladeHalfSpan 1:1 to each animal visual blade spacing', () => {
    const controller = new SkaterController();
    const lp = new THREE.Vector3();
    const rp = new THREE.Vector3();

    for (const id of ['penguin', 'arctic_fox', 'arctic_wolf', 'seal', 'arctic_owl'] as const) {
      const tpl = buildSkinnedAnimalTemplate(createSyntheticAnimalGroup(), id)!;
      const rig = instantiateAnimalRig(id, tpl, true);
      rig.root.updateMatrixWorld(true);
      rig.sockets.leftSkate.getWorldPosition(lp);
      rig.sockets.rightSkate.getWorldPosition(rp);
      const visualHalfSpan = Math.abs(rp.x - lp.x) * 0.5;

      const configuredHalfSpan = getAnimalStanceHalfWidth(id);
      expect(configuredHalfSpan).toBeCloseTo(visualHalfSpan, 4);

      controller.setStanceHalfWidth(configuredHalfSpan);
      controller.reset();
      expect(controller.state.bladeHalfSpan).toBeCloseTo(visualHalfSpan, 4);
      rig.dispose();
    }
  });
});
