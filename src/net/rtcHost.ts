import {
  AUDIO_METER_BYTES,
  BinaryComboKind,
  WorldSnapshotPacket,
  WorldSnapshotPlayer,
  decodeClientState,
  decodeComboFlags,
  encodeAudioMeter,
  encodeWorldSnapshot,
  isSeqNewer,
} from './binaryState';
import type { MultiplayerComboTarget } from '../world/IceGenerator';
import { buildIceConfiguration } from './iceConfig';
import { optimizeOpusSdp } from './opusSdp';
import {
  AnimalId,
  GamePhase,
  MAX_PLAYERS,
  PLAYER_SLOT_COLORS,
  PlayerInfo,
  ReliableMsg,
  RoadSegmentPayload,
  SharedHoldRibbonExtend,
  SharedHoldRibbonSpawn,
  SharedOrbSpawn,
  SignalingClientMsg,
  SignalingErrorCode,
  SignalingServerMsg,
  VALID_ANIMALS,
  generateWinterName,
  isValidAnimalId,
  sanitizeDisplayName,
} from './protocol';
import { resolveWebSocketUrl } from './RoomClient';

const STATE_BACKPRESSURE_LIMIT_BYTES = 4096;
const SNAPSHOT_INTERVAL_MS = 50; // 20 Hz
const ICE_DISCONNECT_GRACE_MS = 3000;
const SIGNALING_PING_INTERVAL_MS = 20_000;
export const LATE_JOIN_BEHIND_LEADER_M = 400;

/**
 * Computes the spawn river distance `s` for a player joining an in-progress room:
 * 400 m behind the current pack leader (clamped to >= 0 when leader is < 400 m).
 */
export function computeLateJoinSpawnS(leaderS: number): number {
  if (!Number.isFinite(leaderS)) return 0;
  return Math.max(0, leaderS - LATE_JOIN_BEHIND_LEADER_M);
}

interface GuestPeerConnection {
  peerId: string;
  slot: number;
  pc: RTCPeerConnection;
  audioSender: RTCRtpSender | null;
  reliableDc: RTCDataChannel;
  stateDc: RTCDataChannel;
  info: PlayerInfo;
  lastClientSeq: number | null;
  lastState: WorldSnapshotPlayer | null;
  pendingIceCandidates: RTCIceCandidateInit[];
  remoteDescSet: boolean;
  iceDisconnectTimer: ReturnType<typeof setTimeout> | null;
}

export interface RtcHostCallbacks {
  onRoomCreated?: (roomId: string) => void;
  onRoomState?: (state: {
    roomId: string;
    phase: GamePhase;
    players: PlayerInfo[];
    audioSourceLabel: string;
    maxPlayers: number;
  }) => void;
  onWorldSnapshot?: (snapshot: WorldSnapshotPacket) => void;
  onOrbCollected?: (orbId: number, collectorId: string) => void;
  onError?: (message: string, code?: SignalingErrorCode) => void;
  onConnectionChange?: (
    status: 'disconnected' | 'connecting' | 'connected'
  ) => void;
}

export interface RtcHostOptions {
  wsUrl?: string;
  opusBitrate?: number;
  iceConfig?: RTCConfiguration;
  now?: () => number;
}

/**
 * Host-centered star-topology WebRTC manager (1 Host + up to 7 Guests = 8 players max).
 *
 * - Streams live stereo Opus audio (48 kHz, 160 kbps) Host -> Guests via `MediaStreamTrack`.
 * - Supports seamless mid-session source swaps via `sender.replaceTrack(newTrack)`.
 * - Synchronizes lobby/control/road geometry over `"reliable"` (`ordered: true`, JSON).
 * - Aggregates 20 Hz binary `CLIENT_STATE` and broadcasts `WORLD_SNAPSHOT` over `"state"`
 *   (`ordered: false`, `maxRetransmits: 0`, `ArrayBuffer`).
 */
export class RtcHost {
  private readonly wsUrl: string;
  private readonly opusBitrate: number;
  private readonly iceConfig: RTCConfiguration;
  private readonly now: () => number;
  private readonly callbacks: RtcHostCallbacks;

  private ws: WebSocket | null = null;
  private wsPingTimer: ReturnType<typeof setInterval> | null = null;
  private snapshotTimer: ReturnType<typeof setInterval> | null = null;
  private countdownTimer: ReturnType<typeof setTimeout> | null = null;

  private roomId: string | null = null;
  private phase: GamePhase = 'LOBBY';
  private maxPlayers = MAX_PLAYERS;
  private audioSourceLabel = 'No Audio Selected';
  private currentAudioTrack: MediaStreamTrack | null = null;

  private hostInfo: PlayerInfo;
  private hostState: WorldSnapshotPlayer = {
    slot: 0,
    flags: 0,
    combo: 0,
    x: 0,
    z: 0,
    vx: 0,
    speed: 0,
    score: 0,
  };

  private readonly peers = new Map<string, GuestPeerConnection>();
  private readonly backfillSegments: RoadSegmentPayload[] = [];
  private readonly audioMeterBuf = new ArrayBuffer(AUDIO_METER_BYTES);
  private lastAudioMeterSendMs = 0;
  private snapshotSeq = 0;
  private currentSeed = 0;
  private currentBaseSpeed = 16;
  private connectionStatus: 'disconnected' | 'connecting' | 'connected' =
    'disconnected';

  constructor(callbacks: RtcHostCallbacks, options: RtcHostOptions = {}) {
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
    this.now =
      options.now ??
      (() =>
        typeof performance !== 'undefined' ? performance.now() : Date.now());

    this.hostInfo = {
      peerId: 'host',
      slot: 0,
      name: 'Host',
      color: PLAYER_SLOT_COLORS[0],
      audioReady: false,
      rttMs: 0,
      animal: VALID_ANIMALS[0],
    };
  }

  nowHostMs(): number {
    return this.now();
  }

  getRoomId(): string | null {
    return this.roomId;
  }

  getPhase(): GamePhase {
    return this.phase;
  }

  getAudioSourceLabel(): string {
    return this.audioSourceLabel;
  }

  getPlayers(): PlayerInfo[] {
    const list: PlayerInfo[] = [{ ...this.hostInfo }];
    const sortedGuests = Array.from(this.peers.values()).sort(
      (a, b) => a.slot - b.slot
    );
    for (const peer of sortedGuests) {
      list.push({ ...peer.info });
    }
    return list;
  }

  getPeerCount(): number {
    return this.peers.size;
  }

  getMaxPlayers(): number {
    return this.maxPlayers;
  }

  /**
   * Returns true only when the Host and every connected Guest are ready to start.
   */
  areAllPlayersReady(): boolean {
    if (!this.hostInfo.audioReady) return false;
    for (const peer of this.peers.values()) {
      if (!peer.info.audioReady) return false;
    }
    return true;
  }

  /**
   * Removes a connected Guest from the lobby (Host only, LOBBY phase only).
   */
  kickPeer(peerId: string): boolean {
    if (this.phase !== 'LOBBY') return false;
    if (!peerId || peerId === 'host') return false;
    const peer = this.peers.get(peerId);
    if (!peer) return false;

    const reason = 'You were removed from the lobby by the host.';
    this.sendReliableTo(peer, { type: 'KICKED', reason });
    this.sendSignaling({ type: 'kick-peer', peerId });
    this.cleanupPeer(peerId, true);
    return true;
  }

  setMaxPlayers(nextMax: number): void {
    if (this.phase !== 'LOBBY') return;
    if (!Number.isFinite(nextMax)) return;
    const minAllowed = Math.max(1, this.peers.size + 1);
    const clamped = Math.max(minAllowed, Math.min(MAX_PLAYERS, Math.floor(nextMax)));
    if (clamped === this.maxPlayers) return;
    this.maxPlayers = clamped;
    this.sendSignaling({ type: 'set-max-players', maxPlayers: clamped });
    this.broadcastRoomState();
  }

  /**
   * Opens signaling WebSocket and creates a private invite-only room.
   * Accepts an optional pre-selected Host audio track so Guests receive
   * live stereo audio immediately on the initial WebRTC offer.
   */
  createRoom(
    hostName: string,
    animal?: AnimalId,
    initialAudio?: { track: MediaStreamTrack | null; label: string }
  ): void {
    this.disconnect();
    this.hostInfo.name = sanitizeDisplayName(hostName);
    if (animal && isValidAnimalId(animal)) {
      this.hostInfo.animal = animal;
    }
    if (initialAudio) {
      this.currentAudioTrack = initialAudio.track;
      this.audioSourceLabel = initialAudio.label;
      this.hostInfo.audioReady = Boolean(initialAudio.track);
    } else {
      this.hostInfo.audioReady = Boolean(this.currentAudioTrack);
    }
    this.phase = 'LOBBY';
    this.maxPlayers = MAX_PLAYERS;
    this.backfillSegments.length = 0;

    this.setConnectionStatus('connecting');
    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.setConnectionStatus('connected');
      this.sendSignaling({ type: 'create-room', maxPlayers: this.maxPlayers });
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
        'Unable to reach the signaling server. Please check your connection.'
      );
    });
  }

  setHostReady(audioReady: boolean): void {
    if (this.hostInfo.audioReady !== audioReady) {
      this.hostInfo.audioReady = audioReady;
      this.broadcastRoomState();
    }
  }

  setHostAnimal(animal: AnimalId): void {
    if (!isValidAnimalId(animal)) return;
    if (this.isAnimalTaken(animal, 'host')) {
      this.callbacks.onError?.('Another skater already picked that animal.');
      return;
    }
    this.hostInfo.animal = animal;
    this.broadcastRoomState();
  }

  /**
   * Seamlessly replaces the live audio track on every peer connection using
   * `RTCRtpSender.replaceTrack()` with zero SDP renegotiation or disconnect.
   */
  async replaceAudioTrack(
    newTrack: MediaStreamTrack | null,
    audioSourceLabel: string
  ): Promise<void> {
    this.currentAudioTrack = newTrack;
    this.audioSourceLabel = audioSourceLabel;
    this.hostInfo.audioReady = Boolean(newTrack);

    const replacements: Array<Promise<void>> = [];
    for (const peer of this.peers.values()) {
      if (peer.audioSender) {
        replacements.push(
          peer.audioSender.replaceTrack(newTrack).catch(() => {
            // Peer may be closing; ignore individual replaceTrack error
          })
        );
      }
    }
    await Promise.all(replacements);
    this.broadcastRoomState();
  }

  /**
   * Starts (or resets) a synchronized 3-second countdown across all connected peers,
   * bringing everyone back to the starting pack at s = 0 with cleared stale kinematics.
   */
  startCountdown(seed: number, baseSpeed = 16, countdownMs = 3000): number {
    this.stopSnapshotLoop();
    const startHostTime = this.nowHostMs() + countdownMs;
    this.phase = 'COUNTDOWN';
    this.currentSeed = seed >>> 0;
    this.currentBaseSpeed = baseSpeed;
    this.backfillSegments.length = 0;

    // Reset Host & Guest cached kinematics so stale pre-reset positions are never broadcast
    this.hostState = {
      slot: 0,
      flags: 0,
      combo: 0,
      x: 0,
      z: 0,
      vx: 0,
      speed: 0,
      score: 0,
    };
    for (const peer of this.peers.values()) {
      peer.lastState = null;
    }

    this.broadcastReliable({
      type: 'COUNTDOWN_START',
      startHostTime,
      seed: this.currentSeed,
      baseSpeed: this.currentBaseSpeed,
    });
    this.broadcastRoomState();

    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
    }
    this.countdownTimer = setTimeout(() => {
      this.countdownTimer = null;
      this.enterPlaying();
    }, countdownMs);

    return startHostTime;
  }

  enterPlaying(): void {
    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
    this.phase = 'PLAYING';
    this.broadcastRoomState();
    this.startSnapshotLoop();
  }

  pauseGame(reason: 'host-paused' | 'audio-ended'): void {
    if (this.phase !== 'PLAYING' && this.phase !== 'COUNTDOWN') return;
    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
    this.phase = 'PAUSED';
    this.stopSnapshotLoop();
    this.broadcastReliable({ type: 'GAME_PAUSE', reason });
    this.broadcastRoomState();
  }

  resumeGame(leadInMs = 200): number {
    const resumeHostTime = this.nowHostMs() + leadInMs;
    this.phase = 'PLAYING';
    this.broadcastReliable({ type: 'GAME_RESUME', resumeHostTime });
    this.broadcastRoomState();
    this.startSnapshotLoop();
    return resumeHostTime;
  }

  /**
   * Updates the Host's own authoritative skater kinematics (slot 0) included
   * in every 20 Hz `WORLD_SNAPSHOT`.
   */
  updateHostState(state: Omit<WorldSnapshotPlayer, 'slot'>): void {
    this.hostState = { slot: 0, ...state };
  }

  /**
   * Returns the live, un-interpolated (s, speed) of the frontmost skater in the room
   * (host or any connected guest), avoiding the 100 ms SkaterInterpolator render delay.
   */
  getPackLeadState(
    hostS = this.hostState.z,
    hostSpeed = this.hostState.speed
  ): { s: number; speed: number; isRemote: boolean } {
    let leadS = hostS;
    let leadSpeed = hostSpeed;
    let isRemote = false;
    for (const peer of this.peers.values()) {
      const st = peer.lastState;
      if (!st) continue;
      if (st.z > leadS) {
        leadS = st.z;
        leadSpeed = st.speed;
        isRemote = true;
      }
    }
    return { s: leadS, speed: leadSpeed, isRemote };
  }

  /**
   * Returns the #1 front runner as the sole multiplayer combo-disruption target
   * if (and only if) the first-place player currently has an active combo.
   * Non-first-place players in combo are never interrupted by the system.
   */
  getMultiplayerComboTargets(host: {
    s: number;
    d: number;
    speed: number;
    lateralVel: number;
    activeCombo: BinaryComboKind;
    safeBandIndex: number;
  }): MultiplayerComboTarget[] {
    let leader: {
      id: string;
      s: number;
      d: number;
      speed: number;
      lateralVel: number;
      activeCombo: BinaryComboKind;
      safeBandIndex: number;
    } = {
      id: 'host',
      s: host.s,
      d: host.d,
      speed: host.speed,
      lateralVel: host.lateralVel,
      activeCombo: host.activeCombo,
      safeBandIndex: host.safeBandIndex,
    };

    for (const peer of this.peers.values()) {
      const st = peer.lastState;
      if (!st) continue;
      if (st.z > leader.s) {
        const decoded = decodeComboFlags(st.flags);
        leader = {
          id: peer.peerId,
          s: st.z,
          d: st.x,
          speed: st.speed,
          lateralVel: st.vx,
          activeCombo: decoded.activeCombo,
          safeBandIndex: decoded.safeBandIndex,
        };
      }
    }

    if (leader.activeCombo === 'none') {
      return [];
    }

    return [
      {
        id: leader.id,
        activeCombo: leader.activeCombo,
        safeBandIndex: leader.safeBandIndex,
        s: leader.s,
        d: leader.d,
        speed: leader.speed,
        lateralVel: leader.lateralVel,
        isFrontRunner: true,
      },
    ];
  }

  /**
   * Broadcasts a newly generated lookahead `RoadSegmentPayload` to all Guests
   * and retains it in the rolling backfill cache for late/reconnecting peers.
   */
  broadcastRoadSegment(segment: RoadSegmentPayload): void {
    this.backfillSegments.push(segment);
    if (this.backfillSegments.length > 40) {
      this.backfillSegments.shift();
    }
    this.broadcastReliable({ type: 'ROAD_SEGMENT', segment });
  }

  broadcastOrbSpawnBatch(orbs: SharedOrbSpawn[]): void {
    if (orbs.length === 0) return;
    this.broadcastReliable({ type: 'ORB_SPAWN_BATCH', orbs });
  }

  broadcastOrbCollected(orbId: number, collectorId = 'host'): void {
    this.broadcastReliable({ type: 'ORB_COLLECTED', orbId, collectorId });
  }

  broadcastHoldRibbonSpawn(ribbon: SharedHoldRibbonSpawn): void {
    this.broadcastReliable({ type: 'HOLD_RIBBON_SPAWN', ribbon });
  }

  broadcastHoldRibbonExtend(update: SharedHoldRibbonExtend): void {
    this.broadcastReliable({ type: 'HOLD_RIBBON_EXTEND', update });
  }

  /**
   * Broadcasts the Host's live audio meter (overall level + 7 frequency bands) at up to 20 Hz
   * over the unreliable `"state"` DataChannel so Guests always see accurate audio level bars.
   */
  broadcastAudioMeter(level: number, bands: readonly number[], flags = 0): void {
    if (this.peers.size === 0) return;
    const now = this.now();
    if (now - this.lastAudioMeterSendMs < 50) return;
    this.lastAudioMeterSendMs = now;

    const encoded = encodeAudioMeter(
      { level, bands: bands as number[], flags },
      this.audioMeterBuf
    );
    for (const peer of this.peers.values()) {
      const dc = peer.stateDc;
      if (dc.readyState !== 'open') continue;
      if (dc.bufferedAmount > STATE_BACKPRESSURE_LIMIT_BYTES) continue;
      try {
        dc.send(encoded);
      } catch {
        // ignore transient send error
      }
    }
  }

  disconnect(): void {
    this.stopSignalingHeartbeat();
    this.stopSnapshotLoop();
    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }

    for (const peerId of Array.from(this.peers.keys())) {
      this.cleanupPeer(peerId, false);
    }

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }

    this.roomId = null;
    this.phase = 'LOBBY';
    this.maxPlayers = MAX_PLAYERS;
    this.backfillSegments.length = 0;
    this.setConnectionStatus('disconnected');
  }

  private async handleSignalingMessage(msg: SignalingServerMsg): Promise<void> {
    switch (msg.type) {
      case 'room-created': {
        this.roomId = msg.roomId;
        this.callbacks.onRoomCreated?.(msg.roomId);
        this.emitLocalRoomState();
        break;
      }

      case 'peer-joined': {
        await this.setupGuestPeer(msg.peerId);
        break;
      }

      case 'peer-left': {
        this.cleanupPeer(msg.peerId, true);
        break;
      }

      case 'answer': {
        const peer = this.peers.get(msg.from);
        if (!peer) return;
        try {
          // Patch remote answer SDP so Chromium sees stereo=1 on both sides
          const patchedSdp: RTCSessionDescriptionInit = {
            ...msg.sdp,
            sdp: msg.sdp.sdp
              ? optimizeOpusSdp(msg.sdp.sdp, this.opusBitrate)
              : msg.sdp.sdp,
          };
          await peer.pc.setRemoteDescription(patchedSdp);
          peer.remoteDescSet = true;
          await this.flushPendingIce(peer);
        } catch {
          this.cleanupPeer(msg.from, true);
        }
        break;
      }

      case 'ice-candidate': {
        const peer = this.peers.get(msg.from);
        if (!peer) return;
        if (peer.remoteDescSet) {
          try {
            await peer.pc.addIceCandidate(msg.candidate);
          } catch {
            // ignore transient candidate errors
          }
        } else {
          peer.pendingIceCandidates.push(msg.candidate);
        }
        break;
      }

      case 'error': {
        const readable =
          msg.code === 'ROOM_FULL'
            ? 'Room is full (maximum 8 players).'
            : msg.code === 'ROOM_NOT_FOUND'
              ? 'Private room not found.'
              : 'Signaling error occurred.';
        this.callbacks.onError?.(readable, msg.code);
        break;
      }

      case 'pong':
      default:
        break;
    }
  }

  private allocateSlot(): number | null {
    if (this.peers.size + 1 >= this.maxPlayers) {
      return null;
    }
    const used = new Set<number>([0]);
    for (const peer of this.peers.values()) {
      used.add(peer.slot);
    }
    for (let slot = 1; slot < MAX_PLAYERS; slot++) {
      if (!used.has(slot)) return slot;
    }
    return null;
  }

  private isAnimalTaken(animal: AnimalId, excludePeerId?: string): boolean {
    if (excludePeerId !== 'host' && this.hostInfo.animal === animal) {
      return true;
    }
    for (const peer of this.peers.values()) {
      if (peer.peerId !== excludePeerId && peer.info.animal === animal) {
        return true;
      }
    }
    return false;
  }

  private pickFreeAnimal(preferred?: AnimalId, excludePeerId?: string): AnimalId {
    if (
      preferred &&
      isValidAnimalId(preferred) &&
      !this.isAnimalTaken(preferred, excludePeerId)
    ) {
      return preferred;
    }
    for (const candidate of VALID_ANIMALS) {
      if (!this.isAnimalTaken(candidate, excludePeerId)) {
        return candidate;
      }
    }
    return VALID_ANIMALS[0];
  }

  private pickUniqueName(rawName: string, excludePeerId: string): string {
    const base = sanitizeDisplayName(rawName);
    const taken = new Set<string>();
    if (excludePeerId !== 'host') {
      taken.add(this.hostInfo.name.toLowerCase());
    }
    for (const p of this.peers.values()) {
      if (p.peerId !== excludePeerId) {
        taken.add(p.info.name.toLowerCase());
      }
    }
    if (!taken.has(base.toLowerCase())) return base;
    for (let n = 2; n < 100; n++) {
      const candidate = `${base.slice(0, 20)}(${n})`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${base.slice(0, 18)}(${Math.floor(Math.random() * 99)})`;
  }

  private async setupGuestPeer(peerId: string): Promise<void> {
    if (this.peers.has(peerId)) {
      this.cleanupPeer(peerId, false);
    }

    const slot = this.allocateSlot();
    if (slot === null) {
      return;
    }

    const pc = new RTCPeerConnection(this.iceConfig);

    // Attach live audio track (or sendonly audio transceiver so replaceTrack works with zero renegotiation)
    let audioSender: RTCRtpSender | null = null;
    if (this.currentAudioTrack) {
      const audioOnlyStream = new MediaStream([this.currentAudioTrack]);
      audioSender = pc.addTrack(this.currentAudioTrack, audioOnlyStream);
    } else {
      const transceiver = pc.addTransceiver('audio', { direction: 'sendonly' });
      audioSender = transceiver.sender;
    }

    // Create dual DataChannels BEFORE calling createOffer() (Section 6)
    const reliableDc = pc.createDataChannel('reliable', { ordered: true });
    const stateDc = pc.createDataChannel('state', {
      ordered: false,
      maxRetransmits: 0,
    });
    stateDc.binaryType = 'arraybuffer';

    const info: PlayerInfo = {
      peerId,
      slot,
      name: this.pickUniqueName(generateWinterName(), peerId),
      color: PLAYER_SLOT_COLORS[slot % PLAYER_SLOT_COLORS.length],
      audioReady: false,
      rttMs: 0,
      animal: this.pickFreeAnimal(undefined, peerId),
    };

    const peer: GuestPeerConnection = {
      peerId,
      slot,
      pc,
      audioSender,
      reliableDc,
      stateDc,
      info,
      lastClientSeq: null,
      lastState: null,
      pendingIceCandidates: [],
      remoteDescSet: false,
      iceDisconnectTimer: null,
    };

    this.peers.set(peerId, peer);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignaling({
          type: 'ice-candidate',
          to: peerId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      if (state === 'connected' || state === 'completed') {
        if (peer.iceDisconnectTimer) {
          clearTimeout(peer.iceDisconnectTimer);
          peer.iceDisconnectTimer = null;
        }
      } else if (state === 'disconnected') {
        // Section 7: wait 3 seconds then trigger pc.restartIce() from Host
        if (!peer.iceDisconnectTimer) {
          peer.iceDisconnectTimer = setTimeout(() => {
            peer.iceDisconnectTimer = null;
            if (
              this.peers.get(peerId) === peer &&
              pc.iceConnectionState === 'disconnected'
            ) {
              void this.triggerIceRestart(peer);
            }
          }, ICE_DISCONNECT_GRACE_MS);
        }
      } else if (state === 'failed' || state === 'closed') {
        this.cleanupPeer(peerId, true);
      }
    };

    let reliableOpened = false;
    const onReliableOpen = () => {
      if (reliableOpened) return;
      reliableOpened = true;
      this.sendReliableTo(peer, {
        type: 'ROOM_STATE',
        phase: this.phase,
        players: this.getPlayers(),
        audioSourceLabel: this.audioSourceLabel,
        maxPlayers: this.maxPlayers,
      });

      // Backfill late/reconnecting clients (they stay in the lobby to pick a skater
      // before explicitly clicking JOIN RACE -> JOIN_IN_PROGRESS)
      if (this.backfillSegments.length > 0) {
        this.sendReliableTo(peer, {
          type: 'ROAD_BACKFILL',
          segments: [...this.backfillSegments],
        });
      }
    };
    reliableDc.onopen = onReliableOpen;
    if (reliableDc.readyState === 'open') {
      onReliableOpen();
    }

    reliableDc.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let msg: ReliableMsg;
      try {
        msg = JSON.parse(event.data) as ReliableMsg;
      } catch {
        return;
      }
      this.handleReliableMessage(peer, msg);
    };

    stateDc.onmessage = (event) => {
      if (!(event.data instanceof ArrayBuffer)) return;
      try {
        const pkt = decodeClientState(event.data);
        if (
          peer.lastClientSeq !== null &&
          !isSeqNewer(pkt.seq, peer.lastClientSeq)
        ) {
          return; // Drop stale out-of-order packet
        }
        peer.lastClientSeq = pkt.seq;
        const prev = peer.lastState;
        peer.lastState = {
          slot: peer.slot,
          flags: pkt.flags,
          combo: prev?.combo ?? 0,
          x: pkt.x,
          z: pkt.z,
          vx: pkt.vx,
          speed: pkt.speed,
          score: prev?.score ?? 0,
        };
      } catch {
        // Drop malformed binary packet
      }
    };

    try {
      const offer = await pc.createOffer();
      const patchedOffer: RTCSessionDescriptionInit = {
        ...offer,
        sdp: offer.sdp
          ? optimizeOpusSdp(offer.sdp, this.opusBitrate)
          : offer.sdp,
      };
      await pc.setLocalDescription(patchedOffer);
      this.sendSignaling({
        type: 'offer',
        to: peerId,
        sdp: patchedOffer,
      });
      this.broadcastRoomState();
    } catch {
      this.cleanupPeer(peerId, true);
    }
  }

  private async triggerIceRestart(peer: GuestPeerConnection): Promise<void> {
    try {
      if (typeof peer.pc.restartIce === 'function') {
        peer.pc.restartIce();
      }
      const offer = await peer.pc.createOffer({ iceRestart: true });
      const patchedOffer: RTCSessionDescriptionInit = {
        ...offer,
        sdp: offer.sdp
          ? optimizeOpusSdp(offer.sdp, this.opusBitrate)
          : offer.sdp,
      };
      await peer.pc.setLocalDescription(patchedOffer);
      this.sendSignaling({
        type: 'offer',
        to: peer.peerId,
        sdp: patchedOffer,
      });
    } catch {
      this.cleanupPeer(peer.peerId, true);
    }
  }

  private async flushPendingIce(peer: GuestPeerConnection): Promise<void> {
    while (peer.pendingIceCandidates.length > 0) {
      const candidate = peer.pendingIceCandidates.shift();
      if (!candidate) break;
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch {
        // ignore
      }
    }
  }

  private handleReliableMessage(
    peer: GuestPeerConnection,
    msg: ReliableMsg
  ): void {
    switch (msg.type) {
      case 'HELLO': {
        peer.info.name = this.pickUniqueName(msg.name, peer.peerId);
        if (msg.animal) {
          peer.info.animal = this.pickFreeAnimal(msg.animal, peer.peerId);
        }
        this.broadcastRoomState();
        if (this.backfillSegments.length > 0) {
          this.sendReliableTo(peer, {
            type: 'ROAD_BACKFILL',
            segments: [...this.backfillSegments],
          });
        }
        break;
      }

      case 'JOIN_IN_PROGRESS': {
        if (this.phase !== 'PLAYING' && this.phase !== 'PAUSED') {
          return;
        }
        peer.info.audioReady = true;
        this.broadcastRoomState();
        const spawnS = computeLateJoinSpawnS(this.getPackLeadState().s);
        this.sendReliableTo(peer, {
          type: 'COUNTDOWN_START',
          startHostTime: this.nowHostMs(),
          seed: this.currentSeed,
          baseSpeed: this.currentBaseSpeed,
          spawnS,
        });
        if (this.phase === 'PAUSED') {
          this.sendReliableTo(peer, {
            type: 'GAME_PAUSE',
            reason: 'host-paused',
          });
        }
        break;
      }

      case 'CLOCK_PING': {
        if (typeof msg.clientSendMs !== 'number' || !Number.isFinite(msg.clientSendMs)) {
          return;
        }
        this.sendReliableTo(peer, {
          type: 'CLOCK_PONG',
          clientSendMs: msg.clientSendMs,
          hostRecvMs: this.nowHostMs(),
        });
        break;
      }

      case 'SET_READY': {
        const nextReady = Boolean(msg.audioReady);
        if (peer.info.audioReady !== nextReady) {
          peer.info.audioReady = nextReady;
          this.broadcastRoomState();
        }
        break;
      }

      case 'SET_ANIMAL': {
        if (
          isValidAnimalId(msg.animal) &&
          !this.isAnimalTaken(msg.animal, peer.peerId)
        ) {
          peer.info.animal = msg.animal;
          this.broadcastRoomState();
        }
        break;
      }

      case 'ORB_COLLECT': {
        if (typeof msg.orbId !== 'number' || !Number.isFinite(msg.orbId)) return;
        const orbId = Math.floor(msg.orbId);
        this.callbacks.onOrbCollected?.(orbId, peer.peerId);
        for (const other of this.peers.values()) {
          if (other.peerId !== peer.peerId) {
            this.sendReliableTo(other, {
              type: 'ORB_COLLECTED',
              orbId,
              collectorId: peer.peerId,
            });
          }
        }
        break;
      }

      default:
        break;
    }
  }

  private startSnapshotLoop(): void {
    if (this.snapshotTimer) return;
    this.snapshotTimer = setInterval(() => {
      this.broadcastWorldSnapshot();
    }, SNAPSHOT_INTERVAL_MS);
  }

  private stopSnapshotLoop(): void {
    if (this.snapshotTimer) {
      clearInterval(this.snapshotTimer);
      this.snapshotTimer = null;
    }
  }

  private broadcastWorldSnapshot(): void {
    if (this.phase !== 'PLAYING') return;

    const players: WorldSnapshotPlayer[] = [this.hostState];
    for (const peer of this.peers.values()) {
      if (peer.lastState) {
        players.push(peer.lastState);
      }
    }

    const seq = (this.snapshotSeq = (this.snapshotSeq + 1) & 0xffff);
    const hostTimeMs = Math.max(0, Math.round(this.nowHostMs()));
    const packet: WorldSnapshotPacket = {
      msgType: 0x02,
      seq,
      hostTimeMs,
      players,
    };

    const encoded = encodeWorldSnapshot(packet);

    for (const peer of this.peers.values()) {
      const dc = peer.stateDc;
      if (dc.readyState !== 'open') continue;
      // Section 7: DataChannel backpressure check
      if (dc.bufferedAmount > STATE_BACKPRESSURE_LIMIT_BYTES) continue;
      try {
        dc.send(encoded);
      } catch {
        // ignore transient send error
      }
    }

    this.callbacks.onWorldSnapshot?.(packet);
  }

  private broadcastRoomState(): void {
    const msg: ReliableMsg = {
      type: 'ROOM_STATE',
      phase: this.phase,
      players: this.getPlayers(),
      audioSourceLabel: this.audioSourceLabel,
      maxPlayers: this.maxPlayers,
    };
    this.broadcastReliable(msg);
    this.emitLocalRoomState();
  }

  private emitLocalRoomState(): void {
    if (!this.roomId) return;
    this.callbacks.onRoomState?.({
      roomId: this.roomId,
      phase: this.phase,
      players: this.getPlayers(),
      audioSourceLabel: this.audioSourceLabel,
      maxPlayers: this.maxPlayers,
    });
  }

  private broadcastReliable(msg: ReliableMsg): void {
    const payload = JSON.stringify(msg);
    for (const peer of this.peers.values()) {
      if (peer.reliableDc.readyState === 'open') {
        try {
          peer.reliableDc.send(payload);
        } catch {
          // ignore
        }
      }
    }
  }

  private sendReliableTo(peer: GuestPeerConnection, msg: ReliableMsg): void {
    if (peer.reliableDc.readyState === 'open') {
      try {
        peer.reliableDc.send(JSON.stringify(msg));
      } catch {
        // ignore
      }
    }
  }

  private cleanupPeer(peerId: string, broadcastUpdate: boolean): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.peers.delete(peerId);

    if (peer.iceDisconnectTimer) {
      clearTimeout(peer.iceDisconnectTimer);
      peer.iceDisconnectTimer = null;
    }

    try {
      peer.reliableDc.close();
    } catch {
      // ignore
    }
    try {
      peer.stateDc.close();
    } catch {
      // ignore
    }
    try {
      peer.pc.close();
    } catch {
      // ignore
    }

    if (broadcastUpdate && this.roomId) {
      this.broadcastRoomState();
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
