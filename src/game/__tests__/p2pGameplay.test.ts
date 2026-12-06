import { describe, expect, it } from 'vitest';
import { AudioBandAnalyser, BAND_ANALYSER_FFT_SIZE } from '../../audio/bandAnalyser';
import { RoadBuffer } from '../roadBuffer';
import { RoadGenerator } from '../roadGenerator';
import {
  SKATER_INTERP_RING_SIZE,
  SkaterInterpolator,
} from '../skaterInterpolator';

describe('SkaterInterpolator (100 ms ring buffer + Hermite lateral carving + stall damping)', () => {
  it('interpolates z linearly and x via Hermite 100 ms behind Host snapshots', () => {
    const interp = new SkaterInterpolator();

    interp.ingestSnapshot({
      msgType: 0x02,
      seq: 1,
      hostTimeMs: 1000,
      players: [
        { slot: 1, flags: 1, combo: 2, x: -2.0, z: 100, vx: 4.0, speed: 20, score: 500 },
      ],
    });
    interp.ingestSnapshot({
      msgType: 0x02,
      seq: 2,
      hostTimeMs: 1100,
      players: [
        { slot: 1, flags: 1, combo: 2, x: -1.6, z: 102, vx: 4.0, speed: 20, score: 600 },
      ],
    });

    // At nowHostMs = 1150, renderTime = 1050 (midpoint between 1000 and 1100)
    const mid = interp.sampleSlot(1, 1150);
    expect(mid).not.toBeNull();
    expect(mid!.z).toBeCloseTo(101.0, 4);
    expect(mid!.x).toBeCloseTo(-1.8, 4);
    expect(mid!.speed).toBeCloseTo(20, 4);
    expect(mid!.extrapolating).toBe(false);
  });

  it('caps rolling buffer at 10 snapshots per slot and damps velocity to zero past 250 ms stall', () => {
    const interp = new SkaterInterpolator();
    for (let i = 1; i <= 15; i++) {
      interp.ingestSnapshot({
        msgType: 0x02,
        seq: i,
        hostTimeMs: i * 50,
        players: [
          { slot: 2, flags: 0, combo: 0, x: 0, z: i * 1.0, vx: 2.0, speed: 20.0, score: 0 },
        ],
      });
    }
    expect(interp.getBufferForSlot(2)).toHaveLength(SKATER_INTERP_RING_SIZE);

    // Last snapshot at hostTimeMs = 750.
    // At nowHostMs = 1200 -> renderTime = 1100 (350 ms past last snapshot > 250 ms limit)
    const stalled = interp.sampleSlot(2, 1200);
    expect(stalled).not.toBeNull();
    expect(stalled!.extrapolating).toBe(true);
    expect(stalled!.speed).toBe(0);
    expect(stalled!.vx).toBe(0);
    // Extrapolated distance = 15 + 20 * (0.15 + 0.05) = 19.0
    expect(stalled!.z).toBeCloseTo(19.0, 4);
  });
});

describe('RoadGenerator & RoadBuffer (1200 ms lookahead + pruning)', () => {
  it('stamps segments with +1200 ms lookahead, enforces 100 ms cadence, and prunes expired segments', () => {
    const gen = new RoadGenerator({
      lookaheadMs: 1200,
      intervalMs: 100,
      segmentLength: 10,
    });
    const buf = new RoadBuffer();

    const activeBands = {
      bass: 0.8,
      mids: 0.7,
      treble: 0.5,
      rawBass: 0.4,
      rawMids: 0.35,
      rawTreble: 0.25,
      bassPulse: true,
      hasSignal: true,
    };

    const seg1 = gen.maybeGenerate(1000, activeBands);
    expect(seg1).not.toBeNull();
    expect(seg1!.seq).toBe(1);
    expect(seg1!.arrivalHostTime).toBe(2200);
    expect(seg1!.zStart).toBe(0);
    expect(seg1!.zEnd).toBe(10);
    expect(seg1!.boostLane).not.toBe(-1);

    // Too soon (50 ms later) -> returns null
    expect(gen.maybeGenerate(1050, activeBands)).toBeNull();

    const seg2 = gen.maybeGenerate(1100, activeBands);
    expect(seg2).not.toBeNull();
    expect(seg2!.seq).toBe(2);
    expect(seg2!.arrivalHostTime).toBe(2300);

    buf.pushBatch([seg1!, seg2!]);
    expect(buf.size()).toBe(2);

    // Duplicate push ignored
    expect(buf.push(seg1!)).toBe(false);
    expect(buf.size()).toBe(2);

    // Prune entries older than nowHostMs - 2000 (at 4250, cutoff is 2250 -> seg1@2200 pruned, seg2@2300 kept)
    const removed = buf.pruneExpired(4250, 2000);
    expect(removed).toBe(1);
    expect(buf.size()).toBe(1);
    expect(buf.getAllSegments()[0].seq).toBe(2);
  });
});

describe('AudioBandAnalyser (3-band adaptive normalization)', () => {
  it('separates bass, mids, and treble and normalizes against rolling 3s peak with 0.15 floor', () => {
    const analyser = new AudioBandAnalyser();
    const sampleRate = 48000;
    const binHz = sampleRate / BAND_ANALYSER_FFT_SIZE;
    const bins = new Uint8Array(BAND_ANALYSER_FFT_SIZE / 2);

    // Put energy specifically in Bass (~100 Hz)
    const bassBin = Math.round(100 / binHz);
    bins[bassBin] = 200;

    const sample = analyser.processFrequencyBins(bins, sampleRate, 1 / 60);
    expect(sample.bass).toBeGreaterThan(0.1);
    expect(sample.mids).toBe(0);
    expect(sample.treble).toBe(0);
    expect(sample.hasSignal).toBe(true);

    // Quiet track still stays bounded in [0..1] and does not amplify silence
    bins.fill(0);
    const silent = analyser.processFrequencyBins(bins, sampleRate, 1 / 60);
    expect(silent.bass).toBe(0);
    expect(silent.hasSignal).toBe(false);
  });
});
