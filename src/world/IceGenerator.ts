import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { AudioFeatures } from '../audio/AudioAnalyzer';
import { RAINBOW_BANDS } from '../audio/BandPalette';
import {
  AnimalRigInstance,
  instantiateAnimalRig,
  SkinnedAnimalTemplate,
} from '../game/AnimalRig';
import {
  REGULAR_STANCE_HALF_WIDTH,
  SKATER_BANK_MARGIN,
  TUCK_TRAIL_HALF_WIDTH,
} from '../game/SkaterController';
import { updateSquirrelThrowPose } from '../game/SquirrelAnimator';
import {
  HoldRibbonPoint,
  SharedHoldRibbonExtend,
  SharedHoldRibbonSpawn,
  SharedOrbSpawn,
} from '../net/protocol';
import { preloadRiggedAnimalTemplate } from './ModelLibrary';
import { ProceduralTextureSet } from './ProceduralTextures';
import { RiverSpline, SplineSample } from './RiverSpline';
import { FrontTreeAnchor, createChristmasTreeStarGeometry } from './RiverTrack';

export interface OrbCollectionEvent {
  id: number;
  bandIndex: number;
  s: number;
  d: number;
  /** Non-negative ribbon ID if collecting this orb ignited a sustained hold ribbon */
  activatedRibbonId?: number;
}

export interface ActiveRibbonRideState {
  active: boolean;
  bandIndex: number;
  ribbonId: number;
  strength: number;
}

export interface HoldRibbonInfo {
  id: number;
  headOrbId: number;
  bandIndex: number;
  state: 'inactive' | 'active' | 'extinguished';
  visible: boolean;
  startS: number;
  endS: number;
  sealed: boolean;
  pointCount: number;
}

export interface MultiplayerComboTarget {
  id: string;
  activeCombo: 'same_color' | 'ultimate';
  /** Band index that continues the combo (0..6, or -1 if unknown). */
  safeBandIndex: number;
  s: number;
  d: number;
  speed: number;
  lateralVel: number;
  /** True when this skater is currently the #1 front runner in the race. */
  isFrontRunner: boolean;
}

export interface IceUpdateOptions {
  /** Set false for multiplayer guests so orbs come strictly from the host. Default: true. */
  generateOrbs?: boolean;
  /** Forward anchor distance for spawning ahead of the pack lead in multiplayer. Default: skaterS. */
  spawnAnchorS?: number;
  /** Forward speed (m/s) of the pack lead used to scale spawn lookahead. Default: skaterSpeed. */
  spawnAnchorSpeed?: number;
  /** Extra lookahead distance (m) to compensate for network round-trip latency when lead is remote. Default: 0. */
  spawnLeadExtraDist?: number;
  /** Active combo players in multiplayer so the host throws combo-disrupting orbs at them (especially the front runner). */
  multiplayerComboTargets?: readonly MultiplayerComboTarget[];
  /** Destroy any orbs, snowballs, and critters older than this track distance `s` (e.g. leaderS - 1000 m). */
  pruneBeforeS?: number;
  /** Invoked on host whenever a new wave of orbs is generated so it can broadcast to guests. */
  onSpawnOrbs?: (orbs: SharedOrbSpawn[]) => void;
  /** Invoked on host whenever a new sustained hold ribbon starts. */
  onSpawnRibbon?: (ribbon: SharedHoldRibbonSpawn) => void;
  /** Invoked on host when an existing hold ribbon extends or seals. */
  onExtendRibbon?: (update: SharedHoldRibbonExtend) => void;
}

export interface ComboTargetingContext {
  activeCombo: 'none' | 'same_color' | 'ultimate';
  /** Band index that continues the combo (activeComboBand for same_color, or collectedOrbs[0] for ultimate) */
  safeBandIndex: number;
  skaterD: number;
  skaterLateralVel: number;
}

export type TreeAnchorLookup = (
  targetS: number,
  side: -1 | 1,
  chorusFactor: number
) => FrontTreeAnchor;

interface TreeCritter {
  orbId: number;
  s: number;
  age: number;
  popOutDist: number;
  root: THREE.Group;
  body: THREE.Object3D;
  leftArm: THREE.Object3D | null;
  rightArm: THREE.Object3D | null;
  leftEar: THREE.Object3D | null;
  rightEar: THREE.Object3D | null;
  rig: AnimalRigInstance | null;
  heldSnowball: THREE.Mesh | null;
  isGlb: boolean;
  // Pending snowball launch once critter pops out of the tree branches
  thrown: boolean;
  bandIndex: number;
  launchWorldX: number;
  launchWorldY: number;
  launchWorldZ: number;
  targetS: number;
  targetD: number;
  chorusFactor: number;
}

interface SnowballProjectile {
  orbId: number;
  bandIndex: number;
  startX: number;
  startY: number;
  startZ: number;
  targetS: number;
  targetD: number;
  elapsed: number;
  duration: number;
  mesh: THREE.Mesh;
  ringMesh: THREE.Mesh;
}

interface RiverOrb {
  id: number;
  bandIndex: number;
  s: number;
  d: number;
  age: number;
  collected: boolean;
  isStar: boolean;
  flameAccum: number;
  group: THREE.Group;
  orbMesh: THREE.Mesh;
  haloMesh: THREE.Mesh;
}

interface HoldRibbon {
  id: number;
  headOrbId: number;
  bandIndex: number;
  chorusFactor: number;
  points: HoldRibbonPoint[];
  sealed: boolean;
  state: 'inactive' | 'active' | 'extinguished';
  activeBlend: number;
  activationFlash: number;
  revealDist: number;
  vanishing: boolean;
  vanishBlend: number;
  offRailTimer: number;
  age: number;
  lastBroadcastPointCount: number;
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
  material: THREE.ShaderMaterial;
  mesh: THREE.Mesh;
  dirty: boolean;
}

interface FlameParticle {
  active: boolean;
  bandIndex: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  baseR: number;
  baseG: number;
  baseB: number;
  isBurst: boolean;
}

export const CRITTER_POP_SEC = 0.14;
export const SNOWBALL_FLIGHT_SEC = 0.42;
const MIN_SPAWN_INTERVAL_SEC = 0.14;
const MAX_CONCURRENT_PER_BEAT = 4;
const MAX_CONCURRENT_CHORUS = 5;
export const MAX_ACTIVE_ORBS = 48;
/** Global memory safety ceiling across wide multiplayer pack spreads (m). */
export const MAX_TOTAL_ORBS = 240;
/** Minimum center-to-center lateral spacing between concurrent orbs on the same beat (m) */
export const MIN_ORB_LATERAL_GAP = 2.65;
/** Exact radius of both the orb ground hitbox circle and orb collision check (m) */
export const ORB_HITBOX_RADIUS = 0.65;
export const ORB_PICKUP_RADIUS = ORB_HITBOX_RADIUS;
/** Lateral inset from `riverHalfWidth` for orb spawns — matches skater's wall-riding limit so wall-hugging cannot dodge orbs. */
export const ORB_WALL_MARGIN = SKATER_BANK_MARGIN;
const MAX_FLAME_PARTICLES = 760;

export const MAX_HOLD_RIBBONS = 28;
export const MAX_RIBBON_POINTS = 56;
const RIBBON_SUBDIV = 3;
const MAX_RIBBON_RENDER_SAMPLES = 1 + (MAX_RIBBON_POINTS - 1) * RIBBON_SUBDIV;
export const RIBBON_STEP_S = 2.0;
export const MAX_RIBBON_LENGTH_M = 90.0;
export const RIBBON_RESEED_COOLDOWN_SEC = 0.35;
export const RIBBON_MAX_HALF_WIDTH = 1.28;
export const RIBBON_RIDE_HALF_WIDTH = 1.1;
export const RIBBON_STRICT_HOLD_GRACE_SEC = 0.16;
const RIBBON_REVEAL_SPEED = 145.0;
const RIBBON_Y_ACTIVE = 0.055;

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

export function sampleRibbonDAtS(
  points: readonly HoldRibbonPoint[],
  s: number
): number | null {
  const n = points.length;
  if (n === 0) return null;
  if (n === 1 || s <= points[0].s) return points[0].d;
  if (s >= points[n - 1].s) return points[n - 1].d;
  for (let i = 1; i < n; i++) {
    const p1 = points[i];
    if (s <= p1.s) {
      const p0 = points[i - 1];
      const span = p1.s - p0.s;
      const t = span > 1e-5 ? (s - p0.s) / span : 0;
      return p0.d + (p1.d - p0.d) * t;
    }
  }
  return points[n - 1].d;
}

/**
 * Computes squared distance from point (px, pz) to segment (ax, az)-(bx, bz).
 */
export function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const abLenSq = abx * abx + abz * abz;
  if (abLenSq < 1e-8) {
    const dx = px - ax;
    const dz = pz - az;
    return dx * dx + dz * dz;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (pz - az) * abz) / abLenSq));
  const cx = ax + abx * t;
  const cz = az + abz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

/**
 * Exact 2D swept intersection test between the skater's trail footprint
 * (from (s0, d0) with half-width w0 to (s1, d1) with half-width w1)
 * and an orb hitbox circle centered at (orbS, orbD) with radius `orbRadius`.
 *
 * - Regular stance: two parallel trails at ±bladeHalfSpan + all space between them.
 * - Tucked stance: single centered inline trail (width TUCK_TRAIL_HALF_WIDTH).
 */
export function doesTrailBandHitOrb(
  orbS: number,
  orbD: number,
  orbRadius: number,
  s0: number,
  d0: number,
  w0: number,
  s1: number,
  d1: number,
  w1: number
): boolean {
  const rSq = orbRadius * orbRadius;

  // 1. Orb center lies directly inside the swept corridor between left & right trails
  const minS = Math.min(s0, s1);
  const maxS = Math.max(s0, s1);
  if (orbS >= minS && orbS <= maxS) {
    const ds = s1 - s0;
    const t = Math.abs(ds) > 1e-8 ? (orbS - s0) / ds : 0;
    const dAtS = d0 + (d1 - d0) * t;
    const wAtS = w0 + (w1 - w0) * t;
    if (Math.abs(orbD - dAtS) <= wAtS) {
      return true;
    }
  }

  // 2. Left trail edge intersects the orb hitbox circle
  if (pointToSegmentDistSq(orbS, orbD, s0, d0 - w0, s1, d1 - w1) <= rSq) {
    return true;
  }

  // 3. Right trail edge intersects the orb hitbox circle
  if (pointToSegmentDistSq(orbS, orbD, s0, d0 + w0, s1, d1 + w1) <= rSq) {
    return true;
  }

  // 4. Start or end cross-section cap intersects the orb hitbox circle
  if (
    pointToSegmentDistSq(orbS, orbD, s0, d0 - w0, s0, d0 + w0) <= rSq ||
    pointToSegmentDistSq(orbS, orbD, s1, d1 - w1, s1, d1 + w1) <= rSq
  ) {
    return true;
  }

  return false;
}

/**
 * Resolves desired lateral positions for concurrent notes on the same beat so
 * every orb stays within [-usableHalf, +usableHalf] with at least `minGap` spacing,
 * ensuring concurrent chord orbs never overlap and always leave room to weave/tuck.
 */
export function spreadConcurrentLanes(
  desiredDs: number[],
  usableHalf: number,
  minGap = MIN_ORB_LATERAL_GAP
): number[] {
  const n = desiredDs.length;
  if (n === 0) return [];
  if (n === 1) {
    return [THREE.MathUtils.clamp(desiredDs[0], -usableHalf, usableHalf)];
  }

  const maxSpan = usableHalf * 2;
  const effectiveGap = Math.min(minGap, maxSpan / Math.max(1, n - 1));

  const items = desiredDs.map((d, idx) => ({
    idx,
    d: THREE.MathUtils.clamp(d, -usableHalf, usableHalf),
  }));
  items.sort((a, b) => a.d - b.d);

  for (let pass = 0; pass < 4; pass++) {
    // Forward separation pass (left -> right)
    for (let i = 1; i < n; i++) {
      if (items[i].d - items[i - 1].d < effectiveGap) {
        items[i].d = items[i - 1].d + effectiveGap;
      }
    }
    // Clamp rightmost edge back inside river
    if (items[n - 1].d > usableHalf) {
      const overflow = items[n - 1].d - usableHalf;
      items[n - 1].d = usableHalf;
      for (let i = n - 2; i >= 0; i--) {
        if (items[i + 1].d - items[i].d < effectiveGap) {
          items[i].d = items[i + 1].d - effectiveGap;
        } else {
          items[i].d = Math.max(-usableHalf, items[i].d - overflow * 0.5);
        }
      }
    }
    // Clamp leftmost edge back inside river
    if (items[0].d < -usableHalf) {
      items[0].d = -usableHalf;
      for (let i = 1; i < n; i++) {
        if (items[i].d - items[i - 1].d < effectiveGap) {
          items[i].d = items[i - 1].d + effectiveGap;
        }
      }
    }
  }

  const out = new Array<number>(n);
  for (const item of items) {
    out[item.idx] = THREE.MathUtils.clamp(item.d, -usableHalf, usableHalf);
  }
  return out;
}

function createOrnamentHangerGeometry(): THREE.BufferGeometry {
  const cap = new THREE.CylinderGeometry(0.145, 0.205, 0.14, 12);
  cap.translate(0, 0.625, 0);

  const rim = new THREE.TorusGeometry(0.195, 0.024, 6, 12);
  rim.rotateX(Math.PI / 2);
  rim.translate(0, 0.58, 0);

  const loop = new THREE.TorusGeometry(0.115, 0.026, 8, 18);
  loop.translate(0, 0.785, 0);

  const merged = mergeGeometries([cap, rim, loop], false);
  cap.dispose();
  rim.dispose();
  loop.dispose();
  return merged ?? new THREE.CylinderGeometry(0.145, 0.205, 0.14, 12);
}

export class IceGenerator {
  readonly group = new THREE.Group();

  private readonly spline: RiverSpline;
  private readonly textures: ProceduralTextureSet;

  private readonly critters: TreeCritter[] = [];
  private readonly snowballs: SnowballProjectile[] = [];
  private readonly orbs: RiverOrb[] = [];
  private readonly holdRibbons: HoldRibbon[] = [];
  private readonly growingRibbonByBand: Array<HoldRibbon | null> = new Array(7).fill(null);
  private readonly bandRibbonCooldown = new Float32Array(7);
  private readonly bandVisibility = new Float32Array(7).fill(1);
  private readonly removedOrbIds = new Set<number>();
  private readonly trailHeadOrbIds = new Set<number>();

  private nextId = 1;
  private nextRibbonId = 1;
  private activeRibbonId = -1;
  private recentlyExitedRibbonEndS = Number.NEGATIVE_INFINITY;
  private recentlyExitedRibbonBand = -1;
  private ribbonSparkAccum = 0;
  private spawnCooldown = 0;
  private lastSpawnS = 0;
  private waveCounter = 0;

  // Shared orb & snowball geometries — orb & ground ring sized 1:1 to ORB_HITBOX_RADIUS
  private readonly snowballGeo = new THREE.IcosahedronGeometry(0.26, 1);
  private readonly orbOuterGeo = new THREE.SphereGeometry(0.61, 22, 16);
  private readonly orbCoreGeo = new THREE.OctahedronGeometry(0.29, 0);
  private readonly orbStarGeo = createChristmasTreeStarGeometry();
  private readonly ornamentHangerGeo = createOrnamentHangerGeometry();
  private readonly ornamentHangerMats: THREE.MeshStandardMaterial[] = [];
  private readonly haloGeo = new THREE.RingGeometry(
    ORB_HITBOX_RADIUS - 0.085,
    ORB_HITBOX_RADIUS,
    32
  );
  private readonly haloFillGeo = new THREE.PlaneGeometry(
    ORB_HITBOX_RADIUS * 2.4,
    ORB_HITBOX_RADIUS * 2.4
  );
  private readonly landingRingGeo = new THREE.RingGeometry(
    ORB_HITBOX_RADIUS - 0.085,
    ORB_HITBOX_RADIUS,
    32
  );

  // Shared snow critter geometries & materials (crisp snow-white fur, cozy band scarf)
  private readonly critterBodyGeo = new THREE.SphereGeometry(0.42, 10, 8);
  private readonly critterHeadGeo = new THREE.SphereGeometry(0.32, 10, 8);
  private readonly critterEarGeo = new THREE.ConeGeometry(0.095, 0.38, 6);
  private readonly critterArmGeo = new THREE.BoxGeometry(0.13, 0.38, 0.13);
  private readonly critterEyeGeo = new THREE.SphereGeometry(0.048, 6, 6);
  private readonly critterCheekGeo = new THREE.SphereGeometry(0.055, 6, 6);
  private readonly critterScarfGeo = new THREE.TorusGeometry(0.26, 0.065, 6, 12);
  private squirrelTemplate: SkinnedAnimalTemplate | null = null;

  private readonly critterFurMat = new THREE.MeshStandardMaterial({
    color: 0xf4f9ff,
    roughness: 0.78,
    flatShading: true,
  });
  private readonly critterInnerEarMat = new THREE.MeshStandardMaterial({
    color: 0xdbeafe,
    roughness: 0.82,
    flatShading: true,
  });
  private readonly critterEyeMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.2,
  });
  private readonly critterCheekMat = new THREE.MeshStandardMaterial({
    color: 0xfda4af,
    roughness: 0.65,
  });

  private readonly orbOuterMats: THREE.ShaderMaterial[] = [];
  private readonly orbStarMats: THREE.ShaderMaterial[] = [];
  private readonly orbCoreMats: THREE.MeshBasicMaterial[] = [];
  private readonly haloMats: THREE.MeshBasicMaterial[] = [];
  private readonly haloFillMats: THREE.MeshBasicMaterial[] = [];
  private readonly snowballMats: THREE.MeshStandardMaterial[] = [];
  private readonly scarfMats: THREE.MeshStandardMaterial[] = [];
  private readonly bandThreeColors: THREE.Color[] = [];

  // Unified fire-like flame & burst particle pool
  private readonly flameGeo: THREE.BufferGeometry;
  private readonly flamePositions: Float32Array;
  private readonly flameColors: Float32Array;
  private readonly flamePool: FlameParticle[] = [];
  private flameCursor = 0;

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
  private readonly scratchVec = new THREE.Vector3();

  constructor(spline: RiverSpline, textures: ProceduralTextureSet, scene: THREE.Scene) {
    this.spline = spline;
    this.textures = textures;

    this.haloGeo.rotateX(-Math.PI / 2);
    this.haloFillGeo.rotateX(-Math.PI / 2);
    this.landingRingGeo.rotateX(-Math.PI / 2);
    this.critterScarfGeo.rotateX(Math.PI / 2);
    this.critterArmGeo.translate(0, -0.15, 0);
    this.orbStarGeo.scale(1.15, 1.15, 1.15);

    for (const band of RAINBOW_BANDS) {
      this.bandThreeColors.push(new THREE.Color(band.hex));

      // Luminous Fresnel glass-energy sphere shell matching the Stitch beat orbs
      this.orbOuterMats.push(
        new THREE.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          uniforms: {
            uColor: { value: new THREE.Color(band.hex) },
            uCoreColor: { value: new THREE.Color(band.coreHex) },
            uVis: { value: 1 },
          },
          vertexShader: `
            varying vec3 vNormalView;
            varying vec3 vViewPos;
            void main() {
              vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
              vViewPos = -mvPosition.xyz;
              vNormalView = normalize(normalMatrix * normal);
              gl_Position = projectionMatrix * mvPosition;
            }
          `,
          fragmentShader: `
            uniform vec3 uColor;
            uniform vec3 uCoreColor;
            uniform float uVis;
            varying vec3 vNormalView;
            varying vec3 vViewPos;
            void main() {
              vec3 n = normalize(vNormalView);
              vec3 v = normalize(vViewPos);
              float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
              float fresnel = pow(1.0 - ndotv, 1.85);
              float coreSheen = pow(ndotv, 2.2) * 0.25;
              vec3 col = (mix(uColor * 1.15, uCoreColor * 1.9, pow(fresnel, 1.5)) + uColor * coreSheen) * mix(0.22, 1.0, uVis);
              float alpha = clamp(0.28 + fresnel * 0.85, 0.0, 1.0) * mix(0.22, 1.0, uVis);
              gl_FragColor = vec4(col, alpha);
            }
          `,
        })
      );
      this.orbStarMats.push(
        new THREE.ShaderMaterial({
          transparent: true,
          depthWrite: true,
          uniforms: {
            uTime: { value: 0 },
            uColor: { value: new THREE.Color(band.hex) },
            uCoreColor: { value: new THREE.Color(band.coreHex) },
            uVis: { value: 1 },
          },
          vertexShader: /* glsl */ `
            attribute float aRadial;
            varying float vRadial;
            varying vec3 vNormalView;
            varying vec3 vViewPos;
            void main() {
              vRadial = aRadial;
              vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
              vViewPos = -mvPosition.xyz;
              vNormalView = normalize(normalMatrix * normal);
              gl_Position = projectionMatrix * mvPosition;
            }
          `,
          fragmentShader: /* glsl */ `
            uniform float uTime;
            uniform vec3 uColor;
            uniform vec3 uCoreColor;
            uniform float uVis;
            varying float vRadial;
            varying vec3 vNormalView;
            varying vec3 vViewPos;
            void main() {
              vec3 n = normalize(vNormalView);
              vec3 v = normalize(vViewPos);
              float facet = 0.7 + 0.3 * abs(dot(n, v));
              float rim = pow(1.0 - clamp(abs(dot(n, v)), 0.0, 1.0), 2.0);
              float twinkle = 0.9 + 0.14 * sin(uTime * 5.2);
              vec3 heart = uCoreColor * 1.65;
              vec3 tips = uColor * 1.45;
              vec3 col = (mix(heart, tips, smoothstep(0.08, 1.0, vRadial)) * facet * twinkle + uCoreColor * rim * 0.45) * mix(0.24, 1.0, uVis);
              float alpha = mix(0.26, 1.0, uVis);
              gl_FragColor = vec4(col, alpha);
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
          `,
        })
      );
      this.orbCoreMats.push(
        new THREE.MeshBasicMaterial({
          color: band.coreHex,
          transparent: true,
          opacity: 1,
        })
      );
      this.ornamentHangerMats.push(
        new THREE.MeshStandardMaterial({
          color: 0xf6cf65,
          emissive: 0x7c5310,
          emissiveIntensity: 0.42,
          roughness: 0.28,
          metalness: 0.58,
          flatShading: true,
          transparent: true,
          opacity: 1,
        })
      );
      this.haloMats.push(
        new THREE.MeshBasicMaterial({
          color: band.hex,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      this.haloFillMats.push(
        new THREE.MeshBasicMaterial({
          map: this.textures.particleTexture,
          color: band.hex,
          transparent: true,
          opacity: 0.62,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      this.snowballMats.push(
        new THREE.MeshStandardMaterial({
          color: 0xf4f9ff,
          emissive: band.hex,
          emissiveIntensity: 0.65,
          roughness: 0.5,
          flatShading: true,
        })
      );
      this.scarfMats.push(
        new THREE.MeshStandardMaterial({
          color: band.hex,
          emissive: band.hex,
          emissiveIntensity: 0.35,
          roughness: 0.55,
        })
      );
    }

    // Fire-like flame & burst particle pool
    this.flamePositions = new Float32Array(MAX_FLAME_PARTICLES * 3);
    this.flameColors = new Float32Array(MAX_FLAME_PARTICLES * 3);
    for (let i = 0; i < MAX_FLAME_PARTICLES; i++) {
      this.flamePool.push({
        active: false,
        bandIndex: -1,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxAge: 0.5,
        baseR: 1,
        baseG: 1,
        baseB: 1,
        isBurst: false,
      });
      this.flamePositions[i * 3 + 1] = -999;
    }

    this.flameGeo = new THREE.BufferGeometry();
    this.flameGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.flamePositions, 3)
    );
    this.flameGeo.setAttribute(
      'color',
      new THREE.BufferAttribute(this.flameColors, 3)
    );

    const flameMat = new THREE.PointsMaterial({
      map: this.textures.particleTexture,
      vertexColors: true,
      size: 0.82,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const flamePoints = new THREE.Points(this.flameGeo, flameMat);
    flamePoints.frustumCulled = false;
    this.group.add(flamePoints);

    scene.add(this.group);

    // Preload auto-skinned squirrel GLB template for articulated snowball throws
    void preloadRiggedAnimalTemplate('squirrel').then((tpl) => {
      if (tpl) {
        this.squirrelTemplate = tpl;
      }
    });
  }

  reset(): void {
    for (const c of this.critters) {
      this.group.remove(c.root);
      c.rig?.dispose();
    }
    this.critters.length = 0;

    for (const sb of this.snowballs) {
      this.group.remove(sb.mesh);
      this.group.remove(sb.ringMesh);
    }
    this.snowballs.length = 0;

    for (const orb of this.orbs) {
      this.group.remove(orb.group);
    }
    this.orbs.length = 0;

    for (const ribbon of this.holdRibbons) {
      this.disposeRibbon(ribbon);
    }
    this.holdRibbons.length = 0;
    this.growingRibbonByBand.fill(null);
    this.bandRibbonCooldown.fill(0);
    this.bandVisibility.fill(1);
    this.activeRibbonId = -1;
    this.recentlyExitedRibbonEndS = Number.NEGATIVE_INFINITY;
    this.recentlyExitedRibbonBand = -1;
    this.ribbonSparkAccum = 0;

    for (let i = 0; i < MAX_FLAME_PARTICLES; i++) {
      this.flamePool[i].active = false;
      this.flamePositions[i * 3 + 1] = -999;
    }
    this.flameGeo.attributes.position.needsUpdate = true;

    this.spawnCooldown = 0;
    this.lastSpawnS = 0;
    this.waveCounter = 0;
    this.nextId = 1;
    this.nextRibbonId = 1;
    this.removedOrbIds.clear();
    this.trailHeadOrbIds.clear();
  }

  getActiveOrbCount(): number {
    return this.orbs.length;
  }

  isOrbStar(orbId: number): boolean {
    const landed = this.orbs.find((o) => o.id === orbId);
    if (landed) return landed.isStar;
    return this.trailHeadOrbIds.has(orbId);
  }

  /** Returns normalized brightness [0..1] of orbs in `bandIndex` (0 when dimmed during another color's active stream). */
  getBandOrbVisibility(bandIndex: number): number {
    return this.bandVisibility[bandIndex] ?? 1;
  }

  /** Returns count of currently active flame/burst particles for a given band index. */
  getActiveParticleCountForBand(bandIndex: number): number {
    let count = 0;
    for (let i = 0; i < MAX_FLAME_PARTICLES; i++) {
      if (this.flamePool[i].active && this.flamePool[i].bandIndex === bandIndex) {
        count++;
      }
    }
    return count;
  }

  private getActiveStreamBand(): number {
    if (this.activeRibbonId === -1) return -1;
    const r = this.holdRibbons.find((h) => h.id === this.activeRibbonId);
    return r && r.state === 'active' ? r.bandIndex : -1;
  }

  getHoldRibbonsInfo(): HoldRibbonInfo[] {
    return this.holdRibbons.map((r) => ({
      id: r.id,
      headOrbId: r.headOrbId,
      bandIndex: r.bandIndex,
      state: r.state,
      visible: r.mesh.visible,
      startS: r.points[0]?.s ?? 0,
      endS: r.points[r.points.length - 1]?.s ?? 0,
      sealed: r.sealed,
      pointCount: r.points.length,
    }));
  }

  getActiveRibbonRideState(): ActiveRibbonRideState {
    if (this.activeRibbonId === -1) {
      return { active: false, bandIndex: -1, ribbonId: -1, strength: 0 };
    }
    const r = this.holdRibbons.find((h) => h.id === this.activeRibbonId);
    if (!r || r.state !== 'active') {
      return { active: false, bandIndex: -1, ribbonId: -1, strength: 0 };
    }
    return {
      active: true,
      bandIndex: r.bandIndex,
      ribbonId: r.id,
      strength: Math.max(0.5, r.activeBlend),
    };
  }

  /**
   * Spawns a host-authoritative hold ribbon received over the network on multiplayer guests.
   */
  spawnNetworkRibbon(data: SharedHoldRibbonSpawn, skaterS = 0): void {
    if (data.id >= this.nextRibbonId) {
      this.nextRibbonId = data.id + 1;
    }
    const lastS = data.points[data.points.length - 1]?.s ?? 0;
    if (lastS < skaterS - 25) return;
    const existing = this.holdRibbons.find((r) => r.id === data.id);
    if (existing) {
      this.mergeRibbonPoints(existing, data.points, data.sealed);
      return;
    }
    const ribbon = this.createHoldRibbon(
      data.id,
      data.headOrbId,
      data.bandIndex,
      data.chorusFactor,
      data.points,
      data.sealed
    );
    this.holdRibbons.push(ribbon);
    this.enforceRibbonCap();
  }

  /**
   * Extends or seals a host-authoritative hold ribbon on multiplayer guests.
   */
  extendNetworkRibbon(update: SharedHoldRibbonExtend): void {
    const existing = this.holdRibbons.find((r) => r.id === update.id);
    if (!existing) return;
    this.mergeRibbonPoints(existing, update.points, update.sealed);
  }

  /**
   * Spawns host-authoritative shared orbs received over the network on multiplayer guests.
   */
  spawnNetworkOrbs(
    orbs: readonly SharedOrbSpawn[],
    skaterS: number,
    getTreeAnchor?: TreeAnchorLookup,
    skaterSpeed = 14
  ): void {
    const throwFlightDist =
      Math.max(0, skaterSpeed) * (CRITTER_POP_SEC + SNOWBALL_FLIGHT_SEC);
    const directPlaceLead = Math.max(16, throwFlightDist + 8);

    for (const orb of orbs) {
      if (orb.id >= this.nextId) {
        this.nextId = orb.id + 1;
      }
      if (this.removedOrbIds.has(orb.id)) continue;
      if (
        this.orbs.some((o) => o.id === orb.id) ||
        this.snowballs.some((sb) => sb.orbId === orb.id) ||
        this.critters.some((c) => c.orbId === orb.id)
      ) {
        continue;
      }
      if (orb.s < skaterS - 20) continue;

      const sample = this.spline.sample(
        orb.s,
        orb.chorusFactor,
        this.scratchSample
      );
      if (orb.s < skaterS + directPlaceLead) {
        // Already close or fast skater would pass before snowball lands: place directly on the ice
        this.spawnOrb(orb.id, orb.bandIndex, orb.s, orb.d, orb.chorusFactor);
      } else {
        this.spawnTreeCritterThrow(
          orb.id,
          orb.bandIndex,
          orb.s,
          orb.d,
          sample.halfWidth,
          orb.chorusFactor,
          getTreeAnchor,
          orb.treeSOffset
        );
      }
      if (orb.s > this.lastSpawnS) {
        this.lastSpawnS = orb.s;
      }
      this.waveCounter++;
    }
  }

  /**
   * Immediately removes a shared orb collected by another player (or cancels its in-flight throw).
   */
  removeOrbById(orbId: number, withBurst = true): boolean {
    this.removedOrbIds.add(orbId);
    while (this.removedOrbIds.size > 512) {
      const oldest = this.removedOrbIds.values().next().value;
      if (oldest === undefined) break;
      this.removedOrbIds.delete(oldest);
    }

    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const orb = this.orbs[i];
      if (orb.id === orbId) {
        orb.collected = true;
        if (withBurst) {
          this.spawnBurst(
            orb.group.position.x,
            orb.group.position.y + 0.78,
            orb.group.position.z,
            orb.bandIndex,
            20
          );
        }
        this.group.remove(orb.group);
        this.orbs.splice(i, 1);
        return true;
      }
    }

    for (let i = this.snowballs.length - 1; i >= 0; i--) {
      const sb = this.snowballs[i];
      if (sb.orbId === orbId) {
        this.group.remove(sb.mesh);
        this.group.remove(sb.ringMesh);
        this.snowballs.splice(i, 1);
        return true;
      }
    }

    for (let i = this.critters.length - 1; i >= 0; i--) {
      const c = this.critters[i];
      if (c.orbId === orbId && !c.thrown) {
        c.thrown = true; // cancel pending snowball throw
        if (c.heldSnowball) c.heldSnowball.visible = false;
        return true;
      }
    }

    return false;
  }

  update(
    dt: number,
    skaterS: number,
    skaterSpeed: number,
    features: AudioFeatures,
    lookaheadSec: number,
    chorusFactor: number,
    comboCtx?: ComboTargetingContext,
    getTreeAnchor?: TreeAnchorLookup,
    options?: IceUpdateOptions
  ): void {
    const generateOrbs = options?.generateOrbs ?? true;
    const spawnAnchorS = options?.spawnAnchorS ?? skaterS;
    const spawnAnchorSpeed = options?.spawnAnchorSpeed ?? skaterSpeed;
    const spawnLeadExtraDist = Math.max(0, options?.spawnLeadExtraDist ?? 0);

    this.spawnCooldown = Math.max(0, this.spawnCooldown - dt);
    for (let b = 0; b < 7; b++) {
      this.bandRibbonCooldown[b] = Math.max(0, this.bandRibbonCooldown[b] - dt);
    }

    const lookaheadDist = THREE.MathUtils.clamp(
      spawnAnchorSpeed * lookaheadSec + spawnLeadExtraDist,
      28,
      120
    );

    // Guard against stale lastSpawnS if a far-ahead pack leader disconnected
    if (this.lastSpawnS > spawnAnchorS + lookaheadDist + 40) {
      this.lastSpawnS = spawnAnchorS + lookaheadDist - 3.4;
    }

    const spawnedBatch: SharedOrbSpawn[] = [];
    const beatSpawnByBand = new Map<number, SharedOrbSpawn>();

    if (generateOrbs && features.triggeredBands.length > 0 && this.spawnCooldown <= 0) {
      // Cap orb density around the active spawn anchor so trailing orbs between
      // host and a far-ahead guest never starve new spawns for the leader.
      let activeNearAnchor = 0;
      const anchorCutoffS = spawnAnchorS - 20;
      for (let i = 0; i < this.orbs.length; i++) {
        if (this.orbs[i].s >= anchorCutoffS) activeNearAnchor++;
      }
      for (let i = 0; i < this.snowballs.length; i++) {
        if (this.snowballs[i].targetS >= anchorCutoffS) activeNearAnchor++;
      }
      for (let i = 0; i < this.critters.length; i++) {
        if (!this.critters[i].thrown && this.critters[i].targetS >= anchorCutoffS) {
          activeNearAnchor++;
        }
      }
      const roomLeft = Math.max(0, MAX_ACTIVE_ORBS - activeNearAnchor);
      const maxPerBeat = features.isChorusSurge
        ? MAX_CONCURRENT_CHORUS
        : MAX_CONCURRENT_PER_BEAT;
      const toSpawn = features.triggeredBands.slice(0, Math.min(maxPerBeat, roomLeft));

      if (toSpawn.length > 0) {
        // Concurrent notes on the same beat land side-by-side along the same beat line
        const baseTargetS = Math.max(
          spawnAnchorS + lookaheadDist,
          this.lastSpawnS + 3.4
        );
        const sampleAtTarget = this.spline.sample(
          baseTargetS,
          chorusFactor,
          this.scratchSample
        );
        const usableHalf = Math.max(3.0, sampleAtTarget.halfWidth - ORB_WALL_MARGIN);

        const mpTargets = options?.multiplayerComboTargets;
        let frontRunnerTarget: MultiplayerComboTarget | undefined;
        if (mpTargets && mpTargets.length > 0) {
          for (const t of mpTargets) {
            if (!t.isFrontRunner) continue;
            const aheadDist = baseTargetS - t.s;
            if (aheadDist > 10 && aheadDist <= lookaheadDist + 55) {
              frontRunnerTarget = t;
              break;
            }
          }
        }

        // Combo disruption in multiplayer applies ONLY to the #1 front runner when in combo:
        // ensure at least 1 combo-breaking orb on safe-only beats without piling extra orbs onto multi-band beats.
        if (frontRunnerTarget) {
          const desiredMinBreakers = 1;
          let nonSafeCount = 0;
          for (let i = 0; i < toSpawn.length; i++) {
            if (toSpawn[i] !== frontRunnerTarget.safeBandIndex) {
              nonSafeCount++;
            }
          }
          let attempt = 0;
          while (
            nonSafeCount < desiredMinBreakers &&
            toSpawn.length < Math.min(maxPerBeat, roomLeft) &&
            attempt < 7
          ) {
            const candidate =
              frontRunnerTarget.safeBandIndex >= 0
                ? (frontRunnerTarget.safeBandIndex +
                    1 +
                    ((this.waveCounter + attempt) % 6)) %
                  7
                : (this.waveCounter + attempt) % 7;
            attempt++;
            if (
              candidate !== frontRunnerTarget.safeBandIndex &&
              !toSpawn.includes(candidate)
            ) {
              toSpawn.push(candidate);
              nonSafeCount++;
            }
          }
        }

        const desiredDs: number[] = [];
        if (frontRunnerTarget) {
          const primaryPredD = THREE.MathUtils.clamp(
            frontRunnerTarget.d + frontRunnerTarget.lateralVel * 0.42,
            -usableHalf,
            usableHalf
          );
          const nearWallMargin = usableHalf - Math.abs(primaryPredD);
          const huggingWall = nearWallMargin < 1.35 && Math.abs(primaryPredD) > 0.5;
          const inwardSign = primaryPredD >= 0 ? -1 : 1;
          let primaryNonSafeIdx = 0;

          for (let i = 0; i < toSpawn.length; i++) {
            const bandIndex = toSpawn[i];
            const isSafeForPrimary = bandIndex === frontRunnerTarget.safeBandIndex;

            if (isSafeForPrimary) {
              // Push the front runner's safe orb moderately off-line (inward when near a wall)
              const awaySign =
                nearWallMargin < 2.6 && Math.abs(primaryPredD) > 0.5
                  ? inwardSign
                  : (this.waveCounter + i) % 2 === 0
                    ? 1
                    : -1;
              const pushDist = 3.4 + i * 0.9;
              desiredDs.push(
                THREE.MathUtils.clamp(
                  primaryPredD + awaySign * pushDist,
                  -usableHalf,
                  usableHalf
                )
              );
            } else {
              // Non-safe (combo-breaking) orb
              if (primaryNonSafeIdx === 0) {
                // Aim near the front runner's predicted path (pinned directly to wall when wall-hugging)
                const jitter = huggingWall ? 0 : Math.sin(this.waveCounter * 2.2) * 0.85;
                desiredDs.push(
                  THREE.MathUtils.clamp(primaryPredD + jitter, -usableHalf, usableHalf)
                );
              } else {
                const oppSign = huggingWall
                  ? inwardSign
                  : primaryNonSafeIdx % 2 === 1
                    ? 1
                    : -1;
                const ring = huggingWall
                  ? primaryNonSafeIdx
                  : Math.ceil(primaryNonSafeIdx / 2);
                const fanOffset = oppSign * ring * (MIN_ORB_LATERAL_GAP + 0.35);
                desiredDs.push(
                  THREE.MathUtils.clamp(
                    primaryPredD + fanOffset,
                    -usableHalf,
                    usableHalf
                  )
                );
              }
              primaryNonSafeIdx++;
            }
          }
        } else {
          let soloNonSafeIdx = 0;
          for (let i = 0; i < toSpawn.length; i++) {
            const bandIndex = toSpawn[i];
            if (comboCtx && comboCtx.activeCombo !== 'none') {
              const predictedD = THREE.MathUtils.clamp(
                comboCtx.skaterD + comboCtx.skaterLateralVel * 0.38,
                -usableHalf,
                usableHalf
              );
              const nearWallMargin = usableHalf - Math.abs(predictedD);
              const huggingWall = nearWallMargin < 1.35 && Math.abs(predictedD) > 0.5;
              const inwardSign = predictedD >= 0 ? -1 : 1;
              const isSafeOrb = bandIndex === comboCtx.safeBandIndex;
              if (isSafeOrb) {
                const awaySign =
                  nearWallMargin < 2.4 && Math.abs(predictedD) > 0.5
                    ? inwardSign
                    : (this.waveCounter + i) % 2 === 0
                      ? 1
                      : -1;
                const sideDir = awaySign * (2.8 + i * 0.9);
                desiredDs.push(
                  THREE.MathUtils.clamp(predictedD + sideDir, -usableHalf, usableHalf)
                );
              } else {
                // Fan concurrent non-target orbs cleanly across the skater's path (pinned when wall-hugging)
                let fanOffset: number;
                if (soloNonSafeIdx === 0) {
                  fanOffset = huggingWall ? 0 : Math.sin(this.waveCounter * 2.1) * 1.1;
                } else if (huggingWall) {
                  fanOffset =
                    inwardSign * soloNonSafeIdx * (MIN_ORB_LATERAL_GAP + 0.35);
                } else {
                  fanOffset =
                    ((soloNonSafeIdx % 2 === 1 ? 1 : -1) *
                      Math.ceil(soloNonSafeIdx / 2)) *
                    (MIN_ORB_LATERAL_GAP + 0.35);
                }
                desiredDs.push(
                  THREE.MathUtils.clamp(predictedD + fanOffset, -usableHalf, usableHalf)
                );
                soloNonSafeIdx++;
              }
            } else {
              const pan = features.bandPansArray[bandIndex] ?? 0;
              const pitchSpread = ((bandIndex - 3) / 3) * 0.78;
              const gentleWave =
                Math.sin(this.waveCounter * 0.85 + bandIndex * 1.1) * 0.26;
              const normalizedLat = THREE.MathUtils.clamp(
                pan * 0.65 + pitchSpread * 0.75 + gentleWave,
                -1.0,
                1.0
              );
              let laneD = normalizedLat * usableHalf;
              // Gently align same-color beat orbs near an active growing ribbon so trails flow through them
              const growingSame = this.growingRibbonByBand[bandIndex];
              if (growingSame && growingSame.points.length > 0) {
                const tipD = growingSame.points[growingSame.points.length - 1].d;
                laneD = THREE.MathUtils.clamp(
                  THREE.MathUtils.lerp(laneD, tipD, 0.55),
                  -usableHalf,
                  usableHalf
                );
              }
              desiredDs.push(laneD);
            }
          }
        }

        const resolvedDs = spreadConcurrentLanes(
          desiredDs,
          usableHalf,
          MIN_ORB_LATERAL_GAP
        );

        for (let i = 0; i < toSpawn.length; i++) {
          const bandIndex = toSpawn[i];
          const orbId = this.nextId++;
          // Give each concurrent critter its own riverside pine tree offset along s
          const treeSOffset = (i === 0 ? 0 : i % 2 === 1 ? -3.2 : 3.2) * Math.ceil(i / 2);
          this.spawnTreeCritterThrow(
            orbId,
            bandIndex,
            baseTargetS,
            resolvedDs[i],
            sampleAtTarget.halfWidth,
            chorusFactor,
            getTreeAnchor,
            treeSOffset
          );
          const orbData: SharedOrbSpawn = {
            id: orbId,
            bandIndex,
            s: baseTargetS,
            d: resolvedDs[i],
            chorusFactor,
            treeSOffset,
          };
          spawnedBatch.push(orbData);
          if (!beatSpawnByBand.has(bandIndex)) {
            beatSpawnByBand.set(bandIndex, orbData);
          }
        }

        this.lastSpawnS = baseTargetS;
        this.waveCounter++;
        this.spawnCooldown = features.isChorusSurge
          ? MIN_SPAWN_INTERVAL_SEC * 0.85
          : MIN_SPAWN_INTERVAL_SEC;
      }
    }

    if (generateOrbs) {
      this.updateHostHoldRibbons(
        features,
        spawnAnchorS + lookaheadDist,
        chorusFactor,
        beatSpawnByBand,
        spawnedBatch,
        getTreeAnchor,
        options
      );
    }

    if (spawnedBatch.length > 0) {
      options?.onSpawnOrbs?.(spawnedBatch);
    }

    const pruneBeforeS =
      typeof options?.pruneBeforeS === 'number' && Number.isFinite(options.pruneBeforeS)
        ? options.pruneBeforeS
        : Number.NEGATIVE_INFINITY;
    const critterCutoffS = Math.max(skaterS - 26, pruneBeforeS);
    const orbCutoffS = Math.max(skaterS - 20, pruneBeforeS);

    this.updateCritters(dt, critterCutoffS);
    this.updateSnowballs(dt, chorusFactor, pruneBeforeS);
    this.updateOrbs(dt, skaterS, orbCutoffS);
    this.updateHoldRibbonVisuals(dt, orbCutoffS);
    this.updateFlameParticles(dt);
  }

  /**
   * Evaluates strict-hold tracking on the currently active hold ribbon.
   * Staying on the rail keeps it lit (speed boost + orb protection); steering off
   * beyond `RIBBON_STRICT_HOLD_GRACE_SEC` extinguishes it permanently for its remainder.
   */
  updateRibbonRide(
    dt: number,
    skaterS: number,
    skaterD: number,
    bladeHalfSpan = REGULAR_STANCE_HALF_WIDTH,
    chorusFactor = 0
  ): ActiveRibbonRideState {
    this.recentlyExitedRibbonEndS = Number.NEGATIVE_INFINITY;
    this.recentlyExitedRibbonBand = -1;
    if (this.activeRibbonId === -1) {
      return { active: false, bandIndex: -1, ribbonId: -1, strength: 0 };
    }

    const ribbon = this.holdRibbons.find((r) => r.id === this.activeRibbonId);
    if (!ribbon || ribbon.state !== 'active' || ribbon.points.length === 0) {
      this.activeRibbonId = -1;
      return { active: false, bandIndex: -1, ribbonId: -1, strength: 0 };
    }

    const startS = ribbon.points[0].s;
    const endS = ribbon.points[ribbon.points.length - 1].s;

    if (skaterS > endS + 0.35) {
      // Cleanly reached the end of the hold ribbon
      this.recentlyExitedRibbonEndS = endS;
      this.recentlyExitedRibbonBand = ribbon.bandIndex;
      ribbon.state = 'extinguished';
      ribbon.vanishing = true;
      this.activeRibbonId = -1;
      return { active: false, bandIndex: -1, ribbonId: -1, strength: 0 };
    }

    if (skaterS >= startS - 1.5) {
      const ribbonD = sampleRibbonDAtS(ribbon.points, skaterS);
      const rideHalfW = RIBBON_RIDE_HALF_WIDTH + bladeHalfSpan;
      const onRail = ribbonD !== null && Math.abs(skaterD - ribbonD) <= rideHalfW;

      if (onRail) {
        ribbon.offRailTimer = 0;
        // Emit energetic blade sparks in the ribbon's color while riding
        this.ribbonSparkAccum += dt * 36;
        if (this.ribbonSparkAccum >= 1) {
          this.spline.toWorld(skaterS, skaterD, 0.2, this.scratchVec, chorusFactor);
          while (this.ribbonSparkAccum >= 1) {
            this.ribbonSparkAccum -= 1;
            this.spawnOrbFlameWisp(
              this.scratchVec.x,
              this.scratchVec.y,
              this.scratchVec.z,
              ribbon.bandIndex,
              0.78
            );
          }
        }
      } else {
        ribbon.offRailTimer += dt;
        if (ribbon.offRailTimer > RIBBON_STRICT_HOLD_GRACE_SEC) {
          // Player stepped off the trail -> extinguish and vanish the trail cleanly
          ribbon.state = 'extinguished';
          ribbon.vanishing = true;
          if (this.growingRibbonByBand[ribbon.bandIndex] === ribbon) {
            this.growingRibbonByBand[ribbon.bandIndex] = null;
          }
          this.activeRibbonId = -1;
          return { active: false, bandIndex: -1, ribbonId: -1, strength: 0 };
        }
      }
    }

    return {
      active: true,
      bandIndex: ribbon.bandIndex,
      ribbonId: ribbon.id,
      strength: Math.max(0.6, ribbon.activeBlend),
    };
  }

  /**
   * Exact swept intersection check between the skater's trail footprint
   * (twin trails + space between them in regular stance; single center trail when tucking)
   * and each orb's exact ground hitbox circle (`ORB_HITBOX_RADIUS`).
   *
   * While riding an active hold ribbon, the skater can still collect same-color orbs
   * along the trail, while being protected from collecting any different-color orbs
   * until they exit the stream.
   */
  collectOrbsAt(
    skaterS: number,
    skaterD: number,
    prevS = skaterS,
    prevD = skaterD,
    bladeHalfSpan = REGULAR_STANCE_HALF_WIDTH,
    prevBladeHalfSpan = bladeHalfSpan
  ): OrbCollectionEvent[] {
    // Check if an active ribbon is currently protecting the skater from other-color orbs
    let protectedUntilS = this.recentlyExitedRibbonEndS;
    let protectedAllowedBand = this.recentlyExitedRibbonBand;
    let ridingActiveRibbon: HoldRibbon | null = null;

    if (this.activeRibbonId !== -1) {
      const activeRibbon = this.holdRibbons.find((r) => r.id === this.activeRibbonId);
      if (activeRibbon && activeRibbon.state === 'active' && activeRibbon.points.length > 0) {
        const endS = activeRibbon.points[activeRibbon.points.length - 1].s;
        if (skaterS <= endS + 0.35) {
          ridingActiveRibbon = activeRibbon;
          protectedUntilS = Math.max(protectedUntilS, endS + 0.35);
          protectedAllowedBand = activeRibbon.bandIndex;
        } else {
          // Crossed past ribbon tail before updateRibbonRide ran
          activeRibbon.state = 'extinguished';
          activeRibbon.vanishing = true;
          this.activeRibbonId = -1;
          protectedUntilS = Math.max(protectedUntilS, endS);
          protectedAllowedBand = activeRibbon.bandIndex;
        }
      } else {
        this.activeRibbonId = -1;
      }
    }

    const collected: OrbCollectionEvent[] = [];
    const w0 = prevBladeHalfSpan + TUCK_TRAIL_HALF_WIDTH;
    const w1 = bladeHalfSpan + TUCK_TRAIL_HALF_WIDTH;
    const minS = Math.min(prevS, skaterS) - ORB_HITBOX_RADIUS;
    const maxS = Math.max(prevS, skaterS) + ORB_HITBOX_RADIUS;

    // Collect candidates in ascending `s` order so an earlier head orb activates
    // stream protection before any overlapping different-color orb right behind it
    const candidates: RiverOrb[] = [];
    for (let i = 0; i < this.orbs.length; i++) {
      const orb = this.orbs[i];
      if (orb.collected) continue;
      if (orb.s < minS || orb.s > maxS) continue;
      // Same-color orbs remain collectible on the active stream; other colors are protected
      if (
        orb.s <= protectedUntilS + 0.25 &&
        protectedAllowedBand !== -1 &&
        orb.bandIndex !== protectedAllowedBand
      ) {
        continue;
      }
      candidates.push(orb);
    }
    candidates.sort((a, b) => a.s - b.s);

    for (const orb of candidates) {
      if (
        ridingActiveRibbon !== null &&
        orb.bandIndex !== ridingActiveRibbon.bandIndex
      ) {
        continue;
      }

      if (
        doesTrailBandHitOrb(
          orb.s,
          orb.d,
          ORB_HITBOX_RADIUS,
          prevS,
          prevD,
          w0,
          skaterS,
          skaterD,
          w1
        )
      ) {
        orb.collected = true;
        this.removedOrbIds.add(orb.id);

        const activatedRibbon = this.activateRibbonForHeadOrb(orb.id, ridingActiveRibbon);
        if (activatedRibbon) {
          ridingActiveRibbon = activatedRibbon;
        }

        collected.push({
          id: orb.id,
          bandIndex: orb.bandIndex,
          s: orb.s,
          d: orb.d,
          activatedRibbonId: activatedRibbon ? activatedRibbon.id : undefined,
        });

        this.spawnBurst(
          orb.group.position.x,
          orb.group.position.y + 0.78,
          orb.group.position.z,
          orb.bandIndex,
          activatedRibbon ? 30 : 24
        );

        const idx = this.orbs.indexOf(orb);
        if (idx !== -1) {
          this.group.remove(orb.group);
          this.orbs.splice(idx, 1);
        }
      }
    }

    return collected;
  }

  private spawnTreeCritterThrow(
    orbId: number,
    bandIndex: number,
    targetS: number,
    targetD: number,
    riverHalfWidth: number,
    chorusFactor: number,
    getTreeAnchor?: TreeAnchorLookup,
    treeSOffset = 0
  ): void {
    const side: -1 | 1 =
      Math.abs(targetD) > 0.8
        ? targetD < 0
          ? -1
          : 1
        : (this.waveCounter + bandIndex) % 2 === 0
          ? -1
          : 1;

    // Anchor critter directly inside a real front-row riverside pine tree
    let treeX: number;
    let treeY: number;
    let treeZ: number;
    let critterS: number;
    let inwardX: number;
    let inwardZ: number;
    let popOutDist: number;

    if (getTreeAnchor) {
      const anchor = getTreeAnchor(targetS - 3.0 + treeSOffset, side, chorusFactor);
      treeX = anchor.x;
      treeY = anchor.groundY + 1.55 * anchor.scaleY;
      treeZ = anchor.z;
      critterS = anchor.s;
      inwardX = -side * anchor.rx;
      inwardZ = -side * anchor.rz;
      popOutDist = 1.45 * anchor.scaleXZ;
    } else {
      critterS = targetS - 3.0 + treeSOffset;
      const sp = this.spline.sample(critterS, chorusFactor, this.scratchSample);
      const d = side * (riverHalfWidth + 3.2);
      treeX = sp.x + sp.rx * d;
      treeY = 2.0;
      treeZ = sp.z + sp.rz * d;
      inwardX = -side * sp.rx;
      inwardZ = -side * sp.rz;
      popOutDist = 1.5;
    }

    const root = new THREE.Group();
    root.position.set(treeX, treeY, treeZ);
    // +Z of critter faces inward toward the river
    root.rotation.y = Math.atan2(inwardX, inwardZ);

    const bodyGroup = new THREE.Group();
    // Start hidden tucked inside the pine tree's snowy branches (z = 0)
    bodyGroup.scale.setScalar(0.15);

    let leftArm: THREE.Object3D | null = null;
    let rightArm: THREE.Object3D | null = null;
    let leftEar: THREE.Object3D | null = null;
    let rightEar: THREE.Object3D | null = null;
    let rig: AnimalRigInstance | null = null;
    let heldSnowball: THREE.Mesh | null = null;
    let isGlb = false;

    if (this.squirrelTemplate) {
      isGlb = true;
      rig = instantiateAnimalRig('squirrel', this.squirrelTemplate, false);
      // Squirrel GLB faces -Z; rotate PI so it faces +Z (inward toward the skater on the river)
      rig.root.rotation.y = Math.PI;
      bodyGroup.add(rig.root);

      // Attach glowing colored snowball directly to the squirrel's right mitten bone during wind-up
      heldSnowball = new THREE.Mesh(this.snowballGeo, this.snowballMats[bandIndex]);
      const invS = 1 / rig.profile.worldScale;
      heldSnowball.scale.setScalar(invS * 0.92);
      heldSnowball.position.set(0.02, 0.03, -0.02);
      rig.bones.rightHand.add(heldSnowball);
    } else {
      const bodyMesh = new THREE.Mesh(this.critterBodyGeo, this.critterFurMat);
      bodyMesh.position.y = 0.36;
      bodyMesh.scale.set(1.0, 1.08, 0.95);
      bodyGroup.add(bodyMesh);

      const headMesh = new THREE.Mesh(this.critterHeadGeo, this.critterFurMat);
      headMesh.position.set(0, 0.85, 0.05);
      bodyGroup.add(headMesh);

      // Cute perked arctic bunny/fox ears
      leftEar = new THREE.Mesh(this.critterEarGeo, this.critterFurMat);
      leftEar.position.set(-0.15, 1.22, 0.02);
      leftEar.rotation.z = 0.22;
      rightEar = new THREE.Mesh(this.critterEarGeo, this.critterFurMat);
      rightEar.position.set(0.15, 1.22, 0.02);
      rightEar.rotation.z = -0.22;

      const leftInner = new THREE.Mesh(this.critterEarGeo, this.critterInnerEarMat);
      leftInner.scale.set(0.55, 0.7, 0.55);
      leftInner.position.set(0, -0.02, 0.04);
      leftEar.add(leftInner);
      const rightInner = new THREE.Mesh(this.critterEarGeo, this.critterInnerEarMat);
      rightInner.scale.set(0.55, 0.7, 0.55);
      rightInner.position.set(0, -0.02, 0.04);
      rightEar.add(rightInner);
      bodyGroup.add(leftEar, rightEar);

      // Shiny eyes & rosy cheeks
      for (const ex of [-0.11, 0.11]) {
        const eye = new THREE.Mesh(this.critterEyeGeo, this.critterEyeMat);
        eye.position.set(ex, 0.9, 0.32);
        bodyGroup.add(eye);

        const cheek = new THREE.Mesh(this.critterCheekGeo, this.critterCheekMat);
        cheek.position.set(ex * 1.45, 0.8, 0.29);
        bodyGroup.add(cheek);
      }

      // Cozy scarf hinting at the orb color
      const scarf = new THREE.Mesh(this.critterScarfGeo, this.scarfMats[bandIndex]);
      scarf.position.set(0, 0.64, 0.04);
      bodyGroup.add(scarf);

      // Throwing paws
      leftArm = new THREE.Mesh(this.critterArmGeo, this.critterFurMat);
      leftArm.position.set(-0.4, 0.62, 0.08);
      rightArm = new THREE.Mesh(this.critterArmGeo, this.critterFurMat);
      rightArm.position.set(0.4, 0.62, 0.08);
      bodyGroup.add(leftArm, rightArm);
    }

    root.add(bodyGroup);
    this.group.add(root);

    // World launch point once critter pops out of the tree's branches
    const launchWorldX = treeX + inwardX * (popOutDist + 0.35);
    const launchWorldY = treeY + 0.85;
    const launchWorldZ = treeZ + inwardZ * (popOutDist + 0.35);

    // Little puff of white snow from the pine branches when the critter pops out
    this.spawnWhiteSnowPuff(
      treeX + inwardX * popOutDist * 0.7,
      treeY + 0.5,
      treeZ + inwardZ * popOutDist * 0.7,
      7
    );

    this.critters.push({
      orbId,
      s: critterS,
      age: 0,
      popOutDist,
      root,
      body: bodyGroup,
      leftArm,
      rightArm,
      leftEar,
      rightEar,
      rig,
      heldSnowball,
      isGlb,
      thrown: false,
      bandIndex,
      launchWorldX,
      launchWorldY,
      launchWorldZ,
      targetS,
      targetD,
      chorusFactor,
    });
  }

  private launchSnowballFromCritter(c: TreeCritter): void {
    const mesh = new THREE.Mesh(this.snowballGeo, this.snowballMats[c.bandIndex]);
    const ringMesh = new THREE.Mesh(this.landingRingGeo, this.haloMats[c.bandIndex]);
    this.spline.toWorld(c.targetS, c.targetD, 0.06, this.scratchVec, c.chorusFactor);
    ringMesh.position.copy(this.scratchVec);
    ringMesh.scale.setScalar(0.5);

    this.group.add(mesh);
    this.group.add(ringMesh);

    this.snowballs.push({
      orbId: c.orbId,
      bandIndex: c.bandIndex,
      startX: c.launchWorldX,
      startY: c.launchWorldY,
      startZ: c.launchWorldZ,
      targetS: c.targetS,
      targetD: c.targetD,
      elapsed: 0,
      duration: SNOWBALL_FLIGHT_SEC,
      mesh,
      ringMesh,
    });
  }

  private updateCritters(dt: number, minRetainS: number): void {
    for (let i = this.critters.length - 1; i >= 0; i--) {
      const c = this.critters[i];
      c.age += dt;

      if (c.age < CRITTER_POP_SEC) {
        // Spring swiftly OUT from inside the pine branches while winding up
        const t = c.age / CRITTER_POP_SEC;
        const easeOut = 1 - Math.pow(1 - t, 3);
        c.body.position.z = easeOut * c.popOutDist;
        c.body.position.y = Math.sin(t * Math.PI) * 0.22;
        c.body.scale.setScalar(0.2 + 0.8 * easeOut);
        if (c.rig) {
          c.body.rotation.set(0, 0, 0);
          updateSquirrelThrowPose(c.rig, c.age, CRITTER_POP_SEC);
        } else if (c.leftArm && c.rightArm) {
          c.leftArm.rotation.x = -2.2 * easeOut;
          c.rightArm.rotation.x = -2.2 * easeOut;
        }
      } else if (c.age < CRITTER_POP_SEC + 0.24) {
        // Launch snow orb right at pop-out peak directly from the squirrel's paw & whip follow-through
        c.body.position.z = c.popOutDist;
        c.body.position.y = 0;
        c.body.scale.setScalar(1.0);
        if (c.rig) {
          c.body.rotation.set(0, 0, 0);
          updateSquirrelThrowPose(c.rig, c.age, CRITTER_POP_SEC);
        }
        if (!c.thrown) {
          c.thrown = true;
          if (c.rig) {
            c.root.updateMatrixWorld(true);
            c.rig.bones.rightHand.getWorldPosition(this.scratchVec);
            c.launchWorldX = this.scratchVec.x;
            c.launchWorldY = this.scratchVec.y;
            c.launchWorldZ = this.scratchVec.z;
          }
          if (c.heldSnowball) {
            c.heldSnowball.visible = false;
          }
          this.launchSnowballFromCritter(c);
        }
        if (!c.rig) {
          const t = (c.age - CRITTER_POP_SEC) / 0.24;
          const swing = Math.cos(t * Math.PI * 0.5);
          c.body.rotation.x = 0.34 * swing;
          if (c.leftArm && c.rightArm) {
            c.leftArm.rotation.x = -2.2 * swing + 0.4;
            c.rightArm.rotation.x = -2.2 * swing + 0.4;
          }
        }
      } else if (c.age < 1.15) {
        // Playful victory hop, paw wave & bushy tail wag on the tree branch
        const wave = Math.sin(c.age * 9.0);
        c.body.position.z = c.popOutDist;
        c.body.position.y = Math.abs(Math.sin(c.age * 5.5)) * 0.12;
        c.body.rotation.x = 0;
        c.body.scale.setScalar(1.0);
        if (c.rig) {
          c.body.rotation.z = 0;
          updateSquirrelThrowPose(c.rig, c.age, CRITTER_POP_SEC);
        } else if (c.leftArm && c.rightArm && c.leftEar && c.rightEar) {
          c.leftArm.rotation.x = -0.35;
          c.rightArm.rotation.x = -1.7 + wave * 0.35;
          c.leftEar.rotation.z = 0.22 + wave * 0.08;
          c.rightEar.rotation.z = -0.22 - wave * 0.08;
        }
      } else if (c.age < 1.48) {
        // Duck playfully back into the pine tree foliage
        const t = (c.age - 1.15) / 0.33;
        const easeIn = t * t;
        c.body.position.z = c.popOutDist * (1 - easeIn);
        c.body.rotation.z = 0;
        c.body.scale.setScalar(Math.max(0.05, 1 - easeIn * 0.92));
        if (c.rig) {
          updateSquirrelThrowPose(c.rig, c.age, CRITTER_POP_SEC);
        }
      } else {
        this.group.remove(c.root);
        c.rig?.dispose();
        this.critters.splice(i, 1);
        continue;
      }

      if (c.s < minRetainS) {
        this.group.remove(c.root);
        c.rig?.dispose();
        this.critters.splice(i, 1);
      }
    }
  }

  private updateSnowballs(
    dt: number,
    chorusFactor: number,
    pruneBeforeS = Number.NEGATIVE_INFINITY
  ): void {
    for (let i = this.snowballs.length - 1; i >= 0; i--) {
      const sb = this.snowballs[i];
      if (sb.targetS < pruneBeforeS) {
        this.group.remove(sb.mesh);
        this.group.remove(sb.ringMesh);
        this.snowballs.splice(i, 1);
        continue;
      }
      sb.elapsed += dt;
      const t = Math.min(1, sb.elapsed / sb.duration);

      this.spline.toWorld(sb.targetS, sb.targetD, 0.78, this.scratchVec, chorusFactor);
      const wx = THREE.MathUtils.lerp(sb.startX, this.scratchVec.x, t);
      const wz = THREE.MathUtils.lerp(sb.startZ, this.scratchVec.z, t);
      const wy =
        THREE.MathUtils.lerp(sb.startY, this.scratchVec.y, t) +
        Math.sin(t * Math.PI) * 3.6;

      sb.mesh.position.set(wx, wy, wz);
      sb.mesh.rotation.x += dt * 7;
      sb.mesh.rotation.y += dt * 5;

      const activeStreamBand = this.getActiveStreamBand();
      if (
        (activeStreamBand === -1 || sb.bandIndex === activeStreamBand) &&
        Math.random() < 0.65
      ) {
        this.spawnOrbFlameWisp(wx, wy, wz, sb.bandIndex, 0.35);
      }

      // Preview ring expands smoothly up to the exact 1:1 orb hitbox radius (1.0) at landing
      sb.ringMesh.scale.setScalar(0.35 + 0.65 * t);

      if (t >= 1) {
        this.group.remove(sb.mesh);
        this.group.remove(sb.ringMesh);
        if (!this.removedOrbIds.has(sb.orbId)) {
          this.spawnOrb(sb.orbId, sb.bandIndex, sb.targetS, sb.targetD, chorusFactor);
        }
        this.snowballs.splice(i, 1);
      }
    }
  }

  private createOrbVisualMesh(bandIndex: number, isStar: boolean): THREE.Mesh {
    if (isStar) {
      const starMesh = new THREE.Mesh(this.orbStarGeo, this.orbStarMats[bandIndex]);
      starMesh.position.y = 0.86;
      return starMesh;
    }

    const orbMesh = new THREE.Mesh(this.orbOuterGeo, this.orbOuterMats[bandIndex]);
    orbMesh.position.y = 0.78;

    const coreMesh = new THREE.Mesh(this.orbCoreGeo, this.orbCoreMats[bandIndex]);
    orbMesh.add(coreMesh);

    const hangerMesh = new THREE.Mesh(
      this.ornamentHangerGeo,
      this.ornamentHangerMats[bandIndex]
    );
    orbMesh.add(hangerMesh);
    return orbMesh;
  }

  private registerTrailHeadOrb(orbId: number): void {
    this.trailHeadOrbIds.add(orbId);
    while (this.trailHeadOrbIds.size > 512) {
      const oldest = this.trailHeadOrbIds.values().next().value;
      if (oldest === undefined) break;
      this.trailHeadOrbIds.delete(oldest);
    }

    // If this head orb already landed on the ice (e.g. guest received ORB_SPAWN_BATCH before HOLD_RIBBON_SPAWN),
    // immediately upgrade its mesh to the 5-pointed star!
    const existing = this.orbs.find((o) => o.id === orbId && !o.collected);
    if (existing && !existing.isStar) {
      existing.group.remove(existing.orbMesh);
      const starMesh = this.createOrbVisualMesh(existing.bandIndex, true);
      starMesh.rotation.copy(existing.orbMesh.rotation);
      starMesh.scale.copy(existing.orbMesh.scale);
      existing.group.add(starMesh);
      existing.orbMesh = starMesh;
      existing.isStar = true;
    }
  }

  private spawnOrb(
    orbId: number,
    bandIndex: number,
    s: number,
    d: number,
    chorusFactor: number
  ): void {
    const orbGroup = new THREE.Group();
    this.spline.toWorld(s, d, 0, this.scratchVec, chorusFactor);
    orbGroup.position.set(this.scratchVec.x, 0, this.scratchVec.z);

    const isStar = this.trailHeadOrbIds.has(orbId);
    const orbMesh = this.createOrbVisualMesh(bandIndex, isStar);

    // Exact 1:1 hitbox ground circle (crisp outer ring + subtle translucent inner footprint)
    const haloMesh = new THREE.Mesh(this.haloGeo, this.haloMats[bandIndex]);
    haloMesh.position.y = 0.055;
    const haloFill = new THREE.Mesh(this.haloFillGeo, this.haloFillMats[bandIndex]);
    haloFill.position.y = -0.002;
    haloMesh.add(haloFill);

    orbGroup.add(orbMesh, haloMesh);
    this.group.add(orbGroup);

    const activeStreamBand = this.getActiveStreamBand();
    if (activeStreamBand === -1 || bandIndex === activeStreamBand) {
      this.spawnBurst(this.scratchVec.x, 0.6, this.scratchVec.z, bandIndex, 10);
    }

    this.orbs.push({
      id: orbId,
      bandIndex,
      s,
      d,
      age: 0,
      collected: false,
      isStar,
      flameAccum: 0,
      group: orbGroup,
      orbMesh,
      haloMesh,
    });

    // Enforce global memory ceiling across wide multiplayer gaps by evicting farthest-behind orbs
    while (this.orbs.length > MAX_TOTAL_ORBS) {
      let minIdx = 0;
      for (let i = 1; i < this.orbs.length; i++) {
        if (this.orbs[i].s < this.orbs[minIdx].s) {
          minIdx = i;
        }
      }
      this.group.remove(this.orbs[minIdx].group);
      this.orbs.splice(minIdx, 1);
    }
  }

  private updateOrbs(
    dt: number,
    skaterS: number,
    minRetainS = skaterS - 20
  ): void {
    const time = performance.now() * 0.001;
    const activeStreamBand = this.getActiveStreamBand();
    const visAlpha = 1 - Math.exp(-dt * 16);

    for (let b = 0; b < 7; b++) {
      const targetVis = activeStreamBand === -1 || b === activeStreamBand ? 1 : 0;
      let vis = this.bandVisibility[b] + (targetVis - this.bandVisibility[b]) * visAlpha;
      if (Math.abs(targetVis - vis) < 0.004) vis = targetVis;
      this.bandVisibility[b] = vis;

      this.orbOuterMats[b].uniforms.uVis.value = vis;
      this.orbStarMats[b].uniforms.uTime.value = time;
      this.orbStarMats[b].uniforms.uVis.value = vis;
      this.orbStarMats[b].depthWrite = vis > 0.5;
      this.orbCoreMats[b].opacity = THREE.MathUtils.lerp(0.18, 1.0, vis);
      this.haloMats[b].opacity = THREE.MathUtils.lerp(0.16, 0.92, vis);
      this.haloFillMats[b].opacity = THREE.MathUtils.lerp(0.08, 0.62, vis);
      this.ornamentHangerMats[b].opacity = THREE.MathUtils.lerp(0.24, 1.0, vis);
      this.ornamentHangerMats[b].emissiveIntensity = THREE.MathUtils.lerp(0.05, 0.42, vis);
    }

    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const orb = this.orbs[i];
      if (orb.s < minRetainS) {
        this.group.remove(orb.group);
        this.orbs.splice(i, 1);
        continue;
      }
      orb.age += dt;

      const pop = Math.min(1, orb.age / 0.14);
      const bob = Math.sin(time * 3.2 + orb.id * 1.1) * 0.09;
      orb.orbMesh.position.y = (orb.isStar ? 0.86 : 0.78) + bob;
      orb.orbMesh.scale.setScalar(0.35 + 0.65 * pop);
      orb.orbMesh.rotation.y += dt * (orb.isStar ? 2.35 : 1.8);

      // Keep ground hitbox circle at exact 1.0 scale once popped in so visual edge === hitbox edge
      orb.haloMesh.scale.setScalar(pop);

      const isDimmedOther = activeStreamBand !== -1 && orb.bandIndex !== activeStreamBand;
      if (isDimmedOther) {
        orb.flameAccum = 0;
      } else if (orb.s > skaterS - 6 && orb.s < skaterS + 115) {
        orb.flameAccum += dt * 26;
        while (orb.flameAccum >= 1) {
          orb.flameAccum -= 1;
          this.spawnOrbFlameWisp(
            orb.group.position.x,
            orb.orbMesh.position.y,
            orb.group.position.z,
            orb.bandIndex,
            1.0
          );
        }
      }

      if (orb.s < minRetainS) {
        this.group.remove(orb.group);
        this.orbs.splice(i, 1);
      }
    }
  }

  private spawnWhiteSnowPuff(
    x: number,
    y: number,
    z: number,
    count: number
  ): void {
    for (let i = 0; i < count; i++) {
      const p = this.flamePool[this.flameCursor];
      this.flameCursor = (this.flameCursor + 1) % MAX_FLAME_PARTICLES;

      const angle = Math.random() * Math.PI * 2;
      const spd = 1.0 + Math.random() * 2.2;
      p.active = true;
      p.bandIndex = -1;
      p.isBurst = true;
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = Math.cos(angle) * spd;
      p.vy = 0.8 + Math.random() * 1.6;
      p.vz = Math.sin(angle) * spd;
      p.age = 0;
      p.maxAge = 0.35 + Math.random() * 0.25;
      p.baseR = 0.9;
      p.baseG = 0.95;
      p.baseB = 1.0;
    }
  }

  private spawnOrbFlameWisp(
    x: number,
    y: number,
    z: number,
    bandIndex: number,
    scale: number
  ): void {
    const col = this.bandThreeColors[bandIndex] ?? this.bandThreeColors[0];
    const p = this.flamePool[this.flameCursor];
    this.flameCursor = (this.flameCursor + 1) % MAX_FLAME_PARTICLES;

    const angle = Math.random() * Math.PI * 2;
    const rad = Math.random() * 0.36 * scale;

    p.active = true;
    p.bandIndex = bandIndex;
    p.isBurst = false;
    p.x = x + Math.cos(angle) * rad;
    p.y = y + (Math.random() - 0.35) * 0.35 * scale;
    p.z = z + Math.sin(angle) * rad;
    p.vx = (Math.random() - 0.5) * 0.95;
    p.vy = (2.0 + Math.random() * 2.1) * scale;
    p.vz = (Math.random() - 0.5) * 0.95;
    p.age = 0;
    p.maxAge = 0.38 + Math.random() * 0.28;
    p.baseR = col.r;
    p.baseG = col.g;
    p.baseB = col.b;
  }

  private spawnBurst(
    x: number,
    y: number,
    z: number,
    bandIndex: number,
    count: number
  ): void {
    const col = this.bandThreeColors[bandIndex] ?? this.bandThreeColors[0];
    for (let i = 0; i < count; i++) {
      const p = this.flamePool[this.flameCursor];
      this.flameCursor = (this.flameCursor + 1) % MAX_FLAME_PARTICLES;

      const angle = Math.random() * Math.PI * 2;
      const spd = 2.0 + Math.random() * 4.8;
      p.active = true;
      p.bandIndex = bandIndex;
      p.isBurst = true;
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = Math.cos(angle) * spd;
      p.vy = 1.6 + Math.random() * 3.8;
      p.vz = Math.sin(angle) * spd;
      p.age = 0;
      p.maxAge = 0.42 + Math.random() * 0.3;
      p.baseR = col.r;
      p.baseG = col.g;
      p.baseB = col.b;
    }
  }

  private updateFlameParticles(dt: number): void {
    let any = false;
    const flicker = performance.now() * 0.015;
    const activeStreamBand = this.getActiveStreamBand();

    for (let i = 0; i < MAX_FLAME_PARTICLES; i++) {
      const p = this.flamePool[i];
      if (!p.active) continue;
      any = true;
      if (
        activeStreamBand !== -1 &&
        p.bandIndex !== -1 &&
        p.bandIndex !== activeStreamBand
      ) {
        p.active = false;
        this.flamePositions[i * 3 + 1] = -999;
        continue;
      }
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        this.flamePositions[i * 3 + 1] = -999;
        continue;
      }

      const lifeT = p.age / p.maxAge;

      if (p.isBurst) {
        p.vy -= 7.2 * dt;
        p.x += p.vx * dt;
        p.y = Math.max(0.05, p.y + p.vy * dt);
        p.z += p.vz * dt;
      } else {
        const dance = Math.sin(flicker + i * 1.7) * 0.9;
        p.x += (p.vx + dance) * dt;
        p.y += p.vy * dt;
        p.z += (p.vz + Math.cos(flicker + i * 1.3) * 0.9) * dt;
        p.vy *= 0.97;
      }

      this.flamePositions[i * 3] = p.x;
      this.flamePositions[i * 3 + 1] = p.y;
      this.flamePositions[i * 3 + 2] = p.z;

      const fade = 1 - lifeT * lifeT;
      const whiteHot = Math.max(0, 1 - lifeT * 3.2) * 0.45;
      this.flameColors[i * 3] = Math.min(1, p.baseR + whiteHot) * fade;
      this.flameColors[i * 3 + 1] = Math.min(1, p.baseG + whiteHot) * fade;
      this.flameColors[i * 3 + 2] = Math.min(1, p.baseB + whiteHot) * fade;
    }

    if (any) {
      this.flameGeo.attributes.position.needsUpdate = true;
      this.flameGeo.attributes.color.needsUpdate = true;
    }
  }

  private computeSustainedBandLaneD(
    bandIndex: number,
    s: number,
    pan: number,
    usableHalf: number
  ): number {
    const pitchSpread = ((bandIndex - 3) / 3) * 0.72;
    const smoothFlow = Math.sin(s * 0.045 + bandIndex * 1.35) * 0.24;
    const normalized = THREE.MathUtils.clamp(
      pan * 0.55 + pitchSpread * 0.78 + smoothFlow,
      -1,
      1
    );
    return normalized * usableHalf;
  }

  private updateHostHoldRibbons(
    features: AudioFeatures,
    horizonS: number,
    chorusFactor: number,
    beatSpawnByBand: ReadonlyMap<number, SharedOrbSpawn>,
    spawnedBatch: SharedOrbSpawn[],
    getTreeAnchor?: TreeAnchorLookup,
    options?: IceUpdateOptions
  ): void {
    const sustainedFlags = features.bandSustained;
    if (!sustainedFlags || sustainedFlags.length < 7) {
      return;
    }

    const horizonSample = this.spline.sample(horizonS, chorusFactor, this.scratchSample);
    const horizonUsableHalf = Math.max(3.0, horizonSample.halfWidth - ORB_WALL_MARGIN);

    // 1. Extend or seal currently growing ribbons
    const bandsNeedingHeadOrb: number[] = [];
    for (let b = 0; b < 7; b++) {
      const isSustained = Boolean(sustainedFlags[b]);
      const growing = this.growingRibbonByBand[b];

      if (growing) {
        const startS = growing.points[0]?.s ?? horizonS;
        const lastPt = growing.points[growing.points.length - 1];
        const lengthM = lastPt ? lastPt.s - startS : 0;
        const reachedCap =
          lengthM >= MAX_RIBBON_LENGTH_M || growing.points.length >= MAX_RIBBON_POINTS;

        if (!isSustained || reachedCap) {
          // Guide the sealed trail right into a same-color orb at its tail if none sits there already
          if (lastPt && lengthM >= 4.0) {
            const hasTailOrb = this.hasSameColorOrbNear(
              b,
              lastPt.s,
              lastPt.d,
              4.5,
              spawnedBatch
            );
            if (!hasTailOrb) {
              const tailSample = this.spline.sample(
                lastPt.s,
                chorusFactor,
                this.scratchSample
              );
              const tailOrbId = this.nextId++;
              const treeSOffset = (b % 2 === 0 ? -1 : 1) * 1.6;
              this.spawnTreeCritterThrow(
                tailOrbId,
                b,
                lastPt.s,
                lastPt.d,
                tailSample.halfWidth,
                chorusFactor,
                getTreeAnchor,
                treeSOffset
              );
              spawnedBatch.push({
                id: tailOrbId,
                bandIndex: b,
                s: lastPt.s,
                d: lastPt.d,
                chorusFactor,
                treeSOffset,
              });
            }
          }

          growing.sealed = true;
          this.growingRibbonByBand[b] = null;
          if (reachedCap && isSustained) {
            // Brief clean gap before seeding a fresh head orb + next ribbon segment
            this.bandRibbonCooldown[b] = RIBBON_RESEED_COOLDOWN_SEC;
          }
          const unsent = growing.points.slice(growing.lastBroadcastPointCount);
          growing.lastBroadcastPointCount = growing.points.length;
          options?.onExtendRibbon?.({
            id: growing.id,
            points: unsent,
            sealed: true,
          });
        } else if (lastPt && horizonS - lastPt.s >= RIBBON_STEP_S) {
          const pan = features.bandPansArray[b] ?? 0;
          const beatSame = beatSpawnByBand.get(b);
          let curS = lastPt.s;
          let curD = lastPt.d;
          while (
            horizonS - curS >= RIBBON_STEP_S &&
            growing.points.length < MAX_RIBBON_POINTS &&
            curS - startS < MAX_RIBBON_LENGTH_M
          ) {
            const nextS = curS + RIBBON_STEP_S;
            // Lead the trail smoothly toward any upcoming orb of the same color!
            const upcomingSame = this.findUpcomingSameColorOrb(
              b,
              curS - 0.5,
              curS + 34,
              beatSame
            );
            const targetD = upcomingSame
              ? upcomingSame.d
              : this.computeSustainedBandLaneD(b, nextS, pan, horizonUsableHalf);
            const maxStepD = upcomingSame
              ? RIBBON_STEP_S * 0.38
              : RIBBON_STEP_S * 0.24;
            const deltaD = THREE.MathUtils.clamp(targetD - curD, -maxStepD, maxStepD);
            curD = THREE.MathUtils.clamp(
              curD + deltaD,
              -horizonUsableHalf,
              horizonUsableHalf
            );
            curS = nextS;
            growing.points.push({ s: curS, d: curD });
            growing.dirty = true;
          }

          if (growing.points.length - growing.lastBroadcastPointCount >= 3) {
            const unsent = growing.points.slice(growing.lastBroadcastPointCount);
            growing.lastBroadcastPointCount = growing.points.length;
            options?.onExtendRibbon?.({
              id: growing.id,
              points: unsent,
              sealed: false,
            });
          }
        }
      } else if (isSustained && this.bandRibbonCooldown[b] <= 0) {
        // Attach to a beat orb that just spawned for this band, or queue a dedicated head orb
        const beatOrb = beatSpawnByBand.get(b);
        if (beatOrb) {
          this.startHostRibbonAtHeadOrb(beatOrb, horizonUsableHalf, features, options);
        } else {
          bandsNeedingHeadOrb.push(b);
        }
      }
    }

    // 2. Spawn dedicated head orbs for sustained bands that didn't fire via transient flux
    if (bandsNeedingHeadOrb.length > 0) {
      const headS = Math.max(horizonS, this.lastSpawnS + 1.5);
      const headSample = this.spline.sample(headS, chorusFactor, this.scratchSample);
      const headUsableHalf = Math.max(3.0, headSample.halfWidth - ORB_WALL_MARGIN);

      const desiredDs = bandsNeedingHeadOrb.map((b) =>
        this.computeSustainedBandLaneD(
          b,
          headS,
          features.bandPansArray[b] ?? 0,
          headUsableHalf
        )
      );
      const resolvedDs = spreadConcurrentLanes(
        desiredDs,
        headUsableHalf,
        MIN_ORB_LATERAL_GAP
      );

      for (let i = 0; i < bandsNeedingHeadOrb.length; i++) {
        const bandIndex = bandsNeedingHeadOrb[i];
        const orbId = this.nextId++;
        const treeSOffset = (i === 0 ? 0 : i % 2 === 1 ? -3.0 : 3.0) * Math.ceil(i / 2);
        this.spawnTreeCritterThrow(
          orbId,
          bandIndex,
          headS,
          resolvedDs[i],
          headSample.halfWidth,
          chorusFactor,
          getTreeAnchor,
          treeSOffset
        );
        const orbData: SharedOrbSpawn = {
          id: orbId,
          bandIndex,
          s: headS,
          d: resolvedDs[i],
          chorusFactor,
          treeSOffset,
        };
        spawnedBatch.push(orbData);
        this.startHostRibbonAtHeadOrb(orbData, headUsableHalf, features, options);
      }

      if (headS > this.lastSpawnS) {
        this.lastSpawnS = headS;
      }
    }
  }

  private findUpcomingSameColorOrb(
    bandIndex: number,
    minS: number,
    maxS: number,
    beatOrb?: SharedOrbSpawn
  ): { s: number; d: number } | null {
    let best: { s: number; d: number } | null = null;
    if (beatOrb && beatOrb.bandIndex === bandIndex && beatOrb.s >= minS && beatOrb.s <= maxS) {
      best = { s: beatOrb.s, d: beatOrb.d };
    }
    for (let i = 0; i < this.orbs.length; i++) {
      const o = this.orbs[i];
      if (o.collected || o.bandIndex !== bandIndex) continue;
      if (o.s >= minS && o.s <= maxS && (!best || o.s < best.s)) {
        best = { s: o.s, d: o.d };
      }
    }
    for (let i = 0; i < this.snowballs.length; i++) {
      const sb = this.snowballs[i];
      if (sb.bandIndex !== bandIndex) continue;
      if (sb.targetS >= minS && sb.targetS <= maxS && (!best || sb.targetS < best.s)) {
        best = { s: sb.targetS, d: sb.targetD };
      }
    }
    for (let i = 0; i < this.critters.length; i++) {
      const c = this.critters[i];
      if (c.thrown || c.bandIndex !== bandIndex) continue;
      if (c.targetS >= minS && c.targetS <= maxS && (!best || c.targetS < best.s)) {
        best = { s: c.targetS, d: c.targetD };
      }
    }
    return best;
  }

  private hasSameColorOrbNear(
    bandIndex: number,
    s: number,
    d: number,
    radiusS: number,
    spawnedBatch: readonly SharedOrbSpawn[]
  ): boolean {
    const maxLat = 2.6;
    for (let i = 0; i < spawnedBatch.length; i++) {
      const o = spawnedBatch[i];
      if (o.bandIndex === bandIndex && Math.abs(o.s - s) <= radiusS && Math.abs(o.d - d) <= maxLat) {
        return true;
      }
    }
    for (let i = 0; i < this.orbs.length; i++) {
      const o = this.orbs[i];
      if (!o.collected && o.bandIndex === bandIndex && Math.abs(o.s - s) <= radiusS && Math.abs(o.d - d) <= maxLat) {
        return true;
      }
    }
    for (let i = 0; i < this.snowballs.length; i++) {
      const sb = this.snowballs[i];
      if (sb.bandIndex === bandIndex && Math.abs(sb.targetS - s) <= radiusS && Math.abs(sb.targetD - d) <= maxLat) {
        return true;
      }
    }
    for (let i = 0; i < this.critters.length; i++) {
      const c = this.critters[i];
      if (!c.thrown && c.bandIndex === bandIndex && Math.abs(c.targetS - s) <= radiusS && Math.abs(c.targetD - d) <= maxLat) {
        return true;
      }
    }
    return false;
  }

  private startHostRibbonAtHeadOrb(
    headOrb: SharedOrbSpawn,
    usableHalf: number,
    features: AudioFeatures,
    options?: IceUpdateOptions
  ): void {
    const ribbonId = this.nextRibbonId++;
    const pan = features.bandPansArray[headOrb.bandIndex] ?? 0;
    const nextS = headOrb.s + RIBBON_STEP_S;
    const upcomingSame = this.findUpcomingSameColorOrb(
      headOrb.bandIndex,
      headOrb.s + 0.5,
      headOrb.s + 34
    );
    const targetD = upcomingSame
      ? upcomingSame.d
      : this.computeSustainedBandLaneD(headOrb.bandIndex, nextS, pan, usableHalf);
    const maxStepD = RIBBON_STEP_S * 0.28;
    const nextD = THREE.MathUtils.clamp(
      headOrb.d + THREE.MathUtils.clamp(targetD - headOrb.d, -maxStepD, maxStepD),
      -usableHalf,
      usableHalf
    );

    const initialPoints: HoldRibbonPoint[] = [
      { s: headOrb.s, d: headOrb.d },
      { s: nextS, d: nextD },
    ];
    const ribbon = this.createHoldRibbon(
      ribbonId,
      headOrb.id,
      headOrb.bandIndex,
      headOrb.chorusFactor,
      initialPoints,
      false
    );
    ribbon.lastBroadcastPointCount = initialPoints.length;
    this.holdRibbons.push(ribbon);
    this.growingRibbonByBand[headOrb.bandIndex] = ribbon;
    this.enforceRibbonCap();

    options?.onSpawnRibbon?.({
      id: ribbonId,
      headOrbId: headOrb.id,
      bandIndex: headOrb.bandIndex,
      chorusFactor: headOrb.chorusFactor,
      points: initialPoints.map((p) => ({ s: p.s, d: p.d })),
      sealed: false,
    });
  }

  private createHoldRibbon(
    id: number,
    headOrbId: number,
    bandIndex: number,
    chorusFactor: number,
    initialPoints: readonly HoldRibbonPoint[],
    sealed: boolean
  ): HoldRibbon {
    const band = RAINBOW_BANDS[bandIndex] ?? RAINBOW_BANDS[0];
    const maxVerts = MAX_RIBBON_RENDER_SAMPLES * 2;
    const maxIndices = (MAX_RIBBON_RENDER_SAMPLES - 1) * 6;

    const positions = new Float32Array(maxVerts * 3);
    const uvs = new Float32Array(maxVerts * 2);
    const indices = new Uint16Array(maxIndices);
    let idxPtr = 0;
    for (let i = 0; i < MAX_RIBBON_RENDER_SAMPLES - 1; i++) {
      const a = i * 2;
      const b = a + 2;
      indices[idxPtr++] = a;
      indices[idxPtr++] = a + 1;
      indices[idxPtr++] = b;
      indices[idxPtr++] = a + 1;
      indices[idxPtr++] = b + 1;
      indices[idxPtr++] = b;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.setDrawRange(0, 0);

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: {
        uTime: { value: 0 },
        uColor: { value: new THREE.Color(band.hex) },
        uCoreColor: { value: new THREE.Color(band.coreHex) },
        uActivationFlash: { value: 0 },
        uRevealDist: { value: 0 },
        uVanish: { value: 1 },
        uRibbonLength: { value: 2 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uColor;
        uniform vec3 uCoreColor;
        uniform float uActivationFlash;
        uniform float uRevealDist;
        uniform float uVanish;
        uniform float uRibbonLength;

        varying vec2 vUv;

        void main() {
          // Smoothly narrows as it vanishes when the player leaves the rail
          float halfFrac = 0.94 * mix(0.35, 1.0, uVanish);
          float centered = abs(vUv.x - 0.5) * 2.0;
          float edgeDist = clamp(centered / max(0.05, halfFrac), 0.0, 1.2);

          // Screen-space derivative anti-aliasing keeps edges silky smooth at all grazing angles
          float aa = max(0.06, fwidth(edgeDist) * 1.75);
          float outerMask = 1.0 - smoothstep(0.52 - aa, 0.96 + aa * 0.25, edgeDist);
          float softBody = pow(clamp(1.0 - edgeDist, 0.0, 1.0), 1.55);
          float edgeRail =
            smoothstep(0.42 - aa, 0.64, edgeDist) *
            (1.0 - smoothstep(0.68, 0.92 + aa * 0.25, edgeDist));
          float core = exp(-edgeDist * edgeDist * 5.2);

          // Soft rounded head & tail caps along length (vUv.y is meters from start)
          float headFade = smoothstep(0.0, 1.4 + centered * 0.6, vUv.y);
          float tailFade = smoothstep(0.0, 2.6 + centered * 0.85, max(0.0, uRibbonLength - vUv.y));
          // Forward unroll reveal sweep when the star orb is collected
          float revealMask = 1.0 - smoothstep(uRevealDist - 3.8, uRevealDist + 0.6, vUv.y);
          float revealWave =
            exp(-pow((vUv.y - uRevealDist) * 0.45, 2.0)) *
            smoothstep(uRevealDist + 2.2, uRevealDist - 0.5, vUv.y) *
            smoothstep(uRibbonLength + 2.0, uRibbonLength - 1.5, uRevealDist);
          float lengthMask = headFade * tailFade * revealMask;

          // Luminous HDR speed-boost rail with smooth forward chevrons & bloom core
          float chevronPhase = fract(vUv.y * 0.22 - uTime * 3.1 - centered * 0.72);
          float chevron = smoothstep(0.0, 0.20, chevronPhase) * (1.0 - smoothstep(0.20, 0.48, chevronPhase));
          float shimmer = 0.88 + 0.12 * sin(vUv.y * 0.85 - uTime * 6.2);
          vec3 col =
            uColor * (1.32 * shimmer) +
            uCoreColor * (
              core * 1.12 +
              chevron * 0.8 +
              edgeRail * 0.42 +
              uActivationFlash * 1.35 +
              revealWave * 1.45
            );
          float alpha =
            (softBody * 0.56 + core * 0.36 + chevron * 0.18 + edgeRail * 0.2 + revealWave * 0.35) *
            outerMask *
            lengthMask *
            (uVanish * uVanish);

          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.94));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    mesh.position.y = RIBBON_Y_ACTIVE;
    // Inactive trails stay completely hidden until the player collects their star orb
    mesh.visible = false;
    this.group.add(mesh);

    const pts = initialPoints.slice(0, MAX_RIBBON_POINTS).map((p) => ({
      s: p.s,
      d: p.d,
    }));

    const ribbon: HoldRibbon = {
      id,
      headOrbId,
      bandIndex,
      chorusFactor,
      points: pts,
      sealed,
      state: 'inactive',
      activeBlend: 0,
      activationFlash: 0,
      revealDist: 0,
      vanishing: false,
      vanishBlend: 1,
      offRailTimer: 0,
      age: 0,
      lastBroadcastPointCount: pts.length,
      geometry,
      positions,
      uvs,
      indices,
      material,
      mesh,
      dirty: true,
    };

    this.registerTrailHeadOrb(headOrbId);
    this.rebuildHoldRibbonGeometry(ribbon);
    return ribbon;
  }

  private mergeRibbonPoints(
    ribbon: HoldRibbon,
    newPoints: readonly HoldRibbonPoint[],
    sealed: boolean
  ): void {
    let lastS =
      ribbon.points.length > 0
        ? ribbon.points[ribbon.points.length - 1].s
        : Number.NEGATIVE_INFINITY;
    for (const pt of newPoints) {
      if (ribbon.points.length >= MAX_RIBBON_POINTS) break;
      if (pt.s > lastS + 0.05) {
        ribbon.points.push({ s: pt.s, d: pt.d });
        lastS = pt.s;
        ribbon.dirty = true;
      }
    }
    if (sealed) {
      ribbon.sealed = true;
    }
  }

  private activateRibbonForHeadOrb(
    orbId: number,
    previousActiveRibbon: HoldRibbon | null = null
  ): HoldRibbon | null {
    for (const ribbon of this.holdRibbons) {
      if (ribbon.headOrbId === orbId && ribbon.state === 'inactive' && !ribbon.vanishing) {
        if (previousActiveRibbon && previousActiveRibbon.id !== ribbon.id) {
          previousActiveRibbon.state = 'extinguished';
          previousActiveRibbon.vanishing = true;
        }
        ribbon.state = 'active';
        ribbon.activeBlend = 1.0;
        ribbon.activationFlash = 1.0;
        ribbon.revealDist = 4.0;
        ribbon.offRailTimer = 0;
        ribbon.mesh.visible = true;
        ribbon.material.uniforms.uRevealDist.value = ribbon.revealDist;
        this.activeRibbonId = ribbon.id;
        return ribbon;
      }
    }
    return null;
  }

  private rebuildHoldRibbonGeometry(ribbon: HoldRibbon): void {
    const count = ribbon.points.length;
    if (count < 2) {
      ribbon.geometry.setDrawRange(0, 0);
      ribbon.dirty = false;
      return;
    }

    const startS = ribbon.points[0].s;
    const endS = ribbon.points[count - 1].s;
    ribbon.material.uniforms.uRibbonLength.value = Math.max(1, endS - startS);

    // Subdivide control points with Catmull-Rom cubic interpolation for silky-smooth curves
    const centerX: number[] = [];
    const centerZ: number[] = [];
    const fallbackRx: number[] = [];
    const fallbackRz: number[] = [];
    const dists: number[] = [];

    for (let i = 0; i < count - 1; i++) {
      const p0 = ribbon.points[Math.max(0, i - 1)];
      const p1 = ribbon.points[i];
      const p2 = ribbon.points[i + 1];
      const p3 = ribbon.points[Math.min(count - 1, i + 2)];
      const subSteps = i === count - 2 ? RIBBON_SUBDIV : RIBBON_SUBDIV - 1;

      for (let sub = 0; sub <= subSteps; sub++) {
        if (centerX.length >= MAX_RIBBON_RENDER_SAMPLES) break;
        const t = sub / RIBBON_SUBDIV;
        const s = p1.s + (p2.s - p1.s) * t;
        const d = catmullRom(p0.d, p1.d, p2.d, p3.d, t);
        const sample = this.spline.sample(s, ribbon.chorusFactor, this.scratchSample);
        centerX.push(sample.x + sample.rx * d);
        centerZ.push(sample.z + sample.rz * d);
        fallbackRx.push(sample.rx);
        fallbackRz.push(sample.rz);
        dists.push(s - startS);
      }
    }

    const sampleCount = centerX.length;
    if (sampleCount < 2) {
      ribbon.geometry.setDrawRange(0, 0);
      ribbon.dirty = false;
      return;
    }

    // Build uniform-width quad strip using true path-perpendicular normals along XZ
    const hw = RIBBON_MAX_HALF_WIDTH;
    for (let i = 0; i < sampleCount; i++) {
      const prevIdx = Math.max(0, i - 1);
      const nextIdx = Math.min(sampleCount - 1, i + 1);
      const tx = centerX[nextIdx] - centerX[prevIdx];
      const tz = centerZ[nextIdx] - centerZ[prevIdx];
      const tLen = Math.hypot(tx, tz);
      let nx: number;
      let nz: number;
      if (tLen > 1e-4) {
        nx = -tz / tLen;
        nz = tx / tLen;
        // Keep consistent right-hand orientation matching river sample.rx/rz
        if (nx * fallbackRx[i] + nz * fallbackRz[i] < 0) {
          nx = -nx;
          nz = -nz;
        }
      } else {
        nx = fallbackRx[i];
        nz = fallbackRz[i];
      }

      const cx = centerX[i];
      const cz = centerZ[i];
      const distFromStart = dists[i];

      const vLeft = i * 2;
      ribbon.positions[vLeft * 3] = cx - nx * hw;
      ribbon.positions[vLeft * 3 + 1] = 0;
      ribbon.positions[vLeft * 3 + 2] = cz - nz * hw;
      ribbon.uvs[vLeft * 2] = 0;
      ribbon.uvs[vLeft * 2 + 1] = distFromStart;

      const vRight = vLeft + 1;
      ribbon.positions[vRight * 3] = cx + nx * hw;
      ribbon.positions[vRight * 3 + 1] = 0;
      ribbon.positions[vRight * 3 + 2] = cz + nz * hw;
      ribbon.uvs[vRight * 2] = 1;
      ribbon.uvs[vRight * 2 + 1] = distFromStart;
    }

    ribbon.geometry.attributes.position.needsUpdate = true;
    ribbon.geometry.attributes.uv.needsUpdate = true;
    ribbon.geometry.setDrawRange(0, (sampleCount - 1) * 6);
    ribbon.dirty = false;
  }

  private updateHoldRibbonVisuals(dt: number, minRetainS: number): void {
    const time = performance.now() * 0.001;
    const activeAlphaUp = 1 - Math.exp(-dt * 18);
    const activeAlphaDown = 1 - Math.exp(-dt * 9);

    for (let i = this.holdRibbons.length - 1; i >= 0; i--) {
      const r = this.holdRibbons[i];
      const endS = r.points[r.points.length - 1]?.s ?? 0;

      if (r.vanishing) {
        r.vanishBlend = Math.max(0, r.vanishBlend - dt * 4.5);
      }

      if (endS < minRetainS || (r.vanishing && r.vanishBlend <= 0.005)) {
        if (this.growingRibbonByBand[r.bandIndex] === r) {
          this.growingRibbonByBand[r.bandIndex] = null;
        }
        if (this.activeRibbonId === r.id) {
          this.activeRibbonId = -1;
        }
        this.disposeRibbon(r);
        this.holdRibbons.splice(i, 1);
        continue;
      }

      if (r.dirty) {
        this.rebuildHoldRibbonGeometry(r);
      }

      r.age += dt;
      if (r.state === 'inactive') {
        r.mesh.visible = false;
        continue;
      }

      r.mesh.visible = true;
      const startS = r.points[0]?.s ?? 0;
      const ribbonLen = Math.max(2, endS - startS);
      r.revealDist = Math.min(ribbonLen + 6.0, r.revealDist + dt * RIBBON_REVEAL_SPEED);
      const targetActive = r.state === 'active' ? 1 : 0;
      const blendAlpha = targetActive > r.activeBlend ? activeAlphaUp : activeAlphaDown;
      r.activeBlend += (targetActive - r.activeBlend) * blendAlpha;
      if (Math.abs(targetActive - r.activeBlend) < 0.003) {
        r.activeBlend = targetActive;
      }
      r.activationFlash = Math.max(0, r.activationFlash - dt * 3.2);

      r.material.uniforms.uTime.value = time;
      r.material.uniforms.uActivationFlash.value = r.activationFlash;
      r.material.uniforms.uRevealDist.value = r.revealDist;
      r.material.uniforms.uVanish.value = r.vanishBlend;
    }
  }

  private enforceRibbonCap(): void {
    while (this.holdRibbons.length > MAX_HOLD_RIBBONS) {
      let evictIdx = 0;
      let minEndS = Number.POSITIVE_INFINITY;
      for (let i = 0; i < this.holdRibbons.length; i++) {
        const r = this.holdRibbons[i];
        if (r.id === this.activeRibbonId) continue;
        const endS = r.points[r.points.length - 1]?.s ?? 0;
        if (endS < minEndS) {
          minEndS = endS;
          evictIdx = i;
        }
      }
      const evicted = this.holdRibbons[evictIdx];
      if (this.growingRibbonByBand[evicted.bandIndex] === evicted) {
        this.growingRibbonByBand[evicted.bandIndex] = null;
      }
      this.disposeRibbon(evicted);
      this.holdRibbons.splice(evictIdx, 1);
    }
  }

  private disposeRibbon(ribbon: HoldRibbon): void {
    this.group.remove(ribbon.mesh);
    ribbon.geometry.dispose();
    ribbon.material.dispose();
  }
}
