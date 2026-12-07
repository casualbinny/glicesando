import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AudioAnalyzer, AudioFeatures } from '../../audio/AudioAnalyzer';
import {
  SKATER_BANK_MARGIN,
  TUCK_TRAIL_HALF_WIDTH,
} from '../../game/SkaterController';
import {
  SharedHoldRibbonExtend,
  SharedHoldRibbonSpawn,
  SharedOrbSpawn,
} from '../../net/protocol';
import {
  IceGenerator,
  MAX_ACTIVE_ORBS,
  MIN_ORB_LATERAL_GAP,
  ORB_HITBOX_RADIUS,
  ORB_WALL_MARGIN,
  RIBBON_STRICT_HOLD_GRACE_SEC,
  doesTrailBandHitOrb,
  spreadConcurrentLanes,
} from '../IceGenerator';
import { ProceduralTextureSet } from '../ProceduralTextures';
import { RiverSpline } from '../RiverSpline';

function makeBeatFeatures(
  triggeredBands: number[],
  bandSustained: boolean[] = [false, false, false, false, false, false, false]
): AudioFeatures {
  const zeroBands = {
    subBass: 0,
    midBass: 0,
    lowMids: 0,
    centerMids: 0,
    upperMids: 0,
    presence: 0,
    brilliance: 0,
  };
  return {
    bands: { ...zeroBands },
    bandPans: { ...zeroBands },
    bandLevels: [0, 0, 0, 0, 0, 0, 0],
    bandPansArray: [0, 0, 0, 0, 0, 0, 0],
    bandFluxes: [0, 0, 0, 0, 0, 0, 0],
    triggeredBands,
    bandSustained,
    bandHoldStrength: bandSustained.map((s) => (s ? 0.8 : 0)),
    midRMS: 0.4,
    sideRMS: 0.1,
    currentRMS: 0.4,
    stereoWidth: 0.2,
    bassFlux: 0.3,
    trebleFlux: 0.3,
    leadSustain: 0,
    pitchContour: 0,
    relativeEnergy: 1,
    bassLevel: 0.5,
    trebleLevel: 0.5,
    bassPan: 0,
    midPan: 0,
    treblePan: 0,
    bassOnset: true,
    trebleOnset: false,
    leadActive: false,
    isChorusSurge: false,
    chorusJustStarted: false,
  };
}

function createTestIceGenerator(): IceGenerator {
  const spline = new RiverSpline(0, 42);
  const scene = new THREE.Scene();
  const fakeTextures = {
    particleTexture: new THREE.Texture(),
  } as unknown as ProceduralTextureSet;
  return new IceGenerator(spline, fakeTextures, scene);
}

describe('Concurrent multi-orb spawning', () => {
  it('separates concurrent beat orbs across the river with at least MIN_ORB_LATERAL_GAP clearance', () => {
    const usableHalf = 12.0;
    // 4 concurrent notes all clustered near center
    const resolved = spreadConcurrentLanes([0, 0.2, -0.1, 0.3], usableHalf);
    expect(resolved).toHaveLength(4);

    const sorted = [...resolved].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length; i++) {
      expect(sorted[i]).toBeGreaterThanOrEqual(-usableHalf);
      expect(sorted[i]).toBeLessThanOrEqual(usableHalf);
      if (i > 0) {
        expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(
          MIN_ORB_LATERAL_GAP - 1e-4
        );
      }
    }
  });

  it('keeps concurrent notes cleanly separated even when pushed against a riverbank', () => {
    const usableHalf = 10.0;
    const resolved = spreadConcurrentLanes([9.8, 9.9, 10.0, 9.5], usableHalf);
    const sorted = [...resolved].sort((a, b) => a - b);

    expect(sorted[sorted.length - 1]).toBeLessThanOrEqual(usableHalf);
    expect(sorted[0]).toBeGreaterThanOrEqual(-usableHalf);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(
        MIN_ORB_LATERAL_GAP - 1e-4
      );
    }
  });

  it('triggers multiple concurrent frequency bands simultaneously on a multi-instrument chord', () => {
    const analyzer = new AudioAnalyzer();
    const bins = 1024;
    const binHz = 44100 / 2048;
    const freqL = new Uint8Array(bins);
    const freqR = new Uint8Array(bins);
    const timeL = new Float32Array(2048);
    const timeR = new Float32Array(2048);

    // Prime silent frame
    analyzer.processBuffers(freqL, freqR, timeL, timeR, 44100, 0.016, 1.0);

    // Simultaneous bass (100Hz), midrange vocal (1200Hz), and treble cymbal (9000Hz)
    for (let i = 0; i < timeL.length; i++) {
      const s = Math.sin((i / timeL.length) * Math.PI * 16) * 0.35;
      timeL[i] = s;
      timeR[i] = s;
    }
    const spike = (minHz: number, maxHz: number) => {
      const a = Math.max(1, Math.floor(minHz / binHz));
      const b = Math.min(bins - 1, Math.ceil(maxHz / binHz));
      for (let k = a; k <= b; k++) {
        freqL[k] = 220;
        freqR[k] = 220;
      }
    };
    spike(80, 180);
    spike(900, 1600);
    spike(8000, 12000);

    const feat = analyzer.processBuffers(freqL, freqR, timeL, timeR, 44100, 0.016, 1.0);
    expect(feat.triggeredBands.length).toBeGreaterThanOrEqual(3);
  });
});

describe('Multiplayer gap orb spawning', () => {
  it('continues spawning orbs ahead of a far-ahead guest even after > MAX_ACTIVE_ORBS accumulate behind them', () => {
    const iceGen = createTestIceGenerator();
    const spawnedAll: SharedOrbSpawn[] = [];
    const beat = makeBeatFeatures([0, 2, 4, 6]);

    // Host stays near s = 0 at 14 m/s while a fast guest pulls far ahead at 45 m/s
    let guestS = 60;
    const hostS = 10;
    for (let step = 0; step < 30; step++) {
      guestS += 18;
      iceGen.update(0.25, hostS, 14, beat, 1.45, 0, undefined, undefined, {
        generateOrbs: true,
        spawnAnchorS: guestS,
        spawnAnchorSpeed: 45,
        spawnLeadExtraDist: 45 * 0.25,
        onSpawnOrbs: (batch) => spawnedAll.push(...batch),
      });
    }

    // Must exceed MAX_ACTIVE_ORBS (48) without stalling and keep spawning ahead of the guest
    expect(spawnedAll.length).toBeGreaterThan(MAX_ACTIVE_ORBS * 2);
    const lastOrb = spawnedAll[spawnedAll.length - 1];
    expect(lastOrb.s).toBeGreaterThan(guestS + 55);
  });

  it('scales lookahead with spawnAnchorSpeed + spawnLeadExtraDist rather than slow host speed', () => {
    const iceGen = createTestIceGenerator();
    const batch: SharedOrbSpawn[] = [];
    const beat = makeBeatFeatures([1]);

    // Slow host (14 m/s) spawning for a fast remote guest (50 m/s at s = 400)
    iceGen.update(0.2, 50, 14, beat, 1.45, 0, undefined, undefined, {
      generateOrbs: true,
      spawnAnchorS: 400,
      spawnAnchorSpeed: 50,
      spawnLeadExtraDist: 12.5,
      onSpawnOrbs: (b) => batch.push(...b),
    });

    expect(batch).toHaveLength(1);
    // Expected lookahead = 50 * 1.45 + 12.5 = 85 m (not host's 28 m clamp)
    expect(batch[0].s).toBeCloseTo(485, 2);
  });

  it('recovers lastSpawnS immediately if a far-ahead pack leader disconnects', () => {
    const iceGen = createTestIceGenerator();
    const beat = makeBeatFeatures([2]);
    let lastBatch: SharedOrbSpawn[] = [];

    // Leader way ahead at s = 800
    iceGen.update(0.2, 50, 14, beat, 1.45, 0, undefined, undefined, {
      generateOrbs: true,
      spawnAnchorS: 800,
      spawnAnchorSpeed: 40,
      onSpawnOrbs: (b) => {
        lastBatch = b;
      },
    });
    expect(lastBatch[0].s).toBeGreaterThan(850);

    // Leader disconnects -> spawnAnchorS drops back to host at s = 60
    lastBatch = [];
    iceGen.update(0.2, 60, 14, beat, 1.45, 0, undefined, undefined, {
      generateOrbs: true,
      spawnAnchorS: 60,
      spawnAnchorSpeed: 14,
      onSpawnOrbs: (b) => {
        lastBatch = b;
      },
    });
    expect(lastBatch).toHaveLength(1);
    // Spawns right ahead of host (~60 + 28 = 88 m), NOT stuck at 860+ m
    expect(lastBatch[0].s).toBeLessThan(110);
    expect(lastBatch[0].s).toBeGreaterThan(80);
  });

  it('places incoming network orbs directly on ice when a fast guest would pass them before snowball landing', () => {
    const iceGen = createTestIceGenerator();
    // Guest moving at 50 m/s at s = 200; orb arrives 25 m ahead (snowball flight takes 0.56 s = 28 m)
    iceGen.spawnNetworkOrbs(
      [{ id: 101, bandIndex: 3, s: 225, d: 0, chorusFactor: 0, treeSOffset: 0 }],
      200,
      undefined,
      50
    );

    // Orb should already be immediately collectible without waiting 0.56 s for a snowball to land
    const collected = iceGen.collectOrbsAt(225, 0, 224, 0);
    expect(collected).toHaveLength(1);
    expect(collected[0].id).toBe(101);
  });
});

describe('Multiplayer combo disruption (especially front runner)', () => {
  it('injects wrong-color spoiler orbs on the front runner path even on a safe-only beat and pushes safe orbs away', () => {
    const iceGen = createTestIceGenerator();
    const batch: SharedOrbSpawn[] = [];
    // Beat triggers ONLY band 2, which is the front runner's safe band
    const safeOnlyBeat = makeBeatFeatures([2]);

    iceGen.update(0.2, 200, 34, safeOnlyBeat, 1.45, 0, undefined, undefined, {
      generateOrbs: true,
      spawnAnchorS: 200,
      spawnAnchorSpeed: 34,
      multiplayerComboTargets: [
        {
          id: 'guest-1',
          activeCombo: 'same_color',
          safeBandIndex: 2,
          s: 200,
          d: 3.0,
          speed: 34,
          lateralVel: 2.0,
          isFrontRunner: true,
        },
      ],
      onSpawnOrbs: (b) => batch.push(...b),
    });

    // Should inject 1 wrong-color spoiler orb in addition to the triggered safe orb
    const breakers = batch.filter((o) => o.bandIndex !== 2);
    const safes = batch.filter((o) => o.bandIndex === 2);
    expect(breakers.length).toBe(1);
    expect(safes.length).toBe(1);

    // Predicted front-runner d = 3.0 + 2.0 * 0.42 = 3.84
    const predictedD = 3.0 + 2.0 * 0.42;
    const closestBreakerDist = Math.min(
      ...breakers.map((b) => Math.abs(b.d - predictedD))
    );
    const safeDist = Math.abs(safes[0].d - predictedD);

    // Primary breaker sits near the front runner's predicted path; safe orb is pushed off-line
    expect(closestBreakerDist).toBeLessThan(1.2);
    expect(safeDist).toBeGreaterThan(2.5);

    // All concurrent orbs still preserve >= MIN_ORB_LATERAL_GAP so the gauntlet remains dodgeable
    const sortedDs = batch.map((o) => o.d).sort((a, b) => a - b);
    for (let i = 1; i < sortedDs.length; i++) {
      expect(sortedDs[i] - sortedDs[i - 1]).toBeGreaterThanOrEqual(
        MIN_ORB_LATERAL_GAP - 1e-4
      );
    }
  });

  it('does NOT interrupt non-first-place players in combo when first place is not in combo', () => {
    const baselineGen = createTestIceGenerator();
    const targetedGen = createTestIceGenerator();
    const baselineBatch: SharedOrbSpawn[] = [];
    const targetedBatch: SharedOrbSpawn[] = [];
    const beat = makeBeatFeatures([1, 4]);

    // Baseline: no combo targets at all
    baselineGen.update(0.2, 600, 20, beat, 1.45, 0, undefined, undefined, {
      generateOrbs: true,
      spawnAnchorS: 600,
      spawnAnchorSpeed: 20,
      onSpawnOrbs: (b) => baselineBatch.push(...b),
    });

    // Same beat with both a nearby 2nd-place combo player and a trailing 3rd-place combo player (neither is #1)
    targetedGen.update(0.2, 600, 20, beat, 1.45, 0, undefined, undefined, {
      generateOrbs: true,
      spawnAnchorS: 600,
      spawnAnchorSpeed: 20,
      multiplayerComboTargets: [
        {
          id: 'second-place',
          activeCombo: 'ultimate',
          safeBandIndex: 1,
          s: 585,
          d: 6.5,
          speed: 35,
          lateralVel: 0,
          isFrontRunner: false,
        },
        {
          id: 'third-place',
          activeCombo: 'same_color',
          safeBandIndex: 1,
          s: 350,
          d: -4.0,
          speed: 32,
          lateralVel: 0,
          isFrontRunner: false,
        },
      ],
      onSpawnOrbs: (b) => targetedBatch.push(...b),
    });

    // Exact same orb count, bands, positions, and zero trailing ambush orbs
    expect(targetedBatch).toHaveLength(baselineBatch.length);
    for (let i = 0; i < baselineBatch.length; i++) {
      expect(targetedBatch[i].bandIndex).toBe(baselineBatch[i].bandIndex);
      expect(targetedBatch[i].s).toBeCloseTo(baselineBatch[i].s, 5);
      expect(targetedBatch[i].d).toBeCloseTo(baselineBatch[i].d, 5);
    }
  });

  it('spawns orbs right up to the snowbank wall limit so wall-hugging skaters cannot dodge them even when tucked', () => {
    expect(ORB_WALL_MARGIN).toBe(SKATER_BANK_MARGIN);

    const spline = new RiverSpline(0, 42);
    const scene = new THREE.Scene();
    const fakeTextures = {
      particleTexture: new THREE.Texture(),
    } as unknown as ProceduralTextureSet;
    const iceGen = new IceGenerator(spline, fakeTextures, scene);

    const targetS = 200 + 34 * 1.45;
    const wallLimit = spline.sample(targetS, 0).halfWidth - SKATER_BANK_MARGIN;
    const beat = makeBeatFeatures([0, 3]);

    // 1. Multiplayer front runner hugging the right wall at d = +wallLimit
    const mpBatch: SharedOrbSpawn[] = [];
    iceGen.update(0.2, 200, 34, beat, 1.45, 0, undefined, undefined, {
      generateOrbs: true,
      spawnAnchorS: 200,
      spawnAnchorSpeed: 34,
      multiplayerComboTargets: [
        {
          id: 'wall-hugger',
          activeCombo: 'same_color',
          safeBandIndex: 0,
          s: 200,
          d: wallLimit,
          speed: 34,
          lateralVel: 0,
          isFrontRunner: true,
        },
      ],
      onSpawnOrbs: (b) => mpBatch.push(...b),
    });

    const mpBreakers = mpBatch.filter((o) => o.bandIndex !== 0);
    const hitsTuckedMp = mpBreakers.some((orb) =>
      doesTrailBandHitOrb(
        orb.s,
        orb.d,
        ORB_HITBOX_RADIUS,
        orb.s - 1,
        wallLimit,
        TUCK_TRAIL_HALF_WIDTH,
        orb.s + 1,
        wallLimit,
        TUCK_TRAIL_HALF_WIDTH
      )
    );
    expect(hitsTuckedMp).toBe(true);

    // 2. Solo skater hugging the left wall at d = -wallLimit
    const soloIceGen = new IceGenerator(spline, fakeTextures, scene);
    const soloBatch: SharedOrbSpawn[] = [];
    soloIceGen.update(
      0.2,
      200,
      34,
      beat,
      1.45,
      0,
      {
        activeCombo: 'same_color',
        safeBandIndex: 0,
        skaterD: -wallLimit,
        skaterLateralVel: 0,
      },
      undefined,
      {
        generateOrbs: true,
        onSpawnOrbs: (b) => soloBatch.push(...b),
      }
    );

    const soloBreakers = soloBatch.filter((o) => o.bandIndex !== 0);
    const hitsTuckedSolo = soloBreakers.some((orb) =>
      doesTrailBandHitOrb(
        orb.s,
        orb.d,
        ORB_HITBOX_RADIUS,
        orb.s - 1,
        -wallLimit,
        TUCK_TRAIL_HALF_WIDTH,
        orb.s + 1,
        -wallLimit,
        TUCK_TRAIL_HALF_WIDTH
      )
    );
    expect(hitsTuckedSolo).toBe(true);
  });

  it('destroys orbs older than pruneBeforeS (1000 m behind leader)', () => {
    const iceGen = createTestIceGenerator();
    iceGen.spawnNetworkOrbs(
      [
        { id: 1, bandIndex: 0, s: 200, d: 0, chorusFactor: 0, treeSOffset: 0 },
        { id: 2, bandIndex: 1, s: 750, d: 0, chorusFactor: 0, treeSOffset: 0 },
        { id: 3, bandIndex: 2, s: 1200, d: 0, chorusFactor: 0, treeSOffset: 0 },
      ],
      195,
      undefined,
      50
    );
    // Advance past critter pop (0.14 s) + snowball flight (0.42 s) so all 3 land on the ice
    for (let i = 0; i < 8; i++) {
      iceGen.update(0.1, 195, 20, makeBeatFeatures([]), 1.45, 0, undefined, undefined, {
        generateOrbs: false,
      });
    }
    expect(iceGen.getActiveOrbCount()).toBe(3);

    // Leader is at s = 1600 -> pruneBeforeS = 600 -> orb #1 (s = 200) destroyed, #2 & #3 kept
    iceGen.update(0.016, 195, 20, makeBeatFeatures([]), 1.45, 0, undefined, undefined, {
      generateOrbs: false,
      pruneBeforeS: 600,
    });
    expect(iceGen.getActiveOrbCount()).toBe(2);
  });
});

describe('Sustained hold ribbons, strict hold, and stream protection', () => {
  it('spawns head orbs and extends hold ribbons for constant sustained bands even with zero transient triggers', () => {
    const iceGen = createTestIceGenerator();
    const spawnedOrbs: SharedOrbSpawn[] = [];
    const spawnedRibbons: SharedHoldRibbonSpawn[] = [];
    const ribbonUpdates: SharedHoldRibbonExtend[] = [];

    const constantRedOrange = makeBeatFeatures(
      [],
      [true, true, false, false, false, false, false]
    );

    let skaterS = 20;
    for (let step = 0; step < 15; step++) {
      skaterS += 3.0;
      iceGen.update(0.15, skaterS, 20, constantRedOrange, 1.45, 0, undefined, undefined, {
        generateOrbs: true,
        onSpawnOrbs: (orbs) => spawnedOrbs.push(...orbs),
        onSpawnRibbon: (r) => spawnedRibbons.push(r),
        onExtendRibbon: (u) => ribbonUpdates.push(u),
      });
    }

    // Both Red (0) and Orange (1) must spawn head orbs & growing ribbons
    expect(spawnedRibbons.map((r) => r.bandIndex).sort()).toEqual([0, 1]);
    expect(spawnedOrbs.some((o) => o.bandIndex === 0)).toBe(true);
    expect(spawnedOrbs.some((o) => o.bandIndex === 1)).toBe(true);

    const ribbons = iceGen.getHoldRibbonsInfo();
    expect(ribbons).toHaveLength(2);
    for (const r of ribbons) {
      expect(r.state).toBe('inactive');
      expect(r.endS - r.startS).toBeGreaterThan(20);
    }
    expect(ribbonUpdates.length).toBeGreaterThan(0);

    // Release sustain -> ribbons seal cleanly AND lead directly into a same-color tail orb
    const silence = makeBeatFeatures([], [false, false, false, false, false, false, false]);
    const tailBatch: SharedOrbSpawn[] = [];
    iceGen.update(0.1, skaterS + 2, 20, silence, 1.45, 0, undefined, undefined, {
      generateOrbs: true,
      onSpawnOrbs: (orbs) => tailBatch.push(...orbs),
      onExtendRibbon: (u) => ribbonUpdates.push(u),
    });
    const sealedRibbons = iceGen.getHoldRibbonsInfo();
    expect(sealedRibbons.every((r) => r.sealed)).toBe(true);
    for (const r of sealedRibbons) {
      expect(
        tailBatch.some((o) => o.bandIndex === r.bandIndex && Math.abs(o.s - r.endS) < 0.5)
      ).toBe(true);
    }
  });

  it('activates on head orb, allows collecting same-color orbs on the trail, and blocks different-color orbs until exit', () => {
    const iceGen = createTestIceGenerator();

    // Head orb (#10, Red) at s=100, overlapping Green orb (#11) at s=108,
    // mid-trail Red orb (#13) at s=112, and post-ribbon Blue orb (#12) at s=124
    iceGen.spawnNetworkOrbs(
      [
        { id: 10, bandIndex: 0, s: 100, d: 0, chorusFactor: 0, treeSOffset: 0 },
        { id: 11, bandIndex: 3, s: 108, d: 0, chorusFactor: 0, treeSOffset: 0 },
        { id: 13, bandIndex: 0, s: 112, d: 0, chorusFactor: 0, treeSOffset: 0 },
        { id: 12, bandIndex: 4, s: 124, d: 0, chorusFactor: 0, treeSOffset: 0 },
      ],
      95,
      undefined,
      50
    );
    iceGen.spawnNetworkRibbon(
      {
        id: 1,
        headOrbId: 10,
        bandIndex: 0,
        chorusFactor: 0,
        points: [
          { s: 100, d: 0 },
          { s: 110, d: 0 },
          { s: 120, d: 0 },
        ],
        sealed: true,
      },
      95
    );

    // Before collecting head orb #10: head orb is a 3D star, regular orbs are not, and inactive trail is hidden
    expect(iceGen.isOrbStar(10)).toBe(true);
    expect(iceGen.isOrbStar(11)).toBe(false);
    expect(iceGen.isOrbStar(13)).toBe(false);
    expect(iceGen.getActiveRibbonRideState().active).toBe(false);
    expect(iceGen.getHoldRibbonsInfo()[0].state).toBe('inactive');
    expect(iceGen.getHoldRibbonsInfo()[0].visible).toBe(false);

    // Collect star orb #10 -> ignites and reveals ribbon #1
    const hitHead = iceGen.collectOrbsAt(100.5, 0, 99.5, 0);
    expect(hitHead).toHaveLength(1);
    expect(hitHead[0].id).toBe(10);
    expect(hitHead[0].activatedRibbonId).toBe(1);
    expect(iceGen.getActiveRibbonRideState().active).toBe(true);
    expect(iceGen.getActiveRibbonRideState().bandIndex).toBe(0);
    expect(iceGen.getHoldRibbonsInfo()[0].visible).toBe(true);

    // Ride straight through overlapping Green orb #11 at s=108 -> PROTECTED (wrong color)!
    expect(iceGen.updateRibbonRide(0.1, 108, 0).active).toBe(true);
    expect(iceGen.collectOrbsAt(108.5, 0, 107.5, 0)).toHaveLength(0);

    // Ride through same-color Red orb #13 at s=112 -> ALLOWED & stays active on the ribbon!
    expect(iceGen.updateRibbonRide(0.1, 112, 0).active).toBe(true);
    const hitSameColor = iceGen.collectOrbsAt(112.5, 0, 111.5, 0);
    expect(hitSameColor).toHaveLength(1);
    expect(hitSameColor[0].id).toBe(13);
    expect(iceGen.getActiveRibbonRideState().active).toBe(true);

    // Exit the ribbon cleanly past endS=120 -> protection lifts and Blue orb #12 at s=124 IS collected
    expect(iceGen.updateRibbonRide(0.1, 121, 0).active).toBe(false);
    const hitAfterStream = iceGen.collectOrbsAt(124.5, 0, 123.5, 0);
    expect(hitAfterStream).toHaveLength(1);
    expect(hitAfterStream[0].id).toBe(12);
  });

  it('makes the trail disappear cleanly when steering off beyond grace and resumes normal orb collection', () => {
    const iceGen = createTestIceGenerator();
    iceGen.spawnNetworkOrbs(
      [
        { id: 20, bandIndex: 1, s: 100, d: 0, chorusFactor: 0, treeSOffset: 0 },
        { id: 21, bandIndex: 5, s: 114, d: 0, chorusFactor: 0, treeSOffset: 0 },
      ],
      95,
      undefined,
      50
    );
    iceGen.spawnNetworkRibbon(
      {
        id: 2,
        headOrbId: 20,
        bandIndex: 1,
        chorusFactor: 0,
        points: [
          { s: 100, d: 0 },
          { s: 110, d: 0 },
          { s: 120, d: 0 },
        ],
        sealed: true,
      },
      95
    );

    // Ignite ribbon #2
    const hit = iceGen.collectOrbsAt(100.5, 0, 99.5, 0);
    expect(hit[0].activatedRibbonId).toBe(2);

    // Brief wobble off-rail (less than grace) keeps it active
    expect(iceGen.updateRibbonRide(0.05, 105, 4.0).active).toBe(true);

    // Stay off-rail past RIBBON_STRICT_HOLD_GRACE_SEC -> extinguishes & begins vanishing
    expect(
      iceGen.updateRibbonRide(RIBBON_STRICT_HOLD_GRACE_SEC + 0.05, 108, 4.0).active
    ).toBe(false);
    expect(iceGen.getActiveRibbonRideState().active).toBe(false);

    // Advance visuals ~0.3 s -> vanished trail is completely removed from the field
    const emptyBeat = makeBeatFeatures([]);
    for (let i = 0; i < 6; i++) {
      iceGen.update(0.06, 109, 20, emptyBeat, 1.45, 0, undefined, undefined, {
        generateOrbs: false,
      });
    }
    expect(iceGen.getHoldRibbonsInfo()).toHaveLength(0);

    // Since player exited the active stream, orb #21 at s=114 is collectible again
    const hitAfterExit = iceGen.collectOrbsAt(114.5, 0, 113.5, 0);
    expect(hitAfterExit).toHaveLength(1);
    expect(hitAfterExit[0].id).toBe(21);
  });

  it('dims other-color orbs and disables their flame particles while riding an active stream, then restores them on exit', () => {
    const iceGen = createTestIceGenerator();
    const emptyBeat = makeBeatFeatures([]);

    // Red star head orb (#30) at s=100, mid-trail Red orb (#31) at s=115, other-color Green orb (#32) at s=115
    iceGen.spawnNetworkOrbs(
      [
        { id: 30, bandIndex: 0, s: 100, d: 0, chorusFactor: 0, treeSOffset: 0 },
        { id: 31, bandIndex: 0, s: 115, d: 0, chorusFactor: 0, treeSOffset: 0 },
        { id: 32, bandIndex: 3, s: 115, d: 3, chorusFactor: 0, treeSOffset: 0 },
      ],
      95,
      undefined,
      50
    );
    iceGen.spawnNetworkRibbon(
      {
        id: 3,
        headOrbId: 30,
        bandIndex: 0,
        chorusFactor: 0,
        points: [
          { s: 100, d: 0 },
          { s: 110, d: 0 },
          { s: 120, d: 0 },
        ],
        sealed: true,
      },
      95
    );

    // Before entering the stream: both Red and Green are full brightness and emitting flame particles
    for (let i = 0; i < 4; i++) {
      iceGen.update(0.05, 98, 20, emptyBeat, 1.45, 0, undefined, undefined, {
        generateOrbs: false,
      });
    }
    expect(iceGen.getBandOrbVisibility(0)).toBe(1);
    expect(iceGen.getBandOrbVisibility(3)).toBe(1);
    expect(iceGen.getActiveParticleCountForBand(3)).toBeGreaterThan(0);

    // Collect Red star orb #30 -> enter Red stream
    expect(iceGen.collectOrbsAt(100.5, 0, 99.5, 0)[0].activatedRibbonId).toBe(3);

    // Advance frames while staying on Red stream -> Green dims and its particles are cleared/disabled
    for (let i = 0; i < 6; i++) {
      iceGen.updateRibbonRide(0.05, 105 + i * 0.5, 0);
      iceGen.update(0.05, 105 + i * 0.5, 20, emptyBeat, 1.45, 0, undefined, undefined, {
        generateOrbs: false,
      });
    }
    expect(iceGen.getBandOrbVisibility(0)).toBe(1);
    expect(iceGen.getBandOrbVisibility(3)).toBeLessThan(0.15);
    expect(iceGen.getActiveParticleCountForBand(0)).toBeGreaterThan(0);
    expect(iceGen.getActiveParticleCountForBand(3)).toBe(0);

    // Step off the Red stream -> Green brightens back up and resumes flame particles
    expect(
      iceGen.updateRibbonRide(RIBBON_STRICT_HOLD_GRACE_SEC + 0.05, 109, 5.0).active
    ).toBe(false);
    for (let i = 0; i < 8; i++) {
      iceGen.update(0.05, 110, 20, emptyBeat, 1.45, 0, undefined, undefined, {
        generateOrbs: false,
      });
    }
    expect(iceGen.getBandOrbVisibility(3)).toBeGreaterThan(0.95);
    expect(iceGen.getActiveParticleCountForBand(3)).toBeGreaterThan(0);
  });
});
