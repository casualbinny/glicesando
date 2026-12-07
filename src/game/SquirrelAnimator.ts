import * as THREE from 'three';
import type { AnimalRigInstance } from './AnimalRig';

/**
 * Updates the rigged tree squirrel's 4-phase snowball throw animation
 * (tuned for clean plush shoulder arcs with zero scarf/chest tearing):
 *  1. Pop-out & clean overhead wind-up (0 .. popSec) — red mitten cocks high & out with snowball
 *  2. Snappy baseball-pitch follow-through (popSec .. popSec + 0.24)
 *  3. Cheeky victory hop, paw wave & bushy tail wag (popSec + 0.24 .. 1.15)
 *  4. Tuck & duck back into the pine branches (1.15 .. 1.48)
 */
export function updateSquirrelThrowPose(
  rig: AnimalRigInstance,
  age: number,
  popSec: number
): void {
  const { bones, rest } = rig;
  const throwEnd = popSec + 0.24;

  // Reset legs & scale defaults
  bones.leftLeg.position.copy(rest.leftLegPos);
  bones.leftLeg.rotation.set(0, 0, 0);
  bones.rightLeg.position.copy(rest.rightLegPos);
  bones.rightLeg.rotation.set(0, 0, 0);
  bones.hips.scale.set(1, 1, 1);

  if (age < popSec) {
    // Phase 1: Pop-out + readable wind-up (clean twist, right arm high & out holding snowball)
    const u = Math.min(1, Math.max(0, age / Math.max(0.01, popSec)));
    const ease = 1 - Math.pow(1 - u, 3);

    bones.hips.position.set(
      rest.hipsPos.x,
      rest.hipsPos.y - 0.02 * ease,
      rest.hipsPos.z
    );
    bones.hips.rotation.set(0.05 * ease, -0.22 * ease, -0.04 * ease);

    bones.spine.position.copy(rest.spinePos);
    bones.spine.rotation.set(0.2 * ease, -0.28 * ease, -0.08 * ease);

    // Eyes stay brightly locked toward the skater on the river
    bones.head.position.copy(rest.headPos);
    bones.head.rotation.set(-0.08 * ease, 0.38 * ease, 0.08 * ease);

    // Right arm (+X): crisp ~60° lift + slight pullback so snowball reads cleanly above shoulder
    bones.rightArm.rotation.set(0.12 * ease, -0.38 * ease, 1.02 * ease);
    // Left arm (-X): aims forward toward the river
    bones.leftArm.rotation.set(0, -0.45 * ease, -0.2 * ease);

    // Bushy tail coils back ready to spring
    bones.tail.rotation.set(-0.28 * ease, 0.24 * ease, 0.08 * ease);
    return;
  }

  if (age < throwEnd) {
    // Phase 2: Snappy forward throw & athletic follow-through
    const u = Math.min(1, (age - popSec) / 0.24);
    const whip = 1 - Math.pow(1 - u, 3);
    const kick = Math.sin(u * Math.PI);

    bones.hips.position.set(
      rest.hipsPos.x,
      rest.hipsPos.y - 0.03 * (1 - whip * 0.4),
      rest.hipsPos.z - 0.03 * whip
    );
    bones.hips.rotation.set(
      THREE.MathUtils.lerp(0.05, -0.14, whip),
      THREE.MathUtils.lerp(-0.22, 0.24, whip),
      THREE.MathUtils.lerp(-0.04, 0.06, whip)
    );

    bones.spine.position.copy(rest.spinePos);
    bones.spine.rotation.set(
      THREE.MathUtils.lerp(0.2, -0.34, whip),
      THREE.MathUtils.lerp(-0.28, 0.34, whip),
      THREE.MathUtils.lerp(-0.08, 0.1, whip)
    );

    bones.head.position.copy(rest.headPos);
    bones.head.rotation.set(
      THREE.MathUtils.lerp(-0.08, 0.18, whip),
      THREE.MathUtils.lerp(0.38, -0.28, whip),
      THREE.MathUtils.lerp(0.08, -0.08, whip)
    );

    // Right arm whips smoothly forward & across without creasing the chest
    bones.rightArm.rotation.set(
      THREE.MathUtils.lerp(0.12, -0.22, whip),
      THREE.MathUtils.lerp(-0.38, 0.85, whip),
      THREE.MathUtils.lerp(1.02, 0.12, whip)
    );
    // Left arm sweeps back to counterbalance
    bones.leftArm.rotation.set(
      0,
      THREE.MathUtils.lerp(-0.45, 0.42, whip),
      THREE.MathUtils.lerp(-0.2, -0.1, whip)
    );

    // Tail snaps upward behind the forward lunge
    bones.tail.rotation.set(
      THREE.MathUtils.lerp(-0.28, 0.34, whip),
      THREE.MathUtils.lerp(0.24, -0.24, whip),
      0
    );

    // Cute hip-pivoted back-leg follow-through kick
    bones.rightLeg.rotation.set(-0.38 * kick, 0, 0);
    return;
  }

  if (age < 1.15) {
    // Phase 3: Cheeky celebratory hop, paw wave & enthusiastic bushy tail wag
    const rec = Math.min(1, (age - throwEnd) / 0.18);
    const wave = Math.sin(age * 16.5);
    const hop = Math.abs(Math.sin(age * 6.8));

    bones.hips.position.set(
      rest.hipsPos.x,
      rest.hipsPos.y + hop * 0.025 * rec,
      rest.hipsPos.z
    );
    bones.hips.rotation.set(
      THREE.MathUtils.lerp(-0.14, 0.02, rec),
      THREE.MathUtils.lerp(0.24, 0, rec),
      Math.sin(age * 8.0) * 0.06 * rec
    );

    bones.spine.position.copy(rest.spinePos);
    bones.spine.rotation.set(
      THREE.MathUtils.lerp(-0.34, 0.06, rec),
      THREE.MathUtils.lerp(0.34, Math.sin(age * 5.0) * 0.08, rec),
      Math.sin(age * 8.0) * 0.08 * rec
    );

    bones.head.position.copy(rest.headPos);
    bones.head.rotation.set(
      0.06 * rec,
      Math.sin(age * 5.5) * 0.12 * rec,
      -0.14 * rec + Math.sin(age * 9.0) * 0.06 * rec
    );

    // Raises right mitten cleanly and waves cheekily
    bones.rightArm.rotation.set(
      -0.1 * rec,
      THREE.MathUtils.lerp(0.85, 0.16, rec),
      THREE.MathUtils.lerp(0.12, 0.8 + wave * 0.22, rec)
    );
    bones.leftArm.rotation.set(
      0,
      THREE.MathUtils.lerp(0.42, 0.08, rec),
      THREE.MathUtils.lerp(-0.1, -0.2 - hop * 0.14, rec)
    );

    bones.tail.rotation.set(
      Math.cos(age * 7.5) * 0.12 * rec,
      Math.sin(age * 14.0) * 0.34 * rec,
      Math.sin(age * 7.0) * 0.1 * rec
    );
    return;
  }

  // Phase 4: Duck playfully back into the pine branches
  const t = Math.min(1, (age - 1.15) / 0.33);
  const easeIn = t * t;
  bones.hips.position.set(
    rest.hipsPos.x,
    rest.hipsPos.y - 0.04 * easeIn,
    rest.hipsPos.z
  );
  bones.hips.rotation.set(-0.1 * easeIn, 0, 0);
  bones.spine.position.copy(rest.spinePos);
  bones.spine.rotation.set(-0.24 * easeIn, 0, 0);
  bones.head.position.copy(rest.headPos);
  bones.head.rotation.set(-0.18 * easeIn, 0, 0);
  bones.rightArm.rotation.set(0, 0.12, 0.16 * (1 - easeIn));
  bones.leftArm.rotation.set(0, -0.12, -0.16 * (1 - easeIn));
  bones.tail.rotation.set(-0.2 * easeIn, 0, 0);
}
