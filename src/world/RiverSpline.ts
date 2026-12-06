import { mulberry32 } from './prng';

export interface SplineSample {
  s: number;
  x: number;
  z: number;
  tx: number;
  tz: number;
  rx: number;
  rz: number;
  heading: number;
  curvature: number;
  halfWidth: number;
}

export interface WorldPointLike {
  x: number;
  y: number;
  z: number;
}

export const SPLINE_STEP = 2.0;

/**
 * Computes the analytical river heading angle theta(s) in radians.
 * Bounded strictly within |theta| <= 0.96 rad (< 55 deg), guaranteeing
 * cos(theta) > 0.57 so the river always progresses forward along -Z
 * and never self-intersects.
 */
export function evaluateHeading(s: number): number {
  return (
    0.62 * Math.sin(0.018 * s) +
    0.24 * Math.sin(0.043 * s) +
    0.10 * Math.sin(0.075 * s)
  );
}

/**
 * Exact analytical derivative d(theta)/ds (curvature).
 * Positive curvature bends right (+d); negative curvature bends left (-d).
 */
export function evaluateCurvature(s: number): number {
  return (
    0.62 * 0.018 * Math.cos(0.018 * s) +
    0.24 * 0.043 * Math.cos(0.043 * s) +
    0.10 * 0.075 * Math.cos(0.075 * s)
  );
}

/**
 * Infinite C2 procedural river spline using a rolling RK4-integrated sample cache.
 */
export class RiverSpline {
  private readonly step = SPLINE_STEP;
  private readonly samples: Array<{ s: number; x: number; z: number }> = [];
  private baseIndex = 0;

  private seed = 0;
  private a1 = 0.62;
  private a2 = 0.24;
  private a3 = 0.1;
  private f1 = 0.018;
  private f2 = 0.043;
  private f3 = 0.075;
  private p1 = 0;
  private p2 = 0;
  private p3 = 0;
  private widthPhase = 0.5;

  constructor(initialS = 0, seed = 0) {
    this.configureSeed(seed);
    this.reset(initialS);
  }

  getSeed(): number {
    return this.seed;
  }

  setSeed(seed: number, initialS = 0): void {
    this.configureSeed(seed);
    this.reset(initialS);
  }

  private configureSeed(seed: number): void {
    const normalized = seed >>> 0;
    this.seed = normalized;
    if (normalized === 0) {
      this.a1 = 0.62;
      this.a2 = 0.24;
      this.a3 = 0.1;
      this.f1 = 0.018;
      this.f2 = 0.043;
      this.f3 = 0.075;
      this.p1 = 0;
      this.p2 = 0;
      this.p3 = 0;
      this.widthPhase = 0.5;
      return;
    }

    const rng = mulberry32(normalized);
    let a1 = 0.54 + rng() * 0.1;
    let a2 = 0.18 + rng() * 0.07;
    let a3 = 0.06 + rng() * 0.05;
    const sum = a1 + a2 + a3;
    if (sum > 0.95) {
      const scale = 0.95 / sum;
      a1 *= scale;
      a2 *= scale;
      a3 *= scale;
    }
    this.a1 = a1;
    this.a2 = a2;
    this.a3 = a3;
    this.f1 = 0.015 + rng() * 0.006;
    this.f2 = 0.037 + rng() * 0.012;
    this.f3 = 0.066 + rng() * 0.018;
    this.p1 = rng() * Math.PI * 2;
    this.p2 = rng() * Math.PI * 2;
    this.p3 = rng() * Math.PI * 2;
    this.widthPhase = rng() * Math.PI * 2;
  }

  headingAt(s: number): number {
    return (
      this.a1 * Math.sin(this.f1 * s + this.p1) +
      this.a2 * Math.sin(this.f2 * s + this.p2) +
      this.a3 * Math.sin(this.f3 * s + this.p3)
    );
  }

  curvatureAt(s: number): number {
    return (
      this.a1 * this.f1 * Math.cos(this.f1 * s + this.p1) +
      this.a2 * this.f2 * Math.cos(this.f2 * s + this.p2) +
      this.a3 * this.f3 * Math.cos(this.f3 * s + this.p3)
    );
  }

  reset(initialS = 0, seed?: number): void {
    if (seed !== undefined) {
      this.configureSeed(seed);
    }
    // Rebuild RK4 sample window cleanly around initialS so returning to s=0 never hits trimmed samples.
    const startS = Math.floor((initialS - 120) / this.step) * this.step;
    this.initFromZero(startS, initialS + 340);
  }

  private initFromZero(minS: number, maxS: number): void {
    // Integrate backward from s=0 to minS if minS < 0, then forward to maxS.
    const negPoints: Array<{ s: number; x: number; z: number }> = [];
    let x = 0;
    let z = 0;
    let s = 0;

    if (minS < 0) {
      while (s > minS) {
        const next = this.rk4Step(s, x, z, -this.step);
        s -= this.step;
        x = next.x;
        z = next.z;
        negPoints.push({ s, x, z });
      }
      negPoints.reverse();
    }

    this.samples.length = 0;
    for (const p of negPoints) {
      this.samples.push(p);
    }

    x = 0;
    z = 0;
    s = 0;
    if (minS <= 0) {
      this.samples.push({ s: 0, x: 0, z: 0 });
    }

    while (s < maxS) {
      const next = this.rk4Step(s, x, z, this.step);
      s += this.step;
      x = next.x;
      z = next.z;
      if (s >= minS - 1e-6) {
        this.samples.push({ s, x, z });
      }
    }

    this.baseIndex = 0;
  }

  private rk4Step(
    s: number,
    x: number,
    z: number,
    ds: number
  ): { x: number; z: number } {
    const h = ds;
    const th1 = this.headingAt(s);
    const kx1 = Math.sin(th1);
    const kz1 = -Math.cos(th1);

    const th2 = this.headingAt(s + 0.5 * h);
    const kx2 = Math.sin(th2);
    const kz2 = -Math.cos(th2);

    const th3 = th2;
    const kx3 = Math.sin(th3);
    const kz3 = -Math.cos(th3);

    const th4 = this.headingAt(s + h);
    const kx4 = Math.sin(th4);
    const kz4 = -Math.cos(th4);

    return {
      x: x + (h / 6) * (kx1 + 2 * kx2 + 2 * kx3 + kx4),
      z: z + (h / 6) * (kz1 + 2 * kz2 + 2 * kz3 + kz4),
    };
  }

  advanceWindow(skaterS: number): void {
    const targetMax = skaterS + 340;
    const targetMin = skaterS - 130;

    let last = this.samples[this.samples.length - 1];
    while (last.s < targetMax) {
      const next = this.rk4Step(last.s, last.x, last.z, this.step);
      last = { s: last.s + this.step, x: next.x, z: next.z };
      this.samples.push(last);
    }

    // Trim old entries behind targetMin without per-frame array shifting overhead.
    while (
      this.baseIndex < this.samples.length - 2 &&
      this.samples[this.baseIndex + 1].s < targetMin
    ) {
      this.baseIndex++;
    }

    if (this.baseIndex > 256) {
      this.samples.splice(0, this.baseIndex);
      this.baseIndex = 0;
    }
  }

  getHalfWidth(s: number, chorusFactor = 0): number {
    // Wide open river: 29m - 35m full width -> halfWidth 14.5m - 17.5m, subtly narrowing up to 10% during chorus.
    const baseHalf = 16.0 + 1.5 * Math.sin(0.011 * s + this.widthPhase);
    const clampedChorus = Math.max(0, Math.min(1, chorusFactor));
    return baseHalf * (1 - 0.1 * clampedChorus);
  }

  sample(s: number, chorusFactor = 0, out?: SplineSample): SplineSample {
    const first = this.samples[this.baseIndex];
    const last = this.samples[this.samples.length - 1];

    let x = 0;
    let z = 0;

    if (s <= first.s) {
      const ds = s - first.s;
      const th = this.headingAt(first.s);
      x = first.x + Math.sin(th) * ds;
      z = first.z - Math.cos(th) * ds;
    } else if (s >= last.s) {
      // Extend forward on demand if queried past window.
      while (this.samples[this.samples.length - 1].s < s + this.step) {
        const cur = this.samples[this.samples.length - 1];
        const next = this.rk4Step(cur.s, cur.x, cur.z, this.step);
        this.samples.push({ s: cur.s + this.step, x: next.x, z: next.z });
      }
      const idx = Math.floor((s - first.s) / this.step) + this.baseIndex;
      const p0 = this.samples[Math.min(idx, this.samples.length - 2)];
      const p1 = this.samples[Math.min(idx + 1, this.samples.length - 1)];
      const t = (s - p0.s) / this.step;
      x = p0.x + (p1.x - p0.x) * t;
      z = p0.z + (p1.z - p0.z) * t;
    } else {
      const idx = Math.floor((s - first.s) / this.step) + this.baseIndex;
      const clampedIdx = Math.max(
        this.baseIndex,
        Math.min(this.samples.length - 2, idx)
      );
      const p0 = this.samples[clampedIdx];
      const p1 = this.samples[clampedIdx + 1];
      const t = (s - p0.s) / this.step;
      x = p0.x + (p1.x - p0.x) * t;
      z = p0.z + (p1.z - p0.z) * t;
    }

    const heading = this.headingAt(s);
    const curvature = this.curvatureAt(s);
    const tx = Math.sin(heading);
    const tz = -Math.cos(heading);
    // Right-hand perpendicular vector in XZ plane (rotating T clockwise by 90 deg around Y):
    // T = (tx, tz), R = (-tz, tx) = (cos(heading), sin(heading))
    const rx = Math.cos(heading);
    const rz = Math.sin(heading);
    const halfWidth = this.getHalfWidth(s, chorusFactor);

    if (out) {
      out.s = s;
      out.x = x;
      out.z = z;
      out.tx = tx;
      out.tz = tz;
      out.rx = rx;
      out.rz = rz;
      out.heading = heading;
      out.curvature = curvature;
      out.halfWidth = halfWidth;
      return out;
    }

    return {
      s,
      x,
      z,
      tx,
      tz,
      rx,
      rz,
      heading,
      curvature,
      halfWidth,
    };
  }

  toWorld<T extends WorldPointLike>(
    s: number,
    d: number,
    y = 0,
    out?: T,
    chorusFactor = 0
  ): T {
    const sample = this.sample(s, chorusFactor, this.scratchSample);
    const wx = sample.x + sample.rx * d;
    const wz = sample.z + sample.rz * d;
    if (out) {
      out.x = wx;
      out.y = y;
      out.z = wz;
      return out;
    }
    return { x: wx, y, z: wz } as T;
  }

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
}
