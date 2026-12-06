import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AudioAnalyzer, AudioFeatures } from '../../audio/AudioAnalyzer';
import {
  SKATER_BANK_MARGIN,
  TUCK_TRAIL_HALF_WIDTH,
} from '../../game/SkaterController';
import { SharedOrbSpawn } from '../../net/protocol';
import {
  IceGenerator,
  MAX_ACTIVE_ORBS,
  MIN_ORB_LATERAL_GAP,
  ORB_HITBOX_RADIUS,
  ORB_WALL_MARGIN,
  doesTrailBandHitOrb,
  spreadConcurrentLanes,
} from '../IceGenerator';
import { ProceduralTextureSet } from '../ProceduralTextures';
import { RiverSpline } from '../RiverSpline';

function makeBeatFeatures(triggeredBands: number[]): AudioFeatures {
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
