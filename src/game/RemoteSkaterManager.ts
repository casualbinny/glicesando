import * as THREE from 'three';
import { RAINBOW_BANDS } from '../audio/BandPalette';
import {
  ComboKind,
  PlayerLobbyInfo,
  Posture,
  SkaterNetState,
} from '../net/protocol';
import { ProceduralTextureSet } from '../world/ProceduralTextures';
import { RiverSpline, SplineSample } from '../world/RiverSpline';
import { TrailBoostVisual, WakeMesh } from '../world/WakeMesh';
import { getAnimalStanceHalfWidth } from './AnimalRig';
import { AnimalKind, SkaterAvatar } from './SkaterAvatar';
import { StateFlags, decodeComboFlags } from '../net/binaryState';
import { SkaterInterpolator } from './skaterInterpolator';
import {
  MAX_COMBO_LEVEL,
  REGULAR_STANCE_HALF_WIDTH,
  RemoteCollider,
  SkaterState,
  V_BASE,
  V_COMBO_FLOOR,
  V_TRICK_MAX,
} from './SkaterController';

export const INTERP_DELAY_MS = 90;
export const DRAFT_MIN_BEHIND_M = 3.0;
export const DRAFT_MAX_BEHIND_M = 18.0;
export const DRAFT_MAX_LATERAL_M = 1.4;
export const PACK_CATCHUP_THRESHOLD_M = 120.0;
export const AUTO_CATCHUP_TRIGGER_GAP_M = 500.0;
export const AUTO_CATCHUP_RELEASE_GAP_M = 400.0;
export const AUTO_CATCHUP_SPEED_MARGIN = 6.0;
export const AUTO_CATCHUP_MIN_TARGET_SPEED = V_COMBO_FLOOR;
export const AUTO_CATCHUP_MAX_TARGET_SPEED = V_TRICK_MAX;
export const STRAGGLER_TELEPORT_GAP_M = 1000.0;
export const STRAGGLER_TELEPORT_OFFSET_M = 400.0;
export const PATH_RETENTION_DISTANCE_M = 1000.0;
export const LATE_JOIN_OFFSET_BEHIND_MEDIAN_M = 15.0;

const MAX_BUFFER_FRAMES = 24;
const MAX_EXTRAPOLATION_SEC = 0.16;

export interface TimestampedNetState {
  serverMs: number;
  state: SkaterNetState;
}

export interface InterpolatedRemotePose {
  s: number;
  d: number;
  speed: number;
  lateralVel: number;
  steer: number;
  posture: Posture;
  isChorus: boolean;
  activeCombo: ComboKind;
  activeComboBand: number;
  comboLevel: number;
  isShielded: boolean;
  trickKind: ComboKind;
  trickProgress: number;
}

export interface WakeDraftResult {
  isDrafting: boolean;
  targetId: string | null;
  distanceBehindM: number;
}

export interface PackCatchUpInfo {
  canCatchUp: boolean;
  targetS: number;
  gapMeters: number;
}

export interface AutoCatchUpResult {
  active: boolean;
  gapMeters: number;
  targetSpeed: number;
}

export interface StragglerTeleportResult {
  shouldTeleport: boolean;
  targetS: number;
  gapMeters: number;
}

export interface SkaterRaceSnapshot {
  s: number;
  activeCombo: ComboKind;
  activeComboBand: number;
}

export interface LeaderboardEntry {
  id: string;
  name: string;
  color: string;
  s: number;
  isSelf: boolean;
  activeCombo: ComboKind;
  activeComboBand: number;
}

/**
 * Computes sorted live race standings (descending by river distance `s`),
 * breaking ties deterministically by original roster order.
 */
export function computeLeaderboardRankings(
  players: readonly Pick<PlayerLobbyInfo, 'id' | 'name' | 'color'>[],
  selfId: string,
  localState: SkaterRaceSnapshot,
  remoteStates: ReadonlyMap<string, SkaterRaceSnapshot>
): LeaderboardEntry[] {
  return players
    .map((p, index) => {
      const snap =
        p.id === selfId
          ? localState
          : (remoteStates.get(p.id) ?? {
              s: 0,
              activeCombo: 'none' as ComboKind,
              activeComboBand: -1,
            });
      return {
        entry: {
          id: p.id,
          name: p.name,
          color: p.color,
          s: snap.s,
          isSelf: p.id === selfId,
          activeCombo: snap.activeCombo,
          activeComboBand: snap.activeComboBand,
        },
        index,
      };
    })
    .sort((a, b) => {
      const diff = b.entry.s - a.entry.s;
      if (Math.abs(diff) > 0.05) return diff;
      return a.index - b.index;
    })
    .map((item) => item.entry);
}

/**
 * Evaluates a cubic Hermite interpolation along (s, d) using (speed, lateralVel) as
 * derivatives at `renderTimeMs` (normally `serverNowMs - 90`).
 */
export function interpolateHermiteState(
  buffer: readonly TimestampedNetState[],
  renderTimeMs: number
): InterpolatedRemotePose | null {
  const len = buffer.length;
  if (len === 0) return null;

  if (len === 1 || renderTimeMs <= buffer[0].serverMs) {
    const st = buffer[0].state;
    return {
      s: st.s,
      d: st.d,
      speed: st.speed,
      lateralVel: st.lateralVel,
      steer: st.steer ?? 0,
      posture: st.posture,
      isChorus: st.isChorus,
      activeCombo: st.activeCombo ?? 'none',
      activeComboBand: st.activeComboBand ?? -1,
      comboLevel: st.comboLevel ?? 0,
      isShielded: Boolean(st.isShielded),
      trickKind: st.trickKind ?? 'none',
      trickProgress: st.trickProgress ?? 0,
    };
  }

  const last = buffer[len - 1];
  if (renderTimeMs >= last.serverMs) {
    // Gentle bounded linear extrapolation if a snapshot is slightly late
    const extraSec = Math.min(
      MAX_EXTRAPOLATION_SEC,
      Math.max(0, (renderTimeMs - last.serverMs) * 0.001)
    );
    const st = last.state;
    return {
      s: st.s + st.speed * extraSec,
      d: st.d + st.lateralVel * extraSec,
      speed: st.speed,
      lateralVel: st.lateralVel,
      steer: st.steer ?? 0,
      posture: st.posture,
      isChorus: st.isChorus,
      activeCombo: st.activeCombo ?? 'none',
      activeComboBand: st.activeComboBand ?? -1,
      comboLevel: st.comboLevel ?? 0,
      isShielded: Boolean(st.isShielded),
      trickKind: st.trickKind ?? 'none',
      trickProgress: st.trickProgress ?? 0,
    };
  }

  // Find bracketing snapshots [f0, f1] where f0.serverMs <= renderTimeMs <= f1.serverMs
  let idx = len - 2;
  while (idx > 0 && buffer[idx].serverMs > renderTimeMs) {
    idx--;
  }
  const f0 = buffer[idx];
  const f1 = buffer[idx + 1];
  const spanMs = Math.max(1, f1.serverMs - f0.serverMs);
  const dtSec = spanMs * 0.001;
  const u = Math.max(0, Math.min(1, (renderTimeMs - f0.serverMs) / spanMs));

  const u2 = u * u;
  const u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1;
  const h10 = u3 - 2 * u2 + u;
  const h01 = -2 * u3 + 3 * u2;
  const h11 = u3 - u2;

  const p0 = f0.state;
  const p1 = f1.state;

  const s =
    h00 * p0.s +
    h10 * (p0.speed * dtSec) +
    h01 * p1.s +
    h11 * (p1.speed * dtSec);

  const d =
    h00 * p0.d +
    h10 * (p0.lateralVel * dtSec) +
    h01 * p1.d +
    h11 * (p1.lateralVel * dtSec);

  const speed = p0.speed + (p1.speed - p0.speed) * u;
  const lateralVel = p0.lateralVel + (p1.lateralVel - p0.lateralVel) * u;
  const steer = (p0.steer ?? 0) + ((p1.steer ?? 0) - (p0.steer ?? 0)) * u;
  const latestRef = u < 0.5 ? p0 : p1;
  const p0Trick = p0.trickKind ?? 'none';
  const p1Trick = p1.trickKind ?? 'none';
  const trickProgress =
    p0Trick !== 'none' && p0Trick === p1Trick
      ? (p0.trickProgress ?? 0) +
        ((p1.trickProgress ?? 0) - (p0.trickProgress ?? 0)) * u
      : latestRef.trickProgress ?? 0;

  return {
    s,
    d,
    speed,
    lateralVel,
    steer,
    posture: latestRef.posture,
    isChorus: latestRef.isChorus,
    activeCombo: latestRef.activeCombo ?? 'none',
    activeComboBand: latestRef.activeComboBand ?? -1,
    comboLevel: latestRef.comboLevel ?? 0,
    isShielded: Boolean(latestRef.isShielded),
    trickKind: latestRef.trickKind ?? 'none',
    trickProgress,
  };
}

/**
 * Checks whether the local skater is drafting inside any remote skater's active wake:
 * within 1.4 m laterally and 3–18 m behind a remote skater.
 */
export function checkWakeDrafting(
  localS: number,
  localD: number,
  remotes: ReadonlyArray<{ id: string; s: number; d: number }>
): WakeDraftResult {
  let bestTarget: string | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const r of remotes) {
    const deltaS = r.s - localS;
    if (deltaS < DRAFT_MIN_BEHIND_M || deltaS > DRAFT_MAX_BEHIND_M) {
      continue;
    }
    if (Math.abs(r.d - localD) > DRAFT_MAX_LATERAL_M) {
      continue;
    }
    if (deltaS < bestDist) {
      bestDist = deltaS;
      bestTarget = r.id;
    }
  }

  return {
    isDrafting: bestTarget !== null,
    targetId: bestTarget,
    distanceBehindM: bestTarget !== null ? bestDist : 0,
  };
}

/**
 * Computes pack median `s` for late-join spawns (`15 m` behind median).
 */
export function computeMedianS(sValues: readonly number[]): number | null {
  if (sValues.length === 0) return null;
  const sorted = [...sValues].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Checks whether a solo straggler has fallen more than 120 m behind the nearest pack ahead.
 */
export function computePackCatchUp(
  localS: number,
  remoteSValues: readonly number[]
): PackCatchUpInfo {
  const ahead = remoteSValues.filter((s) => s > localS).sort((a, b) => a - b);
  if (ahead.length === 0) {
    return { canCatchUp: false, targetS: localS, gapMeters: 0 };
  }

  // Nearest skater/pack ahead of the straggler
  const nearestAhead = ahead[0];
  const gapMeters = nearestAhead - localS;
  if (gapMeters <= PACK_CATCHUP_THRESHOLD_M) {
    return { canCatchUp: false, targetS: nearestAhead, gapMeters };
  }

  return {
    canCatchUp: true,
    targetS: nearestAhead,
    gapMeters,
  };
}

/**
 * Evaluates automatic straggler catch-up speed boost with hysteresis:
 * activates once a player falls more than 500 m behind the pack leader,
 * stays engaged until the gap closes down to 400 m, and caps speed at
 * Color Combo 1 (`V_COMBO_FLOOR`..`V_TRICK_MAX`).
 */
export function computeAutoCatchUpBoost(
  localS: number,
  lead: { s: number; speed: number } | null,
  wasActive: boolean
): AutoCatchUpResult {
  if (!lead) {
    return { active: false, gapMeters: 0, targetSpeed: 0 };
  }
  const gapMeters = Math.max(0, lead.s - localS);
  const active = wasActive
    ? gapMeters > AUTO_CATCHUP_RELEASE_GAP_M
    : gapMeters > AUTO_CATCHUP_TRIGGER_GAP_M;

  if (!active) {
    return { active: false, gapMeters, targetSpeed: 0 };
  }

  const targetSpeed = Math.min(
    AUTO_CATCHUP_MAX_TARGET_SPEED,
    Math.max(
      AUTO_CATCHUP_MIN_TARGET_SPEED,
      lead.speed + AUTO_CATCHUP_SPEED_MARGIN
    )
  );
  return { active: true, gapMeters, targetSpeed };
}

/**
 * Checks whether a player has fallen more than 1000 m behind the pack leader.
 * When exceeded, teleports them to the 400 m mark behind the leader so the path
 * older than 1000 m can safely be destroyed.
 */
export function computeStragglerTeleport(
  localS: number,
  lead: { s: number } | null
): StragglerTeleportResult {
  if (!lead || !Number.isFinite(lead.s)) {
    return { shouldTeleport: false, targetS: localS, gapMeters: 0 };
  }
  const gapMeters = Math.max(0, lead.s - localS);
  if (gapMeters > STRAGGLER_TELEPORT_GAP_M) {
    return {
      shouldTeleport: true,
      targetS: Math.max(0, lead.s - STRAGGLER_TELEPORT_OFFSET_M),
      gapMeters,
    };
  }
  return { shouldTeleport: false, targetS: localS, gapMeters };
}

function createRemoteVisualState(): SkaterState {
  return {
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
}

interface RemoteSkaterEntry {
  id: string;
  name: string;
  color: string;
  animal: AnimalKind;
  avatar: SkaterAvatar;
  wake: WakeMesh;
  visualState: SkaterState;
  buffer: TimestampedNetState[];
  initializedWake: boolean;
  lastRenderS: number;
  lastRenderD: number;
  lastRenderSpeed: number;
  lastRenderLateralVel: number;
  lastRenderSteer: number;
  active: boolean;
}

export class RemoteSkaterManager {
  private readonly spline: RiverSpline;
  private readonly textures: ProceduralTextureSet;
  private readonly scene: THREE.Scene;

  private readonly entries = new Map<string, RemoteSkaterEntry>();
  private selfId: string | null = null;
  private readonly scratchSample: SplineSample = {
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

  constructor(
    spline: RiverSpline,
    textures: ProceduralTextureSet,
    scene: THREE.Scene
  ) {
    this.spline = spline;
    this.textures = textures;
    this.scene = scene;
  }

  syncRoster(selfId: string, players: readonly PlayerLobbyInfo[]): void {
    this.selfId = selfId;
    const validIds = new Set<string>();

    for (const p of players) {
      if (p.id === selfId) continue;
      validIds.add(p.id);

      const animal: AnimalKind = (p.animal as AnimalKind) ?? 'penguin';
      const existing = this.entries.get(p.id);
      if (!existing) {
        this.createEntry(p.id, p.name, p.color, animal);
      } else {
        if (existing.animal !== animal) {
          existing.animal = animal;
          existing.avatar.setAnimal(animal);
        }
        if (existing.name !== p.name || existing.color !== p.color) {
          existing.name = p.name;
          existing.color = p.color;
          existing.avatar.setAccentColor(p.color);
          existing.avatar.setNameplate(p.name, p.color);
        }
      }
    }

    // Remove disconnected players
    for (const [id, entry] of this.entries) {
      if (!validIds.has(id)) {
        entry.avatar.dispose(this.scene);
        entry.wake.dispose(this.scene);
        this.entries.delete(id);
      }
    }
  }

  private createEntry(
    id: string,
    name: string,
    color: string,
    animal: AnimalKind
  ): RemoteSkaterEntry {
    const avatar = new SkaterAvatar(
      this.textures.particleTexture,
      this.textures.scarfTexture,
      this.scene
    );
    avatar.setAnimal(animal);
    avatar.setAccentColor(color);
    avatar.setNameplate(name, color);
    avatar.root.visible = false;

    const wakeColorHex = new THREE.Color(color).lerp(new THREE.Color(0xe8f3ff), 0.72).getHex();
    const wake = new WakeMesh(this.spline, this.textures.wakeTexture, this.scene, {
      opacityScale: 0.52,
      baseColorHex: wakeColorHex,
    });
    wake.mesh.visible = false;

    const entry: RemoteSkaterEntry = {
      id,
      name,
      color,
      animal,
      avatar,
      wake,
      visualState: createRemoteVisualState(),
      buffer: [],
      initializedWake: false,
      lastRenderS: 0,
      lastRenderD: 0,
      lastRenderSpeed: V_BASE,
      lastRenderLateralVel: 0,
      lastRenderSteer: 0,
      active: false,
    };
    this.entries.set(id, entry);
    return entry;
  }

  ingestSnapshot(states: readonly SkaterNetState[], serverNowMs: number): void {
    for (const st of states) {
      if (st.id === this.selfId) continue;
      let entry = this.entries.get(st.id);
      if (!entry) {
        entry = this.createEntry(st.id, 'Skater', '#7dd3fc', 'penguin');
      }

      const buf = entry.buffer;
      if (buf.length > 0 && serverNowMs <= buf[buf.length - 1].serverMs) {
        buf[buf.length - 1] = { serverMs: serverNowMs, state: st };
      } else {
        buf.push({ serverMs: serverNowMs, state: st });
        if (buf.length > MAX_BUFFER_FRAMES) {
          buf.shift();
        }
      }
    }
  }

  update(dt: number, serverNowMs: number): void {
    const renderTimeMs = serverNowMs - INTERP_DELAY_MS;

    for (const entry of this.entries.values()) {
      const pose = interpolateHermiteState(entry.buffer, renderTimeMs);
      if (!pose) {
        entry.active = false;
        entry.avatar.root.visible = false;
        entry.wake.mesh.visible = false;
        continue;
      }

      entry.active = true;
      entry.avatar.root.visible = true;
      entry.wake.mesh.visible = true;

      const sample = this.spline.sample(
        pose.s,
        pose.isChorus ? 1 : 0,
        this.scratchSample
      );
      const st = entry.visualState;
      st.s = pose.s;
      st.d = pose.d;
      st.speed = pose.speed;
      st.lateralVel = pose.lateralVel;
      st.tucking = pose.posture === 'tuck';
      st.crossoverActive = pose.posture === 'crossover';

      const targetTuck = st.tucking ? 1 : 0;
      st.tuckBlend += (targetTuck - st.tuckBlend) * (1 - Math.exp(-dt * 14));
      st.bladeHalfSpan =
        getAnimalStanceHalfWidth(entry.avatar.getAnimal()) * (1 - st.tuckBlend);
      st.worldHeading =
        sample.heading + Math.atan2(st.lateralVel, Math.max(10, st.speed)) * 0.65;

      const targetLean = THREE.MathUtils.clamp(st.lateralVel * 0.045, -0.44, 0.44);
      st.leanAngleRad += (targetLean - st.leanAngleRad) * (1 - Math.exp(-dt * 10));
      st.carveIntensity = Math.min(1, Math.abs(st.lateralVel) / 10.0);
      st.glidePhase += (1.6 + st.speed * 0.06) * dt;

      // Sync combo visual state (scarf glow, colored smokey spray, shield fire aura, figure spins)
      st.activeCombo = pose.activeCombo;
      st.activeComboBand = pose.activeComboBand;
      st.comboLevel = pose.comboLevel;
      st.comboShieldTimer = pose.isShielded ? 1.5 : 0;
      st.comboShieldDuration = pose.isShielded ? 1.5 : 0;
      st.trickKind = pose.trickKind;
      st.trickBandIndex =
        pose.trickKind === 'same_color' ? pose.activeComboBand : -1;
      if (pose.trickKind !== 'none') {
        st.trickDuration = 1.0;
        st.trickTimer = Math.max(0.01, 1.0 - pose.trickProgress);
      } else {
        st.trickTimer = 0;
      }

      const levelIntensity =
        pose.comboLevel > 1
          ? (pose.comboLevel - 1) / (MAX_COMBO_LEVEL - 1)
          : 0;
      let trailBoost: TrailBoostVisual | undefined;
      if (pose.activeCombo === 'ultimate') {
        trailBoost = {
          mode: 'rainbow',
          colorHex: 0xffffff,
          stackIntensity: Math.min(1, 0.25 + levelIntensity * 0.75),
        };
      } else if (pose.activeCombo === 'same_color') {
        const hex = RAINBOW_BANDS[pose.activeComboBand]?.hex ?? 0x18a8ff;
        trailBoost = {
          mode: 'single',
          colorHex: hex,
          stackIntensity: Math.min(1, 0.25 + levelIntensity * 0.75),
        };
      }

      entry.avatar.update(dt, st, sample);

      if (!entry.initializedWake || Math.abs(pose.s - entry.lastRenderS) > 35) {
        entry.wake.reset(pose.s, pose.d, st.bladeHalfSpan);
        entry.initializedWake = true;
      } else {
        entry.wake.update(
          dt,
          pose.s,
          pose.d,
          st.carveIntensity,
          trailBoost,
          st.bladeHalfSpan,
          entry.avatar.getBladeWorldPositions()
        );
      }

      entry.lastRenderS = pose.s;
      entry.lastRenderD = pose.d;
      entry.lastRenderSpeed = pose.speed;
      entry.lastRenderLateralVel = pose.lateralVel;
      entry.lastRenderSteer = pose.steer;
    }
  }

  /**
   * Drives remote 3D skater avatars from the WebRTC binary `SkaterInterpolator`
   * (100 ms render delay, Hermite lateral carving, 150–250 ms stall extrapolation).
   */
  updateFromInterpolator(
    dt: number,
    nowHostMs: number,
    interpolator: SkaterInterpolator,
    slotToPeerId: ReadonlyMap<number, string>
  ): void {
    const activeIds = new Set<string>();

    for (const [slot, peerId] of slotToPeerId) {
      if (peerId === this.selfId) continue;
      const entry = this.entries.get(peerId);
      if (!entry) continue;

      const interp = interpolator.sampleSlot(slot, nowHostMs);
      if (!interp) {
        entry.active = false;
        entry.avatar.root.visible = false;
        entry.wake.mesh.visible = false;
        continue;
      }

      activeIds.add(peerId);
      entry.active = true;
      entry.avatar.root.visible = true;
      entry.wake.mesh.visible = true;

      const sample = this.spline.sample(interp.z, 0, this.scratchSample);
      const st = entry.visualState;
      st.s = interp.z;
      st.d = interp.x;
      st.speed = interp.speed;
      st.lateralVel = interp.vx;
      const onBoost = (interp.flags & StateFlags.ON_BOOST) !== 0;
      const carvingLeft = (interp.flags & StateFlags.CARVING_LEFT) !== 0;
      const carvingRight = (interp.flags & StateFlags.CARVING_RIGHT) !== 0;
      const steer = (carvingRight ? 1 : 0) - (carvingLeft ? 1 : 0);

      st.tucking = false;
      st.tuckBlend += (0 - st.tuckBlend) * (1 - Math.exp(-dt * 14));
      st.bladeHalfSpan = getAnimalStanceHalfWidth(entry.avatar.getAnimal());
      st.worldHeading =
        sample.heading + Math.atan2(st.lateralVel, Math.max(10, st.speed)) * 0.65;

      const targetLean = THREE.MathUtils.clamp(st.lateralVel * 0.045, -0.44, 0.44);
      st.leanAngleRad += (targetLean - st.leanAngleRad) * (1 - Math.exp(-dt * 10));
      st.carveIntensity = Math.min(1, Math.abs(st.lateralVel) / 10.0);
      st.glidePhase += (1.6 + st.speed * 0.06) * dt;
      const decodedCombo = decodeComboFlags(interp.flags);
      st.comboLevel = Math.min(MAX_COMBO_LEVEL, interp.combo);
      if (decodedCombo.activeCombo !== 'none') {
        st.activeCombo = decodedCombo.activeCombo;
        st.activeComboBand =
          decodedCombo.activeCombo === 'same_color' && decodedCombo.safeBandIndex >= 0
            ? decodedCombo.safeBandIndex
            : -1;
      } else if (interp.combo > 0) {
        st.activeCombo = 'same_color';
        st.activeComboBand = slot % RAINBOW_BANDS.length;
      } else {
        st.activeCombo = 'none';
        st.activeComboBand = -1;
      }

      let trailBoost: TrailBoostVisual | undefined;
      if (st.activeCombo === 'ultimate') {
        trailBoost = {
          mode: 'rainbow',
          colorHex: 0xffffff,
          stackIntensity: Math.min(1, 0.45 + (st.comboLevel / MAX_COMBO_LEVEL) * 0.55),
        };
      } else if (st.activeCombo === 'same_color') {
        const hex = RAINBOW_BANDS[st.activeComboBand]?.hex ?? 0x38bdf8;
        trailBoost = {
          mode: 'single',
          colorHex: hex,
          stackIntensity: Math.min(1, 0.35 + (st.comboLevel / MAX_COMBO_LEVEL) * 0.65),
        };
      } else if (onBoost) {
        const hex = RAINBOW_BANDS[slot % RAINBOW_BANDS.length]?.hex ?? 0x38bdf8;
        trailBoost = {
          mode: 'single',
          colorHex: hex,
          stackIntensity: 0.35,
        };
      }

      entry.avatar.update(dt, st, sample);

      if (!entry.initializedWake || Math.abs(interp.z - entry.lastRenderS) > 35) {
        entry.wake.reset(interp.z, interp.x, st.bladeHalfSpan);
        entry.initializedWake = true;
      } else {
        entry.wake.update(
          dt,
          interp.z,
          interp.x,
          st.carveIntensity,
          trailBoost,
          st.bladeHalfSpan,
          entry.avatar.getBladeWorldPositions()
        );
      }

      entry.lastRenderS = interp.z;
      entry.lastRenderD = interp.x;
      entry.lastRenderSpeed = interp.speed;
      entry.lastRenderLateralVel = interp.vx;
      entry.lastRenderSteer = steer;
    }

    for (const [id, entry] of this.entries) {
      if (!activeIds.has(id)) {
        entry.active = false;
        entry.avatar.root.visible = false;
        entry.wake.mesh.visible = false;
      }
    }
  }

  getColliders(): RemoteCollider[] {
    const out: RemoteCollider[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.active) continue;
      out.push({
        id: entry.id,
        s: entry.lastRenderS,
        d: entry.lastRenderD,
        speed: entry.lastRenderSpeed,
        lateralVel: entry.lastRenderLateralVel,
        steer: entry.lastRenderSteer,
      });
    }
    return out;
  }

  getPackLeadS(): number | null {
    return this.getPackLeadState()?.s ?? null;
  }

  getPackLeadState(): { s: number; speed: number } | null {
    let best: { s: number; speed: number } | null = null;
    for (const entry of this.entries.values()) {
      const state = entry.active
        ? { s: entry.lastRenderS, speed: entry.lastRenderSpeed }
        : entry.buffer.length > 0
          ? {
              s: entry.buffer[entry.buffer.length - 1].state.s,
              speed: entry.buffer[entry.buffer.length - 1].state.speed,
            }
          : null;
      if (state !== null && (best === null || state.s > best.s)) {
        best = state;
      }
    }
    return best;
  }

  checkDrafting(localS: number, localD: number): WakeDraftResult {
    const activeRemotes: Array<{ id: string; s: number; d: number }> = [];
    for (const entry of this.entries.values()) {
      if (!entry.active) continue;
      activeRemotes.push({
        id: entry.id,
        s: entry.lastRenderS,
        d: entry.lastRenderD,
      });
    }
    return checkWakeDrafting(localS, localD, activeRemotes);
  }

  getPackCatchUpInfo(localS: number): PackCatchUpInfo {
    const remoteS: number[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.active) continue;
      remoteS.push(entry.lastRenderS);
    }
    return computePackCatchUp(localS, remoteS);
  }

  getPackMedianS(): number | null {
    const sValues: number[] = [];
    for (const entry of this.entries.values()) {
      if (entry.active) {
        sValues.push(entry.lastRenderS);
      } else if (entry.buffer.length > 0) {
        sValues.push(entry.buffer[entry.buffer.length - 1].state.s);
      }
    }
    return computeMedianS(sValues);
  }

  getActiveCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.active) count++;
    }
    return count;
  }

  getSkaterRaceStates(): Map<string, SkaterRaceSnapshot> {
    const out = new Map<string, SkaterRaceSnapshot>();
    for (const entry of this.entries.values()) {
      if (entry.active) {
        out.set(entry.id, {
          s: entry.lastRenderS,
          activeCombo: entry.visualState.activeCombo,
          activeComboBand: entry.visualState.activeComboBand,
        });
      } else if (entry.buffer.length > 0) {
        const last = entry.buffer[entry.buffer.length - 1].state;
        out.set(entry.id, {
          s: last.s,
          activeCombo: last.activeCombo ?? 'none',
          activeComboBand: last.activeComboBand ?? -1,
        });
      }
    }
    return out;
  }

  resetStreams(): void {
    for (const entry of this.entries.values()) {
      entry.buffer.length = 0;
      entry.initializedWake = false;
      entry.active = false;
      entry.avatar.root.visible = false;
      entry.wake.mesh.visible = false;
    }
  }

  clearAll(): void {
    for (const entry of this.entries.values()) {
      entry.avatar.dispose(this.scene);
      entry.wake.dispose(this.scene);
    }
    this.entries.clear();
  }
}
