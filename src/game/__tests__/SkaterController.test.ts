import { describe, expect, it } from 'vitest';
import { applySoftKneeHeadroom, SPECTRUM_SOFT_KNEE } from '../../ui/HudOverlay';
import {
  ORB_HITBOX_RADIUS,
  doesTrailBandHitOrb,
} from '../../world/IceGenerator';
import { RiverSpline } from '../../world/RiverSpline';
import {
  COMBO_LEVEL_SPEED_STEP,
  COMBO_REPEAT_IMMUNITY_SEC,
  COMBO_SHIELD_SEC,
  COMBO_STACK_GRACE_SEC,
  MAX_COMBO_LEVEL,
  ORB_HAND_SPEED_PER_POINT,
  REGULAR_STANCE_HALF_WIDTH,
  SkaterController,
  TUCK_TRAIL_HALF_WIDTH,
  ULTIMATE_LEVEL_SPEED_STEP,
  V_BASE,
  V_COMBO_FLOOR,
  V_COMBO_TERMINAL,
  V_ULTIMATE_FLOOR,
  V_ULTIMATE_MAX,
  V_ULTIMATE_TERMINAL,
  computeOrbHandPoints,
} from '../SkaterController';

function advanceSeconds(skater: SkaterController, seconds: number) {
  const steps = Math.ceil(seconds / 0.05);
  const dt = seconds / steps;
  for (let i = 0; i < steps; i++) {
    skater.update(
      dt,
      { steer: 0, tuck: false, stridePushPressed: false },
      0,
      0,
      16
    );
  }
}

describe('SkaterController', () => {
  it('maintains baseline vBase glide speed on a straight river', () => {
    const skater = new SkaterController();
    advanceSeconds(skater, 1.0);
    expect(skater.state.speed).toBeCloseTo(V_BASE, 3);
    expect(skater.state.s).toBeGreaterThan(13);
  });

  it('follows the river flow smoothly when the player does not steer', () => {
    const spline = new RiverSpline(0);
    const skater = new SkaterController();
    const startSample = spline.sample(0);
    skater.reset(0, startSample.heading);
    skater.state.d = 3.0;

    for (let i = 0; i < 360; i++) {
      spline.advanceWindow(skater.state.s);
      const sp = spline.sample(skater.state.s);
      const st = skater.update(
        1 / 60,
        { steer: 0, tuck: false, stridePushPressed: false },
        sp.heading,
        sp.curvature,
        sp.halfWidth
      );
      expect(st.inSnowBank).toBe(false);
      expect(st.d).toBeCloseTo(3.0, 4);
    }
  });

  it('gives full lateral carving agency across the wider river with zero auto-centering', () => {
    const skater = new SkaterController();

    for (let i = 0; i < 45; i++) {
      skater.update(
        1 / 60,
        { steer: 1, tuck: false, stridePushPressed: false },
        0,
        0,
        16
      );
    }
    const rightPos = skater.state.d;
    expect(rightPos).toBeGreaterThan(6.5);

    // Release steering: skater keeps its lateral position (NOT pulled back to center)
    for (let i = 0; i < 45; i++) {
      skater.update(
        1 / 60,
        { steer: 0, tuck: true, stridePushPressed: false },
        0,
        0,
        16
      );
    }
    expect(skater.state.d).toBeGreaterThan(rightPos);
  });

  it('keeps a sliding window of the last 7 collected orbs while building', () => {
    const skater = new SkaterController();
    const seq = [0, 1, 2, 0, 1, 2, 0, 4];
    for (const band of seq) {
      skater.collectOrb(band);
    }
    expect(skater.state.collectedOrbs).toEqual([1, 2, 0, 1, 2, 0, 4]);
  });

  it('advances same-color indicator across all 7 orbs for 5-second immunity, then returns to vulnerable combo state', () => {
    const skater = new SkaterController();
    for (let i = 0; i < 6; i++) {
      expect(skater.collectOrb(0)).toBe('none');
    }
    expect(skater.collectOrb(0)).toBe('same_color');
    expect(skater.state.comboProgressIndex).toBe(0);
    expect(skater.state.comboShieldTimer).toBeCloseTo(COMBO_SHIELD_SEC, 4);
    expect(skater.state.comboShieldDuration).toBeCloseTo(COMBO_SHIELD_SEC, 4);

    // Wait out initial 5s shield so we are in vulnerable combo state
    advanceSeconds(skater, 5.2);
    expect(skater.state.comboShieldTimer).toBe(0);

    // Collect 6 matching red orbs -> indicator moves 0 -> 1 -> ... -> 6
    for (let step = 1; step <= 6; step++) {
      skater.collectOrb(0);
      expect(skater.state.comboProgressIndex).toBe(step);
      expect(skater.state.collectedOrbs).toEqual([0, 0, 0, 0, 0, 0, 0]);
    }

    // 7th repeated orb completes the repeat -> 5-second immunity & indicator resets to 0
    expect(skater.collectOrb(0)).toBe('same_color');
    expect(skater.state.comboProgressIndex).toBe(0);
    expect(skater.state.comboShieldTimer).toBeCloseTo(COMBO_REPEAT_IMMUNITY_SEC, 4);
    expect(skater.state.comboShieldDuration).toBeCloseTo(COMBO_REPEAT_IMMUNITY_SEC, 4);
    expect(COMBO_REPEAT_IMMUNITY_SEC).toBe(COMBO_SHIELD_SEC);

    // During 5-second immunity (at 2.5s), hitting wrong color blue (4) does NOT break combo
    advanceSeconds(skater, 2.5);
    expect(skater.state.comboShieldTimer).toBeGreaterThan(2.0);
    skater.collectOrb(4);
    expect(skater.state.activeCombo).toBe('same_color');
    expect(skater.state.collectedOrbs).toEqual([0, 0, 0, 0, 0, 0, 0]);

    // After full 5s immunity ends -> back to vulnerable combo state; blue (4) breaks combo & slows gradually
    advanceSeconds(skater, 2.8);
    expect(skater.state.comboShieldTimer).toBe(0);
    expect(skater.state.activeCombo).toBe('same_color');

    const speedBeforeBreak = skater.state.speed;
    skater.collectOrb(4);
    expect(skater.state.activeCombo).toBe('none');
    expect(skater.state.didBreakCombo).toBe(true);
    expect(skater.state.speed).toBeCloseTo(speedBeforeBreak, 2);
    expect(skater.state.collectedOrbs).toEqual([4]);

    advanceSeconds(skater, 2.0);
    expect(skater.state.speed).toBeLessThan(speedBeforeBreak - 2.0);
    expect(skater.state.speed).toBeGreaterThan(V_BASE);
  });

  it('keeps fixed rainbow order while advancing next-orb indicator, awards 5-second immunity on full repeat, and resets on wrong orb when vulnerable', () => {
    const skater = new SkaterController();
    const order = [6, 0, 4, 2, 5, 1, 3];
    for (let i = 0; i < 6; i++) {
      expect(skater.collectOrb(order[i])).toBe('none');
    }
    expect(skater.collectOrb(order[6])).toBe('ultimate');

    expect(skater.state.activeCombo).toBe('ultimate');
    expect(skater.state.collectedOrbs).toEqual(order);
    expect(skater.state.comboProgressIndex).toBe(0);
    expect(skater.state.comboShieldTimer).toBeCloseTo(COMBO_SHIELD_SEC, 4);
    expect(skater.state.speed).toBeGreaterThanOrEqual(V_ULTIMATE_FLOOR);
    expect(skater.state.speed).toBeLessThanOrEqual(V_ULTIMATE_MAX);

    // Wait out 5s shield
    advanceSeconds(skater, 5.2);
    expect(skater.state.comboShieldTimer).toBe(0);

    // Repeat the exact 7 rainbow orbs in fixed order (bar does NOT shift/shuffle)
    for (let i = 0; i < 6; i++) {
      skater.collectOrb(order[i]);
      expect(skater.state.collectedOrbs).toEqual(order);
      expect(skater.state.comboProgressIndex).toBe(i + 1);
      expect(skater.state.comboShieldTimer).toBeCloseTo(COMBO_STACK_GRACE_SEC, 4);
    }

    // 7th repeated orb triggers 5s immunity & resets progress indicator to 0
    expect(skater.collectOrb(order[6])).toBe('ultimate');
    expect(skater.state.collectedOrbs).toEqual(order);
    expect(skater.state.comboProgressIndex).toBe(0);
    expect(skater.state.comboShieldTimer).toBeCloseTo(COMBO_REPEAT_IMMUNITY_SEC, 4);

    // After 5s immunity ends, picking up wrong color (not order[0] === 6) breaks rainbow combo
    advanceSeconds(skater, 5.2);
    expect(skater.state.comboShieldTimer).toBe(0);
    expect(skater.state.activeCombo).toBe('ultimate');

    const ultSpeedBeforeBreak = skater.state.speed;
    skater.collectOrb(5);
    expect(skater.state.activeCombo).toBe('none');
    expect(skater.state.didBreakCombo).toBe(true);
    expect(skater.state.speed).toBeCloseTo(ultSpeedBeforeBreak, 2);
    expect(skater.state.collectedOrbs).toEqual([5]);

    advanceSeconds(skater, 2.0);
    expect(skater.state.speed).toBeLessThan(ultSpeedBeforeBreak - 4.0);
  });

  it('stacks temporary speed boost on consecutive combo-continuing orbs with a 1s grace period', () => {
    const skater = new SkaterController();
    for (let i = 0; i < 7; i++) {
      skater.collectOrb(2);
    }
    const baseComboSpeed = skater.state.speed;

    skater.collectOrb(2);
    expect(skater.state.comboStackCount).toBe(1);
    expect(skater.state.comboStackTimer).toBeCloseTo(COMBO_STACK_GRACE_SEC, 4);
    const speedAt1 = skater.state.speed;
    expect(speedAt1).toBeGreaterThan(baseComboSpeed);

    advanceSeconds(skater, 0.6);
    skater.collectOrb(2);
    expect(skater.state.comboStackCount).toBe(2);

    advanceSeconds(skater, 0.5);
    skater.collectOrb(2);
    expect(skater.state.comboStackCount).toBe(3);
    expect(skater.state.speed).toBeGreaterThan(speedAt1);

    advanceSeconds(skater, 1.2);
    expect(skater.state.comboStackTimer).toBe(0);
    expect(skater.state.comboStackCount).toBe(0);
    expect(skater.state.activeCombo).toBe('same_color');
  });

  it('rides smoothly along snowy riverbanks without recoil or stopping', () => {
    const skater = new SkaterController();
    skater.state.d = 15.8;
    skater.state.lateralVel = 10.0;
    skater.state.speed = 24.0;

    const st = skater.update(
      1 / 60,
      { steer: 1, tuck: false, stridePushPressed: false },
      0,
      0,
      16
    );

    expect(st.inSnowBank).toBe(true);
    // Flush wall-ride with zero inward recoil
    expect(st.lateralVel).toBe(0);
    expect(st.speed).toBeGreaterThanOrEqual(V_BASE);
  });

  it('narrows bladeHalfSpan to 0 when tucking inline and restores twin trails when upright', () => {
    const skater = new SkaterController();
    expect(skater.state.bladeHalfSpan).toBeCloseTo(REGULAR_STANCE_HALF_WIDTH, 4);

    // Hold tuck -> smoothly converges into 1 single inline trail (bladeHalfSpan -> 0)
    for (let i = 0; i < 40; i++) {
      skater.update(
        1 / 60,
        { steer: 0, tuck: true, stridePushPressed: false },
        0,
        0,
        16
      );
    }
    expect(skater.state.tuckBlend).toBe(1);
    expect(skater.state.bladeHalfSpan).toBeCloseTo(0, 4);

    // Release tuck -> returns to twin-trail regular stance
    for (let i = 0; i < 40; i++) {
      skater.update(
        1 / 60,
        { steer: 0, tuck: false, stridePushPressed: false },
        0,
        0,
        16
      );
    }
    expect(skater.state.tuckBlend).toBe(0);
    expect(skater.state.bladeHalfSpan).toBeCloseTo(REGULAR_STANCE_HALF_WIDTH, 4);
  });

  it('matches orb ground-circle hitbox to twin trails in regular stance and smaller single trail when tucking', () => {
    const regularW = REGULAR_STANCE_HALF_WIDTH + TUCK_TRAIL_HALF_WIDTH;
    const tuckW = TUCK_TRAIL_HALF_WIDTH;

    // 1. Orb centered directly between the two trails -> hit in both stances
    expect(
      doesTrailBandHitOrb(10, 0, ORB_HITBOX_RADIUS, 8, 0, regularW, 12, 0, regularW)
    ).toBe(true);
    expect(
      doesTrailBandHitOrb(10, 0, ORB_HITBOX_RADIUS, 8, 0, tuckW, 12, 0, tuckW)
    ).toBe(true);

    // 2. Orb offset so its ground circle intersects the outer twin trail (0.85m from center)
    //    -> HIT in regular stance (reach ~0.975m), CLEAN MISS when tucked inline (reach ~0.695m)!
    const grazeD = ORB_HITBOX_RADIUS + 0.2;
    expect(
      doesTrailBandHitOrb(10, grazeD, ORB_HITBOX_RADIUS, 8, 0, regularW, 12, 0, regularW)
    ).toBe(true);
    expect(
      doesTrailBandHitOrb(10, grazeD, ORB_HITBOX_RADIUS, 8, 0, tuckW, 12, 0, tuckW)
    ).toBe(false);

    // 3. Orb whose circle touches just inside the single tucked trail -> HIT when tucked
    const tightD = ORB_HITBOX_RADIUS + TUCK_TRAIL_HALF_WIDTH - 0.01;
    expect(
      doesTrailBandHitOrb(10, tightD, ORB_HITBOX_RADIUS, 8, 0, tuckW, 12, 0, tuckW)
    ).toBe(true);

    // 4. Orb just outside the regular twin-trail + orb circle reach -> MISS in both stances
    const missD = ORB_HITBOX_RADIUS + regularW + 0.05;
    expect(
      doesTrailBandHitOrb(10, missD, ORB_HITBOX_RADIUS, 8, 0, regularW, 12, 0, regularW)
    ).toBe(false);
  });

  it('grants permanent combo levels 1..10 up to same-color terminal velocity and higher rainbow max terminal velocity', () => {
    // Same-color progression from level 1 -> MAX (level 10)
    const colorSkater = new SkaterController();
    for (let i = 0; i < 7; i++) {
      colorSkater.collectOrb(0);
    }
    expect(colorSkater.state.comboLevel).toBe(1);

    // Complete 10 additional full 7-orb combos -> should cap at MAX_COMBO_LEVEL (10)
    for (let rep = 0; rep < 10; rep++) {
      for (let i = 0; i < 7; i++) {
        colorSkater.collectOrb(0);
      }
    }
    expect(colorSkater.state.comboLevel).toBe(MAX_COMBO_LEVEL);

    // Wait past temporary 1s stack timer and let speed settle at permanent level-10 floor/terminal cruise
    advanceSeconds(colorSkater, 6.0);
    expect(colorSkater.state.comboStackTimer).toBe(0);
    expect(colorSkater.state.comboLevel).toBe(MAX_COMBO_LEVEL);
    const expectedSameColorFloor =
      V_COMBO_FLOOR + (MAX_COMBO_LEVEL - 1) * COMBO_LEVEL_SPEED_STEP;
    expect(colorSkater.state.speed).toBeGreaterThanOrEqual(expectedSameColorFloor - 0.01);
    expect(colorSkater.state.speed).toBeLessThanOrEqual(V_COMBO_TERMINAL + 0.01);

    // Breaking combo resets comboLevel to 0
    colorSkater.collectOrb(4);
    expect(colorSkater.state.activeCombo).toBe('none');
    expect(colorSkater.state.comboLevel).toBe(0);

    // Rainbow progression from level 1 -> MAX (level 10) reaches higher max terminal velocity
    const rainbowSkater = new SkaterController();
    const order = [0, 1, 2, 3, 4, 5, 6];
    for (let rep = 0; rep < MAX_COMBO_LEVEL; rep++) {
      for (const b of order) {
        rainbowSkater.collectOrb(b);
      }
    }
    expect(rainbowSkater.state.activeCombo).toBe('ultimate');
    expect(rainbowSkater.state.comboLevel).toBe(MAX_COMBO_LEVEL);

    advanceSeconds(rainbowSkater, 6.0);
    const expectedRainbowFloor =
      V_ULTIMATE_FLOOR + (MAX_COMBO_LEVEL - 1) * ULTIMATE_LEVEL_SPEED_STEP;
    expect(rainbowSkater.state.speed).toBeGreaterThanOrEqual(expectedRainbowFloor - 0.01);
    expect(rainbowSkater.state.speed).toBeLessThanOrEqual(V_ULTIMATE_TERMINAL + 0.01);
    expect(V_ULTIMATE_TERMINAL).toBeGreaterThan(V_COMBO_TERMINAL);
  });

  it('scores non-combo 7-orb poker hands and raises base speed without exceeding a color combo', () => {
    // Verify point table: 2->1, 3->2, 4->3, 5->5, 6->8
    expect(computeOrbHandPoints([0, 1, 2, 3])).toBe(0);
    expect(computeOrbHandPoints([0, 0])).toBe(1);
    expect(computeOrbHandPoints([0, 0, 0])).toBe(2);
    expect(computeOrbHandPoints([0, 0, 0, 0])).toBe(3);
    expect(computeOrbHandPoints([0, 0, 0, 0, 0])).toBe(5);
    expect(computeOrbHandPoints([0, 0, 0, 0, 0, 0, 1])).toBe(8); // (6)(1) = 8
    expect(computeOrbHandPoints([0, 0, 1, 1, 2, 2, 2])).toBe(4); // (2)(2)(3) = 4
    expect(computeOrbHandPoints([0, 1, 1, 2, 2, 2, 2])).toBe(4); // (1)(2)(4) = 4
    expect(computeOrbHandPoints([0, 0, 0, 0, 0, 1, 1])).toBe(6); // (5)(2) = 6
    expect(computeOrbHandPoints([0, 0, 0, 0, 1, 1, 1])).toBe(5); // (4)(3) = 5

    // Max non-combo hand (6)(1) = 8 pts glides to elevated base speed, strictly below color combo floor
    const skater = new SkaterController();
    for (const b of [0, 0, 0, 0, 0, 0, 1]) {
      expect(skater.collectOrb(b)).toBe('none');
    }
    expect(skater.state.orbHandPoints).toBe(8);

    advanceSeconds(skater, 4.0);
    const expectedEightPtBase = V_BASE + 8 * ORB_HAND_SPEED_PER_POINT;
    expect(skater.state.speed).toBeCloseTo(expectedEightPtBase, 2);
    expect(skater.state.speed).toBeGreaterThan(V_BASE);
    expect(skater.state.speed).toBeLessThan(V_COMBO_FLOOR);

    // Sliding a pair out lowers orbHandPoints and speed eases down cleanly
    skater.collectOrb(2);
    skater.collectOrb(3);
    skater.collectOrb(4);
    expect(skater.state.orbHandPoints).toBeLessThan(8);
    advanceSeconds(skater, 4.0);
    expect(skater.state.speed).toBeLessThan(expectedEightPtBase - 1.0);
  });

  it('grants a smooth speed boost while riding an active hold ribbon and coasts back naturally on exit', () => {
    const skater = new SkaterController();
    const startSpeed = skater.state.speed;

    // Ride an active hold ribbon for 2 seconds
    for (let i = 0; i < 120; i++) {
      skater.update(
        1 / 60,
        { steer: 0, tuck: false, stridePushPressed: false },
        0,
        0,
        16,
        [],
        undefined,
        { active: true, bandIndex: 1, strength: 0.9 }
      );
    }

    expect(skater.state.onActiveRibbon).toBe(true);
    expect(skater.state.activeRibbonBand).toBe(1);
    const boostedSpeed = skater.state.speed;
    expect(boostedSpeed).toBeGreaterThan(startSpeed + 8.0);

    // Exit the ribbon -> speed eases down gradually via drag without snapping
    skater.update(
      1 / 60,
      { steer: 0, tuck: false, stridePushPressed: false },
      0,
      0,
      16,
      [],
      undefined,
      { active: false, bandIndex: -1, strength: 0 }
    );
    expect(skater.state.onActiveRibbon).toBe(false);
    expect(skater.state.speed).toBeGreaterThan(boostedSpeed - 0.5);
  });

  it('compresses spectrum indicator levels cleanly with soft-knee headroom above knee', () => {
    // Linear below knee
    expect(applySoftKneeHeadroom(0)).toBe(0);
    expect(applySoftKneeHeadroom(0.4)).toBeCloseTo(0.4, 5);
    expect(applySoftKneeHeadroom(SPECTRUM_SOFT_KNEE)).toBeCloseTo(SPECTRUM_SOFT_KNEE, 5);

    // Smoothly compressed above knee with visible headroom at 1.0 and strictly < 1.0
    const atSteadyMax = applySoftKneeHeadroom(1.0);
    const atBeatPunch = applySoftKneeHeadroom(1.5);
    expect(atSteadyMax).toBeGreaterThan(0.75);
    expect(atSteadyMax).toBeLessThan(0.9);
    expect(atBeatPunch).toBeGreaterThan(atSteadyMax);
    expect(atBeatPunch).toBeLessThan(1.0);
  });
});
