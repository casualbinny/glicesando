import { AudioBandAnalyser, BandSample } from './bandAnalyser';

export type HostAudioSourceKind =
  | 'none'
  | 'builtin'
  | 'file'
  | 'microphone'
  | 'display';

export interface BuiltInTrackInfo {
  id: string;
  label: string;
  bpm: number;
}

export const BUILT_IN_TRACKS: readonly BuiltInTrackInfo[] = [
  { id: 'aurora-pulse', label: 'Aurora Pulse (120 BPM)', bpm: 120 },
  { id: 'glacier-drift', label: 'Glacier Drift (128 BPM)', bpm: 128 },
] as const;

interface CaptureControllerLike {
  setFocusBehavior?: (
    behavior: 'focus-captured-surface' | 'no-focus-change'
  ) => void;
}

interface ExtendedDisplayMediaOptions extends DisplayMediaStreamOptions {
  selfBrowserSurface?: 'include' | 'exclude';
  systemAudio?: 'include' | 'exclude';
  controller?: CaptureControllerLike;
}

/**
 * Captures stereo Tab / System Audio via `getDisplayMedia`.
 * Must be invoked inside a transient user gesture (click handler).
 * Keeps a reference to `rawStream` so stopping video prematurely does not kill audio.
 */
export async function captureDisplayAudio(): Promise<{
  audioStream: MediaStream;
  rawStream: MediaStream;
}> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    throw new Error('DISPLAY_AUDIO_UNSUPPORTED');
  }

  const CaptureControllerCtor = (
    window as unknown as {
      CaptureController?: new () => CaptureControllerLike;
    }
  ).CaptureController;
  const controller = CaptureControllerCtor
    ? new CaptureControllerCtor()
    : undefined;

  // getDisplayMedia requires a video track; setting video: false throws TypeError
  const rawStream = await navigator.mediaDevices.getDisplayMedia({
    video: { width: 1, height: 1, frameRate: 1 },
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
    },
    selfBrowserSurface: 'exclude',
    systemAudio: 'include',
    ...(controller ? { controller } : {}),
  } as ExtendedDisplayMediaOptions);

  const videoTrack = rawStream.getVideoTracks()[0];
  const displaySurface = videoTrack?.getSettings?.().displaySurface;
  if (
    controller?.setFocusBehavior &&
    (displaySurface === 'browser' || displaySurface === 'window')
  ) {
    try {
      controller.setFocusBehavior('no-focus-change');
    } catch {
      // ignore if unsupported
    }
  }

  const [audioTrack] = rawStream.getAudioTracks();
  if (!audioTrack) {
    rawStream.getTracks().forEach((t) => t.stop());
    throw new Error('NO_AUDIO_TRACK_SHARED');
  }

  return {
    audioStream: new MediaStream([audioTrack]),
    rawStream,
  };
}

export interface AudioSourceManagerCallbacks {
  onTrackChanged?: (track: MediaStreamTrack | null, label: string) => void;
  onAudioEnded?: (reason: 'audio-ended') => void;
}

/**
 * Unified Host audio source manager supporting:
 * 1. Built-in royalty-free procedural stereo tracks
 * 2. Local audio files (`<audio>` -> `MediaElementAudioSourceNode`)
 * 3. Microphone input (`getUserMedia`)
 * 4. Tab / System Audio capture (`captureDisplayAudio`)
 *
 * Always produces a single audio-only `MediaStreamTrack` (never video) for WebRTC
 * so mid-session source swaps call `sender.replaceTrack(newTrack)` with zero SDP renegotiation.
 */
export class AudioSourceManager {
  private ctx: AudioContext | null = null;
  private analysisBus: GainNode | null = null;
  private streamDest: MediaStreamAudioDestinationNode | null = null;
  private readonly bandAnalyser = new AudioBandAnalyser();

  private activeKind: HostAudioSourceKind = 'none';
  private activeLabel = 'No Audio Selected';
  private activeOutboundTrack: MediaStreamTrack | null = null;

  // Local file playback state
  private audioEl: HTMLAudioElement | null = null;
  private mediaElSource: MediaElementAudioSourceNode | null = null;
  private currentFileUrl: string | null = null;

  // Display / Mic capture state
  private rawCaptureStream: MediaStream | null = null;
  private captureAudioStream: MediaStream | null = null;
  private captureSourceNode: MediaStreamAudioSourceNode | null = null;

  // Built-in procedural track state
  private synthBus: GainNode | null = null;
  private synthMonitorGain: GainNode | null = null;
  private synthNoiseBuffer: AudioBuffer | null = null;
  private synthTimer: ReturnType<typeof setInterval> | null = null;
  private synthStep = 0;
  private synthNextNoteTime = 0;
  private synthPaused = false;

  private callbacks: AudioSourceManagerCallbacks;

  constructor(callbacks: AudioSourceManagerCallbacks = {}) {
    this.callbacks = callbacks;
  }

  setCallbacks(callbacks: AudioSourceManagerCallbacks): void {
    this.callbacks = callbacks;
  }

  getContext(): AudioContext | null {
    return this.ctx;
  }

  getAnalysisBus(): GainNode | null {
    return this.analysisBus;
  }

  getBandAnalyser(): AudioBandAnalyser {
    return this.bandAnalyser;
  }

  getActiveKind(): HostAudioSourceKind {
    return this.activeKind;
  }

  getActiveLabel(): string {
    return this.activeLabel;
  }

  getOutboundTrack(): MediaStreamTrack | null {
    return this.activeOutboundTrack;
  }

  getOutboundStream(): MediaStream | null {
    if (!this.activeOutboundTrack) return null;
    return new MediaStream([this.activeOutboundTrack]);
  }

  sampleBands(nowMs?: number): BandSample {
    return this.bandAnalyser.sampleBands(nowMs);
  }

  async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: 48000 });
      this.analysisBus = this.ctx.createGain();
      this.analysisBus.gain.value = 1.0;
      this.streamDest = this.ctx.createMediaStreamDestination();
      this.streamDest.channelCount = 2;
      this.bandAnalyser.connect(this.ctx, this.analysisBus);
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.ctx;
  }

  stopCurrentSource(notify = true): void {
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

    if (this.captureSourceNode) {
      try {
        this.captureSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.captureSourceNode = null;
    }

    if (this.rawCaptureStream) {
      for (const track of this.rawCaptureStream.getTracks()) {
        track.onended = null;
        track.stop();
      }
      this.rawCaptureStream = null;
    }
    this.captureAudioStream = null;

    if (this.synthTimer) {
      clearInterval(this.synthTimer);
      this.synthTimer = null;
    }
    if (this.synthBus) {
      try {
        this.synthBus.disconnect();
      } catch {
        // ignore
      }
      this.synthBus = null;
    }
    if (this.synthMonitorGain) {
      try {
        this.synthMonitorGain.disconnect();
      } catch {
        // ignore
      }
      this.synthMonitorGain = null;
    }
    this.synthPaused = false;

    this.activeKind = 'none';
    this.activeLabel = 'No Audio Selected';
    this.activeOutboundTrack = null;

    if (notify) {
      this.callbacks.onTrackChanged?.(null, this.activeLabel);
    }
  }

  async setPaused(paused: boolean): Promise<void> {
    if (this.activeKind === 'file' && this.audioEl) {
      if (paused) {
        this.audioEl.pause();
      } else {
        await this.ensureContext();
        await this.audioEl.play();
      }
    } else if (this.activeKind === 'builtin') {
      this.synthPaused = paused;
      if (this.synthMonitorGain && this.ctx) {
        this.synthMonitorGain.gain.setTargetAtTime(
          paused ? 0 : 0.34,
          this.ctx.currentTime,
          0.03
        );
      }
      if (!paused && this.ctx) {
        await this.ensureContext();
        this.synthNextNoteTime = this.ctx.currentTime + 0.05;
      }
    }
  }

  /**
   * Starts a built-in royalty-free stereo procedural track routed to:
   * - `streamDest` (WebRTC MediaStreamTrack for Guests)
   * - `analysisBus` (Host AnalyserNode for road generation)
   * - `ctx.destination` (Host local monitoring)
   */
  async startBuiltInTrack(trackId = BUILT_IN_TRACKS[0].id): Promise<MediaStreamTrack> {
    const trackInfo =
      BUILT_IN_TRACKS.find((t) => t.id === trackId) ?? BUILT_IN_TRACKS[0];
    const ctx = await this.ensureContext();
    this.stopCurrentSource(false);

    if (!this.analysisBus || !this.streamDest) {
      throw new Error('AudioContext not initialized');
    }

    this.synthBus = ctx.createGain();
    this.synthBus.gain.value = 0.85;
    this.synthMonitorGain = ctx.createGain();
    this.synthMonitorGain.gain.value = 0.34;

    this.synthBus.connect(this.analysisBus);
    this.synthBus.connect(this.streamDest);
    this.synthBus.connect(this.synthMonitorGain);
    this.synthMonitorGain.connect(ctx.destination);

    if (!this.synthNoiseBuffer) {
      const length = Math.floor(ctx.sampleRate * 0.25);
      const buf = ctx.createBuffer(2, length, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) {
        const data = buf.getChannelData(ch);
        for (let i = 0; i < length; i++) {
          data[i] = Math.random() * 2 - 1;
        }
      }
      this.synthNoiseBuffer = buf;
    }

    this.synthStep = 0;
    this.synthPaused = false;
    this.synthNextNoteTime = ctx.currentTime + 0.04;
    this.activeKind = 'builtin';
    this.activeLabel = trackInfo.label;

    const stepDur = 60 / trackInfo.bpm / 4; // 16th-note step
    const isDrift = trackInfo.id === 'glacier-drift';
    const kickPattern = isDrift
      ? [
          1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1,
          1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 1, 0, 1, 0,
        ]
      : [
          1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 0,
          1, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1, 0,
        ];
    const bassNotesHz = isDrift
      ? [65.41, 65.41, 73.42, 82.41, 55.0, 61.74, 73.42, 98.0]
      : [55.0, 55.0, 65.41, 73.42, 65.41, 49.0, 61.74, 82.41];
    const leadNotesHz = isDrift
      ? [523.25, 659.25, 783.99, 659.25, 587.33, 659.25, 783.99, 880.0]
      : [440.0, 523.25, 659.25, 587.33, 523.25, 392.0, 493.88, 659.25];

    const scheduleStep = (step: number, time: number) => {
      if (!this.synthBus) return;
      const s32 = step % 32;

      // Punchy stereo-centered kick drum (Bass band)
      if (kickPattern[s32]) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(140, time);
        osc.frequency.exponentialRampToValueAtTime(42, time + 0.11);
        g.gain.setValueAtTime(0.85, time);
        g.gain.exponentialRampToValueAtTime(0.001, time + 0.19);
        osc.connect(g);
        g.connect(this.synthBus);
        osc.start(time);
        osc.stop(time + 0.2);
      }

      // Warm sub-bass synth
      if (s32 % 4 === 0 || s32 === 14 || s32 === 30) {
        const bassHz = bassNotesHz[Math.floor(s32 / 4) % bassNotesHz.length];
        const osc = ctx.createOscillator();
        const filt = ctx.createBiquadFilter();
        const g = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(bassHz, time);
        filt.type = 'lowpass';
        filt.frequency.setValueAtTime(300, time);
        filt.frequency.exponentialRampToValueAtTime(120, time + 0.24);
        g.gain.setValueAtTime(0.42, time);
        g.gain.exponentialRampToValueAtTime(0.001, time + 0.28);
        osc.connect(filt);
        filt.connect(g);
        g.connect(this.synthBus);
        osc.start(time);
        osc.stop(time + 0.3);
      }

      // Stereo-panned vocal/mid arpeggio lead (Mids band)
      if (s32 % 2 === 0) {
        const noteHz = leadNotesHz[(s32 >> 1) % leadNotesHz.length];
        const osc = ctx.createOscillator();
        const panner = ctx.createStereoPanner();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(noteHz, time);
        panner.pan.setValueAtTime(Math.sin(step * 0.45) * 0.72, time);
        g.gain.setValueAtTime(0.2, time);
        g.gain.exponentialRampToValueAtTime(0.001, time + 0.19);
        osc.connect(g);
        g.connect(panner);
        panner.connect(this.synthBus);
        osc.start(time);
        osc.stop(time + 0.21);
      }

      // Shimmering stereo hi-hat sparkle (Treble band)
      if (s32 % 4 === 2 && this.synthNoiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = this.synthNoiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(5500, time);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.16, time);
        g.gain.exponentialRampToValueAtTime(0.001, time + 0.065);
        src.connect(hp);
        hp.connect(g);
        g.connect(this.synthBus);
        src.start(time);
        src.stop(time + 0.075);
      }
    };

    this.synthTimer = setInterval(() => {
      if (this.synthPaused || this.activeKind !== 'builtin') return;
      while (this.synthNextNoteTime < ctx.currentTime + 0.16) {
        scheduleStep(this.synthStep, this.synthNextNoteTime);
        this.synthStep++;
        this.synthNextNoteTime += stepDur;
      }
    }, 40);

    const [outboundTrack] = this.streamDest.stream.getAudioTracks();
    this.activeOutboundTrack = outboundTrack ?? null;
    this.callbacks.onTrackChanged?.(this.activeOutboundTrack, this.activeLabel);
    return outboundTrack;
  }

  /**
   * Plays a local audio file on the Host and streams it in stereo over WebRTC.
   */
  async startFile(file: File): Promise<MediaStreamTrack> {
    const ctx = await this.ensureContext();
    this.stopCurrentSource(false);

    if (!this.analysisBus || !this.streamDest) {
      throw new Error('AudioContext not initialized');
    }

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

    // Connect to Host speakers, AnalyserNode bus, and WebRTC MediaStreamDestination
    this.mediaElSource.connect(this.analysisBus);
    this.mediaElSource.connect(this.streamDest);
    this.mediaElSource.connect(ctx.destination);

    await this.audioEl.play();

    this.activeKind = 'file';
    this.activeLabel = file.name;
    const [outboundTrack] = this.streamDest.stream.getAudioTracks();
    this.activeOutboundTrack = outboundTrack ?? null;
    this.callbacks.onTrackChanged?.(this.activeOutboundTrack, this.activeLabel);
    return outboundTrack;
  }

  /**
   * Captures microphone audio and routes it to AnalyserNode + WebRTC destination
   * (without local speaker monitoring to prevent feedback).
   */
  async startMicrophone(): Promise<MediaStreamTrack> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone input is not supported in this browser.');
    }

    const ctx = await this.ensureContext();
    const rawStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
      },
      video: false,
    });

    const [audioTrack] = rawStream.getAudioTracks();
    if (!audioTrack) {
      rawStream.getTracks().forEach((t) => t.stop());
      throw new Error('NO_AUDIO_TRACK_SHARED');
    }

    this.stopCurrentSource(false);
    if (!this.analysisBus || !this.streamDest) {
      throw new Error('AudioContext not initialized');
    }

    this.rawCaptureStream = rawStream;
    this.captureAudioStream = new MediaStream([audioTrack]);
    this.captureSourceNode = ctx.createMediaStreamSource(this.captureAudioStream);
    this.captureSourceNode.connect(this.analysisBus);
    // Do NOT connect microphone to ctx.destination to avoid local feedback

    audioTrack.onended = () => {
      if (this.activeKind === 'microphone') {
        this.stopCurrentSource(true);
        this.callbacks.onAudioEnded?.('audio-ended');
      }
    };

    this.activeKind = 'microphone';
    this.activeLabel = audioTrack.label || 'Microphone Input';
    this.activeOutboundTrack = audioTrack;
    this.callbacks.onTrackChanged?.(this.activeOutboundTrack, this.activeLabel);
    return audioTrack;
  }

  /**
   * Captures Tab / System Audio via `captureDisplayAudio()`.
   * Must be called inside a user gesture (click handler).
   * Streams ONLY the audio track to WebRTC peers; never attaches the video track
   * and never connects captured audio to `ctx.destination` (prevents local echo).
   */
  async startDisplayAudio(): Promise<MediaStreamTrack> {
    const ctx = await this.ensureContext();
    const { audioStream, rawStream } = await captureDisplayAudio();
    const [audioTrack] = audioStream.getAudioTracks();

    this.stopCurrentSource(false);
    if (!this.analysisBus) {
      throw new Error('AudioContext not initialized');
    }

    this.rawCaptureStream = rawStream;
    this.captureAudioStream = audioStream;
    this.captureSourceNode = ctx.createMediaStreamSource(audioStream);
    // CRITICAL ECHO PREVENTION: Route ONLY to analysisBus, never ctx.destination
    this.captureSourceNode.connect(this.analysisBus);

    const handleEnded = () => {
      if (this.activeKind === 'display') {
        this.stopCurrentSource(true);
        this.callbacks.onAudioEnded?.('audio-ended');
      }
    };
    audioTrack.onended = handleEnded;

    this.activeKind = 'display';
    this.activeLabel = 'Shared Tab / System Audio';
    this.activeOutboundTrack = audioTrack;
    this.callbacks.onTrackChanged?.(this.activeOutboundTrack, this.activeLabel);
    return audioTrack;
  }

  dispose(): void {
    this.stopCurrentSource(false);
    this.bandAnalyser.disconnect();
    if (this.currentFileUrl) {
      URL.revokeObjectURL(this.currentFileUrl);
      this.currentFileUrl = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analysisBus = null;
    this.streamDest = null;
  }
}
