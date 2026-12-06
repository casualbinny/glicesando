import * as THREE from 'three';
import { RAINBOW_BANDS } from '../audio/BandPalette';
import { REGULAR_STANCE_HALF_WIDTH } from '../game/SkaterController';
import { RiverSpline, SplineSample } from './RiverSpline';

const MAX_WAKE_POINTS = 260;
const MELT_DURATION_SEC = 2.8;
const SAMPLE_MIN_DS = 0.28;
const STRIP_COUNT = 3; // 0 = left/center blade, 1 = right blade, 2 = subtle between-blade hitbox sheen

export interface BladeWorldPositions {
  lx: number;
  lz: number;
  rx: number;
  rz: number;
}

export interface TrailBoostVisual {
  mode: 'none' | 'single' | 'rainbow';
  colorHex: number;
  stackIntensity: number; // 0..1
}

interface WakePoint {
  s: number;
  d: number;
  lx: number;
  lz: number;
  rx: number;
  rz: number;
  bladeHalfSpan: number;
  age: number;
  bladeLineHalfWidth: number;
  alpha: number;
  r: number;
  g: number;
  b: number;
}

export interface WakeMeshOptions {
  opacityScale?: number;
  baseColorHex?: number;
}

export class WakeMesh {
  readonly mesh: THREE.Mesh;

  private readonly spline: RiverSpline;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly positions: Float32Array;
  private readonly uvs: Float32Array;
  private readonly colors: Float32Array;
  private readonly indices: Uint32Array;
  private readonly points: WakePoint[] = [];
  private readonly opacityScale: number;
  private readonly baseColor: THREE.Color;

  private lastSampleS = Number.NEGATIVE_INFINITY;
  private readonly scratchColor = new THREE.Color();
  private readonly rainbowColors = RAINBOW_BANDS.map((b) => new THREE.Color(b.hex));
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
    wakeTexture: THREE.CanvasTexture,
    scene: THREE.Scene,
    options?: WakeMeshOptions
  ) {
    this.spline = spline;
    this.opacityScale = options?.opacityScale ?? 1.0;
    this.baseColor = new THREE.Color(options?.baseColorHex ?? 0xe8f3ff);

    const vertsPerStrip = MAX_WAKE_POINTS * 2;
    const maxVerts = vertsPerStrip * STRIP_COUNT;
    const maxIndices = (MAX_WAKE_POINTS - 1) * 6 * STRIP_COUNT;

    this.positions = new Float32Array(maxVerts * 3);
    this.uvs = new Float32Array(maxVerts * 2);
    this.colors = new Float32Array(maxVerts * 4);
    this.indices = new Uint32Array(maxIndices);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(this.uvs, 2));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 4));
    this.geometry.setIndex(new THREE.BufferAttribute(this.indices, 1));
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.MeshBasicMaterial({
      map: wakeTexture,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }

  private fallbackBladePositions(
    s: number,
    d: number,
    bladeHalfSpan: number
  ): BladeWorldPositions {
    const sample = this.spline.sample(s, 0, this.scratchSample);
    const leftD = d - bladeHalfSpan;
    const rightD = d + bladeHalfSpan;
    return {
      lx: sample.x + sample.rx * leftD,
      lz: sample.z + sample.rz * leftD,
      rx: sample.x + sample.rx * rightD,
      rz: sample.z + sample.rz * rightD,
    };
  }

  reset(
    skaterS: number,
    skaterD: number,
    bladeHalfSpan = REGULAR_STANCE_HALF_WIDTH
  ): void {
    this.points.length = 0;
    this.lastSampleS = skaterS - 1.0;
    const p0 = this.fallbackBladePositions(skaterS - 1.0, skaterD, bladeHalfSpan);
    const p1 = this.fallbackBladePositions(skaterS, skaterD, bladeHalfSpan);
    this.points.push({
      s: skaterS - 1.0,
      d: skaterD,
      lx: p0.lx,
      lz: p0.lz,
      rx: p0.rx,
      rz: p0.rz,
      bladeHalfSpan,
      age: 0.2,
      bladeLineHalfWidth: 0.085,
      alpha: 0.78,
      r: 0.91,
      g: 0.95,
      b: 1.0,
    });
    this.points.push({
      s: skaterS,
      d: skaterD,
      lx: p1.lx,
      lz: p1.lz,
      rx: p1.rx,
      rz: p1.rz,
      bladeHalfSpan,
      age: 0,
      bladeLineHalfWidth: 0.085,
      alpha: 0.84,
      r: 0.91,
      g: 0.95,
      b: 1.0,
    });
    this.rebuildGeometry();
  }

  private resolveTrailColor(
    s: number,
    visual?: TrailBoostVisual
  ): { r: number; g: number; b: number } {
    if (!visual || visual.mode === 'none') {
      return { r: this.baseColor.r, g: this.baseColor.g, b: this.baseColor.b };
    }

    if (visual.mode === 'rainbow') {
      const cycle = ((s * 0.09) % 7 + 7) % 7;
      const idxA = Math.floor(cycle);
      const idxB = (idxA + 1) % 7;
      const frac = cycle - idxA;
      this.scratchColor
        .copy(this.rainbowColors[idxA])
        .lerp(this.rainbowColors[idxB], frac);
      const lift = 0.12 + visual.stackIntensity * 0.25;
      return {
        r: Math.min(1, this.scratchColor.r + lift),
        g: Math.min(1, this.scratchColor.g + lift),
        b: Math.min(1, this.scratchColor.b + lift),
      };
    }

    this.scratchColor.setHex(visual.colorHex);
    const lift = 0.1 + visual.stackIntensity * 0.25;
    return {
      r: Math.min(1, this.scratchColor.r + lift),
      g: Math.min(1, this.scratchColor.g + lift),
      b: Math.min(1, this.scratchColor.b + lift),
    };
  }

  update(
    dt: number,
    skaterS: number,
    skaterD: number,
    carveIntensity: number,
    boostVisual?: TrailBoostVisual,
    bladeHalfSpan = REGULAR_STANCE_HALF_WIDTH,
    blades?: BladeWorldPositions
  ): void {
    for (let i = this.points.length - 1; i >= 0; i--) {
      this.points[i].age += dt;
      if (this.points[i].age >= MELT_DURATION_SEC + 0.15) {
        this.points.splice(0, i + 1);
        break;
      }
    }

    const isBoosted = boostVisual !== undefined && boostVisual.mode !== 'none';
    const stackLift = boostVisual ? boostVisual.stackIntensity : 0;
    const bladeLineHalfWidth = 0.085 + carveIntensity * 0.02 + stackLift * 0.025;
    const baseAlpha = isBoosted ? 0.95 + stackLift * 0.05 : 0.8;
    const col = this.resolveTrailColor(skaterS, boostVisual);
    const resolved =
      blades ?? this.fallbackBladePositions(skaterS, skaterD, bladeHalfSpan);

    // Self-heal if skater teleported / reset river seed (prevents stretching trails across the map)
    if (this.points.length > 0) {
      const head = this.points[this.points.length - 1];
      const jumpDist = Math.hypot(resolved.lx - head.lx, resolved.lz - head.lz);
      if (skaterS < this.lastSampleS - 1.0 || jumpDist > 12.0) {
        this.reset(skaterS, skaterD, bladeHalfSpan);
        return;
      }
    }

    if (skaterS - this.lastSampleS >= SAMPLE_MIN_DS || this.points.length < 2) {
      this.points.push({
        s: skaterS,
        d: skaterD,
        lx: resolved.lx,
        lz: resolved.lz,
        rx: resolved.rx,
        rz: resolved.rz,
        bladeHalfSpan,
        age: 0,
        bladeLineHalfWidth,
        alpha: baseAlpha,
        r: col.r,
        g: col.g,
        b: col.b,
      });
      this.lastSampleS = skaterS;
      if (this.points.length > MAX_WAKE_POINTS) {
        this.points.shift();
      }
    } else if (this.points.length > 0) {
      const head = this.points[this.points.length - 1];
      head.s = skaterS;
      head.d = skaterD;
      head.lx = resolved.lx;
      head.lz = resolved.lz;
      head.rx = resolved.rx;
      head.rz = resolved.rz;
      head.bladeHalfSpan = bladeHalfSpan;
      head.age = 0;
      head.bladeLineHalfWidth = bladeLineHalfWidth;
      head.alpha = baseAlpha;
      head.r = col.r;
      head.g = col.g;
      head.b = col.b;
    }

    this.rebuildGeometry();
  }

  private writeStripVertex(
    vIdx: number,
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    r: number,
    g: number,
    b: number,
    a: number
  ): void {
    this.positions[vIdx * 3] = x;
    this.positions[vIdx * 3 + 1] = y;
    this.positions[vIdx * 3 + 2] = z;

    this.uvs[vIdx * 2] = u;
    this.uvs[vIdx * 2 + 1] = v;

    this.colors[vIdx * 4] = r;
    this.colors[vIdx * 4 + 1] = g;
    this.colors[vIdx * 4 + 2] = b;
    this.colors[vIdx * 4 + 3] = a;
  }

  private rebuildGeometry(): void {
    const count = this.points.length;
    if (count < 2) {
      this.geometry.setDrawRange(0, 0);
      return;
    }

    const vertsPerStrip = MAX_WAKE_POINTS * 2;
    const leftBase = 0;
    const rightBase = vertsPerStrip;
    const fillBase = vertsPerStrip * 2;

    for (let i = 0; i < count; i++) {
      const pt = this.points[i];
      const prevPt = i > 0 ? this.points[i - 1] : pt;
      const nextPt = i < count - 1 ? this.points[i + 1] : pt;

      const meltT = Math.min(1, pt.age / MELT_DURATION_SEC);
      const fade = (1 - meltT) * (1 - meltT) * pt.alpha * this.opacityScale;
      const span = pt.bladeHalfSpan;
      const lineHalfW = pt.bladeLineHalfWidth;
      const vCoord = pt.s * 0.4;

      // Twin-blade visibility factor (0 when tucked inline into 1 single trail, 1 when upright)
      const twinFactor = Math.min(1, span / 0.12);

      // Compute perpendicular ribbon normals along each blade's true travel direction in XZ
      let ltx = nextPt.lx - prevPt.lx;
      let ltz = nextPt.lz - prevPt.lz;
      let lLen = Math.hypot(ltx, ltz);
      let lnx: number;
      let lnz: number;
      if (lLen > 1e-4) {
        ltx /= lLen;
        ltz /= lLen;
        lnx = -ltz;
        lnz = ltx;
      } else {
        const sample = this.spline.sample(pt.s, 0, this.scratchSample);
        lnx = sample.rx;
        lnz = sample.rz;
      }

      let rtx = nextPt.rx - prevPt.rx;
      let rtz = nextPt.rz - prevPt.rz;
      let rLen = Math.hypot(rtx, rtz);
      let rnx: number;
      let rnz: number;
      if (rLen > 1e-4) {
        rtx /= rLen;
        rtz /= rLen;
        rnx = -rtz;
        rnz = rtx;
      } else {
        rnx = lnx;
        rnz = lnz;
      }

      // 1. Left blade trail (tracks exact left skate blade; becomes centered trail when tucked)
      const lcx = pt.lx;
      const lcz = pt.lz;
      const lv = leftBase + i * 2;
      this.writeStripVertex(
        lv,
        lcx - lnx * lineHalfW,
        0.035,
        lcz - lnz * lineHalfW,
        0,
        vCoord,
        pt.r,
        pt.g,
        pt.b,
        fade
      );
      this.writeStripVertex(
        lv + 1,
        lcx + lnx * lineHalfW,
        0.035,
        lcz + lnz * lineHalfW,
        1,
        vCoord,
        pt.r,
        pt.g,
        pt.b,
        fade
      );

      // 2. Right blade trail (tracks exact right skate blade; fades cleanly when tucked inline)
      const rcx = pt.rx;
      const rcz = pt.rz;
      const rv = rightBase + i * 2;
      const rightAlpha = fade * twinFactor;
      this.writeStripVertex(
        rv,
        rcx - rnx * lineHalfW,
        0.036,
        rcz - rnz * lineHalfW,
        0,
        vCoord,
        pt.r,
        pt.g,
        pt.b,
        rightAlpha
      );
      this.writeStripVertex(
        rv + 1,
        rcx + rnx * lineHalfW,
        0.036,
        rcz + rnz * lineHalfW,
        1,
        vCoord,
        pt.r,
        pt.g,
        pt.b,
        rightAlpha
      );

      // 3. Subtle frosted hitbox corridor sheen between the two tracks (disappears when tucked)
      const fv = fillBase + i * 2;
      const fillAlpha = fade * twinFactor * 0.14;
      this.writeStripVertex(
        fv,
        lcx,
        0.031,
        lcz,
        0.5,
        vCoord,
        pt.r,
        pt.g,
        pt.b,
        fillAlpha
      );
      this.writeStripVertex(
        fv + 1,
        rcx,
        0.031,
        rcz,
        0.5,
        vCoord,
        pt.r,
        pt.g,
        pt.b,
        fillAlpha
      );
    }

    // Build triangle indices for all 3 strips up to current `count`
    let idxPtr = 0;
    for (const base of [fillBase, leftBase, rightBase]) {
      for (let i = 0; i < count - 1; i++) {
        const a = base + i * 2;
        const b = a + 2;
        this.indices[idxPtr++] = a;
        this.indices[idxPtr++] = a + 1;
        this.indices[idxPtr++] = b;
        this.indices[idxPtr++] = a + 1;
        this.indices[idxPtr++] = b + 1;
        this.indices[idxPtr++] = b;
      }
    }

    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.uv.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
    this.geometry.index!.needsUpdate = true;
    this.geometry.setDrawRange(0, idxPtr);
  }
}
