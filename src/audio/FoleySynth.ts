export interface FoleyUpdateParams {
  speed: number;
  isBoosted: boolean;
  inSnowBank: boolean;
  carveIntensity: number;
  didCarveBite: boolean;
  didOrbCollect: boolean;
  didTriggerTrick: boolean;
  didTriggerUltimate: boolean;
  paused: boolean;
  /** Gentle silent-night ice skating ambience for the home/menu attract screen */
  ambientNight?: boolean;
  /** Skater stride phase used to subtly rhythm the blade glide in ambientNight mode */
  ambientGlidePhase?: number;
}

/**
 * Non-clashing procedural surface foley: filtered noise textures only
 * (zero pitched notes so nothing clashes harmonically with user music).
 */
export class FoleySynth {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private scrapeFilter: BiquadFilterNode | null = null;
  private scrapeGain: GainNode | null = null;

  private glassGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private snowGain: GainNode | null = null;

  private volume = 0.2;
  private initialized = false;

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.04);
    }
  }

  getVolume(): number {
    return this.volume;
  }

  init(ctx: AudioContext): void {
    if (this.initialized && this.ctx === ctx) return;
    this.ctx = ctx;

    const len = ctx.sampleRate * 2;
    this.noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = this.noiseBuffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = Math.random() * 2 - 1;
    }

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.volume;
    this.masterGain.connect(ctx.destination);

    // 1. Self-Frost Glide Scrape
    const scrapeSrc = ctx.createBufferSource();
    scrapeSrc.buffer = this.noiseBuffer;
    scrapeSrc.loop = true;
    this.scrapeFilter = ctx.createBiquadFilter();
    this.scrapeFilter.type = 'bandpass';
    this.scrapeFilter.frequency.value = 1400;
    this.scrapeFilter.Q.value = 1.1;
    this.scrapeGain = ctx.createGain();
    this.scrapeGain.gain.value = 0;
    scrapeSrc.connect(this.scrapeFilter);
    this.scrapeFilter.connect(this.scrapeGain);
    this.scrapeGain.connect(this.masterGain);
    scrapeSrc.start();

    // 2. Boosted Glassy Air Hum
    const glassSrc = ctx.createBufferSource();
    glassSrc.buffer = this.noiseBuffer;
    glassSrc.loop = true;
    const glassBp1 = ctx.createBiquadFilter();
    glassBp1.type = 'bandpass';
    glassBp1.frequency.value = 3900;
    glassBp1.Q.value = 8.0;
    const glassBp2 = ctx.createBiquadFilter();
    glassBp2.type = 'bandpass';
    glassBp2.frequency.value = 6100;
    glassBp2.Q.value = 10.0;
    this.glassGain = ctx.createGain();
    this.glassGain.gain.value = 0;
    glassSrc.connect(glassBp1);
    glassSrc.connect(glassBp2);
    glassBp1.connect(this.glassGain);
    glassBp2.connect(this.glassGain);
    this.glassGain.connect(this.masterGain);
    glassSrc.start();

    // 3. High-speed Wind Rush (> 24 m/s)
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'lowpass';
    this.windFilter.frequency.value = 320;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSrc.start();

    // 4. Snow bank soft brush
    const snowSrc = ctx.createBufferSource();
    snowSrc.buffer = this.noiseBuffer;
    snowSrc.loop = true;
    const snowBp = ctx.createBiquadFilter();
    snowBp.type = 'bandpass';
    snowBp.frequency.value = 520;
    snowBp.Q.value = 0.85;
    this.snowGain = ctx.createGain();
    this.snowGain.gain.value = 0;
    snowSrc.connect(snowBp);
    snowBp.connect(this.snowGain);
    this.snowGain.connect(this.masterGain);
    snowSrc.start();

    this.initialized = true;
  }

  update(params: FoleyUpdateParams): void {
    if (!this.initialized || !this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    if (params.paused) {
      this.masterGain.gain.setTargetAtTime(0, now, 0.04);
      return;
    }
    this.masterGain.gain.setTargetAtTime(this.volume, now, 0.05);

    const speedNorm = Math.max(0, Math.min(1, (params.speed - 12) / 34));

    if (params.ambientNight) {
      // Peaceful lone skater gliding & softly carving across dark ice in the silent winter night
      const phase = params.ambientGlidePhase ?? 0;
      const strideSwell = 0.68 + 0.32 * Math.abs(Math.sin(phase * 0.5));
      const ambientScrape =
        0.09 * strideSwell * (0.85 + params.carveIntensity * 0.55);

      if (this.scrapeFilter && this.scrapeGain) {
        this.scrapeFilter.frequency.setTargetAtTime(
          1250 + params.carveIntensity * 520 + strideSwell * 180,
          now,
          0.08
        );
        this.scrapeGain.gain.setTargetAtTime(ambientScrape, now, 0.08);
      }
      if (this.glassGain) {
        this.glassGain.gain.setTargetAtTime(0, now, 0.08);
      }
      if (this.windFilter && this.windGain) {
        // Barely-there crisp winter night stillness
        this.windFilter.frequency.setTargetAtTime(220, now, 0.12);
        this.windGain.gain.setTargetAtTime(0.026, now, 0.12);
      }
      if (this.snowGain) {
        this.snowGain.gain.setTargetAtTime(0, now, 0.06);
      }
      if (params.didCarveBite) {
        this.triggerCarveBite(0.15, 0.55);
      }
      return;
    }

    const scrapeTarget = params.isBoosted
      ? 0.025
      : 0.12 * (0.4 + 0.6 * speedNorm) * (1 + params.carveIntensity * 0.45);
    const glassTarget = params.isBoosted ? 0.1 * (0.45 + 0.55 * speedNorm) : 0;

    if (this.scrapeFilter && this.scrapeGain) {
      this.scrapeFilter.frequency.setTargetAtTime(
        1150 + speedNorm * 1450 + params.carveIntensity * 450,
        now,
        0.06
      );
      this.scrapeGain.gain.setTargetAtTime(scrapeTarget, now, 0.06);
    }

    if (this.glassGain) {
      this.glassGain.gain.setTargetAtTime(glassTarget, now, 0.07);
    }

    const windNorm = Math.max(0, Math.min(1, (params.speed - 24) / 20));
    if (this.windFilter && this.windGain) {
      this.windFilter.frequency.setTargetAtTime(260 + windNorm * 460, now, 0.08);
      this.windGain.gain.setTargetAtTime(windNorm * 0.28, now, 0.08);
    }

    if (this.snowGain) {
      this.snowGain.gain.setTargetAtTime(params.inSnowBank ? 0.22 : 0, now, 0.04);
    }

    if (params.didCarveBite) {
      this.triggerCarveBite(speedNorm);
    }
    if (params.didOrbCollect) {
      this.triggerOrbSparkle();
    }
    if (params.didTriggerUltimate) {
      this.triggerTrickWhoosh(true);
    } else if (params.didTriggerTrick) {
      this.triggerTrickWhoosh(false);
    }
  }

  private triggerCarveBite(speedNorm: number, gainScale = 1.0): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(3000 + speedNorm * 1200, now);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.18 * gainScale, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

    src.connect(hp);
    hp.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.12);
  }

  private triggerOrbSparkle(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(3200, now);
    bp.frequency.exponentialRampToValueAtTime(7400, now + 0.14);
    bp.Q.value = 6.0;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.018);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.19);
  }

  private triggerTrickWhoosh(ultimate: boolean): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const dur = ultimate ? 0.9 : 0.55;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(750, now);
    bp.frequency.exponentialRampToValueAtTime(ultimate ? 5200 : 3400, now + dur * 0.55);
    bp.frequency.exponentialRampToValueAtTime(1200, now + dur);
    bp.Q.value = ultimate ? 2.5 : 3.2;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(ultimate ? 0.36 : 0.26, now + 0.08);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + dur + 0.02);
  }
}
