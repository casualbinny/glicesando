import { AudioBandAnalyser, BandSample } from '../audio/bandAnalyser';
import {
  AudioMeterPacket,
  ClientStatePacket,
  MSG_TYPE_AUDIO_METER,
  MSG_TYPE_WORLD_SNAPSHOT,
  WorldSnapshotPacket,
  decodeStatePacket,
  encodeClientState,
} from './binaryState';
import { ClockSync } from './clockSync';
import { buildIceConfiguration } from './iceConfig';
import { optimizeOpusSdp } from './opusSdp';
import {
  AnimalId,
  GamePhase,
  MAX_PLAYERS,
  PlayerInfo,
  ReliableMsg,
  RoadSegmentPayload,
  SharedHoldRibbonExtend,
  SharedHoldRibbonSpawn,
  SharedOrbSpawn,
  SignalingClientMsg,
  SignalingErrorCode,
  SignalingServerMsg,
  sanitizeDisplayName,
} from './protocol';
import { resolveWebSocketUrl } from './RoomClient';

const STATE_BACKPRESSURE_LIMIT_BYTES = 4096;
const CLIENT_STATE_INTERVAL_MS = 50; // 20 Hz
const SIGNALING_PING_INTERVAL_MS = 20_000;

export interface RtcGuestCallbacks {
  onJoined?: (roomId: string, peerId: string) => void;
  onRoomState?: (state: {
    roomId: string;
    peerId: string;
    phase: GamePhase;
    players: PlayerInfo[];
    audioSourceLabel: string;
    maxPlayers: number;
  }) => void;
  onCountdownStart?: (info: {
    startHostTime: number;
    seed: number;
    baseSpeed: number;
    spawnS?: number;
  }) => void;
  onGamePause?: (reason: 'host-paused' | 'audio-ended') => void;
  onGameResume?: (resumeHostTime: number) => void;
  onRoadSegment?: (segment: RoadSegmentPayload) => void;
  onRoadBackfill?: (segments: RoadSegmentPayload[]) => void;
  onWorldSnapshot?: (snapshot: WorldSnapshotPacket) => void;
  onAudioMeter?: (meter: AudioMeterPacket) => void;
  onOrbSpawnBatch?: (orbs: SharedOrbSpawn[]) => void;
  onOrbCollected?: (orbId: number, collectorId: string) => void;
  onHoldRibbonSpawn?: (ribbon: SharedHoldRibbonSpawn) => void;
  onHoldRibbonExtend?: (update: SharedHoldRibbonExtend) => void;
  onRemoteAudioStream?: (stream: MediaStream) => void;
  onAutoplayBlocked?: (blocked: boolean) => void;
  onRoomClosed?: (reason: 'host-disconnected' | 'expired') => void;
  onKicked?: (reason: string) => void;
  onError?: (message: string, code?: SignalingErrorCode) => void;
  onConnectionChange?: (
    status: 'disconnected' | 'connecting' | 'connected'
  ) => void;
}

export interface RtcGuestOptions {
  wsUrl?: string;
  opusBitrate?: number;
  iceConfig?: RTCConfiguration;
  now?: () => number;
}

/**
 * Guest single-peer WebRTC manager.
 *
 * - Receives live stereo Opus audio from the Host, binds it to an `<audio>` element
 *   (keeping Chromium's WebRTC audio pull active), handles autoplay blocking, and taps
 *   it into a local `AudioBandAnalyser` WITHOUT connecting the analyser to `ctx.destination`.
 * - Runs NTP-style `ClockSync` over `"reliable"` and receives Host-authoritative
 *   `ROAD_SEGMENT` / `ROAD_BACKFILL` and lobby state.
 * - Streams local skater kinematics at 20 Hz over `"state"` (`ArrayBuffer`) and receives
 *   20 Hz `WORLD_SNAPSHOT` packets.
 */
export class RtcGuest {
  private readonly wsUrl: string;
  private readonly opusBitrate: number;
  private readonly iceConfig: RTCConfiguration;
  private readonly callbacks: RtcGuestCallbacks;
  private readonly clockSync: ClockSync;
  private readonly bandAnalyser = new AudioBandAnalyser();

  private ws: WebSocket | null = null;
  private wsPingTimer: ReturnType<typeof setInterval> | null = null;
  private pc: RTCPeerConnection | null = null;
  private reliableDc: RTCDataChannel | null = null;
  private stateDc: RTCDataChannel | null = null;

  private roomId: string | null = null;
  private peerId: string | null = null;
  private displayName = 'Skater';
  private preferredAnimal?: AnimalId;
  private phase: GamePhase = 'LOBBY';
  private players: PlayerInfo[] = [];
  private audioSourceLabel = '';

  // Guest Web Audio playback & parallel analysis (Section 4.4)
  private remoteStream: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private analysisBus: GainNode | null = null;
  private remoteSourceNode: MediaStreamAudioSourceNode | null = null;
  private autoplayBlocked = false;
  private audioUnlocked = false;

  // Latest Host audio meter mirrored over "state" DataChannel
  private latestHostAudioMeter: { meter: AudioMeterPacket; receivedAtMs: number } | null = null;

  // Binary state send throttle
  private clientStateSeq = 0;
  private lastStateSendMs = 0;
  private readonly stateBuf = new ArrayBuffer(24);
  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private remoteDescSet = false;
  private connectionStatus: 'disconnected' | 'connecting' | 'connected' =
    'disconnected';

  constructor(callbacks: RtcGuestCallbacks, options: RtcGuestOptions = {}) {
    this.callbacks = callbacks;
    const envWsUrl =
      typeof import.meta !== 'undefined'
        ? (import.meta.env?.VITE_WS_URL as string | undefined)
        : undefined;
    this.wsUrl = options.wsUrl
      ? resolveWebSocketUrl(options.wsUrl)
      : resolveWebSocketUrl(envWsUrl);
    this.opusBitrate = options.opusBitrate ?? 160000;
    this.iceConfig = options.iceConfig ?? buildIceConfiguration();
    this.clockSync = new ClockSync({ now: options.now });
  }

  getRoomId(): string | null {
    return this.roomId;
  }

  getPeerId(): string | null {
    return this.peerId;
  }

  getSelfSlot(): number | null {
    if (!this.peerId) return null;
    const self = this.players.find((p) => p.peerId === this.peerId);
    return self ? self.slot : null;
  }

  getPhase(): GamePhase {
    return this.phase;
  }

  getPlayers(): readonly PlayerInfo[] {
    return this.players;
  }

  getAudioSourceLabel(): string {
    return this.audioSourceLabel;
  }

  nowHostMs(): number {
    return this.clockSync.nowHostMs();
  }

  getRttMs(): number {
    return this.clockSync.getRttMs();
  }

  getClockSync(): ClockSync {
    return this.clockSync;
  }

  getBandAnalyser(): AudioBandAnalyser {
    return this.bandAnalyser;
  }

  getAudioContext(): AudioContext | null {
    return this.audioCtx;
  }

  getAnalysisBus(): GainNode | null {
    return this.analysisBus;
  }

  hasRemoteAudioStream(): boolean {
    return this.remoteStream !== null;
  }

  isAutoplayBlocked(): boolean {
    return this.autoplayBlocked;
  }

  isAudioUnlocked(): boolean {
    return this.audioUnlocked;
  }

  sampleBands(nowMs?: number): BandSample {
    return this.bandAnalyser.sampleBands(nowMs);
  }

  /**
   * Returns the latest Host audio meter if received within `maxAgeMs` (default 600 ms).
   */
  getHostAudioMeter(maxAgeMs = 600): AudioMeterPacket | null {
    if (!this.latestHostAudioMeter) return null;
    if (performance.now() - this.latestHostAudioMeter.receivedAtMs > maxAgeMs) {
      return null;
    }
    return this.latestHostAudioMeter.meter;
  }

  /**
   * Connects to signaling and joins an existing private room by room code.
   */
  joinRoom(roomId: string, name: string, animal?: AnimalId): void {
    this.disconnect();
    this.displayName = sanitizeDisplayName(name);
    this.preferredAnimal = animal;

    // Prime AudioContext synchronously inside the user's "JOIN ROOM" click gesture
    // so Web Audio is already running before pc.ontrack fires asynchronously.
    try {
      const ctx = this.ensureAudioContext();
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {
          // Will fall back to explicit unlock prompt if still blocked
        });
      }
    } catch {
      // ignore if AudioContext unavailable
    }

    this.setConnectionStatus('connecting');
    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.setConnectionStatus('connected');
      this.sendSignaling({ type: 'join-room', roomId });
      this.startSignalingHeartbeat();
    });

    ws.addEventListener('message', (event) => {
      if (this.ws !== ws) return;
      let msg: SignalingServerMsg;
      try {
        msg = JSON.parse(String(event.data)) as SignalingServerMsg;
      } catch {
        return;
      }
      void this.handleSignalingMessage(msg);
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopSignalingHeartbeat();
      this.setConnectionStatus('disconnected');
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      this.callbacks.onError?.(
        'Unable to reach the signaling server. Please try again.'
      );
    });
  }

  /**
   * Single-click handler for autoplay recovery (Section 4.4 & Section 7):
   * Calls both `audioEl.play()` and `audioCtx.resume()`.
   */
  async unlockAudio(): Promise<boolean> {
    try {
      this.ensureAudioContext();
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }
      if (this.audioEl) {
        await this.audioEl.play();
      }
      const running = !this.audioCtx || this.audioCtx.state === 'running';
      const playing = !this.audioEl || !this.audioEl.paused;
      this.autoplayBlocked = !(running && playing);
      this.audioUnlocked = !this.autoplayBlocked;
      this.callbacks.onAutoplayBlocked?.(this.autoplayBlocked);
      return this.audioUnlocked;
    } catch {
      this.autoplayBlocked = true;
      this.audioUnlocked = false;
      this.callbacks.onAutoplayBlocked?.(true);
      return false;
    }
  }

  setReady(audioReady: boolean): void {
    if (audioReady && this.autoplayBlocked) return;
    this.sendReliable({ type: 'SET_READY', audioReady });
  }

  requestJoinInProgress(): void {
    if (this.autoplayBlocked) return;
    this.sendReliable({ type: 'JOIN_IN_PROGRESS' });
  }

  setAnimal(animal: AnimalId): void {
    this.preferredAnimal = animal;
    this.sendReliable({ type: 'SET_ANIMAL', animal });
  }

  sendOrbCollect(orbId: number): void {
    this.sendReliable({ type: 'ORB_COLLECT', orbId });
  }

  /**
   * Sends local skater kinematics at 20 Hz over the unreliable binary `"state"` DataChannel,
   * skipping sends when `bufferedAmount > 4096` bytes to avoid congestion buildup.
   */
  sendClientState(
    state: Omit<ClientStatePacket, 'msgType' | 'seq' | 'hostTimeMs'>
  ): void {
    if (this.phase !== 'PLAYING') return;
    if (!this.stateDc || this.stateDc.readyState !== 'open') return;
    if (this.stateDc.bufferedAmount > STATE_BACKPRESSURE_LIMIT_BYTES) return;

    const now = performance.now();
    if (now - this.lastStateSendMs < CLIENT_STATE_INTERVAL_MS) return;
    this.lastStateSendMs = now;

    this.clientStateSeq = (this.clientStateSeq + 1) & 0xffff;
    const buf = encodeClientState(
      {
        flags: state.flags,
        seq: this.clientStateSeq,
        hostTimeMs: Math.max(0, Math.round(this.clockSync.nowHostMs())),
        x: state.x,
        z: state.z,
        vx: state.vx,
        speed: state.speed,
      },
      this.stateBuf
    );

    try {
      this.stateDc.send(buf);
    } catch {
      // ignore transient error
    }
  }

  disconnect(): void {
    this.stopSignalingHeartbeat();
    this.clockSync.reset();
    this.pendingIceCandidates = [];
    this.remoteDescSet = false;

    if (this.reliableDc) {
      try {
        this.reliableDc.close();
      } catch {
        // ignore
      }
      this.reliableDc = null;
    }
    if (this.stateDc) {
      try {
        this.stateDc.close();
      } catch {
        // ignore
      }
      this.stateDc = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    this.teardownRemoteAudio();

    this.roomId = null;
    this.peerId = null;
    this.phase = 'LOBBY';
    this.players = [];
    this.audioSourceLabel = '';
    this.autoplayBlocked = false;
    this.audioUnlocked = false;
    this.latestHostAudioMeter = null;
    this.setConnectionStatus('disconnected');
  }

  private async handleSignalingMessage(msg: SignalingServerMsg): Promise<void> {
    switch (msg.type) {
      case 'joined': {
        this.roomId = msg.roomId;
        this.peerId = msg.peerId;
        this.callbacks.onJoined?.(msg.roomId, msg.peerId);
        break;
      }

      case 'offer': {
        await this.handleOffer(msg.sdp);
        break;
      }

      case 'ice-candidate': {
        if (this.pc && this.remoteDescSet) {
          try {
            await this.pc.addIceCandidate(msg.candidate);
          } catch {
            // ignore
          }
        } else {
          this.pendingIceCandidates.push(msg.candidate);
        }
        break;
      }

      case 'room-closed': {
        const reason = msg.reason;
        this.disconnect();
        this.callbacks.onRoomClosed?.(reason);
        break;
      }

      case 'kicked': {
        const reason = msg.reason || 'You were removed from the lobby by the host.';
        this.disconnect();
        this.callbacks.onKicked?.(reason);
        break;
      }

      case 'error': {
        const readable =
          msg.code === 'ROOM_FULL'
            ? 'This private room is full (max 8 players).'
            : msg.code === 'ROOM_NOT_FOUND'
              ? 'Room not found. Ask the Host for a fresh invite link.'
              : 'Invalid signaling message.';
        this.callbacks.onError?.(readable, msg.code);
        break;
      }

      case 'pong':
      default:
        break;
    }
  }

  private ensurePeerConnection(): RTCPeerConnection {
    if (this.pc) return this.pc;

    const pc = new RTCPeerConnection(this.iceConfig);
    this.pc = pc;

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignaling({
          type: 'ice-candidate',
          to: 'host',
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      if (state === 'failed' || state === 'closed') {
        this.callbacks.onError?.(
          'Lost WebRTC connection to the Host. Please rejoin the room.'
        );
      }
    };

    pc.ontrack = (event) => {
      if (event.track.kind !== 'audio') return;
      const stream =
        event.streams[0] && event.streams[0].getAudioTracks().length > 0
          ? event.streams[0]
          : new MediaStream([event.track]);
      void this.attachRemoteAudioStream(stream);
    };

    pc.ondatachannel = (event) => {
      const ch = event.channel;
      if (ch.label === 'reliable') {
        this.reliableDc = ch;
        ch.onmessage = (msgEvt) => {
          if (typeof msgEvt.data !== 'string') return;
          let msg: ReliableMsg;
          try {
            msg = JSON.parse(msgEvt.data) as ReliableMsg;
          } catch {
            return;
          }
          this.handleReliableMessage(msg);
        };
        let sentHello = false;
        const onReliableOpen = () => {
          if (sentHello) return;
          sentHello = true;
          this.sendReliable({
            type: 'HELLO',
            name: this.displayName,
            animal: this.preferredAnimal,
          });
          this.clockSync.start((clientSendMs) => {
            this.sendReliable({ type: 'CLOCK_PING', clientSendMs });
          });
        };
        ch.onopen = onReliableOpen;
        if (ch.readyState === 'open') {
          onReliableOpen();
        }
      } else if (ch.label === 'state') {
        ch.binaryType = 'arraybuffer';
        this.stateDc = ch;
        ch.onmessage = (msgEvt) => {
          if (!(msgEvt.data instanceof ArrayBuffer)) return;
          try {
            const pkt = decodeStatePacket(msgEvt.data);
            if (pkt.msgType === MSG_TYPE_WORLD_SNAPSHOT) {
              this.callbacks.onWorldSnapshot?.(pkt);
            } else if (pkt.msgType === MSG_TYPE_AUDIO_METER) {
              this.latestHostAudioMeter = {
                meter: pkt,
                receivedAtMs: performance.now(),
              };
              this.callbacks.onAudioMeter?.(pkt);
            }
          } catch {
            // Drop malformed binary packet
          }
        };
      }
    };

    return pc;
  }

  private async handleOffer(sdp: RTCSessionDescriptionInit): Promise<void> {
    const pc = this.ensurePeerConnection();
    try {
      await pc.setRemoteDescription(sdp);
      this.remoteDescSet = true;
      await this.flushPendingIce();

      const answer = await pc.createAnswer();
      // Patch Guest local answer SDP with stereo=1 / 160 kbps Opus settings (Section 4.3)
      const patchedAnswer: RTCSessionDescriptionInit = {
        ...answer,
        sdp: answer.sdp
          ? optimizeOpusSdp(answer.sdp, this.opusBitrate)
          : answer.sdp,
      };
      await pc.setLocalDescription(patchedAnswer);

      this.sendSignaling({
        type: 'answer',
        to: 'host',
        sdp: patchedAnswer,
      });
    } catch {
      this.callbacks.onError?.('WebRTC handshake with Host failed.');
    }
  }

  private async flushPendingIce(): Promise<void> {
    if (!this.pc) return;
    while (this.pendingIceCandidates.length > 0) {
      const candidate = this.pendingIceCandidates.shift();
      if (!candidate) break;
      try {
        await this.pc.addIceCandidate(candidate);
      } catch {
        // ignore
      }
    }
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioCtx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.audioCtx = new AudioCtx({ sampleRate: 48000 });
      this.analysisBus = this.audioCtx.createGain();
      this.analysisBus.gain.value = 1.0;
      // CRITICAL (Section 4.4): NEVER connect analysisBus / analyser to audioCtx.destination on Guest
      this.bandAnalyser.connect(this.audioCtx, this.analysisBus);
    }
    return this.audioCtx;
  }

  /**
   * Required Guest audio wiring (Section 4.4):
   * 1. Bind `remoteStream` to an `HTMLAudioElement` (`autoplay = true`) to drive playback
   *    and keep Chromium's WebRTC audio pull active.
   * 2. Call `audioEl.play()`; detect autoplay rejection and surface unlock prompt.
   * 3. Tap `remoteStream` in parallel with `audioCtx.createMediaStreamSource(remoteStream) -> analyser`
   *    WITHOUT connecting to `audioCtx.destination`.
   */
  private async attachRemoteAudioStream(stream: MediaStream): Promise<void> {
    this.remoteStream = stream;

    if (!this.audioEl) {
      const el = document.createElement('audio');
      el.autoplay = true;
      el.style.display = 'none';
      (el as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
      document.body?.appendChild(el);
      this.audioEl = el;
    }
    this.audioEl.srcObject = stream;

    const ctx = this.ensureAudioContext();
    if (this.remoteSourceNode) {
      try {
        this.remoteSourceNode.disconnect();
      } catch {
        // ignore
      }
    }
    this.remoteSourceNode = ctx.createMediaStreamSource(stream);
    if (this.analysisBus) {
      this.remoteSourceNode.connect(this.analysisBus);
    }

    this.callbacks.onRemoteAudioStream?.(stream);

    try {
      await this.audioEl.play();
      if (ctx.state === 'suspended') {
        // Race resume() with a short timeout because browsers may keep resume() pending
        // indefinitely if called outside a user gesture.
        await Promise.race([
          ctx.resume().catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 250)),
        ]);
      }
      const blocked = ctx.state === 'suspended' || this.audioEl.paused;
      this.autoplayBlocked = blocked;
      this.audioUnlocked = !blocked;
      this.callbacks.onAutoplayBlocked?.(blocked);
    } catch {
      this.autoplayBlocked = true;
      this.audioUnlocked = false;
      this.callbacks.onAutoplayBlocked?.(true);
    }
  }

  private teardownRemoteAudio(): void {
    if (this.remoteSourceNode) {
      try {
        this.remoteSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.remoteSourceNode = null;
    }
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.srcObject = null;
      this.audioEl.remove();
      this.audioEl = null;
    }
    this.remoteStream = null;
    this.bandAnalyser.reset();
  }

  private handleReliableMessage(msg: ReliableMsg): void {
    switch (msg.type) {
      case 'CLOCK_PONG': {
        this.clockSync.recordPong(msg.clientSendMs, msg.hostRecvMs);
        break;
      }

      case 'ROOM_STATE': {
        this.phase = msg.phase;
        this.players = msg.players;
        this.audioSourceLabel = msg.audioSourceLabel;
        const maxPlayers =
          typeof msg.maxPlayers === 'number' && Number.isFinite(msg.maxPlayers)
            ? Math.max(1, Math.min(MAX_PLAYERS, Math.floor(msg.maxPlayers)))
            : MAX_PLAYERS;
        if (this.roomId && this.peerId) {
          this.callbacks.onRoomState?.({
            roomId: this.roomId,
            peerId: this.peerId,
            phase: msg.phase,
            players: msg.players,
            audioSourceLabel: msg.audioSourceLabel,
            maxPlayers,
          });
        }
        break;
      }

      case 'COUNTDOWN_START': {
        this.phase =
          typeof msg.spawnS === 'number' && Number.isFinite(msg.spawnS)
            ? 'PLAYING'
            : 'COUNTDOWN';
        this.callbacks.onCountdownStart?.({
          startHostTime: msg.startHostTime,
          seed: msg.seed,
          baseSpeed: msg.baseSpeed,
          spawnS: msg.spawnS,
        });
        break;
      }

      case 'GAME_PAUSE': {
        this.phase = 'PAUSED';
        this.callbacks.onGamePause?.(msg.reason);
        break;
      }

      case 'GAME_RESUME': {
        this.phase = 'PLAYING';
        this.callbacks.onGameResume?.(msg.resumeHostTime);
        break;
      }

      case 'KICKED': {
        const reason = msg.reason || 'You were removed from the lobby by the host.';
        this.disconnect();
        this.callbacks.onKicked?.(reason);
        break;
      }

      case 'ROAD_SEGMENT': {
        this.callbacks.onRoadSegment?.(msg.segment);
        break;
      }

      case 'ROAD_BACKFILL': {
        this.callbacks.onRoadBackfill?.(msg.segments);
        break;
      }

      case 'ORB_SPAWN_BATCH': {
        this.callbacks.onOrbSpawnBatch?.(msg.orbs);
        break;
      }

      case 'ORB_COLLECTED': {
        this.callbacks.onOrbCollected?.(msg.orbId, msg.collectorId);
        break;
      }

      case 'HOLD_RIBBON_SPAWN': {
        this.callbacks.onHoldRibbonSpawn?.(msg.ribbon);
        break;
      }

      case 'HOLD_RIBBON_EXTEND': {
        this.callbacks.onHoldRibbonExtend?.(msg.update);
        break;
      }

      default:
        break;
    }
  }

  private sendReliable(msg: ReliableMsg): void {
    if (this.reliableDc && this.reliableDc.readyState === 'open') {
      try {
        this.reliableDc.send(JSON.stringify(msg));
      } catch {
        // ignore
      }
    }
  }

  private sendSignaling(msg: SignalingClientMsg): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private startSignalingHeartbeat(): void {
    this.stopSignalingHeartbeat();
    this.wsPingTimer = setInterval(() => {
      this.sendSignaling({ type: 'ping' });
    }, SIGNALING_PING_INTERVAL_MS);
  }

  private stopSignalingHeartbeat(): void {
    if (this.wsPingTimer) {
      clearInterval(this.wsPingTimer);
      this.wsPingTimer = null;
    }
  }

  private setConnectionStatus(
    status: 'disconnected' | 'connecting' | 'connected'
  ): void {
    if (this.connectionStatus !== status) {
      this.connectionStatus = status;
      this.callbacks.onConnectionChange?.(status);
    }
  }
}
