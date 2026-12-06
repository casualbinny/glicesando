export interface BandSample {
  /** Normalized 0.0–1.0 bass energy (20–250 Hz) */
  bass: number;
  /** Normalized 0.0–1.0 mids / vocals energy (250–2500 Hz) */
  mids: number;
  /** Normalized 0.0–1.0 treble energy (2500–10000 Hz) */
  treble: number;
  /** Raw unnormalized averages in [0..1] for signal detection */
  rawBass: number;
  rawMids: number;
  rawTreble: number;
  /** True on bass beat onset */
  bassPulse: boolean;
  /** True when audible signal exceeds noise floor */
  hasSignal: boolean;
}

export const BAND_ANALYSER_FFT_SIZE = 1024;
export const BAND_ANALYSER_SMOOTHING = 0.75;
export const PEAK_DECAY_TAU_SEC = 3.0;
export const PEAK_FLOOR = 0.15;

const BASS_RANGE_HZ: [number, number] = [20, 250];
const MIDS_RANGE_HZ: [number, number] = [250, 2500];
const TREBLE_RANGE_HZ: [number, number] = [2500, 10000];

const SIGNAL_FLOOR = 0.015;
const BEAT_COOLDOWN_SEC = 0.24;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function averageRange(
  bins: Uint8Array,
  binHz: number,
  minHz: number,
  maxHz: number
): number {
  const maxIdx = bins.length - 1;
  if (maxIdx <= 0 || binHz <= 0) return 0;
  const startBin = Math.max(1, Math.floor(minHz / binHz));
  const endBin = Math.min(maxIdx, Math.ceil(maxHz / binHz));
  if (endBin < startBin) return 0;

  let sum = 0;
  let count = 0;
  for (let i = startBin; i <= endBin; i++) {
    sum += bins[i] / 255;
    count++;
  }
  return count > 0 ? sum / count : 0;
}

/**
 * 3-band Web Audio frequency analyser (`fftSize = 1024`, `smoothingTimeConstant = 0.75`)
 * with rolling 3-second exponential moving peak normalization (floor 0.15) and bass onset detection.
 *
 * IMPORTANT: Never connect this AnalyserNode to `audioCtx.destination`.
 */
export class AudioBandAnalyser {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private sourceNode: AudioNode | null = null;
  private readonly freqBins = new Uint8Array(BAND_ANALYSER_FFT_SIZE / 2);

  private peakBass = PEAK_FLOOR;
  private peakMids = PEAK_FLOOR;
  private peakTreble = PEAK_FLOOR;

  private rollingBassAvg = 0.08;
  private prevBass = 0;
  private beatCooldownSec = 0;
  private lastSampleMs: number | null = null;

  connect(ctx: AudioContext, sourceNode: AudioNode): AnalyserNode {
    if (this.analyser && this.ctx === ctx && this.sourceNode === sourceNode) {
      return this.analyser;
    }
    this.disconnect();

    const analyser = ctx.createAnalyser();
    analyser.fftSize = BAND_ANALYSER_FFT_SIZE;
    analyser.smoothingTimeConstant = BAND_ANALYSER_SMOOTHING;

    sourceNode.connect(analyser);
    // Intentionally NOT connected to ctx.destination to avoid doubled audio on Guests / echo on Host

    this.ctx = ctx;
    this.analyser = analyser;
    this.sourceNode = sourceNode;
    return analyser;
  }

  disconnect(): void {
    if (this.sourceNode && this.analyser) {
      try {
        this.sourceNode.disconnect(this.analyser);
      } catch {
        // ignore if already disconnected
      }
    }
    this.analyser = null;
    this.sourceNode = null;
    this.ctx = null;
  }

  getAnalyserNode(): AnalyserNode | null {
    return this.analyser;
  }

  reset(): void {
    this.peakBass = PEAK_FLOOR;
    this.peakMids = PEAK_FLOOR;
    this.peakTreble = PEAK_FLOOR;
    this.rollingBassAvg = 0.08;
    this.prevBass = 0;
    this.beatCooldownSec = 0;
    this.lastSampleMs = null;
  }

  /**
   * Samples current Bass (20–250 Hz), Mids/Vocals (250–2500 Hz), and Treble (2500–10000 Hz)
   * bands once per animation frame.
   */
  sampleBands(nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()): BandSample {
    const dtSec =
      this.lastSampleMs === null
        ? 1 / 60
        : Math.max(0.001, Math.min(0.25, (nowMs - this.lastSampleMs) * 0.001));
    this.lastSampleMs = nowMs;

    if (!this.analyser || !this.ctx) {
      this.freqBins.fill(0);
      return this.processFrequencyBins(this.freqBins, 48000, dtSec);
    }

    this.analyser.getByteFrequencyData(this.freqBins);
    return this.processFrequencyBins(this.freqBins, this.ctx.sampleRate, dtSec);
  }

  /**
   * Pure frequency-bin processor exposed for deterministic unit testing.
   */
  processFrequencyBins(
    bins: Uint8Array,
    sampleRate: number,
    dtSec: number
  ): BandSample {
    const safeDt = Math.max(0.001, Math.min(0.25, dtSec));
    const binHz = sampleRate / BAND_ANALYSER_FFT_SIZE;

    const rawBass = averageRange(bins, binHz, BASS_RANGE_HZ[0], BASS_RANGE_HZ[1]);
    const rawMids = averageRange(bins, binHz, MIDS_RANGE_HZ[0], MIDS_RANGE_HZ[1]);
    const rawTreble = averageRange(
      bins,
      binHz,
      TREBLE_RANGE_HZ[0],
      TREBLE_RANGE_HZ[1]
    );

    // 3-second rolling exponential moving peak with floor 0.15
    const decay = Math.exp(-safeDt / PEAK_DECAY_TAU_SEC);
    this.peakBass = Math.max(PEAK_FLOOR, rawBass, this.peakBass * decay);
    this.peakMids = Math.max(PEAK_FLOOR, rawMids, this.peakMids * decay);
    this.peakTreble = Math.max(PEAK_FLOOR, rawTreble, this.peakTreble * decay);

    const bass = clamp01(rawBass / this.peakBass);
    const mids = clamp01(rawMids / this.peakMids);
    const treble = clamp01(rawTreble / this.peakTreble);

    const hasSignal =
      rawBass > SIGNAL_FLOOR ||
      rawMids > SIGNAL_FLOOR ||
      rawTreble > SIGNAL_FLOOR;

    // Beat onset detection on normalized bass energy
    this.beatCooldownSec = Math.max(0, this.beatCooldownSec - safeDt);
    const avgAlpha = 1 - Math.exp(-safeDt / 0.8);
    const bassDelta = bass - this.prevBass;
    let bassPulse = false;

    if (
      hasSignal &&
      this.beatCooldownSec <= 0 &&
      bass > Math.max(0.45, this.rollingBassAvg * 1.32) &&
      bassDelta > 0.05
    ) {
      bassPulse = true;
      this.beatCooldownSec = BEAT_COOLDOWN_SEC;
    }

    this.rollingBassAvg += (bass - this.rollingBassAvg) * avgAlpha;
    this.prevBass = bass;

    return {
      bass,
      mids,
      treble,
      rawBass,
      rawMids,
      rawTreble,
      bassPulse,
      hasSignal,
    };
  }
}
