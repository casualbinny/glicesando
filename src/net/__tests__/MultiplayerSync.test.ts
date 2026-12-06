import { describe, expect, it } from 'vitest';
import {
  AUTO_CATCHUP_RELEASE_GAP_M,
  AUTO_CATCHUP_TRIGGER_GAP_M,
  PATH_RETENTION_DISTANCE_M,
  STRAGGLER_TELEPORT_GAP_M,
  STRAGGLER_TELEPORT_OFFSET_M,
  TimestampedNetState,
  checkWakeDrafting,
  computeAutoCatchUpBoost,
  computeLeaderboardRankings,
  computeMedianS,
  computePackCatchUp,
  computeStragglerTeleport,
  interpolateHermiteState,
} from '../../game/RemoteSkaterManager';
import {
  SKATER_COLLISION_LAT_DIST,
  SkaterController,
} from '../../game/SkaterController';
import { RiverSpline } from '../../world/RiverSpline';
import { mulberry32 } from '../../world/prng';
import { selectCompactLeaderboardEntries } from '../../ui/LobbyOverlay';
import { computeBassDrift, resolveWebSocketUrl } from '../RoomClient';
import {
  LATE_JOIN_BEHIND_LEADER_M,
  computeLateJoinSpawnS,
} from '../rtcHost';

describe('Lobby 10 Hz Bass Drift Correlator', () => {
  it('detects a guest stream running ~3.8 s behind host with high correlation', () => {
    const sampleRate = 10;
    const total = 100; // 10 seconds at 10 Hz
    const lagSamples = 38; // +3.8 s behind host

    // Deterministic non-repeating livestream bass envelope over 16 seconds
    const rng = mulberry32(424242);
    const stream: number[] = [];
    for (let i = 0; i < total + lagSamples + 10; i++) {
      const hit = rng() > 0.72 ? 0.65 + rng() * 0.35 : 0.04 + rng() * 0.08;
      stream.push(hit);
    }

    const hostBuf: number[] = [];
    const localBuf: number[] = [];
    for (let i = 0; i < total; i++) {
      hostBuf.push(stream[i + lagSamples]);
      // Guest hears what host heard 3.8 s earlier
      localBuf.push(stream[i]);
    }

    const res = computeBassDrift(localBuf, hostBuf, sampleRate);
    expect(res.correlation).toBeGreaterThan(0.85);
    expect(res.lagSec).toBeCloseTo(3.8, 1);
    expect(res.shouldWarn).toBe(true);
    expect(res.label).toContain('behind host');
  });

  it('does not warn when streams are closely synced (lag <= 1.5 s)', () => {
    const hostBuf: number[] = [];
    const localBuf: number[] = [];
    for (let i = 0; i < 100; i++) {
      const v = i % 9 === 0 ? 0.85 : 0.1;
      hostBuf.push(v);
      localBuf.push((i - 6) % 9 === 0 ? 0.85 : 0.1); // 0.6 s lag
    }
    const res = computeBassDrift(localBuf, hostBuf, 10);
    expect(res.shouldWarn).toBe(false);
    expect(res.label).toBeNull();
  });
});

describe('RemoteSkaterManager interpolation, drafting & pack catch-up', () => {
  it('smoothly interpolates (s, d) via cubic Hermite 90 ms behind snapshots', () => {
    const buffer: TimestampedNetState[] = [
      {
        serverMs: 1000,
        state: {
          id: 'r1',
          s: 100,
          d: -2,
          speed: 20,
          lateralVel: 4,
          posture: 'upright',
          isChorus: false,
          t: 1000,
          activeCombo: 'same_color',
          activeComboBand: 4,
          comboLevel: 3,
          isShielded: true,
          trickKind: 'same_color',
          trickProgress: 0.2,
        },
      },
      {
        serverMs: 1100,
        state: {
          id: 'r1',
          s: 102,
          d: -1.6,
          speed: 20,
          lateralVel: 4,
          posture: 'tuck',
          isChorus: false,
          t: 1100,
          activeCombo: 'same_color',
          activeComboBand: 4,
          comboLevel: 3,
          isShielded: true,
          trickKind: 'same_color',
          trickProgress: 0.6,
        },
      },
    ];

    const mid = interpolateHermiteState(buffer, 1050);
    expect(mid).not.toBeNull();
    expect(mid!.s).toBeCloseTo(101.0, 3);
    expect(mid!.d).toBeCloseTo(-1.8, 3);
    expect(mid!.activeCombo).toBe('same_color');
    expect(mid!.activeComboBand).toBe(4);
    expect(mid!.comboLevel).toBe(3);
    expect(mid!.isShielded).toBe(true);
    expect(mid!.trickKind).toBe('same_color');
    expect(mid!.trickProgress).toBeCloseTo(0.4, 3);
  });

  it('checks peloton wake drafting window (3..18 m behind, <= 1.4 m lateral) and reduces drag by 45%', () => {
    const remotes = [{ id: 'r1', s: 110, d: 2.0 }];

    // Inside wake (10 m behind, 0.8 m lateral)
    expect(checkWakeDrafting(100, 2.8, remotes).isDrafting).toBe(true);
    // Too close (< 3 m behind)
    expect(checkWakeDrafting(108, 2.0, remotes).isDrafting).toBe(false);
    // Too far (> 18 m behind)
    expect(checkWakeDrafting(90, 2.0, remotes).isDrafting).toBe(false);
    // Too wide laterally (> 1.4 m)
    expect(checkWakeDrafting(100, 3.6, remotes).isDrafting).toBe(false);

    // Verify SkaterController drag reduction while drafting
    const normal = new SkaterController();
    const drafting = new SkaterController();
    normal.state.speed = 26;
    drafting.state.speed = 26;

    for (let i = 0; i < 60; i++) {
      normal.update(1 / 60, { steer: 0, tuck: false, stridePushPressed: false }, 0, 0, 16);
      drafting.update(
        1 / 60,
        { steer: 0, tuck: false, stridePushPressed: false },
        0,
        0,
        16,
        [],
        { isDrafting: true }
      );
    }
    expect(drafting.state.isDrafting).toBe(true);
    expect(drafting.state.speed).toBeGreaterThan(normal.state.speed + 0.8);
  });

  it('computes pack median for late joiners and triggers pack catch-up beyond 120 m', () => {
    expect(computeMedianS([100, 140, 120])).toBe(120);
    expect(computeMedianS([100, 140])).toBe(120);

    const near = computePackCatchUp(100, [190, 220]);
    expect(near.canCatchUp).toBe(false);

    const far = computePackCatchUp(100, [250, 310]);
    expect(far.canCatchUp).toBe(true);
    expect(far.gapMeters).toBe(150);
  });

  it('orders live multiplayer leaderboard standings descending by distance with deterministic tie-breaking and combo states', () => {
    const players = [
      { id: 'p1', name: 'Alvin', color: '#38bdf8' },
      { id: 'p2', name: 'Nova', color: '#f472b6' },
      { id: 'p3', name: 'Kai', color: '#4ade80' },
    ];
    const remotes = new Map([
      ['p2', { s: 312.4, activeCombo: 'same_color' as const, activeComboBand: 0 }],
      ['p3', { s: 240.0, activeCombo: 'ultimate' as const, activeComboBand: -1 }],
    ]);

    const standings = computeLeaderboardRankings(
      players,
      'p1',
      { s: 275.2, activeCombo: 'same_color', activeComboBand: 4 },
      remotes
    );
    expect(standings.map((e) => e.id)).toEqual(['p2', 'p1', 'p3']);
    expect(standings[0].isSelf).toBe(false);
    expect(standings[0].activeCombo).toBe('same_color');
    expect(standings[0].activeComboBand).toBe(0);
    expect(standings[1].isSelf).toBe(true);
    expect(standings[1].s).toBeCloseTo(275.2, 2);
    expect(standings[1].activeComboBand).toBe(4);
    expect(standings[2].activeCombo).toBe('ultimate');

    // Tied at start line preserves original join order
    const tied = computeLeaderboardRankings(
      players,
      'p1',
      { s: 0, activeCombo: 'none', activeComboBand: -1 },
      new Map()
    );
    expect(tied.map((e) => e.id)).toEqual(['p1', 'p2', 'p3']);

    // Compact mobile leaderboard shows #1 + player's actual rank, or #1 + #2 when player is #1
    const compactMid = selectCompactLeaderboardEntries([
      { id: 'p2', name: 'Nova', color: '#f472b6', s: 400, isSelf: false, activeCombo: 'none', activeComboBand: -1 },
      { id: 'p3', name: 'Kai', color: '#4ade80', s: 350, isSelf: false, activeCombo: 'none', activeComboBand: -1 },
      { id: 'p4', name: 'Mina', color: '#fbbf24', s: 300, isSelf: false, activeCombo: 'none', activeComboBand: -1 },
      { id: 'p1', name: 'Alvin', color: '#38bdf8', s: 250, isSelf: true, activeCombo: 'none', activeComboBand: -1 },
    ]);
    expect(compactMid.map((r) => [r.rank, r.entry.id])).toEqual([
      [1, 'p2'],
      [4, 'p1'],
    ]);

    const compactLeader = selectCompactLeaderboardEntries([
      { id: 'p1', name: 'Alvin', color: '#38bdf8', s: 400, isSelf: true, activeCombo: 'none', activeComboBand: -1 },
      { id: 'p2', name: 'Nova', color: '#f472b6', s: 350, isSelf: false, activeCombo: 'none', activeComboBand: -1 },
      { id: 'p3', name: 'Kai', color: '#4ade80', s: 300, isSelf: false, activeCombo: 'none', activeComboBand: -1 },
    ]);
    expect(compactLeader.map((r) => [r.rank, r.entry.id])).toEqual([
      [1, 'p1'],
      [2, 'p2'],
    ]);
  });

  it('pushes both skaters together when one pushes a neutral skater, and holds equilibrium when pushing in opposite directions', () => {
    const dt = 1 / 60;

    // 1. Player A (left) pushes RIGHT (+1) into neutral Player B (right, steer = 0) -> BOTH move right together!
    const aPush = new SkaterController();
    const bNeutral = new SkaterController();
    aPush.state.s = 50;
    aPush.state.d = -0.58;
    bNeutral.state.s = 50;
    bNeutral.state.d = 0.58;

    for (let i = 0; i < 45; i++) {
      const aSnap = {
        id: 'a',
        s: aPush.state.s,
        d: aPush.state.d,
        speed: aPush.state.speed,
        lateralVel: aPush.state.lateralVel,
        steer: 1,
      };
      const bSnap = {
        id: 'b',
        s: bNeutral.state.s,
        d: bNeutral.state.d,
        speed: bNeutral.state.speed,
        lateralVel: bNeutral.state.lateralVel,
        steer: 0,
      };
      aPush.update(
        dt,
        { steer: 1, tuck: false, stridePushPressed: false },
        0,
        0,
        16,
        [],
        { selfId: 'a', colliders: [bSnap] }
      );
      bNeutral.update(
        dt,
        { steer: 0, tuck: false, stridePushPressed: false },
        0,
        0,
        16,
        [],
        { selfId: 'b', colliders: [aSnap] }
      );
    }

    // Both moved significantly RIGHT, and A stayed to the left of B without clipping through!
    expect(aPush.state.d).toBeGreaterThan(2.0);
    expect(bNeutral.state.d).toBeGreaterThan(3.0);
    expect(bNeutral.state.d - aPush.state.d).toBeGreaterThan(SKATER_COLLISION_LAT_DIST * 0.75);

    // 2. Opposing pushes: A pushes RIGHT (+1) while B pushes LEFT (-1) -> Equilibrium!
    const aEq = new SkaterController();
    const bEq = new SkaterController();
    aEq.state.s = 50;
    aEq.state.d = -0.6;
    bEq.state.s = 50;
    bEq.state.d = 0.6;

    for (let i = 0; i < 60; i++) {
      const aSnap = {
        id: 'a',
        s: aEq.state.s,
        d: aEq.state.d,
        speed: aEq.state.speed,
        lateralVel: aEq.state.lateralVel,
        steer: 1,
      };
      const bSnap = {
        id: 'b',
        s: bEq.state.s,
        d: bEq.state.d,
        speed: bEq.state.speed,
        lateralVel: bEq.state.lateralVel,
        steer: -1,
      };
      aEq.update(
        dt,
        { steer: 1, tuck: false, stridePushPressed: false },
        0,
        0,
        16,
        [],
        { selfId: 'a', colliders: [bSnap] }
      );
      bEq.update(
        dt,
        { steer: -1, tuck: false, stridePushPressed: false },
        0,
        0,
        16,
        [],
        { selfId: 'b', colliders: [aSnap] }
      );
    }

    // Held right around their starting contact equilibrium with near-zero lateral velocity
    expect(Math.abs(aEq.state.d - -0.6)).toBeLessThan(0.25);
    expect(Math.abs(bEq.state.d - 0.6)).toBeLessThan(0.25);
    expect(Math.abs(aEq.state.lateralVel)).toBeLessThan(0.6);
    expect(Math.abs(bEq.state.lateralVel)).toBeLessThan(0.6);
    expect(bEq.state.d - aEq.state.d).toBeGreaterThanOrEqual(SKATER_COLLISION_LAT_DIST - 0.15);
  });
});

describe('Deterministic Seeded RiverSpline', () => {
  it('generates identical geometry for the same riverSeed and distinct geometry for different seeds', () => {
    const a = new RiverSpline(0, 987654321);
    const b = new RiverSpline(0, 987654321);
    const c = new RiverSpline(0, 111222333);

    let prevZ = Number.POSITIVE_INFINITY;
    let diffCount = 0;

    for (let s = 0; s <= 300; s += 10) {
      a.advanceWindow(s);
      b.advanceWindow(s);
      c.advanceWindow(s);

      const sa = a.sample(s);
      const sb = b.sample(s);
      const sc = c.sample(s);

      expect(sa.x).toBeCloseTo(sb.x, 6);
      expect(sa.z).toBeCloseTo(sb.z, 6);
      expect(sa.heading).toBeCloseTo(sb.heading, 6);
      expect(sa.halfWidth).toBeCloseTo(sb.halfWidth, 6);

      // Strictly forward along -Z and valid width range
      expect(sa.z).toBeLessThan(prevZ);
      prevZ = sa.z;
      expect(sa.halfWidth * 2).toBeGreaterThanOrEqual(29);
      expect(sa.halfWidth * 2).toBeLessThanOrEqual(35);

      if (Math.abs(sa.x - sc.x) > 0.5) {
        diffCount++;
      }
    }

    expect(diffCount).toBeGreaterThan(10);
  });
});

describe('resolveWebSocketUrl', () => {
  it('normalizes https/http/wss URLs to WebSocket endpoints with /ws default path', () => {
    expect(resolveWebSocketUrl('https://glicesando-relay.onrender.com')).toBe(
      'wss://glicesando-relay.onrender.com/ws'
    );
    expect(resolveWebSocketUrl('http://localhost:8787')).toBe(
      'ws://localhost:8787/ws'
    );
    expect(resolveWebSocketUrl('wss://example.com/custom')).toBe(
      'wss://example.com/custom'
    );
  });
});

describe('Auto-catch-up speed boost (>500 m gap)', () => {
  it('activates beyond 500 m behind the leader, holds via hysteresis until 400 m, and caps speed at Color Combo 1', () => {
    expect(AUTO_CATCHUP_TRIGGER_GAP_M).toBe(500);
    expect(AUTO_CATCHUP_RELEASE_GAP_M).toBe(400);

    // Below 500 m -> inactive
    const below = computeAutoCatchUpBoost(
      100,
      { s: 100 + AUTO_CATCHUP_TRIGGER_GAP_M, speed: 40 },
      false
    );
    expect(below.active).toBe(false);

    // Beyond 500 m against a fast leader -> activates, capped at Color Combo 1 max (36 m/s)
    const triggered = computeAutoCatchUpBoost(
      100,
      { s: 100 + AUTO_CATCHUP_TRIGGER_GAP_M + 10, speed: 48 },
      false
    );
    expect(triggered.active).toBe(true);
    expect(triggered.targetSpeed).toBe(36);

    // Beyond 500 m against a slow cruising leader -> pushes gently at Color Combo 1 floor (28 m/s)
    const slowLead = computeAutoCatchUpBoost(
      100,
      { s: 100 + AUTO_CATCHUP_TRIGGER_GAP_M + 10, speed: 16 },
      false
    );
    expect(slowLead.active).toBe(true);
    expect(slowLead.targetSpeed).toBe(28);

    // Stays active while closing the gap between 500 m and 400 m
    const holding = computeAutoCatchUpBoost(
      300,
      { s: 300 + AUTO_CATCHUP_RELEASE_GAP_M + 50, speed: 48 },
      true
    );
    expect(holding.active).toBe(true);

    // Releases once within 400 m
    const released = computeAutoCatchUpBoost(
      400,
      { s: 400 + AUTO_CATCHUP_RELEASE_GAP_M, speed: 48 },
      true
    );
    expect(released.active).toBe(false);
    expect(released.targetSpeed).toBe(0);

    // Verify SkaterController accelerates smoothly up to targetSpeed without exceeding Color Combo 1
    const skater = new SkaterController();
    for (let i = 0; i < 300; i++) {
      skater.update(
        1 / 60,
        { steer: 0, tuck: false, stridePushPressed: false },
        0,
        0,
        16,
        [],
        { catchUpTargetSpeed: triggered.targetSpeed }
      );
    }
    expect(skater.state.catchUpActive).toBe(true);
    expect(skater.state.speed).toBeGreaterThan(34);
    expect(skater.state.speed).toBeLessThanOrEqual(triggered.targetSpeed + 0.01);
  });
});

describe('Late-join spawn placement (400 m behind leader)', () => {
  it('places late joiners 400 m behind the current pack leader, clamped at 0 m early in the run', () => {
    expect(LATE_JOIN_BEHIND_LEADER_M).toBe(400);
    expect(computeLateJoinSpawnS(0)).toBe(0);
    expect(computeLateJoinSpawnS(250)).toBe(0);
    expect(computeLateJoinSpawnS(400)).toBe(0);
    expect(computeLateJoinSpawnS(950)).toBe(550);
    expect(computeLateJoinSpawnS(2450.5)).toBeCloseTo(2050.5, 4);
  });
});

describe('Straggler >1000 m teleport to -400 m leader mark', () => {
  it('teleports any player falling >1000 m behind the leader to leader - 400 m', () => {
    expect(STRAGGLER_TELEPORT_GAP_M).toBe(1000);
    expect(STRAGGLER_TELEPORT_OFFSET_M).toBe(400);
    expect(PATH_RETENTION_DISTANCE_M).toBe(1000);

    // At or below 1000 m -> no teleport
    expect(computeStragglerTeleport(500, { s: 1500 }).shouldTeleport).toBe(false);
    expect(computeStragglerTeleport(500, null).shouldTeleport).toBe(false);

    // Beyond 1000 m -> teleports to leaderS - 400 m
    const tp = computeStragglerTeleport(500, { s: 1501 });
    expect(tp.shouldTeleport).toBe(true);
    expect(tp.targetS).toBe(1101);
    expect(tp.gapMeters).toBe(1001);
  });
});
