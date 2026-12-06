import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import {
  SIGNALING_MAX_PAYLOAD_BYTES,
  SignalingRoomManager,
  attachSignalingToWss,
  generateRoomToken,
} from '../../../server/signaling';
import { SignalingServerMsg } from '../protocol';

function createMockSocket(): {
  ws: WebSocket;
  received: SignalingServerMsg[];
} {
  const received: SignalingServerMsg[] = [];
  const ws = {
    readyState: WebSocket.OPEN,
    send: (data: string) => {
      received.push(JSON.parse(data) as SignalingServerMsg);
    },
  } as unknown as WebSocket;
  return { ws, received };
}

describe('SignalingRoomManager (server/signaling.ts)', () => {
  it('generates 4-letter uppercase room codes', () => {
    const token = generateRoomToken();
    expect(token).toMatch(/^[A-Z]{4}$/);
  });

  it('allows 1 host + 7 guests and rejects the 9th connection with ROOM_FULL', () => {
    const mgr = new SignalingRoomManager();
    const host = createMockSocket();
    mgr.registerSocket(host.ws);

    mgr.handleMessage(host.ws, { type: 'create-room' });
    const created = host.received[0];
    expect(created.type).toBe('room-created');
    if (created.type !== 'room-created') throw new Error('expected room-created');

    expect(created.peerId).toBe('host');
    expect(created.roomId).toMatch(/^[A-Z]{4}$/);

    // Join 7 guests (slots 1..7 -> total 8 players)
    const guests = Array.from({ length: 7 }, () => createMockSocket());
    for (const g of guests) {
      mgr.registerSocket(g.ws);
      mgr.handleMessage(g.ws, { type: 'join-room', roomId: created.roomId });
      expect(g.received[0]?.type).toBe('joined');
    }

    expect(
      host.received.filter((m) => m.type === 'peer-joined')
    ).toHaveLength(7);

    // 8th guest (9th player) rejected with ROOM_FULL
    const ninth = createMockSocket();
    mgr.registerSocket(ninth.ws);
    mgr.handleMessage(ninth.ws, { type: 'join-room', roomId: created.roomId });
    expect(ninth.received[0]).toEqual({ type: 'error', code: 'ROOM_FULL' });

    // Unknown room returns ROOM_NOT_FOUND
    const lost = createMockSocket();
    mgr.registerSocket(lost.ws);
    mgr.handleMessage(lost.ws, { type: 'join-room', roomId: 'ZZZZ' });
    expect(lost.received[0]).toEqual({ type: 'error', code: 'ROOM_NOT_FOUND' });
  });

  it('relays offer, answer, and ice-candidate strictly between host and guest in the same room and blocks cross-room or guest-to-guest relays', () => {
    const mgr = new SignalingRoomManager();

    // Room A
    const hostA = createMockSocket();
    const guestA1 = createMockSocket();
    const guestA2 = createMockSocket();
    mgr.registerSocket(hostA.ws);
    mgr.registerSocket(guestA1.ws);
    mgr.registerSocket(guestA2.ws);

    mgr.handleMessage(hostA.ws, { type: 'create-room' });
    const roomA = (hostA.received[0] as { type: 'room-created'; roomId: string }).roomId;
    mgr.handleMessage(guestA1.ws, { type: 'join-room', roomId: roomA });
    mgr.handleMessage(guestA2.ws, { type: 'join-room', roomId: roomA });
    const idA1 = (guestA1.received[0] as { type: 'joined'; peerId: string }).peerId;
    const idA2 = (guestA2.received[0] as { type: 'joined'; peerId: string }).peerId;

    // Room B
    const hostB = createMockSocket();
    const guestB1 = createMockSocket();
    mgr.registerSocket(hostB.ws);
    mgr.registerSocket(guestB1.ws);
    mgr.handleMessage(hostB.ws, { type: 'create-room' });
    const roomB = (hostB.received[0] as { type: 'room-created'; roomId: string }).roomId;
    mgr.handleMessage(guestB1.ws, { type: 'join-room', roomId: roomB });
    const idB1 = (guestB1.received[0] as { type: 'joined'; peerId: string }).peerId;

    // Valid Host A -> Guest A1 offer
    mgr.handleMessage(hostA.ws, {
      type: 'offer',
      to: idA1,
      sdp: { type: 'offer', sdp: 'v=0\r\n' },
    });
    expect(guestA1.received.some((m) => m.type === 'offer' && m.from === 'host')).toBe(
      true
    );

    // Valid Guest A1 -> Host A answer
    mgr.handleMessage(guestA1.ws, {
      type: 'answer',
      to: 'host',
      sdp: { type: 'answer', sdp: 'v=0\r\n' },
    });
    expect(hostA.received.some((m) => m.type === 'answer' && m.from === idA1)).toBe(
      true
    );

    // BLOCKED: Cross-room relay (Host A -> Guest B1)
    hostA.received.length = 0;
    guestB1.received.length = 0;
    mgr.handleMessage(hostA.ws, {
      type: 'offer',
      to: idB1,
      sdp: { type: 'offer', sdp: 'v=0\r\n' },
    });
    expect(guestB1.received).toHaveLength(0);
    expect(hostA.received[0]).toEqual({ type: 'error', code: 'INVALID_MSG' });

    // BLOCKED: Guest-to-guest ICE candidate (Guest A1 -> Guest A2)
    guestA1.received.length = 0;
    guestA2.received.length = 0;
    mgr.handleMessage(guestA1.ws, {
      type: 'ice-candidate',
      to: idA2,
      candidate: { candidate: 'candidate:1 1 UDP 2122252543 10.0.0.1 12345 typ host' },
    });
    expect(guestA2.received).toHaveLength(0);
    expect(guestA1.received[0]).toEqual({ type: 'error', code: 'INVALID_MSG' });

    // Valid Guest A1 -> Host A ICE candidate
    hostA.received.length = 0;
    mgr.handleMessage(guestA1.ws, {
      type: 'ice-candidate',
      to: 'host',
      candidate: { candidate: 'candidate:1 1 UDP 2122252543 10.0.0.1 12345 typ host' },
    });
    expect(
      hostA.received.some((m) => m.type === 'ice-candidate' && m.from === idA1)
    ).toBe(true);
  });

  it('notifies host on guest disconnect and broadcasts room-closed to all guests on host disconnect', () => {
    const mgr = new SignalingRoomManager();
    const host = createMockSocket();
    const g1 = createMockSocket();
    const g2 = createMockSocket();

    mgr.registerSocket(host.ws);
    mgr.registerSocket(g1.ws);
    mgr.registerSocket(g2.ws);

    mgr.handleMessage(host.ws, { type: 'create-room' });
    const roomId = (host.received[0] as { type: 'room-created'; roomId: string }).roomId;

    mgr.handleMessage(g1.ws, { type: 'join-room', roomId });
    mgr.handleMessage(g2.ws, { type: 'join-room', roomId });
    const g1Id = (g1.received[0] as { type: 'joined'; peerId: string }).peerId;

    // Guest 1 leaves -> Host notified with peer-left
    mgr.handleDisconnect(g1.ws);
    expect(
      host.received.some((m) => m.type === 'peer-left' && m.peerId === g1Id)
    ).toBe(true);
    expect(mgr.getRoom(roomId)?.guests.size).toBe(1);

    // Host disconnects -> remaining Guest 2 receives room-closed and room is deleted immediately
    mgr.handleDisconnect(host.ws);
    expect(
      g2.received.some(
        (m) => m.type === 'room-closed' && m.reason === 'host-disconnected'
      )
    ).toBe(true);
    expect(mgr.getRoom(roomId)).toBeUndefined();
    expect(mgr.getRoomCount()).toBe(0);
  });

  it('replies pong to ping and rejects oversized payloads (> 32 KiB)', () => {
    const mgr = new SignalingRoomManager();
    const client = createMockSocket();
    mgr.registerSocket(client.ws);

    mgr.handleRawMessage(client.ws, JSON.stringify({ type: 'ping' }));
    expect(client.received[0]).toEqual({ type: 'pong' });

    const huge = 'x'.repeat(SIGNALING_MAX_PAYLOAD_BYTES + 10);
    mgr.handleRawMessage(client.ws, huge);
    expect(client.received[1]).toEqual({ type: 'error', code: 'INVALID_MSG' });
  });

  it('allows host to adjust maxPlayers (1..8) and enforces the updated room cap', () => {
    const mgr = new SignalingRoomManager();
    const host = createMockSocket();
    const g1 = createMockSocket();
    const g2 = createMockSocket();
    mgr.registerSocket(host.ws);
    mgr.registerSocket(g1.ws);
    mgr.registerSocket(g2.ws);

    mgr.handleMessage(host.ws, { type: 'create-room' });
    const roomId = (host.received[0] as { type: 'room-created'; roomId: string }).roomId;

    // Host locks room to 1 player -> g1 rejected with ROOM_FULL
    mgr.handleMessage(host.ws, { type: 'set-max-players', maxPlayers: 1 });
    expect(mgr.getRoom(roomId)?.maxPlayers).toBe(1);
    mgr.handleMessage(g1.ws, { type: 'join-room', roomId });
    expect(g1.received[0]).toEqual({ type: 'error', code: 'ROOM_FULL' });

    // Host raises limit to 2 -> g1 joins, g2 rejected
    g1.received.length = 0;
    mgr.handleMessage(host.ws, { type: 'set-max-players', maxPlayers: 2 });
    mgr.handleMessage(g1.ws, { type: 'join-room', roomId });
    expect(g1.received[0]?.type).toBe('joined');
    mgr.handleMessage(g2.ws, { type: 'join-room', roomId });
    expect(g2.received[0]).toEqual({ type: 'error', code: 'ROOM_FULL' });

    // Guest cannot change maxPlayers
    g1.received.length = 0;
    mgr.handleMessage(g1.ws, { type: 'set-max-players', maxPlayers: 6 });
    expect(g1.received[0]).toEqual({ type: 'error', code: 'INVALID_MSG' });
    expect(mgr.getRoom(roomId)?.maxPlayers).toBe(2);

    // Host lowering below current player count (2) clamps at 2
    mgr.handleMessage(host.ws, { type: 'set-max-players', maxPlayers: 1 });
    expect(mgr.getRoom(roomId)?.maxPlayers).toBe(2);
  });

  it('allows host to kick a guest via kick-peer, freeing their slot and notifying them, while rejecting non-host kicks', () => {
    const mgr = new SignalingRoomManager();
    const host = createMockSocket();
    const g1 = createMockSocket();
    const g2 = createMockSocket();
    mgr.registerSocket(host.ws);
    mgr.registerSocket(g1.ws);
    mgr.registerSocket(g2.ws);

    mgr.handleMessage(host.ws, { type: 'create-room', maxPlayers: 2 });
    const roomId = (host.received[0] as { type: 'room-created'; roomId: string }).roomId;

    mgr.handleMessage(g1.ws, { type: 'join-room', roomId });
    const g1PeerId = (g1.received[0] as { type: 'joined'; peerId: string }).peerId;

    // Room is full (2/2) -> g2 rejected
    mgr.handleMessage(g2.ws, { type: 'join-room', roomId });
    expect(g2.received[0]).toEqual({ type: 'error', code: 'ROOM_FULL' });

    // Non-host cannot kick
    g1.received.length = 0;
    mgr.handleMessage(g1.ws, { type: 'kick-peer', peerId: 'host' });
    expect(g1.received[0]).toEqual({ type: 'error', code: 'INVALID_MSG' });

    // Host kicks g1 -> g1 receives 'kicked', slot freed so g2 can join
    g1.received.length = 0;
    mgr.handleMessage(host.ws, { type: 'kick-peer', peerId: g1PeerId });
    expect(g1.received[0]).toEqual({
      type: 'kicked',
      reason: 'You were removed from the lobby by the host.',
    });
    expect(mgr.getRoom(roomId)?.guests.size).toBe(0);

    g2.received.length = 0;
    mgr.handleMessage(g2.ws, { type: 'join-room', roomId });
    expect(g2.received[0]?.type).toBe('joined');
  });

  it('completes a real WebSocket signaling handshake over /ws and closes room on host disconnect', async () => {
    const httpServer = createServer();
    const wss = new WebSocketServer({
      server: httpServer,
      path: '/ws',
      maxPayload: SIGNALING_MAX_PAYLOAD_BYTES,
    });
    const { dispose } = attachSignalingToWss(wss, {
      heartbeatIntervalMs: 30_000,
    });

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const url = `ws://127.0.0.1:${port}/ws`;

    const nextMsg = (ws: WebSocket): Promise<SignalingServerMsg> =>
      new Promise((resolve) => {
        ws.once('message', (data) =>
          resolve(JSON.parse(String(data)) as SignalingServerMsg)
        );
      });

    const hostWs = new WebSocket(url);
    await new Promise<void>((resolve) => hostWs.once('open', () => resolve()));

    const createdPromise = nextMsg(hostWs);
    hostWs.send(JSON.stringify({ type: 'create-room' }));
    const created = await createdPromise;
    expect(created.type).toBe('room-created');
    if (created.type !== 'room-created') throw new Error('expected room-created');

    const guestWs = new WebSocket(url);
    await new Promise<void>((resolve) => guestWs.once('open', () => resolve()));

    const guestJoinedP = nextMsg(guestWs);
    const hostPeerJoinedP = nextMsg(hostWs);
    guestWs.send(JSON.stringify({ type: 'join-room', roomId: created.roomId }));
    const [guestJoined, hostPeerJoined] = await Promise.all([
      guestJoinedP,
      hostPeerJoinedP,
    ]);
    expect(guestJoined.type).toBe('joined');
    expect(hostPeerJoined.type).toBe('peer-joined');

    const roomClosedP = nextMsg(guestWs);
    hostWs.close();
    const closedMsg = await roomClosedP;
    expect(closedMsg).toEqual({
      type: 'room-closed',
      reason: 'host-disconnected',
    });

    guestWs.close();
    dispose();
    await new Promise<void>((resolve) => wss.close(() => httpServer.close(() => resolve())));
  });
});
