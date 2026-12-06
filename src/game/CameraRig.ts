import * as THREE from 'three';
import { RiverSpline, SplineSample } from '../world/RiverSpline';
import { SkaterState, V_BASE, V_ULTIMATE_TERMINAL } from './SkaterController';

export class CameraRig {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly spline: RiverSpline;

  private currentFov = 66;
  private currentHeight = 2.95;
  private currentRoll = 0;
  private pulseKickTimer = 0;

  private readonly camPos = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();

  private readonly scratchBackSample: SplineSample = {
    s: 0,
    x: 0,
    z: 0,
    tx: 0,
    tz: -1,
    rx: 1,
    rz: 0,
    heading: 0,
    curvature: 0,
    halfWidth: 16,
  };
  private readonly scratchLookSample: SplineSample = {
    s: 0,
    x: 0,
    z: 0,
    tx: 0,
    tz: -1,
    rx: 1,
    rz: 0,
    heading: 0,
    curvature: 0,
    halfWidth: 16,
  };

  constructor(camera: THREE.PerspectiveCamera, spline: RiverSpline) {
    this.camera = camera;
    this.spline = spline;
  }

  reset(): void {
    this.currentFov = 66;
    this.currentHeight = 2.95;
    this.currentRoll = 0;
    this.pulseKickTimer = 0;
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();
  }

  triggerPulseKick(): void {
    this.pulseKickTimer = 0.28;
  }

  getPosition(): THREE.Vector3 {
    return this.camPos;
  }

  update(
    dt: number,
    state: SkaterState,
    steer: number,
    chorusFactor: number,
    lookBack = false
  ): void {
    const safeDt = Math.max(0.001, Math.min(0.05, dt));
    this.pulseKickTimer = Math.max(0, this.pulseKickTimer - safeDt);

    // Dynamic FOV: 66 deg at vBase -> 94 deg at Rainbow MAX terminal velocity
    const speedNorm = THREE.MathUtils.clamp(
      (state.speed - V_BASE) / (V_ULTIMATE_TERMINAL - V_BASE),
      0,
      1
    );
    const trickFovBonus =
      state.trickKind === 'ultimate' ? 6 : state.trickKind === 'same_color' ? 3 : 0;
    const targetFov =
      THREE.MathUtils.lerp(66, 94, Math.pow(speedNorm, 0.85)) + trickFovBonus;
    const fovRate = targetFov > this.currentFov ? 5.5 : 1.7;
    this.currentFov +=
      (targetFov - this.currentFov) * (1 - Math.exp(-fovRate * safeDt));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    // Tuck drops camera lower; figure-skating leaps lift framing slightly so spins stay centered
    const baseHeight = lookBack ? 2.25 : 2.95;
    const trickLift =
      state.trickKind === 'ultimate'
        ? 1.1
        : state.trickKind === 'same_color'
          ? 0.55
          : 0;
    const targetHeight =
      (state.tucking ? baseHeight * 0.72 : baseHeight) + trickLift;
    this.currentHeight +=
      (targetHeight - this.currentHeight) * (1 - Math.exp(-8.0 * safeDt));

    const camOffsetDist = lookBack
      ? state.trickKind === 'ultimate'
        ? 6.6
        : state.trickKind === 'same_color'
          ? 5.9
          : state.tucking
            ? 4.9
            : 5.4
      : state.trickKind === 'ultimate'
        ? 7.2
        : state.trickKind === 'same_color'
          ? 6.6
          : state.tucking
            ? 5.6
            : 6.2;

    const camSampleS = lookBack
      ? state.s + camOffsetDist
      : state.s - camOffsetDist;
    const lookSampleS = lookBack ? state.s - 18.0 : state.s + 17.0;

    const backSample = this.spline.sample(
      camSampleS,
      chorusFactor,
      this.scratchBackSample
    );
    const lookSample = this.spline.sample(
      lookSampleS,
      chorusFactor,
      this.scratchLookSample
    );

    const camD = state.d * 0.94;
    const lookD = state.d * (lookBack ? 0.92 : 0.86);
    const kickOffset =
      this.pulseKickTimer > 0
        ? Math.sin((this.pulseKickTimer / 0.28) * Math.PI) * 0.12
        : 0;

    this.camPos.set(
      backSample.x + backSample.rx * camD,
      this.currentHeight - kickOffset,
      backSample.z + backSample.rz * camD
    );

    const lookY = lookBack
      ? (state.tucking ? 0.72 : 0.92) + trickLift * 0.45
      : state.tucking
        ? 0.95
        : 1.3 + trickLift * 0.5;
    this.lookTarget.set(
      lookSample.x + lookSample.rx * lookD,
      lookY,
      lookSample.z + lookSample.rz * lookD
    );

    // Gentle carve roll (mirrored cleanly when viewing backwards)
    const rollSign = lookBack ? -1 : 1;
    const targetRoll =
      rollSign *
      (-steer * 0.08 -
        THREE.MathUtils.clamp(backSample.curvature * state.speed * 0.14, -0.05, 0.05));
    this.currentRoll +=
      (targetRoll - this.currentRoll) * (1 - Math.exp(-7.0 * safeDt));

    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.lookTarget);
    this.camera.rotateZ(this.currentRoll);
  }
}
