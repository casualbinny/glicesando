import { BandSample } from '../audio/bandAnalyser';
import { RoadSegmentPayload } from '../net/protocol';

export const DEFAULT_LOOKAHEAD_MS = 1200;
export const MIN_LOOKAHEAD_MS = 800;
export const MAX_LOOKAHEAD_MS = 2000;
export const DEFAULT_SEGMENT_INTERVAL_MS = 100;
export const DEFAULT_SEGMENT_LENGTH = 10; // world units per segment

export interface RoadGeneratorOptions {
  /** Lookahead buffer stamped onto each segment (800–2000 ms, default 1200) */
  lookaheadMs?: number;
  /** Fixed generation interval in ms (default 100 ms = 10 Hz) */
  intervalMs?: number;
  /** Fixed world length per segment (default 10 world units) */
  segmentLength?: number;
  /** Base river full width in world units (default 30) */
  baseRiverWidth?: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Host-authoritative procedural ice-path generator.
 * Converts real-time 3-band audio analysis (`AudioBandAnalyser`) into
 * lookahead-stamped `RoadSegmentPayload` chunks broadcast over `"reliable"`.
 */
export class RoadGenerator {
  private readonly lookaheadMs: number;
  private readonly intervalMs: number;
  private readonly segmentLength: number;
  private readonly baseRiverWidth: number;

  private seq = 0;
  private cursorZ = 0;
  private lastGenHostMs: number | null = null;
  private curvePhase = 0;
  private boostPhase = 0;
  private smoothedCenterX = 0;
  private smoothedWidth: number;

  constructor(options: RoadGeneratorOptions = {}) {
    this.lookaheadMs = clamp(
      options.lookaheadMs ?? DEFAULT_LOOKAHEAD_MS,
      MIN_LOOKAHEAD_MS,
      MAX_LOOKAHEAD_MS
    );
    this.intervalMs = Math.max(20, options.intervalMs ?? DEFAULT_SEGMENT_INTERVAL_MS);
    this.segmentLength = Math.max(1, options.segmentLength ?? DEFAULT_SEGMENT_LENGTH);
    this.baseRiverWidth = options.baseRiverWidth ?? 30;
    this.smoothedWidth = this.baseRiverWidth;
  }

  getLookaheadMs(): number {
    return this.lookaheadMs;
  }

  getLastSeq(): number {
    return this.seq;
  }

  getCursorZ(): number {
    return this.cursorZ;
  }

  reset(initialZ = 0, seed = 0): void {
    this.seq = 0;
    this.cursorZ = initialZ;
    this.lastGenHostMs = null;
    this.curvePhase = (seed % 1000) * 0.00628;
    this.boostPhase = ((seed >>> 8) % 1000) * 0.00628;
    this.smoothedCenterX = 0;
    this.smoothedWidth = this.baseRiverWidth;
  }

  /**
   * Emits a new `RoadSegmentPayload` whenever at least `intervalMs` (default 100 ms)
   * has elapsed on the Host clock. Returns `null` if not yet due.
   */
  maybeGenerate(
    nowHostMs: number,
    bands: BandSample
  ): RoadSegmentPayload | null {
    if (
      this.lastGenHostMs !== null &&
      nowHostMs - this.lastGenHostMs < this.intervalMs
    ) {
      return null;
    }
    this.lastGenHostMs = nowHostMs;
    return this.generateSegment(nowHostMs, bands);
  }

  /**
   * Immediately generates the next monotonic `RoadSegmentPayload` stamped
   * `arrivalHostTime = nowHostMs + lookaheadMs`.
   */
  generateSegment(nowHostMs: number, bands: BandSample): RoadSegmentPayload {
    const seq = ++this.seq;
    const zStart = this.cursorZ;
    const zEnd = zStart + this.segmentLength;
    this.cursorZ = zEnd;

    // Mids / Vocals drive river curvature and primary speed-boost lane placement
    this.curvePhase += 0.16 + bands.mids * 0.24;
    const targetCenterX = Math.sin(this.curvePhase) * (0.25 + bands.mids * 0.72);
    this.smoothedCenterX += (targetCenterX - this.smoothedCenterX) * 0.35;
    const riverCenterX = clamp(this.smoothedCenterX, -1.0, 1.0);

    // Bass drives river width surges (expands on heavy bass energy / beat pulses)
    const targetWidth =
      this.baseRiverWidth * (0.92 + bands.bass * 0.28 + (bands.bassPulse ? 0.08 : 0));
    this.smoothedWidth += (targetWidth - this.smoothedWidth) * 0.35;

    // Boost lane driven by mids/vocals (-1 when quiet/no boost, else [-0.8, 0.8])
    let boostLane = -1;
    let boostStrength = 0;
    if (bands.hasSignal && (bands.mids >= 0.28 || bands.bassPulse)) {
      this.boostPhase += 0.32 + bands.mids * 0.45;
      boostLane = clamp(Math.sin(this.boostPhase) * 0.75, -0.8, 0.8);
      boostStrength = clamp(bands.mids * 0.85 + bands.bass * 0.25, 0, 1);
    }

    return {
      seq,
      arrivalHostTime: nowHostMs + this.lookaheadMs,
      zStart,
      zEnd,
      riverCenterX: Math.round(riverCenterX * 1000) / 1000,
      riverWidth: Math.round(this.smoothedWidth * 100) / 100,
      boostLane: boostLane === -1 ? -1 : Math.round(boostLane * 1000) / 1000,
      boostStrength: Math.round(boostStrength * 1000) / 1000,
      trebleEnergy: Math.round(clamp(bands.treble, 0, 1) * 1000) / 1000,
      bassPulse: Boolean(bands.bassPulse),
    };
  }
}
