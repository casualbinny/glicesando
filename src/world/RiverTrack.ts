import * as THREE from 'three';
import { RAINBOW_BANDS } from '../audio/BandPalette';
import {
  PINE_TIERS,
  createDetailedPineTrunkGeometry,
  createDetailedSnowPineFoliageGeometry,
  createFallenLogGeometry,
  createLanternGlobeGeometry,
  createLanternPostStructureGeometry,
  createShoreIceShelfGeometry,
  createSnowCappedBoulderGeometry,
  createSnowShrubGeometry,
} from './EnvironmentAssets';
import { RiverSpline, SplineSample } from './RiverSpline';
import { ProceduralTextureSet } from './ProceduralTextures';
import { loadInstancedProp, PropAssetId } from './ModelLibrary';
import { mulberry32 } from './prng';

export interface MoonBoostVisual {
  mode: 0 | 1 | 2; // 0 = normal, 1 = single color, 2 = rainbow
  bandIndex?: number; // 0=Red, 1=Orange, 2=Yellow, 3=Green, 4=Blue, 5=Purple, 6=Pink
  colorHex: number;
  strength: number; // 0..1+ (grows when stacking)
  instant?: boolean;
}

export interface FrontTreeAnchor {
  s: number;
  lateralDist: number;
  side: -1 | 1;
  x: number;
  groundY: number;
  z: number;
  rx: number;
  rz: number;
  scaleXZ: number;
  scaleY: number;
}

const WINDOW_STEP = 2.0;
const WINDOW_ROWS = 176; // 350m visible window (-110m behind to +240m ahead) for clean rear-view camera
const BANK_PROFILE_STEPS = 7; // 7 vertices per bank side -> 6 strips

const TREE_SPACING = 3.0;
const MAX_TREES = 900;
const MAX_BOULDERS = 220;
const MAX_LANTERNS = 58;
const MAX_LOGS = 120;
const MAX_SHRUBS = 340;
const MAX_ICE_SHELVES = 220;
const MAX_CANOPY_SNOW = 360;
const MAX_AMBIENT_SNOW = 900;

export const FOG_COLOR = 0x1d3354;
export const FOG_DENSITY = 0.0044;

function hash2D(a: number, b: number): number {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

/**
 * Creates a spiral garland of 21 glowing Christmas light bulbs wrapping all 5 sculpted tiers
 * of each snow-white pine tree in a randomized festive mix of the 7 rainbow audio bands.
 */
function createPineChristmasLightsGeometry(): THREE.BufferGeometry {
  const tiers = PINE_TIERS;
  const bulbsCount = 21; // 3 bulbs per band x 7 bands

  // Deterministic festive shuffle of all 7 colors so lights are randomly mixed up & down the tree
  const shuffledBands: number[] = [];
  for (let rep = 0; rep < 3; rep++) {
    for (let b = 0; b < 7; b++) {
      shuffledBands.push(b);
    }
  }
  let seed = 4219;
  for (let i = shuffledBands.length - 1; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const tmp = shuffledBands[i];
    shuffledBands[i] = shuffledBands[j];
    shuffledBands[j] = tmp;
  }
  // Avoid identical colors sitting right next to each other along the spiral
  for (let i = 1; i < shuffledBands.length; i++) {
    if (shuffledBands[i] === shuffledBands[i - 1]) {
      const swapIdx = (i + 3) % shuffledBands.length;
      const tmp = shuffledBands[i];
      shuffledBands[i] = shuffledBands[swapIdx];
      shuffledBands[swapIdx] = tmp;
    }
  }

  const bulbGeos: Array<{
    geo: THREE.BufferGeometry;
    bandIdx: number;
    phase: number;
    cx: number;
    cy: number;
    cz: number;
  }> = [];

  for (let i = 0; i < bulbsCount; i++) {
    const t = i / (bulbsCount - 1); // 0 (bottom) -> 1 (top)
    const y = THREE.MathUtils.lerp(1.18, 5.1, t);
    const angle = i * 1.48; // festive spiral wrap around the pine

    // Compute outer cone surface radius at height y across the 5 sculpted tiers
    let coneRadius = 0.25;
    for (const tier of tiers) {
      const bottom = tier.y - tier.height * 0.5;
      const top = tier.y + tier.height * 0.5;
      if (y >= bottom && y <= top) {
        const frac = (y - bottom) / tier.height;
        const rAtY = tier.radius * (1 - frac);
        coneRadius = Math.max(coneRadius, rAtY);
      }
    }

    const r = coneRadius + 0.19;
    const cx = Math.cos(angle) * r;
    const cz = Math.sin(angle) * r;
    const bulb = new THREE.OctahedronGeometry(0.155, 0);
    bulb.translate(cx, y, cz);
    const bandIdx = shuffledBands[i];
    bulbGeos.push({ geo: bulb, bandIdx, phase: i * 0.9, cx, cy: y, cz });
  }

  let totalVerts = 0;
  let totalIndices = 0;
  for (const item of bulbGeos) {
    totalVerts += item.geo.attributes.position.count;
    totalIndices += item.geo.index
      ? item.geo.index.count
      : item.geo.attributes.position.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const bulbCenters = new Float32Array(totalVerts * 3);
  const bandIndices = new Float32Array(totalVerts);
  const phases = new Float32Array(totalVerts);
  const indices = new Uint32Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;
  for (const item of bulbGeos) {
    const pos = item.geo.attributes.position;
    const count = pos.count;
    positions.set(pos.array as Float32Array, vOffset * 3);
    for (let k = 0; k < count; k++) {
      bandIndices[vOffset + k] = item.bandIdx;
      phases[vOffset + k] = item.phase;
      bulbCenters[(vOffset + k) * 3] = item.cx;
      bulbCenters[(vOffset + k) * 3 + 1] = item.cy;
      bulbCenters[(vOffset + k) * 3 + 2] = item.cz;
    }

    if (item.geo.index) {
      const idx = item.geo.index.array;
      for (let k = 0; k < idx.length; k++) {
        indices[iOffset + k] = idx[k] + vOffset;
      }
      iOffset += idx.length;
    } else {
      for (let k = 0; k < count; k++) {
        indices[iOffset + k] = vOffset + k;
      }
      iOffset += count;
    }

    vOffset += count;
    item.geo.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('aBulbCenter', new THREE.BufferAttribute(bulbCenters, 3));
  merged.setAttribute('aBandIndex', new THREE.BufferAttribute(bandIndices, 1));
  merged.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  return merged;
}

/**
 * Builds a crisp 3D faceted 5-pointed Bethlehem Christmas star topper (front & back
 * beveled star pyramids) for instancing atop every pine tree during Yellow & Rainbow combos.
 */
export function createChristmasTreeStarGeometry(): THREE.BufferGeometry {
  const outerR = 0.64;
  const innerR = 0.27;
  const depth = 0.19;
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < 10; i++) {
    const angle = Math.PI * 0.5 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outerR : innerR;
    pts.push([Math.cos(angle) * r, Math.sin(angle) * r]);
  }

  const positions: number[] = [];
  const radialRatios: number[] = [];

  // Front face (z = +depth) and back face (z = -depth)
  for (let i = 0; i < 10; i++) {
    const next = (i + 1) % 10;
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[next];
    const r0 = i % 2 === 0 ? 1.0 : 0.42;
    const r1 = next % 2 === 0 ? 1.0 : 0.42;

    // Front triangle (CCW)
    positions.push(0, 0, depth, x0, y0, 0, x1, y1, 0);
    radialRatios.push(0.0, r0, r1);

    // Back triangle (CCW when viewed from -Z)
    positions.push(0, 0, -depth, x1, y1, 0, x0, y0, 0);
    radialRatios.push(0.0, r1, r0);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aRadial', new THREE.Float32BufferAttribute(radialRatios, 1));
  geo.computeVertexNormals();
  return geo;
}

interface CanopySnowParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
}

export class RiverTrack {
  readonly group = new THREE.Group();

  private readonly spline: RiverSpline;
  private readonly textures: ProceduralTextureSet;

  private readonly skyMesh: THREE.Mesh;
  private readonly waterGeometry: THREE.BufferGeometry;
  private readonly waterMaterial: THREE.ShaderMaterial;
  private readonly waterMesh: THREE.Mesh;

  private readonly leftBankGeo: THREE.BufferGeometry;
  private readonly rightBankGeo: THREE.BufferGeometry;
  private readonly leftBankMesh: THREE.Mesh;
  private readonly rightBankMesh: THREE.Mesh;
  private readonly bankMat: THREE.MeshPhysicalMaterial;
  private readonly foliageMat: THREE.MeshStandardMaterial;
  private readonly boulderMat: THREE.MeshStandardMaterial;
  private readonly shrubMat: THREE.MeshStandardMaterial;

  private readonly pineFoliageMesh: THREE.InstancedMesh;
  private readonly pineLightsMesh: THREE.InstancedMesh;
  private readonly pineLightsMaterial: THREE.ShaderMaterial;
  private readonly pineStarsMesh: THREE.InstancedMesh;
  private readonly pineStarsMaterial: THREE.ShaderMaterial;
  private readonly pineTrunkMesh: THREE.InstancedMesh;
  private readonly boulderMesh: THREE.InstancedMesh;
  private readonly lanternPostMesh: THREE.InstancedMesh;
  private readonly lanternGlowMesh: THREE.InstancedMesh;
  private readonly fallenLogMesh: THREE.InstancedMesh;
  private readonly shrubMesh: THREE.InstancedMesh;
  private readonly iceShelfMesh: THREE.InstancedMesh;
  private readonly smoothedBandLevels = new Float32Array(7);

  // Textured GLB instanced environment props (loaded asynchronously over procedural fallbacks)
  private glbTreeMeshes: THREE.InstancedMesh[] = [];
  private glbRockMeshes: THREE.InstancedMesh[] = [];
  private glbLogMeshes: THREE.InstancedMesh[] = [];
  private glbShrubMeshes: THREE.InstancedMesh[] = [];
  private glbIceShelfMeshes: THREE.InstancedMesh[] = [];
  private glbLanternMesh: THREE.InstancedMesh | null = null;
  private lastForestSkaterS = 0;
  private lastForestChorus = 0;

  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly rimLight: THREE.DirectionalLight;

  private readonly canopySnowGeo: THREE.BufferGeometry;
  private readonly canopySnowPositions: Float32Array;
  private readonly canopySnowMat: THREE.PointsMaterial;
  private readonly canopySnowPool: CanopySnowParticle[] = [];
  private canopySnowCursor = 0;

  private readonly ambientSnowGeo: THREE.BufferGeometry;
  private readonly ambientSnowPositions: Float32Array;
  private readonly ambientSnowOffsets: Float32Array;
  private readonly ambientSnowMat: THREE.PointsMaterial;

  // Smooth per-combo atmosphere blend weights [red, orange, yellow, green, blue, purple, pink, rainbow]
  private readonly comboWeights = new Float32Array(8);
  private readonly baseSnowTint = new THREE.Color(0xffffff);
  private readonly pinkSnowGroundTint = new THREE.Color(0xffd2ea);
  private readonly pinkSnowFlakeColor = new THREE.Color(0xff79c4);
  private readonly whiteSnowFlakeColor = new THREE.Color(0xeaf4ff);
  private readonly baseSunColor = new THREE.Color(0xeaf5ff);
  private readonly baseRimColor = new THREE.Color(0x88d8ff);
  private readonly baseHemiSky = new THREE.Color(0x9ec8f2);
  private readonly scratchLightColor = new THREE.Color();

  private bassShakeIntensity = 0;
  private bassShakePhase = 0;
  private lastWindowStart = Number.NaN;
  private lastChorusFactor = -1;
  private riverSeed = 0;
  private seedOffsetA = 0;
  private seedOffsetB = 0;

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
    halfWidth: 10,
  };
  private readonly scratchMat = new THREE.Matrix4();
  private readonly scratchPos = new THREE.Vector3();
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchScale = new THREE.Vector3();
  private readonly scratchEuler = new THREE.Euler();
  private readonly bandColors: THREE.Color[] = RAINBOW_BANDS.map(
    (b) => new THREE.Color(b.hex)
  );
  private readonly currentMoonColor = new THREE.Color(0xd8ebff);
  private readonly targetMoonColor = new THREE.Color(0xd8ebff);
  private currentMoonStrength = 0;

  constructor(
    spline: RiverSpline,
    textures: ProceduralTextureSet,
    scene: THREE.Scene,
    riverSeed = 0
  ) {
    this.spline = spline;
    this.textures = textures;
    this.configureSeed(riverSeed);

    // Lighting tailored for crisp faceted low-poly skaters, snowdrifts & moonlit frozen ice
    this.hemiLight = new THREE.HemisphereLight(0x9ec8f2, 0x15253d, 1.08);
    this.group.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xeaf5ff, 2.15);
    this.sunLight.position.set(-40, 28, -90);
    this.group.add(this.sunLight);
    this.group.add(this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight(0x88d8ff, 1.15);
    this.rimLight.position.set(35, 22, 30);
    this.group.add(this.rimLight);
    this.group.add(this.rimLight.target);

    // Nordic winter night sky dome:
    // Default = Crescent Moon + Stars (no aurora)
    // Red     = Clean Full Red Blood Moon (no inner circles)
    // Orange  = Cinematic Lunar Eclipse (soft umbra + glowing copper-amber rim & corona)
    // Yellow  = Warm Golden Crescent Sky (+ Glowing Golden Stars atop all Christmas trees)
    // Green   = Multi-curtain Waving Aurora Borealis
    // Blue    = Radiant Full Blue Moon
    // Purple  = Deep Cosmic Starry Sky + Purple Meteor Showers
    // Pink    = Rose-Blushed Sky (+ Pink Snowfall & Pink-Tinted Snow)
    // Rainbow = ALL effects combined + Moon cycling Red Moon -> Blue Moon -> Orange Lunar Eclipse
    const skyGeo = new THREE.SphereGeometry(480, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uHorizonColor: { value: new THREE.Color(FOG_COLOR) },
        uMidColor: { value: new THREE.Color(0x112444) },
        uZenithColor: { value: new THREE.Color(0x060d1f) },
        uMoonDir: { value: new THREE.Vector3(-0.22, 0.30, -0.928).normalize() },
        uBoostMode: { value: 0 },
        uBoostColor: { value: new THREE.Color(0xd8ebff) },
        uBoostStrength: { value: 0 },
        uRedW: { value: 0 },
        uOrangeW: { value: 0 },
        uYellowW: { value: 0 },
        uGreenW: { value: 0 },
        uBlueW: { value: 0 },
        uPurpleW: { value: 0 },
        uPinkW: { value: 0 },
        uRainbowW: { value: 0 },
        uMountainTex: { value: null as THREE.Texture | null },
        uHasMountainTex: { value: 0 },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDir;
        uniform float uTime;
        uniform vec3 uHorizonColor;
        uniform vec3 uMidColor;
        uniform vec3 uZenithColor;
        uniform vec3 uMoonDir;
        uniform float uBoostMode;
        uniform vec3 uBoostColor;
        uniform float uBoostStrength;
        uniform float uRedW;
        uniform float uOrangeW;
        uniform float uYellowW;
        uniform float uGreenW;
        uniform float uBlueW;
        uniform float uPurpleW;
        uniform float uPinkW;
        uniform float uRainbowW;
        uniform sampler2D uMountainTex;
        uniform float uHasMountainTex;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        float noise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash(i);
          float b = hash(i + vec2(1.0, 0.0));
          float c = hash(i + vec2(0.0, 1.0));
          float d = hash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float fbm(vec2 p) {
          float v = 0.0;
          float amp = 0.5;
          for (int i = 0; i < 4; i++) {
            v += amp * noise2(p);
            p *= 2.03;
            amp *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 dir = normalize(vDir);
          float h = clamp(dir.y, 0.0, 1.0);

          // Base polar night sky gradient subtly tinted by active combo atmosphere
          vec3 horizon = uHorizonColor;
          vec3 mid = uMidColor;
          vec3 zenith = uZenithColor;

          horizon = mix(horizon, vec3(0.28, 0.07, 0.11), uRedW * 0.65);
          mid     = mix(mid,     vec3(0.16, 0.03, 0.06), uRedW * 0.72);
          zenith  = mix(zenith,  vec3(0.06, 0.01, 0.025), uRedW * 0.78);

          horizon = mix(horizon, vec3(0.26, 0.13, 0.09), uOrangeW * 0.55);
          mid     = mix(mid,     vec3(0.11, 0.07, 0.13), uOrangeW * 0.55);

          horizon = mix(horizon, vec3(0.19, 0.19, 0.22), uYellowW * 0.45);
          mid     = mix(mid,     vec3(0.08, 0.11, 0.21), uYellowW * 0.40);

          horizon = mix(horizon, vec3(0.10, 0.28, 0.32), uGreenW * 0.45);
          mid     = mix(mid,     vec3(0.05, 0.16, 0.24), uGreenW * 0.50);

          horizon = mix(horizon, vec3(0.10, 0.25, 0.48), uBlueW * 0.60);
          mid     = mix(mid,     vec3(0.05, 0.15, 0.36), uBlueW * 0.65);

          horizon = mix(horizon, vec3(0.14, 0.10, 0.26), uPurpleW * 0.68);
          mid     = mix(mid,     vec3(0.07, 0.05, 0.18), uPurpleW * 0.75);
          zenith  = mix(zenith,  vec3(0.03, 0.02, 0.09), uPurpleW * 0.85);

          horizon = mix(horizon, vec3(0.32, 0.19, 0.30), uPinkW * 0.52);
          mid     = mix(mid,     vec3(0.16, 0.12, 0.26), uPinkW * 0.42);

          vec3 col = mix(horizon, mid, smoothstep(0.0, 0.26, h));
          col = mix(col, zenith, smoothstep(0.22, 0.82, h));

          float az = atan(dir.x, -dir.z);

          // ===================================================================
          // Crisp Round Twinkling Starfield (always visible in the night sky)
          // ===================================================================
          if (h > 0.07) {
            vec2 starGrid = dir.xz / max(dir.y + 0.38, 0.25) * 64.0;
            vec2 cell = floor(starGrid);
            vec2 f = fract(starGrid) - 0.5;
            float starVal = hash(cell);
            float starThreshold = mix(0.942, 0.885, clamp(uPurpleW + uYellowW * 0.35 + uRainbowW * 0.4, 0.0, 1.0));
            if (starVal > starThreshold) {
              vec2 jitter = vec2(hash(cell + 17.3) - 0.5, hash(cell + 41.7) - 0.5) * 0.55;
              float d = length(f - jitter);
              float pinpoint = smoothstep(0.115, 0.015, d);
              float twinkle = 0.62 + 0.38 * sin(uTime * 2.2 + starVal * 120.0);
              vec3 starTint = mix(vec3(0.84, 0.93, 1.0), vec3(0.95, 0.84, 1.0), uPurpleW);
              starTint = mix(starTint, vec3(1.0, 0.95, 0.75), uYellowW * 0.6);
              col += starTint * pinpoint * twinkle * smoothstep(0.07, 0.32, h) * (1.15 + uPurpleW * 0.45);
            }
          }

          // ===================================================================
          // PURPLE COMBO (& Rainbow): Vivid Purple Meteor Showers across the sky
          // ===================================================================
          float meteorWeight = clamp(uPurpleW + uRainbowW, 0.0, 1.0);
          if (meteorWeight > 0.01 && h > 0.06) {
            // Subtle deep-violet cosmic glow behind the meteor shower
            float cosmosEnv = smoothstep(0.08, 0.45, h) * (1.0 - smoothstep(0.55, 0.92, h));
            float cosmosCloud = fbm(vec2(az * 2.2 + uTime * 0.015, h * 4.5));
            col += vec3(0.24, 0.09, 0.48) * cosmosCloud * cosmosEnv * 0.42 * uPurpleW;

            // Diagonal shooting-star coordinate frame (tilted ~32 deg downward-right)
            vec2 skyAng = vec2(az, h);
            float mc = 0.848;
            float ms = 0.530;
            vec2 rotUv = vec2(skyAng.x * mc - skyAng.y * ms, skyAng.x * ms + skyAng.y * mc);
            vec3 meteorCol = vec3(0.0);

            for (int layer = 0; layer < 3; layer++) {
              float fl = float(layer);
              vec2 gridScale = (layer == 0) ? vec2(3.0, 7.2) : (layer == 1) ? vec2(4.4, 10.0) : vec2(2.3, 5.4);
              vec2 gUv = rotUv * gridScale + vec2(fl * 13.7, fl * 7.3);
              vec2 cellId = floor(gUv);
              vec2 cellF = fract(gUv);

              float rnd = hash(cellId + fl * 37.1);
              if (rnd > 0.34) {
                float speed = (0.52 + rnd * 0.52) * (1.0 + fl * 0.22);
                float phase = fract(uTime * speed + rnd * 19.3);
                float life = smoothstep(0.0, 0.06, phase) * (1.0 - smoothstep(0.32, 0.54, phase));
                if (life > 0.01) {
                  float yCenter = 0.18 + 0.64 * hash(cellId + vec2(11.3, 29.7));
                  float tailLen = (layer == 2) ? 0.50 : 0.38;
                  // Keep head & full tail cleanly inside the cell so no meteor tail ever clips at a cell edge
                  float headX = mix(tailLen + 0.04, 0.95, phase / 0.54);
                  float dx = headX - cellF.x;
                  float dy = abs(cellF.y - yCenter);

                  float inTail = smoothstep(tailLen, 0.0, dx) * smoothstep(-0.024, 0.005, dx);
                  float cellMask = smoothstep(0.0, 0.08, cellF.x) * smoothstep(1.0, 0.92, cellF.x)
                    * smoothstep(0.0, 0.08, cellF.y) * smoothstep(1.0, 0.92, cellF.y);
                  float tailProgress = clamp(1.0 - dx / tailLen, 0.0, 1.0);
                  float coreWidth = mix(0.008, 0.026, tailProgress);
                  float streakCore = exp(-dy / max(coreWidth * 0.42, 0.004)) * inTail;
                  float streakGlow = exp(-dy / max(coreWidth * 2.1, 0.012)) * inTail;

                  float headDist = length(vec2((cellF.x - headX) * 1.45, (cellF.y - yCenter) * 2.2));
                  float headFlare = exp(-headDist * 28.0);
                  float shimmer = 0.78 + 0.22 * sin(uTime * 22.0 + dx * 42.0 + rnd * 50.0);

                  vec3 headCol = vec3(2.1, 1.7, 2.7);
                  vec3 tailCol = mix(vec3(0.62, 0.16, 1.55), vec3(1.42, 0.56, 2.35), tailProgress);
                  meteorCol += (headCol * headFlare * 1.45 + tailCol * (streakCore * 1.3 + streakGlow * 0.44) * shimmer) * life * cellMask;
                }
              }
            }

            float horizonFade = smoothstep(0.06, 0.20, h);
            col += meteorCol * horizonFade * meteorWeight;
          }

          // ===================================================================
          // GREEN COMBO (& Rainbow): Multi-Curtain Waving Aurora Borealis
          // ===================================================================
          float auroraWeight = clamp(uGreenW + uRainbowW, 0.0, 1.0);
          if (auroraWeight > 0.01 && h > 0.05) {
            // Project onto high-altitude atmospheric canopy for true 3D perspective depth
            vec2 skyP = dir.xz / (h + 0.16);
            vec3 auroraCol = vec3(0.0);

            for (int i = 0; i < 3; i++) {
              float fi = float(i);
              float speed = 0.42 + fi * 0.16;
              float zOff = -1.05 - fi * 0.92;

              // Coupled traveling waves + fbm warp create organic waving silk-curtain folds
              float wave1 = sin(skyP.x * (0.95 + fi * 0.32) + uTime * speed + fi * 2.1) * 0.52;
              float wave2 = sin(skyP.x * (2.05 - fi * 0.24) - uTime * (speed * 0.74) + fi * 1.3) * 0.26;
              float warp = (fbm(vec2(skyP.x * 0.62 + uTime * 0.10, fi * 3.7)) - 0.5) * 0.58;
              float curveZ = zOff + wave1 + wave2 + warp;

              float d = skyP.y - curveZ;
              // Crisp luminous lower hem softening upward into billowing curtains
              float curtain = exp(-abs(d) * (2.5 + fi * 0.65));
              float rayNoise = fbm(vec2(skyP.x * (3.6 + fi * 1.3) + uTime * (0.22 + fi * 0.07), h * 2.8 - uTime * 0.30));
              float rays = smoothstep(0.22, 0.84, rayNoise) * (0.62 + 0.38 * sin(skyP.x * 15.0 + uTime * 1.5 + wave1 * 5.5));

              // Luminous emerald bottom hem -> shimmering cyan-teal mid -> soft violet-magenta crown
              float altT = smoothstep(0.08, 0.52, h);
              vec3 bottomEmerald = vec3(0.10, 1.32, 0.52);
              vec3 midTeal = vec3(0.12, 0.98, 0.88);
              vec3 topViolet = vec3(0.46, 0.28, 0.96);
              vec3 cCol = mix(bottomEmerald, midTeal, smoothstep(0.0, 0.55, altT));
              cCol = mix(cCol, topViolet, smoothstep(0.45, 1.0, altT));

              float heightMask = smoothstep(0.06, 0.20, h) * (1.0 - smoothstep(0.50, 0.88, h));
              float layerW = (i == 0) ? 0.95 : (i == 1) ? 0.68 : 0.46;
              auroraCol += cCol * curtain * (0.45 + 0.95 * rays) * heightMask * layerW;
            }

            col += auroraCol * auroraWeight;
          }

          // ===================================================================
          // CELESTIAL MOON SYSTEM
          // ===================================================================
          float moonDot = max(dot(dir, uMoonDir), 0.0);
          float inFront = step(0.0, dot(dir, uMoonDir));

          if (inFront > 0.5) {
            vec3 moonRight = normalize(cross(vec3(0.0, 1.0, 0.0), uMoonDir));
            vec3 moonUp = cross(uMoonDir, moonRight);
            vec3 mDelta = dir - uMoonDir;
            vec2 mPlane = vec2(dot(mDelta, moonRight), dot(mDelta, moonUp));
            float mDist = length(mPlane);

            // Lunar maria texture in moon-plane coordinates
            vec2 mUv = mPlane * 14.5;
            float maria = 0.82 + 0.18 * sin(mUv.x * 3.1 + sin(mUv.y * 2.7)) * cos(mUv.y * 2.4 - mUv.x);

            // Weight for standard Crescent Moon (Default + Yellow + Green + Purple + Pink)
            float crescentW = clamp(
              1.0 - (uRedW + uOrangeW + uBlueW + uRainbowW),
              0.0,
              1.0
            );

            // 1. DEFAULT / YELLOW / GREEN / PURPLE / PINK: Bold Established Crescent Moon
            // (shadowed half melts seamlessly into the night sky & aurora with zero hard dark cutout)
            if (crescentW > 0.01) {
              float rCres = 0.088;
              float outerDisc = smoothstep(rCres + 0.0028, rCres - 0.0022, mDist);
              vec2 cutOffset = vec2(0.036, 0.022);
              float cutDist = length(mPlane - cutOffset);
              float litCrescent = outerDisc * smoothstep(rCres * 0.85, rCres * 0.94, cutDist);

              vec3 cresTint = vec3(0.97, 0.99, 1.0);
              cresTint = mix(cresTint, vec3(1.0, 0.94, 0.72), uYellowW * 0.55);
              cresTint = mix(cresTint, vec3(0.84, 1.0, 0.92), uGreenW * 0.45);
              cresTint = mix(cresTint, vec3(0.92, 0.84, 1.0), uPurpleW * 0.50);
              cresTint = mix(cresTint, vec3(1.0, 0.88, 0.95), uPinkW * 0.55);

              vec3 haloTint = vec3(0.30, 0.52, 0.84);
              haloTint = mix(haloTint, vec3(0.95, 0.78, 0.25), uYellowW * 0.50);
              haloTint = mix(haloTint, vec3(0.20, 0.75, 0.55), uGreenW * 0.55);
              haloTint = mix(haloTint, vec3(0.62, 0.34, 0.95), uPurpleW * 0.55);
              haloTint = mix(haloTint, vec3(0.95, 0.46, 0.74), uPinkW * 0.65);

              // Soft continuous glow centered slightly toward the lit crescent (never punches a black hole!)
              float litDist = length(mPlane + cutOffset * 0.55);
              float softGlow = exp(-litDist * 7.5);
              float tightGlow = exp(-litDist * 22.0);
              col += haloTint * softGlow * 0.22 * crescentW;
              col += cresTint * tightGlow * 0.24 * crescentW;
              // Crisp established luminous crescent floating naturally in the night sky
              col = mix(col, cresTint * (0.84 + 0.16 * maria) * 1.85, litCrescent * crescentW);
            }

            // Smoothly cycle Rainbow moon across Red Blood Moon -> Full Blue Moon -> Orange Lunar Eclipse
            float rainRed = 0.0;
            float rainBlue = 0.0;
            float rainOrange = 0.0;
            if (uRainbowW > 0.01) {
              float cyc = mod(uTime * 0.34, 3.0);
              float t01 = smoothstep(0.55, 1.0, cyc);
              float t12 = smoothstep(1.55, 2.0, cyc);
              float t20 = smoothstep(2.55, 3.0, cyc);
              rainRed    = ((1.0 - t01) + t20) * uRainbowW;
              rainBlue   = (t01 * (1.0 - t12)) * uRainbowW;
              rainOrange = (t12 * (1.0 - t20)) * uRainbowW;
            }
            float moonRedW    = clamp(uRedW + rainRed, 0.0, 1.0);
            float moonBlueW   = clamp(uBlueW + rainBlue, 0.0, 1.0);
            float moonOrangeW = clamp(uOrangeW + rainOrange, 0.0, 1.0);

            // Accumulate full/eclipsed moon disc & outer halo cleanly so Rainbow transitions crossfade smoothly
            vec3 specialMoonCol = vec3(0.0);
            float specialDiscSum = 0.0;
            vec3 specialHaloSum = vec3(0.0);

            // 2. RED COMBO (& Rainbow Red phase): Clean Full Red Blood Moon (NO inner circles)
            if (moonRedW > 0.01) {
              float rRed = 0.098;
              float redDisc = smoothstep(rRed + 0.003, rRed - 0.0025, mDist);
              float rn = clamp(mDist / rRed, 0.0, 1.0);
              float limbGlow = smoothstep(0.55, 1.0, rn) * 0.35;
              float craterShade = 0.55 + 0.45 * maria;

              vec3 redMoonCol = mix(
                vec3(0.82, 0.02, 0.035),
                vec3(1.85, 0.11, 0.11),
                craterShade * 0.72 + limbGlow
              );

              float outRed = 1.0 - redDisc;
              specialMoonCol += redMoonCol * redDisc * moonRedW;
              specialDiscSum += redDisc * moonRedW;
              specialHaloSum += (
                vec3(0.95, 0.03, 0.06) * pow(moonDot, 10.0) * 0.36 +
                vec3(1.55, 0.08, 0.10) * pow(moonDot, 34.0) * 0.52
              ) * outRed * moonRedW;
            }

            // 3. ORANGE COMBO (& Rainbow Eclipse phase): Cinematic Lunar Eclipse
            if (moonOrangeW > 0.01) {
              float rEcl = 0.096;
              float eclDisc = smoothstep(rEcl + 0.003, rEcl - 0.0025, mDist);
              vec2 shadowCenter = vec2(-0.022 + sin(uTime * 0.32) * 0.004, -0.012);
              float shadowDist = length(mPlane - shadowCenter);
              float umbraMask = 1.0 - smoothstep(rEcl * 0.70, rEcl * 1.03, shadowDist);
              float penumbraBand = smoothstep(rEcl * 0.65, rEcl * 0.96, shadowDist) * eclDisc;

              vec3 umbraCol = mix(vec3(0.035, 0.012, 0.012), vec3(0.18, 0.048, 0.018), maria * 0.85);
              vec3 rimCol = mix(vec3(1.45, 0.42, 0.05), vec3(2.45, 1.35, 0.36), pow(penumbraBand, 1.45)) * (0.76 + 0.24 * maria);
              vec3 eclMoonCol = mix(rimCol, umbraCol, umbraMask * 0.92);

              float outEcl = 1.0 - eclDisc * 0.88;
              float limbHalo = exp(-abs(mDist - rEcl * 1.01) * 44.0) * (0.45 + 0.55 * smoothstep(rEcl * 0.50, rEcl * 1.05, shadowDist));
              float eclAng = atan(mPlane.y, mPlane.x);
              float coronaWisp = 0.72 + 0.28 * fbm(vec2(eclAng * 3.0 + uTime * 0.14, mDist * 18.0));

              specialMoonCol += eclMoonCol * eclDisc * moonOrangeW;
              specialDiscSum += eclDisc * moonOrangeW;
              specialHaloSum += (
                vec3(1.65, 0.60, 0.10) * limbHalo * coronaWisp * 0.92 +
                vec3(0.95, 0.34, 0.07) * pow(moonDot, 11.0) * 0.36 +
                vec3(1.35, 0.58, 0.14) * pow(moonDot, 32.0) * 0.34
              ) * outEcl * moonOrangeW;
            }

            // 4. BLUE COMBO (& Rainbow Blue phase): Oversized Radiant Full Blue Moon
            if (moonBlueW > 0.01) {
              float rBlue = 0.098;
              float blueDisc = smoothstep(rBlue + 0.003, rBlue - 0.0025, mDist);
              float rn = clamp(mDist / rBlue, 0.0, 1.0);
              float limbGlow = smoothstep(0.58, 1.0, rn) * 0.30;
              float craterShade = 0.55 + 0.45 * maria;
              vec3 blueMoonCol = mix(vec3(0.03, 0.24, 0.98), vec3(0.18, 0.72, 1.95), craterShade * 0.72 + limbGlow);

              float outBlue = 1.0 - blueDisc;
              specialMoonCol += blueMoonCol * blueDisc * moonBlueW;
              specialDiscSum += blueDisc * moonBlueW;
              specialHaloSum += (
                vec3(0.05, 0.42, 1.25) * pow(moonDot, 10.0) * 0.38 +
                vec3(0.14, 0.68, 1.75) * pow(moonDot, 34.0) * 0.56
              ) * outBlue * moonBlueW;
            }

            if (specialDiscSum > 0.001) {
              vec3 blendedMoon = specialMoonCol / specialDiscSum;
              col = mix(col, blendedMoon, clamp(specialDiscSum, 0.0, 1.0));
            }
            col += specialHaloSum;
          }

          // ===================================================================
          // Painterly 360° Alpine Mountain Horizon (from reference_assets/mountain.jpg)
          // ===================================================================
          vec3 snowBlush = mix(vec3(1.0), vec3(1.0, 0.80, 0.91), clamp(uPinkW + uRainbowW * 0.85, 0.0, 1.0) * 0.55);

          if (uHasMountainTex > 0.5) {
            // Map dir.y across [-0.025 .. +0.215] onto the seamless 2048x512 alpine panorama (2x wrap around 360°)
            // Note: no fract() and mipmaps disabled on uMountainTex to prevent 1px derivative seam lines at ±PI
            float mBottom = -0.025;
            float mTop = 0.215;
            if (dir.y >= mBottom && dir.y <= mTop) {
              float uM = (az + 3.14159265) / 6.2831853 * 2.0;
              float vM = clamp((dir.y - mBottom) / (mTop - mBottom), 0.0, 1.0);
              vec4 mt = texture2D(uMountainTex, vec2(uM, vM));
              float topFade = smoothstep(mTop, mTop - 0.01, dir.y);
              float mAlpha = mt.a * topFade;
              if (mAlpha > 0.01) {
                // Decode sRGB texture into linear and harmonize with moonlit winter night + combo sky
                vec3 mLin = pow(mt.rgb, vec3(2.2));
                vec3 nightTint = mix(vec3(0.42, 0.50, 0.68), vec3(0.76, 0.84, 0.96), smoothstep(0.15, 0.85, mLin.b));
                vec3 mCol = mLin * nightTint * snowBlush;
                // Subtle combo/aurora atmospheric tint & moonlight glow near the moon azimuth
                float moonRim = pow(max(dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(uMoonDir.x, 0.0, uMoonDir.z))), 0.0), 4.0);
                mCol += vec3(0.10, 0.14, 0.22) * moonRim * smoothstep(0.25, 0.95, vM);
                mCol = mix(mCol, mCol * (vec3(0.55) + horizon * 2.4), 0.32);
                // Soft snow-mist transition right at the lowest horizon edge
                float baseMist = 1.0 - smoothstep(-0.015, 0.032, dir.y);
                vec3 mistCol = mix(horizon * 1.15, vec3(0.48, 0.58, 0.72), 0.35) * snowBlush;
                mCol = mix(mCol, mistCol, baseMist * 0.72);
                col = mix(col, mCol, mAlpha);
              }
            }
          } else {
            // Smooth layered fallback ridge before texture finishes loading
            float ridge = 0.04 + 0.065 * fbm(vec2((az + 3.14159) * 1.8, 1.3));
            if (dir.y < ridge && dir.y > -0.02) {
              float edge = 1.0 - smoothstep(ridge - 0.003, ridge, dir.y);
              vec3 fallbackCol = mix(horizon, vec3(0.32, 0.42, 0.58) * snowBlush, smoothstep(0.0, 0.05, dir.y));
              col = mix(col, fallbackCol, edge);
            }
          }

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.group.add(this.skyMesh);

    // Asynchronously load the seamless panoramic alpine horizon texture
    if (typeof window !== 'undefined') {
      const base =
        typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
          ? import.meta.env.BASE_URL
          : '/';
      const cleanBase = base.endsWith('/') ? base : `${base}/`;
      new THREE.TextureLoader().load(
        `${cleanBase}textures/mountains_horizon.webp`,
        (tex) => {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = false;
          tex.needsUpdate = true;
          skyMat.uniforms.uMountainTex.value = tex;
          skyMat.uniforms.uHasMountainTex.value = 1.0;
        }
      );
    }

    // Clear dark midnight river ice reflecting the night sky (no grid lines, restrained non-blinding glare)
    this.waterGeometry = this.createWaterGeometry();
    this.waterMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uFogColor: { value: new THREE.Color(FOG_COLOR) },
        uFogDensity: { value: FOG_DENSITY },
        uMoonDir: { value: new THREE.Vector3(-0.22, 0.30, -0.928).normalize() },
        uBoostMode: { value: 0 },
        uBoostColor: { value: new THREE.Color(0xc4e0ff) },
        uRedW: { value: 0 },
        uOrangeW: { value: 0 },
        uYellowW: { value: 0 },
        uGreenW: { value: 0 },
        uBlueW: { value: 0 },
        uPurpleW: { value: 0 },
        uPinkW: { value: 0 },
        uRainbowW: { value: 0 },
      },
      vertexShader: `
        varying vec2 vRiverUv;
        varying vec3 vWorldPos;
        void main() {
          vRiverUv = uv;
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        varying vec2 vRiverUv;
        varying vec3 vWorldPos;
        uniform float uTime;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform vec3 uMoonDir;
        uniform float uBoostMode;
        uniform vec3 uBoostColor;
        uniform float uRedW;
        uniform float uOrangeW;
        uniform float uYellowW;
        uniform float uGreenW;
        uniform float uBlueW;
        uniform float uPurpleW;
        uniform float uPinkW;
        uniform float uRainbowW;

        float hash2(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float noise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash2(i);
          float b = hash2(i + vec2(1.0, 0.0));
          float c = hash2(i + vec2(0.0, 1.0));
          float d = hash2(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float fbm2(vec2 p) {
          float v = 0.0;
          float amp = 0.5;
          for (int i = 0; i < 3; i++) {
            v += amp * noise2(p);
            p *= 2.07;
            amp *= 0.5;
          }
          return v;
        }

        void main() {
          float lat = vRiverUv.x; // -1 (left bank) to +1 (right bank)
          float sCoord = vRiverUv.y;

          // Calm, organic clear-ice micro-contour (no periodic grid lines)
          vec2 iceCoord = vec2(lat * 2.4, sCoord * 0.11);
          float depthCloud = fbm2(iceCoord * 1.45);
          float microX = (noise2(iceCoord * 3.1 + vec2(1.7, 0.3)) - 0.5) * 0.022;
          float microZ = (noise2(iceCoord * 3.1 + vec2(5.2, 8.1)) - 0.5) * 0.022;
          vec3 n = normalize(vec3(microX, 1.0, microZ));

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float ndv = max(dot(viewDir, n), 0.0);
          float fresnel = pow(1.0 - ndv, 3.4);

          // Deep translucent arctic black-ice body looking into the dark frozen river
          vec3 deepIce = mix(
            vec3(0.011, 0.021, 0.044),
            vec3(0.020, 0.038, 0.072),
            depthCloud * 0.75
          );

          // True night-sky reflection mirrored across the clear dark ice
          vec3 reflDir = normalize(reflect(-viewDir, n));
          float rh = clamp(reflDir.y, 0.0, 1.0);

          vec3 skyHorizon = vec3(0.044, 0.078, 0.140);
          vec3 skyMid     = vec3(0.020, 0.040, 0.082);
          vec3 skyZenith  = vec3(0.008, 0.016, 0.038);

          // Match combo night-sky hues softly in the ice reflection
          skyHorizon = mix(skyHorizon, vec3(0.11, 0.028, 0.046), uRedW * 0.65);
          skyMid     = mix(skyMid,     vec3(0.06, 0.014, 0.028), uRedW * 0.70);

          skyHorizon = mix(skyHorizon, vec3(0.10, 0.052, 0.038), uOrangeW * 0.55);
          skyMid     = mix(skyMid,     vec3(0.045, 0.026, 0.052), uOrangeW * 0.50);

          skyHorizon = mix(skyHorizon, vec3(0.085, 0.080, 0.068), uYellowW * 0.45);

          skyHorizon = mix(skyHorizon, vec3(0.036, 0.11, 0.12), uGreenW * 0.55);
          skyMid     = mix(skyMid,     vec3(0.018, 0.065, 0.095), uGreenW * 0.55);

          skyHorizon = mix(skyHorizon, vec3(0.035, 0.092, 0.19), uBlueW * 0.60);
          skyMid     = mix(skyMid,     vec3(0.018, 0.055, 0.135), uBlueW * 0.60);

          skyHorizon = mix(skyHorizon, vec3(0.062, 0.040, 0.125), uPurpleW * 0.68);
          skyMid     = mix(skyMid,     vec3(0.030, 0.020, 0.082), uPurpleW * 0.72);

          skyHorizon = mix(skyHorizon, vec3(0.125, 0.068, 0.115), uPinkW * 0.50);
          skyMid     = mix(skyMid,     vec3(0.062, 0.042, 0.096), uPinkW * 0.42);

          vec3 skyRefl = mix(skyHorizon, skyMid, smoothstep(0.0, 0.28, rh));
          skyRefl = mix(skyRefl, skyZenith, smoothstep(0.24, 0.80, rh));

          // Subtle reflected pinpoint stars shimmering in the clear dark ice
          if (rh > 0.05) {
            vec2 starGrid = reflDir.xz / max(reflDir.y + 0.42, 0.28) * 58.0;
            vec2 cell = floor(starGrid);
            vec2 f = fract(starGrid) - 0.5;
            float starVal = hash2(cell);
            float starThresh = mix(0.952, 0.905, clamp(uPurpleW + uRainbowW * 0.35, 0.0, 1.0));
            if (starVal > starThresh) {
              vec2 jitter = vec2(hash2(cell + 17.3) - 0.5, hash2(cell + 41.7) - 0.5) * 0.5;
              float d = length(f - jitter);
              float starDot = smoothstep(0.14, 0.02, d);
              float twinkle = 0.65 + 0.35 * sin(uTime * 2.0 + starVal * 95.0);
              vec3 starTint = mix(vec3(0.75, 0.86, 1.0), vec3(0.90, 0.78, 1.0), uPurpleW);
              skyRefl += starTint * starDot * twinkle * smoothstep(0.05, 0.25, rh) * 0.28;
            }
          }

          // Blend deep clear ice with dark night-sky reflection (calm Fresnel, never washed out)
          float reflMix = clamp(0.20 + fresnel * 0.48, 0.0, 0.68);
          vec3 col = mix(deepIce, skyRefl, reflMix);

          // Restrained, soft moonlight sheen across the dark ice (never blinding like harsh glass glare)
          vec3 halfVec = normalize(uMoonDir + viewDir);
          float ndh = max(dot(n, halfVec), 0.0);
          float specBroad = pow(ndh, 16.0);
          float specSoft = pow(ndh, 52.0);
          vec3 specTint = vec3(0.62, 0.76, 0.94);
          if (uBoostMode > 0.5) {
            specTint = mix(vec3(0.84), uBoostColor, 0.80);
          }
          col += specTint * (specBroad * 0.032 + specSoft * 0.055);

          // Subtle warm lantern/pine-light reflections softly hugging both banks (golden boost during Yellow/Rainbow)
          float shoreReflectMask = smoothstep(0.62, 0.96, abs(lat));
          float warmShimmer = noise2(vec2(lat * 4.0, sCoord * 0.45 - uTime * 0.15));
          float starReflectBoost = 1.0 + clamp(uYellowW + uRainbowW, 0.0, 1.0) * 0.95;
          col += vec3(0.76, 0.50, 0.18) * warmShimmer * shoreReflectMask * (0.08 + fresnel * 0.07) * starReflectBoost;

          // Green combo (& Rainbow): waving emerald-teal Aurora ribbons reflected in the dark ice
          float auroraReflect = clamp(uGreenW + uRainbowW * 0.85, 0.0, 1.0);
          if (auroraReflect > 0.01) {
            float waveRefl = sin(lat * 3.2 + uTime * 0.75) * 0.35;
            float auroraRibbon = fbm2(vec2(lat * 1.4 + waveRefl, sCoord * 0.06 - uTime * 0.12));
            float auroraBand = smoothstep(0.30, 0.76, auroraRibbon);
            col += vec3(0.07, 0.42, 0.32) * auroraBand * (1.0 - shoreReflectMask * 0.5) * (0.20 + fresnel * 0.26) * auroraReflect;
          }

          // Purple combo (& Rainbow): subtle violet meteor shimmer reflected in the dark ice
          float meteorRefl = clamp(uPurpleW + uRainbowW * 0.65, 0.0, 1.0);
          if (meteorRefl > 0.01) {
            float mBand = fbm2(vec2(lat * 1.6 + sCoord * 0.03, sCoord * 0.06 - uTime * 0.14));
            float mGlow = smoothstep(0.36, 0.80, mBand);
            col += vec3(0.28, 0.14, 0.54) * mGlow * (0.16 + fresnel * 0.24) * meteorRefl;
          }

          // Soft dark-frosted transition right at the snowbank edge (blushed subtly during Pink & Rainbow combos)
          float bankMask = smoothstep(0.88, 1.0, abs(lat));
          float pinkEdge = clamp(uPinkW + uRainbowW * 0.85, 0.0, 1.0);
          vec3 rimCol = mix(vec3(0.18, 0.28, 0.42), vec3(0.55, 0.34, 0.46), pinkEdge * 0.55);
          col = mix(col, rimCol, bankMask * 0.34);

          // Smooth night-horizon fog blend (darker in midground so ice stays deep & clear)
          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          vec3 iceFog = mix(uFogColor * 0.52, uFogColor * 0.78, smoothstep(0.2, 0.95, fogFactor));
          col = mix(col, iceFog, clamp(fogFactor * 0.88, 0.0, 0.92));

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.waterMesh = new THREE.Mesh(this.waterGeometry, this.waterMaterial);
    this.waterMesh.frustumCulled = false;
    this.group.add(this.waterMesh);

    // Soft powdery snowy-white embankments matching the snow pillows on trees, rocks & lamps
    this.textures.snowTexture.repeat.set(4, 36);
    this.bankMat = new THREE.MeshPhysicalMaterial({
      map: this.textures.snowTexture,
      color: 0xffffff,
      emissive: 0xcbdcf2,
      emissiveIntensity: 0.07,
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
      sheen: 0.45,
      sheenRoughness: 0.6,
      sheenColor: new THREE.Color(0xffffff),
      envMapIntensity: 0.55,
      flatShading: false,
    });

    this.leftBankGeo = this.createBankGeometry();
    this.rightBankGeo = this.createBankGeometry();
    this.leftBankMesh = new THREE.Mesh(this.leftBankGeo, this.bankMat);
    this.rightBankMesh = new THREE.Mesh(this.rightBankGeo, this.bankMat);
    this.leftBankMesh.frustumCulled = false;
    this.rightBankMesh.frustumCulled = false;
    this.group.add(this.leftBankMesh);
    this.group.add(this.rightBankMesh);

    // Instanced sculpted 5-tier snow-white Nordic Pine Forest draped in 7-band Christmas lights
    const foliageGeo = createDetailedSnowPineFoliageGeometry();
    this.foliageMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.84,
      metalness: 0.02,
      flatShading: true,
    });
    this.pineFoliageMesh = new THREE.InstancedMesh(foliageGeo, this.foliageMat, MAX_TREES);
    this.pineFoliageMesh.frustumCulled = false;
    this.group.add(this.pineFoliageMesh);

    const lightsGeo = createPineChristmasLightsGeometry();
    this.pineLightsMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uBandLevels: { value: [0, 0, 0, 0, 0, 0, 0] },
        uBandColors: { value: RAINBOW_BANDS.map((b) => new THREE.Color(b.hex)) },
        uFogColor: { value: new THREE.Color(FOG_COLOR) },
        uFogDensity: { value: FOG_DENSITY },
      },
      vertexShader: `
        attribute vec3 aBulbCenter;
        attribute float aBandIndex;
        attribute float aPhase;

        uniform float uBandLevels[7];

        varying float vBandIndex;
        varying float vPhase;
        varying float vLit;
        varying vec3 vWorldPos;

        float getBandLevel(int idx) {
          if (idx == 0) return uBandLevels[0];
          if (idx == 1) return uBandLevels[1];
          if (idx == 2) return uBandLevels[2];
          if (idx == 3) return uBandLevels[3];
          if (idx == 4) return uBandLevels[4];
          if (idx == 5) return uBandLevels[5];
          return uBandLevels[6];
        }

        void main() {
          vBandIndex = aBandIndex;
          vPhase = aPhase;
          int idx = int(clamp(floor(aBandIndex + 0.5), 0.0, 6.0));
          float lit = clamp(getBandLevel(idx), 0.0, 1.0);
          vLit = lit;

          // Swell diamond fairy-light bulbs crisply on audio hits while keeping cozy baseline size
          float bulbScale = 0.88 + lit * 0.72;
          vec3 scaledPos = aBulbCenter + (position - aBulbCenter) * bulbScale;

          vec4 worldPos = modelMatrix * instanceMatrix * vec4(scaledPos, 1.0);
          vWorldPos = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uBandColors[7];
        uniform vec3 uFogColor;
        uniform float uFogDensity;

        varying float vBandIndex;
        varying float vPhase;
        varying float vLit;
        varying vec3 vWorldPos;

        void main() {
          int idx = int(clamp(floor(vBandIndex + 0.5), 0.0, 6.0));
          vec3 bandCol = vec3(1.0);
          if (idx == 0) bandCol = uBandColors[0];
          else if (idx == 1) bandCol = uBandColors[1];
          else if (idx == 2) bandCol = uBandColors[2];
          else if (idx == 3) bandCol = uBandColors[3];
          else if (idx == 4) bandCol = uBandColors[4];
          else if (idx == 5) bandCol = uBandColors[5];
          else bandCol = uBandColors[6];

          float twinkle = 0.84 + 0.16 * sin(uTime * 3.8 + vPhase + vWorldPos.z * 0.25);
          // Warm golden diamond fairy lights at baseline (matching Stitch renders) -> blazing rainbow band flares on beats!
          float response = smoothstep(0.04, 0.88, vLit);
          vec3 warmFairy = vec3(2.45, 1.58, 0.58);
          vec3 blazingBulb = bandCol * (2.2 + response * 4.4) + vec3(0.95) * pow(response, 2.0);
          vec3 col = mix(warmFairy, blazingBulb, response) * twinkle;

          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.pineLightsMesh = new THREE.InstancedMesh(
      lightsGeo,
      this.pineLightsMaterial,
      MAX_TREES
    );
    this.pineLightsMesh.frustumCulled = false;
    this.group.add(this.pineLightsMesh);

    // Instanced golden 5-pointed Christmas stars appearing atop every pine tree during Yellow & Rainbow combos
    const starGeo = createChristmasTreeStarGeometry();
    this.pineStarsMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uStarWeight: { value: 0 },
        uFogColor: { value: new THREE.Color(FOG_COLOR) },
        uFogDensity: { value: FOG_DENSITY },
      },
      vertexShader: `
        attribute float aRadial;
        uniform float uTime;
        uniform float uStarWeight;

        varying float vRadial;
        varying vec3 vNormalDir;
        varying vec3 vWorldPos;
        varying float vPhase;

        void main() {
          vRadial = aRadial;
          vec3 treeAnchor = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
          // Spatially continuous phase (no discontinuous fract(sin) hash!) so bass sway never causes jitter
          float phase = treeAnchor.x * 0.31 + treeAnchor.z * 0.23;
          vPhase = phase;

          // Smooth pop-in scale + calm festive twinkle pulse
          float pop = smoothstep(0.0, 1.0, uStarWeight);
          float pulse = 0.94 + 0.08 * sin(uTime * 3.4 + phase);
          float s = pop * pulse;

          // Smooth golden spin around each tree's local vertical axis
          float ang = uTime * 0.95 + phase;
          float cs = cos(ang);
          float sn = sin(ang);
          vec3 p = position * s;
          vec3 rotP = vec3(p.x * cs - p.z * sn, p.y, p.x * sn + p.z * cs);
          vec3 rotN = vec3(normal.x * cs - normal.z * sn, normal.y, normal.x * sn + normal.z * cs);

          vec4 worldPos = modelMatrix * instanceMatrix * vec4(rotP, 1.0);
          vWorldPos = worldPos.xyz;
          vNormalDir = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * rotN);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uStarWeight;
        uniform vec3 uFogColor;
        uniform float uFogDensity;

        varying float vRadial;
        varying vec3 vNormalDir;
        varying vec3 vWorldPos;
        varying float vPhase;

        void main() {
          if (uStarWeight < 0.005) discard;
          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float facet = 0.72 + 0.28 * abs(dot(normalize(vNormalDir), viewDir));
          float shimmer = 0.88 + 0.18 * sin(uTime * 5.8 + vPhase * 2.0);

          // Radiant warm white-gold star heart transitioning to rich amber-gold tips
          vec3 coreGold = vec3(3.4, 2.85, 1.25);
          vec3 tipGold = vec3(2.55, 1.68, 0.16);
          vec3 col = mix(coreGold, tipGold, smoothstep(0.1, 1.0, vRadial)) * facet * shimmer;

          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          col = mix(col, uFogColor, clamp(fogFactor * 0.82, 0.0, 0.88));

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.pineStarsMesh = new THREE.InstancedMesh(
      starGeo,
      this.pineStarsMaterial,
      MAX_TREES
    );
    this.pineStarsMesh.frustumCulled = false;
    this.pineStarsMesh.visible = false;
    this.group.add(this.pineStarsMesh);

    const trunkGeo = createDetailedPineTrunkGeometry();
    const trunkMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.94,
      flatShading: true,
    });
    this.pineTrunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, MAX_TREES);
    this.pineTrunkMesh.frustumCulled = false;
    this.group.add(this.pineTrunkMesh);

    // Instanced snow-capped sculpted granite boulders
    const boulderGeo = createSnowCappedBoulderGeometry();
    this.boulderMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.86,
      flatShading: true,
    });
    this.boulderMesh = new THREE.InstancedMesh(boulderGeo, this.boulderMat, MAX_BOULDERS);
    this.boulderMesh.frustumCulled = false;
    this.group.add(this.boulderMesh);

    // Instanced warm Nordic trail lantern posts + glowing amber lantern globes
    const lanternPostGeo = createLanternPostStructureGeometry();
    const lanternPostMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      flatShading: true,
    });
    this.lanternPostMesh = new THREE.InstancedMesh(
      lanternPostGeo,
      lanternPostMat,
      MAX_LANTERNS
    );
    this.lanternPostMesh.frustumCulled = false;
    this.group.add(this.lanternPostMesh);

    const lanternGlobeGeo = createLanternGlobeGeometry();
    const lanternGlobeMat = new THREE.MeshStandardMaterial({
      color: 0xffe8a3,
      emissive: 0xffa73b,
      emissiveIntensity: 2.8,
      roughness: 0.2,
    });
    this.lanternGlowMesh = new THREE.InstancedMesh(
      lanternGlobeGeo,
      lanternGlobeMat,
      MAX_LANTERNS
    );
    this.lanternGlowMesh.frustumCulled = false;
    this.group.add(this.lanternGlowMesh);

    // Instanced snow-dusted fallen frost logs
    const fallenLogGeo = createFallenLogGeometry();
    const fallenLogMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.92,
      flatShading: true,
    });
    this.fallenLogMesh = new THREE.InstancedMesh(
      fallenLogGeo,
      fallenLogMat,
      MAX_LOGS
    );
    this.fallenLogMesh.frustumCulled = false;
    this.group.add(this.fallenLogMesh);

    // Instanced snow-tufted forest shrubs
    const shrubGeo = createSnowShrubGeometry();
    this.shrubMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      flatShading: true,
    });
    this.shrubMesh = new THREE.InstancedMesh(shrubGeo, this.shrubMat, MAX_SHRUBS);
    this.shrubMesh.frustumCulled = false;
    this.group.add(this.shrubMesh);

    // Instanced jagged crystalline shore ice shelves jutting onto the river edges
    const iceShelfGeo = createShoreIceShelfGeometry();
    const iceShelfMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.14,
      metalness: 0.18,
      transparent: true,
      opacity: 0.88,
      flatShading: true,
    });
    this.iceShelfMesh = new THREE.InstancedMesh(
      iceShelfGeo,
      iceShelfMat,
      MAX_ICE_SHELVES
    );
    this.iceShelfMesh.frustumCulled = false;
    this.group.add(this.iceShelfMesh);

    // Continuous gentle ambient snowfall wrapping closely around the camera
    this.ambientSnowPositions = new Float32Array(MAX_AMBIENT_SNOW * 3);
    this.ambientSnowOffsets = new Float32Array(MAX_AMBIENT_SNOW * 3);
    for (let i = 0; i < MAX_AMBIENT_SNOW; i++) {
      this.ambientSnowOffsets[i * 3] = (Math.random() - 0.5) * 70;
      this.ambientSnowOffsets[i * 3 + 1] = Math.random() * 22;
      this.ambientSnowOffsets[i * 3 + 2] = (Math.random() - 0.5) * 70;
    }
    this.ambientSnowGeo = new THREE.BufferGeometry();
    this.ambientSnowGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.ambientSnowPositions, 3)
    );
    this.ambientSnowMat = new THREE.PointsMaterial({
      map: this.textures.particleTexture,
      color: 0xeaf4ff,
      size: 0.28,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    const ambientSnowPoints = new THREE.Points(this.ambientSnowGeo, this.ambientSnowMat);
    ambientSnowPoints.frustumCulled = false;
    this.group.add(ambientSnowPoints);

    // Canopy snow-shake particles
    this.canopySnowPositions = new Float32Array(MAX_CANOPY_SNOW * 3);
    for (let i = 0; i < MAX_CANOPY_SNOW; i++) {
      this.canopySnowPool.push({
        active: false,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        maxAge: 2.0,
      });
      this.canopySnowPositions[i * 3 + 1] = -999;
    }

    this.canopySnowGeo = new THREE.BufferGeometry();
    this.canopySnowGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(this.canopySnowPositions, 3)
    );
    this.canopySnowMat = new THREE.PointsMaterial({
      map: this.textures.particleTexture,
      color: 0xeaf4ff,
      size: 0.48,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const canopyPoints = new THREE.Points(this.canopySnowGeo, this.canopySnowMat);
    canopyPoints.frustumCulled = false;
    this.group.add(canopyPoints);

    scene.add(this.group);
    this.update(0, 0, 0, new THREE.Vector3(0, 3, 8));
    this.initGlbEnvironmentProps();
  }

  private initGlbEnvironmentProps(): void {
    const treeSpecs: ReadonlyArray<{ id: PropAssetId; height: number }> = [
      { id: 'tree_1', height: 6.1 },
      { id: 'tree_2', height: 5.5 },
      { id: 'tree_3', height: 4.9 },
    ];
    void Promise.all(treeSpecs.map((s) => loadInstancedProp(s.id))).then((loaded) => {
      const meshes: THREE.InstancedMesh[] = [];
      for (let i = 0; i < loaded.length; i++) {
        const asset = loaded[i];
        if (!asset) continue;
        const geo = asset.geometry.clone();
        const h = treeSpecs[i].height;
        geo.scale(h, h, h);
        const im = new THREE.InstancedMesh(geo, asset.material, MAX_TREES);
        im.frustumCulled = false;
        im.count = 0;
        this.group.add(im);
        meshes.push(im);
      }
      if (meshes.length > 0) {
        this.glbTreeMeshes = meshes;
        this.pineFoliageMesh.visible = false;
        this.pineTrunkMesh.visible = false;
        this.updateForestInstances(this.lastForestSkaterS, this.lastForestChorus);
      }
    });

    const rockSpecs: ReadonlyArray<{ id: PropAssetId; height: number }> = [
      { id: 'rock_1', height: 1.25 },
      { id: 'rock_2', height: 1.75 },
      { id: 'rock_3', height: 1.05 },
      { id: 'rock_4', height: 1.85 },
    ];
    void Promise.all(rockSpecs.map((s) => loadInstancedProp(s.id))).then((loaded) => {
      const meshes: THREE.InstancedMesh[] = [];
      for (let i = 0; i < loaded.length; i++) {
        const asset = loaded[i];
        if (!asset) continue;
        const geo = asset.geometry.clone();
        const h = rockSpecs[i].height;
        geo.scale(h, h, h);
        const im = new THREE.InstancedMesh(geo, asset.material, MAX_BOULDERS);
        im.frustumCulled = false;
        im.count = 0;
        this.group.add(im);
        meshes.push(im);
      }
      if (meshes.length > 0) {
        this.glbRockMeshes = meshes;
        this.boulderMesh.visible = false;
        this.updateForestInstances(this.lastForestSkaterS, this.lastForestChorus);
      }
    });

    void loadInstancedProp('lamp').then((asset) => {
      if (!asset) return;
      const geo = asset.geometry.clone();
      geo.scale(3.85, 3.85, 3.85);
      const im = new THREE.InstancedMesh(geo, asset.material, MAX_LANTERNS);
      im.frustumCulled = false;
      im.count = 0;
      this.group.add(im);
      this.glbLanternMesh = im;
      this.lanternPostMesh.visible = false;

      // Replace the procedural cylinder globe with a soft glowing core tucked inside the GLB wrought-iron glass
      const warmCoreGeo = new THREE.SphereGeometry(0.16, 10, 8);
      warmCoreGeo.scale(0.95, 1.25, 0.95);
      warmCoreGeo.translate(0, 2.42, 0.62);
      this.lanternGlowMesh.geometry.dispose();
      this.lanternGlowMesh.geometry = warmCoreGeo;

      this.updateForestInstances(this.lastForestSkaterS, this.lastForestChorus);
    });

    const logSpecs: ReadonlyArray<{ id: PropAssetId; height: number }> = [
      { id: 'log_1', height: 0.95 },
      { id: 'log_2', height: 0.9 },
    ];
    void Promise.all(logSpecs.map((s) => loadInstancedProp(s.id))).then((loaded) => {
      const meshes: THREE.InstancedMesh[] = [];
      for (let i = 0; i < loaded.length; i++) {
        const asset = loaded[i];
        if (!asset) continue;
        const geo = asset.geometry.clone();
        const h = logSpecs[i].height;
        geo.scale(h, h, h);
        const im = new THREE.InstancedMesh(geo, asset.material, MAX_LOGS);
        im.frustumCulled = false;
        im.count = 0;
        this.group.add(im);
        meshes.push(im);
      }
      if (meshes.length > 0) {
        this.glbLogMeshes = meshes;
        this.fallenLogMesh.visible = false;
        this.updateForestInstances(this.lastForestSkaterS, this.lastForestChorus);
      }
    });

    const shrubSpecs: ReadonlyArray<{ id: PropAssetId; height: number }> = [
      { id: 'shrub_1', height: 1.15 },
      { id: 'shrub_2', height: 0.95 },
      { id: 'shrub_3', height: 0.8 },
    ];
    void Promise.all(shrubSpecs.map((s) => loadInstancedProp(s.id))).then((loaded) => {
      const meshes: THREE.InstancedMesh[] = [];
      for (let i = 0; i < loaded.length; i++) {
        const asset = loaded[i];
        if (!asset) continue;
        const geo = asset.geometry.clone();
        const h = shrubSpecs[i].height;
        geo.scale(h, h, h);
        const im = new THREE.InstancedMesh(geo, asset.material, MAX_SHRUBS);
        im.frustumCulled = false;
        im.count = 0;
        this.group.add(im);
        meshes.push(im);
      }
      if (meshes.length > 0) {
        this.glbShrubMeshes = meshes;
        this.shrubMesh.visible = false;
        this.updateForestInstances(this.lastForestSkaterS, this.lastForestChorus);
      }
    });

    const iceSpecs: ReadonlyArray<{ id: PropAssetId; height: number }> = [
      { id: 'ice_1', height: 0.85 },
      { id: 'ice_2', height: 1.0 },
      { id: 'ice_3', height: 0.92 },
    ];
    void Promise.all(iceSpecs.map((s) => loadInstancedProp(s.id))).then((loaded) => {
      const meshes: THREE.InstancedMesh[] = [];
      for (let i = 0; i < loaded.length; i++) {
        const asset = loaded[i];
        if (!asset) continue;
        const geo = asset.geometry.clone();
        const h = iceSpecs[i].height;
        geo.scale(h, h, h);
        const im = new THREE.InstancedMesh(geo, asset.material, MAX_ICE_SHELVES);
        im.frustumCulled = false;
        im.count = 0;
        this.group.add(im);
        meshes.push(im);
      }
      if (meshes.length > 0) {
        this.glbIceShelfMeshes = meshes;
        this.iceShelfMesh.visible = false;
        this.updateForestInstances(this.lastForestSkaterS, this.lastForestChorus);
      }
    });
  }

  private createWaterGeometry(): THREE.BufferGeometry {
    const vertsPerRow = 3; // left edge, center, right edge
    const positions = new Float32Array(WINDOW_ROWS * vertsPerRow * 3);
    const uvs = new Float32Array(WINDOW_ROWS * vertsPerRow * 2);
    const indices: number[] = [];

    for (let r = 0; r < WINDOW_ROWS - 1; r++) {
      const a = r * vertsPerRow;
      const b = (r + 1) * vertsPerRow;
      // Left quad
      indices.push(a, a + 1, b, a + 1, b + 1, b);
      // Right quad
      indices.push(a + 1, a + 2, b + 1, a + 2, b + 2, b + 1);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  private createBankGeometry(): THREE.BufferGeometry {
    const positions = new Float32Array(WINDOW_ROWS * BANK_PROFILE_STEPS * 3);
    const normals = new Float32Array(WINDOW_ROWS * BANK_PROFILE_STEPS * 3);
    const colors = new Float32Array(WINDOW_ROWS * BANK_PROFILE_STEPS * 3);
    const uvs = new Float32Array(WINDOW_ROWS * BANK_PROFILE_STEPS * 2);
    const indices: number[] = [];

    for (let r = 0; r < WINDOW_ROWS - 1; r++) {
      for (let c = 0; c < BANK_PROFILE_STEPS - 1; c++) {
        const a = r * BANK_PROFILE_STEPS + c;
        const b = (r + 1) * BANK_PROFILE_STEPS + c;
        // Both banks step in -X as c increases while r steps in -Z, so (b - a) x (a+1 - a) = +Y (facing up)
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    return geo;
  }

  setSeed(riverSeed: number): void {
    this.configureSeed(riverSeed);
    this.resetWindow();
  }

  getSeed(): number {
    return this.riverSeed;
  }

  private configureSeed(riverSeed: number): void {
    const normalized = riverSeed >>> 0;
    this.riverSeed = normalized;
    if (normalized === 0) {
      this.seedOffsetA = 0;
      this.seedOffsetB = 0;
      return;
    }
    const rng = mulberry32(normalized);
    this.seedOffsetA = rng() * 10000;
    this.seedOffsetB = rng() * 10000;
  }

  private seededHash2D(a: number, b: number): number {
    return hash2D(a + this.seedOffsetA, b + this.seedOffsetB);
  }

  resetWindow(): void {
    this.lastWindowStart = Number.NaN;
    this.lastChorusFactor = -1;
    this.bassShakeIntensity = 0;
  }

  /**
   * Returns the exact deterministic world anchor of the nearest front-row (k = 0)
   * riverside pine tree so snow critters can hide inside it and pop out to throw orbs.
   */
  getFrontTreeAnchor(
    targetS: number,
    side: -1 | 1,
    chorusFactor: number
  ): FrontTreeAnchor {
    const slot = Math.round(targetS / TREE_SPACING);
    const s = slot * TREE_SPACING;
    const sample = this.spline.sample(s, chorusFactor);

    const k = 0;
    const h1 = this.seededHash2D(slot * 3 + k, side);
    const h2 = this.seededHash2D(slot * 5 + k * 7, side + 11);
    const h3 = this.seededHash2D(slot * 11 + k * 3, side + 23);

    const lateralDist = sample.halfWidth + 2.8 + h1 * 4.5;
    const jitterS = (h2 - 0.5) * 2.1;
    const posS = s + jitterS;
    const posSample =
      Math.abs(jitterS) > 0.2
        ? this.spline.sample(posS, chorusFactor)
        : sample;

    const x = posSample.x + posSample.rx * (side * lateralDist);
    const z = posSample.z + posSample.rz * (side * lateralDist);
    const groundY = this.estimateBankHeight(lateralDist - posSample.halfWidth);
    const scaleXZ = 0.8 + h2 * 0.75;
    const scaleY = 0.85 + h3 * 0.95;

    return {
      s: posS,
      lateralDist,
      side,
      x,
      groundY,
      z,
      rx: posSample.rx,
      rz: posSample.rz,
      scaleXZ,
      scaleY,
    };
  }

  triggerBassShake(intensity: number, skaterS: number): void {
    this.bassShakeIntensity = Math.min(1.0, Math.max(this.bassShakeIntensity, intensity));

    // Drop light snow particles off nearby pine canopies ahead of skater
    const burstCount = Math.min(28, Math.floor(10 + intensity * 18));
    for (let i = 0; i < burstCount; i++) {
      const p = this.canopySnowPool[this.canopySnowCursor];
      this.canopySnowCursor = (this.canopySnowCursor + 1) % MAX_CANOPY_SNOW;

      const s = skaterS + 14 + Math.random() * 68;
      const sample = this.spline.sample(s, 0, this.scratchSample);
      const side = Math.random() < 0.5 ? -1 : 1;
      const offset = side * (sample.halfWidth + 2.5 + Math.random() * 14);

      p.active = true;
      p.x = sample.x + sample.rx * offset;
      p.y = 4.5 + Math.random() * 4.5;
      p.z = sample.z + sample.rz * offset;
      p.vx = (Math.random() - 0.5) * 1.4;
      p.vy = -(1.4 + Math.random() * 1.8);
      p.vz = (Math.random() - 0.5) * 1.4;
      p.age = 0;
      p.maxAge = 1.6 + Math.random() * 0.9;
    }
  }

  update(
    dt: number,
    skaterS: number,
    chorusFactor: number,
    cameraPosition: THREE.Vector3,
    bandLevels?: number[],
    moonBoost?: MoonBoostVisual,
    sensitivity = 1.0
  ): void {
    this.spline.advanceWindow(skaterS);

    const time = performance.now() * 0.001;
    const skyUniforms = (this.skyMesh.material as THREE.ShaderMaterial).uniforms;
    skyUniforms.uTime.value = time;
    this.waterMaterial.uniforms.uTime.value = time;
    this.pineLightsMaterial.uniforms.uTime.value = time;
    this.pineStarsMaterial.uniforms.uTime.value = time;
    this.skyMesh.position.copy(cameraPosition);

    // Snappy asymmetric attack/decay smoothing + per-band gain boost so all 7 Christmas light bands pop crisply
    const attackAlpha = 1 - Math.exp(-dt * 28.0);
    const releaseAlpha = 1 - Math.exp(-dt * 8.5);
    const bandGains = [2.35, 2.55, 2.95, 3.25, 3.7, 4.3, 4.9];
    const levelsUniform = this.pineLightsMaterial.uniforms.uBandLevels
      .value as number[];
    for (let i = 0; i < 7; i++) {
      const raw = bandLevels ? bandLevels[i] ?? 0 : 0;
      const boosted = THREE.MathUtils.clamp(
        Math.max(0, raw - 0.025) * bandGains[i] * sensitivity,
        0,
        1
      );
      const alpha = boosted > this.smoothedBandLevels[i] ? attackAlpha : releaseAlpha;
      this.smoothedBandLevels[i] +=
        (boosted - this.smoothedBandLevels[i]) * alpha;
      levelsUniform[i] = this.smoothedBandLevels[i];
    }

    // Update Moon & water specular boost color (mode 2 smoothly cycles through all 7 colors one by one)
    const rawBoostMode = moonBoost?.mode ?? 0;
    const boostStrength = moonBoost?.strength ?? 0;

    if (rawBoostMode === 2) {
      const cycle = ((time * 1.15) % 7 + 7) % 7;
      const idxA = Math.floor(cycle);
      const idxB = (idxA + 1) % 7;
      const frac = cycle - idxA;
      this.targetMoonColor
        .copy(this.bandColors[idxA])
        .lerp(this.bandColors[idxB], frac);
    } else if (rawBoostMode === 1) {
      this.targetMoonColor.setHex(moonBoost?.colorHex ?? 0xd8ebff);
    } else {
      this.targetMoonColor.setHex(0xd8ebff);
    }

    const moonLerp = 1 - Math.exp(-dt * 7.0);
    this.currentMoonColor.lerp(this.targetMoonColor, moonLerp);
    this.currentMoonStrength +=
      (boostStrength - this.currentMoonStrength) * moonLerp;

    // Smooth per-combo celestial & weather transitions:
    // [0:Red Akatsuki, 1:Orange Eclipse, 2:Yellow New Moon, 3:Green Aurora,
    //  4:Blue Moon, 5:Purple Milky Way, 6:Pink Snow, 7:Rainbow Ultimate]
    const activeThemeIdx =
      rawBoostMode === 2
        ? 7
        : rawBoostMode === 1 &&
            moonBoost?.bandIndex !== undefined &&
            moonBoost.bandIndex >= 0 &&
            moonBoost.bandIndex <= 6
          ? moonBoost.bandIndex
          : -1;

    const themeLerp = moonBoost?.instant ? 1.0 : 1 - Math.exp(-dt * 4.5);
    for (let i = 0; i < 8; i++) {
      const target = i === activeThemeIdx ? 1 : 0;
      this.comboWeights[i] += (target - this.comboWeights[i]) * themeLerp;
      if (this.comboWeights[i] < 0.001) this.comboWeights[i] = 0;
    }

    const wRed = this.comboWeights[0];
    const wOrange = this.comboWeights[1];
    const wYellow = this.comboWeights[2];
    const wGreen = this.comboWeights[3];
    const wBlue = this.comboWeights[4];
    const wPurple = this.comboWeights[5];
    const wPink = this.comboWeights[6];
    const wRainbow = this.comboWeights[7];

    const shaderBoostMode = rawBoostMode > 0 ? 1 : 0;
    skyUniforms.uBoostMode.value = shaderBoostMode;
    skyUniforms.uBoostColor.value.copy(this.currentMoonColor);
    skyUniforms.uBoostStrength.value = this.currentMoonStrength;
    skyUniforms.uRedW.value = wRed;
    skyUniforms.uOrangeW.value = wOrange;
    skyUniforms.uYellowW.value = wYellow;
    skyUniforms.uGreenW.value = wGreen;
    skyUniforms.uBlueW.value = wBlue;
    skyUniforms.uPurpleW.value = wPurple;
    skyUniforms.uPinkW.value = wPink;
    skyUniforms.uRainbowW.value = wRainbow;

    this.waterMaterial.uniforms.uBoostMode.value = shaderBoostMode;
    this.waterMaterial.uniforms.uBoostColor.value.copy(this.currentMoonColor);
    this.waterMaterial.uniforms.uRedW.value = wRed;
    this.waterMaterial.uniforms.uOrangeW.value = wOrange;
    this.waterMaterial.uniforms.uYellowW.value = wYellow;
    this.waterMaterial.uniforms.uGreenW.value = wGreen;
    this.waterMaterial.uniforms.uBlueW.value = wBlue;
    this.waterMaterial.uniforms.uPurpleW.value = wPurple;
    this.waterMaterial.uniforms.uPinkW.value = wPink;
    this.waterMaterial.uniforms.uRainbowW.value = wRainbow;

    // Yellow & Rainbow combos: golden 5-pointed Bethlehem stars atop every Christmas tree
    const starW = Math.min(1, wYellow + wRainbow);
    this.pineStarsMaterial.uniforms.uStarWeight.value = starW;
    this.pineStarsMesh.visible = starW > 0.005;

    // Pink & Rainbow combos: pink falling snow + a gentle, dreamy pink tint on the ground & tree snow!
    const pinkSnowW = Math.min(1, wPink + wRainbow);
    this.ambientSnowMat.color
      .copy(this.whiteSnowFlakeColor)
      .lerp(this.pinkSnowFlakeColor, pinkSnowW);
    this.ambientSnowMat.size = THREE.MathUtils.lerp(0.28, 0.44, pinkSnowW);
    this.ambientSnowMat.opacity = THREE.MathUtils.lerp(0.62, 0.94, pinkSnowW);

    this.canopySnowMat.color
      .copy(this.whiteSnowFlakeColor)
      .lerp(this.pinkSnowFlakeColor, pinkSnowW);

    // Subtle rose-pink blush on snowy ground, snow-draped pines, boulders & shrubs (both procedural & GLB)
    this.bankMat.color
      .copy(this.baseSnowTint)
      .lerp(this.pinkSnowGroundTint, pinkSnowW * 0.72);
    this.foliageMat.color
      .copy(this.baseSnowTint)
      .lerp(this.pinkSnowGroundTint, pinkSnowW * 0.55);
    this.boulderMat.color
      .copy(this.baseSnowTint)
      .lerp(this.pinkSnowGroundTint, pinkSnowW * 0.5);
    this.shrubMat.color
      .copy(this.baseSnowTint)
      .lerp(this.pinkSnowGroundTint, pinkSnowW * 0.55);
    for (const im of this.glbTreeMeshes) {
      (im.material as THREE.MeshPhysicalMaterial).color
        .copy(this.baseSnowTint)
        .lerp(this.pinkSnowGroundTint, pinkSnowW * 0.52);
    }
    for (const im of this.glbRockMeshes) {
      (im.material as THREE.MeshPhysicalMaterial).color
        .copy(this.baseSnowTint)
        .lerp(this.pinkSnowGroundTint, pinkSnowW * 0.45);
    }
    for (const im of this.glbShrubMeshes) {
      (im.material as THREE.MeshPhysicalMaterial).color
        .copy(this.baseSnowTint)
        .lerp(this.pinkSnowGroundTint, pinkSnowW * 0.5);
    }

    // Subtle atmospheric moonlight tinting per combo
    this.sunLight.color.copy(this.baseSunColor);
    this.rimLight.color.copy(this.baseRimColor);
    this.hemiLight.color.copy(this.baseHemiSky);
    if (wRed > 0.01) {
      this.sunLight.color.lerp(this.scratchLightColor.setHex(0xff5266), wRed * 0.62);
      this.rimLight.color.lerp(this.scratchLightColor.setHex(0xff334e), wRed * 0.55);
    }
    if (wOrange > 0.01) {
      this.sunLight.color.lerp(this.scratchLightColor.setHex(0xff9b4a), wOrange * 0.55);
      this.rimLight.color.lerp(this.scratchLightColor.setHex(0xff7a14), wOrange * 0.5);
    }
    if (wYellow > 0.01) {
      this.sunLight.color.lerp(this.scratchLightColor.setHex(0xffe87a), wYellow * 0.45);
    }
    if (wGreen > 0.01) {
      this.hemiLight.color.lerp(this.scratchLightColor.setHex(0x64dca0), wGreen * 0.55);
      this.rimLight.color.lerp(this.scratchLightColor.setHex(0x34f090), wGreen * 0.52);
    }
    if (wBlue > 0.01) {
      this.sunLight.color.lerp(this.scratchLightColor.setHex(0x66ccff), wBlue * 0.62);
      this.rimLight.color.lerp(this.scratchLightColor.setHex(0x38b6ff), wBlue * 0.6);
    }
    if (wPurple > 0.01) {
      this.hemiLight.color.lerp(this.scratchLightColor.setHex(0x9b7aff), wPurple * 0.5);
      this.rimLight.color.lerp(this.scratchLightColor.setHex(0xa78bfa), wPurple * 0.52);
    }
    if (wPink > 0.01) {
      this.hemiLight.color.lerp(this.scratchLightColor.setHex(0xffb8df), wPink * 0.45);
      this.rimLight.color.lerp(this.scratchLightColor.setHex(0xff80c4), wPink * 0.48);
    }

    // Move directional lights along with skater
    const lookSample = this.spline.sample(skaterS + 30, chorusFactor, this.scratchSample);
    this.sunLight.position.set(lookSample.x - 45, 34, lookSample.z - 55);
    this.sunLight.target.position.set(lookSample.x, 0, lookSample.z);
    this.sunLight.target.updateMatrixWorld();

    this.rimLight.position.set(lookSample.x + 35, 18, lookSample.z + 25);
    this.rimLight.target.position.set(lookSample.x, 0, lookSample.z);
    this.rimLight.target.updateMatrixWorld();

    // Update bass shake spring
    this.bassShakeIntensity = Math.max(0, this.bassShakeIntensity - dt * 2.2);
    this.bassShakePhase += dt * 28.0;

    // Update canopy snow & continuous ambient winter snowfall
    this.updateCanopySnow(dt);
    this.updateAmbientSnow(dt, cameraPosition);

    const windowStart = Math.floor((skaterS - 110) / WINDOW_STEP) * WINDOW_STEP;
    const chorusChanged = Math.abs(chorusFactor - this.lastChorusFactor) > 0.015;
    if (windowStart !== this.lastWindowStart || chorusChanged) {
      this.rebuildRiverAndBanks(windowStart, chorusFactor);
      this.lastWindowStart = windowStart;
      this.lastChorusFactor = chorusFactor;
    }

    this.updateForestInstances(skaterS, chorusFactor);
  }

  private updateCanopySnow(dt: number): void {
    let anyMoved = false;
    for (let i = 0; i < MAX_CANOPY_SNOW; i++) {
      const p = this.canopySnowPool[i];
      if (!p.active) continue;
      anyMoved = true;
      p.age += dt;
      if (p.age >= p.maxAge || p.y < 0.05) {
        p.active = false;
        this.canopySnowPositions[i * 3 + 1] = -999;
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      this.canopySnowPositions[i * 3] = p.x;
      this.canopySnowPositions[i * 3 + 1] = p.y;
      this.canopySnowPositions[i * 3 + 2] = p.z;
    }
    if (anyMoved) {
      this.canopySnowGeo.attributes.position.needsUpdate = true;
    }
  }

  private updateAmbientSnow(dt: number, cameraPosition: THREE.Vector3): void {
    const t = performance.now() * 0.001;
    const boxW = 70;
    const boxH = 22;
    const halfW = boxW * 0.5;

    for (let i = 0; i < MAX_AMBIENT_SNOW; i++) {
      const idx = i * 3;
      this.ambientSnowOffsets[idx] += Math.sin(t * 0.8 + i) * 0.9 * dt;
      this.ambientSnowOffsets[idx + 1] -= (1.5 + (i % 5) * 0.25) * dt;
      this.ambientSnowOffsets[idx + 2] += Math.cos(t * 0.6 + i * 1.3) * 0.7 * dt;

      // Wrap seamlessly inside camera-centered volume
      let rx =
        ((((this.ambientSnowOffsets[idx] - cameraPosition.x + halfW) % boxW) +
          boxW) %
          boxW) -
        halfW;
      const ry =
        (((this.ambientSnowOffsets[idx + 1] % boxH) + boxH) % boxH) + 0.4;
      let rz =
        ((((this.ambientSnowOffsets[idx + 2] - cameraPosition.z + halfW) % boxW) +
          boxW) %
          boxW) -
        halfW;

      // Keep snowflakes at least 6m from the camera lens so no single flake blurs close up
      const camDistSq = rx * rx + (ry - cameraPosition.y) * (ry - cameraPosition.y) + rz * rz;
      if (camDistSq < 36.0) {
        const horizLen = Math.hypot(rx, rz);
        if (horizLen > 0.01) {
          rx = (rx / horizLen) * 8.0;
          rz = (rz / horizLen) * 8.0;
        } else {
          rx = 8.0;
        }
      }

      this.ambientSnowPositions[idx] = cameraPosition.x + rx;
      this.ambientSnowPositions[idx + 1] = ry;
      this.ambientSnowPositions[idx + 2] = cameraPosition.z + rz;
    }
    this.ambientSnowGeo.attributes.position.needsUpdate = true;
  }

  private rebuildRiverAndBanks(windowStart: number, chorusFactor: number): void {
    const originSample = this.spline.sample(windowStart, chorusFactor);
    const ox = originSample.x;
    const oz = originSample.z;

    this.waterMesh.position.set(ox, 0, oz);
    this.leftBankMesh.position.set(ox, 0, oz);
    this.rightBankMesh.position.set(ox, 0, oz);

    const waterPos = this.waterGeometry.attributes.position as THREE.BufferAttribute;
    const waterUv = this.waterGeometry.attributes.uv as THREE.BufferAttribute;

    const lPos = this.leftBankGeo.attributes.position as THREE.BufferAttribute;
    const lCol = this.leftBankGeo.attributes.color as THREE.BufferAttribute;
    const lUv = this.leftBankGeo.attributes.uv as THREE.BufferAttribute;

    const rPos = this.rightBankGeo.attributes.position as THREE.BufferAttribute;
    const rCol = this.rightBankGeo.attributes.color as THREE.BufferAttribute;
    const rUv = this.rightBankGeo.attributes.uv as THREE.BufferAttribute;

    // Profile lateral distances outside riverHalfWidth and corresponding elevations
    const offsets = [-0.4, 1.4, 4.5, 11.0, 22.0, 36.0, 56.0];
    const heights = [-0.12, 0.35, 1.15, 2.25, 3.8, 6.4, 11.5];

    for (let r = 0; r < WINDOW_ROWS; r++) {
      const s = windowStart + r * WINDOW_STEP;
      const sample = this.spline.sample(s, chorusFactor, this.scratchSample);
      const lx = sample.x - ox;
      const lz = sample.z - oz;
      const hw = sample.halfWidth;

      // Water row (left, center, right)
      const wIdx = r * 3;
      waterPos.setXYZ(wIdx, lx - sample.rx * (hw + 0.5), 0, lz - sample.rz * (hw + 0.5));
      waterPos.setXYZ(wIdx + 1, lx, 0, lz);
      waterPos.setXYZ(wIdx + 2, lx + sample.rx * (hw + 0.5), 0, lz + sample.rz * (hw + 0.5));

      waterUv.setXY(wIdx, -1, s * 0.25);
      waterUv.setXY(wIdx + 1, 0, s * 0.25);
      waterUv.setXY(wIdx + 2, 1, s * 0.25);

      // Left & right snow banks
      for (let c = 0; c < BANK_PROFILE_STEPS; c++) {
        const dist = hw + offsets[c];
        const undulation =
          c >= 2 ? 0.35 * Math.sin(0.05 * s + c * 1.4) : 0;
        const y = heights[c] + undulation;

        const shade = THREE.MathUtils.clamp(0.84 + c * 0.022, 0.82, 0.96);
        const idx = r * BANK_PROFILE_STEPS + c;

        // Left bank goes outward in -R direction; c=0 (inner) -> c=6 (outer left)
        const lWx = lx - sample.rx * dist;
        const lWz = lz - sample.rz * dist;
        lPos.setXYZ(idx, lWx, y, lWz);
        lCol.setXYZ(idx, shade * 0.96, shade * 0.98, shade * 1.0);
        lUv.setXY(idx, c * 0.6, s * 0.08);

        // Right bank c=0 (outer right) -> c=6 (inner) so winding matches +Y upward normals
        const rc = BANK_PROFILE_STEPS - 1 - c;
        const rDist = hw + offsets[rc];
        const rUndul = rc >= 2 ? 0.35 * Math.sin(0.05 * s + rc * 1.4 + 2.1) : 0;
        const rY = heights[rc] + rUndul;
        const rShade = THREE.MathUtils.clamp(0.84 + rc * 0.022, 0.82, 0.96);

        const rWx = lx + sample.rx * rDist;
        const rWz = lz + sample.rz * rDist;
        rPos.setXYZ(idx, rWx, rY, rWz);
        rCol.setXYZ(idx, rShade * 0.96, rShade * 0.98, rShade * 1.0);
        rUv.setXY(idx, rc * 0.6, s * 0.08);
      }
    }

    waterPos.needsUpdate = true;
    waterUv.needsUpdate = true;
    lPos.needsUpdate = true;
    lCol.needsUpdate = true;
    lUv.needsUpdate = true;
    this.leftBankGeo.computeVertexNormals();

    rPos.needsUpdate = true;
    rCol.needsUpdate = true;
    rUv.needsUpdate = true;
    this.rightBankGeo.computeVertexNormals();
  }

  private updateForestInstances(skaterS: number, chorusFactor: number): void {
    this.lastForestSkaterS = skaterS;
    this.lastForestChorus = chorusFactor;
    const startSlot = Math.floor((skaterS - 102) / TREE_SPACING);
    const endSlot = Math.floor((skaterS + 234) / TREE_SPACING);

    let treeIdx = 0;
    const glbTreeCounts = this.glbTreeMeshes.map(() => 0);
    let boulderIdx = 0;
    const glbRockCounts = this.glbRockMeshes.map(() => 0);
    let lanternIdx = 0;
    let logIdx = 0;
    const glbLogCounts = this.glbLogMeshes.map(() => 0);
    let shrubIdx = 0;
    const glbShrubCounts = this.glbShrubMeshes.map(() => 0);
    let iceShelfIdx = 0;
    const glbIceCounts = this.glbIceShelfMeshes.map(() => 0);

    for (let slot = startSlot; slot <= endSlot; slot++) {
      const s = slot * TREE_SPACING;
      const sample = this.spline.sample(s, chorusFactor, this.scratchSample);

      // 2-3 trees per side per slot
      for (const side of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          if (treeIdx >= MAX_TREES) break;
          const h1 = this.seededHash2D(slot * 3 + k, side);
          if (k === 2 && h1 < 0.45) continue;

          const h2 = this.seededHash2D(slot * 5 + k * 7, side + 11);
          const h3 = this.seededHash2D(slot * 11 + k * 3, side + 23);

          const lateralDist =
            sample.halfWidth + 2.8 + k * 5.2 + h1 * 4.5;
          const jitterS = (h2 - 0.5) * 2.1;

          const posS = s + jitterS;
          const posSample =
            Math.abs(jitterS) > 0.2
              ? this.spline.sample(posS, chorusFactor, this.scratchSample)
              : sample;

          const wx = posSample.x + posSample.rx * (side * lateralDist);
          const wz = posSample.z + posSample.rz * (side * lateralDist);
          const groundY = this.estimateBankHeight(lateralDist - posSample.halfWidth);

          const scaleXZ = 0.8 + h2 * 0.75;
          const scaleY = 0.85 + h3 * 0.95;

          // Bass shake on nearby trees ahead
          let tiltX = 0;
          let tiltZ = 0;
          if (
            this.bassShakeIntensity > 0.02 &&
            posS > skaterS - 8 &&
            posS < skaterS + 95
          ) {
            const distFactor = 1 - Math.abs(posS - (skaterS + 30)) / 75;
            const sway =
              Math.sin(this.bassShakePhase + slot * 0.7 + k) *
              0.08 *
              this.bassShakeIntensity *
              Math.max(0.2, distFactor);
            tiltX = sway;
            tiltZ = sway * 0.7;
          }

          this.scratchPos.set(wx, groundY - 0.15, wz);
          this.scratchEuler.set(tiltX, h1 * Math.PI * 2, tiltZ);
          this.scratchQuat.setFromEuler(this.scratchEuler);
          this.scratchScale.set(scaleXZ, scaleY, scaleXZ);
          this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);

          let treeApexHeight = 6.18;
          if (this.glbTreeMeshes.length > 0) {
            const vIdx =
              Math.abs(slot * 7 + k * 3 + (side > 0 ? 1 : 0)) %
              this.glbTreeMeshes.length;
            this.glbTreeMeshes[vIdx].setMatrixAt(
              glbTreeCounts[vIdx]++,
              this.scratchMat
            );
            // Match Christmas light spiral scale & tree topper height to the selected tree variant
            const lightScaleY = vIdx === 0 ? 1.0 : vIdx === 1 ? 0.9 : 0.8;
            const lightScaleXZ = vIdx === 0 ? 1.04 : vIdx === 1 ? 1.06 : 1.12;
            treeApexHeight = vIdx === 0 ? 6.1 : vIdx === 1 ? 5.5 : 4.9;
            this.scratchScale.set(
              scaleXZ * lightScaleXZ,
              scaleY * lightScaleY,
              scaleXZ * lightScaleXZ
            );
            this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
            this.pineLightsMesh.setMatrixAt(treeIdx, this.scratchMat);
          } else {
            this.pineFoliageMesh.setMatrixAt(treeIdx, this.scratchMat);
            this.pineTrunkMesh.setMatrixAt(treeIdx, this.scratchMat);
            this.pineLightsMesh.setMatrixAt(treeIdx, this.scratchMat);
          }

          // Place golden Christmas star right on the apex of every tree (tracking bass sway too!)
          this.scratchScale.set(0, treeApexHeight * scaleY + 0.16, 0).applyQuaternion(this.scratchQuat);
          this.scratchPos.set(
            wx + this.scratchScale.x,
            groundY - 0.15 + this.scratchScale.y,
            wz + this.scratchScale.z
          );
          const starScale = 0.9 + scaleY * 0.32;
          this.scratchScale.set(starScale, starScale, starScale);
          this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
          this.pineStarsMesh.setMatrixAt(treeIdx, this.scratchMat);
          treeIdx++;
        }

        // Occasional riverside snow-capped granite boulders
        if (boulderIdx < MAX_BOULDERS && this.seededHash2D(slot * 17, side * 5) > 0.76) {
          const bh1 = this.seededHash2D(slot * 19, side + 31);
          const bh2 = this.seededHash2D(slot * 23, side + 41);
          const dist = sample.halfWidth + 0.8 + bh1 * 5.2;
          const wx = sample.x + sample.rx * (side * dist);
          const wz = sample.z + sample.rz * (side * dist);
          const groundY = this.estimateBankHeight(dist - sample.halfWidth);

          const rockY = this.glbRockMeshes.length > 0 ? groundY - 0.1 : groundY + 0.12;
          this.scratchPos.set(wx, rockY, wz);
          this.scratchEuler.set((bh1 - 0.5) * 0.12, bh2 * Math.PI * 2, (bh2 - 0.5) * 0.12);
          this.scratchQuat.setFromEuler(this.scratchEuler);
          if (this.glbRockMeshes.length > 0) {
            const uniformScale = 0.85 + bh1 * 0.65;
            this.scratchScale.set(uniformScale, uniformScale, uniformScale);
          } else {
            this.scratchScale.set(
              0.7 + bh1 * 0.95,
              0.6 + bh2 * 0.55,
              0.7 + bh2 * 0.9
            );
          }
          this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
          if (this.glbRockMeshes.length > 0) {
            const rIdx =
              Math.abs(slot * 5 + (side > 0 ? 2 : 0)) % this.glbRockMeshes.length;
            this.glbRockMeshes[rIdx].setMatrixAt(
              glbRockCounts[rIdx]++,
              this.scratchMat
            );
          } else {
            this.boulderMesh.setMatrixAt(boulderIdx, this.scratchMat);
          }
          boulderIdx++;
        }

        // Warm Nordic trail lantern posts spaced along alternating banks (~every 33 m)
        const lanternSlot = ((slot % 11) + 11) % 11 === 0;
        const lanternSide = (Math.floor(slot / 11) % 2 === 0 ? -1 : 1);
        if (lanternIdx < MAX_LANTERNS && lanternSlot && side === lanternSide) {
          const dist = sample.halfWidth + 1.55;
          const wx = sample.x + sample.rx * (side * dist);
          const wz = sample.z + sample.rz * (side * dist);
          const groundY = this.estimateBankHeight(dist - sample.halfWidth);

          // Face lantern arm inward toward the river (-side * right vector)
          const inwardAngle = Math.atan2(-side * sample.rx, -side * sample.rz);
          this.scratchPos.set(wx, groundY - 0.08, wz);
          this.scratchEuler.set(0, inwardAngle, 0);
          this.scratchQuat.setFromEuler(this.scratchEuler);
          this.scratchScale.set(1.05, 1.05, 1.05);
          this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
          if (this.glbLanternMesh) {
            this.glbLanternMesh.setMatrixAt(lanternIdx, this.scratchMat);
          } else {
            this.lanternPostMesh.setMatrixAt(lanternIdx, this.scratchMat);
          }
          this.lanternGlowMesh.setMatrixAt(lanternIdx, this.scratchMat);
          lanternIdx++;
        }

        // Snow-dusted fallen timber logs along the slopes
        if (logIdx < MAX_LOGS && this.seededHash2D(slot * 29, side * 13) > 0.84) {
          const lh1 = this.seededHash2D(slot * 31, side + 53);
          const lh2 = this.seededHash2D(slot * 37, side + 61);
          const dist = sample.halfWidth + 2.4 + lh1 * 8.5;
          const wx = sample.x + sample.rx * (side * dist);
          const wz = sample.z + sample.rz * (side * dist);
          const groundY = this.estimateBankHeight(dist - sample.halfWidth);

          const logY = this.glbLogMeshes.length > 0 ? groundY - 0.08 : groundY + 0.02;
          this.scratchPos.set(wx, logY, wz);
          this.scratchEuler.set(0, lh2 * Math.PI * 2, side * -0.1);
          this.scratchQuat.setFromEuler(this.scratchEuler);
          const sLog = 0.85 + lh1 * 0.55;
          this.scratchScale.set(sLog, sLog, sLog);
          this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
          if (this.glbLogMeshes.length > 0) {
            const lIdx = Math.abs(slot * 3 + (side > 0 ? 1 : 0)) % this.glbLogMeshes.length;
            this.glbLogMeshes[lIdx].setMatrixAt(glbLogCounts[lIdx]++, this.scratchMat);
          } else {
            this.fallenLogMesh.setMatrixAt(logIdx, this.scratchMat);
          }
          logIdx++;
        }

        // Snow-tufted forest shrubs nestled around trees and banks
        if (shrubIdx < MAX_SHRUBS && this.seededHash2D(slot * 41, side * 7) > 0.54) {
          const sh1 = this.seededHash2D(slot * 43, side + 71);
          const sh2 = this.seededHash2D(slot * 47, side + 79);
          const dist = sample.halfWidth + 1.8 + sh1 * 10.5;
          const wx = sample.x + sample.rx * (side * dist);
          const wz = sample.z + sample.rz * (side * dist);
          const groundY = this.estimateBankHeight(dist - sample.halfWidth);

          this.scratchPos.set(wx, groundY - 0.1, wz);
          this.scratchEuler.set(0, sh2 * Math.PI * 2, 0);
          this.scratchQuat.setFromEuler(this.scratchEuler);
          const sShrub = 0.8 + sh1 * 0.7;
          this.scratchScale.set(sShrub, sShrub, sShrub);
          this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
          if (this.glbShrubMeshes.length > 0) {
            const sIdx = Math.abs(slot * 7 + (side > 0 ? 2 : 0)) % this.glbShrubMeshes.length;
            this.glbShrubMeshes[sIdx].setMatrixAt(glbShrubCounts[sIdx]++, this.scratchMat);
          } else {
            this.shrubMesh.setMatrixAt(shrubIdx, this.scratchMat);
          }
          shrubIdx++;
        }

        // Jagged crystalline ice shelves perched up on the snowy banks (clear of the skating ice path)
        if (iceShelfIdx < MAX_ICE_SHELVES && this.seededHash2D(slot * 53, side * 11) > 0.66) {
          const ih1 = this.seededHash2D(slot * 59, side + 83);
          const ih2 = this.seededHash2D(slot * 61, side + 89);
          const bankOffset = 2.5 + ih1 * 1.8;
          const dist = sample.halfWidth + bankOffset;
          const wx = sample.x + sample.rx * (side * dist);
          const wz = sample.z + sample.rz * (side * dist);
          const groundY = this.estimateBankHeight(bankOffset);
          const inwardAngle = Math.atan2(-side * sample.rx, -side * sample.rz);

          const iceY = this.glbIceShelfMeshes.length > 0 ? groundY - 0.08 : groundY + 0.06;
          this.scratchPos.set(wx, iceY, wz);
          this.scratchEuler.set(
            this.glbIceShelfMeshes.length > 0 ? 0.06 : 0.16,
            inwardAngle + (ih2 - 0.5) * 0.45,
            0,
            'YXZ'
          );
          this.scratchQuat.setFromEuler(this.scratchEuler);
          if (this.glbIceShelfMeshes.length > 0) {
            const sIce = 0.85 + ih1 * 0.65;
            this.scratchScale.set(sIce, sIce, sIce);
          } else {
            this.scratchScale.set(0.7 + ih1 * 0.65, 0.9, 0.65 + ih2 * 0.55);
          }
          this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
          if (this.glbIceShelfMeshes.length > 0) {
            const iIdx = Math.abs(slot * 5 + (side > 0 ? 1 : 0)) % this.glbIceShelfMeshes.length;
            this.glbIceShelfMeshes[iIdx].setMatrixAt(glbIceCounts[iIdx]++, this.scratchMat);
          } else {
            this.iceShelfMesh.setMatrixAt(iceShelfIdx, this.scratchMat);
          }
          iceShelfIdx++;
        }
      }
    }

    if (this.glbTreeMeshes.length > 0) {
      for (let i = 0; i < this.glbTreeMeshes.length; i++) {
        this.glbTreeMeshes[i].count = glbTreeCounts[i];
        this.glbTreeMeshes[i].instanceMatrix.needsUpdate = true;
      }
    } else {
      this.pineFoliageMesh.count = treeIdx;
      this.pineTrunkMesh.count = treeIdx;
      this.pineFoliageMesh.instanceMatrix.needsUpdate = true;
      this.pineTrunkMesh.instanceMatrix.needsUpdate = true;
    }
    this.pineLightsMesh.count = treeIdx;
    this.pineLightsMesh.instanceMatrix.needsUpdate = true;
    this.pineStarsMesh.count = treeIdx;
    this.pineStarsMesh.instanceMatrix.needsUpdate = true;

    if (this.glbRockMeshes.length > 0) {
      for (let i = 0; i < this.glbRockMeshes.length; i++) {
        this.glbRockMeshes[i].count = glbRockCounts[i];
        this.glbRockMeshes[i].instanceMatrix.needsUpdate = true;
      }
    } else {
      this.boulderMesh.count = boulderIdx;
      this.boulderMesh.instanceMatrix.needsUpdate = true;
    }

    if (this.glbLanternMesh) {
      this.glbLanternMesh.count = lanternIdx;
      this.glbLanternMesh.instanceMatrix.needsUpdate = true;
    } else {
      this.lanternPostMesh.count = lanternIdx;
      this.lanternPostMesh.instanceMatrix.needsUpdate = true;
    }
    this.lanternGlowMesh.count = lanternIdx;
    this.lanternGlowMesh.instanceMatrix.needsUpdate = true;

    if (this.glbLogMeshes.length > 0) {
      for (let i = 0; i < this.glbLogMeshes.length; i++) {
        this.glbLogMeshes[i].count = glbLogCounts[i];
        this.glbLogMeshes[i].instanceMatrix.needsUpdate = true;
      }
    } else {
      this.fallenLogMesh.count = logIdx;
      this.fallenLogMesh.instanceMatrix.needsUpdate = true;
    }

    if (this.glbShrubMeshes.length > 0) {
      for (let i = 0; i < this.glbShrubMeshes.length; i++) {
        this.glbShrubMeshes[i].count = glbShrubCounts[i];
        this.glbShrubMeshes[i].instanceMatrix.needsUpdate = true;
      }
    } else {
      this.shrubMesh.count = shrubIdx;
      this.shrubMesh.instanceMatrix.needsUpdate = true;
    }

    if (this.glbIceShelfMeshes.length > 0) {
      for (let i = 0; i < this.glbIceShelfMeshes.length; i++) {
        this.glbIceShelfMeshes[i].count = glbIceCounts[i];
        this.glbIceShelfMeshes[i].instanceMatrix.needsUpdate = true;
      }
    } else {
      this.iceShelfMesh.count = iceShelfIdx;
      this.iceShelfMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private estimateBankHeight(offsetFromWater: number): number {
    if (offsetFromWater <= 1.4) {
      return THREE.MathUtils.lerp(-0.1, 0.35, Math.max(0, offsetFromWater / 1.4));
    }
    if (offsetFromWater <= 4.5) {
      return THREE.MathUtils.lerp(0.35, 1.15, (offsetFromWater - 1.4) / 3.1);
    }
    if (offsetFromWater <= 11.0) {
      return THREE.MathUtils.lerp(1.15, 2.25, (offsetFromWater - 4.5) / 6.5);
    }
    if (offsetFromWater <= 22.0) {
      return THREE.MathUtils.lerp(2.25, 3.8, (offsetFromWater - 11.0) / 11.0);
    }
    return 3.8 + (offsetFromWater - 22.0) * 0.18;
  }
}
