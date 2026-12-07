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
import { SharedOrbSpawn } from '../net/protocol';
import { preloadRiggedAnimalTemplate } from './ModelLibrary';
import { ProceduralTextureSet } from './ProceduralTextures';
import { RiverSpline, SplineSample } from './RiverSpline';
import { FrontTreeAnchor } from './RiverTrack';

export interface OrbCollectionEvent {
  id: number;
  bandIndex: number;
  s: number;
  d: number;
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
  flameAccum: number;
  group: THREE.Group;
  orbMesh: THREE.Mesh;
  haloMesh: THREE.Mesh;
}

interface FlameParticle {
  active: boolean;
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
  private readonly removedOrbIds = new Set<number>();

  private nextId = 1;
  private spawnCooldown = 0;
  private lastSpawnS = 0;
  private waveCounter = 0;

  // Shared orb & snowball geometries — orb & ground ring sized 1:1 to ORB_HITBOX_RADIUS
  private readonly snowballGeo = new THREE.IcosahedronGeometry(0.26, 1);
  private readonly orbOuterGeo = new THREE.SphereGeometry(0.61, 22, 16);
  private readonly orbCoreGeo = new THREE.OctahedronGeometry(0.29, 0);
  private readonly ornamentHangerGeo = createOrnamentHangerGeometry();
  private readonly ornamentHangerMat = new THREE.MeshStandardMaterial({
    color: 0xf6cf65,
    emissive: 0x7c5310,
    emissiveIntensity: 0.42,
    roughness: 0.28,
    metalness: 0.58,
    flatShading: true,
  });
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
            varying vec3 vNormalView;
            varying vec3 vViewPos;
            void main() {
              vec3 n = normalize(vNormalView);
              vec3 v = normalize(vViewPos);
              float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
              float fresnel = pow(1.0 - ndotv, 1.85);
              float coreSheen = pow(ndotv, 2.2) * 0.25;
              vec3 col = mix(uColor * 1.15, uCoreColor * 1.9, pow(fresnel, 1.5)) + uColor * coreSheen;
              float alpha = clamp(0.28 + fresnel * 0.85, 0.0, 1.0);
              gl_FragColor = vec4(col, alpha);
            }
          `,
        })
      );
      this.orbCoreMats.push(
        new THREE.MeshBasicMaterial({
          color: band.coreHex,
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

    for (let i = 0; i < MAX_FLAME_PARTICLES; i++) {
      this.flamePool[i].active = false;
      this.flamePositions[i * 3 + 1] = -999;
    }
    this.flameGeo.attributes.position.needsUpdate = true;

    this.spawnCooldown = 0;
    this.lastSpawnS = 0;
    this.waveCounter = 0;
    this.nextId = 1;
    this.removedOrbIds.clear();
  }

  getActiveOrbCount(): number {
    return this.orbs.length;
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

    const lookaheadDist = THREE.MathUtils.clamp(
      spawnAnchorSpeed * lookaheadSec + spawnLeadExtraDist,
      28,
      120
    );

    // Guard against stale lastSpawnS if a far-ahead pack leader disconnected
    if (this.lastSpawnS > spawnAnchorS + lookaheadDist + 40) {
      this.lastSpawnS = spawnAnchorS + lookaheadDist - 3.4;
    }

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
              desiredDs.push(normalizedLat * usableHalf);
            }
          }
        }

        const resolvedDs = spreadConcurrentLanes(
          desiredDs,
          usableHalf,
          MIN_ORB_LATERAL_GAP
        );

        const spawnedBatch: SharedOrbSpawn[] = [];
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
          spawnedBatch.push({
            id: orbId,
            bandIndex,
            s: baseTargetS,
            d: resolvedDs[i],
            chorusFactor,
            treeSOffset,
          });
        }

        if (spawnedBatch.length > 0) {
          options?.onSpawnOrbs?.(spawnedBatch);
        }

        this.lastSpawnS = baseTargetS;
        this.waveCounter++;
        this.spawnCooldown = features.isChorusSurge
          ? MIN_SPAWN_INTERVAL_SEC * 0.85
          : MIN_SPAWN_INTERVAL_SEC;
      }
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
    this.updateFlameParticles(dt);
  }

  /**
   * Exact swept intersection check between the skater's trail footprint
   * (twin trails + space between them in regular stance; single center trail when tucking)
   * and each orb's exact ground hitbox circle (`ORB_HITBOX_RADIUS`).
   */
  collectOrbsAt(
    skaterS: number,
    skaterD: number,
    prevS = skaterS,
    prevD = skaterD,
    bladeHalfSpan = REGULAR_STANCE_HALF_WIDTH,
    prevBladeHalfSpan = bladeHalfSpan
  ): OrbCollectionEvent[] {
    const collected: OrbCollectionEvent[] = [];
    const w0 = prevBladeHalfSpan + TUCK_TRAIL_HALF_WIDTH;
    const w1 = bladeHalfSpan + TUCK_TRAIL_HALF_WIDTH;
    const minS = Math.min(prevS, skaterS) - ORB_HITBOX_RADIUS;
    const maxS = Math.max(prevS, skaterS) + ORB_HITBOX_RADIUS;

    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const orb = this.orbs[i];
      if (orb.collected) continue;

      if (orb.s < minS || orb.s > maxS) continue;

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
        collected.push({
          id: orb.id,
          bandIndex: orb.bandIndex,
          s: orb.s,
          d: orb.d,
        });

        this.spawnBurst(
          orb.group.position.x,
          orb.group.position.y + 0.78,
          orb.group.position.z,
          orb.bandIndex,
          24
        );

        this.group.remove(orb.group);
        this.orbs.splice(i, 1);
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

      if (Math.random() < 0.65) {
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

    const orbMesh = new THREE.Mesh(this.orbOuterGeo, this.orbOuterMats[bandIndex]);
    orbMesh.position.y = 0.78;

    const coreMesh = new THREE.Mesh(this.orbCoreGeo, this.orbCoreMats[bandIndex]);
    orbMesh.add(coreMesh);

    const hangerMesh = new THREE.Mesh(
      this.ornamentHangerGeo,
      this.ornamentHangerMat
    );
    orbMesh.add(hangerMesh);

    // Exact 1:1 hitbox ground circle (crisp outer ring + subtle translucent inner footprint)
    const haloMesh = new THREE.Mesh(this.haloGeo, this.haloMats[bandIndex]);
    haloMesh.position.y = 0.055;
    const haloFill = new THREE.Mesh(this.haloFillGeo, this.haloFillMats[bandIndex]);
    haloFill.position.y = -0.002;
    haloMesh.add(haloFill);

    orbGroup.add(orbMesh, haloMesh);
    this.group.add(orbGroup);

    this.spawnBurst(this.scratchVec.x, 0.6, this.scratchVec.z, bandIndex, 10);

    this.orbs.push({
      id: orbId,
      bandIndex,
      s,
      d,
      age: 0,
      collected: false,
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
      orb.orbMesh.position.y = 0.78 + bob;
      orb.orbMesh.scale.setScalar(0.35 + 0.65 * pop);
      orb.orbMesh.rotation.y += dt * 1.8;

      // Keep ground hitbox circle at exact 1.0 scale once popped in so visual edge === hitbox edge
      orb.haloMesh.scale.setScalar(pop);

      if (orb.s > skaterS - 6 && orb.s < skaterS + 115) {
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

    for (let i = 0; i < MAX_FLAME_PARTICLES; i++) {
      const p = this.flamePool[i];
      if (!p.active) continue;
      any = true;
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
}
