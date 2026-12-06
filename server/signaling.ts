import { randomBytes, randomUUID } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import {
  MAX_PLAYERS,
  ROOM_ID_LENGTH,
  SignalingClientMsg,
  SignalingErrorCode,
  SignalingServerMsg,
  normalizeRoomId,
} from '../src/net/protocol';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

export const SIGNALING_MAX_PAYLOAD_BYTES = 32 * 1024; // 32 KiB
export const SIGNALING_HEARTBEAT_INTERVAL_MS = 30_000;
export const DEFAULT_ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours safety expiry

export interface Room {
  roomId: string; // 4-letter uppercase room code
  createdAt: number; // Epoch ms
  hostPeerId: 'host';
  hostSocket: WebSocket;
  guests: Map<string, WebSocket>; // Max size: maxPlayers - 1 (up to 7)
  maxPlayers: number; // 1..8 (default 8)
}

interface SocketSession {
  roomId: string | null;
  peerId: string | null; // 'host' or generated guest peerId
  isHost: boolean;
}

interface AliveWebSocket extends WebSocket {
  isAlive?: boolean;
}

export interface SignalingManagerOptions {
  maxActiveRooms?: number;
  roomTtlMs?: number;
  now?: () => number;
  generateRoomId?: () => string;
  generateGuestId?: () => string;
}

export function generateRoomToken(): string {
  const bytes = randomBytes(ROOM_ID_LENGTH);
  let code = '';
  for (let i = 0; i < ROOM_ID_LENGTH; i++) {
    code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

function sendSignaling(ws: WebSocket, msg: SignalingServerMsg): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function sendError(ws: WebSocket, code: SignalingErrorCode): void {
  sendSignaling(ws, { type: 'error', code });
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Ephemeral, zero-media WebSocket signaling coordinator for private 1-Host + up to 7-Guest rooms.
 * Handles room membership, hard 8-player cap, strict host<->guest SDP/ICE relay,
 * and automatic room teardown when the Host disconnects.
 */
export class SignalingRoomManager {
  readonly rooms = new Map<string, Room>();
  private readonly sessions = new WeakMap<WebSocket, SocketSession>();
  private readonly maxActiveRooms: number;
  private readonly roomTtlMs: number;
  private readonly now: () => number;
  private readonly genRoomId: () => string;
  private readonly genGuestId: () => string;

  constructor(options: SignalingManagerOptions = {}) {
    this.maxActiveRooms = options.maxActiveRooms ?? 500;
    this.roomTtlMs = options.roomTtlMs ?? DEFAULT_ROOM_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    this.genRoomId = options.generateRoomId ?? generateRoomToken;
    this.genGuestId =
      options.generateGuestId ?? (() => `g_${randomUUID().slice(0, 8)}`);
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  getRoom(roomId: string): Room | undefined {
    return this.rooms.get(roomId);
  }

  registerSocket(ws: WebSocket): void {
    this.sessions.set(ws, { roomId: null, peerId: null, isHost: false });
  }

  handleRawMessage(ws: WebSocket, raw: Buffer | ArrayBuffer | Buffer[] | string): void {
    const byteLength =
      typeof raw === 'string'
        ? Buffer.byteLength(raw, 'utf8')
        : Array.isArray(raw)
          ? raw.reduce((sum, b) => sum + b.byteLength, 0)
          : raw.byteLength;

    if (byteLength > SIGNALING_MAX_PAYLOAD_BYTES) {
      sendError(ws, 'INVALID_MSG');
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(String(raw));
    } catch {
      sendError(ws, 'INVALID_MSG');
      return;
    }

    if (!isPlainObject(parsed) || typeof parsed.type !== 'string') {
      sendError(ws, 'INVALID_MSG');
      return;
    }

    this.handleMessage(ws, parsed as SignalingClientMsg);
  }

  handleMessage(ws: WebSocket, msg: SignalingClientMsg): void {
    let session = this.sessions.get(ws);
    if (!session) {
      session = { roomId: null, peerId: null, isHost: false };
      this.sessions.set(ws, session);
    }

    switch (msg.type) {
      case 'ping': {
        sendSignaling(ws, { type: 'pong' });
        return;
      }

      case 'create-room': {
        this.detachSocket(ws);
        if (this.rooms.size >= this.maxActiveRooms) {
          sendError(ws, 'ROOM_FULL');
          return;
        }

        let roomId = this.genRoomId();
        let attempts = 0;
        while (this.rooms.has(roomId) && attempts < 16) {
          roomId = this.genRoomId();
          attempts++;
        }

        const rawMax =
          typeof msg.maxPlayers === 'number' && Number.isFinite(msg.maxPlayers)
            ? Math.floor(msg.maxPlayers)
            : MAX_PLAYERS;
        const maxPlayers = Math.max(1, Math.min(MAX_PLAYERS, rawMax));

        const room: Room = {
          roomId,
          createdAt: this.now(),
          hostPeerId: 'host',
          hostSocket: ws,
          guests: new Map(),
          maxPlayers,
        };
        this.rooms.set(roomId, room);
        session.roomId = roomId;
        session.peerId = 'host';
        session.isHost = true;

        sendSignaling(ws, {
          type: 'room-created',
          roomId,
          peerId: 'host',
        });
        return;
      }

      case 'join-room': {
        if (typeof msg.roomId !== 'string' || msg.roomId.length === 0) {
          sendError(ws, 'INVALID_MSG');
          return;
        }

        const normalizedId = normalizeRoomId(msg.roomId);
        const room = this.rooms.get(normalizedId);
        if (!room) {
          sendError(ws, 'ROOM_NOT_FOUND');
          return;
        }

        // Already in this room? Ignore duplicate join
        if (session.roomId === room.roomId) {
          sendError(ws, 'INVALID_MSG');
          return;
        }

        // Enforce room cap (1..8, controlled by Host)
        if (room.guests.size + 1 >= room.maxPlayers) {
          sendError(ws, 'ROOM_FULL');
          return;
        }

        this.detachSocket(ws);

        let peerId = this.genGuestId();
        while (peerId === 'host' || room.guests.has(peerId)) {
          peerId = this.genGuestId();
        }

        room.guests.set(peerId, ws);
        session.roomId = room.roomId;
        session.peerId = peerId;
        session.isHost = false;

        sendSignaling(ws, {
          type: 'joined',
          roomId: room.roomId,
          peerId,
        });
        sendSignaling(room.hostSocket, {
          type: 'peer-joined',
          peerId,
        });
        return;
      }

      case 'set-max-players': {
        if (
          !session.roomId ||
          !session.isHost ||
          typeof msg.maxPlayers !== 'number' ||
          !Number.isFinite(msg.maxPlayers)
        ) {
          sendError(ws, 'INVALID_MSG');
          return;
        }
        const room = this.rooms.get(session.roomId);
        if (!room || room.hostSocket !== ws) {
          sendError(ws, 'INVALID_MSG');
          return;
        }
        const minAllowed = Math.max(1, room.guests.size + 1);
        room.maxPlayers = Math.max(
          minAllowed,
          Math.min(MAX_PLAYERS, Math.floor(msg.maxPlayers))
        );
        return;
      }

      case 'kick-peer': {
        if (
          !session.roomId ||
          !session.isHost ||
          typeof msg.peerId !== 'string' ||
          msg.peerId.length === 0 ||
          msg.peerId === 'host'
        ) {
          sendError(ws, 'INVALID_MSG');
          return;
        }
        const room = this.rooms.get(session.roomId);
        if (!room || room.hostSocket !== ws) {
          sendError(ws, 'INVALID_MSG');
          return;
        }
        const guestWs = room.guests.get(msg.peerId);
        if (!guestWs) {
          return;
        }
        room.guests.delete(msg.peerId);
        const guestSession = this.sessions.get(guestWs);
        if (guestSession) {
          guestSession.roomId = null;
          guestSession.peerId = null;
          guestSession.isHost = false;
        }
        sendSignaling(guestWs, {
          type: 'kicked',
          reason: 'You were removed from the lobby by the host.',
        });
        return;
      }

      case 'offer': {
        if (
          !session.roomId ||
          !session.isHost ||
          typeof msg.to !== 'string' ||
          !isPlainObject(msg.sdp) ||
          typeof msg.sdp.type !== 'string'
        ) {
          sendError(ws, 'INVALID_MSG');
          return;
        }

        const room = this.rooms.get(session.roomId);
        if (!room || room.hostSocket !== ws) {
          sendError(ws, 'INVALID_MSG');
          return;
        }

        const targetGuest = room.guests.get(msg.to);
        if (!targetGuest) {
          // Reject cross-room or unknown peer relay
          sendError(ws, 'INVALID_MSG');
          return;
        }

        sendSignaling(targetGuest, {
          type: 'offer',
          from: 'host',
          sdp: msg.sdp,
        });
        return;
      }

      case 'answer': {
        if (
          !session.roomId ||
          session.isHost ||
          !session.peerId ||
          msg.to !== 'host' ||
          !isPlainObject(msg.sdp) ||
          typeof msg.sdp.type !== 'string'
        ) {
          sendError(ws, 'INVALID_MSG');
          return;
        }

        const room = this.rooms.get(session.roomId);
        if (!room || room.guests.get(session.peerId) !== ws) {
          sendError(ws, 'INVALID_MSG');
          return;
        }

        sendSignaling(room.hostSocket, {
          type: 'answer',
          from: session.peerId,
          sdp: msg.sdp,
        });
        return;
      }

      case 'ice-candidate': {
        if (
          !session.roomId ||
          !session.peerId ||
          typeof msg.to !== 'string' ||
          !isPlainObject(msg.candidate)
        ) {
          sendError(ws, 'INVALID_MSG');
          return;
        }

        const room = this.rooms.get(session.roomId);
        if (!room) {
          sendError(ws, 'INVALID_MSG');
          return;
        }

        if (session.isHost) {
          if (room.hostSocket !== ws) {
            sendError(ws, 'INVALID_MSG');
            return;
          }
          const targetGuest = room.guests.get(msg.to);
          if (!targetGuest) {
            // Block cross-room or nonexistent target relay
            sendError(ws, 'INVALID_MSG');
            return;
          }
          sendSignaling(targetGuest, {
            type: 'ice-candidate',
            from: 'host',
            candidate: msg.candidate,
          });
          return;
        }

        // Guest may ONLY relay ICE candidates to its own room's 'host' (no guest-to-guest or cross-room)
        if (msg.to !== 'host' || room.guests.get(session.peerId) !== ws) {
          sendError(ws, 'INVALID_MSG');
          return;
        }

        sendSignaling(room.hostSocket, {
          type: 'ice-candidate',
          from: session.peerId,
          candidate: msg.candidate,
        });
        return;
      }

      default: {
        sendError(ws, 'INVALID_MSG');
        return;
      }
    }
  }

  handleDisconnect(ws: WebSocket): void {
    this.detachSocket(ws);
    this.sessions.delete(ws);
  }

  pruneExpiredRooms(): void {
    if (this.roomTtlMs <= 0) return;
    const cutoff = this.now() - this.roomTtlMs;
    for (const [roomId, room] of this.rooms) {
      if (room.createdAt <= cutoff) {
        this.closeRoom(roomId, 'expired');
      }
    }
  }

  closeRoom(roomId: string, reason: 'host-disconnected' | 'expired'): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    this.rooms.delete(roomId);

    const hostSession = this.sessions.get(room.hostSocket);
    if (hostSession && hostSession.roomId === roomId) {
      hostSession.roomId = null;
      hostSession.peerId = null;
      hostSession.isHost = false;
    }
    if (reason === 'expired') {
      sendSignaling(room.hostSocket, { type: 'room-closed', reason });
    }

    for (const [, guestSocket] of room.guests) {
      const gSession = this.sessions.get(guestSocket);
      if (gSession && gSession.roomId === roomId) {
        gSession.roomId = null;
        gSession.peerId = null;
        gSession.isHost = false;
      }
      sendSignaling(guestSocket, { type: 'room-closed', reason });
    }
    room.guests.clear();
  }

  private detachSocket(ws: WebSocket): void {
    const session = this.sessions.get(ws);
    if (!session || !session.roomId) return;

    const { roomId, peerId, isHost } = session;
    session.roomId = null;
    session.peerId = null;
    session.isHost = false;

    const room = this.rooms.get(roomId);
    if (!room) return;

    if (isHost && room.hostSocket === ws) {
      this.closeRoom(roomId, 'host-disconnected');
      return;
    }

    if (peerId && room.guests.get(peerId) === ws) {
      room.guests.delete(peerId);
      sendSignaling(room.hostSocket, {
        type: 'peer-left',
        peerId,
      });
    }
  }
}

export interface AttachedSignalingServer {
  manager: SignalingRoomManager;
  dispose: () => void;
}

/**
 * Attaches the ephemeral P2P signaling manager and a 30-second WebSocket
 * ping/pong heartbeat pruner to an existing `WebSocketServer`.
 */
export function attachSignalingToWss(
  wss: WebSocketServer,
  options: SignalingManagerOptions & { heartbeatIntervalMs?: number } = {}
): AttachedSignalingServer {
  const manager = new SignalingRoomManager(options);
  const heartbeatMs =
    options.heartbeatIntervalMs ?? SIGNALING_HEARTBEAT_INTERVAL_MS;

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const ws = client as AliveWebSocket;
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
    manager.pruneExpiredRooms();
  }, heartbeatMs);

  // Do not keep Node event loop alive solely for heartbeat timer in tests
  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  wss.on('connection', (rawWs) => {
    const ws = rawWs as AliveWebSocket;
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    manager.registerSocket(ws);

    ws.on('message', (raw) => {
      manager.handleRawMessage(ws, raw);
    });

    ws.on('close', () => {
      manager.handleDisconnect(ws);
    });

    ws.on('error', () => {
      manager.handleDisconnect(ws);
    });
  });

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  return {
    manager,
    dispose: () => {
      clearInterval(heartbeat);
    },
  };
}
