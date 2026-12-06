import {
  AnimalId,
  ClientMessage,
  PlayerLobbyInfo,
  RoomPhase,
  ServerMessage,
  SharedOrbSpawn,
  SkaterNetState,
  normalizeRoomCode,
} from './protocol';

export interface RoomStateSnapshot {
  roomCode: string;
  selfId: string;
  riverSeed: number;
  streamUrl?: string;
  phase: RoomPhase;
  maxPlayers: number;
  players: PlayerLobbyInfo[];
  startAtServerMs?: number;
}

export interface DriftEstimate {
  /** Positive = local client is behind host (s); negative = ahead of host (s). */
  lagSec: number;
  /** Peak normalized Pearson correlation in [-1, 1]. */
  correlation: number;
  /** True when correlation > 0.55 and |lagSec| > 1.5 s. */
  shouldWarn: boolean;
  /** Human-readable pill text when shouldWarn is true, otherwise null. */
  label: string | null;
}

export interface RoomClientCallbacks {
  onRoomState?: (room: RoomStateSnapshot) => void;
  onStartCountdown?: (info: {
    startAtServerMs: number;
    serverNowMs: number;
    riverSeed: number;
  }) => void;
  onWorldSnapshot?: (states: SkaterNetState[], serverNowMs: number) => void;
  onOrbSpawnBatch?: (orbs: SharedOrbSpawn[]) => void;
  onOrbCollected?: (orbId: number, collectorId: string) => void;
  onDriftUpdate?: (estimate: DriftEstimate) => void;
  onKicked?: (reason: string) => void;
  onError?: (message: string) => void;
  onConnectionChange?: (status: 'disconnected' | 'connecting' | 'connected') => void;
}

const DRIFT_SAMPLE_RATE_HZ = 10;
const DRIFT_BUFFER_SAMPLES = 100; // 10 seconds at 10 Hz
const DRIFT_MAX_LAG_SAMPLES = 80; // -8.0 s to +8.0 s
const DRIFT_MIN_OVERLAP = 20;     // 2.0 seconds minimum overlap
const DRIFT_CONFIDENCE_THRESHOLD = 0.55;
const DRIFT_WARN_LAG_SEC = 1.5;

const SKATER_SEND_INTERVAL_MS = 50; // 20 Hz
const COLD_START_MAX_RETRIES = 4;
const COLD_START_RETRY_MS = 2500;

/**
 * Normalizes an optional VITE_WS_URL (accepting https://, http://, wss://, or ws://)
 * into a WebSocket endpoint URL, falling back to same-origin `/ws`.
 */
export function resolveWebSocketUrl(configuredUrl?: string): string {
  const raw = configuredUrl?.trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
      else if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
      if (!parsed.pathname || parsed.pathname === '/') {
        parsed.pathname = '/ws';
      }
      return parsed.toString();
    } catch {
      // Fall through to same-origin default
    }
  }

  if (typeof window !== 'undefined') {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }
  return 'ws://localhost:8787/ws';
}

function resolveHealthUrl(wsUrl: string): string | null {
  try {
    const parsed = new URL(wsUrl);
    parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    parsed.pathname = '/health';
    parsed.search = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Computes normalized Pearson cross-correlation between local and host 10 Hz `bassRMS`
 * buffers over lags -8.0 s to +8.0 s.
 *
 * Positive `lagSec` means `local[i]` matches `host[i - lag]`, i.e., local stream is behind host.
 */
export function computeBassDrift(
  localSamples: readonly number[],
  hostSamples: readonly number[],
  sampleRateHz = DRIFT_SAMPLE_RATE_HZ
): DriftEstimate {
  const n = Math.min(localSamples.length, hostSamples.length);
  if (n < DRIFT_MIN_OVERLAP) {
    return { lagSec: 0, correlation: 0, shouldWarn: false, label: null };
  }

  const maxLag = Math.min(DRIFT_MAX_LAG_SAMPLES, n - DRIFT_MIN_OVERLAP);
  let bestR = -1;
  let bestLag = 0;

  // Build lag search order outward from 0 (0, +1, -1, +2, -2, ...) so periodic
  // music beats always resolve to the smallest |lag| (highest overlap) on ties.
  const lagsToCheck: number[] = [0];
  for (let d = 1; d <= maxLag; d++) {
    lagsToCheck.push(d, -d);
  }

  for (const lag of lagsToCheck) {
    const startI = Math.max(0, lag);
    const endI = Math.min(n - 1, n - 1 + lag);
    const count = endI - startI + 1;
    if (count < DRIFT_MIN_OVERLAP) continue;

    let meanL = 0;
    let meanH = 0;
    for (let i = startI; i <= endI; i++) {
      meanL += localSamples[i];
      meanH += hostSamples[i - lag];
    }
    meanL /= count;
    meanH /= count;

    let num = 0;
    let denomL = 0;
    let denomH = 0;
    for (let i = startI; i <= endI; i++) {
      const dl = localSamples[i] - meanL;
      const dh = hostSamples[i - lag] - meanH;
      num += dl * dh;
      denomL += dl * dl;
      denomH += dh * dh;
    }

    const denom = Math.sqrt(denomL * denomH);
    if (denom < 1e-5) continue;

    const r = num / denom;
    if (r > bestR + 0.01) {
      bestR = r;
      bestLag = lag;
    }
  }

  if (bestR < 0) {
    return { lagSec: 0, correlation: 0, shouldWarn: false, label: null };
  }

  const lagSec = Math.round((bestLag / sampleRateHz) * 10) / 10;
  const shouldWarn =
    bestR > DRIFT_CONFIDENCE_THRESHOLD && Math.abs(lagSec) > DRIFT_WARN_LAG_SEC;

  let label: string | null = null;
  if (shouldWarn) {
    const absText = Math.abs(lagSec).toFixed(1);
    label =
      lagSec > 0
        ? `~${absText} s behind host — click LIVE on stream`
        : `~${absText} s ahead of host`;
  }

  return {
    lagSec,
    correlation: bestR,
    shouldWarn,
    label,
  };
}

export class RoomClient {
  private ws: WebSocket | null = null;
  private readonly wsUrl: string;
  private readonly callbacks: RoomClientCallbacks;

  private roomState: RoomStateSnapshot | null = null;
  private connectionStatus: 'disconnected' | 'connecting' | 'connected' =
    'disconnected';

  private pendingAction: ClientMessage | null = null;
  private reconnectInfo: {
    roomCode: string;
    name: string;
    animal?: AnimalId;
  } | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private manualDisconnect = false;
  private connectRetryCount = 0;
  private hasWokenServer = false;

  // Clock synchronization (serverNowMs - local Date.now())
  private clockOffsetMs = 0;
  private hasClockSync = false;

  // 20 Hz skater state throttle
  private lastSkaterSendMs = 0;

  // 10 Hz lobby audio pulse + cross-correlation drift meter
  private lobbyPulseTimer: ReturnType<typeof setInterval> | null = null;
  private driftEvalTimer: ReturnType<typeof setInterval> | null = null;
  private localBassRMS = 0;
  private latestHostBassRMS = 0;
  private lastHostPulseMs = 0;
  private localAudioLive = false;
  private localReady = false;
  private localAnimal: AnimalId = 'penguin';
  private lastReportedDriftSec: number | undefined;
  private readonly localBassBuf: number[] = [];
  private readonly hostBassBuf: number[] = [];

  constructor(callbacks: RoomClientCallbacks, wsUrl?: string) {
    this.callbacks = callbacks;
    const envWsUrl =
      typeof import.meta !== 'undefined'
        ? (import.meta.env?.VITE_WS_URL as string | undefined)
        : undefined;
    this.wsUrl = wsUrl ? resolveWebSocketUrl(wsUrl) : resolveWebSocketUrl(envWsUrl);
  }

  /**
   * Fires a silent background GET /health request to wake up free-tier hosts
   * (like Render) as soon as the player opens Multiplayer.
   */
  prewarmServer(): void {
    if (this.hasWokenServer || typeof fetch === 'undefined') return;
    const healthUrl = resolveHealthUrl(this.wsUrl);
    if (!healthUrl) return;
    this.hasWokenServer = true;
    fetch(healthUrl, { mode: 'cors', cache: 'no-store' }).catch(() => {
      // Ignore prewarm errors; actual WS connect handles retries cleanly
    });
  }

  getRoomState(): RoomStateSnapshot | null {
    return this.roomState;
  }

  getSelfPlayer(): PlayerLobbyInfo | null {
    if (!this.roomState) return null;
    return (
      this.roomState.players.find((p) => p.id === this.roomState?.selfId) ?? null
    );
  }

  isHost(): boolean {
    return Boolean(this.getSelfPlayer()?.isHost);
  }

  isConnected(): boolean {
    return this.connectionStatus === 'connected';
  }

  getServerNowMs(): number {
    return Date.now() + this.clockOffsetMs;
  }

  private updateClockOffset(serverNowMs: number): void {
    const sampleOffset = serverNowMs - Date.now();
    if (!this.hasClockSync) {
      this.clockOffsetMs = sampleOffset;
      this.hasClockSync = true;
    } else {
      this.clockOffsetMs += (sampleOffset - this.clockOffsetMs) * 0.25;
    }
  }

  createRoom(name: string, streamUrl: string, animal?: AnimalId): void {
    this.manualDisconnect = false;
    if (animal) this.localAnimal = animal;
    this.reconnectInfo = null;
    const msg: ClientMessage = {
      type: 'CREATE_ROOM',
      name,
      streamUrl: streamUrl.trim(),
      animal: this.localAnimal,
    };
    this.openAndSend(msg);
  }

  joinRoom(roomCode: string, name: string, animal?: AnimalId): void {
    this.manualDisconnect = false;
    if (animal) this.localAnimal = animal;
    const normalized = normalizeRoomCode(roomCode);
    this.reconnectInfo = null;
    const msg: ClientMessage = {
      type: 'JOIN_ROOM',
      roomCode: normalized,
      name,
      animal: this.localAnimal,
    };
    this.openAndSend(msg);
  }

  updateStatus(
    audioLive: boolean,
    ready: boolean,
    animal?: AnimalId,
    driftSec?: number
  ): void {
    this.localAudioLive = audioLive;
    this.localReady = audioLive ? ready : false;
    if (animal) this.localAnimal = animal;
    if (!audioLive) {
      this.resetDriftBuffers();
    }
    this.send({
      type: 'UPDATE_STATUS',
      audioLive: this.localAudioLive,
      ready: this.localReady,
      animal: this.localAnimal,
      driftSec,
    });
  }

  /** Called every render frame with the latest local `bassLevel` (0..1) while in LOBBY. */
  setLocalBassRMS(bassRMS: number): void {
    this.localBassRMS = Math.max(0, Math.min(1, bassRMS));
  }

  startRun(allowUnready = false): void {
    this.send({ type: 'START_RUN', allowUnready });
  }

  kickPlayer(targetId: string): void {
    this.send({ type: 'KICK_PLAYER', targetId });
  }

  setMaxPlayers(maxPlayers: number): void {
    this.send({ type: 'SET_MAX_PLAYERS', maxPlayers });
  }

  sendSkaterState(state: Omit<SkaterNetState, 'id'>): void {
    if (!this.roomState || this.roomState.phase !== 'RUNNING') return;
    const now = performance.now();
    if (now - this.lastSkaterSendMs < SKATER_SEND_INTERVAL_MS) {
      return;
    }
    this.lastSkaterSendMs = now;
    this.send({ type: 'SKATER_STATE', state });
  }

  sendOrbSpawnBatch(orbs: SharedOrbSpawn[]): void {
    if (!this.roomState || this.roomState.phase !== 'RUNNING') return;
    if (!this.isHost() || orbs.length === 0) return;
    this.send({ type: 'ORB_SPAWN_BATCH', orbs });
  }

  sendOrbCollect(orbId: number): void {
    if (!this.roomState || this.roomState.phase !== 'RUNNING') return;
    this.send({ type: 'ORB_COLLECT', orbId });
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.pendingAction = null;
    this.reconnectInfo = null;
    this.stopLobbyTimers();
    this.resetDriftBuffers();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.roomState = null;
    this.setConnectionStatus('disconnected');
  }

  private openAndSend(msg: ClientMessage): void {
    this.pendingAction = msg;
    this.connectRetryCount = 0;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send(msg);
      this.pendingAction = null;
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      return;
    }
    this.connectSocket();
  }

  private connectSocket(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.setConnectionStatus('connecting');
    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.connectRetryCount = 0;
      this.setConnectionStatus('connected');
      if (this.pendingAction) {
        this.send(this.pendingAction);
        this.pendingAction = null;
      } else if (this.reconnectInfo) {
        this.send({
          type: 'JOIN_ROOM',
          roomCode: this.reconnectInfo.roomCode,
          name: this.reconnectInfo.name,
          animal: this.reconnectInfo.animal,
        });
      }
    });

    ws.addEventListener('message', (event) => {
      if (this.ws !== ws) return;
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      this.handleServerMessage(msg);
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopLobbyTimers();

      if (this.manualDisconnect) {
        this.setConnectionStatus('disconnected');
        return;
      }

      // If waiting to create/join on a waking free-tier server, retry gracefully before failing
      if (this.pendingAction && this.connectRetryCount < COLD_START_MAX_RETRIES) {
        this.connectRetryCount++;
        this.setConnectionStatus('connecting');
        this.reconnectTimer = setTimeout(() => {
          if (!this.manualDisconnect && this.pendingAction) {
            this.connectSocket();
          }
        }, COLD_START_RETRY_MS);
        return;
      }

      if (this.pendingAction) {
        this.pendingAction = null;
        this.setConnectionStatus('disconnected');
        this.callbacks.onError?.(
          'Unable to reach the multiplayer server right now. Please try again in a moment.'
        );
        return;
      }

      this.setConnectionStatus('disconnected');
      if (this.reconnectInfo) {
        this.reconnectTimer = setTimeout(() => {
          if (!this.manualDisconnect && this.reconnectInfo) {
            this.connectSocket();
          }
        }, 1500);
      }
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws) return;
      // Suppress transient errors while auto-retrying a waking server; close handler surfaces final failure
      if (!this.pendingAction && !this.reconnectInfo) {
        this.callbacks.onError?.(
          'Unable to reach the multiplayer server right now. Please try again in a moment.'
        );
      }
    });
  }

  private handleServerMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case 'ROOM_STATE': {
        if (msg.serverNowMs !== undefined) {
          this.updateClockOffset(msg.serverNowMs);
        }
        this.roomState = {
          roomCode: msg.roomCode,
          selfId: msg.selfId,
          riverSeed: msg.riverSeed,
          streamUrl: msg.streamUrl,
          phase: msg.phase,
          maxPlayers: msg.maxPlayers ?? 8,
          players: msg.players,
          startAtServerMs: msg.startAtServerMs,
        };
        const self = msg.players.find((p) => p.id === msg.selfId);
        if (self) {
          if (self.animal) {
            this.localAnimal = self.animal;
          }
          this.reconnectInfo = {
            roomCode: msg.roomCode,
            name: self.name,
            animal: self.animal ?? this.localAnimal,
          };
        }

        if (msg.phase === 'LOBBY') {
          this.ensureLobbyTimers();
        } else {
          this.stopLobbyTimers();
          this.resetDriftBuffers();
        }

        this.callbacks.onRoomState?.(this.roomState);
        break;
      }

      case 'HOST_AUDIO_PULSE': {
        this.updateClockOffset(msg.serverNowMs);
        this.latestHostBassRMS = Math.max(0, Math.min(1, msg.bassRMS));
        this.lastHostPulseMs = performance.now();
        break;
      }

      case 'START_COUNTDOWN': {
        this.updateClockOffset(msg.serverNowMs);
        this.stopLobbyTimers();
        this.resetDriftBuffers();
        if (this.roomState) {
          this.roomState = {
            ...this.roomState,
            phase: 'COUNTDOWN',
            riverSeed: msg.riverSeed,
            startAtServerMs: msg.startAtServerMs,
          };
        }
        this.callbacks.onStartCountdown?.({
          startAtServerMs: msg.startAtServerMs,
          serverNowMs: msg.serverNowMs,
          riverSeed: msg.riverSeed,
        });
        break;
      }

      case 'WORLD_SNAPSHOT': {
        this.updateClockOffset(msg.serverNowMs);
        this.callbacks.onWorldSnapshot?.(msg.states, msg.serverNowMs);
        break;
      }

      case 'ORB_SPAWN_BATCH': {
        this.callbacks.onOrbSpawnBatch?.(msg.orbs);
        break;
      }

      case 'ORB_COLLECTED': {
        this.callbacks.onOrbCollected?.(msg.orbId, msg.collectorId);
        break;
      }

      case 'KICKED': {
        this.manualDisconnect = true;
        this.reconnectInfo = null;
        this.stopLobbyTimers();
        this.resetDriftBuffers();
        this.roomState = null;
        this.callbacks.onKicked?.(msg.reason);
        break;
      }

      case 'ERROR': {
        this.callbacks.onError?.(msg.message);
        break;
      }
    }
  }

  private ensureLobbyTimers(): void {
    if (!this.lobbyPulseTimer) {
      this.lobbyPulseTimer = setInterval(() => {
        if (!this.roomState || this.roomState.phase !== 'LOBBY') return;
        if (!this.localAudioLive) return;

        // Send 10 Hz bassRMS pulse in LOBBY
        this.send({
          type: 'LOBBY_AUDIO_PULSE',
          bassRMS: this.localBassRMS,
        });

        // Guests record aligned 10 Hz buffers of local vs host bassRMS
        if (!this.isHost() && performance.now() - this.lastHostPulseMs < 1500) {
          this.localBassBuf.push(this.localBassRMS);
          this.hostBassBuf.push(this.latestHostBassRMS);
          if (this.localBassBuf.length > DRIFT_BUFFER_SAMPLES) {
            this.localBassBuf.shift();
          }
          if (this.hostBassBuf.length > DRIFT_BUFFER_SAMPLES) {
            this.hostBassBuf.shift();
          }
        }
      }, 100); // 10 Hz
    }

    if (!this.driftEvalTimer) {
      this.driftEvalTimer = setInterval(() => {
        if (!this.roomState || this.roomState.phase !== 'LOBBY') return;
        if (this.isHost() || !this.localAudioLive) return;
        if (this.localBassBuf.length < DRIFT_MIN_OVERLAP) return;

        const estimate = computeBassDrift(
          this.localBassBuf,
          this.hostBassBuf,
          DRIFT_SAMPLE_RATE_HZ
        );
        this.callbacks.onDriftUpdate?.(estimate);

        const nextDrift = estimate.shouldWarn ? estimate.lagSec : undefined;
        if (nextDrift !== this.lastReportedDriftSec) {
          this.lastReportedDriftSec = nextDrift;
          this.send({
            type: 'UPDATE_STATUS',
            audioLive: this.localAudioLive,
            ready: this.localReady,
            animal: this.localAnimal,
            driftSec: nextDrift,
          });
        }
      }, 1000); // Every 1 s
    }
  }

  private stopLobbyTimers(): void {
    if (this.lobbyPulseTimer) {
      clearInterval(this.lobbyPulseTimer);
      this.lobbyPulseTimer = null;
    }
    if (this.driftEvalTimer) {
      clearInterval(this.driftEvalTimer);
      this.driftEvalTimer = null;
    }
  }

  private resetDriftBuffers(): void {
    this.localBassBuf.length = 0;
    this.hostBassBuf.length = 0;
    this.lastReportedDriftSec = undefined;
  }

  private send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private setConnectionStatus(
    status: 'disconnected' | 'connecting' | 'connected'
  ): void {
    if (this.connectionStatus !== status) {
      this.connectionStatus = status;
      this.callbacks.onConnectionChange?.(status);
    }
  }
}
