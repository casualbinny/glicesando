import { describe, expect, it } from 'vitest';
import { BUILT_IN_TRACKS, pickNextBuiltInTrack } from '../audioSourceManager';

describe('pickNextBuiltInTrack', () => {
  it('cycles through every built-in song before repeating any', () => {
    const played = new Set<string>();
    let current = BUILT_IN_TRACKS[0].id;
    const sequence = [current];

    for (let i = 1; i < BUILT_IN_TRACKS.length; i++) {
      const next = pickNextBuiltInTrack(current, played, () => 0);
      expect(next.id).not.toBe(current);
      sequence.push(next.id);
      current = next.id;
    }

    expect(new Set(sequence).size).toBe(BUILT_IN_TRACKS.length);

    // After exhausting all tracks, the next pick still never repeats the last track
    const wrapped = pickNextBuiltInTrack(current, played, () => 0);
    expect(wrapped.id).not.toBe(current);
  });
});
