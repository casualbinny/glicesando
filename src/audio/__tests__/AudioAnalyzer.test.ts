import { describe, expect, it } from 'vitest';
import { AudioAnalyzer } from '../AudioAnalyzer';

const SAMPLE_RATE = 44100;
const FFT_SIZE = 2048;
const BINS = FFT_SIZE / 2;
const BIN_HZ = SAMPLE_RATE / FFT_SIZE;

function makeBlankBuffers() {
  return {
    freqL: new Uint8Array(BINS),
    freqR: new Uint8Array(BINS),
    timeL: new Float32Array(FFT_SIZE),
    timeR: new Float32Array(FFT_SIZE),
  };
}

function fillSineTime(
  bufL: Float32Array,
  bufR: Float32Array,
  ampL: number,
  ampR: number,
  invertR = false
) {
  for (let i = 0; i < bufL.length; i++) {
    const v = Math.sin((i / bufL.length) * Math.PI * 16);
    bufL[i] = v * ampL;
    bufR[i] = v * ampR * (invertR ? -1 : 1);
  }
}

function setFreqRange(arr: Uint8Array, minHz: number, maxHz: number, val: number) {
  const start = Math.max(1, Math.floor(minHz / BIN_HZ));
  const end = Math.min(BINS - 1, Math.ceil(maxHz / BIN_HZ));
  for (let b = start; b <= end; b++) {
    arr[b] = val;
  }
}

describe('AudioAnalyzer', () => {
  it('produces zero triggers on silence', () => {
    const analyzer = new AudioAnalyzer();
    const { freqL, freqR, timeL, timeR } = makeBlankBuffers();
    const feat = analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.016, 1.0);

    expect(feat.bassOnset).toBe(false);
    expect(feat.trebleOnset).toBe(false);
    expect(feat.leadActive).toBe(false);
    expect(feat.isChorusSurge).toBe(false);
    expect(feat.currentRMS).toBe(0);
  });

  it('detects bass transient onset and bass pan', () => {
    const analyzer = new AudioAnalyzer();
    const { freqL, freqR, timeL, timeR } = makeBlankBuffers();

    // Prime silent previous frame
    analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.016, 1.0);

    // Sudden sub/mid-bass spike biased slightly right
    fillSineTime(timeL, timeR, 0.2, 0.3);
    setFreqRange(freqL, 40, 140, 140);
    setFreqRange(freqR, 40, 140, 210);

    const feat = analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.016, 1.0);
    expect(feat.bassOnset).toBe(true);
    expect(feat.bassPan).toBeGreaterThan(0.1);
  });

  it('detects centered midrange lead sustain and tracks pitchContour', () => {
    const analyzer = new AudioAnalyzer();
    const { freqL, freqR, timeL, timeR } = makeBlankBuffers();

    // Centered (L == R) midrange energy around 1400-2200 Hz (upper half of 300-3000 Hz)
    fillSineTime(timeL, timeR, 0.3, 0.3);
    setFreqRange(freqL, 1200, 2200, 220);
    setFreqRange(freqR, 1200, 2200, 220);

    let feat = analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.05, 1.0);
    for (let i = 0; i < 8; i++) {
      feat = analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.05, 1.0);
    }

    expect(feat.stereoWidth).toBeCloseTo(0, 4);
    expect(feat.leadActive).toBe(true);
    expect(feat.pitchContour).toBeGreaterThan(0.2);
  });

  it('detects panned treble spikes', () => {
    const analyzer = new AudioAnalyzer();
    const { freqL, freqR, timeL, timeR } = makeBlankBuffers();
    analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.016, 1.0);

    fillSineTime(timeL, timeR, 0.25, 0.08);
    setFreqRange(freqL, 5000, 12000, 220);
    setFreqRange(freqR, 5000, 12000, 50);

    const feat = analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.016, 1.0);
    expect(feat.trebleOnset).toBe(true);
    expect(feat.treblePan).toBeLessThan(-0.4);
    expect(feat.triggeredBands.some((b) => b === 5 || b === 6)).toBe(true);
  });

  it('triggers individual 7-band pitch sub-bands across the full spectrum', () => {
    const bandTestHz = [40, 120, 360, 1000, 2800, 5200, 10000];
    for (let idx = 0; idx < bandTestHz.length; idx++) {
      const analyzer = new AudioAnalyzer();
      const { freqL, freqR, timeL, timeR } = makeBlankBuffers();
      analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.016, 1.0);

      fillSineTime(timeL, timeR, 0.3, 0.3);
      const hz = bandTestHz[idx];
      setFreqRange(freqL, hz * 0.85, hz * 1.15, 220);
      setFreqRange(freqR, hz * 0.85, hz * 1.15, 220);

      const feat = analyzer.processBuffers(
        freqL,
        freqR,
        timeL,
        timeR,
        SAMPLE_RATE,
        0.016,
        1.0
      );
      expect(feat.bandLevels.length).toBe(7);
      expect(feat.triggeredBands).toContain(idx);
    }
  });

  it('triggers Chorus Surge on high relative energy + wide stereo and holds for at least 4s', () => {
    const analyzer = new AudioAnalyzer();
    const { freqL, freqR, timeL, timeR } = makeBlankBuffers();

    // Establish quiet baseline
    fillSineTime(timeL, timeR, 0.05, 0.05);
    for (let i = 0; i < 20; i++) {
      analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.05, 1.0);
    }

    // Wide stereo drop (out-of-phase wide side signal + strong energy)
    fillSineTime(timeL, timeR, 0.65, 0.65, true);
    setFreqRange(freqL, 50, 10000, 220);
    setFreqRange(freqR, 50, 10000, 220);

    const surgeFeat = analyzer.processBuffers(
      freqL,
      freqR,
      timeL,
      timeR,
      SAMPLE_RATE,
      0.05,
      1.0
    );
    expect(surgeFeat.stereoWidth).toBeGreaterThan(0.36);
    expect(surgeFeat.isChorusSurge).toBe(true);
    expect(surgeFeat.chorusJustStarted).toBe(true);

    // Drop signal back down immediately and verify 4.0 s minimum hold hysteresis
    fillSineTime(timeL, timeR, 0.05, 0.05);
    setFreqRange(freqL, 50, 10000, 20);
    setFreqRange(freqR, 50, 10000, 20);

    for (let i = 0; i < 30; i++) {
      // 30 * 0.1 s = 3.0 s (< 4.0 s hold)
      const holdFeat = analyzer.processBuffers(
        freqL,
        freqR,
        timeL,
        timeR,
        SAMPLE_RATE,
        0.1,
        1.0
      );
      expect(holdFeat.isChorusSurge).toBe(true);
    }

    // Advance past remaining 1.0 s hold so it releases cleanly
    let released = false;
    for (let i = 0; i < 20; i++) {
      const f = analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.1, 1.0);
      if (!f.isChorusSurge) {
        released = true;
        break;
      }
    }
    expect(released).toBe(true);
  });

  it('keeps per-band bandSustained active for constant low-end energy even past 10 seconds without EMA suppression', () => {
    const analyzer = new AudioAnalyzer();
    const { freqL, freqR, timeL, timeR } = makeBlankBuffers();

    // Constant loud Red / Orange / Yellow (20 - 500 Hz)
    fillSineTime(timeL, timeR, 0.35, 0.35);
    setFreqRange(freqL, 25, 480, 175);
    setFreqRange(freqR, 25, 480, 175);

    // Single brief 16ms frame should NOT immediately trigger sustained hold
    const transientFeat = analyzer.processBuffers(
      freqL,
      freqR,
      timeL,
      timeR,
      SAMPLE_RATE,
      0.016,
      1.0
    );
    expect(transientFeat.bandSustained[0]).toBe(false);
    expect(transientFeat.bandSustained[1]).toBe(false);
    expect(transientFeat.bandSustained[2]).toBe(false);

    // Hold constant for 10 seconds (200 * 0.05 s) — past the 6s rolling EMA window
    let feat = transientFeat;
    for (let i = 0; i < 200; i++) {
      feat = analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.05, 1.0);
    }

    expect(feat.bandSustained[0]).toBe(true);
    expect(feat.bandSustained[1]).toBe(true);
    expect(feat.bandSustained[2]).toBe(true);
    expect(feat.bandHoldStrength[0]).toBeGreaterThan(0.3);
    // Silent upper bands remain false
    expect(feat.bandSustained[5]).toBe(false);
    expect(feat.bandSustained[6]).toBe(false);

    // Drop signal cleanly -> sustained state releases after release debounce
    freqL.fill(0);
    freqR.fill(0);
    timeL.fill(0);
    timeR.fill(0);
    for (let i = 0; i < 4; i++) {
      feat = analyzer.processBuffers(freqL, freqR, timeL, timeR, SAMPLE_RATE, 0.05, 1.0);
    }
    expect(feat.bandSustained[0]).toBe(false);
    expect(feat.bandSustained[1]).toBe(false);
    expect(feat.bandSustained[2]).toBe(false);
  });
});
