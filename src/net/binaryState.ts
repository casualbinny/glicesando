import { MAX_PLAYERS } from './protocol';

export const MSG_TYPE_CLIENT_STATE = 0x01;
export const MSG_TYPE_WORLD_SNAPSHOT = 0x02;
export const MSG_TYPE_AUDIO_METER = 0x03;

export const CLIENT_STATE_BYTES = 24;
export const WORLD_SNAPSHOT_HEADER_BYTES = 8;
export const WORLD_SNAPSHOT_PLAYER_BYTES = 24;
export const AUDIO_METER_BYTES = 10;
export const MAX_STATE_PACKET_BYTES = 1200;

export const StateFlags = {
  ON_BOOST: 1 << 0, // 1
  CARVING_LEFT: 1 << 1, // 2
  CARVING_RIGHT: 1 << 2, // 4
  JUMPING: 1 << 3, // 8
} as const;

export type BinaryComboKind = 'none' | 'same_color' | 'ultimate';

/**
 * Packs active combo state + next expected safe orb band (0..6) into the upper 4 bits
 * of `StateFlags` (bits 4..7), preserving 100% compatibility with the 24-byte packet layout:
 * - 0      => none
 * - 1..7   => same_color, safeBandIndex = code - 1
 * - 8..14  => ultimate,   safeBandIndex = code - 8
 * - 15     => active combo with unknown safe band (-1)
 */
export function encodeComboFlags(
  activeCombo: BinaryComboKind,
  safeBandIndex: number
): number {
  if (activeCombo === 'none') return 0;
  const band =
    Number.isInteger(safeBandIndex) && safeBandIndex >= 0 && safeBandIndex <= 6
      ? safeBandIndex
      : -1;
  if (band < 0) {
    return 15 << 4;
  }
  const code = activeCombo === 'ultimate' ? 8 + band : 1 + band;
  return (code & 0x0f) << 4;
}

/**
 * Decodes active combo state + safe orb band (0..6, or -1) from the upper 4 bits of `flags`.
 */
export function decodeComboFlags(flags: number): {
  activeCombo: BinaryComboKind;
  safeBandIndex: number;
} {
  const code = (flags >>> 4) & 0x0f;
  if (code === 0) {
    return { activeCombo: 'none', safeBandIndex: -1 };
  }
  if (code >= 1 && code <= 7) {
    return { activeCombo: 'same_color', safeBandIndex: code - 1 };
  }
  if (code >= 8 && code <= 14) {
    return { activeCombo: 'ultimate', safeBandIndex: code - 8 };
  }
  return { activeCombo: 'same_color', safeBandIndex: -1 };
}

export interface ClientStatePacket {
  msgType: typeof MSG_TYPE_CLIENT_STATE;
  flags: number; // Uint8 bitmask
  seq: number; // Uint16 wrapping
  hostTimeMs: number; // Uint32
  x: number; // Float32 lateral position across river
  z: number; // Float32 forward track position
  vx: number; // Float32 lateral velocity
  speed: number; // Float32 forward skating speed
}

export interface WorldSnapshotPlayer {
  slot: number; // Uint8 0..7
  flags: number; // Uint8 bitmask
  combo: number; // Uint16
  x: number; // Float32
  z: number; // Float32
  vx: number; // Float32
  speed: number; // Float32
  score: number; // Uint32
}

export interface WorldSnapshotPacket {
  msgType: typeof MSG_TYPE_WORLD_SNAPSHOT;
  seq: number; // Uint16 wrapping
  hostTimeMs: number; // Uint32
  players: WorldSnapshotPlayer[];
}

export interface AudioMeterPacket {
  msgType: typeof MSG_TYPE_AUDIO_METER;
  /** Overall normalized audio level in [0..1] */
  level: number;
  /** 7 rainbow frequency band levels in [0..1] */
  bands: number[];
  /** Bitmask: 1=hasSignal, 2=bassOnset, 4=isChorus */
  flags: number;
}

export type DecodedStatePacket =
  | ClientStatePacket
  | WorldSnapshotPacket
  | AudioMeterPacket;

function toDataView(input: ArrayBuffer | ArrayBufferView): DataView {
  if (input instanceof ArrayBuffer) {
    return new DataView(input);
  }
  return new DataView(input.buffer, input.byteOffset, input.byteLength);
}

/**
 * Compares wrapping 16-bit sequence numbers using modular signed difference.
 * Returns true if `incoming` is strictly newer than `last`.
 */
export function isSeqNewer(incoming: number, last: number): boolean {
  const diff = (incoming - last) & 0xffff;
  return diff !== 0 && diff < 0x8000;
}

/**
 * Encodes a 24-byte little-endian `CLIENT_STATE` binary packet (Guest -> Host).
 */
export function encodeClientState(
  state: Omit<ClientStatePacket, 'msgType'>,
  outBuffer?: ArrayBuffer
): ArrayBuffer {
  const buf =
    outBuffer && outBuffer.byteLength === CLIENT_STATE_BYTES
      ? outBuffer
      : new ArrayBuffer(CLIENT_STATE_BYTES);
  const view = new DataView(buf);

  view.setUint8(0, MSG_TYPE_CLIENT_STATE);
  view.setUint8(1, state.flags & 0xff);
  view.setUint16(2, state.seq & 0xffff, true);
  view.setUint32(4, Math.max(0, Math.round(state.hostTimeMs)) >>> 0, true);
  view.setFloat32(8, state.x, true);
  view.setFloat32(12, state.z, true);
  view.setFloat32(16, state.vx, true);
  view.setFloat32(20, state.speed, true);

  return buf;
}

/**
 * Decodes and validates a 24-byte little-endian `CLIENT_STATE` packet.
 */
export function decodeClientState(
  input: ArrayBuffer | ArrayBufferView
): ClientStatePacket {
  const view = toDataView(input);
  if (view.byteLength !== CLIENT_STATE_BYTES) {
    throw new Error(
      `Invalid CLIENT_STATE byteLength: expected ${CLIENT_STATE_BYTES}, got ${view.byteLength}`
    );
  }

  const msgType = view.getUint8(0);
  if (msgType !== MSG_TYPE_CLIENT_STATE) {
    throw new Error(
      `Invalid CLIENT_STATE msgType: expected 0x01, got 0x${msgType.toString(16)}`
    );
  }

  const x = view.getFloat32(8, true);
  const z = view.getFloat32(12, true);
  const vx = view.getFloat32(16, true);
  const speed = view.getFloat32(20, true);

  if (
    !Number.isFinite(x) ||
    !Number.isFinite(z) ||
    !Number.isFinite(vx) ||
    !Number.isFinite(speed)
  ) {
    throw new Error('Malformed CLIENT_STATE: non-finite float values');
  }

  return {
    msgType: MSG_TYPE_CLIENT_STATE,
    flags: view.getUint8(1),
    seq: view.getUint16(2, true),
    hostTimeMs: view.getUint32(4, true),
    x,
    z,
    vx,
    speed,
  };
}

/**
 * Encodes an `8 + 24 * playerCount` byte little-endian `WORLD_SNAPSHOT` packet (Host -> Guests).
 * Supports 1..8 active players (max 200 bytes, well below 1200-byte MTU cap).
 */
export function encodeWorldSnapshot(
  snapshot: Omit<WorldSnapshotPacket, 'msgType'>,
  outBuffer?: ArrayBuffer
): ArrayBuffer {
  const playerCount = snapshot.players.length;
  if (playerCount < 1 || playerCount > MAX_PLAYERS) {
    throw new Error(
      `Invalid WORLD_SNAPSHOT playerCount: expected 1..${MAX_PLAYERS}, got ${playerCount}`
    );
  }

  const totalBytes =
    WORLD_SNAPSHOT_HEADER_BYTES + WORLD_SNAPSHOT_PLAYER_BYTES * playerCount;
  if (totalBytes > MAX_STATE_PACKET_BYTES) {
    throw new Error(
      `WORLD_SNAPSHOT exceeds max packet size (${MAX_STATE_PACKET_BYTES} bytes)`
    );
  }

  const buf =
    outBuffer && outBuffer.byteLength === totalBytes
      ? outBuffer
      : new ArrayBuffer(totalBytes);
  const view = new DataView(buf);

  view.setUint8(0, MSG_TYPE_WORLD_SNAPSHOT);
  view.setUint8(1, playerCount);
  view.setUint16(2, snapshot.seq & 0xffff, true);
  view.setUint32(4, Math.max(0, Math.round(snapshot.hostTimeMs)) >>> 0, true);

  for (let i = 0; i < playerCount; i++) {
    const p = snapshot.players[i];
    if (p.slot < 0 || p.slot >= MAX_PLAYERS) {
      throw new Error(`Invalid player slot: ${p.slot}`);
    }
    const base = WORLD_SNAPSHOT_HEADER_BYTES + i * WORLD_SNAPSHOT_PLAYER_BYTES;
    view.setUint8(base + 0, p.slot & 0xff);
    view.setUint8(base + 1, p.flags & 0xff);
    view.setUint16(base + 2, Math.max(0, Math.min(0xffff, Math.round(p.combo))), true);
    view.setFloat32(base + 4, p.x, true);
    view.setFloat32(base + 8, p.z, true);
    view.setFloat32(base + 12, p.vx, true);
    view.setFloat32(base + 16, p.speed, true);
    view.setUint32(base + 20, Math.max(0, Math.round(p.score)) >>> 0, true);
  }

  return buf;
}

/**
 * Decodes and validates a little-endian `WORLD_SNAPSHOT` packet.
 */
export function decodeWorldSnapshot(
  input: ArrayBuffer | ArrayBufferView
): WorldSnapshotPacket {
  const view = toDataView(input);
  if (
    view.byteLength < WORLD_SNAPSHOT_HEADER_BYTES ||
    view.byteLength > MAX_STATE_PACKET_BYTES
  ) {
    throw new Error(`Invalid WORLD_SNAPSHOT byteLength: ${view.byteLength}`);
  }

  const msgType = view.getUint8(0);
  if (msgType !== MSG_TYPE_WORLD_SNAPSHOT) {
    throw new Error(
      `Invalid WORLD_SNAPSHOT msgType: expected 0x02, got 0x${msgType.toString(16)}`
    );
  }

  const playerCount = view.getUint8(1);
  if (playerCount < 1 || playerCount > MAX_PLAYERS) {
    throw new Error(
      `Invalid WORLD_SNAPSHOT playerCount: expected 1..${MAX_PLAYERS}, got ${playerCount}`
    );
  }

  const expectedBytes =
    WORLD_SNAPSHOT_HEADER_BYTES + WORLD_SNAPSHOT_PLAYER_BYTES * playerCount;
  if (view.byteLength !== expectedBytes) {
    throw new Error(
      `Truncated or malformed WORLD_SNAPSHOT: expected ${expectedBytes} bytes for ${playerCount} players, got ${view.byteLength}`
    );
  }

  const seq = view.getUint16(2, true);
  const hostTimeMs = view.getUint32(4, true);
  const players: WorldSnapshotPlayer[] = new Array(playerCount);

  for (let i = 0; i < playerCount; i++) {
    const base = WORLD_SNAPSHOT_HEADER_BYTES + i * WORLD_SNAPSHOT_PLAYER_BYTES;
    const slot = view.getUint8(base + 0);
    if (slot >= MAX_PLAYERS) {
      throw new Error(`Invalid slot in WORLD_SNAPSHOT: ${slot}`);
    }
    const x = view.getFloat32(base + 4, true);
    const z = view.getFloat32(base + 8, true);
    const vx = view.getFloat32(base + 12, true);
    const speed = view.getFloat32(base + 16, true);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(z) ||
      !Number.isFinite(vx) ||
      !Number.isFinite(speed)
    ) {
      throw new Error(`Malformed WORLD_SNAPSHOT: non-finite float for slot ${slot}`);
    }

    players[i] = {
      slot,
      flags: view.getUint8(base + 1),
      combo: view.getUint16(base + 2, true),
      x,
      z,
      vx,
      speed,
      score: view.getUint32(base + 20, true),
    };
  }

  return {
    msgType: MSG_TYPE_WORLD_SNAPSHOT,
    seq,
    hostTimeMs,
    players,
  };
}

/**
 * Encodes a 10-byte `AUDIO_METER` packet (Host -> Guests) so client audio level
 * indicators always mirror the Host's live audio meter.
 */
export function encodeAudioMeter(
  meter: Omit<AudioMeterPacket, 'msgType'>,
  outBuffer?: ArrayBuffer
): ArrayBuffer {
  const buf =
    outBuffer && outBuffer.byteLength === AUDIO_METER_BYTES
      ? outBuffer
      : new ArrayBuffer(AUDIO_METER_BYTES);
  const view = new DataView(buf);
  view.setUint8(0, MSG_TYPE_AUDIO_METER);
  view.setUint8(1, Math.round(Math.max(0, Math.min(1, meter.level)) * 255));
  for (let i = 0; i < 7; i++) {
    const v = meter.bands[i] ?? 0;
    view.setUint8(2 + i, Math.round(Math.max(0, Math.min(1, v)) * 255));
  }
  view.setUint8(9, meter.flags & 0xff);
  return buf;
}

/**
 * Decodes a 10-byte `AUDIO_METER` packet.
 */
export function decodeAudioMeter(
  input: ArrayBuffer | ArrayBufferView
): AudioMeterPacket {
  const view = toDataView(input);
  if (view.byteLength !== AUDIO_METER_BYTES) {
    throw new Error(
      `Invalid AUDIO_METER byteLength: expected ${AUDIO_METER_BYTES}, got ${view.byteLength}`
    );
  }
  const msgType = view.getUint8(0);
  if (msgType !== MSG_TYPE_AUDIO_METER) {
    throw new Error(
      `Invalid AUDIO_METER msgType: expected 0x03, got 0x${msgType.toString(16)}`
    );
  }
  const bands = new Array<number>(7);
  for (let i = 0; i < 7; i++) {
    bands[i] = view.getUint8(2 + i) / 255;
  }
  return {
    msgType: MSG_TYPE_AUDIO_METER,
    level: view.getUint8(1) / 255,
    bands,
    flags: view.getUint8(9),
  };
}

/**
 * Decodes `CLIENT_STATE` (0x01), `WORLD_SNAPSHOT` (0x02), or `AUDIO_METER` (0x03).
 */
export function decodeStatePacket(
  input: ArrayBuffer | ArrayBufferView
): DecodedStatePacket {
  const view = toDataView(input);
  if (view.byteLength < 1 || view.byteLength > MAX_STATE_PACKET_BYTES) {
    throw new Error(`Invalid state packet length: ${view.byteLength}`);
  }
  const msgType = view.getUint8(0);
  if (msgType === MSG_TYPE_CLIENT_STATE) {
    return decodeClientState(view);
  }
  if (msgType === MSG_TYPE_WORLD_SNAPSHOT) {
    return decodeWorldSnapshot(view);
  }
  if (msgType === MSG_TYPE_AUDIO_METER) {
    return decodeAudioMeter(view);
  }
  throw new Error(`Unknown binary state msgType: 0x${msgType.toString(16)}`);
}
