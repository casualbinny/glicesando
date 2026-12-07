export const MAX_PLAYERS = 8;
export const MAX_GUESTS = MAX_PLAYERS - 1;
export const ROOM_ID_LENGTH = 4;

export type RoomPhase = 'LOBBY' | 'COUNTDOWN' | 'RUNNING';
export type GamePhase = 'LOBBY' | 'COUNTDOWN' | 'PLAYING' | 'PAUSED';
export type Posture = 'upright' | 'tuck' | 'crossover';
export type ComboKind = 'none' | 'same_color' | 'ultimate';
export type AnimalId =
  | 'penguin'
  | 'polar_bear'
  | 'seal'
  | 'reindeer'
  | 'arctic_fox'
  | 'arctic_wolf'
  | 'arctic_bunny'
  | 'arctic_owl';

// ============================================================================
// WebSocket Signaling Message Contracts (Section 3.2)
// ============================================================================

export type SignalingErrorCode = 'ROOM_NOT_FOUND' | 'ROOM_FULL' | 'INVALID_MSG';

// Client -> Server
export type SignalingClientMsg =
  | { type: 'create-room'; maxPlayers?: number }
  | { type: 'join-room'; roomId: string }
  | { type: 'set-max-players'; maxPlayers: number }
  | { type: 'kick-peer'; peerId: string }
  | { type: 'offer'; to: string; sdp: RTCSessionDescriptionInit }
  | { type: 'answer'; to: 'host'; sdp: RTCSessionDescriptionInit }
  | { type: 'ice-candidate'; to: string; candidate: RTCIceCandidateInit }
  | { type: 'ping' };

// Server -> Client
export type SignalingServerMsg =
  | { type: 'room-created'; roomId: string; peerId: 'host' }
  | { type: 'joined'; roomId: string; peerId: string }
  | { type: 'peer-joined'; peerId: string }
  | { type: 'peer-left'; peerId: string }
  | { type: 'offer'; from: 'host'; sdp: RTCSessionDescriptionInit }
  | { type: 'answer'; from: string; sdp: RTCSessionDescriptionInit }
  | { type: 'ice-candidate'; from: string; candidate: RTCIceCandidateInit }
  | { type: 'room-closed'; reason: 'host-disconnected' | 'expired' }
  | { type: 'kicked'; reason: string }
  | { type: 'error'; code: SignalingErrorCode }
  | { type: 'pong' };

// ============================================================================
// WebRTC "reliable" DataChannel Schema (Section 6.1)
// ============================================================================

export interface PlayerInfo {
  peerId: string;
  slot: number; // 0 = Host, 1..7 = Guests
  name: string;
  color: string; // Hex skater accent color
  audioReady: boolean; // True only after guest hears live stream / unlocks AudioContext
  rttMs: number;
  animal?: AnimalId; // Optional avatar selection synced across the party
}

export interface RoadSegmentPayload {
  seq: number; // Monotonically increasing integer
  arrivalHostTime: number;
  zStart: number;
  zEnd: number;
  riverCenterX: number; // Normalized horizontal curve offset (-1.0 to 1.0)
  riverWidth: number; // Dynamic width modulated by bass
  boostLane: number; // -1 (none) or normalized X (-0.8 to 0.8) driven by mids/vocals
  boostStrength: number; // 0.0 to 1.0
  trebleEnergy: number; // 0.0 to 1.0 (drives surface shimmer / secondary pickups)
  bassPulse: boolean; // True on beat onset (triggers pulse ring or jump pad)
}

export type ReliableMsg =
  // Handshake & Clock Sync
  | { type: 'HELLO'; name: string; animal?: AnimalId }
  | { type: 'CLOCK_PING'; clientSendMs: number }
  | { type: 'CLOCK_PONG'; clientSendMs: number; hostRecvMs: number }
  // Lobby & Lifecycle
  | {
      type: 'ROOM_STATE';
      phase: GamePhase;
      players: PlayerInfo[];
      audioSourceLabel: string;
      maxPlayers?: number;
    }
  | { type: 'SET_READY'; audioReady: boolean }
  | { type: 'SET_ANIMAL'; animal: AnimalId }
  | { type: 'JOIN_IN_PROGRESS' }
  | {
      type: 'COUNTDOWN_START';
      startHostTime: number;
      seed: number;
      baseSpeed: number;
      /** Set for late joiners entering an in-progress run (400 m behind current leader). */
      spawnS?: number;
    }
  | { type: 'GAME_PAUSE'; reason: 'host-paused' | 'audio-ended' }
  | { type: 'GAME_RESUME'; resumeHostTime: number }
  | { type: 'KICKED'; reason: string }
  // Shared Procedural Track
  | { type: 'ROAD_SEGMENT'; segment: RoadSegmentPayload }
  | { type: 'ROAD_BACKFILL'; segments: RoadSegmentPayload[] } // Sent to late/reconnecting clients
  // Shared Collectible Orbs & Sustained Hold Ribbons (over "reliable")
  | { type: 'ORB_SPAWN_BATCH'; orbs: SharedOrbSpawn[] }
  | { type: 'ORB_COLLECT'; orbId: number }
  | { type: 'ORB_COLLECTED'; orbId: number; collectorId: string }
  | { type: 'HOLD_RIBBON_SPAWN'; ribbon: SharedHoldRibbonSpawn }
  | { type: 'HOLD_RIBBON_EXTEND'; update: SharedHoldRibbonExtend };

export const PLAYER_SLOT_COLORS: readonly string[] = [
  '#38bdf8', // slot 0: sky cyan (Host)
  '#f472b6', // slot 1: rose pink
  '#4ade80', // slot 2: aurora green
  '#fbbf24', // slot 3: lantern gold
  '#a78bfa', // slot 4: twilight violet
  '#fb7185', // slot 5: coral blush
  '#2dd4bf', // slot 6: glacier teal
  '#f97316', // slot 7: ember orange
] as const;

export function isValidRoomId(raw?: string): raw is string {
  return typeof raw === 'string' && /^[A-Z0-9]{4}$/.test(raw);
}

export function normalizeRoomId(raw?: string): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, ROOM_ID_LENGTH);
}

export interface PlayerLobbyInfo {
  id: string;
  name: string;
  color: string;
  isHost: boolean;
  audioLive: boolean;
  ready: boolean;
  driftSec?: number; // Optional estimated lag vs host
  animal?: AnimalId;
}

export interface SkaterNetState {
  id: string;
  s: number;           // Distance along river spline (m)
  d: number;           // Lateral offset from centerline (m)
  speed: number;       // Forward speed (m/s)
  lateralVel: number;  // Lateral velocity (m/s)
  steer?: number;      // Active lateral push input in [-1, 1] for collision equilibrium
  posture: Posture;
  isChorus: boolean;
  t: number;           // Sender timestamp (ms)
  activeCombo?: ComboKind;
  activeComboBand?: number; // 0..6 for same_color, -1 otherwise
  comboLevel?: number;      // 0..10
  isShielded?: boolean;
  trickKind?: ComboKind;
  trickProgress?: number;   // 0..1 while performing figure spin / ultimate
}

export interface SharedOrbSpawn {
  id: number;
  bandIndex: number;   // 0..6
  s: number;
  d: number;
  chorusFactor: number;
  treeSOffset: number;
}

export interface HoldRibbonPoint {
  s: number;
  d: number;
}

export interface SharedHoldRibbonSpawn {
  id: number;
  headOrbId: number;
  bandIndex: number;   // 0..6
  chorusFactor: number;
  points: HoldRibbonPoint[];
  sealed: boolean;
}

export interface SharedHoldRibbonExtend {
  id: number;
  points: HoldRibbonPoint[];
  sealed: boolean;
}

// Client -> Server
export type ClientMessage =
  | {
      type: 'CREATE_ROOM';
      name: string;
      streamUrl: string;
      animal?: AnimalId;
      maxPlayers?: number;
    }
  | { type: 'JOIN_ROOM'; roomCode: string; name: string; animal?: AnimalId }
  | {
      type: 'UPDATE_STATUS';
      audioLive: boolean;
      ready: boolean;
      animal?: AnimalId;
      driftSec?: number;
    }
  | { type: 'SET_MAX_PLAYERS'; maxPlayers: number } // Host only in LOBBY
  | { type: 'KICK_PLAYER'; targetId: string }      // Host only (unready peers in LOBBY)
  | { type: 'LOBBY_AUDIO_PULSE'; bassRMS: number } // 10 Hz in LOBBY only
  | { type: 'START_RUN'; allowUnready?: boolean }  // Host only
  | { type: 'SKATER_STATE'; state: Omit<SkaterNetState, 'id'> } // 15-20 Hz in RUNNING
  | { type: 'ORB_SPAWN_BATCH'; orbs: SharedOrbSpawn[] } // Host only in RUNNING
  | { type: 'ORB_COLLECT'; orbId: number }; // Any player in RUNNING

// Server -> Client
export type ServerMessage =
  | {
      type: 'ROOM_STATE';
      roomCode: string;
      selfId: string;
      riverSeed: number;
      streamUrl?: string;
      phase: RoomPhase;
      maxPlayers: number;
      players: PlayerLobbyInfo[];
      startAtServerMs?: number;
      serverNowMs?: number;
    }
  | { type: 'HOST_AUDIO_PULSE'; bassRMS: number; serverNowMs: number }
  | {
      type: 'START_COUNTDOWN';
      startAtServerMs: number;
      serverNowMs: number;
      riverSeed: number;
    }
  | { type: 'WORLD_SNAPSHOT'; states: SkaterNetState[]; serverNowMs: number }
  | { type: 'ORB_SPAWN_BATCH'; orbs: SharedOrbSpawn[] }
  | { type: 'ORB_COLLECTED'; orbId: number; collectorId: string }
  | { type: 'KICKED'; reason: string }
  | { type: 'ERROR'; message: string };

export const VALID_ANIMALS: readonly AnimalId[] = [
  'penguin',
  'polar_bear',
  'seal',
  'reindeer',
  'arctic_fox',
  'arctic_wolf',
  'arctic_bunny',
  'arctic_owl',
] as const;

export function isValidAnimalId(value: unknown): value is AnimalId {
  return (
    typeof value === 'string' &&
    (VALID_ANIMALS as readonly string[]).includes(value)
  );
}

/**
 * Strictly validates a livestream URL.
 * Only `https://` URLs with a valid hostname are accepted.
 */
export function validateStreamUrl(
  raw?: string,
  required = false
): {
  valid: boolean;
  url?: string;
  error?: string;
} {
  if (!raw || raw.trim().length === 0) {
    if (required) {
      return {
        valid: false,
        error: 'Livestream URL is required (must start with https://).',
      };
    }
    return { valid: true, url: undefined };
  }

  const trimmed = raw.trim();
  if (trimmed.length > 512) {
    return { valid: false, error: 'Livestream URL is too long.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: 'Please enter a valid https:// livestream URL.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      error: 'Livestream URL must start with https://.',
    };
  }

  if (!parsed.hostname || !parsed.hostname.includes('.')) {
    return {
      valid: false,
      error: 'Livestream URL must include a valid domain name.',
    };
  }

  return { valid: true, url: parsed.toString() };
}

const WINTER_NAME_PREFIXES: readonly string[] = [
  'Frosty',
  'Glacier',
  'Snowy',
  'Crisp',
  'Aurora',
  'Polar',
  'Icy',
  'Nordic',
  'Blizzard',
  'Starlit',
  'Alpine',
  'Chilly',
  'Crystal',
  'Winter',
  'Velvet',
  'Tundra',
  'Flurry',
  'Arctic',
] as const;

const WINTER_NAME_NOUNS: readonly string[] = [
  'Glider',
  'Paws',
  'Blade',
  'Carver',
  'Flake',
  'Drift',
  'Spark',
  'Comet',
  'Pine',
  'Mitten',
  'Yeti',
  'Sled',
  'Dasher',
  'Fox',
  'Owl',
  'Bear',
  'Penguin',
  'Sprite',
] as const;

export function generateWinterName(rng: () => number = Math.random): string {
  const prefix =
    WINTER_NAME_PREFIXES[
      Math.floor(Math.abs(rng()) * WINTER_NAME_PREFIXES.length) %
        WINTER_NAME_PREFIXES.length
    ];
  const noun =
    WINTER_NAME_NOUNS[
      Math.floor(Math.abs(rng()) * WINTER_NAME_NOUNS.length) %
        WINTER_NAME_NOUNS.length
    ];
  return `${prefix}${noun}`;
}

export function sanitizeDisplayName(raw?: string): string {
  if (typeof raw !== 'string') return 'Skater';
  const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 24);
  return cleaned.length > 0 ? cleaned : 'Skater';
}

export function normalizeRoomCode(raw?: string): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4);
}
