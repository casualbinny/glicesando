import { describe, expect, it } from 'vitest';
import { ORB_PICKUP_RADIUS, pointToSegmentDistSq } from '../IceGenerator';
import { RiverSpline, evaluateCurvature, evaluateHeading } from '../RiverSpline';

describe('RiverSpline', () => {
  it('progresses strictly forward along -Z and produces unit orthogonal tangent/right vectors', () => {
    const spline = new RiverSpline(0);
    let prevZ = Number.POSITIVE_INFINITY;

    for (let s = 0; s <= 500; s += 5) {
      spline.advanceWindow(s);
      const sp = spline.sample(s);

      // Strictly forward along -Z
      expect(sp.z).toBeLessThan(prevZ);
      prevZ = sp.z;

      // Unit tangent & right vectors
      const tLen = Math.hypot(sp.tx, sp.tz);
      const rLen = Math.hypot(sp.rx, sp.rz);
      const dot = sp.tx * sp.rx + sp.tz * sp.rz;
      expect(tLen).toBeCloseTo(1, 5);
      expect(rLen).toBeCloseTo(1, 5);
      expect(dot).toBeCloseTo(0, 5);
    }
  });

  it('computes curvature consistent with heading derivative and handles world mapping', () => {
    const spline = new RiverSpline(0);
    const s = 120;
    const eps = 0.01;
    const approxDeriv =
      (evaluateHeading(s + eps) - evaluateHeading(s - eps)) / (2 * eps);
    expect(evaluateCurvature(s)).toBeCloseTo(approxDeriv, 5);

    const center = spline.toWorld(s, 0);
    const rightPoint = spline.toWorld(s, 4);
    const sp = spline.sample(s);
    expect(rightPoint.x - center.x).toBeCloseTo(sp.rx * 4, 5);
    expect(rightPoint.z - center.z).toBeCloseTo(sp.rz * 4, 5);
  });

  it('keeps wider river in 29-35 m range and narrows 10% during chorus', () => {
    const spline = new RiverSpline(0);
    for (let s = 0; s <= 400; s += 20) {
      const normalFullWidth = spline.getHalfWidth(s, 0) * 2;
      const chorusFullWidth = spline.getHalfWidth(s, 1) * 2;
      expect(normalFullWidth).toBeGreaterThanOrEqual(29);
      expect(normalFullWidth).toBeLessThanOrEqual(35);
      expect(chorusFullWidth).toBeCloseTo(normalFullWidth * 0.9, 5);
    }
  });

  it('requires direct-center hits for orb pickup and rejects wide lateral misses', () => {
    const hitSq = ORB_PICKUP_RADIUS * ORB_PICKUP_RADIUS;
    expect(ORB_PICKUP_RADIUS).toBeLessThanOrEqual(1.0);

    // Passing directly through orb center at (s=50, d=2)
    expect(pointToSegmentDistSq(50, 2, 49.5, 2, 50.5, 2)).toBeLessThanOrEqual(hitSq);

    // Passing 1.4m laterally to the side misses cleanly
    expect(pointToSegmentDistSq(50, 2, 49.5, 3.4, 50.5, 3.4)).toBeGreaterThan(hitSq);
  });

  it('rebuilds clean un-pinched spline coordinates at s=0 after advancing far ahead and resetting', () => {
    const spline = new RiverSpline(0);
    const orig0 = spline.sample(0);
    const orig20 = spline.sample(20);

    // Simulate sitting on the start menu while attract mode advances far down the river
    spline.advanceWindow(500);
    spline.reset(0);

    const after0 = spline.sample(0);
    const after20 = spline.sample(20);
    expect(after0.x).toBeCloseTo(orig0.x, 5);
    expect(after0.z).toBeCloseTo(orig0.z, 5);
    expect(after20.x).toBeCloseTo(orig20.x, 5);
    expect(after20.z).toBeCloseTo(orig20.z, 5);
  });
});
