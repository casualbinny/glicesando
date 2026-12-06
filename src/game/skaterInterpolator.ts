import {
  WorldSnapshotPacket,
  WorldSnapshotPlayer,
  isSeqNewer,
} from '../net/binaryState';

export const SKATER_INTERP_RING_SIZE = 10;
export const SKATER_RENDER_DELAY_MS = 100;
export const SKATER_STALL_THRESHOLD_MS = 150;
export const SKATER_MAX_EXTRAPOLATION_MS = 250;

export interface SlotSnapshotSample {
  hostTimeMs: number;
  seq: number;
  slot: number;
  flags: number;
  combo: number;
  x: number;
  z: number;
  vx: number;
  speed: number;
  score: number;
}

export interface InterpolatedSkaterState {
  slot: number;
  flags: number;
  combo: number;
  x: number;
  z: number;
  vx: number;
  speed: number;
  score: number;
  extrapolating: boolean;
}

/**
 * Maintains a rolling ring buffer of the last 10 `WORLD_SNAPSHOT` entries per remote slot (`0..7`).
 *
 * Renders remote skaters at `renderTime = nowHostMs - 100` ms:
 * - Between two bracketing snapshots: `lerp` for `z`/`speed`, cubic Hermite interpolation
 *   using `vx` for smooth lateral carving (`x`).
 * - If packets stall for more than 150 ms: extrapolates linearly for up to 250 ms
 *   before damping velocity smoothly to zero.
 */
export class SkaterInterpolator {
  private readonly buffers = new Map<number, SlotSnapshotSample[]>();
  private lastSnapshotSeq: number | null = null;

  clear(): void {
    this.buffers.clear();
    this.lastSnapshotSeq = null;
  }

  removeSlot(slot: number): void {
    this.buffers.delete(slot);
  }

  getActiveSlots(): number[] {
    return Array.from(this.buffers.keys()).sort((a, b) => a - b);
  }

  getBufferForSlot(slot: number): readonly SlotSnapshotSample[] {
    return this.buffers.get(slot) ?? [];
  }

  /**
   * Ingests a decoded binary `WORLD_SNAPSHOT`, dropping stale out-of-order packets
   * and appending each player into its rolling 10-entry slot ring buffer.
   */
  ingestSnapshot(
    snapshot: WorldSnapshotPacket,
    excludeSlot?: number
  ): boolean {
    if (
      this.lastSnapshotSeq !== null &&
      !isSeqNewer(snapshot.seq, this.lastSnapshotSeq)
    ) {
      return false;
    }
    this.lastSnapshotSeq = snapshot.seq;

    for (const p of snapshot.players) {
      if (excludeSlot !== undefined && p.slot === excludeSlot) {
        continue;
      }
      this.pushPlayerSample(p, snapshot.hostTimeMs, snapshot.seq);
    }
    return true;
  }

  private pushPlayerSample(
    p: WorldSnapshotPlayer,
    hostTimeMs: number,
    seq: number
  ): void {
    let ring = this.buffers.get(p.slot);
    if (!ring) {
      ring = [];
      this.buffers.set(p.slot, ring);
    }

    const sample: SlotSnapshotSample = {
      hostTimeMs,
      seq,
      slot: p.slot,
      flags: p.flags,
      combo: p.combo,
      x: p.x,
      z: p.z,
      vx: p.vx,
      speed: p.speed,
      score: p.score,
    };

    const last = ring[ring.length - 1];
    if (last && hostTimeMs <= last.hostTimeMs) {
      // Replace duplicate timestamp rather than reversing monotonic order
      ring[ring.length - 1] = sample;
    } else {
      ring.push(sample);
      if (ring.length > SKATER_INTERP_RING_SIZE) {
        ring.shift();
      }
    }
  }

  /**
   * Evaluates a remote skater slot at `renderTime = nowHostMs - 100` ms.
   */
  sampleSlot(slot: number, nowHostMs: number): InterpolatedSkaterState | null {
    const ring = this.buffers.get(slot);
    if (!ring || ring.length === 0) return null;

    const renderTime = nowHostMs - SKATER_RENDER_DELAY_MS;

    // Before earliest sample
    if (ring.length === 1 || renderTime <= ring[0].hostTimeMs) {
      const s = ring[0];
      // Check if we're actually ahead of the sole sample
      if (ring.length === 1 && renderTime > s.hostTimeMs) {
        return this.extrapolateFrom(s, renderTime - s.hostTimeMs);
      }
      return {
        slot: s.slot,
        flags: s.flags,
        combo: s.combo,
        x: s.x,
        z: s.z,
        vx: s.vx,
        speed: s.speed,
        score: s.score,
        extrapolating: false,
      };
    }

    const last = ring[ring.length - 1];
    if (renderTime >= last.hostTimeMs) {
      return this.extrapolateFrom(last, renderTime - last.hostTimeMs);
    }

    // Find bracketing samples [a, b] where a.hostTimeMs <= renderTime <= b.hostTimeMs
    let idx = ring.length - 2;
    while (idx > 0 && ring[idx].hostTimeMs > renderTime) {
      idx--;
    }
    const a = ring[idx];
    const b = ring[idx + 1];
    const spanMs = Math.max(1, b.hostTimeMs - a.hostTimeMs);
    const dtSec = spanMs * 0.001;
    const u = Math.max(0, Math.min(1, (renderTime - a.hostTimeMs) / spanMs));

    // Linear interpolation for z and speed
    const z = a.z + (b.z - a.z) * u;
    const speed = a.speed + (b.speed - a.speed) * u;

    // Cubic Hermite interpolation for lateral carving x using vx derivatives
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;

    const x =
      h00 * a.x +
      h10 * (a.vx * dtSec) +
      h01 * b.x +
      h11 * (b.vx * dtSec);

    // Analytical derivative dx/du / dtSec for smooth instantaneous vx
    const dh00 = 6 * u2 - 6 * u;
    const dh10 = 3 * u2 - 4 * u + 1;
    const dh01 = -6 * u2 + 6 * u;
    const dh11 = 3 * u2 - 2 * u;
    const vx =
      dtSec > 1e-4
        ? (dh00 * a.x + dh10 * (a.vx * dtSec) + dh01 * b.x + dh11 * (b.vx * dtSec)) /
          dtSec
        : a.vx + (b.vx - a.vx) * u;

    const ref = u < 0.5 ? a : b;
    return {
      slot: ref.slot,
      flags: ref.flags,
      combo: ref.combo,
      x,
      z,
      vx,
      speed,
      score: ref.score,
      extrapolating: false,
    };
  }

  /**
   * Extrapolates beyond the latest received snapshot:
   * - Linear extrapolation up to 250 ms (`SKATER_MAX_EXTRAPOLATION_MS`).
   * - Beyond 150 ms stall (`SKATER_STALL_THRESHOLD_MS`), damps velocity smoothly
   *   down to zero at 250 ms so stalled peers glide to a stop instead of teleporting.
   */
  private extrapolateFrom(
    last: SlotSnapshotSample,
    elapsedMs: number
  ): InterpolatedSkaterState {
    const safeElapsedMs = Math.max(0, elapsedMs);
    const clampedMs = Math.min(safeElapsedMs, SKATER_MAX_EXTRAPOLATION_MS);

    let effectiveSec: number;
    let velScale: number;

    if (safeElapsedMs <= SKATER_STALL_THRESHOLD_MS) {
      effectiveSec = safeElapsedMs * 0.001;
      velScale = 1.0;
    } else if (safeElapsedMs <= SKATER_MAX_EXTRAPOLATION_MS) {
      // Integrate linearly up to 150 ms, then linearly ramp velocity from 1 -> 0 across 150..250 ms
      const stallSpanMs = SKATER_MAX_EXTRAPOLATION_MS - SKATER_STALL_THRESHOLD_MS;
      const intoDecayMs = clampedMs - SKATER_STALL_THRESHOLD_MS;
      const decayFrac = intoDecayMs / stallSpanMs; // 0..1
      velScale = Math.max(0, 1 - decayFrac);
      // Area under velocity curve: 150ms * 1.0 + intoDecayMs * (1 + velScale) / 2
      effectiveSec =
        (SKATER_STALL_THRESHOLD_MS + intoDecayMs * 0.5 * (1 + velScale)) * 0.001;
    } else {
      // Past 250 ms: velocity fully damped to zero, hold final extrapolated position
      const stallSpanMs = SKATER_MAX_EXTRAPOLATION_MS - SKATER_STALL_THRESHOLD_MS;
      effectiveSec = (SKATER_STALL_THRESHOLD_MS + stallSpanMs * 0.5) * 0.001;
      velScale = 0;
    }

    return {
      slot: last.slot,
      flags: last.flags,
      combo: last.combo,
      x: last.x + last.vx * effectiveSec,
      z: last.z + last.speed * effectiveSec,
      vx: last.vx * velScale,
      speed: last.speed * velScale,
      score: last.score,
      extrapolating: safeElapsedMs > 0,
    };
  }
}
