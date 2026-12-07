import { RAINBOW_BANDS, ULTIMATE_TRICK_NAME } from '../audio/BandPalette';

export interface SkaterInput {
  steer: number; // -1 (left) to +1 (right)
  tuck: boolean;
  stridePushPressed: boolean; // edge-triggered tap
}

export interface RemoteCollider {
  id: string;
  s: number;
  d: number;
  speed: number;
  lateralVel: number;
  /** Active lateral steering input in [-1, 1] */
  steer: number;
}

export interface MultiplayerPhysicsContext {
  /** True when inside a remote skater's active wake (reduces kDrag by 45%). */
  isDrafting?: boolean;
  /** Smooth pack catch-up forward acceleration (m/s^2) from boost strips or straggler boost. */
  catchUpAccel?: number;
  /** Auto-granted target catch-up speed (m/s) when > 500 m behind the pack leader. */
  catchUpTargetSpeed?: number;
  /** Local player's ID for deterministic collision tie-breaking. */
  selfId?: string;
  /** Active remote skaters for physical collision & lateral pushing equilibrium. */
  colliders?: readonly RemoteCollider[];
}

export interface RibbonBoostContext {
  /** True while the skater is holding an active ignited hold ribbon. */
  active: boolean;
  /** Band index (0..6) of the active ribbon, or -1 if none. */
  bandIndex: number;
  /** Normalized ribbon boost strength [0..1]. */
  strength: number;
}

export const SKATER_COLLISION_LAT_DIST = 1.2;
export const SKATER_COLLISION_LONG_DIST = 1.35;
export const SKATER_PUSH_CONTACT_SLOP = 0.22;
export const SKATER_PUSH_CARRY_SPEED = 7.5;

/**
 * Resolves lateral & longitudinal player-to-player skater collisions with symmetric pushing physics:
 * - If one skater pushes laterally into another (opposing steer == 0), both move together in that direction.
 * - If both skaters push into each other with equal & opposite steer, net push is 0 (equilibrium).
 * - If both push with unequal opposing steer, both drift in the direction of the stronger push.
 */
export function resolveSkaterCollisions(
  local: Pick<SkaterState, 's' | 'd' | 'speed' | 'lateralVel'>,
  localSteer: number,
  localId: string,
  remotes: readonly RemoteCollider[],
  dt: number
): void {
  const clampedLocalSteer = Math.max(-1, Math.min(1, localSteer));

  for (const remote of remotes) {
    const deltaS = local.s - remote.s;
    if (Math.abs(deltaS) > SKATER_COLLISION_LONG_DIST) continue;

    const rawDeltaD = local.d - remote.d;
    const absD = Math.abs(rawDeltaD);
    if (absD >= SKATER_COLLISION_LAT_DIST + SKATER_PUSH_CONTACT_SLOP) continue;

    // +1 => local is to the RIGHT of remote; -1 => local is to the LEFT of remote
    const side =
      absD > 1e-4 ? Math.sign(rawDeltaD) : localId > remote.id ? 1 : -1;
    const overlap = SKATER_COLLISION_LAT_DIST - absD;

    const remoteSteer = Math.max(-1, Math.min(1, remote.steer));
    const localPushInto = Math.max(0, -side * clampedLocalSteer);
    const remotePushInto = Math.max(0, side * remoteSteer);
    const anyPushingInto = localPushInto > 0.05 || remotePushInto > 0.05;

    if (overlap <= 0 && !anyPushingInto) continue;

    if (anyPushingInto) {
      // Coupled pushing / equilibrium: opposing pushes cancel to 0; unopposed push moves both together
      const netSteer = Math.max(-1, Math.min(1, clampedLocalSteer + remoteSteer));
      const targetLatVel = netSteer * SKATER_PUSH_CARRY_SPEED;
      const inwardDir = -side; // direction from local toward remote

      if (localPushInto > 0.05 && remotePushInto > 0.05) {
        // Opposing pushes: cancel any excess inward velocity immediately so equal pushes reach true equilibrium (0 m/s)
        const excessInward = (local.lateralVel - targetLatVel) * inwardDir;
        if (excessInward > 0) {
          local.lateralVel = targetLatVel;
        } else {
          const blend = 1 - Math.exp(-dt * 24);
          local.lateralVel += (targetLatVel - local.lateralVel) * blend;
        }
        if (overlap > 0) {
          local.d += side * overlap * 0.7;
        }
      } else if (localPushInto > 0.05) {
        // Active pusher: cap inward speed to shared carry speed so pusher moves together with pushed skater
        const excessInward = (local.lateralVel - targetLatVel) * inwardDir;
        if (excessInward > 0) {
          local.lateralVel = targetLatVel;
        }
        if (overlap > 0.14) {
          local.d += side * (overlap - 0.14) * 0.55;
        }
      } else {
        // Being pushed by remote skater: accelerate smoothly in pusher's direction & resolve overlap
        const blend = 1 - Math.exp(-dt * 24);
        local.lateralVel += (targetLatVel - local.lateralVel) * blend;
        if (overlap > 0) {
          local.d += side * overlap * 0.72;
        }
      }
    } else if (overlap > 0) {
      // Passive momentum bump (neither steering into the other): separate without clipping
      const closingRelVel = (local.lateralVel - remote.lateralVel) * side;
      if (closingRelVel < 0) {
        const sharedVel = (local.lateralVel + remote.lateralVel) * 0.5;
        local.lateralVel = sharedVel;
      }
      local.d += side * overlap * 0.6;
    }

    // Gentle front/back anti-clipping when directly inline behind a slower skater
    if (absD < 0.72 && deltaS < 0 && deltaS > -1.05 && local.speed > remote.speed) {
      local.speed = Math.max(remote.speed, local.speed - 14.0 * dt);
    }
  }
}

export type TrickKind = 'none' | 'same_color' | 'ultimate';

export interface SkaterState {
  s: number;
  d: number;
  /** True world heading in radians (0 = -Z, positive turns right). Constant when steer == 0. */
  worldHeading: number;
  /** Current lateral velocity component relative to the river cross-section (v * sin(worldHeading - riverHeading)). */
  lateralVel: number;
  speed: number;
  tucking: boolean;
  /** Smooth 0 (regular twin-blade stance) -> 1 (tucked inline single-blade stance) */
  tuckBlend: number;
  /** Current lateral half-spacing of skate trails from centerline (m): 0.28 upright -> 0 tucked */
  bladeHalfSpan: number;
  crossoverActive: boolean;
  leanAngleRad: number;
  glidePhase: number;
  carveIntensity: number;
  inSnowBank: boolean;
  // Last 7 collected orb band indices (0..6)
  collectedOrbs: number[];
  /** Poker-hand style points (0..8) from duplicate colors in collectedOrbs while no combo is active */
  orbHandPoints: number;
  // Active persistent combo state
  activeCombo: TrickKind;
  activeComboBand: number;
  /** Permanent combo session level (0 when idle, 1..10 while in combo; 10 = MAX terminal velocity) */
  comboLevel: number;
  /** Next orb slot (0..6) to re-collect to level up combo & refresh 5-second immunity */
  comboProgressIndex: number;
  /** Invincibility shield timer (5 s on initial combo or full 7-orb repeat, 1 s on stack) */
  comboShieldTimer: number;
  /** Duration of the active immunity window so the orb bar drains cleanly from 100% to 0% */
  comboShieldDuration: number;
  /** Temporary stacking speed boost from continuing an active combo (1 s grace window) */
  comboStackCount: number;
  comboStackTimer: number;
  // Active figure skating move / ultimate animation
  trickKind: TrickKind;
  trickBandIndex: number;
  trickName: string;
  trickTimer: number;
  trickDuration: number;
  // Boost speed-up flag
  boostIsUltimate: boolean;
  // Multiplayer slipstream / pack catch-up state
  isDrafting: boolean;
  catchUpActive: boolean;
  // Active hold ribbon speed-boost rail state
  onActiveRibbon: boolean;
  activeRibbonBand: number;
  // Single-frame event flags
  didCarveBite: boolean;
  didOrbCollect: boolean;
  didTriggerTrick: boolean;
  didTriggerUltimate: boolean;
  didStackBoost: boolean;
  didBreakCombo: boolean;
}

export const V_BASE = 14.0;
export const V_STRIDE_CAP = 20.0;
export const V_MAX = 34.0;
export const V_COMBO_FLOOR = 28.0;
export const V_TRICK_MAX = 36.0;
export const V_ULTIMATE_FLOOR = 36.0;
export const V_ULTIMATE_MAX = 44.0;
/** Permanent speed gain per additional completed 7-orb combo during the same combo session */
export const COMBO_LEVEL_SPEED_STEP = 1.6;
export const ULTIMATE_LEVEL_SPEED_STEP = 2.0;
export const MAX_COMBO_LEVEL = 10;
/** Terminal velocity at level 10 (MAX) for same-color and rainbow combos */
export const V_COMBO_TERMINAL =
  V_TRICK_MAX + (MAX_COMBO_LEVEL - 1) * COMBO_LEVEL_SPEED_STEP;
export const V_ULTIMATE_TERMINAL =
  V_ULTIMATE_MAX + (MAX_COMBO_LEVEL - 1) * ULTIMATE_LEVEL_SPEED_STEP;
export const COMBO_SHIELD_SEC = 5.0;
export const COMBO_REPEAT_IMMUNITY_SEC = COMBO_SHIELD_SEC;
export const COMBO_STACK_GRACE_SEC = 1.0;
export const MAX_COMBO_STACK = 10;

/**
 * Poker-hand point values for duplicate orb counts in the 7-orb bar when no combo is active:
 * 2 -> 1 pt, 3 -> 2 pts, 4 -> 3 pts, 5 -> 5 pts, 6 -> 8 pts.
 */
export const ORB_HAND_POINT_TABLE: Readonly<Record<number, number>> = {
  2: 1,
  3: 2,
  4: 3,
  5: 5,
  6: 8,
};
export const MAX_ORB_HAND_POINTS = 8;
/** Base cruising speed increase (m/s) per poker-hand point (+10.0 m/s max -> 24.0 m/s < 28.0 m/s color combo floor) */
export const ORB_HAND_SPEED_PER_POINT = 1.25;

export function computeOrbHandPoints(orbs: readonly number[]): number {
  if (orbs.length < 2) return 0;
  const counts = new Int8Array(7);
  for (let i = 0; i < orbs.length; i++) {
    const b = orbs[i];
    if (b >= 0 && b < 7) {
      counts[b]++;
    }
  }
  let points = 0;
  for (let b = 0; b < 7; b++) {
    const c = counts[b];
    if (c >= 2) {
      points += ORB_HAND_POINT_TABLE[c] ?? 0;
    }
  }
  return Math.min(MAX_ORB_HAND_POINTS, points);
}

/** Half-distance between left & right skate blades in regular upright stance (m) */
export const REGULAR_STANCE_HALF_WIDTH = 0.28;
/** Effective half-thickness of a single etched blade trail (m) */
export const TUCK_TRAIL_HALF_WIDTH = 0.045;
/** Distance inset from `riverHalfWidth` where the skater rides the snowbank wall (m) */
export const SKATER_BANK_MARGIN = 1.05;

const K_DRAG_UPRIGHT = 0.2;
const K_DRAG_TUCK = 0.075;
const LAT_ACCEL_UPRIGHT = 44.0;
const LAT_ACCEL_TUCK = 30.0;
const MAX_LATERAL_VEL = 18.0;

export class SkaterController {
  readonly state: SkaterState = {
    s: 0,
    d: 0,
    worldHeading: 0,
    lateralVel: 0,
    speed: V_BASE,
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
    trickDuration: 1,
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
  };

  private stanceHalfWidth = REGULAR_STANCE_HALF_WIDTH;
  private lastEdgeSign: -1 | 0 | 1 = 0;
  private timeSinceEdgeSwitch = 10;
  private edgeSwitchKickReady = false;
  private lastCarveSwitchImpulseTime = -10;
  private elapsedTime = 0;

  setStanceHalfWidth(halfWidth: number): void {
    this.stanceHalfWidth = Math.max(0.05, halfWidth);
    this.state.bladeHalfSpan = this.stanceHalfWidth * (1 - this.state.tuckBlend);
  }

  getStanceHalfWidth(): number {
    return this.stanceHalfWidth;
  }

  reset(initialS = 0, initialHeading = 0): void {
    this.state.s = initialS;
    this.state.d = 0;
    this.state.worldHeading = initialHeading;
    this.state.lateralVel = 0;
    this.state.speed = V_BASE;
    this.state.tucking = false;
    this.state.tuckBlend = 0;
    this.state.bladeHalfSpan = this.stanceHalfWidth;
    this.state.crossoverActive = false;
    this.state.leanAngleRad = 0;
    this.state.glidePhase = 0;
    this.state.carveIntensity = 0;
    this.state.inSnowBank = false;
    this.state.collectedOrbs = [];
    this.state.orbHandPoints = 0;
    this.state.activeCombo = 'none';
    this.state.activeComboBand = -1;
    this.state.comboLevel = 0;
    this.state.comboProgressIndex = 0;
    this.state.comboShieldTimer = 0;
    this.state.comboShieldDuration = 0;
    this.state.comboStackCount = 0;
    this.state.comboStackTimer = 0;
    this.state.trickKind = 'none';
    this.state.trickBandIndex = -1;
    this.state.trickName = '';
    this.state.trickTimer = 0;
    this.state.trickDuration = 1;
    this.state.boostIsUltimate = false;
    this.state.isDrafting = false;
    this.state.catchUpActive = false;
    this.state.onActiveRibbon = false;
    this.state.activeRibbonBand = -1;
    this.state.didCarveBite = false;
    this.state.didOrbCollect = false;
    this.state.didTriggerTrick = false;
    this.state.didTriggerUltimate = false;
    this.state.didStackBoost = false;
    this.state.didBreakCombo = false;

    this.lastEdgeSign = 0;
    this.timeSinceEdgeSwitch = 10;
    this.edgeSwitchKickReady = false;
    this.lastCarveSwitchImpulseTime = -10;
    this.elapsedTime = 0;
  }

  collectOrb(bandIndex: number): TrickKind {
    const clampedBand = Math.max(0, Math.min(6, Math.floor(bandIndex)));
    const st = this.state;
    st.didOrbCollect = true;

    // 1. Handling pickups while a combo is already active (bar order stays fixed; repeat all 7 for 5-second immunity!)
    if (st.activeCombo !== 'none' && st.collectedOrbs.length === 7) {
      const expectedBand = st.collectedOrbs[st.comboProgressIndex];

      if (clampedBand === expectedBand) {
        const isUltimate = st.activeCombo === 'ultimate';
        this.applyComboStackBoost(isUltimate);
        st.comboProgressIndex++;

        // Completed repeating all 7 orbs -> gain +1 permanent combo level (up to MAX 10),
        // boost speed toward new tier, refresh 5-second immunity & reset indicator to slot 0
        if (st.comboProgressIndex >= 7) {
          st.comboProgressIndex = 0;
          st.comboLevel = Math.min(MAX_COMBO_LEVEL, st.comboLevel + 1);
          st.comboShieldTimer = COMBO_REPEAT_IMMUNITY_SEC;
          st.comboShieldDuration = COMBO_REPEAT_IMMUNITY_SEC;

          const extraLevels = Math.max(0, st.comboLevel - 1);
          const tierFloor = isUltimate
            ? V_ULTIMATE_FLOOR + extraLevels * ULTIMATE_LEVEL_SPEED_STEP
            : V_COMBO_FLOOR + extraLevels * COMBO_LEVEL_SPEED_STEP;
          const tierCap = isUltimate
            ? V_ULTIMATE_MAX + extraLevels * ULTIMATE_LEVEL_SPEED_STEP
            : V_TRICK_MAX + extraLevels * COMBO_LEVEL_SPEED_STEP;
          st.speed = Math.min(tierCap, Math.max(st.speed + 2.8, tierFloor));

          if (isUltimate) {
            st.trickKind = 'ultimate';
            st.trickBandIndex = -1;
            st.trickName = ULTIMATE_TRICK_NAME;
            st.trickDuration = 2.7;
            st.trickTimer = 2.7;
            st.didTriggerUltimate = true;
            return 'ultimate';
          } else {
            st.trickKind = 'same_color';
            st.trickBandIndex = st.activeComboBand;
            st.trickName =
              RAINBOW_BANDS[st.activeComboBand]?.trickName ?? 'Figure Spin';
            st.trickDuration = 1.7;
            st.trickTimer = 1.7;
            st.didTriggerTrick = true;
            return 'same_color';
          }
        }
        return 'none';
      }

      if (st.comboShieldTimer > 0) {
        return 'none';
      }

      this.breakComboWithOrb(clampedBand);
      return 'none';
    }

    // 2. Building toward a 7-orb combo (sliding window of last 7)
    st.collectedOrbs.push(clampedBand);
    if (st.collectedOrbs.length > 7) {
      st.collectedOrbs.shift();
    }

    st.speed = Math.min(V_MAX, st.speed + 0.85);

    if (st.collectedOrbs.length === 7) {
      const first = st.collectedOrbs[0];
      const allSame = st.collectedOrbs.every((c) => c === first);

      if (allSame) {
        st.activeCombo = 'same_color';
        st.activeComboBand = first;
        st.orbHandPoints = 0;
        st.comboLevel = 1;
        st.comboProgressIndex = 0;
        st.comboShieldTimer = COMBO_SHIELD_SEC;
        st.comboShieldDuration = COMBO_SHIELD_SEC;
        st.comboStackCount = 0;
        st.comboStackTimer = 0;
        st.boostIsUltimate = false;
        st.trickKind = 'same_color';
        st.trickBandIndex = first;
        st.trickName = RAINBOW_BANDS[first]?.trickName ?? 'Figure Spin';
        st.trickDuration = 1.7;
        st.trickTimer = 1.7;
        st.speed = Math.min(V_TRICK_MAX, Math.max(st.speed + 9.5, V_COMBO_FLOOR));
        st.didTriggerTrick = true;
        return 'same_color';
      }

      const uniqueCount = new Set(st.collectedOrbs).size;
      if (uniqueCount === 7) {
        st.activeCombo = 'ultimate';
        st.activeComboBand = -1;
        st.orbHandPoints = 0;
        st.comboLevel = 1;
        st.comboProgressIndex = 0;
        st.comboShieldTimer = COMBO_SHIELD_SEC;
        st.comboShieldDuration = COMBO_SHIELD_SEC;
        st.comboStackCount = 0;
        st.comboStackTimer = 0;
        st.boostIsUltimate = true;
        st.trickKind = 'ultimate';
        st.trickBandIndex = -1;
        st.trickName = ULTIMATE_TRICK_NAME;
        st.trickDuration = 2.7;
        st.trickTimer = 2.7;
        st.speed = Math.min(
          V_ULTIMATE_MAX,
          Math.max(st.speed + 15.0, V_ULTIMATE_FLOOR)
        );
        st.didTriggerUltimate = true;
        return 'ultimate';
      }
    }

    st.orbHandPoints = computeOrbHandPoints(st.collectedOrbs);
    return 'none';
  }

  private applyComboStackBoost(isUltimate: boolean): void {
    const st = this.state;
    st.comboStackCount =
      st.comboStackTimer > 0
        ? Math.min(MAX_COMBO_STACK, st.comboStackCount + 1)
        : 1;
    st.comboStackTimer = COMBO_STACK_GRACE_SEC;
    // Grant at least 1.0 s of invincibility immunity whenever gaining a stack
    if (COMBO_STACK_GRACE_SEC > st.comboShieldTimer) {
      if (st.comboShieldTimer <= 0) {
        st.comboShieldDuration = COMBO_STACK_GRACE_SEC;
      }
      st.comboShieldTimer = COMBO_STACK_GRACE_SEC;
    }
    st.didStackBoost = true;

    const extraLevels = Math.max(0, st.comboLevel - 1);
    const permanentBonus =
      extraLevels *
      (isUltimate ? ULTIMATE_LEVEL_SPEED_STEP : COMBO_LEVEL_SPEED_STEP);
    const baseCap = (isUltimate ? V_ULTIMATE_MAX : V_TRICK_MAX) + permanentBonus;
    const stackBonusCap = baseCap + st.comboStackCount * 1.2;
    const impulse = 1.6 + st.comboStackCount * 0.45;
    st.speed = Math.min(stackBonusCap, st.speed + impulse);
  }

  private breakComboWithOrb(newBand: number): void {
    const st = this.state;
    st.activeCombo = 'none';
    st.activeComboBand = -1;
    st.comboLevel = 0;
    st.comboProgressIndex = 0;
    st.comboShieldTimer = 0;
    st.comboShieldDuration = 0;
    st.comboStackCount = 0;
    st.comboStackTimer = 0;
    st.boostIsUltimate = false;
    st.trickKind = 'none';
    st.trickBandIndex = -1;
    st.trickTimer = 0;
    // Do NOT snap speed down abruptly; keep current speed and let drag gradually slow the skater down
    st.collectedOrbs = [newBand];
    st.orbHandPoints = 0;
    st.didBreakCombo = true;
  }

  /**
   * Advances skater along the river flow when idle, with full free lateral carving across
   * the wide channel (zero lane-centering pull) and smooth zero-recoil wall-riding.
   */
  update(
    dt: number,
    input: SkaterInput,
    riverHeading: number,
    curvature: number,
    riverHalfWidth: number,
    collectedBandIndices: number[] = [],
    multiplayer?: MultiplayerPhysicsContext,
    ribbonBoost?: RibbonBoostContext
  ): SkaterState {
    const safeDt = Math.max(0.0001, Math.min(0.05, dt));
    this.elapsedTime += safeDt;

    const st = this.state;
    st.didCarveBite = false;
    st.didOrbCollect = false;
    st.didTriggerTrick = false;
    st.didTriggerUltimate = false;
    st.didStackBoost = false;
    st.didBreakCombo = false;

    st.tucking = input.tuck;
    const targetTuck = st.tucking ? 1 : 0;
    st.tuckBlend += (targetTuck - st.tuckBlend) * (1 - Math.exp(-safeDt * 18));
    if (Math.abs(targetTuck - st.tuckBlend) < 0.002) {
      st.tuckBlend = targetTuck;
    }
    st.bladeHalfSpan = this.stanceHalfWidth * (1 - st.tuckBlend);
    this.timeSinceEdgeSwitch += safeDt;

    if (st.trickTimer > 0) {
      st.trickTimer = Math.max(0, st.trickTimer - safeDt);
      if (st.trickTimer <= 0) {
        st.trickKind = 'none';
        st.trickBandIndex = -1;
      }
    }

    if (st.comboShieldTimer > 0) {
      st.comboShieldTimer = Math.max(0, st.comboShieldTimer - safeDt);
      if (st.comboShieldTimer <= 0) {
        st.comboShieldDuration = 0;
      }
    }

    if (st.comboStackTimer > 0) {
      st.comboStackTimer = Math.max(0, st.comboStackTimer - safeDt);
      if (st.comboStackTimer <= 0) {
        st.comboStackCount = 0;
      }
    }

    for (const bandIdx of collectedBandIndices) {
      this.collectOrb(bandIdx);
    }

    const steer = Math.max(-1, Math.min(1, input.steer));

    // Edge switch detection for optional crisp carve-push boost
    const edgeSign: -1 | 0 | 1 =
      steer > 0.16 ? 1 : steer < -0.16 ? -1 : 0;
    let instantSpeedBoost = 0;

    if (edgeSign !== 0 && edgeSign !== this.lastEdgeSign) {
      if (
        this.lastEdgeSign !== 0 &&
        this.elapsedTime - this.lastCarveSwitchImpulseTime > 0.35
      ) {
        this.timeSinceEdgeSwitch = 0;
        this.edgeSwitchKickReady = true;
        this.lastCarveSwitchImpulseTime = this.elapsedTime;
        st.didCarveBite = true;

        if (!st.tucking && st.speed < V_STRIDE_CAP) {
          instantSpeedBoost += 1.0;
        }
      }
      this.lastEdgeSign = edgeSign;
    }

    if (
      input.stridePushPressed &&
      !st.tucking &&
      this.edgeSwitchKickReady &&
      this.timeSinceEdgeSwitch <= 0.25
    ) {
      this.edgeSwitchKickReady = false;
      st.didCarveBite = true;
      if (st.speed < V_STRIDE_CAP) {
        instantSpeedBoost += 2.2;
      }
    }

    const steeringIntoCurve =
      edgeSign !== 0 &&
      Math.abs(curvature) > 0.0045 &&
      Math.sign(steer) === Math.sign(curvature);
    st.crossoverActive = !st.tucking && st.speed > 18.0 && steeringIntoCurve;

    // 1. Free lateral carving across the river while naturally following the river flow when idle
    const latAccel = st.tucking ? LAT_ACCEL_TUCK : LAT_ACCEL_UPRIGHT;
    st.lateralVel += steer * latAccel * safeDt;

    const latDamping = st.tucking ? 1.55 : 2.25;
    st.lateralVel *= Math.exp(-latDamping * safeDt);
    st.lateralVel = Math.max(
      -MAX_LATERAL_VEL,
      Math.min(MAX_LATERAL_VEL, st.lateralVel)
    );

    // 1b. Multiplayer player-to-player collision & lateral pushing equilibrium
    if (multiplayer?.colliders && multiplayer.colliders.length > 0) {
      resolveSkaterCollisions(
        st,
        steer,
        multiplayer.selfId ?? '',
        multiplayer.colliders,
        safeDt
      );
    }

    st.d += st.lateralVel * safeDt;

    // 2. Forward speed & drag curve
    let kDrag = st.tucking ? K_DRAG_TUCK : K_DRAG_UPRIGHT;
    st.isDrafting = Boolean(multiplayer?.isDrafting);
    const catchUpAccel = Math.max(0, multiplayer?.catchUpAccel ?? 0);
    const catchUpTargetSpeed = Math.max(0, multiplayer?.catchUpTargetSpeed ?? 0);
    st.catchUpActive = catchUpAccel > 0 || catchUpTargetSpeed > 0;
    const onRibbon = Boolean(ribbonBoost?.active);
    st.onActiveRibbon = onRibbon;
    st.activeRibbonBand = onRibbon ? ribbonBoost!.bandIndex : -1;
    if (st.isDrafting) {
      // Peloton wake drafting reduces aerodynamic drag by 45%
      kDrag *= 0.55;
    }
    let boostAccel = 0;
    let speedFloor = V_BASE;
    let currentMaxSpeed = V_MAX;
    const stackBonus = st.comboStackTimer > 0 ? st.comboStackCount * 1.2 : 0;
    const extraLevels = Math.max(0, st.comboLevel - 1);

    if (st.activeCombo === 'ultimate') {
      const permanentBonus = extraLevels * ULTIMATE_LEVEL_SPEED_STEP;
      kDrag *= st.comboStackTimer > 0 ? 0.08 : 0.14;
      boostAccel =
        4.2 +
        extraLevels * 0.45 +
        (st.comboStackTimer > 0 ? st.comboStackCount * 0.65 : 0);
      speedFloor = V_ULTIMATE_FLOOR + permanentBonus;
      currentMaxSpeed = V_ULTIMATE_MAX + permanentBonus + stackBonus;
    } else if (st.activeCombo === 'same_color') {
      const permanentBonus = extraLevels * COMBO_LEVEL_SPEED_STEP;
      kDrag *= st.comboStackTimer > 0 ? 0.12 : 0.24;
      boostAccel =
        2.4 +
        extraLevels * 0.35 +
        (st.comboStackTimer > 0 ? st.comboStackCount * 0.55 : 0);
      speedFloor = V_COMBO_FLOOR + permanentBonus;
      currentMaxSpeed = V_TRICK_MAX + permanentBonus + stackBonus;
    } else if (st.orbHandPoints > 0) {
      // Poker-hand base speed bonus while no combo is active (strictly slower than a color combo)
      speedFloor = Math.min(
        V_COMBO_FLOOR - 2.0,
        V_BASE + st.orbHandPoints * ORB_HAND_SPEED_PER_POINT
      );
    }

    if (onRibbon) {
      // Riding an ignited hold ribbon acts as a smooth speed-boost rail
      const strength = Math.max(0.25, Math.min(1, ribbonBoost?.strength ?? 1));
      kDrag *= 0.35;
      boostAccel += 5.4 + strength * 2.4;
      speedFloor = Math.max(speedFloor, V_BASE + 8.0);
      currentMaxSpeed += 6.0;
    }

    if (catchUpTargetSpeed > 0) {
      // Auto-catch-up boost (>500 m behind pack lead -> toward 400 m, capped at Color Combo 1)
      kDrag *= 0.18;
      currentMaxSpeed = Math.max(currentMaxSpeed, catchUpTargetSpeed);
      if (st.speed < catchUpTargetSpeed) {
        boostAccel += Math.max(catchUpAccel, 7.5);
      } else {
        boostAccel += catchUpAccel;
      }
    } else if (catchUpAccel > 0) {
      boostAccel += catchUpAccel;
      currentMaxSpeed = Math.max(currentMaxSpeed, V_ULTIMATE_MAX + 6);
    }

    if (instantSpeedBoost > 0) {
      st.speed = Math.min(currentMaxSpeed, st.speed + instantSpeedBoost);
    }

    if (st.activeCombo === 'none' && catchUpTargetSpeed <= 0 && st.speed < speedFloor) {
      // Smoothly glide up to the poker-hand base speed without jarring snaps
      st.speed = Math.min(speedFloor, st.speed + 6.5 * safeDt);
    } else if (st.speed > speedFloor || boostAccel > 0) {
      const dragRef = st.activeCombo === 'none' ? speedFloor : V_BASE;
      const dragDecel =
        st.speed > dragRef
          ? kDrag * Math.pow(Math.max(0, st.speed - dragRef), 1.35)
          : 0;
      const nextSpeed = st.speed + (boostAccel - dragDecel) * safeDt;
      st.speed =
        catchUpTargetSpeed > 0 && st.speed <= catchUpTargetSpeed
          ? Math.min(catchUpTargetSpeed, nextSpeed)
          : nextSpeed;
      if (st.activeCombo === 'none' && st.speed < speedFloor) {
        st.speed = speedFloor;
      }
    }

    if (st.speed > currentMaxSpeed) {
      st.speed = Math.max(currentMaxSpeed, st.speed - 4.5 * safeDt);
    }

    // 3. Smooth wall-riding along the snowy riverbank (zero bounce/recoil!)
    const bankLimit = Math.max(3.0, riverHalfWidth - SKATER_BANK_MARGIN);
    st.inSnowBank = false;
    if (Math.abs(st.d) > bankLimit) {
      st.inSnowBank = true;
      const sign = Math.sign(st.d);
      st.d = sign * bankLimit;
      if (Math.sign(st.lateralVel) === sign) {
        st.lateralVel = 0;
      }
      if (st.speed > speedFloor) {
        st.speed = Math.max(speedFloor, st.speed - 4.5 * safeDt);
      }
    }

    const hardFloor = st.activeCombo === 'none' ? V_BASE : speedFloor;
    st.speed = Math.max(hardFloor, st.speed);
    st.s += st.speed * safeDt;

    // Align visual heading along river flow + natural carve yaw
    st.worldHeading =
      riverHeading + Math.atan2(st.lateralVel, Math.max(10, st.speed)) * 0.65;

    const targetLean = steer * (st.tucking ? 0.28 : 0.44);
    st.leanAngleRad += (targetLean - st.leanAngleRad) * (1 - Math.exp(-safeDt * 9));
    st.carveIntensity = Math.min(1, Math.abs(st.lateralVel) / 10.0);
    st.glidePhase += (1.6 + st.speed * 0.06) * safeDt;

    return st;
  }
}
