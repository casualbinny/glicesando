export interface BandValues {
  subBass: number;
  midBass: number;
  lowMids: number;
  centerMids: number;
  upperMids: number;
  presence: number;
  brilliance: number;
}

export interface AudioFeatures {
  bands: BandValues;
  bandPans: BandValues;
  /** Ordered 7-band energy levels [0..1] (subBass..brilliance) */
  bandLevels: number[];
  /** Ordered 7-band stereo pans [-1..1] */
  bandPansArray: number[];
  /** Ordered 7-band positive spectral flux [0..1] */
  bandFluxes: number[];
  /** Indices (0..6) of bands that peaked/triggered this frame, strongest first */
  triggeredBands: number[];
  /** Ordered 7-band sustained hold flags (true while a band holds steady energy without EMA suppression) */
  bandSustained: boolean[];
  /** Ordered 7-band smoothed sustained hold intensity [0..1] */
  bandHoldStrength: number[];
  midRMS: number;
  sideRMS: number;
  currentRMS: number;
  stereoWidth: number;
  bassFlux: number;
  trebleFlux: number;
  leadSustain: number;
  pitchContour: number;
  relativeEnergy: number;
  bassLevel: number;
  trebleLevel: number;
  bassPan: number;
  midPan: number;
  treblePan: number;
  bassOnset: boolean;
  trebleOnset: boolean;
  leadActive: boolean;
  isChorusSurge: boolean;
  chorusJustStarted: boolean;
}

export const BAND_RANGES: Array<{
  key: keyof BandValues;
  minHz: number;
  maxHz: number;
  fluxGain: number;
  minLevel: number;
  sustainOn: number;
  sustainOff: number;
}> = [
  { key: 'subBass', minHz: 20, maxHz: 60, fluxGain: 4.2, minLevel: 0.08, sustainOn: 0.34, sustainOff: 0.24 },
  { key: 'midBass', minHz: 60, maxHz: 250, fluxGain: 4.5, minLevel: 0.08, sustainOn: 0.32, sustainOff: 0.22 },
  { key: 'lowMids', minHz: 250, maxHz: 500, fluxGain: 5.0, minLevel: 0.075, sustainOn: 0.28, sustainOff: 0.19 },
  { key: 'centerMids', minHz: 500, maxHz: 2000, fluxGain: 5.2, minLevel: 0.07, sustainOn: 0.24, sustainOff: 0.16 },
  { key: 'upperMids', minHz: 2000, maxHz: 4000, fluxGain: 5.6, minLevel: 0.065, sustainOn: 0.2, sustainOff: 0.13 },
  { key: 'presence', minHz: 4000, maxHz: 7000, fluxGain: 6.0, minLevel: 0.055, sustainOn: 0.16, sustainOff: 0.1 },
  { key: 'brilliance', minHz: 7000, maxHz: 16000, fluxGain: 6.5, minLevel: 0.05, sustainOn: 0.13, sustainOff: 0.08 },
];

const FFT_SIZE = 2048;
const BIN_COUNT = FFT_SIZE / 2;
const NOISE_FLOOR_RMS = 0.008;
const BASS_COOLDOWN_SEC = 0.32;
const TREBLE_COOLDOWN_SEC = 0.18;
const PER_BAND_COOLDOWN_SEC = 0.28;
const SUSTAIN_HOLD_ON_SEC = 0.18;
const SUSTAIN_HOLD_OFF_SEC = 0.1;
const CHORUS_MIN_HOLD_SEC = 4.0;
const CHORUS_REARM_SEC = 2.5;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export class AudioAnalyzer {
  private splitter: ChannelSplitterNode | null = null;
  private analyserL: AnalyserNode | null = null;
  private analyserR: AnalyserNode | null = null;
  private connectedCtx: AudioContext | null = null;
  private connectedInput: AudioNode | null = null;

  private readonly freqL = new Uint8Array(BIN_COUNT);
  private readonly freqR = new Uint8Array(BIN_COUNT);
  private readonly prevFreqL = new Float32Array(BIN_COUNT);
  private readonly prevFreqR = new Float32Array(BIN_COUNT);
  private readonly timeL = new Float32Array(FFT_SIZE);
  private readonly timeR = new Float32Array(FFT_SIZE);

  private rollingEnergy = 0.04;
  private rollingBassFlux = 0.025;
  private rollingTrebleFlux = 0.02;
  private rollingLead = 0.08;
  private readonly rollingBandFlux = new Float32Array(7).fill(0.02);
  private readonly rollingBandLevel = new Float32Array(7).fill(0.05);
  private readonly bandCooldowns = new Float32Array(7);
  private rollingPeakBand = 0.35;
  private readonly bandSustainOnTimer = new Float32Array(7);
  private readonly bandSustainOffTimer = new Float32Array(7);
  private readonly bandSustainedState = new Uint8Array(7);
  private readonly bandHoldStrengthSmoothed = new Float32Array(7);

  private leadSustainSmoothed = 0;
  private pitchContourSmoothed = 0;
  private leadActiveState = false;

  private bassCooldownTimer = 0;
  private trebleCooldownTimer = 0;
  private chorusHoldTimer = 0;
  private chorusCooldownTimer = 0;
  private chorusActiveState = false;

  connect(ctx: AudioContext, input: AudioNode): void {
    if (
      this.connectedCtx === ctx &&
      this.connectedInput === input &&
      this.splitter
    ) {
      return;
    }

    if (this.connectedInput && this.splitter) {
      try {
        this.connectedInput.disconnect(this.splitter);
      } catch {
        // ignore if already disconnected
      }
    }

    if (this.connectedCtx !== ctx || !this.splitter) {
      this.splitter = ctx.createChannelSplitter(2);
      this.analyserL = ctx.createAnalyser();
      this.analyserR = ctx.createAnalyser();

      for (const analyser of [this.analyserL, this.analyserR]) {
        analyser.fftSize = FFT_SIZE;
        analyser.smoothingTimeConstant = 0.25;
        analyser.minDecibels = -90;
        analyser.maxDecibels = -12;
      }

      this.splitter.connect(this.analyserL, 0);
      this.splitter.connect(this.analyserR, 1);
      this.connectedCtx = ctx;
    }

    input.connect(this.splitter);
    this.connectedInput = input;
  }

  resetBaselines(): void {
    this.prevFreqL.fill(0);
    this.prevFreqR.fill(0);
    this.rollingEnergy = 0.04;
    this.rollingBassFlux = 0.025;
    this.rollingTrebleFlux = 0.02;
    this.rollingLead = 0.08;
    this.rollingBandFlux.fill(0.02);
    this.rollingBandLevel.fill(0.05);
    this.bandCooldowns.fill(0);
    this.rollingPeakBand = 0.35;
    this.bandSustainOnTimer.fill(0);
    this.bandSustainOffTimer.fill(0);
    this.bandSustainedState.fill(0);
    this.bandHoldStrengthSmoothed.fill(0);
    this.leadSustainSmoothed = 0;
    this.pitchContourSmoothed = 0;
    this.leadActiveState = false;
    this.bassCooldownTimer = 0;
    this.trebleCooldownTimer = 0;
    this.chorusHoldTimer = 0;
    this.chorusCooldownTimer = 0;
    this.chorusActiveState = false;
  }

  update(dt: number, sensitivity = 1.0): AudioFeatures {
    if (!this.analyserL || !this.analyserR || !this.connectedCtx) {
      this.freqL.fill(0);
      this.freqR.fill(0);
      this.timeL.fill(0);
      this.timeR.fill(0);
      return this.processBuffers(
        this.freqL,
        this.freqR,
        this.timeL,
        this.timeR,
        44100,
        dt,
        sensitivity
      );
    }

    this.analyserL.getByteFrequencyData(this.freqL);
    this.analyserR.getByteFrequencyData(this.freqR);
    this.analyserL.getFloatTimeDomainData(this.timeL);
    this.analyserR.getFloatTimeDomainData(this.timeR);

    return this.processBuffers(
      this.freqL,
      this.freqR,
      this.timeL,
      this.timeR,
      this.connectedCtx.sampleRate,
      dt,
      sensitivity
    );
  }

  /**
   * Pure DSP pipeline exposed for deterministic unit testing as well as live frames.
   */
  processBuffers(
    freqL: Uint8Array,
    freqR: Uint8Array,
    timeL: Float32Array,
    timeR: Float32Array,
    sampleRate: number,
    dt: number,
    sensitivity = 1.0
  ): AudioFeatures {
    const safeDt = Math.max(0.001, Math.min(0.1, dt));
    const sens = Math.max(0.5, Math.min(2.0, sensitivity));
    const binHz = sampleRate / FFT_SIZE;

    // 1. Mid-Side RMS & Stereo Width
    let sumMidSq = 0;
    let sumSideSq = 0;
    const timeLen = Math.min(timeL.length, timeR.length);
    for (let i = 0; i < timeLen; i++) {
      const mid = (timeL[i] + timeR[i]) * 0.5;
      const side = (timeL[i] - timeR[i]) * 0.5;
      sumMidSq += mid * mid;
      sumSideSq += side * side;
    }

    const midRMS = Math.sqrt(sumMidSq / Math.max(1, timeLen));
    const sideRMS = Math.sqrt(sumSideSq / Math.max(1, timeLen));
    const currentRMS = Math.sqrt(midRMS * midRMS + sideRMS * sideRMS);
    const stereoWidth =
      currentRMS < NOISE_FLOOR_RMS * 0.5
        ? 0
        : sideRMS / (midRMS + sideRMS + 1e-5);

    // 2. 7 Frequency Bands + per-band L/R pan + per-band positive spectral flux
    const bands: BandValues = {
      subBass: 0,
      midBass: 0,
      lowMids: 0,
      centerMids: 0,
      upperMids: 0,
      presence: 0,
      brilliance: 0,
    };
    const bandPans: BandValues = {
      subBass: 0,
      midBass: 0,
      lowMids: 0,
      centerMids: 0,
      upperMids: 0,
      presence: 0,
      brilliance: 0,
    };
    const bandLevels: number[] = new Array(7).fill(0);
    const bandPansArray: number[] = new Array(7).fill(0);
    const bandFluxes: number[] = new Array(7).fill(0);

    for (let i = 0; i < BAND_RANGES.length; i++) {
      const band = BAND_RANGES[i];
      const startBin = Math.max(1, Math.floor(band.minHz / binHz));
      const endBin = Math.min(BIN_COUNT - 1, Math.ceil(band.maxHz / binHz));
      let sumL = 0;
      let sumR = 0;
      let fluxSum = 0;
      let count = 0;
      for (let b = startBin; b <= endBin; b++) {
        const curL = freqL[b] / 255;
        const curR = freqR[b] / 255;
        sumL += curL;
        sumR += curR;

        const curAvg = (curL + curR) * 0.5;
        const prevAvg = (this.prevFreqL[b] + this.prevFreqR[b]) * 0.5;
        if (curAvg > prevAvg) {
          fluxSum += curAvg - prevAvg;
        }
        count++;
      }
      const avgL = count > 0 ? sumL / count : 0;
      const avgR = count > 0 ? sumR / count : 0;
      const level = (avgL + avgR) * 0.5;
      const denom = avgL + avgR;
      const pan = denom > 0.01 ? (avgR - avgL) / denom : 0;
      const flux = clamp01((fluxSum / Math.max(1, count)) * band.fluxGain);

      bands[band.key] = level;
      bandPans[band.key] = pan;
      bandLevels[i] = level;
      bandPansArray[i] = pan;
      bandFluxes[i] = flux;
    }

    // Combined bass & treble flux for broad meters / canopy shakes
    const bassFlux = clamp01(bandFluxes[0] * 0.52 + bandFluxes[1] * 0.48);
    const trebleFlux = clamp01(bandFluxes[5] * 0.52 + bandFluxes[6] * 0.48);

    // Save current spectrum into prevFreq buffers
    for (let b = 0; b < BIN_COUNT; b++) {
      this.prevFreqL[b] = freqL[b] / 255;
      this.prevFreqR[b] = freqR[b] / 255;
    }

    // 3. Centered Vocal / Lead Sustain & Pitch Contour (300 - 3000 Hz)
    const centeredMidRaw =
      (bands.centerMids * 0.68 + bands.upperMids * 0.32) *
      Math.max(0.1, 1 - stereoWidth * 0.9);
    const leadAlpha = 1 - Math.exp(-safeDt / 0.12);
    this.leadSustainSmoothed +=
      (centeredMidRaw - this.leadSustainSmoothed) * leadAlpha;
    const leadSustain = clamp01(this.leadSustainSmoothed);

    const pitchStart = Math.max(1, Math.floor(300 / binHz));
    const pitchEnd = Math.min(BIN_COUNT - 1, Math.ceil(3000 / binHz));
    let weightedLogHz = 0;
    let totalWeight = 0;
    const logMin = Math.log2(300);
    const logMax = Math.log2(3000);
    for (let b = pitchStart; b <= pitchEnd; b++) {
      const mag = (freqL[b] + freqR[b]) / (2 * 255);
      if (mag > 0.04) {
        const hz = Math.max(300, Math.min(3000, b * binHz));
        const w = mag * mag;
        weightedLogHz += Math.log2(hz) * w;
        totalWeight += w;
      }
    }
    const rawContour =
      totalWeight > 0.005
        ? Math.max(
            -1,
            Math.min(
              1,
              ((weightedLogHz / totalWeight - logMin) / (logMax - logMin)) * 2 - 1
            )
          )
        : 0;
    const contourAlpha = 1 - Math.exp(-safeDt / 0.16);
    this.pitchContourSmoothed +=
      (rawContour - this.pitchContourSmoothed) * contourAlpha;

    // 4. Adaptive 6-second Rolling EMA Baselines
    const ema6s = 1 - Math.exp(-safeDt / 6.0);
    const effectiveRMS = Math.max(NOISE_FLOOR_RMS, currentRMS);
    this.rollingEnergy += (effectiveRMS - this.rollingEnergy) * ema6s;
    this.rollingBassFlux +=
      (Math.max(0.012, bassFlux) - this.rollingBassFlux) * ema6s;
    this.rollingTrebleFlux +=
      (Math.max(0.01, trebleFlux) - this.rollingTrebleFlux) * ema6s;
    this.rollingLead += (Math.max(0.05, leadSustain) - this.rollingLead) * ema6s;

    const relativeEnergy = currentRMS / (this.rollingEnergy + 1e-4);

    // 5. Per-Band Triggers (all 7 sub-bands)
    const bassLevel = clamp01(bands.subBass * 0.55 + bands.midBass * 0.45);
    const trebleLevel = clamp01(bands.presence * 0.55 + bands.brilliance * 0.45);
    const maxBandLevel = Math.max(...bandLevels);
    const hasSignal = currentRMS > NOISE_FLOOR_RMS || maxBandLevel > 0.06;

    const triggeredCandidates: Array<{ index: number; score: number }> = [];
    for (let i = 0; i < 7; i++) {
      this.bandCooldowns[i] = Math.max(0, this.bandCooldowns[i] - safeDt);

      const flux = bandFluxes[i];
      const level = bandLevels[i];
      const cfg = BAND_RANGES[i];

      const fluxThresh = Math.max(
        0.042 / sens,
        this.rollingBandFlux[i] * (1.62 / sens)
      );
      const sustainThresh = Math.max(
        (cfg.minLevel * 1.65) / sens,
        this.rollingBandLevel[i] * (1.35 / sens)
      );

      // Trigger on transient flux peak OR strong sustained presence above baseline
      const isFluxPeak = flux > fluxThresh && level > cfg.minLevel / sens;
      const isSustainPeak = level > sustainThresh && level > 0.14 / sens;

      if (hasSignal && this.bandCooldowns[i] <= 0 && (isFluxPeak || isSustainPeak)) {
        const score =
          (flux / Math.max(0.01, fluxThresh)) * 0.7 +
          (level / Math.max(0.02, sustainThresh)) * 0.3;
        triggeredCandidates.push({ index: i, score });
        this.bandCooldowns[i] = PER_BAND_COOLDOWN_SEC;
      }

      this.rollingBandFlux[i] += (Math.max(0.01, flux) - this.rollingBandFlux[i]) * ema6s;
      this.rollingBandLevel[i] +=
        (Math.max(0.035, level) - this.rollingBandLevel[i]) * ema6s;
    }

    triggeredCandidates.sort((a, b) => b.score - a.score);
    const triggeredBands = triggeredCandidates.map((c) => c.index);

    // 5b. Per-band sustained hold detection (immune to 6 s per-band EMA suppression so
    // constant loud bass/pads/drones stay represented as hold ribbons on the field)
    const peakDecay = Math.exp(-safeDt / 4.0);
    this.rollingPeakBand = Math.max(0.25, maxBandLevel, this.rollingPeakBand * peakDecay);
    const quietTrackScale = Math.min(1.0, Math.max(0.55, this.rollingPeakBand / 0.55));
    const holdAlpha = 1 - Math.exp(-safeDt / 0.1);
    const bandSustained: boolean[] = new Array(7).fill(false);
    const bandHoldStrength: number[] = new Array(7).fill(0);

    for (let i = 0; i < 7; i++) {
      const level = bandLevels[i];
      const cfg = BAND_RANGES[i];
      const onThresh = (cfg.sustainOn * quietTrackScale) / sens;
      const offThresh = (cfg.sustainOff * quietTrackScale) / sens;

      if (!hasSignal) {
        this.bandSustainedState[i] = 0;
        this.bandSustainOnTimer[i] = 0;
        this.bandSustainOffTimer[i] = 0;
      } else if (this.bandSustainedState[i] === 0) {
        if (level >= onThresh) {
          this.bandSustainOnTimer[i] += safeDt;
          if (this.bandSustainOnTimer[i] >= SUSTAIN_HOLD_ON_SEC) {
            this.bandSustainedState[i] = 1;
            this.bandSustainOffTimer[i] = 0;
          }
        } else {
          this.bandSustainOnTimer[i] = Math.max(
            0,
            this.bandSustainOnTimer[i] - safeDt * 1.5
          );
        }
      } else {
        if (level < offThresh) {
          this.bandSustainOffTimer[i] += safeDt;
          if (this.bandSustainOffTimer[i] >= SUSTAIN_HOLD_OFF_SEC) {
            this.bandSustainedState[i] = 0;
            this.bandSustainOnTimer[i] = 0;
            this.bandSustainOffTimer[i] = 0;
          }
        } else {
          this.bandSustainOffTimer[i] = 0;
        }
      }

      const isSustained = this.bandSustainedState[i] === 1;
      bandSustained[i] = isSustained;
      const targetHold = isSustained
        ? clamp01((level - offThresh) / Math.max(0.15, 0.85 - offThresh))
        : 0;
      this.bandHoldStrengthSmoothed[i] +=
        (targetHold - this.bandHoldStrengthSmoothed[i]) * holdAlpha;
      bandHoldStrength[i] = this.bandHoldStrengthSmoothed[i];
    }

    // 6. Legacy broad onset triggers (kept for bass tree shake & chorus)
    this.bassCooldownTimer = Math.max(0, this.bassCooldownTimer - safeDt);
    this.trebleCooldownTimer = Math.max(0, this.trebleCooldownTimer - safeDt);
    this.chorusCooldownTimer = Math.max(0, this.chorusCooldownTimer - safeDt);

    const bassThreshold = Math.max(0.055, this.rollingBassFlux * (1.75 / sens));
    let bassOnset = false;
    if (
      hasSignal &&
      this.bassCooldownTimer <= 0 &&
      bassFlux > bassThreshold &&
      bassLevel > 0.09 / sens
    ) {
      bassOnset = true;
      this.bassCooldownTimer = BASS_COOLDOWN_SEC;
    }

    const trebleThreshold = Math.max(0.045, this.rollingTrebleFlux * (1.75 / sens));
    let trebleOnset = false;
    if (
      hasSignal &&
      this.trebleCooldownTimer <= 0 &&
      trebleFlux > trebleThreshold &&
      trebleLevel > 0.06 / sens
    ) {
      trebleOnset = true;
      this.trebleCooldownTimer = TREBLE_COOLDOWN_SEC;
    }

    const leadOnThresh = Math.max(0.11, this.rollingLead * (1.28 / sens));
    const leadOffThresh = leadOnThresh * 0.68;
    if (!hasSignal) {
      this.leadActiveState = false;
    } else if (!this.leadActiveState && leadSustain > leadOnThresh) {
      this.leadActiveState = true;
    } else if (this.leadActiveState && leadSustain < leadOffThresh) {
      this.leadActiveState = false;
    }

    let chorusJustStarted = false;
    const chorusCondition =
      hasSignal &&
      relativeEnergy > 1.32 / Math.sqrt(sens) &&
      stereoWidth > 0.36;

    if (this.chorusActiveState) {
      this.chorusHoldTimer = Math.max(0, this.chorusHoldTimer - safeDt);
      if (this.chorusHoldTimer <= 0 && !chorusCondition) {
        this.chorusActiveState = false;
        this.chorusCooldownTimer = CHORUS_REARM_SEC;
      }
    } else if (this.chorusCooldownTimer <= 0 && chorusCondition) {
      this.chorusActiveState = true;
      this.chorusHoldTimer = CHORUS_MIN_HOLD_SEC;
      chorusJustStarted = true;
    }

    const bassPan = (bandPans.subBass + bandPans.midBass) * 0.5;
    const midPan = (bandPans.centerMids + bandPans.upperMids) * 0.5;
    const treblePan = (bandPans.presence + bandPans.brilliance) * 0.5;

    return {
      bands,
      bandPans,
      bandLevels,
      bandPansArray,
      bandFluxes,
      triggeredBands,
      bandSustained,
      bandHoldStrength,
      midRMS,
      sideRMS,
      currentRMS,
      stereoWidth,
      bassFlux,
      trebleFlux,
      leadSustain,
      pitchContour: this.pitchContourSmoothed,
      relativeEnergy,
      bassLevel,
      trebleLevel,
      bassPan,
      midPan,
      treblePan,
      bassOnset,
      trebleOnset,
      leadActive: this.leadActiveState,
      isChorusSurge: this.chorusActiveState,
      chorusJustStarted,
    };
  }
}
