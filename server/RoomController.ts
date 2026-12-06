import {
  AnimalId,
  ClientMessage,
  ComboKind,
  PlayerLobbyInfo,
  Posture,
  RoomPhase,
  ServerMessage,
  SharedOrbSpawn,
  SkaterNetState,
  VALID_ANIMALS,
  isValidAnimalId,
  sanitizeDisplayName,
  validateStreamUrl,
} from '../src/net/protocol';

export interface PeerHandle {
  id: string;
  send: (msg: ServerMessage) => void;
  onKicked?: () => void;
}

interface ConnectedPeer {
  handle: PeerHandle;
  info: PlayerLobbyInfo;
  joinedOrder: number;
  lastState: SkaterNetState | null;
}

export interface RoomControllerOptions {
  roomCode: string;
  riverSeed?: number;
  streamUrl?: string;
  maxPlayers?: number;
  countdownMs?: number;
  snapshotIntervalMs?: number;
  now?: () => number;
  onEmpty?: (roomCode: string) => void;
}

export const MAX_ROOM_PLAYERS = 8;

const PLAYER_COLORS = [
  '#38bdf8', // sky cyan
  '#f472b6', // rose pink
  '#4ade80', // aurora green
  '#fbbf24', // lantern gold
  '#a78bfa', // twilight violet
  '#fb7185', // coral blush
  '#2dd4bf', // glacier teal
  '#f97316', // ember orange
];

const VALID_POSTURES = new Set<Posture>(['upright', 'tuck', 'crossover']);
const VALID_COMBOS = new Set<ComboKind>(['none', 'same_color', 'ultimate']);

function generateRiverSeed(): number {
  return (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0;
}

/**
 * Pure TypeScript room state machine.
 * Framework-agnostic so both local Node `ws` and a future Cloudflare Durable Object
 * can share identical lobby, seed, ready-check, host-migration, and 20 Hz fanout logic.
 */
export class RoomController {
  readonly roomCode: string;
  readonly riverSeed: number;
  readonly streamUrl?: string;

  private phase: RoomPhase = 'LOBBY';
  private maxPlayers: number;
  private startAtServerMs: number | undefined;
  private readonly peers = new Map<string, ConnectedPeer>();
  private readonly activeOrbs = new Map<number, SharedOrbSpawn>();
  private readonly collectedOrbIds = new Set<number>();
  private joinCounter = 0;
  private colorCursor = 0;

  private readonly countdownMs: number;
  private readonly snapshotIntervalMs: number;
  private readonly now: () => number;
  private readonly onEmpty?: (roomCode: string) => void;

  private countdownTimer: ReturnType<typeof setTimeout> | null = null;
  private snapshotTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: RoomControllerOptions) {
    this.roomCode = options.roomCode;
    this.riverSeed =
      options.riverSeed !== undefined
        ? (options.riverSeed >>> 0) || 1
        : generateRiverSeed();

    if (options.streamUrl) {
      const checked = validateStreamUrl(options.streamUrl);
      this.streamUrl = checked.valid ? checked.url : undefined;
    }

    this.countdownMs = options.countdownMs ?? 3000;
    this.snapshotIntervalMs = options.snapshotIntervalMs ?? 50; // 20 Hz
    this.now = options.now ?? (() => Date.now());
    this.onEmpty = options.onEmpty;
    const rawMax =
      options.maxPlayers !== undefined && Number.isFinite(options.maxPlayers)
        ? Math.floor(options.maxPlayers)
        : MAX_ROOM_PLAYERS;
    this.maxPlayers = Math.max(1, Math.min(MAX_ROOM_PLAYERS, rawMax));
  }

  getMaxPlayers(): number {
    return this.maxPlayers;
  }

  getPhase(): RoomPhase {
    return this.phase;
  }

  getPeerCount(): number {
    return this.peers.size;
  }

  getPlayersSnapshot(): PlayerLobbyInfo[] {
    return Array.from(this.peers.values())
      .sort((a, b) => a.joinedOrder - b.joinedOrder)
      .map((p) => ({ ...p.info }));
  }

  private pickUniqueDisplayName(rawName: string): string {
    const base = sanitizeDisplayName(rawName);
    const taken = new Set<string>();
    for (const p of this.peers.values()) {
      taken.add(p.info.name.toLowerCase());
    }
    if (!taken.has(base.toLowerCase())) {
      return base;
    }
    let suffix = 2;
    while (suffix < 100) {
      const tag = `(${suffix})`;
      const trimmedBase = base.slice(0, Math.max(1, 24 - tag.length)).trimEnd();
      const candidate = `${trimmedBase}${tag}`;
      if (!taken.has(candidate.toLowerCase())) {
        return candidate;
      }
      suffix++;
    }
    return `${base.slice(0, 20)}(${Date.now() % 100})`;
  }

  private pickUniqueAnimal(preferred?: AnimalId): AnimalId | null {
    const taken = new Set<AnimalId>();
    for (const p of this.peers.values()) {
      if (p.info.animal) {
        taken.add(p.info.animal);
      }
    }
    if (preferred && isValidAnimalId(preferred) && !taken.has(preferred)) {
      return preferred;
    }
    for (const candidate of VALID_ANIMALS) {
      if (!taken.has(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  addPeer(handle: PeerHandle, name: string, animal?: AnimalId): boolean {
    if (this.peers.size >= this.maxPlayers) {
      handle.send({
        type: 'ERROR',
        message: `Room is full (max ${this.maxPlayers} ${
          this.maxPlayers === 1 ? 'player' : 'players'
        }).`,
      });
      return false;
    }

    const assignedAnimal = this.pickUniqueAnimal(animal);
    if (!assignedAnimal) {
      handle.send({
        type: 'ERROR',
        message: `Room is full (max ${this.maxPlayers} ${
          this.maxPlayers === 1 ? 'player' : 'players'
        }).`,
      });
      return false;
    }

    const isHost = this.peers.size === 0;
    const color = PLAYER_COLORS[this.colorCursor % PLAYER_COLORS.length];
    this.colorCursor++;

    const info: PlayerLobbyInfo = {
      id: handle.id,
      name: this.pickUniqueDisplayName(name),
      color,
      isHost,
      audioLive: false,
      ready: false,
      animal: assignedAnimal,
    };

    this.peers.set(handle.id, {
      handle,
      info,
      joinedOrder: this.joinCounter++,
      lastState: null,
    });

    this.broadcastRoomState();

    // Sync active countdown or running world state immediately to late joiners
    if (this.phase === 'COUNTDOWN' && this.startAtServerMs !== undefined) {
      handle.send({
        type: 'START_COUNTDOWN',
        startAtServerMs: this.startAtServerMs,
        serverNowMs: this.now(),
        riverSeed: this.riverSeed,
      });
    } else if (this.phase === 'RUNNING') {
      handle.send({
        type: 'WORLD_SNAPSHOT',
        states: this.collectStates(),
        serverNowMs: this.now(),
      });
      if (this.activeOrbs.size > 0) {
        handle.send({
          type: 'ORB_SPAWN_BATCH',
          orbs: Array.from(this.activeOrbs.values()),
        });
      }
    }
    return true;
  }

  removePeer(peerId: string): void {
    const removed = this.peers.get(peerId);
    if (!removed) return;

    const wasHost = removed.info.isHost;
    this.peers.delete(peerId);

    if (this.peers.size === 0) {
      this.dispose();
      this.onEmpty?.(this.roomCode);
      return;
    }

    // Host migration: automatically promote the next oldest connected peer
    if (wasHost) {
      const oldest = Array.from(this.peers.values()).sort(
        (a, b) => a.joinedOrder - b.joinedOrder
      )[0];
      if (oldest) {
        oldest.info.isHost = true;
      }
    }

    this.broadcastRoomState();
  }

  handleMessage(peerId: string, msg: ClientMessage): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;

    switch (msg.type) {
      case 'UPDATE_STATUS': {
        const audioLive = Boolean(msg.audioLive);
        // Never allow a peer without verified live audio to stay ready
        const ready = audioLive ? Boolean(msg.ready) : false;

        let changed =
          peer.info.audioLive !== audioLive || peer.info.ready !== ready;

        peer.info.audioLive = audioLive;
        peer.info.ready = ready;

        if (isValidAnimalId(msg.animal) && peer.info.animal !== msg.animal) {
          if (peer.info.ready && ready) {
            peer.handle.send({
              type: 'ERROR',
              message: 'Unready first to switch skaters.',
            });
          } else {
            let ownerName: string | null = null;
            for (const other of this.peers.values()) {
              if (other.handle.id !== peerId && other.info.animal === msg.animal) {
                ownerName = other.info.name;
                break;
              }
            }
            if (ownerName !== null) {
              peer.handle.send({
                type: 'ERROR',
                message: `${ownerName} already picked that animal.`,
              });
            } else {
              peer.info.animal = msg.animal;
              changed = true;
            }
          }
        }

        if (msg.driftSec !== undefined) {
          const clampedDrift = Number.isFinite(msg.driftSec)
            ? Math.max(-15, Math.min(15, Math.round(msg.driftSec * 10) / 10))
            : undefined;
          if (peer.info.driftSec !== clampedDrift) {
            peer.info.driftSec = clampedDrift;
            changed = true;
          }
        }

        if (changed) {
          this.broadcastRoomState();
        }
        break;
      }

      case 'SET_MAX_PLAYERS': {
        if (!peer.info.isHost) {
          peer.handle.send({
            type: 'ERROR',
            message: 'Only the room host can change the player limit.',
          });
          return;
        }
        if (this.phase !== 'LOBBY') return;
        if (typeof msg.maxPlayers !== 'number' || !Number.isFinite(msg.maxPlayers)) {
          return;
        }
        const minAllowed = Math.max(1, this.peers.size);
        const clamped = Math.max(
          minAllowed,
          Math.min(MAX_ROOM_PLAYERS, Math.floor(msg.maxPlayers))
        );
        if (clamped !== this.maxPlayers) {
          this.maxPlayers = clamped;
          this.broadcastRoomState();
        }
        break;
      }

      case 'KICK_PLAYER': {
        if (!peer.info.isHost) {
          peer.handle.send({
            type: 'ERROR',
            message: 'Only the room host can kick players.',
          });
          return;
        }
        if (this.phase !== 'LOBBY') {
          return;
        }
        if (msg.targetId === peerId) {
          return;
        }
        const target = this.peers.get(msg.targetId);
        if (!target) {
          return;
        }
        if (target.info.ready) {
          peer.handle.send({
            type: 'ERROR',
            message: 'Only unready players can be kicked.',
          });
          return;
        }

        this.peers.delete(msg.targetId);
        target.handle.send({
          type: 'KICKED',
          reason: 'You were removed from the lobby by the host.',
        });
        target.handle.onKicked?.();
        this.broadcastRoomState();
        break;
      }

      case 'LOBBY_AUDIO_PULSE': {
        if (this.phase !== 'LOBBY') return;
        if (!peer.info.isHost || !peer.info.audioLive) return;
        if (typeof msg.bassRMS !== 'number' || !Number.isFinite(msg.bassRMS)) {
          return;
        }
        const bassRMS = Math.max(0, Math.min(1, msg.bassRMS));
        const serverNowMs = this.now();
        const payload: ServerMessage = {
          type: 'HOST_AUDIO_PULSE',
          bassRMS,
          serverNowMs,
        };
        for (const other of this.peers.values()) {
          if (other.handle.id !== peerId) {
            other.handle.send(payload);
          }
        }
        break;
      }

      case 'START_RUN': {
        if (!peer.info.isHost) {
          peer.handle.send({
            type: 'ERROR',
            message: 'Only the room host can start the run.',
          });
          return;
        }
        if (this.phase !== 'LOBBY') {
          return;
        }

        const allowUnready = Boolean(msg.allowUnready);
        const allReady = Array.from(this.peers.values()).every(
          (p) => p.info.ready
        );
        if (!allReady && !allowUnready) {
          peer.handle.send({
            type: 'ERROR',
            message:
              'All players must be Ready first (or enable Allow Unready Spectators).',
          });
          return;
        }

        this.startCountdown();
        break;
      }

      case 'SKATER_STATE': {
        if (this.phase !== 'RUNNING') return;
        const st = msg.state;
        if (
          !st ||
          !Number.isFinite(st.s) ||
          !Number.isFinite(st.d) ||
          !Number.isFinite(st.speed) ||
          !Number.isFinite(st.lateralVel)
        ) {
          return;
        }
        const posture: Posture = VALID_POSTURES.has(st.posture)
          ? st.posture
          : 'upright';
        const activeCombo: ComboKind =
          st.activeCombo && VALID_COMBOS.has(st.activeCombo)
            ? st.activeCombo
            : 'none';
        const trickKind: ComboKind =
          st.trickKind && VALID_COMBOS.has(st.trickKind)
            ? st.trickKind
            : 'none';
        const activeComboBand =
          typeof st.activeComboBand === 'number' && Number.isFinite(st.activeComboBand)
            ? Math.max(-1, Math.min(6, Math.floor(st.activeComboBand)))
            : -1;
        const comboLevel =
          typeof st.comboLevel === 'number' && Number.isFinite(st.comboLevel)
            ? Math.max(0, Math.min(10, Math.floor(st.comboLevel)))
            : 0;
        const trickProgress =
          typeof st.trickProgress === 'number' && Number.isFinite(st.trickProgress)
            ? Math.max(0, Math.min(1, st.trickProgress))
            : 0;

        const steer =
          typeof st.steer === 'number' && Number.isFinite(st.steer)
            ? Math.max(-1, Math.min(1, st.steer))
            : 0;

        peer.lastState = {
          id: peerId,
          s: st.s,
          d: Math.max(-30, Math.min(30, st.d)),
          speed: Math.max(0, Math.min(120, st.speed)),
          lateralVel: Math.max(-40, Math.min(40, st.lateralVel)),
          steer,
          posture,
          isChorus: Boolean(st.isChorus),
          t: Number.isFinite(st.t) ? st.t : this.now(),
          activeCombo,
          activeComboBand,
          comboLevel,
          isShielded: Boolean(st.isShielded),
          trickKind,
          trickProgress,
        };
        break;
      }

      case 'ORB_SPAWN_BATCH': {
        if (this.phase !== 'RUNNING' || !peer.info.isHost) return;
        if (!Array.isArray(msg.orbs) || msg.orbs.length === 0) return;

        const sanitized: SharedOrbSpawn[] = [];
        const limit = Math.min(8, msg.orbs.length);
        for (let i = 0; i < limit; i++) {
          const raw = msg.orbs[i];
          if (
            !raw ||
            typeof raw.id !== 'number' ||
            !Number.isFinite(raw.id) ||
            typeof raw.bandIndex !== 'number' ||
            !Number.isFinite(raw.bandIndex) ||
            typeof raw.s !== 'number' ||
            !Number.isFinite(raw.s) ||
            typeof raw.d !== 'number' ||
            !Number.isFinite(raw.d)
          ) {
            continue;
          }
          const id = Math.floor(raw.id);
          if (id <= 0 || this.collectedOrbIds.has(id) || this.activeOrbs.has(id)) {
            continue;
          }
          const orb: SharedOrbSpawn = {
            id,
            bandIndex: Math.max(0, Math.min(6, Math.floor(raw.bandIndex))),
            s: raw.s,
            d: Math.max(-30, Math.min(30, raw.d)),
            chorusFactor:
              typeof raw.chorusFactor === 'number' && Number.isFinite(raw.chorusFactor)
                ? Math.max(0, Math.min(1, raw.chorusFactor))
                : 0,
            treeSOffset:
              typeof raw.treeSOffset === 'number' && Number.isFinite(raw.treeSOffset)
                ? Math.max(-25, Math.min(25, raw.treeSOffset))
                : 0,
          };
          this.activeOrbs.set(id, orb);
          sanitized.push(orb);
        }

        // Bound active orb cache size (prune oldest entries)
        while (this.activeOrbs.size > 96) {
          const oldestKey = this.activeOrbs.keys().next().value;
          if (oldestKey === undefined) break;
          this.activeOrbs.delete(oldestKey);
        }

        if (sanitized.length > 0) {
          const payload: ServerMessage = {
            type: 'ORB_SPAWN_BATCH',
            orbs: sanitized,
          };
          for (const other of this.peers.values()) {
            if (other.handle.id !== peerId) {
              other.handle.send(payload);
            }
          }
        }
        break;
      }

      case 'ORB_COLLECT': {
        if (this.phase !== 'RUNNING') return;
        if (typeof msg.orbId !== 'number' || !Number.isFinite(msg.orbId)) return;
        const orbId = Math.floor(msg.orbId);
        if (orbId <= 0 || this.collectedOrbIds.has(orbId)) return;

        this.collectedOrbIds.add(orbId);
        this.activeOrbs.delete(orbId);
        while (this.collectedOrbIds.size > 512) {
          const oldest = this.collectedOrbIds.values().next().value;
          if (oldest === undefined) break;
          this.collectedOrbIds.delete(oldest);
        }

        const payload: ServerMessage = {
          type: 'ORB_COLLECTED',
          orbId,
          collectorId: peerId,
        };
        for (const other of this.peers.values()) {
          if (other.handle.id !== peerId) {
            other.handle.send(payload);
          }
        }
        break;
      }

      default:
        break;
    }
  }

  private startCountdown(): void {
    const serverNowMs = this.now();
    this.phase = 'COUNTDOWN';
    this.startAtServerMs = serverNowMs + this.countdownMs;

    const countdownMsg: ServerMessage = {
      type: 'START_COUNTDOWN',
      startAtServerMs: this.startAtServerMs,
      serverNowMs,
      riverSeed: this.riverSeed,
    };

    for (const peer of this.peers.values()) {
      peer.handle.send(countdownMsg);
    }
    this.broadcastRoomState();

    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
    }
    this.countdownTimer = setTimeout(() => {
      this.countdownTimer = null;
      this.enterRunningPhase();
    }, this.countdownMs);
  }

  private enterRunningPhase(): void {
    if (this.peers.size === 0) return;
    this.phase = 'RUNNING';
    this.activeOrbs.clear();
    this.collectedOrbIds.clear();
    this.broadcastRoomState();
    this.startSnapshotLoop();
  }

  private startSnapshotLoop(): void {
    if (this.snapshotTimer) {
      clearInterval(this.snapshotTimer);
    }
    this.snapshotTimer = setInterval(() => {
      this.broadcastWorldSnapshot();
    }, this.snapshotIntervalMs);
  }

  private collectStates(): SkaterNetState[] {
    const states: SkaterNetState[] = [];
    for (const peer of this.peers.values()) {
      if (peer.lastState) {
        states.push(peer.lastState);
      }
    }
    return states;
  }

  broadcastWorldSnapshot(): void {
    if (this.phase !== 'RUNNING' || this.peers.size === 0) return;
    const states = this.collectStates();
    if (states.length === 0) return;

    const msg: ServerMessage = {
      type: 'WORLD_SNAPSHOT',
      states,
      serverNowMs: this.now(),
    };
    for (const peer of this.peers.values()) {
      peer.handle.send(msg);
    }
  }

  private broadcastRoomState(): void {
    const players = this.getPlayersSnapshot();
    const serverNowMs = this.now();

    for (const peer of this.peers.values()) {
      peer.handle.send({
        type: 'ROOM_STATE',
        roomCode: this.roomCode,
        selfId: peer.handle.id,
        riverSeed: this.riverSeed,
        streamUrl: this.streamUrl,
        phase: this.phase,
        maxPlayers: this.maxPlayers,
        players,
        startAtServerMs: this.startAtServerMs,
        serverNowMs,
      });
    }
  }

  dispose(): void {
    if (this.countdownTimer) {
      clearTimeout(this.countdownTimer);
      this.countdownTimer = null;
    }
    if (this.snapshotTimer) {
      clearInterval(this.snapshotTimer);
      this.snapshotTimer = null;
    }
  }
}
