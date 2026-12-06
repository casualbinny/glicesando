import { RoadSegmentPayload } from '../net/protocol';

export const ROAD_SEGMENT_EXPIRY_MS = 2000;
const DEFAULT_MAX_SEGMENTS = 128;

/**
 * Shared lookahead buffer of Host-authoritative `RoadSegmentPayload` chunks.
 * Consumed by both renderer (boost strips, bass pulse rings, shimmer rails)
 * and physics (boost lane speed bonus, river width).
 *
 * Handles deduplication, `ROAD_BACKFILL` batching for late joiners, and
 * dropping stale segments older than `nowHostMs - 2000` after tab backgrounding.
 */
export class RoadBuffer {
  private readonly segments: RoadSegmentPayload[] = [];
  private readonly maxSegments: number;
  private lastSeq = 0;

  constructor(maxSegments = DEFAULT_MAX_SEGMENTS) {
    this.maxSegments = Math.max(16, maxSegments);
  }

  clear(): void {
    this.segments.length = 0;
    this.lastSeq = 0;
  }

  size(): number {
    return this.segments.length;
  }

  getLastSeq(): number {
    return this.lastSeq;
  }

  push(segment: RoadSegmentPayload): boolean {
    if (segment.seq <= this.lastSeq) {
      // Check if it's an out-of-order backfill segment not yet present
      if (this.segments.some((s) => s.seq === segment.seq)) {
        return false;
      }
      this.segments.push(segment);
      this.segments.sort((a, b) => a.seq - b.seq);
    } else {
      this.segments.push(segment);
      this.lastSeq = segment.seq;
    }

    while (this.segments.length > this.maxSegments) {
      this.segments.shift();
    }
    return true;
  }

  pushBatch(segments: readonly RoadSegmentPayload[]): number {
    let added = 0;
    for (const seg of segments) {
      if (this.push(seg)) {
        added++;
      }
    }
    return added;
  }

  /**
   * Drops queued `ROAD_SEGMENT` entries older than `nowHostMs - maxAgeMs`
   * (default 2000 ms) — used on normal ticks and on Guest resume after tab backgrounding.
   */
  pruneExpired(nowHostMs: number, maxAgeMs = ROAD_SEGMENT_EXPIRY_MS): number {
    const cutoff = nowHostMs - maxAgeMs;
    let removed = 0;
    while (this.segments.length > 0 && this.segments[0].arrivalHostTime < cutoff) {
      this.segments.shift();
      removed++;
    }
    return removed;
  }

  /**
   * Destroys buffered road segments older than `minZ` (e.g. >1000 m behind the leader).
   */
  pruneBeforeZ(minZ: number): number {
    if (!Number.isFinite(minZ)) return 0;
    let removed = 0;
    for (let i = this.segments.length - 1; i >= 0; i--) {
      if (this.segments[i].zEnd < minZ) {
        this.segments.splice(i, 1);
        removed++;
      }
    }
    return removed;
  }

  /**
   * Returns up to `limit` most recent segments for `ROAD_BACKFILL`.
   */
  getBackfillSegments(limit = 30): RoadSegmentPayload[] {
    if (this.segments.length <= limit) {
      return [...this.segments];
    }
    return this.segments.slice(this.segments.length - limit);
  }

  /**
   * Returns all currently buffered segments in ascending `seq` order.
   */
  getAllSegments(): readonly RoadSegmentPayload[] {
    return this.segments;
  }

  /**
   * Returns segments within the active visible horizon `[nowHostMs - pastMs, nowHostMs + futureMs]`.
   */
  getVisibleSegments(
    nowHostMs: number,
    pastMs = 1500,
    futureMs = 3000
  ): RoadSegmentPayload[] {
    const minT = nowHostMs - pastMs;
    const maxT = nowHostMs + futureMs;
    return this.segments.filter(
      (s) => s.arrivalHostTime >= minT && s.arrivalHostTime <= maxT
    );
  }

  /**
   * Finds the segment whose `arrivalHostTime` is closest to `nowHostMs`
   * (the active skating plane).
   */
  getActiveSegment(nowHostMs: number): RoadSegmentPayload | null {
    if (this.segments.length === 0) return null;
    let best = this.segments[0];
    let bestDiff = Math.abs(best.arrivalHostTime - nowHostMs);
    for (let i = 1; i < this.segments.length; i++) {
      const seg = this.segments[i];
      const diff = Math.abs(seg.arrivalHostTime - nowHostMs);
      if (diff <= bestDiff) {
        best = seg;
        bestDiff = diff;
      } else {
        break;
      }
    }
    return best;
  }

  /**
   * Finds the segment covering track distance `z` (`zStart <= z < zEnd`).
   */
  getSegmentAtZ(z: number): RoadSegmentPayload | null {
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const seg = this.segments[i];
      if (z >= seg.zStart && z <= seg.zEnd) {
        return seg;
      }
    }
    return null;
  }

  /**
   * Computes the active forward track coordinate `z` corresponding to `nowHostMs`,
   * used to snap a returning backgrounded Guest cleanly into the active river window.
   */
  getActiveZForHostTime(nowHostMs: number): number | null {
    const active = this.getActiveSegment(nowHostMs);
    if (!active) return null;
    return (active.zStart + active.zEnd) * 0.5;
  }

  /**
   * Evaluates whether a skater at `(z, normalizedX)` is currently riding an active
   * procedural boost strip, returning the boost strength `[0..1]`.
   */
  sampleBoostAt(z: number, normalizedX: number, laneHalfWidth = 0.22): number {
    const seg = this.getSegmentAtZ(z);
    if (!seg || seg.boostLane === -1 || seg.boostStrength <= 0) {
      return 0;
    }
    return Math.abs(normalizedX - seg.boostLane) <= laneHalfWidth
      ? seg.boostStrength
      : 0;
  }
}
