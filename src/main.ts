import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import './style.css';

import { AudioAnalyzer } from './audio/AudioAnalyzer';
import { AudioInputManager } from './audio/AudioInputManager';
import { AudioSourceManager } from './audio/audioSourceManager';
import { RAINBOW_BANDS } from './audio/BandPalette';
import { FoleySynth } from './audio/FoleySynth';
import { getAnimalStanceHalfWidth } from './game/AnimalRig';
import { CameraRig } from './game/CameraRig';
import {
  PATH_RETENTION_DISTANCE_M,
  RemoteSkaterManager,
  computeAutoCatchUpBoost,
  computeLeaderboardRankings,
  computeStragglerTeleport,
} from './game/RemoteSkaterManager';
import { RoadBuffer } from './game/roadBuffer';
import { RoadGenerator } from './game/roadGenerator';
import { AnimalKind, SkaterAvatar } from './game/SkaterAvatar';
import {
  MAX_COMBO_LEVEL,
  MAX_COMBO_STACK,
  SkaterController,
} from './game/SkaterController';
import { SkaterInterpolator } from './game/skaterInterpolator';
import { StateFlags, encodeComboFlags } from './net/binaryState';
import {
  PlayerInfo,
  PlayerLobbyInfo,
  ROOM_ID_LENGTH,
  SharedHoldRibbonSpawn,
  SharedOrbSpawn,
  normalizeRoomId,
} from './net/protocol';
import { resolveWebSocketUrl } from './net/RoomClient';
import { RtcGuest } from './net/rtcGuest';
import { RtcHost } from './net/rtcHost';
import { HudOverlay, SelectedAudioChoice, SpeedUnit } from './ui/HudOverlay';
import { LobbyOverlay, PrivateRoomView } from './ui/LobbyOverlay';
import { IceGenerator } from './world/IceGenerator';
import {
  preloadAllSkaterModels,
  preloadRiggedAnimalTemplate,
} from './world/ModelLibrary';
import { createProceduralTextureSet } from './world/ProceduralTextures';
import { RiverSpline } from './world/RiverSpline';
import {
  FOG_COLOR,
  FOG_DENSITY,
  MoonBoostVisual,
  RiverTrack,
} from './world/RiverTrack';
import { TrailBoostVisual, WakeMesh } from './world/WakeMesh';

type AppMode = 'home' | 'solo' | 'lobby' | 'countdown' | 'playing' | 'paused';
type MultiplayerRole = 'none' | 'host' | 'guest';

function updateUrlRoomParam(roomId: string | null): void {
  try {
    const url = new URL(window.location.href);
    if (roomId) {
      url.searchParams.set('room', roomId);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // ignore history errors
  }
}

function isTypingInField(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function isMobileBrowser(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent || '';
  const mobileUa =
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const coarseTouch =
    (window.matchMedia?.('(pointer: coarse)')?.matches ||
      navigator.maxTouchPoints > 1) &&
    Math.min(window.innerWidth, window.innerHeight) <= 1024;
  return mobileUa || coarseTouch;
}

async function lockMobileLandscape(requestFullscreenFirst = false): Promise<void> {
  try {
    if (
      requestFullscreenFirst &&
      !document.fullscreenElement &&
      typeof document.documentElement.requestFullscreen === 'function'
    ) {
      await document.documentElement.requestFullscreen().catch(() => {});
    }
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
    };
    if (orientation && typeof orientation.lock === 'function') {
      await orientation.lock('landscape');
    }
  } catch {
    // Some mobile browsers (e.g. iOS Safari) disallow programmatic orientation lock;
    // the rotate-to-landscape overlay handles portrait fallback cleanly.
  }
}

function prewarmSignalingServer(): void {
  if (typeof fetch === 'undefined') return;
  try {
    const envWsUrl =
      typeof import.meta !== 'undefined'
        ? (import.meta.env?.VITE_WS_URL as string | undefined)
        : undefined;
    const wsUrl = resolveWebSocketUrl(envWsUrl);
    const parsed = new URL(wsUrl);
    parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    parsed.pathname = '/health';
    parsed.search = '';
    fetch(parsed.toString(), { mode: 'cors', cache: 'no-store' }).catch(() => {
      // ignore prewarm failures
    });
  } catch {
    // ignore
  }
}

function toLobbyRoster(players: readonly PlayerInfo[]): PlayerLobbyInfo[] {
  return players.map((p) => ({
    id: p.peerId,
    name: p.name,
    color: p.color,
    isHost: p.slot === 0,
    audioLive: p.audioReady,
    ready: p.audioReady,
    animal: p.animal,
  }));
}

function bootstrap(): void {
  const container = document.getElementById('app');
  if (!container) {
    throw new Error('Missing #app root element.');
  }

  // Renderer & Scene
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(FOG_COLOR);
  scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

  // Soft wrap-around studio IBL so textured GLB skaters & winter props never look muddy in shadows
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envTarget.texture;
  scene.environmentIntensity = 0.52;
  pmremGenerator.dispose();

  const camera = new THREE.PerspectiveCamera(
    66,
    window.innerWidth / window.innerHeight,
    0.2,
    600
  );

  // Multisampled HalfFloat EffectComposer for selective HDR Bloom
  const composerTarget = new THREE.WebGLRenderTarget(
    window.innerWidth,
    window.innerHeight,
    {
      type: THREE.HalfFloatType,
      samples: 4,
    }
  );
  const composer = new EffectComposer(renderer, composerTarget);
  composer.setSize(window.innerWidth, window.innerHeight);
  composer.addPass(new RenderPass(scene, camera));
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight),
    0.48,
    0.48,
    0.96
  );
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  // World & Gameplay Systems
  const textures = createProceduralTextureSet();
  const spline = new RiverSpline(0, 0);
  const riverTrack = new RiverTrack(spline, textures, scene, 0);
  const wakeMesh = new WakeMesh(spline, textures.wakeTexture, scene);
  const iceGen = new IceGenerator(spline, textures, scene);
  const skater = new SkaterController();
  const avatar = new SkaterAvatar(
    textures.particleTexture,
    textures.scarfTexture,
    scene
  );
  const remoteSkaters = new RemoteSkaterManager(spline, textures, scene);
  const cameraRig = new CameraRig(camera, spline);

  // Audio Systems
  const soloAudioInput = new AudioInputManager();
  const hostAudioSources = new AudioSourceManager();
  const audioAnalyzer = new AudioAnalyzer();
  const foleySynth = new FoleySynth();

  // P2P Lookahead Road & Skater Interpolation Systems
  const roadGenerator = new RoadGenerator({
    lookaheadMs: 1200,
    intervalMs: 100,
    segmentLength: 10,
  });
  const roadBuffer = new RoadBuffer();
  const skaterInterpolator = new SkaterInterpolator();

  // App State & Tuning
  const mobileBrowser = isMobileBrowser();
  let mode: AppMode = 'home';
  const sensitivity = 1.0;
  const lookaheadSec = 1.45;
  const foleyVolume = 0.2;
  let sfxMuted = false;
  let speedUnit: SpeedUnit = 'mph';
  let onScreenControlsEnabled = mobileBrowser;
  let selectedAnimal: AnimalKind = 'penguin';
  skater.setStanceHalfWidth(getAnimalStanceHalfWidth(selectedAnimal));
  // Once the initial skater GLB finishes loading, quietly preload the remaining 7 skater GLBs
  // in the background so character selection switches instantly between GLB models.
  void preloadRiggedAnimalTemplate(selectedAnimal).then(() => {
    window.setTimeout(() => preloadAllSkaterModels(selectedAnimal), 400);
  });
  let selectedAudio: SelectedAudioChoice = 'none';
  let selectedBuiltInTrackId: string | null = null;
  let selectedFile: File | null = null;
  let chorusFactor = 0;

  if (mobileBrowser) {
    void lockMobileLandscape(false);
  }

  // Private-Room P2P Session State
  let mpRole: MultiplayerRole = 'none';
  let mpRoomView: PrivateRoomView | null = null;
  let mpSettingsOpen = false;
  let currentRiverSeed = 0;
  let countdownStartHostMs = 0;
  let skateBannerTimer = 0;
  let pendingNetworkOrbs: SharedOrbSpawn[] = [];
  let pendingNetworkRibbons: SharedHoldRibbonSpawn[] = [];
  let localScore = 0;
  let autoCatchUpActive = false;
  const slotToPeerId = new Map<number, string>();

  // Input state
  const keys = new Set<string>();
  let stridePushQueued = false;

  const isInMultiplayer = () => mpRole !== 'none';

  const getNowHostMs = (): number => {
    if (mpRole === 'host') return rtcHost.nowHostMs();
    if (mpRole === 'guest') return rtcGuest.nowHostMs();
    return performance.now();
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
        if (mobileBrowser) {
          void lockMobileLandscape(false);
        }
      }
    } catch {
      // Ignore if browser rejects fullscreen request
    }
  };

  const ensureFoleyReady = async () => {
    try {
      const ctx = await soloAudioInput.ensureContext();
      foleySynth.init(ctx);
      foleySynth.setVolume(sfxMuted ? 0 : foleyVolume);
    } catch {
      // Browser may defer AudioContext resume until first user gesture
    }
  };

  const connectAnalyzerToSolo = async () => {
    const ctx = await soloAudioInput.ensureContext();
    const inputNode = soloAudioInput.getAnalysisInput();
    if (inputNode) {
      audioAnalyzer.connect(ctx, inputNode);
    }
    foleySynth.init(ctx);
    foleySynth.setVolume(sfxMuted ? 0 : foleyVolume);
  };

  const connectAnalyzerToHostBus = () => {
    const ctx = hostAudioSources.getContext();
    const bus = hostAudioSources.getAnalysisBus();
    if (ctx && bus) {
      audioAnalyzer.connect(ctx, bus);
    }
  };

  const connectAnalyzerToGuestBus = () => {
    const ctx = rtcGuest.getAudioContext();
    const bus = rtcGuest.getAnalysisBus();
    if (ctx && bus) {
      audioAnalyzer.connect(ctx, bus);
    }
  };

  // Start ambient silent-night skating SFX on Home
  void ensureFoleyReady();
  const unlockFoleyOnGesture = () => {
    void ensureFoleyReady();
    if (soloAudioInput.getContext()?.state === 'running') {
      window.removeEventListener('pointerdown', unlockFoleyOnGesture);
      window.removeEventListener('keydown', unlockFoleyOnGesture);
    }
  };
  window.addEventListener('pointerdown', unlockFoleyOnGesture, { passive: true });
  window.addEventListener('keydown', unlockFoleyOnGesture, { passive: true });

  const getMultiplayerStartLaneD = (): number => {
    if (!mpRoomView || mpRoomView.players.length <= 1) return 0;
    const idx = mpRoomView.players.findIndex(
      (p) => p.peerId === mpRoomView?.selfPeerId
    );
    if (idx < 0) return 0;
    const spacing = Math.min(
      2.0,
      12.0 / Math.max(1, mpRoomView.players.length - 1)
    );
    return (idx - (mpRoomView.players.length - 1) * 0.5) * spacing;
  };

  const syncMultiplayerRoomState = (view: PrivateRoomView) => {
    mpRoomView = view;
    slotToPeerId.clear();
    for (const p of view.players) {
      slotToPeerId.set(p.slot, p.peerId);
    }
    updateUrlRoomParam(view.roomId);
    remoteSkaters.syncRoster(view.selfPeerId, toLobbyRoster(view.players));
    lobbyOverlay.updateRoomState(view);

    const self = view.players.find((p) => p.peerId === view.selfPeerId);
    if (self?.animal && self.animal !== selectedAnimal) {
      selectedAnimal = self.animal;
      avatar.setAnimal(self.animal);
      skater.setStanceHalfWidth(getAnimalStanceHalfWidth(self.animal));
      hud.setSelectedAnimal(self.animal);
      lobbyOverlay.setSelectedAnimal(self.animal);
      if (mode === 'lobby') {
        triggerAnimalSelectTwizzle();
      }
    }
  };

  const leaveMultiplayerSession = (returnToHome: boolean) => {
    if (mpRole === 'host') {
      hostAudioSources.stopCurrentSource(false);
      rtcHost.disconnect();
    } else if (mpRole === 'guest') {
      rtcGuest.disconnect();
    }

    mpRole = 'none';
    mpRoomView = null;
    mpSettingsOpen = false;
    pendingNetworkOrbs = [];
    pendingNetworkRibbons = [];
    slotToPeerId.clear();
    roadBuffer.clear();
    skaterInterpolator.clear();
    countdownStartHostMs = 0;
    skateBannerTimer = 0;
    localScore = 0;
    autoCatchUpActive = false;

    remoteSkaters.clearAll();
    updateUrlRoomParam(null);
    lobbyOverlay.setPauseModal(false, false, '');
    lobbyOverlay.updateInGameHud(false, false);
    lobbyOverlay.showEntryView();

    if (currentRiverSeed !== 0) {
      currentRiverSeed = 0;
      spline.reset(0, 0);
      riverTrack.setSeed(0);
      attractS = 0;
      cameraRig.reset();
      wakeMesh.reset(0, 0);
    }

    if (returnToHome) {
      lobbyOverlay.setVisible(false);
      mode = 'home';
      hud.setMode('home');
    } else {
      lobbyOverlay.setVisible(true);
      mode = 'lobby';
      hud.setMode('lobby');
    }
  };

  const beginRun = async (spawnS = 0, riverSeed = 0) => {
    if (!isInMultiplayer() && soloAudioInput.getActiveSource() !== 'none') {
      await connectAnalyzerToSolo();
    } else if (mpRole === 'host') {
      connectAnalyzerToHostBus();
    } else if (mpRole === 'guest') {
      connectAnalyzerToGuestBus();
    }
    audioAnalyzer.resetBaselines();

    currentRiverSeed = riverSeed >>> 0;
    spline.reset(spawnS, currentRiverSeed);
    riverTrack.setSeed(currentRiverSeed);
    cameraRig.reset();

    const startSample = spline.sample(spawnS, 0);
    const startD = isInMultiplayer() ? getMultiplayerStartLaneD() : 0;
    skater.reset(spawnS, startSample.heading);
    skater.state.d = startD;
    localScore = 0;
    autoCatchUpActive = false;
    iceGen.reset();

    if (mpRole === 'host') {
      roadGenerator.reset(spawnS, currentRiverSeed);
      roadBuffer.clear();
    } else if (mpRole === 'none') {
      roadBuffer.clear();
    }

    if (isInMultiplayer() && pendingNetworkOrbs.length > 0) {
      iceGen.spawnNetworkOrbs(
        pendingNetworkOrbs,
        spawnS,
        (targetS, side, cf) => riverTrack.getFrontTreeAnchor(targetS, side, cf),
        skater.state.speed
      );
      pendingNetworkOrbs = [];
    }
    if (isInMultiplayer() && pendingNetworkRibbons.length > 0) {
      for (const ribbon of pendingNetworkRibbons) {
        iceGen.spawnNetworkRibbon(ribbon, spawnS);
      }
      pendingNetworkRibbons = [];
    }
    avatar.cancelShowcaseTwizzle();
    wakeMesh.reset(spawnS, startD);

    attractS = spawnS;
    chorusFactor = 0;
    mpSettingsOpen = false;
    hud.clearOnScreenInput();
    (document.activeElement as HTMLElement | null)?.blur?.();

    if (mobileBrowser) {
      void lockMobileLandscape(true);
    }

    lobbyOverlay.setPauseModal(false, false, '');
    lobbyOverlay.setVisible(false);
    mode = 'playing';
    hud.setMode('playing');
  };

  const enterCountdown = (startHostTime: number, riverSeed: number) => {
    currentRiverSeed = riverSeed >>> 0;
    countdownStartHostMs = startHostTime;
    skateBannerTimer = 0;

    spline.reset(0, currentRiverSeed);
    riverTrack.setSeed(currentRiverSeed);
    cameraRig.reset();
    const startSample = spline.sample(0, 0);
    const startD = getMultiplayerStartLaneD();
    skater.reset(0, startSample.heading);
    skater.state.d = startD;
    iceGen.reset();
    roadBuffer.clear();
    skaterInterpolator.clear();
    pendingNetworkOrbs = [];
    pendingNetworkRibbons = [];
    localScore = 0;
    autoCatchUpActive = false;
    mpSettingsOpen = false;
    hud.setMultiplayerSettingsOpen(false, mpRole === 'host');
    avatar.cancelShowcaseTwizzle();
    wakeMesh.reset(0, startD);
    remoteSkaters.resetStreams();

    lobbyOverlay.setPauseModal(false, false, '');
    lobbyOverlay.updateInGameHud(false, false);
    lobbyOverlay.setVisible(false);
    lobbyOverlay.setCountdownVisible(
      true,
      Math.max(0, (startHostTime - getNowHostMs()) * 0.001)
    );
    mode = 'countdown';
    hud.setMode('countdown');
  };

  // =========================================================================
  // WebRTC Host & Guest Managers + Host AudioSourceManager Wiring
  // =========================================================================
  const rtcHost = new RtcHost({
    onRoomCreated: (roomId) => {
      updateUrlRoomParam(roomId);
    },
    onRoomState: ({ roomId, phase, players, audioSourceLabel, maxPlayers }) => {
      syncMultiplayerRoomState({
        roomId,
        selfPeerId: 'host',
        isHost: true,
        phase,
        maxPlayers,
        players,
        audioSourceLabel,
        hasActiveAudioSource: hostAudioSources.getActiveKind() !== 'none',
      });
    },
    onWorldSnapshot: (snapshot) => {
      skaterInterpolator.ingestSnapshot(snapshot, 0);
    },
    onOrbCollected: (orbId) => {
      iceGen.removeOrbById(orbId, true);
    },
    onConnectionChange: (status) => {
      lobbyOverlay.setConnectionStatus(status);
    },
    onError: (message) => {
      lobbyOverlay.showError(message);
    },
  });

  const rtcGuest = new RtcGuest({
    onJoined: (roomId) => {
      updateUrlRoomParam(roomId);
    },
    onRoomState: ({
      roomId,
      peerId,
      phase,
      players,
      audioSourceLabel,
      maxPlayers,
    }) => {
      syncMultiplayerRoomState({
        roomId,
        selfPeerId: peerId,
        isHost: false,
        phase,
        maxPlayers,
        players,
        audioSourceLabel,
        hasActiveAudioSource: audioSourceLabel !== 'No Audio Selected',
      });
      lobbyOverlay.setGuestAudioState(
        rtcGuest.hasRemoteAudioStream(),
        rtcGuest.isAutoplayBlocked()
      );
    },
    onRemoteAudioStream: () => {
      connectAnalyzerToGuestBus();
      lobbyOverlay.setGuestAudioState(true, rtcGuest.isAutoplayBlocked());
    },
    onAutoplayBlocked: (blocked) => {
      lobbyOverlay.setGuestAudioState(rtcGuest.hasRemoteAudioStream(), blocked);
    },
    onCountdownStart: ({ startHostTime, seed, spawnS }) => {
      if (typeof spawnS === 'number' && Number.isFinite(spawnS)) {
        // Late join into an in-progress run: spawn immediately 400 m behind the leader
        void beginRun(Math.max(0, spawnS), seed);
        return;
      }
      const remainingMs = startHostTime - rtcGuest.nowHostMs();
      if (remainingMs <= 100) {
        void beginRun(0, seed);
      } else {
        enterCountdown(startHostTime, seed);
      }
    },
    onGamePause: (reason) => {
      if (mode === 'playing' || mode === 'countdown') {
        mode = 'paused';
        hud.setMode('paused');
        const msg =
          reason === 'audio-ended'
            ? 'Host audio capture ended. Waiting for Host to select another audio source...'
            : 'The Host paused the run.';
        lobbyOverlay.setPauseModal(true, false, msg, false);
      }
    },
    onGameResume: () => {
      if (mode === 'paused') {
        lobbyOverlay.setPauseModal(false, false, '');
        mode = 'playing';
        hud.setMode('playing');
      }
    },
    onRoadSegment: (segment) => {
      roadBuffer.push(segment);
    },
    onRoadBackfill: (segments) => {
      roadBuffer.pushBatch(segments);
    },
    onWorldSnapshot: (snapshot) => {
      const selfSlot = rtcGuest.getSelfSlot() ?? undefined;
      skaterInterpolator.ingestSnapshot(snapshot, selfSlot);
    },
    onOrbSpawnBatch: (orbs) => {
      if (mode === 'playing') {
        iceGen.spawnNetworkOrbs(
          orbs,
          skater.state.s,
          (targetS, side, cf) => riverTrack.getFrontTreeAnchor(targetS, side, cf),
          skater.state.speed
        );
      } else {
        pendingNetworkOrbs.push(...orbs);
        if (pendingNetworkOrbs.length > 96) {
          pendingNetworkOrbs = pendingNetworkOrbs.slice(-96);
        }
      }
    },
    onOrbCollected: (orbId) => {
      iceGen.removeOrbById(orbId, true);
      if (pendingNetworkOrbs.length > 0) {
        pendingNetworkOrbs = pendingNetworkOrbs.filter((o) => o.id !== orbId);
      }
    },
    onHoldRibbonSpawn: (ribbon) => {
      if (mode === 'playing') {
        iceGen.spawnNetworkRibbon(ribbon, skater.state.s);
      } else {
        pendingNetworkRibbons.push(ribbon);
        if (pendingNetworkRibbons.length > 32) {
          pendingNetworkRibbons = pendingNetworkRibbons.slice(-32);
        }
      }
    },
    onHoldRibbonExtend: (update) => {
      if (mode === 'playing') {
        iceGen.extendNetworkRibbon(update);
      } else {
        const queued = pendingNetworkRibbons.find((r) => r.id === update.id);
        if (queued) {
          queued.points.push(...update.points);
          if (update.sealed) queued.sealed = true;
        }
      }
    },
    onRoomClosed: (reason) => {
      leaveMultiplayerSession(false);
      lobbyOverlay.showError(
        reason === 'expired'
          ? 'This private room expired.'
          : 'The Host disconnected and the private room was closed.'
      );
    },
    onKicked: (reason) => {
      leaveMultiplayerSession(false);
      lobbyOverlay.showError(
        reason || 'You were removed from the lobby by the host.'
      );
    },
    onConnectionChange: (status) => {
      lobbyOverlay.setConnectionStatus(status);
    },
    onError: (message) => {
      lobbyOverlay.showError(message);
    },
  });

  hostAudioSources.setCallbacks({
    onTrackChanged: (track, label) => {
      connectAnalyzerToHostBus();
      if (mpRole === 'host') {
        void rtcHost.replaceAudioTrack(track, label);
        if (mode === 'paused' && track) {
          lobbyOverlay.setPauseModal(
            true,
            true,
            `Audio swapped to "${label}". Click Resume Run to continue.`,
            true
          );
        }
      } else if (mpRole === 'none') {
        lobbyOverlay.setPreselectedHostAudio(Boolean(track), label);
      }
    },
    onAudioEnded: (reason) => {
      if (mpRole === 'none') {
        lobbyOverlay.setPreselectedHostAudio(false, 'No Audio Selected', '');
        lobbyOverlay.showError(
          'Audio sharing stopped. Select another audio source before creating a room.'
        );
        return;
      }
      if (mpRole !== 'host') return;
      if (mode === 'playing' || mode === 'countdown') {
        rtcHost.pauseGame(reason);
        mode = 'paused';
        hud.setMode('paused');
        lobbyOverlay.setPauseModal(
          true,
          true,
          'Shared audio capture ended. Choose another audio source below to resume without disconnecting Guests.',
          false
        );
      } else {
        lobbyOverlay.showError(
          'Audio sharing stopped. Select another audio source to continue.'
        );
      }
    },
  });

  // Section 7: Guest tab backgrounding recovery
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (mpRole !== 'guest' || mode !== 'playing') return;
    const nowHost = rtcGuest.nowHostMs();
    roadBuffer.pruneExpired(nowHost, 2000);
    const activeZ = roadBuffer.getActiveZForHostTime(nowHost);
    if (activeZ !== null && Math.abs(skater.state.s - activeZ) > 35) {
      skater.state.s = activeZ;
      wakeMesh.reset(activeZ, skater.state.d);
    }
  });

  // =========================================================================
  // HUD & Lobby UI
  // =========================================================================
  const hud = new HudOverlay(
    container,
    {
      animal: selectedAnimal,
      speedUnit,
      onScreenControls: onScreenControlsEnabled,
      isMobile: mobileBrowser,
      sfxMuted,
    },
    {
      onOpenSolo: () => {
        mode = 'solo';
        hud.setSoloStep('skater', false);
        hud.setMode('solo');
        preloadAllSkaterModels(selectedAnimal);
        triggerAnimalSelectTwizzle();
      },
      onOpenMultiplayer: () => {
        mode = 'lobby';
        hud.setMode('lobby');
        lobbyOverlay.showEntryView();
        lobbyOverlay.setVisible(true);
        preloadAllSkaterModels(selectedAnimal);
        prewarmSignalingServer();
      },
      onBackToHome: () => {
        soloAudioInput.stopCurrentSource();
        if (selectedAudio === 'live') {
          selectedAudio = 'none';
          hud.setSelectedAudio('none');
        }
        mode = 'home';
        hud.setMode('home');
      },
      onSelectBuiltIn: (trackId: string) => {
        if (soloAudioInput.getActiveSource() === 'live') {
          soloAudioInput.stopCurrentSource();
        }
        selectedBuiltInTrackId = trackId;
        selectedAudio = 'builtin';
        hud.setSelectedAudio('builtin', trackId);
      },
      onSelectLive: async () => {
        try {
          await soloAudioInput.startLiveCapture();
          await connectAnalyzerToSolo();
          selectedAudio = 'live';
          hud.setSelectedAudio('live', 'Connected · Ready to play');
        } catch (err) {
          hud.showWarning(
            err instanceof Error
              ? err.message
              : 'Live audio capture was cancelled or blocked.'
          );
        }
      },
      onSelectFile: (file: File) => {
        if (soloAudioInput.getActiveSource() === 'live') {
          soloAudioInput.stopCurrentSource();
        }
        selectedFile = file;
        selectedAudio = 'file';
        hud.setSelectedAudio('file', file.name);
      },
      onPlay: async () => {
        try {
          if (selectedAudio === 'builtin') {
            if (!selectedBuiltInTrackId) {
              hud.showWarning('Please select an initial song first.');
              return;
            }
            await soloAudioInput.startBuiltInTrack(selectedBuiltInTrackId);
          } else if (selectedAudio === 'file') {
            if (!selectedFile) {
              hud.showWarning('Please choose an audio file first.');
              return;
            }
            await soloAudioInput.startFile(selectedFile);
          } else if (selectedAudio === 'live') {
            if (soloAudioInput.getActiveSource() !== 'live') {
              await soloAudioInput.startLiveCapture();
            }
          } else {
            hud.showWarning('Please choose an audio source first.');
            return;
          }
          mpRole = 'none';
          await beginRun(0, 0);
        } catch (err) {
          hud.showWarning(
            err instanceof Error ? err.message : 'Unable to start audio.'
          );
        }
      },
      onSelectAnimal: (animal: AnimalKind) => {
        if (mpRole === 'host') {
          rtcHost.setHostAnimal(animal);
          return;
        }
        if (mpRole === 'guest') {
          rtcGuest.setAnimal(animal);
          return;
        }
        selectedAnimal = animal;
        avatar.setAnimal(animal);
        skater.setStanceHalfWidth(getAnimalStanceHalfWidth(animal));
        lobbyOverlay.setSelectedAnimal(animal);
        if (mode === 'solo' || mode === 'lobby') {
          triggerAnimalSelectTwizzle();
        }
      },
      onTogglePause: async () => {
        if (mpRole === 'host' && mode === 'playing') {
          rtcHost.pauseGame('host-paused');
          await hostAudioSources.setPaused(true);
          mode = 'paused';
          hud.setMode('paused');
          lobbyOverlay.setPauseModal(
            true,
            true,
            'Run paused. You can swap audio sources mid-run without disconnecting Guests, or resume.',
            hostAudioSources.getActiveKind() !== 'none'
          );
          return;
        }
        if (mpRole === 'host' && mode === 'paused') {
          if (hostAudioSources.getActiveKind() === 'none') return;
          await hostAudioSources.setPaused(false);
          rtcHost.resumeGame();
          lobbyOverlay.setPauseModal(false, false, '');
          mode = 'playing';
          hud.setMode('playing');
          return;
        }
        if (mpRole === 'guest' && mode === 'playing') {
          mpSettingsOpen = !mpSettingsOpen;
          hud.setMultiplayerSettingsOpen(mpSettingsOpen, false);
          return;
        }
        if (mode === 'playing') {
          mode = 'paused';
          await soloAudioInput.setPaused(true);
          hud.setMode('paused');
        } else if (mode === 'paused') {
          mode = 'playing';
          await soloAudioInput.setPaused(false);
          hud.setMode('playing');
        }
      },
      onToggleFullscreen: () => {
        void toggleFullscreen();
      },
      onReturnToHome: () => {
        soloAudioInput.stopCurrentSource();
        if (selectedAudio === 'live') {
          selectedAudio = 'none';
          hud.setSelectedAudio('none');
        }
        if (isInMultiplayer()) {
          leaveMultiplayerSession(true);
        } else {
          attractS = skater.state.s;
          mode = 'home';
          hud.setMode('home');
        }
      },
      onResetMultiplayerRace: async () => {
        if (mpRole !== 'host') return;
        if (hostAudioSources.getActiveKind() === 'none') return;
        mpSettingsOpen = false;
        hud.setMultiplayerSettingsOpen(false, true);
        await hostAudioSources.setPaused(false);
        const seed = (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0;
        const startHostTime = rtcHost.startCountdown(seed, 16, 3000);
        enterCountdown(startHostTime, seed);
      },
      onSpeedUnitChange: (unit) => {
        speedUnit = unit;
      },
      onOnScreenControlsChange: (enabled) => {
        onScreenControlsEnabled = mobileBrowser ? true : enabled;
      },
      onRequestLandscape: () => {
        void lockMobileLandscape(true);
      },
      onSfxMuteChange: (muted) => {
        sfxMuted = muted;
        if (!muted) {
          void ensureFoleyReady();
        }
        foleySynth.setVolume(muted ? 0 : foleyVolume);
      },
    }
  );

  const lobbyOverlay = new LobbyOverlay(container, selectedAnimal, {
    onCreateRoom: (name) => {
      const outboundTrack = hostAudioSources.getOutboundTrack();
      if (hostAudioSources.getActiveKind() === 'none' || !outboundTrack) {
        lobbyOverlay.showError(
          'Please pick an audio source before creating a private room.'
        );
        return;
      }
      soloAudioInput.stopCurrentSource();
      mpRole = 'host';
      rtcHost.createRoom(name, selectedAnimal, {
        track: outboundTrack,
        label: hostAudioSources.getActiveLabel(),
      });
    },
    onJoinRoom: (roomId, name) => {
      soloAudioInput.stopCurrentSource();
      hostAudioSources.stopCurrentSource(false);
      mpRole = 'guest';
      rtcGuest.joinRoom(roomId, name, selectedAnimal);
    },
    onLeaveRoom: () => {
      leaveMultiplayerSession(false);
    },
    onBackToHome: () => {
      if (isInMultiplayer()) {
        leaveMultiplayerSession(true);
      } else {
        hostAudioSources.stopCurrentSource(false);
        updateUrlRoomParam(null);
        lobbyOverlay.showEntryView();
        lobbyOverlay.setVisible(false);
        mode = 'home';
        hud.setMode('home');
      }
    },
    onSelectBuiltInTrack: async (trackId) => {
      try {
        await hostAudioSources.startBuiltInTrack(trackId);
        lobbyOverlay.setPreselectedHostAudio(
          true,
          hostAudioSources.getActiveLabel(),
          `builtin:${trackId}`
        );
      } catch (err) {
        if (hostAudioSources.getActiveKind() === 'none') {
          lobbyOverlay.setPreselectedHostAudio(false, 'No Audio Selected', '');
        }
        lobbyOverlay.showError(
          err instanceof Error ? err.message : 'Unable to start built-in track.'
        );
      }
    },
    onSelectLocalFile: async (file) => {
      try {
        await hostAudioSources.startFile(file);
        lobbyOverlay.setPreselectedHostAudio(true, file.name, 'file');
      } catch (err) {
        if (hostAudioSources.getActiveKind() === 'none') {
          lobbyOverlay.setPreselectedHostAudio(false, 'No Audio Selected', '');
        }
        lobbyOverlay.showError(
          err instanceof Error ? err.message : 'Unable to load audio file.'
        );
      }
    },
    onShareDisplayAudio: async () => {
      try {
        await hostAudioSources.startDisplayAudio();
        lobbyOverlay.setPreselectedHostAudio(
          true,
          hostAudioSources.getActiveLabel(),
          'display'
        );
      } catch (err) {
        if (hostAudioSources.getActiveKind() === 'none') {
          lobbyOverlay.setPreselectedHostAudio(false, 'No Audio Selected', '');
        }
        const msg =
          err instanceof Error && err.message === 'NO_AUDIO_TRACK_SHARED'
            ? 'No audio track was shared. Re-open the picker and check "Share tab audio" or "Share system audio".'
            : err instanceof Error && err.message === 'DISPLAY_AUDIO_UNSUPPORTED'
              ? 'Tab / System audio capture requires a desktop browser. On mobile, use built-in tracks or a local audio file.'
              : 'Tab / System audio sharing was cancelled or blocked.';
        lobbyOverlay.showError(msg);
      }
    },
    onUnlockGuestAudio: async () => {
      const ok = await rtcGuest.unlockAudio();
      if (!ok) {
        lobbyOverlay.showError(
          'Browser blocked audio playback. Click "Click to Enable Audio" again.'
        );
      }
    },
    onToggleReady: (ready) => {
      if (mpRole === 'guest') {
        rtcGuest.setReady(ready);
      }
    },
    onJoinInProgressRace: () => {
      if (mpRole === 'guest') {
        rtcGuest.requestJoinInProgress();
      }
    },
    onSetMaxPlayers: (maxPlayers) => {
      if (mpRole === 'host') {
        rtcHost.setMaxPlayers(maxPlayers);
      }
    },
    onKickPlayer: (peerId) => {
      if (mpRole === 'host') {
        rtcHost.kickPeer(peerId);
      }
    },
    onStartRun: () => {
      if (mpRole !== 'host') return;
      if (hostAudioSources.getActiveKind() === 'none') {
        lobbyOverlay.showError('Select an audio source before starting.');
        return;
      }
      if (!rtcHost.areAllPlayersReady()) {
        lobbyOverlay.showError(
          'All skaters must be Ready before starting (or kick unready skaters).'
        );
        return;
      }
      const seed = (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0;
      const startHostTime = rtcHost.startCountdown(seed, 16, 3000);
      enterCountdown(startHostTime, seed);
    },
    onResumeRun: async () => {
      if (mpRole !== 'host') return;
      if (hostAudioSources.getActiveKind() === 'none') {
        lobbyOverlay.showError('Select an audio source before resuming.');
        return;
      }
      await hostAudioSources.setPaused(false);
      rtcHost.resumeGame();
      lobbyOverlay.setPauseModal(false, false, '');
      mode = 'playing';
      hud.setMode('playing');
    },
    onResetRace: async () => {
      if (mpRole !== 'host') return;
      if (hostAudioSources.getActiveKind() === 'none') {
        lobbyOverlay.showError('Select an audio source before resetting the race.');
        return;
      }
      await hostAudioSources.setPaused(false);
      const seed = (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0;
      const startHostTime = rtcHost.startCountdown(seed, 16, 3000);
      enterCountdown(startHostTime, seed);
    },
      onSelectAnimal: (animal) => {
        if (mpRole === 'host') {
          rtcHost.setHostAnimal(animal);
        } else if (mpRole === 'guest') {
          rtcGuest.setAnimal(animal);
        }
      },
    },
    mobileBrowser
  );

  // Invite link support: /?room=<12-char-token>
  const initialRoomParam = normalizeRoomId(
    new URLSearchParams(window.location.search).get('room') ?? ''
  );
  if (initialRoomParam.length === ROOM_ID_LENGTH) {
    mode = 'lobby';
    hud.setMode('lobby');
    lobbyOverlay.showInvitePrompt(initialRoomParam);
    lobbyOverlay.setVisible(true);
    prewarmSignalingServer();
  }

  soloAudioInput.setOnSourceEnded((reason) => {
    if (selectedAudio === 'live') {
      selectedAudio = 'none';
      hud.setSelectedAudio('none');
    }
    if (isInMultiplayer()) return;
    attractS = skater.state.s;
    mode = 'solo';
    hud.setSoloStep('audio', false);
    hud.setMode('solo');
    hud.showWarning(reason);
  });

  // Keyboard Listeners
  window.addEventListener('keydown', (e) => {
    if (isTypingInField()) return;

    if (
      e.code === 'KeyF' &&
      !e.repeat &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault();
      void toggleFullscreen();
      return;
    }

    if (e.code === 'Escape') {
      if (hud.isMenuSettingsOpen()) {
        hud.closeMenuSettings();
        return;
      }
      if (mpRole === 'host' && mode === 'playing') {
        rtcHost.pauseGame('host-paused');
        void hostAudioSources.setPaused(true);
        mode = 'paused';
        hud.setMode('paused');
        lobbyOverlay.setPauseModal(
          true,
          true,
          'Run paused. You can swap audio sources mid-run without disconnecting Guests, or resume.',
          hostAudioSources.getActiveKind() !== 'none'
        );
        return;
      }
      if (mpRole === 'host' && mode === 'paused') {
        if (hostAudioSources.getActiveKind() !== 'none') {
          void hostAudioSources.setPaused(false);
          rtcHost.resumeGame();
          lobbyOverlay.setPauseModal(false, false, '');
          mode = 'playing';
          hud.setMode('playing');
        }
        return;
      }
      if (mpRole === 'guest' && mode === 'playing') {
        mpSettingsOpen = !mpSettingsOpen;
        hud.setMultiplayerSettingsOpen(mpSettingsOpen, false);
        return;
      }
      if (mode === 'playing') {
        mode = 'paused';
        void soloAudioInput.setPaused(true);
        hud.setMode('paused');
      } else if (mode === 'paused' && mpRole === 'none') {
        mode = 'playing';
        void soloAudioInput.setPaused(false);
        hud.setMode('playing');
      }
      return;
    }

    if (
      mode === 'playing' &&
      (e.code === 'Space' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowUp')
    ) {
      e.preventDefault();
    }

    if (
      (e.code === 'ShiftLeft' ||
        e.code === 'ShiftRight' ||
        e.code === 'KeyW' ||
        e.code === 'ArrowUp') &&
      !e.repeat
    ) {
      stridePushQueued = true;
    }

    keys.add(e.code);
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
  });

  window.addEventListener('blur', () => {
    keys.clear();
    hud.clearOnScreenInput();
  });

  // Drag-and-drop local audio file (works in Solo OR as Host in Lobby!)
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (mpRole === 'guest') return;
    dragDepth++;
    hud.setDropHighlight(true);
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hud.setDropHighlight(false);
  });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    hud.setDropHighlight(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;

    if (mpRole === 'host' || (mode === 'lobby' && mpRole === 'none')) {
      try {
        await hostAudioSources.startFile(file);
        lobbyOverlay.setPreselectedHostAudio(true, file.name, 'file');
      } catch (err) {
        lobbyOverlay.showError(
          err instanceof Error ? err.message : 'Unable to load dropped audio file.'
        );
      }
      return;
    }
    if (mpRole === 'guest') return;

    hud.clearWarning();
    selectedFile = file;
    selectedAudio = 'file';
    hud.setSelectedAudio('file', file.name);
    if (mode === 'home') {
      mode = 'solo';
      hud.setSoloStep('audio', false);
      hud.setMode('solo');
    } else if (mode === 'solo') {
      hud.setSoloStep('audio', true);
    } else {
      try {
        await soloAudioInput.startFile(file);
        await beginRun(0, 0);
      } catch (err) {
        hud.showWarning(
          err instanceof Error ? err.message : 'Unable to load dropped audio file.'
        );
      }
    }
  });

  // Resize handler
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    composer.setSize(window.innerWidth, window.innerHeight);
  });

  const readSteer = (onScreenSteer: number): number => {
    let s = 0;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) s -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) s += 1;
    if (s === 0 && onScreenControlsEnabled && onScreenSteer !== 0) {
      s = onScreenSteer;
    }

    if (s === 0 && navigator.getGamepads) {
      const pads = navigator.getGamepads();
      for (const pad of pads) {
        if (pad && Math.abs(pad.axes[0] ?? 0) > 0.14) {
          s = THREE.MathUtils.clamp(pad.axes[0], -1, 1);
          break;
        }
      }
    }
    return s;
  };

  let lastTime = performance.now();
  let attractS = 0;
  let prevAttractEdgeSign = 0;
  const SHOWCASE_TWIZZLE_INTERVAL_SEC = 15.0;
  let showcaseTwizzleCountdown = SHOWCASE_TWIZZLE_INTERVAL_SEC;
  let wasInAnimalSelect = false;
  let showcaseTwizzleBiteQueued = false;

  const triggerAnimalSelectTwizzle = () => {
    avatar.triggerShowcaseTwizzle();
    showcaseTwizzleCountdown = SHOWCASE_TWIZZLE_INTERVAL_SEC;
    showcaseTwizzleBiteQueued = true;
  };

  // Optional visual preview query (?previewCombo=red|orange|yellow|green|blue|purple|pink|rainbow)
  const previewComboParam = new URLSearchParams(window.location.search)
    .get('previewCombo')
    ?.toLowerCase();
  const resolvePreviewBoost = (): MoonBoostVisual | undefined => {
    if (!previewComboParam) return undefined;
    if (previewComboParam === 'rainbow') {
      return {
        mode: 2,
        bandIndex: -1,
        colorHex: 0xffffff,
        strength: 1.0,
        instant: true,
      };
    }
    const bandMap: Record<string, number> = {
      red: 0,
      orange: 1,
      yellow: 2,
      green: 3,
      blue: 4,
      purple: 5,
      pink: 6,
    };
    const idx = bandMap[previewComboParam];
    if (idx !== undefined) {
      return {
        mode: 1,
        bandIndex: idx,
        colorHex: RAINBOW_BANDS[idx].hex,
        strength: 1.0,
        instant: true,
      };
    }
    return undefined;
  };
  const previewBoost = resolvePreviewBoost();

  const tick = (now: number) => {
    requestAnimationFrame(tick);
    const rawDt = (now - lastTime) * 0.001;
    lastTime = now;
    const dt = Math.max(0.001, Math.min(0.05, rawDt));

    // Home, Solo Setup & Lobby attract camera glide
    if (mode === 'home' || mode === 'solo' || mode === 'lobby') {
      if (mode === 'lobby') {
        if (mpRole === 'host') {
          const features = audioAnalyzer.update(dt, sensitivity);
          const hostBands = hostAudioSources.sampleBands(now);
          const level = Math.min(
            1,
            Math.max(
              features.currentRMS / 0.14,
              (hostBands.bass + hostBands.mids + hostBands.treble) / 3
            )
          );
          const hasSignal = hostBands.hasSignal || features.currentRMS > 0.012;
          const flags =
            (hasSignal ? 1 : 0) |
            (features.bassOnset || hostBands.bassPulse ? 2 : 0) |
            (features.isChorusSurge ? 4 : 0);
          rtcHost.broadcastAudioMeter(level, features.bandLevels, flags);
          lobbyOverlay.updateAudioLevel(level, hasSignal);
        } else if (mpRole === 'guest') {
          const guestBands = rtcGuest.sampleBands(now);
          const localLevel =
            (guestBands.bass + guestBands.mids + guestBands.treble) / 3;
          const hostMeter = rtcGuest.getHostAudioMeter();
          const level = Math.max(localLevel, hostMeter?.level ?? 0);
          const hasSignal =
            guestBands.hasSignal || Boolean(hostMeter && (hostMeter.flags & 1) !== 0);
          lobbyOverlay.updateAudioLevel(level, hasSignal);
        }
      }

      const inAnimalSelectScreen =
        mode === 'solo' || (mode === 'lobby' && isInMultiplayer());
      if (inAnimalSelectScreen) {
        if (!wasInAnimalSelect) {
          if (!avatar.isShowcaseTwizzling()) {
            triggerAnimalSelectTwizzle();
          }
        } else if (!avatar.isShowcaseTwizzling()) {
          showcaseTwizzleCountdown -= dt;
          if (showcaseTwizzleCountdown <= 0) {
            triggerAnimalSelectTwizzle();
          }
        }
      } else {
        if (wasInAnimalSelect) {
          avatar.cancelShowcaseTwizzle();
        }
        showcaseTwizzleCountdown = SHOWCASE_TWIZZLE_INTERVAL_SEC;
      }
      wasInAnimalSelect = inAnimalSelectScreen;

      const didTwizzleBite = showcaseTwizzleBiteQueued;
      showcaseTwizzleBiteQueued = false;

      attractS += 10.5 * dt;
      const sample = spline.sample(attractS, 0);
      const attractCurveSlope = Math.cos(attractS * 0.025);
      const attractEdgeSign = attractCurveSlope >= 0 ? 1 : -1;
      const attractDidSwitchEdge =
        prevAttractEdgeSign !== 0 && attractEdgeSign !== prevAttractEdgeSign;
      prevAttractEdgeSign = attractEdgeSign;

      skater.state.s = attractS;
      skater.state.d = Math.sin(attractS * 0.025) * 3.5;
      skater.state.worldHeading = sample.heading;
      skater.state.speed = 14;
      skater.state.tucking = false;
      skater.state.tuckBlend = 0;
      skater.state.bladeHalfSpan = skater.getStanceHalfWidth();
      skater.state.trickKind = 'none';
      skater.state.isDrafting = false;
      skater.state.catchUpActive = false;
      skater.state.leanAngleRad = attractCurveSlope * 0.15;
      skater.state.glidePhase += 2.2 * dt;

      avatar.update(dt, skater.state, sample);
      wakeMesh.update(
        dt,
        skater.state.s,
        skater.state.d,
        0.18,
        undefined,
        skater.state.bladeHalfSpan,
        avatar.getBladeWorldPositions()
      );
      cameraRig.update(dt, skater.state, 0, 0);
      riverTrack.update(
        dt,
        skater.state.s,
        0,
        cameraRig.getPosition(),
        undefined,
        previewBoost
      );
      const playSilentNightSkating =
        mode === 'home' ||
        (mode === 'solo' && soloAudioInput.getActiveSource() === 'none') ||
        (mode === 'lobby' &&
          mpRole === 'none' &&
          hostAudioSources.getActiveKind() === 'none' &&
          soloAudioInput.getActiveSource() === 'none');
      foleySynth.update({
        speed: 14,
        isBoosted: false,
        inSnowBank: false,
        carveIntensity: Math.abs(attractCurveSlope) * 0.42,
        didCarveBite:
          playSilentNightSkating && (attractDidSwitchEdge || didTwizzleBite),
        didOrbCollect: false,
        didTriggerTrick: false,
        didTriggerUltimate: false,
        paused: !playSilentNightSkating,
        ambientNight: true,
        ambientGlidePhase: skater.state.glidePhase,
      });
      composer.render();
      return;
    }

    // Synchronized 3-2-1 Multiplayer Countdown
    if (mode === 'countdown') {
      const remainingSec = (countdownStartHostMs - getNowHostMs()) * 0.001;
      lobbyOverlay.setCountdownVisible(true, remainingSec);

      const sample = spline.sample(0, 0);
      skater.state.s = 0;
      skater.state.d = getMultiplayerStartLaneD();
      skater.state.worldHeading = sample.heading;
      skater.state.speed = 0;
      skater.state.glidePhase += 1.4 * dt;

      avatar.update(dt, skater.state, sample);
      cameraRig.update(dt, skater.state, 0, 0);
      riverTrack.update(dt, 0, 0, cameraRig.getPosition());

      if (remainingSec <= 0) {
        skateBannerTimer = 0.65;
        void beginRun(0, currentRiverSeed);
      }

      composer.render();
      return;
    }

    if (mode === 'paused') {
      if (isInMultiplayer()) {
        remoteSkaters.updateFromInterpolator(
          dt,
          getNowHostMs(),
          skaterInterpolator,
          slotToPeerId
        );
      }
      const curSample = spline.sample(skater.state.s, chorusFactor);
      avatar.update(0.0001, skater.state, curSample);
      foleySynth.update({
        speed: skater.state.speed,
        isBoosted: skater.state.activeCombo !== 'none',
        inSnowBank: skater.state.inSnowBank,
        carveIntensity: 0,
        didCarveBite: false,
        didOrbCollect: false,
        didTriggerTrick: false,
        didTriggerUltimate: false,
        paused: true,
      });
      composer.render();
      return;
    }

    // =========================================================================
    // PLAYING STATE
    // =========================================================================
    if (skateBannerTimer > 0) {
      skateBannerTimer = Math.max(0, skateBannerTimer - dt);
      if (skateBannerTimer <= 0) {
        lobbyOverlay.setCountdownVisible(false);
      }
    }

    const nowHostMs = getNowHostMs();

    // Local audio reactivity (locked directly to what each player hears locally)
    const localBands =
      mpRole === 'host'
        ? hostAudioSources.sampleBands(now)
        : mpRole === 'guest'
          ? rtcGuest.sampleBands(now)
          : null;

    const features = audioAnalyzer.update(dt, sensitivity);
    const hostMeter = mpRole === 'guest' ? rtcGuest.getHostAudioMeter() : null;

    // Broadcast Host audio meter (level + 7 bands) to Guests at 20 Hz
    if (mpRole === 'host') {
      const level = Math.min(
        1,
        Math.max(
          features.currentRMS / 0.14,
          localBands
            ? (localBands.bass + localBands.mids + localBands.treble) / 3
            : 0
        )
      );
      const hasSignal =
        Boolean(localBands?.hasSignal) || features.currentRMS > 0.012;
      const flags =
        (hasSignal ? 1 : 0) |
        (features.bassOnset || localBands?.bassPulse ? 2 : 0) |
        (features.isChorusSurge ? 4 : 0);
      rtcHost.broadcastAudioMeter(level, features.bandLevels, flags);
    }

    // On Guests, combine local received WebRTC audio levels with Host's live meter
    // so the 7-band audio level HUD & tree lights always reflect what's playing on the Host
    const displayBandLevels =
      mpRole === 'guest' && hostMeter
        ? features.bandLevels.map((v, i) => Math.max(v, hostMeter.bands[i] ?? 0))
        : features.bandLevels;

    const hostChorus = Boolean(hostMeter && (hostMeter.flags & 4) !== 0);
    const targetChorus = features.isChorusSurge || hostChorus ? 1 : 0;
    chorusFactor += (targetChorus - chorusFactor) * (1 - Math.exp(-dt * 2.5));

    const hostBassOnset = Boolean(hostMeter && (hostMeter.flags & 2) !== 0);
    if (features.bassOnset || localBands?.bassPulse || hostBassOnset) {
      const shakePower = localBands
        ? Math.min(1, 0.4 + Math.max(localBands.bass, hostMeter?.level ?? 0) * 0.75)
        : Math.min(1, 0.4 + features.bassLevel * 0.8);
      riverTrack.triggerBassShake(shakePower, skater.state.s);
    }

    // Host-authoritative procedural road lookahead generation (every 100 ms, +1200 ms lookahead)
    if (mpRole === 'host' && localBands) {
      const newSeg = roadGenerator.maybeGenerate(nowHostMs, localBands);
      if (newSeg) {
        roadBuffer.push(newSeg);
        rtcHost.broadcastRoadSegment(newSeg);
      }
    }

    if (isInMultiplayer()) {
      roadBuffer.pruneExpired(nowHostMs, 2000);
    }

    // Remote skaters via 100 ms SkaterInterpolator + wake drafting
    let isDrafting = false;
    if (isInMultiplayer()) {
      remoteSkaters.updateFromInterpolator(
        dt,
        nowHostMs,
        skaterInterpolator,
        slotToPeerId
      );
      const draft = remoteSkaters.checkDrafting(skater.state.s, skater.state.d);
      isDrafting = draft.isDrafting;
    }

    const safeBandIndex =
      skater.state.activeCombo !== 'none' &&
      skater.state.collectedOrbs.length === 7
        ? skater.state.collectedOrbs[skater.state.comboProgressIndex] ?? -1
        : -1;

    const generateOrbsLocally = mpRole !== 'guest';
    const hostPackLead =
      mpRole === 'host'
        ? rtcHost.getPackLeadState(skater.state.s, skater.state.speed)
        : null;
    const remoteLeaderForSelf =
      mpRole === 'host'
        ? hostPackLead?.isRemote
          ? { s: hostPackLead.s, speed: hostPackLead.speed }
          : null
        : mpRole === 'guest'
          ? remoteSkaters.getPackLeadState()
          : null;

    // If any player accidentally falls >1000 m behind the leader, teleport them to leader - 400 m
    if (isInMultiplayer() && remoteLeaderForSelf) {
      const teleport = computeStragglerTeleport(
        skater.state.s,
        remoteLeaderForSelf
      );
      if (teleport.shouldTeleport) {
        spline.advanceWindow(teleport.targetS);
        const tpSample = spline.sample(teleport.targetS, chorusFactor);
        skater.state.s = teleport.targetS;
        skater.state.d = 0;
        skater.state.lateralVel = 0;
        skater.state.worldHeading = tpSample.heading;
        autoCatchUpActive = false;
        wakeMesh.reset(teleport.targetS, 0, skater.state.bladeHalfSpan);
        cameraRig.reset();
      }
    }

    const activeLeaderS = Math.max(
      skater.state.s,
      remoteLeaderForSelf?.s ?? skater.state.s
    );
    const pathPruneBeforeS = activeLeaderS - PATH_RETENTION_DISTANCE_M;
    if (isInMultiplayer()) {
      roadBuffer.pruneBeforeZ(pathPruneBeforeS);
    }

    const spawnAnchorS = hostPackLead ? hostPackLead.s : skater.state.s;
    const spawnAnchorSpeed = hostPackLead ? hostPackLead.speed : skater.state.speed;
    const spawnLeadExtraDist = hostPackLead?.isRemote
      ? hostPackLead.speed * 0.25
      : 0;

    const multiplayerComboTargets =
      mpRole === 'host'
        ? rtcHost.getMultiplayerComboTargets({
            s: skater.state.s,
            d: skater.state.d,
            speed: skater.state.speed,
            lateralVel: skater.state.lateralVel,
            activeCombo: skater.state.activeCombo,
            safeBandIndex,
          })
        : undefined;

    iceGen.update(
      dt,
      skater.state.s,
      skater.state.speed,
      features,
      lookaheadSec,
      chorusFactor,
      isInMultiplayer()
        ? undefined
        : {
            activeCombo: skater.state.activeCombo,
            safeBandIndex,
            skaterD: skater.state.d,
            skaterLateralVel: skater.state.lateralVel,
          },
      (targetS, side, cf) => riverTrack.getFrontTreeAnchor(targetS, side, cf),
      {
        generateOrbs: generateOrbsLocally,
        spawnAnchorS,
        spawnAnchorSpeed,
        spawnLeadExtraDist,
        multiplayerComboTargets,
        pruneBeforeS: pathPruneBeforeS,
        onSpawnOrbs:
          mpRole === 'host'
            ? (batch) => rtcHost.broadcastOrbSpawnBatch(batch)
            : undefined,
        onSpawnRibbon:
          mpRole === 'host'
            ? (ribbon) => rtcHost.broadcastHoldRibbonSpawn(ribbon)
            : undefined,
        onExtendRibbon:
          mpRole === 'host'
            ? (update) => rtcHost.broadcastHoldRibbonExtend(update)
            : undefined,
      }
    );

    const prevS = skater.state.s;
    const prevD = skater.state.d;
    const prevBladeHalfSpan = skater.state.bladeHalfSpan;
    const curSample = spline.sample(prevS, chorusFactor);
    const controlsBlocked = isInMultiplayer() && mpSettingsOpen;
    const onScreenInput = controlsBlocked
      ? { steer: 0, glide: false, lookBack: false }
      : hud.getOnScreenInput();
    const steer = controlsBlocked ? 0 : readSteer(onScreenInput.steer);
    const tuck =
      !controlsBlocked &&
      (keys.has('KeyS') || keys.has('ArrowDown') || onScreenInput.glide);
    const lookBack =
      !controlsBlocked && (keys.has('Space') || onScreenInput.lookBack);

    // Automatic >500 m straggler catch-up boost
    let catchUpTargetSpeed = 0;
    if (isInMultiplayer()) {
      const autoCatchUp = computeAutoCatchUpBoost(
        prevS,
        remoteLeaderForSelf,
        autoCatchUpActive
      );
      autoCatchUpActive = autoCatchUp.active;
      catchUpTargetSpeed = autoCatchUp.targetSpeed;
    } else {
      autoCatchUpActive = false;
    }

    const activeRibbonRide = iceGen.getActiveRibbonRideState();

    const skaterState = skater.update(
      dt,
      {
        steer,
        tuck,
        stridePushPressed: controlsBlocked ? false : stridePushQueued,
      },
      curSample.heading,
      curSample.curvature,
      curSample.halfWidth,
      [],
      isInMultiplayer()
        ? {
            isDrafting,
            catchUpTargetSpeed,
            selfId: mpRoomView?.selfPeerId,
            colliders: remoteSkaters.getColliders(),
          }
        : undefined,
      activeRibbonRide
    );
    stridePushQueued = false;

    // Evaluate strict-hold tracking on active hold ribbon before orb collection
    const updatedRibbonRide = iceGen.updateRibbonRide(
      dt,
      skaterState.s,
      skaterState.d,
      skaterState.bladeHalfSpan,
      chorusFactor
    );
    skaterState.onActiveRibbon = updatedRibbonRide.active;
    skaterState.activeRibbonBand = updatedRibbonRide.bandIndex;

    // Build compact binary StateFlags and publish 20 Hz P2P kinematics over `"state"` DataChannel
    if (isInMultiplayer()) {
      const liveSafeBandIndex =
        skaterState.activeCombo !== 'none' && skaterState.collectedOrbs.length === 7
          ? skaterState.collectedOrbs[skaterState.comboProgressIndex] ?? -1
          : -1;
      let flags = encodeComboFlags(skaterState.activeCombo, liveSafeBandIndex);
      if (
        skaterState.activeCombo !== 'none' ||
        skaterState.onActiveRibbon ||
        autoCatchUpActive
      ) {
        flags |= StateFlags.ON_BOOST;
      }
      if (steer < -0.15) flags |= StateFlags.CARVING_LEFT;
      if (steer > 0.15) flags |= StateFlags.CARVING_RIGHT;
      if (skaterState.trickKind !== 'none') flags |= StateFlags.JUMPING;

      if (mpRole === 'host') {
        rtcHost.updateHostState({
          flags,
          combo: skaterState.comboLevel,
          x: skaterState.d,
          z: skaterState.s,
          vx: skaterState.lateralVel,
          speed: skaterState.speed,
          score: localScore,
        });
      } else if (mpRole === 'guest') {
        rtcGuest.sendClientState({
          flags,
          x: skaterState.d,
          z: skaterState.s,
          vx: skaterState.lateralVel,
          speed: skaterState.speed,
        });
      }
    }

    // Exact swept trail-footprint vs. orb-circle hitbox check
    const collected = iceGen.collectOrbsAt(
      skaterState.s,
      skaterState.d,
      prevS,
      prevD,
      skaterState.bladeHalfSpan,
      prevBladeHalfSpan
    );
    for (const c of collected) {
      skater.collectOrb(c.bandIndex);
      localScore += 100;
      if (c.activatedRibbonId !== undefined) {
        skaterState.onActiveRibbon = true;
        skaterState.activeRibbonBand = c.bandIndex;
      }
      if (mpRole === 'host') {
        rtcHost.broadcastOrbCollected(c.id, 'host');
      } else if (mpRole === 'guest') {
        rtcGuest.sendOrbCollect(c.id);
      }
    }

    if (
      skaterState.didTriggerTrick ||
      skaterState.didTriggerUltimate ||
      skaterState.didStackBoost
    ) {
      cameraRig.triggerPulseKick();
    }

    const levelIntensity =
      skaterState.comboLevel > 1
        ? (skaterState.comboLevel - 1) / (MAX_COMBO_LEVEL - 1)
        : 0;
    const microStackIntensity =
      skaterState.comboStackTimer > 0
        ? Math.min(1, skaterState.comboStackCount / MAX_COMBO_STACK)
        : 0;
    const stackIntensity = Math.min(
      1,
      Math.max(
        microStackIntensity,
        levelIntensity * 0.85,
        autoCatchUpActive ? 0.85 : 0
      )
    );

    const hasBoostGlow = autoCatchUpActive;
    let moonBoost: MoonBoostVisual = {
      mode: autoCatchUpActive ? 1 : 0,
      bandIndex: -1,
      colorHex: autoCatchUpActive ? 0x38bdf8 : 0xd8ebff,
      strength: autoCatchUpActive
        ? 0.55
        : localBands
          ? localBands.bass * 0.35
          : 0,
    };
    let trailBoost: TrailBoostVisual = {
      mode: hasBoostGlow ? 'single' : 'none',
      colorHex: hasBoostGlow ? 0x38bdf8 : 0xe8f3ff,
      stackIntensity,
    };

    if (skaterState.activeCombo === 'ultimate') {
      moonBoost = {
        mode: 2,
        bandIndex: -1,
        colorHex: 0xffffff,
        strength: 0.75 + stackIntensity * 0.5,
      };
      trailBoost = {
        mode: 'rainbow',
        colorHex: 0xffffff,
        stackIntensity,
      };
    } else if (skaterState.activeCombo === 'same_color') {
      const hex = RAINBOW_BANDS[skaterState.activeComboBand]?.hex ?? 0x18a8ff;
      moonBoost = {
        mode: 1,
        bandIndex: skaterState.activeComboBand,
        colorHex: hex,
        strength: 0.65 + stackIntensity * 0.5,
      };
      trailBoost = {
        mode: 'single',
        colorHex: hex,
        stackIntensity,
      };
    } else if (skaterState.onActiveRibbon && skaterState.activeRibbonBand >= 0) {
      const hex = RAINBOW_BANDS[skaterState.activeRibbonBand]?.hex ?? 0x18a8ff;
      trailBoost = {
        mode: 'single',
        colorHex: hex,
        stackIntensity: Math.max(stackIntensity, 0.72),
      };
    }

    const updatedSample = spline.sample(skaterState.s, chorusFactor);
    avatar.update(dt, skaterState, updatedSample);
    wakeMesh.update(
      dt,
      skaterState.s,
      skaterState.d,
      skaterState.carveIntensity,
      trailBoost,
      skaterState.bladeHalfSpan,
      avatar.getBladeWorldPositions()
    );
    cameraRig.update(dt, skaterState, steer, chorusFactor, lookBack);
    riverTrack.update(
      dt,
      skaterState.s,
      chorusFactor,
      cameraRig.getPosition(),
      displayBandLevels,
      moonBoost,
      sensitivity
    );

    foleySynth.update({
      speed: skaterState.speed,
      isBoosted: skaterState.activeCombo !== 'none' || skaterState.onActiveRibbon,
      inSnowBank: skaterState.inSnowBank,
      carveIntensity: skaterState.carveIntensity,
      didCarveBite: skaterState.didCarveBite,
      didOrbCollect: skaterState.didOrbCollect,
      didTriggerTrick: skaterState.didTriggerTrick,
      didTriggerUltimate: skaterState.didTriggerUltimate,
      paused: false,
    });

    hud.update(
      skaterState,
      displayBandLevels,
      features.triggeredBands,
      features.bandSustained,
      dt
    );
    const leaderboard = mpRoomView
      ? computeLeaderboardRankings(
          mpRoomView.players.map((p) => ({
            id: p.peerId,
            name: p.name,
            color: p.color,
          })),
          mpRoomView.selfPeerId,
          {
            s: skaterState.s,
            activeCombo: skaterState.activeCombo,
            activeComboBand: skaterState.activeComboBand,
          },
          remoteSkaters.getSkaterRaceStates()
        )
      : undefined;
    lobbyOverlay.updateInGameHud(
      isInMultiplayer(),
      skaterState.isDrafting,
      leaderboard,
      mobileBrowser
    );
    composer.render();
  };

  requestAnimationFrame(tick);
}

bootstrap();
