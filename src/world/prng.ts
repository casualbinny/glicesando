/**
 * Deterministic 32-bit seeded PRNG (Mulberry32).
 * Produces uniform floats in [0, 1) so all multiplayer clients sharing
 * a `riverSeed` generate identical river bends and forest placements.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
