import { BUILT_IN_TRACKS, pickNextBuiltInTrack } from './audioSourceManager';

export type AudioSourceKind = 'none' | 'file' | 'live' | 'builtin';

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

  // Audio element playback state (shared by built-in tracks and local files)
  private audioEl: HTMLAudioElement | null = null;
  private mediaElSource: MediaElementAudioSourceNode | null = null;
  private currentFileUrl: string | null = null;
  private activeBuiltInTrackId: string | null = null;
  private readonly playedBuiltInIds = new Set<string>();

  // Live capture state
  private liveStream: MediaStream | null = null;
  private liveSourceNode: MediaStreamAudioSourceNode | null = null;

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
      this.audioEl.onended = null;
      this.audioEl.pause();
    }
    this.activeBuiltInTrackId = null;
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

    this.activeSource = 'none';
  }

  async setPaused(paused: boolean): Promise<void> {
    if (
      (this.activeSource === 'file' || this.activeSource === 'builtin') &&
      this.audioEl
    ) {
      if (paused) {
        this.audioEl.pause();
      } else {
        await this.ensureContext();
        await this.audioEl.play();
      }
    }
  }

  private async startAudioElementUrl(
    url: string,
    kind: 'file' | 'builtin',
    isObjectUrl: boolean,
    builtInTrackId: string | null = null
  ): Promise<void> {
    const ctx = await this.ensureContext();
    this.stopCurrentSource();
    if (!this.analysisInput) return;

    if (!this.audioEl) {
      this.audioEl = document.createElement('audio');
      this.audioEl.crossOrigin = 'anonymous';
    }

    if (this.currentFileUrl) {
      URL.revokeObjectURL(this.currentFileUrl);
      this.currentFileUrl = null;
    }
    if (isObjectUrl) {
      this.currentFileUrl = url;
    }

    this.audioEl.loop = kind === 'file';
    this.audioEl.onended = null;
    this.audioEl.src = url;
    this.audioEl.currentTime = 0;

    if (!this.mediaElSource) {
      this.mediaElSource = ctx.createMediaElementSource(this.audioEl);
    }

    // Connect to BOTH analyzer and speakers
    this.mediaElSource.connect(this.analysisInput);
    this.mediaElSource.connect(ctx.destination);

    this.activeSource = kind;
    this.activeBuiltInTrackId = builtInTrackId;
    await this.audioEl.play();

    if (kind === 'builtin' && builtInTrackId) {
      this.playedBuiltInIds.add(builtInTrackId);
      this.audioEl.onended = () => {
        if (this.activeSource !== 'builtin' || !this.activeBuiltInTrackId) {
          return;
        }
        const nextTrack = pickNextBuiltInTrack(
          this.activeBuiltInTrackId,
          this.playedBuiltInIds
        );
        void this.startBuiltInTrack(nextTrack.id, false).catch(() => {
          // Ignore if playback cannot continue
        });
      };
    }
  }

  async startFile(file: File): Promise<void> {
    const objectUrl = URL.createObjectURL(file);
    await this.startAudioElementUrl(objectUrl, 'file', true);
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
   * Plays a built-in soundtrack track from `public/songs/` and automatically
   * advances to a new song when the current one ends.
   */
  async startBuiltInTrack(
    trackId = BUILT_IN_TRACKS[0].id,
    resetHistory = true
  ): Promise<void> {
    const trackInfo =
      BUILT_IN_TRACKS.find((t) => t.id === trackId) ?? BUILT_IN_TRACKS[0];
    if (resetHistory) {
      this.playedBuiltInIds.clear();
    }
    await this.startAudioElementUrl(trackInfo.url, 'builtin', false, trackInfo.id);
  }
}
