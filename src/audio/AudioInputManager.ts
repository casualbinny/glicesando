import { BUILT_IN_TRACKS } from './audioSourceManager';

export type AudioSourceKind = 'none' | 'file' | 'live' | 'demo';

export interface CaptureControllerLike {
  setFocusBehavior?: (
    behavior: 'focus-captured-surface' | 'no-focus-change'
  ) => void;
}

export interface DisplayMediaExtendedOptions extends DisplayMediaStreamOptions {
  systemAudio?: 'include' | 'exclude';
  selfBrowserSurface?: 'include' | 'exclude';
  controller?: CaptureControllerLike;
}

export class AudioInputManager {
  private ctx: AudioContext | null = null;
  private analysisInput: GainNode | null = null;

  private activeSource: AudioSourceKind = 'none';

  // File playback state
  private audioEl: HTMLAudioElement | null = null;
  private mediaElSource: MediaElementAudioSourceNode | null = null;
  private currentFileUrl: string | null = null;

  // Live capture state
  private liveStream: MediaStream | null = null;
  private liveSourceNode: MediaStreamAudioSourceNode | null = null;

  // Built-in procedural demo track state
  private demoBus: GainNode | null = null;
  private demoSpeakerGain: GainNode | null = null;
  private demoNoiseBuffer: AudioBuffer | null = null;
  private demoTimer: ReturnType<typeof setInterval> | null = null;
  private demoStep = 0;
  private demoNextNoteTime = 0;
  private demoPaused = false;

  private onSourceEndedCb: ((reason: string) => void) | null = null;

  setOnSourceEnded(cb: (reason: string) => void): void {
    this.onSourceEndedCb = cb;
  }

  getContext(): AudioContext | null {
    return this.ctx;
  }

  getAnalysisInput(): GainNode | null {
    return this.analysisInput;
  }

  getActiveSource(): AudioSourceKind {
    return this.activeSource;
  }

  async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx();
      this.analysisInput = this.ctx.createGain();
      this.analysisInput.gain.value = 1.0;
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  stopCurrentSource(): void {
    // Stop file playback (keep single MediaElementAudioSourceNode reusable)
    if (this.audioEl) {
      this.audioEl.pause();
    }
    if (this.mediaElSource) {
      try {
        this.mediaElSource.disconnect();
      } catch {
        // ignore
      }
    }

    // Stop live capture
    if (this.liveSourceNode) {
      try {
        this.liveSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.liveSourceNode = null;
    }
    if (this.liveStream) {
      for (const track of this.liveStream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.liveStream = null;
    }

    // Stop built-in procedural demo track
    if (this.demoTimer) {
      clearInterval(this.demoTimer);
      this.demoTimer = null;
    }
    if (this.demoBus) {
      try {
        this.demoBus.disconnect();
      } catch {
        // ignore
      }
      this.demoBus = null;
    }
    if (this.demoSpeakerGain) {
      try {
        this.demoSpeakerGain.disconnect();
      } catch {
        // ignore
      }
      this.demoSpeakerGain = null;
    }
    this.demoPaused = false;

    this.activeSource = 'none';
  }

  async setPaused(paused: boolean): Promise<void> {
    if (this.activeSource === 'file' && this.audioEl) {
      if (paused) {
        this.audioEl.pause();
      } else {
        await this.ensureContext();
        await this.audioEl.play();
      }
    } else if (this.activeSource === 'demo') {
      this.demoPaused = paused;
      if (this.demoSpeakerGain && this.ctx) {
        this.demoSpeakerGain.gain.setTargetAtTime(
          paused ? 0 : 0.24,
          this.ctx.currentTime,
          0.03
        );
      }
      if (!paused && this.ctx) {
        await this.ensureContext();
        this.demoNextNoteTime = this.ctx.currentTime + 0.05;
      }
    }
  }

  async startFile(file: File): Promise<void> {
    const ctx = await this.ensureContext();
    this.stopCurrentSource();
    if (!this.analysisInput) return;

    if (!this.audioEl) {
      this.audioEl = document.createElement('audio');
      this.audioEl.loop = true;
      this.audioEl.crossOrigin = 'anonymous';
    }

    if (this.currentFileUrl) {
      URL.revokeObjectURL(this.currentFileUrl);
    }
    this.currentFileUrl = URL.createObjectURL(file);
    this.audioEl.src = this.currentFileUrl;

    if (!this.mediaElSource) {
      this.mediaElSource = ctx.createMediaElementSource(this.audioEl);
    }

    // Connect to BOTH analyzer and speakers
    this.mediaElSource.connect(this.analysisInput);
    this.mediaElSource.connect(ctx.destination);

    this.activeSource = 'file';
    await this.audioEl.play();
  }

  async startLiveCapture(): Promise<void> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error(
        'Tab/System audio capture requires a desktop Chromium browser (Chrome, Edge, or Brave).'
      );
    }

    const ctx = await this.ensureContext();
    const CaptureControllerCtor = (
      window as unknown as {
        CaptureController?: new () => CaptureControllerLike;
      }
    ).CaptureController;
    const controller = CaptureControllerCtor
      ? new CaptureControllerCtor()
      : undefined;

    const options: DisplayMediaExtendedOptions = {
      video: true,
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
      ...(controller ? { controller } : {}),
    };

    const stream = await navigator.mediaDevices.getDisplayMedia(options);

    // Keep browser focus on Glicesando instead of jumping to the captured tab/window
    const videoTrack = stream.getVideoTracks()[0];
    const displaySurface = videoTrack?.getSettings?.().displaySurface;
    if (
      controller?.setFocusBehavior &&
      (displaySurface === 'browser' || displaySurface === 'window')
    ) {
      try {
        controller.setFocusBehavior('no-focus-change');
      } catch {
        // Ignore if browser does not support conditional focus for this surface
      }
    }
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      for (const t of stream.getTracks()) {
        t.stop();
      }
      throw new Error(
        'No audio track received. Please re-open the picker and make sure "Share tab audio" or "Share system audio" is checked.'
      );
    }

    this.stopCurrentSource();
    if (!this.analysisInput) return;

    this.liveStream = stream;
    this.liveSourceNode = ctx.createMediaStreamSource(stream);

    // CRITICAL ECHO PREVENTION: Route ONLY into analysisInput, NEVER to ctx.destination.
    this.liveSourceNode.connect(this.analysisInput);

    const handleEnded = () => {
      if (this.activeSource === 'live') {
        this.stopCurrentSource();
        this.onSourceEndedCb?.('Live audio share ended.');
      }
    };
    audioTracks[0].onended = handleEnded;
    const videoTracks = stream.getVideoTracks();
    if (videoTracks[0]) {
      videoTracks[0].onended = handleEnded;
    }

    this.activeSource = 'live';
  }

  /**
   * Built-in royalty-free procedural stereo tracks (`aurora-pulse` 120 BPM, `glacier-drift` 128 BPM).
   */
  async startDemoTrack(trackId = BUILT_IN_TRACKS[0].id): Promise<void> {
    const trackInfo =
      BUILT_IN_TRACKS.find((t) => t.id === trackId) ?? BUILT_IN_TRACKS[0];
    const isDrift = trackInfo.id === 'glacier-drift';
    const ctx = await this.ensureContext();
    this.stopCurrentSource();
    if (!this.analysisInput) return;

    this.demoBus = ctx.createGain();
    this.demoBus.gain.value = 0.85;
    this.demoSpeakerGain = ctx.createGain();
    this.demoSpeakerGain.gain.value = 0.24;

    this.demoBus.connect(this.analysisInput);
    this.demoBus.connect(this.demoSpeakerGain);
    this.demoSpeakerGain.connect(ctx.destination);

    if (!this.demoNoiseBuffer) {
      const length = Math.floor(ctx.sampleRate * 0.25);
      const buf = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.demoNoiseBuffer = buf;
    }

    this.demoStep = 0;
    this.demoPaused = false;
    this.demoNextNoteTime = ctx.currentTime + 0.04;
    this.activeSource = 'demo';

    // 16th-note step derived from track BPM
    const stepDur = 60 / trackInfo.bpm / 4;
    const kickPattern = isDrift
      ? [
          1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1,
          1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 1, 0, 1, 0,
          1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1,
          1, 0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 0, 1, 0, 1, 0,
        ]
      : [
          1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0,
          1, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 1, 0,
          1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0,
          1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 0,
        ];
    const bassNotesHz = isDrift
      ? [65.41, 65.41, 73.42, 82.41, 55.0, 61.74, 73.42, 98.0]
      : [55.0, 55.0, 65.41, 73.42, 65.41, 49.0, 61.74, 82.41];
    const leadNotesHz = isDrift
      ? [
          523.25, 659.25, 783.99, 659.25, 587.33, 659.25, 783.99, 880.0,
          783.99, 659.25, 587.33, 523.25, 587.33, 659.25, 783.99, 659.25,
        ]
      : [
          440.0, 523.25, 659.25, 587.33, 523.25, 392.0, 493.88, 659.25,
          783.99, 659.25, 587.33, 523.25, 440.0, 493.88, 523.25, 659.25,
        ];

    const scheduleStep = (step: number, time: number) => {
      if (!this.demoBus) return;
      const s64 = step % 64;
      const barGroup = Math.floor((step % 128) / 32); // 16-second unique phrase envelope
      const phraseBassScale =
        barGroup === 0 ? 1.0 : barGroup === 1 ? 0.55 : barGroup === 2 ? 0.85 : 0.38;

      // Punchy kick drum
      if (kickPattern[s64] && !(barGroup === 3 && s64 >= 48 && s64 < 56)) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(135, time);
        osc.frequency.exponentialRampToValueAtTime(42, time + 0.11);
        g.gain.setValueAtTime(0.85 * phraseBassScale, time);
        g.gain.exponentialRampToValueAtTime(0.001, time + 0.19);
        osc.connect(g);
        g.connect(this.demoBus);
        osc.start(time);
        osc.stop(time + 0.2);
      }

      // Syncopated warm sub-bass synth (changes pitch every 8 steps)
      if (s64 % 4 === 0 || s64 === 14 || s64 === 30 || s64 === 46 || s64 === 60) {
        const bassHz = bassNotesHz[Math.floor(s64 / 8) % bassNotesHz.length];
        const osc = ctx.createOscillator();
        const filt = ctx.createBiquadFilter();
        const g = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(bassHz, time);
        filt.type = 'lowpass';
        filt.frequency.setValueAtTime(280, time);
        filt.frequency.exponentialRampToValueAtTime(110, time + 0.24);
        g.gain.setValueAtTime(0.45, time);
        g.gain.exponentialRampToValueAtTime(0.001, time + 0.28);
        osc.connect(filt);
        filt.connect(g);
        g.connect(this.demoBus);
        osc.start(time);
        osc.stop(time + 0.3);
      }

      // Warm sustained Nordic synth pad chord (keeps steady musical bed between beats)
      if (s64 % 8 === 0) {
        const rootHz = bassNotesHz[Math.floor(s64 / 8) % bassNotesHz.length] * 4;
        for (const ratio of [1, 1.5]) {
          const osc = ctx.createOscillator();
          const filt = ctx.createBiquadFilter();
          const g = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(rootHz * ratio, time);
          filt.type = 'lowpass';
          filt.frequency.setValueAtTime(950, time);
          g.gain.setValueAtTime(0.001, time);
          g.gain.linearRampToValueAtTime(0.14, time + 0.08);
          g.gain.exponentialRampToValueAtTime(0.03, time + 0.96);
          osc.connect(filt);
          filt.connect(g);
          g.connect(this.demoBus);
          osc.start(time);
          osc.stop(time + 1.02);
        }
      }

      // Shimmering stereo-panned Nordic arpeggio lead
      if (s64 % 2 === 0) {
        const noteHz = leadNotesHz[(s64 >> 1) % leadNotesHz.length];
        const osc = ctx.createOscillator();
        const panner = ctx.createStereoPanner();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(noteHz, time);
        panner.pan.setValueAtTime(Math.sin(s64 * 0.45) * 0.65, time);
        g.gain.setValueAtTime(0.16, time);
        g.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
        osc.connect(g);
        g.connect(panner);
        panner.connect(this.demoBus);
        osc.start(time);
        osc.stop(time + 0.2);
      }

      // Crisp offbeat hi-hat / sparkle
      if (s64 % 4 === 2 && this.demoNoiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = this.demoNoiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(6500, time);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.14, time);
        g.gain.exponentialRampToValueAtTime(0.001, time + 0.06);
        src.connect(hp);
        hp.connect(g);
        g.connect(this.demoBus);
        src.start(time);
        src.stop(time + 0.07);
      }
    };

    this.demoTimer = setInterval(() => {
      if (this.demoPaused || this.activeSource !== 'demo') return;
      while (this.demoNextNoteTime < ctx.currentTime + 0.16) {
        scheduleStep(this.demoStep, this.demoNextNoteTime);
        this.demoStep++;
        this.demoNextNoteTime += stepDur;
      }
    }, 40);
  }
}
