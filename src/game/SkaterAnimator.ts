import * as THREE from 'three';
import type { AnimalRigInstance } from './AnimalRig';
import type { SkaterState } from './SkaterController';

export interface SkaterPoseContext {
  /** 0..1 progress of the character-select front-facing showcase twizzle (0 when inactive) */
  showcaseProgress: number;
  /** True while showcase twizzle is active */
  showcaseActive: boolean;
  /** Monotonic wall time in seconds */
  timeSec: number;
}

/**
 * Hip-hinged procedural bone animator tuned for chibi plush GLB skaters.
 *
 * Local rig convention (model faces -Z, +Y up, +X animal's right):
 * - legs (pivoted at hipsY): +rotX swings foot forward (-Z), -rotX swings foot back (+Z)
 * - spine / hips / head: +rotX pitches back (look up), -rotX pitches forward (aero tuck)
 * - rightArm (+X): +rotZ raises arm up, -rotY sweeps back (+Z), +rotY swings forward (-Z)
 * - leftArm (-X):  -rotZ raises arm up, +rotY sweeps back (+Z), -rotY swings forward (-Z)
 */
export class SkaterAnimator {
  private wasAirborne = false;
  private landingBounceTimer = 0;

  private lastComboKind: SkaterState['activeCombo'] = 'none';
  private lastComboLevel = 0;
  private cheerTimer = 0;
  private orbPopTimer = 0;
  private oopsTimer = 0;

  private lastSpeed = 0;
  private pushImpulse = 0;
  private pushSide: 1 | -1 = 1;

  private idleTime = 0;

  private smoothTuck = 0;
  private smoothAir = 0;
  private smoothSnow = 0;
  private smoothDraft = 0;
  private smoothShowcaseWave = 0;

  reset(): void {
    this.wasAirborne = false;
    this.landingBounceTimer = 0;
    this.lastComboKind = 'none';
    this.lastComboLevel = 0;
    this.cheerTimer = 0;
    this.orbPopTimer = 0;
    this.oopsTimer = 0;
    this.lastSpeed = 0;
    this.pushImpulse = 0;
    this.idleTime = 0;
    this.smoothTuck = 0;
    this.smoothAir = 0;
    this.smoothSnow = 0;
    this.smoothDraft = 0;
    this.smoothShowcaseWave = 0;
  }

  update(
    rig: AnimalRigInstance,
    dt: number,
    state: SkaterState,
    ctx: SkaterPoseContext
  ): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    const t = ctx.timeSec;
    const { bones, sockets, rest, profile } = rig;

    const airborne = state.trickKind !== 'none' && state.trickTimer > 0;
    if (this.wasAirborne && !airborne) {
      this.landingBounceTimer = 0.36;
    }
    this.wasAirborne = airborne;
    if (this.landingBounceTimer > 0) {
      this.landingBounceTimer = Math.max(0, this.landingBounceTimer - safeDt);
    }

    const comboChanged =
      (state.activeCombo !== 'none' && state.activeCombo !== this.lastComboKind) ||
      state.comboLevel > this.lastComboLevel ||
      state.didStackBoost;
    if (comboChanged) {
      this.cheerTimer = 0.9;
    }
    this.lastComboKind = state.activeCombo;
    this.lastComboLevel = state.comboLevel;
    if (this.cheerTimer > 0) {
      this.cheerTimer = Math.max(0, this.cheerTimer - safeDt);
    }

    if (state.didOrbCollect) this.orbPopTimer = 0.24;
    if (this.orbPopTimer > 0) this.orbPopTimer = Math.max(0, this.orbPopTimer - safeDt);

    if (state.didBreakCombo) this.oopsTimer = 0.45;
    if (this.oopsTimer > 0) this.oopsTimer = Math.max(0, this.oopsTimer - safeDt);

    const speedDelta = state.speed - this.lastSpeed;
    if (speedDelta > 1.35 && !airborne) {
      this.pushImpulse = 1.0;
      this.pushSide = this.pushSide === 1 ? -1 : 1;
    }
    this.lastSpeed = state.speed;
    this.pushImpulse *= Math.exp(-safeDt * 6.5);

    if (state.speed < 2.0 && !airborne && !ctx.showcaseActive) {
      this.idleTime += safeDt;
    } else {
      this.idleTime = 0;
    }

    const kFast = 1 - Math.exp(-safeDt * 14);
    const kMed = 1 - Math.exp(-safeDt * 9);
    this.smoothTuck += (state.tuckBlend - this.smoothTuck) * kFast;
    this.smoothAir += ((airborne ? 1 : 0) - this.smoothAir) * kFast;
    this.smoothSnow += ((state.inSnowBank ? 1 : 0) - this.smoothSnow) * kMed;
    this.smoothDraft +=
      ((state.isDrafting || state.catchUpActive ? 1 : 0) - this.smoothDraft) * kMed;

    const showcaseWaveTarget =
      ctx.showcaseActive && ctx.showcaseProgress > 0.2 && ctx.showcaseProgress < 0.78
        ? 1
        : 0;
    this.smoothShowcaseWave += (showcaseWaveTarget - this.smoothShowcaseWave) * kFast;

    const tb = this.smoothTuck;
    const airW = this.smoothAir;
    const snowW = this.smoothSnow;
    const draftW = this.smoothDraft;
    const waveW = this.smoothShowcaseWave;
    const cheerW = Math.sin(Math.min(1, this.cheerTimer / 0.9) * Math.PI);
    const orbPop = Math.sin(Math.min(1, this.orbPopTimer / 0.24) * Math.PI);
    const oopsW = Math.sin(Math.min(1, this.oopsTimer / 0.45) * Math.PI);

    // Occasional friendly wave while idling in lobby
    const lobbyCycle = this.idleTime % 6.5;
    const lobbyWaveW =
      this.idleTime > 1.2 && lobbyCycle > 4.6 && lobbyCycle < 6.0
        ? Math.sin(((lobbyCycle - 4.6) / 1.4) * Math.PI)
        : 0;
    const totalWaveW = Math.max(waveW, lobbyWaveW * 0.85);

    let landingDrop = 0;
    let landingStretch = 0;
    if (this.landingBounceTimer > 0) {
      const p = 1 - this.landingBounceTimer / 0.36;
      landingDrop = Math.sin(p * Math.PI) * (1 - p * 0.4) * 0.04;
      landingStretch = Math.sin(p * Math.PI * 2) * (1 - p) * 0.045;
    }

    const speedNorm = THREE.MathUtils.clamp(state.speed / 26, 0, 1.25);
    const strideAtten = (1 - tb * 0.92) * (1 - airW) * (1 - waveW * 0.75);
    const stridePhase = state.glidePhase * 2.0;
    const strideSin = Math.sin(stridePhase);
    const strideCos = Math.cos(stridePhase);
    const breath = Math.sin(t * 2.6);

    // =========================================================================
    // 1. HIP-HINGED LEGS & INLINE GLIDE (natural rotation from hips — no shearing!)
    // =========================================================================
    const legLen = profile.hipsY;
    let hipsYaw = 0;
    let lLegRotX = 0;
    let lLegRotY = 0;
    let lLegRotZ = 0;
    let rLegRotX = 0;
    let rLegRotY = 0;
    let rLegRotZ = 0;

    // Small lateral adduction in inline glide so skates align smoothly along centerline
    let lHipDx = 0;
    let rHipDx = 0;

    const edgeRoll = THREE.MathUtils.clamp(-state.leanAngleRad * 0.24, -0.2, 0.2);

    if (profile.isQuadruped) {
      // Arctic Wolf: sleek pounce crouch on twin tandem skates
      const strideSwing = strideSin * 0.1 * speedNorm * strideAtten;
      lLegRotX = strideSwing + 0.12 * tb;
      rLegRotX = -strideSwing - 0.12 * tb;
      lHipDx = 0.042 * tb;
      rHipDx = -0.042 * tb;
      lLegRotZ = edgeRoll;
      rLegRotZ = edgeRoll;
    } else {
      const rightPushing = Math.max(0, strideSin);
      const leftPushing = Math.max(0, -strideSin);
      const impulseL = this.pushSide === -1 ? this.pushImpulse * 0.14 : 0;
      const impulseR = this.pushSide === 1 ? this.pushImpulse * 0.14 : 0;

      // In inline glide: turn hips ~22° sideways so lead leg naturally steps forward & rear leg trails!
      hipsYaw =
        (profile.hasBuiltInSkates ? -0.28 : -0.38) * tb +
        strideSin * 0.09 * speedNorm * strideAtten;

      // Proportionate chibi hip swing (+rotX = forward -Z, -rotX = backward +Z)
      const glideSwing = profile.hasBuiltInSkates ? 0.26 : 0.34;
      const strideSwing = 0.22 * speedNorm * strideAtten;

      lLegRotX =
        glideSwing * tb +
        (rightPushing * 0.65 - leftPushing) * strideSwing -
        impulseL;
      rLegRotX =
        -glideSwing * tb +
        (leftPushing * 0.65 - rightPushing) * strideSwing -
        impulseR;

      // Adduct legs gently inward toward the inline centerline (plus subtle push-off splay)
      const inwardRot = (profile.hasBuiltInSkates ? 0.18 : 0.22) * tb;
      lLegRotZ =
        inwardRot -
        leftPushing * 0.16 * speedNorm * strideAtten +
        edgeRoll * 0.4;
      rLegRotZ =
        -inwardRot +
        rightPushing * 0.16 * speedNorm * strideAtten +
        edgeRoll * 0.4;

      // Subtle hip-width tightening so inline blades track right on the centerline without shearing belly
      const inlinePull = (profile.hasBuiltInSkates ? 0.05 : 0.032) * tb;
      lHipDx = inlinePull;
      rHipDx = -inlinePull;

      // Push-off toe-out yaw
      lLegRotY = leftPushing * 0.16 * speedNorm * strideAtten * (1 - tb);
      rLegRotY = -rightPushing * 0.16 * speedNorm * strideAtten * (1 - tb);

      // Snowbank playful shuffle
      if (snowW > 0.02) {
        const shuf = Math.sin(t * 16) * 0.14 * snowW;
        lLegRotX += shuf;
        rLegRotX -= shuf;
      }

      // Airborne figure-skating spiral/arabesque or star-jump
      if (airW > 0.01) {
        const trickProg =
          state.trickDuration > 0.01
            ? 1 - state.trickTimer / state.trickDuration
            : 0.5;
        const kick = Math.sin(trickProg * Math.PI) * airW;
        if (state.trickKind === 'ultimate') {
          lLegRotZ -= 0.32 * kick;
          rLegRotZ += 0.32 * kick;
          lLegRotX += 0.15 * kick;
          rLegRotX += 0.15 * kick;
        } else {
          // Graceful figure-skating arabesque: right leg sweeps cleanly back from hip!
          rLegRotX = THREE.MathUtils.lerp(rLegRotX, -0.68, kick);
          lLegRotX = THREE.MathUtils.lerp(lLegRotX, 0.14, kick);
        }
      }
    }

    bones.leftLeg.position.set(
      rest.leftLegPos.x + lHipDx,
      rest.leftLegPos.y,
      rest.leftLegPos.z
    );
    bones.leftLeg.rotation.set(lLegRotX, lLegRotY, lLegRotZ);

    bones.rightLeg.position.set(
      rest.rightLegPos.x + rHipDx,
      rest.rightLegPos.y,
      rest.rightLegPos.z
    );
    bones.rightLeg.rotation.set(rLegRotX, rLegRotY, rLegRotZ);

    // =========================================================================
    // 2. HIPS (Natural geometric height drop keeps swinging legs grounded on ice!)
    // =========================================================================
    const maxSwing = Math.max(Math.abs(lLegRotX), Math.abs(rLegRotX));
    const arcDropY = legLen * (1 - Math.cos(Math.min(maxSwing, 0.7))) * (1 - airW);
    const weightShiftX = -strideSin * 0.016 * speedNorm * strideAtten;
    const waveHopY =
      waveW > 0.01 ? Math.abs(Math.sin(t * 7.2)) * 0.02 * waveW : 0;
    const cheerHopY = cheerW * Math.abs(Math.sin(t * 11.5)) * 0.026 + orbPop * 0.016;

    const hipsRotX = -0.05 * tb - landingDrop * 1.1;
    const hipsRotZ =
      -strideSin * 0.045 * speedNorm * strideAtten +
      Math.sin(t * 14) * 0.055 * snowW;

    bones.hips.position.set(
      rest.hipsPos.x + weightShiftX,
      rest.hipsPos.y - arcDropY - landingDrop * 0.65 + waveHopY + cheerHopY,
      rest.hipsPos.z
    );
    bones.hips.rotation.set(hipsRotX, hipsYaw, hipsRotZ);

    const sy = 1 + landingStretch - landingDrop * 0.9 + cheerHopY * 0.7;
    const sxz = 1 / Math.sqrt(Math.max(0.86, sy));
    bones.hips.scale.set(sxz, sy, sxz);

    // Keep skate boots & blades dead-flat on the ice & pointed forward (fades out in mid-air tricks!)
    const groundLock = 1 - airW;
    sockets.leftSkate.rotation.set(
      -(lLegRotX + hipsRotX) * groundLock,
      -(lLegRotY + hipsYaw) * groundLock,
      -(lLegRotZ + hipsRotZ) * groundLock + edgeRoll * groundLock
    );
    sockets.rightSkate.rotation.set(
      -(rLegRotX + hipsRotX) * groundLock,
      -(rLegRotY + hipsYaw) * groundLock,
      -(rLegRotZ + hipsRotZ) * groundLock + edgeRoll * groundLock
    );

    // =========================================================================
    // 3. SPINE (Counter-rotates hipsYaw so chest faces forward, aero tuck pitch)
    // =========================================================================
    const carveLeanZ = THREE.MathUtils.clamp(-state.leanAngleRad * 0.22, -0.2, 0.2);
    const aeroPitchX =
      -(profile.isQuadruped ? 0.14 : 0.24) * tb -
      0.05 * speedNorm * (1 - tb) -
      0.06 * draftW;
    const trickArchX = airW * 0.14;
    const cheerArchX = cheerW * 0.1;
    const wobbleZ = Math.sin(t * 15.5) * 0.1 * snowW;
    const idleSwayZ =
      state.speed < 2.0 ? Math.sin(t * 1.6) * 0.03 * (1 - waveW) : 0;

    bones.spine.position.set(
      rest.spinePos.x,
      rest.spinePos.y + breath * 0.004,
      rest.spinePos.z
    );
    bones.spine.rotation.set(
      aeroPitchX + trickArchX + cheerArchX - landingDrop * 1.4,
      -hipsYaw * 0.78 +
        THREE.MathUtils.clamp(-state.lateralVel * 0.015, -0.16, 0.16),
      carveLeanZ + wobbleZ + idleSwayZ - totalWaveW * 0.06
    );

    // =========================================================================
    // 4. HEAD (Counter-lifts in glide, looks into turns, cute wave tilt)
    // =========================================================================
    const lookYaw = THREE.MathUtils.clamp(-state.lateralVel * 0.028, -0.32, 0.32);
    const idleLookYaw =
      state.speed < 2.0 ? Math.sin(t * 0.85) * 0.16 * (1 - waveW) : 0;
    const headCounterPitchX = (profile.isQuadruped ? 0.13 : 0.21) * tb + 0.04 * draftW;
    const headWaveTiltZ = -0.16 * totalWaveW + Math.sin(t * 6.5) * 0.045 * totalWaveW;
    const headCarveRollZ = THREE.MathUtils.clamp(state.leanAngleRad * 0.24, -0.16, 0.16);
    const oopsShakeYaw = Math.sin(t * 28) * 0.24 * oopsW;

    bones.head.position.copy(rest.headPos);
    bones.head.rotation.set(
      headCounterPitchX +
        0.06 * totalWaveW +
        0.08 * cheerW +
        0.08 * airW +
        0.05 * orbPop -
        0.08 * oopsW +
        Math.sin(t * 2.6 + 0.5) * 0.022,
      -hipsYaw * 0.22 + (lookYaw + idleLookYaw) * (1 - waveW * 0.85) + oopsShakeYaw,
      headCarveRollZ + headWaveTiltZ - wobbleZ * 0.45
    );

    // =========================================================================
    // 5. ARMS / WINGS (Natural plush arcs — crisp separation, zero armpit pinch!)
    // =========================================================================
    if (!profile.isQuadruped) {
      const isOwl = rig.id === 'arctic_owl';
      const isPenguin = rig.id === 'penguin';
      const liftCap = isOwl ? 0.62 : isPenguin ? 0.72 : 0.78;

      const armSwing = strideCos * 0.22 * speedNorm * strideAtten;
      const carveSpread = Math.abs(state.leanAngleRad) * 0.22 * (1 - tb);

      // Left arm (-X): -rotZ raises up, +rotY sweeps back (+Z)
      let lRotX = 0;
      let lRotY = -armSwing + (0.48 * tb + 0.18 * draftW) * (1 - airW);
      let lRotZ = -carveSpread - 0.06 * tb;

      // Right arm (+X): +rotZ raises up, -rotY sweeps back (+Z)
      let rRotX = 0;
      let rRotY = -armSwing - (0.48 * tb + 0.18 * draftW) * (1 - airW);
      let rRotZ = carveSpread + 0.06 * tb;

      // Snowbank balance wobble
      if (snowW > 0.02) {
        const flail = Math.sin(t * 16.5) * 0.24 * snowW;
        lRotZ -= 0.34 * snowW + flail;
        rRotZ += 0.34 * snowW - flail;
      }

      // Combo celebration cheer
      if (cheerW > 0.02) {
        const pump = Math.sin(t * 14) * 0.18;
        lRotZ = THREE.MathUtils.lerp(lRotZ, -(liftCap * 0.85 + pump), cheerW);
        rRotZ = THREE.MathUtils.lerp(rRotZ, liftCap * 0.85 + pump, cheerW);
        lRotY = THREE.MathUtils.lerp(lRotY, -0.14, cheerW);
        rRotY = THREE.MathUtils.lerp(rRotY, 0.14, cheerW);
      }

      // Airborne trick pose
      if (airW > 0.02) {
        const flutter =
          state.trickKind === 'ultimate' ? Math.sin(t * 18) * 0.2 : 0.06 * Math.sin(t * 10);
        lRotZ = THREE.MathUtils.lerp(lRotZ, -(liftCap * 0.88 + flutter), airW);
        rRotZ = THREE.MathUtils.lerp(rRotZ, liftCap * 0.88 + flutter, airW);
        lRotY = THREE.MathUtils.lerp(lRotY, -0.18, airW);
        rRotY = THREE.MathUtils.lerp(rRotY, 0.18, airW);
      }

      // Friendly wave on character select / lobby idle
      if (totalWaveW > 0.02) {
        const waveOsc = Math.sin(t * 13.5) * 0.22;
        rRotZ = THREE.MathUtils.lerp(rRotZ, liftCap + waveOsc, totalWaveW);
        rRotY = THREE.MathUtils.lerp(rRotY, 0.18, totalWaveW);
        rRotX = THREE.MathUtils.lerp(rRotX, -0.12, totalWaveW);
        lRotZ = THREE.MathUtils.lerp(lRotZ, -0.12, totalWaveW);
        lRotY = THREE.MathUtils.lerp(lRotY, 0.1, totalWaveW);
      }

      bones.leftArm.rotation.set(lRotX, lRotY, lRotZ);
      bones.rightArm.rotation.set(rRotX, rRotY, rRotZ);
    } else {
      bones.leftArm.rotation.set(0, 0, 0);
      bones.rightArm.rotation.set(0, 0, 0);
    }

    // =========================================================================
    // 6. TAIL (Joyful wag, carve trail, sleek stream in glide)
    // =========================================================================
    if (profile.hasTail) {
      const excite = 1 + cheerW * 1.4 + totalWaveW * 1.1 + airW * 0.8;
      const wagFreq = 4.6 + speedNorm * 3.0 + (cheerW + totalWaveW) * 6.5;
      const wagAmp = (0.14 + 0.09 * excite) * (1 - tb * 0.45);
      const trailYaw = THREE.MathUtils.clamp(-state.lateralVel * 0.03, -0.32, 0.32);

      bones.tail.rotation.set(
        Math.cos(t * 3.4) * 0.05 - 0.12 * tb + 0.1 * cheerW,
        Math.sin(t * wagFreq) * wagAmp + trailYaw,
        Math.sin(t * wagFreq * 0.5) * 0.05 * excite
      );
    }
  }
}
