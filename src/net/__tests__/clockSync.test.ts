import { describe, expect, it } from 'vitest';
import { ClockSync } from '../clockSync';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('ClockSync (NTP offset estimator & EWMA smoother)', () => {
  it('converges hostClockOffset within ±10 ms under simulated 40–120 ms jitter', () => {
    const trueOffsetMs = 45_250; // Host clock is 45.25s ahead of Guest performance.now()
    let localNow = 10_000;
    const sync = new ClockSync({ now: () => localNow });
    const rng = mulberry32(20261205);

    // 5-sample initial burst with 40..120 ms RTT including one heavy asymmetric spike
    const burstRtts = [48, 118, 52, 95, 44];
    for (let i = 0; i < burstRtts.length; i++) {
      const rtt = burstRtts[i];
      const t0 = localNow;
      // Small realistic asymmetry within ±6 ms on normal packets, larger on the spike
      const half = rtt / 2;
      const asym = rtt > 100 ? 18 : (rng() - 0.5) * 10;
      const oneWayToHost = Math.max(5, half + asym);
      const hostRecvMs = t0 + oneWayToHost + trueOffsetMs;
      const t3 = t0 + rtt;
      localNow = t3 + 100;

      sync.recordPong(t0, hostRecvMs, t3);
    }

    expect(sync.isSynced()).toBe(true);
    expect(Math.abs(sync.getOffsetMs() - trueOffsetMs)).toBeLessThanOrEqual(10);

    // Follow-up periodic samples (every 5s) with 40–120 ms jitter and an occasional 260 ms outlier
    for (let i = 0; i < 20; i++) {
      localNow += 5000;
      const isOutlier = i === 7 || i === 14;
      const rtt = isOutlier ? 260 : 40 + rng() * 80;
      const asym = isOutlier ? 80 : (rng() - 0.5) * 12;
      const t0 = localNow;
      const hostRecvMs = t0 + rtt / 2 + asym + trueOffsetMs;
      const t3 = t0 + rtt;
      localNow = t3;

      const res = sync.recordPong(t0, hostRecvMs, t3);
      if (isOutlier) {
        expect(res.accepted).toBe(false);
      }
    }

    expect(Math.abs(sync.getOffsetMs() - trueOffsetMs)).toBeLessThanOrEqual(10);
    expect(Math.abs(sync.nowHostMs() - (localNow + trueOffsetMs))).toBeLessThanOrEqual(
      10
    );
  });
});
