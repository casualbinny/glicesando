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
  url: string;
  duration: string;
  tag?: string;
}

function songUrl(fileName: string): string {
  return `/songs/${encodeURIComponent(fileName)}`;
}

export const BUILT_IN_TRACKS: readonly BuiltInTrackInfo[] = [
  {
    id: 'jingle-bells',
    label: 'Jingle Bells',
    url: songUrl('Jingle Bells (Main Gameplay).m4a'),
    duration: '2:59',
    tag: 'Main Gameplay',
  },
  {
    id: 'deck-the-halls',
    label: 'Deck the Halls',
    url: songUrl('Deck the Halls (High-Speed Stage).m4a'),
    duration: '2:59',
    tag: 'High-Speed Stage',
  },
  {
    id: 'blizzard-rush',
    label: 'Blizzard Rush',
    url: songUrl('Blizzard Rush.m4a'),
    duration: '2:43',
  },
  {
    id: 'frostbite-showdown',
    label: 'Frostbite Showdown',
    url: songUrl('Frostbite Showdown.m4a'),
    duration: '3:02',
  },
  {
    id: 'god-rest-ye-merry-gentlemen',
    label: 'God Rest Ye Merry, Gentlemen',
    url: songUrl('God Rest Ye Merry, Gentlemen (Boss  Final Climax).m4a'),
    duration: '2:58',
    tag: 'Boss / Final Climax',
  },
  {
    id: 'snowdrift-synth-pop',
    label: 'Snowdrift Synth-Pop',
    url: songUrl('Snowdrift Synth-Pop.m4a'),
    duration: '2:04',
  },
  {
    id: 'midnight-lights',
    label: 'Midnight Lights',
    url: songUrl('Midnight Lights.m4a'),
    duration: '2:57',
  },
  {
    id: 'northern-lights',
    label: 'Northern Lights',
    url: songUrl('Northern Lights.m4a'),
    duration: '2:01',
  },
  {
    id: 'fireside-hub',
    label: 'Fireside Hub',
    url: songUrl('Fireside Hub.m4a'),
    duration: '2:59',
  },
  {
    id: 'silent-night',
    label: 'Silent Night',
    url: songUrl('Silent Night (Menu  Lobby).m4a'),
    duration: '2:59',
    tag: 'Menu / Lobby',
  },
  {
    id: 'dance-of-the-sugar-plum-fairy',
    label: 'Dance of the Sugar Plum Fairy',
    url: songUrl('Dance of the Sugar Plum Fairy (Atmospheric World).m4a'),
    duration: '2:31',
    tag: 'Atmospheric World',
  },
  {
    id: 'the-skaters-waltz',
    label: "The Skaters' Waltz (Les Patineurs)",
    url: songUrl("The Skaters' Waltz (Les Patineurs).m4a"),
    duration: '2:13',
  },
  {
    id: 'winter-1st-movement',
    label: "Winter (L'inverno), 1st Movement",
    url: songUrl("Winter (L'inverno), 1st Movement.m4a"),
    duration: '3:02',
  },
  {
    id: 'russian-dance-trepak',
    label: 'Russian Dance (Trepak)',
    url: songUrl('Russian Dance (Trepak).m4a'),
    duration: '2:02',
  },
  {
    id: 'march-of-the-toy-soldiers',
    label: 'March of the Toy Soldiers',
    url: songUrl('March of the Toy Soldiers.m4a'),
    duration: '2:07',
  },
  {
    id: 'shchedryk',
    label: 'Shchedryk',
    url: songUrl('Shchedryk.m4a'),
    duration: '2:51',
  },
  {
    id: 'up-on-the-housetop',
    label: 'Up on the Housetop',
    url: songUrl('Up on the Housetop.m4a'),
    duration: '1:47',
  },
  {
    id: 'we-three-kings',
    label: 'We Three Kings',
    url: songUrl('We Three Kings.m4a'),
    duration: '2:56',
  },
  {
    id: 'what-child-is-this',
    label: 'What Child Is This (Greensleeves)',
    url: songUrl('What Child Is This (Greensleeves).m4a'),
    duration: '1:43',
  },
  {
    id: 'auld-lang-syne-part-1',
    label: 'Auld Lang Syne (Part 1)',
    url: songUrl('Auld Lang Syne (Featured Finale  Credits Part 1).m4a'),
    duration: '2:59',
    tag: 'Featured Finale / Credits',
  },
  {
    id: 'auld-lang-syne-part-2',
    label: 'Auld Lang Syne (Part 2)',
    url: songUrl('Auld Lang Syne (Featured Finale  Credits Part 2).m4a'),
    duration: '2:40',
    tag: 'Featured Finale / Credits',
  },
] as const;

/**
 * Picks a new built-in track that differs from `currentTrackId`, tracking
 * `playedIds` so every song plays once before any track repeats.
 */
export function pickNextBuiltInTrack(
  currentTrackId: string,
  playedIds: Set<string>,
  randomFn: () => number = Math.random
): BuiltInTrackInfo {
  if (BUILT_IN_TRACKS.length <= 1) {
    return BUILT_IN_TRACKS[0];
  }

  playedIds.add(currentTrackId);
  let candidates = BUILT_IN_TRACKS.filter((t) => !playedIds.has(t.id));

  if (candidates.length === 0) {
    playedIds.clear();
    playedIds.add(currentTrackId);
    candidates = BUILT_IN_TRACKS.filter((t) => t.id !== currentTrackId);
  }

  const idx = Math.min(
    candidates.length - 1,
    Math.floor(randomFn() * candidates.length)
  );
  const chosen = candidates[idx];
  playedIds.add(chosen.id);
  return chosen;
}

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
 * 1. Built-in soundtrack tracks (`public/songs/*.m4a`)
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

  // Audio element playback state (shared by built-in tracks and local files)
  private audioEl: HTMLAudioElement | null = null;
  private mediaElSource: MediaElementAudioSourceNode | null = null;
  private currentFileUrl: string | null = null;
  private activeBuiltInTrackId: string | null = null;
  private readonly playedBuiltInIds = new Set<string>();

  // Display / Mic capture state
  private rawCaptureStream: MediaStream | null = null;
  private captureAudioStream: MediaStream | null = null;
  private captureSourceNode: MediaStreamAudioSourceNode | null = null;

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

    this.activeKind = 'none';
    this.activeLabel = 'No Audio Selected';
    this.activeOutboundTrack = null;

    if (notify) {
      this.callbacks.onTrackChanged?.(null, this.activeLabel);
    }
  }

  async setPaused(paused: boolean): Promise<void> {
    if (
      (this.activeKind === 'file' || this.activeKind === 'builtin') &&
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
    kind: 'builtin' | 'file',
    label: string,
    isObjectUrl: boolean,
    builtInTrackId: string | null = null
  ): Promise<MediaStreamTrack> {
    const ctx = await this.ensureContext();
    this.stopCurrentSource(false);

    if (!this.analysisBus || !this.streamDest) {
      throw new Error('AudioContext not initialized');
    }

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

    // Connect to Host speakers, AnalyserNode bus, and WebRTC MediaStreamDestination
    this.mediaElSource.connect(this.analysisBus);
    this.mediaElSource.connect(this.streamDest);
    this.mediaElSource.connect(ctx.destination);

    await this.audioEl.play();

    this.activeKind = kind;
    this.activeLabel = label;
    this.activeBuiltInTrackId = builtInTrackId;

    if (kind === 'builtin' && builtInTrackId) {
      this.playedBuiltInIds.add(builtInTrackId);
      this.audioEl.onended = () => {
        if (this.activeKind !== 'builtin' || !this.activeBuiltInTrackId) return;
        const nextTrack = pickNextBuiltInTrack(
          this.activeBuiltInTrackId,
          this.playedBuiltInIds
        );
        void this.startBuiltInTrack(nextTrack.id, false).catch(() => {
          // Ignore if playback cannot continue (e.g. context disposed)
        });
      };
    }

    const [outboundTrack] = this.streamDest.stream.getAudioTracks();
    this.activeOutboundTrack = outboundTrack ?? null;
    this.callbacks.onTrackChanged?.(this.activeOutboundTrack, this.activeLabel);
    return outboundTrack;
  }

  /**
   * Starts a built-in soundtrack track routed to:
   * - `streamDest` (WebRTC MediaStreamTrack for Guests)
   * - `analysisBus` (Host AnalyserNode for road generation)
   * - `ctx.destination` (Host local monitoring)
   * Automatically advances to a new song when the current one ends.
   */
  async startBuiltInTrack(
    trackId = BUILT_IN_TRACKS[0].id,
    resetHistory = true
  ): Promise<MediaStreamTrack> {
    const trackInfo =
      BUILT_IN_TRACKS.find((t) => t.id === trackId) ?? BUILT_IN_TRACKS[0];
    if (resetHistory) {
      this.playedBuiltInIds.clear();
    }
    return this.startAudioElementUrl(
      trackInfo.url,
      'builtin',
      trackInfo.label,
      false,
      trackInfo.id
    );
  }

  /**
   * Plays a local audio file on the Host and streams it in stereo over WebRTC.
   */
  async startFile(file: File): Promise<MediaStreamTrack> {
    const objectUrl = URL.createObjectURL(file);
    return this.startAudioElementUrl(objectUrl, 'file', file.name, true);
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
