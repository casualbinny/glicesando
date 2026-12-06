import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomController } from '../../../server/RoomController';
import { ServerMessage, validateStreamUrl } from '../protocol';

function createMockPeer(id: string) {
  const received: ServerMessage[] = [];
  return {
    id,
    received,
    handle: {
      id,
      send: (msg: ServerMessage) => {
        received.push(msg);
      },
    },
  };
}

describe('protocol.validateStreamUrl', () => {
  it('accepts valid https livestream URLs and enforces required mode', () => {
    expect(validateStreamUrl('').valid).toBe(true);
    expect(validateStreamUrl('   ').url).toBeUndefined();
    expect(validateStreamUrl('', true).valid).toBe(false);
    expect(validateStreamUrl('   ', true).valid).toBe(false);
    const ok = validateStreamUrl('https://www.twitch.tv/monstercat', true);
    expect(ok.valid).toBe(true);
    expect(ok.url).toBe('https://www.twitch.tv/monstercat');
  });

  it('rejects non-https and unsafe schemes', () => {
    expect(validateStreamUrl('http://twitch.tv/foo').valid).toBe(false);
    expect(validateStreamUrl('javascript:alert(1)').valid).toBe(false);
    expect(validateStreamUrl('data:text/html,hi').valid).toBe(false);
    expect(validateStreamUrl('not-a-url').valid).toBe(false);
  });
});

describe('RoomController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('enforces audioLive gate, relays host bass pulses, and handles countdown to 20 Hz snapshots', () => {
    vi.useFakeTimers();
    let fakeNow = 100_000;
    const room = new RoomController({
      roomCode: 'ABCD',
      riverSeed: 123456789,
      streamUrl: 'https://www.youtube.com/live/demo',
      countdownMs: 3000,
      snapshotIntervalMs: 50,
      now: () => fakeNow,
    });

    const host = createMockPeer('p1');
    const guest = createMockPeer('p2');

    room.addPeer(host.handle, 'Alice', 'penguin');
    room.addPeer(guest.handle, 'Bob', 'arctic_fox');

    // Guest cannot set ready without audioLive
    room.handleMessage('p2', {
      type: 'UPDATE_STATUS',
      audioLive: false,
      ready: true,
    });
    expect(room.getPlayersSnapshot().find((p) => p.id === 'p2')?.ready).toBe(false);

    // Host verifies audioLive -> bass pulse relays only to guest
    room.handleMessage('p1', {
      type: 'UPDATE_STATUS',
      audioLive: true,
      ready: true,
    });
    room.handleMessage('p1', { type: 'LOBBY_AUDIO_PULSE', bassRMS: 0.72 });
    const hostPulsesToGuest = guest.received.filter(
      (m) => m.type === 'HOST_AUDIO_PULSE'
    );
    expect(hostPulsesToGuest.length).toBe(1);
    expect(
      host.received.filter((m) => m.type === 'HOST_AUDIO_PULSE').length
    ).toBe(0);

    // Start blocked while guest is unready (unless allowUnready is true)
    room.handleMessage('p1', { type: 'START_RUN', allowUnready: false });
    expect(room.getPhase()).toBe('LOBBY');
    expect(host.received.some((m) => m.type === 'ERROR')).toBe(true);

    // Guest verifies audio & readies up
    room.handleMessage('p2', {
      type: 'UPDATE_STATUS',
      audioLive: true,
      ready: true,
    });

    // Non-host cannot start
    room.handleMessage('p2', { type: 'START_RUN' });
    expect(room.getPhase()).toBe('LOBBY');

    // Host starts synchronized countdown
    room.handleMessage('p1', { type: 'START_RUN' });
    expect(room.getPhase()).toBe('COUNTDOWN');
    const cdMsg = guest.received.find((m) => m.type === 'START_COUNTDOWN');
    expect(cdMsg).toBeDefined();
    if (cdMsg && cdMsg.type === 'START_COUNTDOWN') {
      expect(cdMsg.startAtServerMs).toBe(103_000);
      expect(cdMsg.riverSeed).toBe(123456789);
    }

    // Advance 3 seconds -> RUNNING phase
    fakeNow += 3000;
    vi.advanceTimersByTime(3000);
    expect(room.getPhase()).toBe('RUNNING');

    // Send skater states and verify 20 Hz WORLD_SNAPSHOT broadcast
    room.handleMessage('p1', {
      type: 'SKATER_STATE',
      state: {
        s: 45,
        d: 1.2,
        speed: 18,
        lateralVel: 0.5,
        posture: 'tuck',
        isChorus: false,
        t: fakeNow,
      },
    });
    fakeNow += 50;
    vi.advanceTimersByTime(50);

    const snaps = guest.received.filter((m) => m.type === 'WORLD_SNAPSHOT');
    expect(snaps.length).toBeGreaterThanOrEqual(1);
    const latestSnap = snaps[snaps.length - 1];
    if (latestSnap.type === 'WORLD_SNAPSHOT') {
      expect(latestSnap.states[0].id).toBe('p1');
      expect(latestSnap.states[0].s).toBe(45);
    }

    // Late joiner immediately receives RUNNING state + latest WORLD_SNAPSHOT
    const late = createMockPeer('p3');
    room.addPeer(late.handle, 'Charlie', 'seal');
    expect(
      late.received.some(
        (m) => m.type === 'ROOM_STATE' && m.phase === 'RUNNING'
      )
    ).toBe(true);
    expect(late.received.some((m) => m.type === 'WORLD_SNAPSHOT')).toBe(true);

    room.dispose();
  });

  it('migrates host to oldest remaining peer and invokes onEmpty when room empties', () => {
    let emptiedCode: string | null = null;
    const room = new RoomController({
      roomCode: 'WXYZ',
      onEmpty: (code) => {
        emptiedCode = code;
      },
    });

    const p1 = createMockPeer('p1');
    const p2 = createMockPeer('p2');
    const p3 = createMockPeer('p3');

    room.addPeer(p1.handle, 'Host1');
    room.addPeer(p2.handle, 'Guest2');
    room.addPeer(p3.handle, 'Guest3');

    // Host disconnects -> Guest2 (oldest) becomes host
    room.removePeer('p1');
    const rosterAfter = room.getPlayersSnapshot();
    expect(rosterAfter.find((p) => p.id === 'p2')?.isHost).toBe(true);
    expect(rosterAfter.find((p) => p.id === 'p3')?.isHost).toBe(false);

    // Remaining peers leave -> onEmpty fires
    room.removePeer('p2');
    room.removePeer('p3');
    expect(emptiedCode).toBe('WXYZ');
  });

  it('enforces unique animals per room (max 5) and allows host to kick only unready players', () => {
    const room = new RoomController({
      roomCode: 'UNIQ',
      streamUrl: 'https://www.twitch.tv/demo',
    });

    let p2KickedCallbackFired = false;
    const p1 = createMockPeer('p1');
    const p2 = createMockPeer('p2');
    (p2.handle as { onKicked?: () => void }).onKicked = () => {
      p2KickedCallbackFired = true;
    };

    expect(room.addPeer(p1.handle, 'Host', 'penguin')).toBe(true);
    // p2 asks for penguin (already taken) -> automatically assigned a different unique animal
    expect(room.addPeer(p2.handle, 'Guest', 'penguin')).toBe(true);

    const afterJoin = room.getPlayersSnapshot();
    expect(afterJoin.find((p) => p.id === 'p1')?.animal).toBe('penguin');
    expect(afterJoin.find((p) => p.id === 'p2')?.animal).toBe('polar_bear');

    // p2 tries to steal penguin -> rejected with ERROR
    room.handleMessage('p2', {
      type: 'UPDATE_STATUS',
      audioLive: false,
      ready: false,
      animal: 'penguin',
    });
    expect(p2.received.some((m) => m.type === 'ERROR')).toBe(true);
    expect(room.getPlayersSnapshot().find((p) => p.id === 'p2')?.animal).toBe(
      'polar_bear'
    );

    // p2 switches to free animal 'seal' -> succeeds
    room.handleMessage('p2', {
      type: 'UPDATE_STATUS',
      audioLive: false,
      ready: false,
      animal: 'seal',
    });
    expect(room.getPlayersSnapshot().find((p) => p.id === 'p2')?.animal).toBe(
      'seal'
    );

    // Non-host cannot kick
    room.handleMessage('p2', { type: 'KICK_PLAYER', targetId: 'p1' });
    expect(room.getPeerCount()).toBe(2);

    // Host cannot kick a ready player, and ready player cannot switch animals
    room.handleMessage('p2', {
      type: 'UPDATE_STATUS',
      audioLive: true,
      ready: true,
    });
    room.handleMessage('p2', {
      type: 'UPDATE_STATUS',
      audioLive: true,
      ready: true,
      animal: 'reindeer',
    });
    expect(room.getPlayersSnapshot().find((p) => p.id === 'p2')?.animal).toBe(
      'seal'
    );
    room.handleMessage('p1', { type: 'KICK_PLAYER', targetId: 'p2' });
    expect(room.getPeerCount()).toBe(2);

    // Once unready, host CAN kick p2 -> p2 receives KICKED and 'seal' is freed
    room.handleMessage('p2', {
      type: 'UPDATE_STATUS',
      audioLive: true,
      ready: false,
    });
    room.handleMessage('p1', { type: 'KICK_PLAYER', targetId: 'p2' });
    expect(room.getPeerCount()).toBe(1);
    expect(p2KickedCallbackFired).toBe(true);
    expect(p2.received.some((m) => m.type === 'KICKED')).toBe(true);

    // Fill room up to 8 unique animals; 9th player rejected
    const p3 = createMockPeer('p3');
    const p4 = createMockPeer('p4');
    const p5 = createMockPeer('p5');
    const p6 = createMockPeer('p6');
    const p7 = createMockPeer('p7');
    const p8 = createMockPeer('p8');
    const p9 = createMockPeer('p9');
    const p10 = createMockPeer('p10');
    expect(room.addPeer(p3.handle, 'P3')).toBe(true);
    expect(room.addPeer(p4.handle, 'P4')).toBe(true);
    expect(room.addPeer(p5.handle, 'P5')).toBe(true);
    expect(room.addPeer(p6.handle, 'P6')).toBe(true);
    expect(room.addPeer(p7.handle, 'P7')).toBe(true);
    expect(room.addPeer(p8.handle, 'P8')).toBe(true);
    expect(room.addPeer(p9.handle, 'P9')).toBe(true);
    expect(room.addPeer(p10.handle, 'P10')).toBe(false);
    expect(new Set(room.getPlayersSnapshot().map((p) => p.animal)).size).toBe(8);

    room.dispose();
  });

  it('appends (2), (3), (4) for duplicate display names and caps rooms at 8 players', () => {
    const room = new RoomController({
      roomCode: 'DUPS',
      streamUrl: 'https://www.twitch.tv/demo',
    });

    const peers = Array.from({ length: 9 }, (_, i) => createMockPeer(`u${i + 1}`));
    expect(room.addPeer(peers[0].handle, 'Alice')).toBe(true);
    expect(room.addPeer(peers[1].handle, 'Alice')).toBe(true);
    expect(room.addPeer(peers[2].handle, 'alice')).toBe(true);
    expect(room.addPeer(peers[3].handle, 'Alice')).toBe(true);
    expect(room.addPeer(peers[4].handle, 'Bob')).toBe(true);
    expect(room.addPeer(peers[5].handle, 'Bob')).toBe(true);
    expect(room.addPeer(peers[6].handle, 'Charlie')).toBe(true);
    expect(room.addPeer(peers[7].handle, 'Dana')).toBe(true);

    // 9th player rejected by 8-player cap
    expect(room.addPeer(peers[8].handle, 'Eve')).toBe(false);
    expect(peers[8].received.some((m) => m.type === 'ERROR')).toBe(true);

    const names = room.getPlayersSnapshot().map((p) => p.name);
    expect(names).toEqual([
      'Alice',
      'Alice(2)',
      'alice(3)',
      'Alice(4)',
      'Bob',
      'Bob(2)',
      'Charlie',
      'Dana',
    ]);

    room.dispose();
  });

  it('lets host set maxPlayers down to 1 (or current count) and up to 8', () => {
    const room = new RoomController({
      roomCode: 'CAPS',
      streamUrl: 'https://www.twitch.tv/demo',
    });

    const host = createMockPeer('h1');
    const guest1 = createMockPeer('g1');
    const guest2 = createMockPeer('g2');

    expect(room.addPeer(host.handle, 'Host')).toBe(true);
    expect(room.getMaxPlayers()).toBe(8);

    // Host locks room to 1 player (themselves only) -> guest1 cannot join
    room.handleMessage('h1', { type: 'SET_MAX_PLAYERS', maxPlayers: 1 });
    expect(room.getMaxPlayers()).toBe(1);
    expect(room.addPeer(guest1.handle, 'Guest1')).toBe(false);

    // Host raises limit to 2 -> guest1 joins, guest2 rejected
    room.handleMessage('h1', { type: 'SET_MAX_PLAYERS', maxPlayers: 2 });
    expect(room.getMaxPlayers()).toBe(2);
    expect(room.addPeer(guest1.handle, 'Guest1')).toBe(true);
    expect(room.addPeer(guest2.handle, 'Guest2')).toBe(false);

    // Non-host cannot change maxPlayers
    room.handleMessage('g1', { type: 'SET_MAX_PLAYERS', maxPlayers: 6 });
    expect(room.getMaxPlayers()).toBe(2);

    // Host trying to lower below current player count (2) clamps at 2
    room.handleMessage('h1', { type: 'SET_MAX_PLAYERS', maxPlayers: 1 });
    expect(room.getMaxPlayers()).toBe(2);

    room.dispose();
  });

  it('syncs host-generated orbs to all guests, removes collected orbs globally, and catches up late joiners', () => {
    vi.useFakeTimers();
    const room = new RoomController({
      roomCode: 'ORBS',
      streamUrl: 'https://www.twitch.tv/demo',
      countdownMs: 500,
    });

    const host = createMockPeer('h1');
    const guest1 = createMockPeer('g1');
    room.addPeer(host.handle, 'Host');
    room.addPeer(guest1.handle, 'Guest1');

    room.handleMessage('h1', { type: 'UPDATE_STATUS', audioLive: true, ready: true });
    room.handleMessage('g1', { type: 'UPDATE_STATUS', audioLive: true, ready: true });
    room.handleMessage('h1', { type: 'START_RUN' });
    vi.advanceTimersByTime(600);
    expect(room.getPhase()).toBe('RUNNING');

    host.received.length = 0;
    guest1.received.length = 0;

    // Non-host attempt to spawn orbs is ignored
    room.handleMessage('g1', {
      type: 'ORB_SPAWN_BATCH',
      orbs: [{ id: 99, bandIndex: 1, s: 50, d: 2, chorusFactor: 0, treeSOffset: 0 }],
    });
    expect(host.received.some((m) => m.type === 'ORB_SPAWN_BATCH')).toBe(false);

    // Host spawns two orbs -> guest receives exact batch; host does not get echoed back
    room.handleMessage('h1', {
      type: 'ORB_SPAWN_BATCH',
      orbs: [
        { id: 1, bandIndex: 0, s: 65, d: -2.5, chorusFactor: 0.2, treeSOffset: 0 },
        { id: 2, bandIndex: 3, s: 65, d: 2.5, chorusFactor: 0.2, treeSOffset: -3.2 },
      ],
    });
    expect(host.received.some((m) => m.type === 'ORB_SPAWN_BATCH')).toBe(false);
    const spawnMsg = guest1.received.find((m) => m.type === 'ORB_SPAWN_BATCH');
    expect(spawnMsg).toBeDefined();
    if (spawnMsg?.type === 'ORB_SPAWN_BATCH') {
      expect(spawnMsg.orbs.map((o) => o.id)).toEqual([1, 2]);
    }

    // Guest collects orb #1 -> host receives ORB_COLLECTED; duplicate collect is ignored
    room.handleMessage('g1', { type: 'ORB_COLLECT', orbId: 1 });
    room.handleMessage('h1', { type: 'ORB_COLLECT', orbId: 1 });
    const collectMsgsOnHost = host.received.filter((m) => m.type === 'ORB_COLLECTED');
    expect(collectMsgsOnHost).toHaveLength(1);
    if (collectMsgsOnHost[0].type === 'ORB_COLLECTED') {
      expect(collectMsgsOnHost[0].orbId).toBe(1);
      expect(collectMsgsOnHost[0].collectorId).toBe('g1');
    }
    expect(guest1.received.some((m) => m.type === 'ORB_COLLECTED')).toBe(false);

    // Late joiner joins mid-run -> only receives uncollected orb #2
    const late = createMockPeer('g2');
    room.addPeer(late.handle, 'Late');
    const lateBatch = late.received.find((m) => m.type === 'ORB_SPAWN_BATCH');
    expect(lateBatch).toBeDefined();
    if (lateBatch?.type === 'ORB_SPAWN_BATCH') {
      expect(lateBatch.orbs.map((o) => o.id)).toEqual([2]);
    }

    room.dispose();
    vi.useRealTimers();
  });
});
