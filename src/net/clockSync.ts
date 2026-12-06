export interface ClockSample {
  t0: number;
  hostRecvMs: number;
  t3: number;
  rtt: number;
  offset: number;
}

export interface ClockSyncOptions {
  /** Monotonic local clock source in ms (default `performance.now`) */
  now?: () => number;
  /** EWMA smoothing factor (default 0.2) */
  ewmaAlpha?: number;
  /** Number of initial NTP samples in connection burst (default 5) */
  initialBurstCount?: number;
  /** Delay between burst pings in ms (default 100) */
  burstSpacingMs?: number;
  /** Periodic ping interval in ms after burst (default 5000) */
  periodicIntervalMs?: number;
}

export const DEFAULT_CLOCK_EWMA_ALPHA = 0.2;
export const DEFAULT_CLOCK_BURST_COUNT = 5;
export const DEFAULT_CLOCK_PERIODIC_MS = 5000;

/**
 * NTP-style clock offset estimator between a Guest's monotonic `performance.now()`
 * and the Host's authoritative clock.
 *
 * - Runs a 5-sample burst on connection open, discarding high-RTT outliers.
 * - Repeats once every 5 seconds to track clock drift, smoothing with EWMA (`alpha = 0.2`).
 * - Exposes `nowHostMs() = now() + hostClockOffset`.
 */
export class ClockSync {
  private readonly now: () => number;
  private readonly ewmaAlpha: number;
  private readonly initialBurstCount: number;
  private readonly burstSpacingMs: number;
  private readonly periodicIntervalMs: number;

  private hostClockOffset = 0;
  private rttMs = 0;
  private minObservedRtt = Number.POSITIVE_INFINITY;
  private synced = false;

  private readonly burstSamples: ClockSample[] = [];
  private burstComplete = false;
  private burstTimers: ReturnType<typeof setTimeout>[] = [];
  private periodicTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: ClockSyncOptions = {}) {
    this.now =
      options.now ??
      (() =>
        typeof performance !== 'undefined' ? performance.now() : Date.now());
    this.ewmaAlpha = options.ewmaAlpha ?? DEFAULT_CLOCK_EWMA_ALPHA;
    this.initialBurstCount =
      options.initialBurstCount ?? DEFAULT_CLOCK_BURST_COUNT;
    this.burstSpacingMs = options.burstSpacingMs ?? 100;
    this.periodicIntervalMs =
      options.periodicIntervalMs ?? DEFAULT_CLOCK_PERIODIC_MS;
  }

  /**
   * Starts the initial 5-sample ping burst followed by periodic 5-second sync pings.
   */
  start(sendPing: (clientSendMs: number) => void): void {
    this.stop();

    for (let i = 0; i < this.initialBurstCount; i++) {
      const delay = i * this.burstSpacingMs;
      if (delay === 0) {
        sendPing(this.now());
      } else {
        const timer = setTimeout(() => {
          sendPing(this.now());
        }, delay);
        this.burstTimers.push(timer);
      }
    }

    this.periodicTimer = setInterval(() => {
      sendPing(this.now());
    }, this.periodicIntervalMs);
  }

  stop(): void {
    for (const t of this.burstTimers) {
      clearTimeout(t);
    }
    this.burstTimers = [];
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  reset(): void {
    this.stop();
    this.hostClockOffset = 0;
    this.rttMs = 0;
    this.minObservedRtt = Number.POSITIVE_INFINITY;
    this.synced = false;
    this.burstSamples.length = 0;
    this.burstComplete = false;
  }

  /**
   * Processes a `CLOCK_PONG` reply:
   * - `t0`: original `clientSendMs`
   * - `hostRecvMs`: Host's clock timestamp `t1`
   * - `t3`: local receive time (defaults to `this.now()`)
   */
  recordPong(
    t0: number,
    hostRecvMs: number,
    t3 = this.now()
  ): { rtt: number; offset: number; accepted: boolean } {
    const rtt = Math.max(0, t3 - t0);
    const offset = hostRecvMs - (t0 + rtt / 2);

    if (rtt < this.minObservedRtt) {
      this.minObservedRtt = rtt;
    }

    // Phase 1: Initial burst — collect samples and discard high-RTT outliers
    if (!this.burstComplete) {
      this.burstSamples.push({ t0, hostRecvMs, t3, rtt, offset });
      const sortedByRtt = [...this.burstSamples].sort((a, b) => a.rtt - b.rtt);
      // Keep the lowest-RTT half (minimum 1, for 5 samples keep best 3) to drop high-RTT jitter spikes
      const keepCount = Math.max(1, Math.ceil(sortedByRtt.length * 0.6));
      const best = sortedByRtt.slice(0, keepCount);

      // Compute median offset of the lowest-RTT samples for robustness against asymmetric spikes
      const sortedOffsets = best.map((s) => s.offset).sort((a, b) => a - b);
      const mid = Math.floor(sortedOffsets.length / 2);
      const medianOffset =
        sortedOffsets.length % 2 === 1
          ? sortedOffsets[mid]
          : (sortedOffsets[mid - 1] + sortedOffsets[mid]) * 0.5;

      const avgBestRtt =
        best.reduce((acc, s) => acc + s.rtt, 0) / best.length;

      this.hostClockOffset = medianOffset;
      this.rttMs = avgBestRtt;
      this.synced = true;

      if (this.burstSamples.length >= this.initialBurstCount) {
        this.burstComplete = true;
      }

      return { rtt, offset: this.hostClockOffset, accepted: true };
    }

    // Phase 2: Steady-state drift tracking with outlier rejection & EWMA smoothing (alpha = 0.2)
    const outlierCutoff = Math.max(this.rttMs * 1.8, this.minObservedRtt * 2.2) + 25;
    if (rtt > outlierCutoff) {
      return { rtt, offset: this.hostClockOffset, accepted: false };
    }

    this.hostClockOffset =
      this.hostClockOffset + this.ewmaAlpha * (offset - this.hostClockOffset);
    this.rttMs = this.rttMs + this.ewmaAlpha * (rtt - this.rttMs);

    return { rtt, offset: this.hostClockOffset, accepted: true };
  }

  nowHostMs(): number {
    return this.now() + this.hostClockOffset;
  }

  getOffsetMs(): number {
    return this.hostClockOffset;
  }

  getRttMs(): number {
    return this.rttMs;
  }

  isSynced(): boolean {
    return this.synced;
  }
}
