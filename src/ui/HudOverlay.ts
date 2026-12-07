import { BUILT_IN_TRACKS } from '../audio/audioSourceManager';
import { RAINBOW_BANDS } from '../audio/BandPalette';
import { ANIMAL_OPTIONS, AnimalKind } from '../game/SkaterAvatar';
import { MAX_COMBO_LEVEL, SkaterState } from '../game/SkaterController';
import { validateStreamUrl } from '../net/protocol';
import {
  createAnimalPortraitElement,
  createModeThumbElement,
} from './AnimalAvatars';
import { SlateDropdown } from './SlateDropdown';

function isLocalHostEnv(): boolean {
  const isDev =
    typeof import.meta !== 'undefined' && Boolean(import.meta.env?.DEV);
  if (isDev) return true;
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

function resolveKofiUrl(): string | null {
  const raw =
    typeof import.meta !== 'undefined'
      ? (import.meta.env?.VITE_KOFI_URL as string | undefined)
      : undefined;
  const checked = validateStreamUrl(raw, true);
  if (checked.valid && checked.url) return checked.url;
  return isLocalHostEnv() ? 'https://ko-fi.com' : null;
}

function createKofiButton(kofiUrl: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = 'kofi-link-btn';
  link.href = kofiUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Support on Ko-fi ☕';
  return link;
}

function createMaterialIcon(name: string, extraClass = ''): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `material-symbols-outlined${extraClass ? ` ${extraClass}` : ''}`;
  span.setAttribute('aria-hidden', 'true');
  span.textContent = name;
  return span;
}

function createKeycapFooter(toggleable = false): HTMLElement {
  const footer = document.createElement('footer');
  footer.className = toggleable
    ? 'stage-footer controls-toggleable'
    : 'stage-footer';
  footer.innerHTML = `
    <div class="keycap-bar">
      <div class="keycap-list">
        <div class="keycap-item">
          <kbd class="kbd">A / D</kbd>
          <span class="keycap-label">Steer</span>
        </div>
        <div class="keycap-item">
          <kbd class="kbd">S</kbd>
          <span class="keycap-label">Glide</span>
        </div>
        <div class="keycap-item">
          <kbd class="kbd">Space</kbd>
          <span class="keycap-label">Look Back</span>
        </div>
        <div class="keycap-item">
          <kbd class="kbd">F</kbd>
          <span class="keycap-label">Fullscreen</span>
        </div>
      </div>
      <span class="mono-tag muted">ESC · MENU</span>
    </div>
  `;
  return footer;
}

export const SPECTRUM_TILT_WEIGHTS: readonly number[] = [
  1.0,
  1.08,
  1.22,
  1.42,
  1.72,
  2.1,
  2.55,
] as const;
export const SPECTRUM_SOFT_KNEE = 0.62;
export const SPECTRUM_PEAK_FLOOR = 0.42;

/**
 * Smooth soft-knee headroom compressor for the 7-band rainbow spectrum indicator.
 * Linear up to `knee`, then smoothly compresses into the remaining headroom so steady
 * loud bass sits naturally around ~75–85% instead of flatlining at 100%.
 */
export function applySoftKneeHeadroom(
  normalized: number,
  knee = SPECTRUM_SOFT_KNEE
): number {
  if (normalized <= 0) return 0;
  if (normalized <= knee) return normalized;
  const headroom = Math.max(0.05, 1 - knee);
  const excess = normalized - knee;
  return knee + headroom * Math.tanh(excess / (headroom * 1.45));
}

export type SelectedAudioChoice = 'none' | 'builtin' | 'live' | 'file';
export type SpeedUnit = 'mph' | 'kmh';
export type HudMode = 'home' | 'solo' | 'lobby' | 'countdown' | 'playing' | 'paused';
export type SoloSetupStep = 'skater' | 'audio';
type SettingsContext = 'menu' | 'solo_pause' | 'mp_host_settings' | 'mp_guest_settings';

export interface OnScreenControlState {
  steer: number;
  glide: boolean;
  lookBack: boolean;
}

export interface HudCallbacks {
  onOpenSolo: () => void;
  onOpenMultiplayer: () => void;
  onBackToHome: () => void;
  onSelectBuiltIn: (trackId: string) => void;
  onSelectLive: () => void;
  onSelectFile: (file: File) => void;
  onPlay: () => void;
  onSelectAnimal: (animal: AnimalKind) => void;
  onTogglePause: () => void;
  onToggleFullscreen: () => void;
  onReturnToHome: () => void;
  onResetMultiplayerRace?: () => void;
  onSpeedUnitChange: (unit: SpeedUnit) => void;
  onOnScreenControlsChange: (enabled: boolean) => void;
  onRequestLandscape?: () => void;
  onSfxMuteChange: (muted: boolean) => void;
}

export interface TuningState {
  animal: AnimalKind;
  speedUnit: SpeedUnit;
  onScreenControls: boolean;
  isMobile?: boolean;
  sfxMuted?: boolean;
}

export class HudOverlay {
  private readonly root: HTMLDivElement;

  private readonly homeOverlay: HTMLDivElement;
  private readonly homeControlsFooter: HTMLElement;
  private readonly homeHelpBtn: HTMLButtonElement;
  private readonly homeSfxBtn: HTMLButtonElement;
  private readonly homeSfxIconEl: HTMLSpanElement;
  private readonly homeSfxLabelEl: HTMLSpanElement;
  private readonly homeSfxEqBars: HTMLDivElement;
  private settingsSfxOnBtn: HTMLButtonElement | null = null;
  private settingsSfxOffBtn: HTMLButtonElement | null = null;
  private sfxMuted = false;

  private readonly startOverlay: HTMLDivElement;
  private readonly soloSkaterPlate: HTMLElement;
  private readonly soloAudioPlate: HTMLElement;
  private readonly soloAudioSkaterBadge: HTMLSpanElement;
  private soloStep: SoloSetupStep = 'skater';

  private readonly pauseOverlay: HTMLDivElement;
  private readonly pauseTitleEl: HTMLHeadingElement;
  private readonly pauseCloseBtn: HTMLButtonElement;
  private readonly pauseResetRaceBtn: HTMLButtonElement;
  private readonly pauseResumeBtn: HTMLButtonElement;
  private readonly pauseExitHomeBtn: HTMLButtonElement;
  private readonly dropBanner: HTMLDivElement;
  private readonly warningEl: HTMLDivElement;
  private readonly fileInput: HTMLInputElement;
  private readonly selectedSkaterLabelEl: HTMLSpanElement;

  // In-game HUD (top-right menu pill + bottom-left 7-band audio spectrum + bottom-center 7-orb dock + bottom-right speedometer plate)
  private readonly spectrumHud: HTMLDivElement;
  private readonly spectrumCols: HTMLDivElement[] = [];
  private readonly spectrumFills: HTMLDivElement[] = [];
  private readonly spectrumPeaks: HTMLDivElement[] = [];
  private readonly spectrumDots: HTMLSpanElement[] = [];
  private readonly spectrumSmoothed = new Float32Array(7);
  private readonly spectrumPulse = new Float32Array(7);
  private readonly spectrumPeakLevels = new Float32Array(7);
  private readonly spectrumPeakHoldTimers = new Float32Array(7);
  private spectrumSharedPeak = SPECTRUM_PEAK_FLOOR;

  private readonly speedHud: HTMLDivElement;
  private readonly speedValueEl: HTMLSpanElement;
  private readonly speedUnitEl: HTMLSpanElement;
  private readonly speedComboEl: HTMLDivElement;
  private readonly topRightEl: HTMLDivElement;
  private speedUnit: SpeedUnit;
  private lastSpeedMps = 14;
  private menuSettingsOpen = false;
  private mpSettingsModalOpen = false;
  private homeControlsOpen = false;

  private readonly orbTrayWrap: HTMLDivElement;
  private readonly orbTrayEl: HTMLDivElement;
  private readonly orbMeterFillEl: HTMLDivElement;
  private readonly orbSlots: HTMLDivElement[] = [];

  // On-screen controls (Left: horizontal steer joystick, Right: glide & look back)
  private readonly onScreenControlsEl: HTMLDivElement;
  private steerPointerId: number | null = null;
  private joystickSteer = 0;
  private readonly joystickTrackEl: HTMLDivElement;
  private readonly joystickKnobEl: HTMLDivElement;
  private readonly joystickLeftArrowEl: HTMLSpanElement;
  private readonly joystickRightArrowEl: HTMLSpanElement;
  private readonly glidePointers = new Set<number>();
  private readonly lookBackPointers = new Set<number>();
  private readonly onScreenGlideBtn: HTMLButtonElement;
  private readonly onScreenLookBackBtn: HTMLButtonElement;
  private onScreenControlsEnabled: boolean;
  private currentHudMode: HudMode = 'home';

  // Mobile portrait-to-landscape lock prompt
  private readonly landscapeOverlayEl: HTMLDivElement;
  private readonly isMobileDevice: boolean;

  private readonly animalButtons: Array<{ kind: AnimalKind; el: HTMLButtonElement }> = [];

  // Audio source selector controls & Play CTA
  private readonly soloModeSelect: SlateDropdown;
  private readonly soloBuiltInWrap: HTMLDivElement;
  private readonly soloTrackSelect: SlateDropdown;
  private readonly soloFileWrap: HTMLDivElement;
  private readonly soloLiveWrap: HTMLDivElement;
  private readonly liveBtn: HTMLButtonElement;
  private readonly fileBtn: HTMLButtonElement;
  private readonly liveTitleEl: HTMLSpanElement;
  private readonly fileTitleEl: HTMLSpanElement;
  private readonly playBtn: HTMLButtonElement;

  constructor(
    container: HTMLElement,
    initialTuning: TuningState,
    callbacks: HudCallbacks
  ) {
    this.root = document.createElement('div');
    this.root.className = 'hud-root';

    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = 'audio/*,.mp3,.wav,.ogg,.flac,.m4a';
    this.fileInput.style.display = 'none';
    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files?.[0];
      if (f) {
        callbacks.onSelectFile(f);
      }
      this.fileInput.value = '';
    });
    this.root.appendChild(this.fileInput);

    // Drag & drop full-window banner
    this.dropBanner = document.createElement('div');
    this.dropBanner.className = 'drop-zone-banner';
    this.dropBanner.textContent = 'Drop MP3 / WAV / OGG Audio File to Skate';
    this.root.appendChild(this.dropBanner);

    // =========================================================================
    // IN-GAME HUD: Top-Right Menu Trigger
    // =========================================================================
    this.topRightEl = document.createElement('div');
    this.topRightEl.className = 'top-right-controls interactive';
    this.topRightEl.style.display = 'none';

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'hud-menu-pill';
    menuBtn.append(createMaterialIcon('tune', 'icon-md'));
    const menuLabel = document.createElement('span');
    menuLabel.textContent = 'MENU (ESC)';
    menuBtn.append(menuLabel);
    menuBtn.addEventListener('click', () => callbacks.onTogglePause());

    this.topRightEl.append(menuBtn);
    this.root.appendChild(this.topRightEl);

    // =========================================================================
    // IN-GAME HUD: Bottom-Left 7-Color Audio Spectrum Bar
    // =========================================================================
    this.spectrumHud = document.createElement('div');
    this.spectrumHud.className = 'spectrum-hud hidden';
    this.spectrumHud.setAttribute('aria-label', 'Audio Color Spectrum');

    const spectrumPlate = document.createElement('div');
    spectrumPlate.className = 'spectrum-plate';

    const spectrumBars = document.createElement('div');
    spectrumBars.className = 'spectrum-bars';

    for (let i = 0; i < RAINBOW_BANDS.length; i++) {
      const band = RAINBOW_BANDS[i];
      const col = document.createElement('div');
      col.className = 'spectrum-col';
      col.title = `${band.colorName} (${band.label})`;
      col.style.setProperty('--band-color', band.cssColor);
      col.style.setProperty('--band-glow', band.glowCss);

      const track = document.createElement('div');
      track.className = 'spectrum-track';

      const fill = document.createElement('div');
      fill.className = 'spectrum-fill';
      fill.style.background = `linear-gradient(to top, ${band.cssColor} 20%, ${band.pastelCss} 100%)`;
      fill.style.transform = 'scaleY(0.08)';
      track.appendChild(fill);

      const peak = document.createElement('div');
      peak.className = 'spectrum-peak';
      peak.style.backgroundColor = band.pastelCss;
      peak.style.boxShadow = `0 0 6px ${band.glowCss}`;
      peak.style.opacity = '0';
      track.appendChild(peak);

      const dot = document.createElement('span');
      dot.className = 'spectrum-dot';
      dot.style.backgroundColor = band.cssColor;
      dot.style.setProperty('--band-glow', band.glowCss);

      col.append(track, dot);
      spectrumBars.appendChild(col);
      this.spectrumCols.push(col);
      this.spectrumFills.push(fill);
      this.spectrumPeaks.push(peak);
      this.spectrumDots.push(dot);
    }

    spectrumPlate.append(spectrumBars);
    this.spectrumHud.append(spectrumPlate);
    this.root.appendChild(this.spectrumHud);

    // =========================================================================
    // IN-GAME HUD: Bottom-Center Beat Orb Combo Dock
    // =========================================================================
    this.orbTrayWrap = document.createElement('div');
    this.orbTrayWrap.className = 'orb-tray-wrap hidden';

    this.orbTrayEl = document.createElement('div');
    this.orbTrayEl.className = 'orb-tray';
    this.orbTrayEl.setAttribute('aria-label', 'Beat Orb Combo');

    const meterTrack = document.createElement('div');
    meterTrack.className = 'orb-tray-meter';
    this.orbMeterFillEl = document.createElement('div');
    this.orbMeterFillEl.className = 'orb-tray-meter-fill';
    meterTrack.appendChild(this.orbMeterFillEl);
    this.orbTrayEl.appendChild(meterTrack);

    for (let i = 0; i < 7; i++) {
      const slot = document.createElement('div');
      slot.className = 'orb-slot';
      this.orbTrayEl.appendChild(slot);
      this.orbSlots.push(slot);
    }

    this.orbTrayWrap.append(this.orbTrayEl);
    this.root.appendChild(this.orbTrayWrap);

    this.speedUnit = initialTuning.speedUnit;

    // =========================================================================
    // IN-GAME HUD: Bottom-Right Crimson-Bevel Speedometer Plate
    // =========================================================================
    this.speedHud = document.createElement('div');
    this.speedHud.className = 'speed-hud hidden';

    this.speedComboEl = document.createElement('div');
    this.speedComboEl.className = 'speed-combo-tag hidden';

    const speedPlate = document.createElement('div');
    speedPlate.className = 'speed-plate';

    this.speedValueEl = document.createElement('span');
    this.speedValueEl.className = 'speed-value';
    this.speedValueEl.textContent = String(
      Math.round(this.lastSpeedMps * (this.speedUnit === 'mph' ? 2.236936 : 3.6))
    );
    this.speedUnitEl = document.createElement('span');
    this.speedUnitEl.className = 'speed-unit';
    this.speedUnitEl.textContent = this.speedUnit === 'mph' ? 'MPH' : 'KM/H';
    speedPlate.append(this.speedValueEl, this.speedUnitEl);

    this.speedHud.append(this.speedComboEl, speedPlate);
    this.root.appendChild(this.speedHud);

    // =========================================================================
    // SCREEN 1: HOME (Full-Bleed Winter Stage — Controls hidden until "?" pressed)
    // =========================================================================
    this.homeOverlay = document.createElement('div');
    this.homeOverlay.className = 'stage-overlay scrim-home interactive';

    const homeHeader = document.createElement('header');
    homeHeader.className = 'stage-header wide';

    const crest = document.createElement('div');
    crest.className = 'ice-crest';
    crest.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M3 16.5C7 16.5 9.5 11 13.5 11C16.5 11 18 14 21 14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"></path>
        <path d="M4 19.5H19.5C20.6 19.5 21.5 18.6 21.5 17.5" stroke="#FF516A" stroke-width="2.2" stroke-linecap="round"></path>
        <circle cx="13.5" cy="7" r="2" fill="currentColor"></circle>
      </svg>
    `;

    const utilityRow = document.createElement('div');
    utilityRow.className = 'utility-controls';

    this.sfxMuted = Boolean(initialTuning.sfxMuted);

    // SFX Audio/Mute pill button (controls skating & foley SFX only)
    this.homeSfxBtn = document.createElement('button');
    this.homeSfxBtn.type = 'button';
    this.homeSfxBtn.className = 'btn-pill-ghost';
    this.homeSfxBtn.setAttribute('aria-label', 'Toggle sound effects');
    this.homeSfxBtn.setAttribute('aria-pressed', String(!this.sfxMuted));

    this.homeSfxEqBars = document.createElement('div');
    this.homeSfxEqBars.className = `eq-bars${this.sfxMuted ? ' paused' : ''}`;
    this.homeSfxEqBars.setAttribute('aria-hidden', 'true');
    this.homeSfxEqBars.innerHTML = `
      <span class="eq-bar" style="height: 6px"></span>
      <span class="eq-bar crimson" style="height: 11px"></span>
      <span class="eq-bar" style="height: 8px"></span>
    `;

    this.homeSfxIconEl = createMaterialIcon(
      this.sfxMuted ? 'volume_off' : 'volume_up',
      'icon-sm'
    );
    this.homeSfxIconEl.style.color = this.sfxMuted
      ? 'var(--on-surface-variant)'
      : 'var(--secondary)';

    this.homeSfxLabelEl = document.createElement('span');
    this.homeSfxLabelEl.textContent = this.sfxMuted ? 'SFX Off' : 'SFX';

    this.homeSfxBtn.append(
      this.homeSfxIconEl,
      this.homeSfxEqBars,
      this.homeSfxLabelEl
    );
    this.homeSfxBtn.addEventListener('click', () => {
      this.setSfxMuted(!this.sfxMuted);
      callbacks.onSfxMuteChange(this.sfxMuted);
    });

    // "?" button toggles bottom controls keycap bar (hidden by default)
    this.homeHelpBtn = document.createElement('button');
    this.homeHelpBtn.type = 'button';
    this.homeHelpBtn.className = 'btn-icon-circle';
    this.homeHelpBtn.setAttribute('aria-label', 'Show controls');
    this.homeHelpBtn.setAttribute('aria-pressed', 'false');
    this.homeHelpBtn.append(createMaterialIcon('help', 'icon-md'));

    const homeSettingsBtn = document.createElement('button');
    homeSettingsBtn.type = 'button';
    homeSettingsBtn.className = 'btn-icon-circle';
    homeSettingsBtn.setAttribute('aria-label', 'Open game settings');
    homeSettingsBtn.append(createMaterialIcon('tune', 'icon-md'));
    homeSettingsBtn.addEventListener('click', () => this.openMenuSettings());

    const kofiUrl = resolveKofiUrl();
    if (kofiUrl) {
      utilityRow.append(createKofiButton(kofiUrl));
    }
    if (initialTuning.isMobile) {
      this.homeHelpBtn.classList.add('hidden');
      utilityRow.append(this.homeSfxBtn, homeSettingsBtn);
    } else {
      utilityRow.append(this.homeSfxBtn, this.homeHelpBtn, homeSettingsBtn);
    }
    homeHeader.append(crest, utilityRow);

    // Home Center Stage
    const homeMain = document.createElement('main');
    homeMain.className = 'stage-main home-main';

    const logoLockup = document.createElement('section');
    logoLockup.className = 'logo-lockup';
    const homeTitle = document.createElement('h1');
    homeTitle.className = 'home-logo-heading';
    const homeLogoImg = document.createElement('img');
    homeLogoImg.className = 'home-logo-img';
    homeLogoImg.src = '/logo.webp';
    homeLogoImg.alt = 'GLICESANDO';
    homeLogoImg.width = 1274;
    homeLogoImg.height = 328;
    homeLogoImg.decoding = 'async';
    homeLogoImg.draggable = false;
    homeLogoImg.setAttribute('fetchpriority', 'high');
    homeLogoImg.addEventListener(
      'error',
      () => {
        homeTitle.className = 'display-title';
        homeTitle.textContent = 'GLICESANDO';
        const slash = document.createElement('div');
        slash.className = 'speed-slash';
        slash.setAttribute('aria-hidden', 'true');
        slash.innerHTML = `
          <span class="speed-slash-crimson"></span>
          <span class="speed-slash-frost"></span>
          <span class="speed-slash-dot"></span>
        `;
        logoLockup.append(slash);
      },
      { once: true }
    );
    homeTitle.append(homeLogoImg);
    logoLockup.append(homeTitle);

    // Mode Plates: SOLO & PARTY
    const modeGrid = document.createElement('section');
    modeGrid.className = 'mode-plates-grid';
    modeGrid.setAttribute('aria-label', 'Game Modes');

    // Solo Card
    const soloCard = document.createElement('article');
    soloCard.className = 'mode-card solo-card';
    const soloLeft = document.createElement('div');
    soloLeft.className = 'mode-card-left';
    const soloThumb = document.createElement('div');
    soloThumb.className = 'mode-card-thumb';
    soloThumb.append(createModeThumbElement('solo', 'Solo mode skater'));
    const soloMeta = document.createElement('div');
    soloMeta.className = 'mode-card-meta';
    const soloTag = document.createElement('span');
    soloTag.className = 'mono-tag crimson';
    soloTag.textContent = '1P · LOCAL / TAB';
    const soloHeading = document.createElement('h2');
    soloHeading.className = 'mode-headline';
    soloHeading.textContent = 'SOLO';
    soloMeta.append(soloTag, soloHeading);
    soloLeft.append(soloThumb, soloMeta);

    const soloBtn = document.createElement('button');
    soloBtn.type = 'button';
    soloBtn.className = 'btn-arcade btn-arcade-primary';
    soloBtn.append(createMaterialIcon('play_arrow', 'icon-md'));
    const soloBtnLabel = document.createElement('span');
    soloBtnLabel.textContent = 'PLAY';
    soloBtn.append(soloBtnLabel);
    soloBtn.addEventListener('click', () => {
      this.clearWarning();
      this.setSoloStep('skater', false);
      callbacks.onOpenSolo();
    });
    soloCard.append(soloLeft, soloBtn);

    // Party Card
    const partyCard = document.createElement('article');
    partyCard.className = 'mode-card party-card';
    const partyLeft = document.createElement('div');
    partyLeft.className = 'mode-card-left';
    const partyThumb = document.createElement('div');
    partyThumb.className = 'mode-card-thumb';
    partyThumb.append(createModeThumbElement('party', 'Party mode skaters'));
    const partyMeta = document.createElement('div');
    partyMeta.className = 'mode-card-meta';
    const partyTag = document.createElement('span');
    partyTag.className = 'mono-tag frost';
    partyTag.textContent = '2–8P · STREAM SYNC';
    const partyHeading = document.createElement('h2');
    partyHeading.className = 'mode-headline';
    partyHeading.textContent = 'PARTY';
    partyMeta.append(partyTag, partyHeading);
    partyLeft.append(partyThumb, partyMeta);

    const mpBtn = document.createElement('button');
    mpBtn.type = 'button';
    mpBtn.className = 'btn-arcade btn-arcade-secondary';
    mpBtn.append(createMaterialIcon('groups', 'icon-md'));
    const mpBtnLabel = document.createElement('span');
    mpBtnLabel.textContent = 'JOIN';
    mpBtn.append(mpBtnLabel);
    mpBtn.addEventListener('click', () => {
      this.clearWarning();
      callbacks.onOpenMultiplayer();
    });
    partyCard.append(partyLeft, mpBtn);

    modeGrid.append(soloCard, partyCard);
    homeMain.append(logoLockup, modeGrid);

    // Bottom Controls Bar — hidden by default, toggled via "?" icon button
    this.homeControlsFooter = createKeycapFooter(true);
    this.homeHelpBtn.addEventListener('click', () => {
      this.homeControlsOpen = !this.homeControlsOpen;
      this.homeControlsFooter.classList.toggle('open', this.homeControlsOpen);
      this.homeHelpBtn.classList.toggle('active', this.homeControlsOpen);
      this.homeHelpBtn.setAttribute('aria-pressed', String(this.homeControlsOpen));
    });

    this.homeOverlay.append(homeHeader, homeMain, this.homeControlsFooter);
    this.root.appendChild(this.homeOverlay);

    // =========================================================================
    // SCREEN 2: SOLO SETUP (2-Step Flow anchored high so 3D Skater glides below!)
    //   Step 1: Choose Skater + Next
    //   Step 2: Audio Source (Local File left, Tab/System right) + Play
    // =========================================================================
    this.startOverlay = document.createElement('div');
    this.startOverlay.className = 'stage-overlay scrim-setup interactive hidden';

    const soloHeader = document.createElement('header');
    soloHeader.className = 'stage-header';

    const backHomeBtn = document.createElement('button');
    backHomeBtn.type = 'button';
    backHomeBtn.className = 'btn-pill-ghost uppercase';
    const backHomeIcon = createMaterialIcon('arrow_back', 'icon-md');
    backHomeIcon.style.color = 'var(--secondary)';
    const backHomeText = document.createElement('span');
    backHomeText.textContent = 'Home';
    backHomeBtn.append(backHomeIcon, backHomeText);
    backHomeBtn.addEventListener('click', () => {
      this.clearWarning();
      callbacks.onBackToHome();
    });

    const soloPageTitle = document.createElement('h1');
    soloPageTitle.className = 'page-headline';
    soloPageTitle.textContent = 'SOLO RUN';

    const soloSettingsBtn = document.createElement('button');
    soloSettingsBtn.type = 'button';
    soloSettingsBtn.className = 'btn-icon-circle';
    soloSettingsBtn.setAttribute('aria-label', 'Open game settings');
    soloSettingsBtn.append(createMaterialIcon('tune', 'icon-md'));
    soloSettingsBtn.addEventListener('click', () => this.openMenuSettings());

    soloHeader.append(backHomeBtn, soloPageTitle, soloSettingsBtn);

    const soloMain = document.createElement('main');
    soloMain.className = 'stage-main top-stage';

    // --- STEP 1: Choose Skater Plate ---
    this.soloSkaterPlate = document.createElement('section');
    this.soloSkaterPlate.className = 'slate-plate rim-crimson';

    const skaterPlateHeader = document.createElement('div');
    skaterPlateHeader.className = 'plate-header-row';
    const skaterTag = document.createElement('span');
    skaterTag.className = 'mono-tag crimson';
    skaterTag.textContent = 'STEP 1 / 2 · CHOOSE SKATER';
    this.selectedSkaterLabelEl = document.createElement('span');
    this.selectedSkaterLabelEl.className = 'selected-skater-badge';
    this.selectedSkaterLabelEl.textContent = this.getAnimalLabel(
      initialTuning.animal
    ).toUpperCase();
    skaterPlateHeader.append(skaterTag, this.selectedSkaterLabelEl);

    const animalPickerStart = this.createAnimalPicker(
      initialTuning.animal,
      callbacks.onSelectAnimal
    );

    const skaterFooter = document.createElement('div');
    skaterFooter.className = 'plate-step-footer';

    const step1Dots = document.createElement('div');
    step1Dots.className = 'step-dots';
    step1Dots.innerHTML = `
      <span class="step-dot active crimson"></span>
      <span class="step-dot"></span>
    `;

    const nextToAudioBtn = document.createElement('button');
    nextToAudioBtn.type = 'button';
    nextToAudioBtn.className = 'btn-arcade btn-arcade-primary';
    const nextText = document.createElement('span');
    nextText.textContent = 'NEXT';
    nextToAudioBtn.append(nextText, createMaterialIcon('arrow_forward', 'icon-md'));
    nextToAudioBtn.addEventListener('click', () => {
      this.clearWarning();
      this.setSoloStep('audio', true);
    });

    skaterFooter.append(step1Dots, nextToAudioBtn);
    this.soloSkaterPlate.append(skaterPlateHeader, animalPickerStart, skaterFooter);

    // --- STEP 2: Audio Source Plate (slides in after Next) ---
    this.soloAudioPlate = document.createElement('section');
    this.soloAudioPlate.className = 'slate-plate rim-ice hidden';

    const audioPlateHeader = document.createElement('div');
    audioPlateHeader.className = 'plate-header-row';
    const audioHeaderLeft = document.createElement('div');
    audioHeaderLeft.style.display = 'flex';
    audioHeaderLeft.style.alignItems = 'center';
    audioHeaderLeft.style.gap = '12px';

    const audioTag = document.createElement('span');
    audioTag.className = 'mono-tag frost';
    audioTag.textContent = 'STEP 2 / 2 · AUDIO SOURCE';

    this.soloAudioSkaterBadge = document.createElement('span');
    this.soloAudioSkaterBadge.className = 'mono-tag muted';
    this.soloAudioSkaterBadge.textContent = `SKATER: ${this.getAnimalLabel(
      initialTuning.animal
    ).toUpperCase()}`;
    audioHeaderLeft.append(audioTag, this.soloAudioSkaterBadge);

    audioPlateHeader.append(audioHeaderLeft);

    const soloPicker = document.createElement('div');
    soloPicker.className = 'host-audio-picker';

    const soloModeField = document.createElement('div');
    soloModeField.className = 'field-group';
    const soloModeLabel = document.createElement('label');
    soloModeLabel.className = 'mono-tag muted';
    soloModeLabel.htmlFor = 'soloAudioMode';
    soloModeLabel.textContent = 'AUDIO SOURCE';

    const syncSoloPickerMode = (modeVal: 'builtin' | 'file' | 'live') => {
      this.soloModeSelect.setValue(modeVal);
      this.soloBuiltInWrap.classList.toggle('hidden', modeVal !== 'builtin');
      this.soloFileWrap.classList.toggle('hidden', modeVal !== 'file');
      this.soloLiveWrap.classList.toggle('hidden', modeVal !== 'live');
    };

    const soloModeOptions = [
      {
        value: 'builtin',
        label: 'In Game Music',
        subtitle: `${BUILT_IN_TRACKS.length} BUILT-IN SONGS`,
        icon: 'music_note',
      },
      {
        value: 'file',
        label: 'Local File',
        subtitle: 'MP3 / WAV / OGG / FLAC',
        icon: 'folder_open',
      },
      ...(initialTuning.isMobile
        ? []
        : [
            {
              value: 'live',
              label: 'Share Tab/System Audio',
              subtitle: 'BROWSER AUDIO CAPTURE',
              icon: 'present_to_all',
            },
          ]),
    ];

    this.soloModeSelect = new SlateDropdown({
      id: 'soloAudioMode',
      ariaLabel: 'Audio Source',
      initialValue: 'builtin',
      options: soloModeOptions,
      onChange: (val) => {
        this.clearWarning();
        syncSoloPickerMode(val as 'builtin' | 'file' | 'live');
      },
    });

    soloModeField.append(soloModeLabel, this.soloModeSelect.root);

    // 1. In Game Music: built-in soundtrack dropdown
    this.soloBuiltInWrap = document.createElement('div');
    this.soloBuiltInWrap.className = 'field-group';
    const trackLabel = document.createElement('label');
    trackLabel.className = 'mono-tag muted';
    trackLabel.htmlFor = 'soloTrackSelect';
    trackLabel.textContent = 'SELECT INITIAL SONG';

    this.soloTrackSelect = new SlateDropdown({
      id: 'soloTrackSelect',
      ariaLabel: 'Select initial song',
      placeholder: 'Select initial song...',
      initialValue: '',
      options: BUILT_IN_TRACKS.map((track) => ({
        value: track.id,
        label: track.label,
        subtitle: track.tag
          ? `${track.tag.toUpperCase()} · ${track.duration}`
          : track.duration,
        icon: 'graphic_eq',
      })),
      onChange: (id) => {
        this.clearWarning();
        if (id) {
          callbacks.onSelectBuiltIn(id);
        }
      },
    });
    this.soloBuiltInWrap.append(trackLabel, this.soloTrackSelect.root);

    // 2. Local File: browse button
    this.soloFileWrap = document.createElement('div');
    this.soloFileWrap.className = 'field-group hidden';
    this.fileBtn = document.createElement('button');
    this.fileBtn.type = 'button';
    this.fileBtn.className = 'p2p-source-btn';
    const fileTextWrap = document.createElement('span');
    this.fileTitleEl = document.createElement('span');
    this.fileTitleEl.textContent = 'Choose Audio File';
    const fileSub = document.createElement('span');
    fileSub.className = 'p2p-source-sub';
    fileSub.textContent = 'Browse local MP3 / WAV / OGG / FLAC (or drop file)';
    fileTextWrap.append(this.fileTitleEl, fileSub);
    this.fileBtn.append(fileTextWrap, createMaterialIcon('folder_open', 'icon-md'));
    this.fileBtn.addEventListener('click', () => {
      this.clearWarning();
      this.fileInput.click();
    });
    this.soloFileWrap.appendChild(this.fileBtn);

    // 3. Share Tab/System Audio: browser sharing popup button
    this.soloLiveWrap = document.createElement('div');
    this.soloLiveWrap.className = 'field-group hidden';
    this.liveBtn = document.createElement('button');
    this.liveBtn.type = 'button';
    this.liveBtn.className = 'p2p-source-btn';
    const liveTextWrap = document.createElement('span');
    this.liveTitleEl = document.createElement('span');
    this.liveTitleEl.textContent = 'Share Tab / System Audio';
    const liveSub = document.createElement('span');
    liveSub.className = 'p2p-source-sub';
    liveSub.textContent = 'Open browser sharing popup (audio only)';
    liveTextWrap.append(this.liveTitleEl, liveSub);
    this.liveBtn.append(liveTextWrap, createMaterialIcon('present_to_all', 'icon-md'));
    this.liveBtn.addEventListener('click', () => {
      this.clearWarning();
      callbacks.onSelectLive();
    });
    this.soloLiveWrap.appendChild(this.liveBtn);

    soloPicker.append(
      soloModeField,
      this.soloBuiltInWrap,
      this.soloFileWrap,
      this.soloLiveWrap
    );

    const sourceGrid = soloPicker;

    this.warningEl = document.createElement('div');
    this.warningEl.className = 'inline-warning';

    const audioFooter = document.createElement('div');
    audioFooter.className = 'plate-step-footer';

    const backToSkaterBtn = document.createElement('button');
    backToSkaterBtn.type = 'button';
    backToSkaterBtn.className = 'btn-pill-ghost uppercase';
    const backSkaterIcon = createMaterialIcon('arrow_back', 'icon-md');
    backSkaterIcon.style.color = 'var(--secondary)';
    const backSkaterText = document.createElement('span');
    backSkaterText.textContent = 'Change Skater';
    backToSkaterBtn.append(backSkaterIcon, backSkaterText);
    backToSkaterBtn.addEventListener('click', () => {
      this.clearWarning();
      this.setSoloStep('skater', true);
    });

    this.playBtn = document.createElement('button');
    this.playBtn.type = 'button';
    this.playBtn.className = 'btn-arcade btn-arcade-primary btn-arcade-cta-lg';
    this.playBtn.disabled = true;
    this.playBtn.append(createMaterialIcon('play_arrow', 'icon-lg'));
    const playText = document.createElement('span');
    playText.textContent = 'PLAY';
    this.playBtn.append(playText);
    this.playBtn.addEventListener('click', () => {
      this.clearWarning();
      callbacks.onPlay();
    });

    audioFooter.append(backToSkaterBtn, this.playBtn);

    this.soloAudioPlate.append(
      audioPlateHeader,
      sourceGrid,
      this.warningEl,
      audioFooter
    );

    soloMain.append(this.soloSkaterPlate, this.soloAudioPlate);

    this.startOverlay.append(soloHeader, soloMain);
    this.root.appendChild(this.startOverlay);

    // =========================================================================
    // SCREEN 7: SETTINGS / PAUSE OVERLAY
    // =========================================================================
    this.pauseOverlay = document.createElement('div');
    this.pauseOverlay.className = 'stage-overlay scrim-settings interactive hidden';

    const settingsSpacerTop = document.createElement('div');
    settingsSpacerTop.className = 'stage-spacer';

    const pauseMain = document.createElement('main');
    pauseMain.className = 'stage-main settings-main';

    const pausePanel = document.createElement('section');
    pausePanel.className = 'slate-plate rim-ice';

    const pauseHeader = document.createElement('div');
    pauseHeader.className = 'plate-header-row';

    this.pauseTitleEl = document.createElement('h1');
    this.pauseTitleEl.className = 'page-headline';
    this.pauseTitleEl.textContent = 'SETTINGS';

    this.pauseCloseBtn = document.createElement('button');
    this.pauseCloseBtn.type = 'button';
    this.pauseCloseBtn.className = 'btn-icon-circle settings-close-btn';
    this.pauseCloseBtn.setAttribute('aria-label', 'Close settings');
    this.pauseCloseBtn.title = 'Close';
    this.pauseCloseBtn.append(createMaterialIcon('close', 'icon-md'));
    this.pauseCloseBtn.addEventListener('click', () => {
      if (this.menuSettingsOpen) {
        this.closeMenuSettings();
      } else {
        callbacks.onTogglePause();
      }
    });

    pauseHeader.append(this.pauseTitleEl, this.pauseCloseBtn);

    // Toggle Rows
    const settingsToggles = this.createSettingsControls(initialTuning, callbacks);

    const subActions = document.createElement('div');
    subActions.className = 'settings-sub-actions';

    this.pauseResetRaceBtn = document.createElement('button');
    this.pauseResetRaceBtn.type = 'button';
    this.pauseResetRaceBtn.className = 'btn-pill-ghost';
    this.pauseResetRaceBtn.style.width = '100%';
    this.pauseResetRaceBtn.style.display = 'none';
    this.pauseResetRaceBtn.append(createMaterialIcon('restart_alt', 'icon-md'));
    const resetRaceText = document.createElement('span');
    resetRaceText.textContent = 'RESET RACE (3 · 2 · 1)';
    this.pauseResetRaceBtn.append(resetRaceText);
    this.pauseResetRaceBtn.addEventListener('click', () => {
      callbacks.onResetMultiplayerRace?.();
    });

    this.pauseResumeBtn = document.createElement('button');
    this.pauseResumeBtn.type = 'button';
    this.pauseResumeBtn.className = 'btn-arcade btn-arcade-secondary';
    this.pauseResumeBtn.style.width = '100%';
    this.pauseResumeBtn.append(createMaterialIcon('play_arrow', 'icon-md'));
    const resumeText = document.createElement('span');
    resumeText.textContent = 'RESUME TO GAME';
    this.pauseResumeBtn.append(resumeText);
    this.pauseResumeBtn.addEventListener('click', () => {
      callbacks.onTogglePause();
    });

    this.pauseExitHomeBtn = document.createElement('button');
    this.pauseExitHomeBtn.type = 'button';
    this.pauseExitHomeBtn.className = 'btn-arcade btn-arcade-primary';
    this.pauseExitHomeBtn.style.width = '100%';
    this.pauseExitHomeBtn.append(createMaterialIcon('home', 'icon-md'));
    const exitHomeText = document.createElement('span');
    exitHomeText.textContent = 'EXIT TO HOME';
    this.pauseExitHomeBtn.append(exitHomeText);
    this.pauseExitHomeBtn.addEventListener('click', () => {
      this.menuSettingsOpen = false;
      callbacks.onReturnToHome();
    });

    subActions.append(
      this.pauseResetRaceBtn,
      this.pauseResumeBtn,
      this.pauseExitHomeBtn
    );

    pausePanel.append(
      pauseHeader,
      settingsToggles,
      subActions
    );

    if (kofiUrl) {
      const kofiWrap = document.createElement('div');
      kofiWrap.style.display = 'flex';
      kofiWrap.style.justifyContent = 'center';
      kofiWrap.append(createKofiButton(kofiUrl));
      pausePanel.append(kofiWrap);
    }

    pauseMain.append(pausePanel);

    const settingsSpacerBottom = document.createElement('div');
    settingsSpacerBottom.className = 'stage-spacer';

    this.pauseOverlay.append(settingsSpacerTop, pauseMain, settingsSpacerBottom);
    document.body.appendChild(this.pauseOverlay);

    // =========================================================================
    // ON-SCREEN TOUCH / CLICK CONTROLS (Left: Steer L/R, Right: Glide & Look Back)
    // =========================================================================
    this.isMobileDevice = Boolean(initialTuning.isMobile);
    this.onScreenControlsEnabled = this.isMobileDevice || Boolean(initialTuning.onScreenControls);

    this.onScreenControlsEl = document.createElement('div');
    this.onScreenControlsEl.className = 'onscreen-controls hidden';

    const leftCluster = document.createElement('div');
    leftCluster.className = 'onscreen-cluster left';

    this.joystickTrackEl = document.createElement('div');
    this.joystickTrackEl.className = 'steer-joystick interactive';
    this.joystickTrackEl.setAttribute('role', 'slider');
    this.joystickTrackEl.setAttribute('aria-label', 'Steer left or right');
    this.joystickTrackEl.setAttribute('aria-valuemin', '-1');
    this.joystickTrackEl.setAttribute('aria-valuemax', '1');
    this.joystickTrackEl.setAttribute('aria-valuenow', '0');

    this.joystickLeftArrowEl = createMaterialIcon(
      'chevron_left',
      'steer-joystick-arrow left'
    );
    const centerTick = document.createElement('span');
    centerTick.className = 'steer-joystick-center';
    centerTick.setAttribute('aria-hidden', 'true');
    this.joystickRightArrowEl = createMaterialIcon(
      'chevron_right',
      'steer-joystick-arrow right'
    );
    this.joystickKnobEl = document.createElement('div');
    this.joystickKnobEl.className = 'steer-joystick-knob';
    this.joystickKnobEl.setAttribute('aria-hidden', 'true');

    this.joystickTrackEl.append(
      this.joystickLeftArrowEl,
      centerTick,
      this.joystickRightArrowEl,
      this.joystickKnobEl
    );

    const updateJoystickFromClientX = (clientX: number) => {
      const rect = this.joystickTrackEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const knobSize = this.joystickKnobEl.offsetWidth || 56;
      const maxTravel = Math.max(20, (rect.width - knobSize) * 0.5 - 6);
      const centerX = rect.left + rect.width * 0.5;
      const clampedDx = Math.max(-maxTravel, Math.min(maxTravel, clientX - centerX));
      const raw = clampedDx / maxTravel;
      const deadzone = 0.1;
      let steer = 0;
      if (Math.abs(raw) > deadzone) {
        const scaled = (Math.abs(raw) - deadzone) / (1 - deadzone);
        steer = Math.sign(raw) * Math.min(1, scaled);
      }
      this.joystickSteer = steer;
      this.joystickKnobEl.style.transform = `translate3d(${clampedDx.toFixed(1)}px, 0, 0)`;
      this.joystickTrackEl.setAttribute('aria-valuenow', steer.toFixed(2));
      this.joystickLeftArrowEl.classList.toggle('active', steer < -0.05);
      this.joystickRightArrowEl.classList.toggle('active', steer > 0.05);
    };

    this.joystickTrackEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.steerPointerId = e.pointerId;
      this.joystickTrackEl.classList.add('active');
      try {
        this.joystickTrackEl.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer capture unavailable
      }
      updateJoystickFromClientX(e.clientX);
    });

    this.joystickTrackEl.addEventListener('pointermove', (e) => {
      if (this.steerPointerId !== e.pointerId) return;
      e.preventDefault();
      updateJoystickFromClientX(e.clientX);
    });

    const releaseJoystick = (e: PointerEvent) => {
      if (this.steerPointerId !== e.pointerId) return;
      this.resetJoystickVisual();
    };
    this.joystickTrackEl.addEventListener('pointerup', releaseJoystick);
    this.joystickTrackEl.addEventListener('pointercancel', releaseJoystick);
    this.joystickTrackEl.addEventListener('lostpointercapture', releaseJoystick);
    this.joystickTrackEl.addEventListener('contextmenu', (e) => e.preventDefault());

    leftCluster.append(this.joystickTrackEl);

    const rightCluster = document.createElement('div');
    rightCluster.className = 'onscreen-cluster right';

    this.onScreenLookBackBtn = this.createHoldButton(
      'LOOK BACK',
      'visibility',
      'Look Back',
      this.lookBackPointers
    );
    this.onScreenGlideBtn = this.createHoldButton(
      'GLIDE',
      'bolt',
      'Glide / Tuck',
      this.glidePointers
    );
    this.onScreenGlideBtn.classList.add('glide-btn');
    rightCluster.append(this.onScreenLookBackBtn, this.onScreenGlideBtn);

    this.onScreenControlsEl.append(leftCluster, rightCluster);
    this.root.appendChild(this.onScreenControlsEl);

    // =========================================================================
    // MOBILE LANDSCAPE ROTATION PROMPT (shown only on mobile in portrait mode)
    // =========================================================================
    this.landscapeOverlayEl = document.createElement('div');
    this.landscapeOverlayEl.className = 'landscape-lock-overlay interactive hidden';

    const landscapeCard = document.createElement('div');
    landscapeCard.className = 'slate-plate rim-ice landscape-lock-card';
    const rotIcon = createMaterialIcon('screen_rotation', 'landscape-rot-icon');
    const rotTitle = document.createElement('h2');
    rotTitle.className = 'plate-headline';
    rotTitle.textContent = 'ROTATE TO LANDSCAPE';
    const rotSub = document.createElement('p');
    rotSub.className = 'browser-support-note';
    rotSub.style.margin = '0';
    rotSub.textContent =
      'Glicesando plays in landscape mode on mobile with on-screen skating buttons.';
    const lockLandscapeBtn = document.createElement('button');
    lockLandscapeBtn.type = 'button';
    lockLandscapeBtn.className = 'btn-arcade btn-arcade-primary';
    lockLandscapeBtn.append(createMaterialIcon('fullscreen', 'icon-md'));
    const lockLbl = document.createElement('span');
    lockLbl.textContent = 'LOCK LANDSCAPE';
    lockLandscapeBtn.append(lockLbl);
    lockLandscapeBtn.addEventListener('click', () => {
      callbacks.onRequestLandscape?.();
    });
    landscapeCard.append(rotIcon, rotTitle, rotSub, lockLandscapeBtn);
    this.landscapeOverlayEl.appendChild(landscapeCard);
    document.body.appendChild(this.landscapeOverlayEl);

    this.updateLandscapePrompt();
    window.addEventListener('resize', () => this.updateLandscapePrompt());
    window.addEventListener('orientationchange', () => this.updateLandscapePrompt());

    container.appendChild(this.root);
  }

  private createHoldButton(
    label: string,
    iconName: string,
    ariaLabel: string,
    pointerSet: Set<number>
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'onscreen-btn interactive';
    btn.setAttribute('aria-label', ariaLabel);
    btn.append(createMaterialIcon(iconName, 'onscreen-btn-icon'));
    const text = document.createElement('span');
    text.className = 'onscreen-btn-label';
    text.textContent = label;
    btn.append(text);

    const syncPressed = () => {
      btn.classList.toggle('pressed', pointerSet.size > 0);
    };

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      pointerSet.add(e.pointerId);
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer capture unavailable
      }
      syncPressed();
    });

    const release = (e: PointerEvent) => {
      if (pointerSet.delete(e.pointerId)) {
        syncPressed();
      }
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', release);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());

    return btn;
  }

  private updateLandscapePrompt(): void {
    if (!this.isMobileDevice) {
      this.landscapeOverlayEl.classList.add('hidden');
      return;
    }
    const isPortrait = window.innerHeight > window.innerWidth;
    this.landscapeOverlayEl.classList.toggle('hidden', !isPortrait);
  }

  private refreshOnScreenControlsVisibility(): void {
    const shouldShow =
      this.onScreenControlsEnabled &&
      this.currentHudMode === 'playing' &&
      !this.menuSettingsOpen &&
      !this.mpSettingsModalOpen;
    this.onScreenControlsEl.classList.toggle('hidden', !shouldShow);
    if (!shouldShow) {
      this.clearOnScreenInput();
    }
  }

  setOnScreenControlsEnabled(enabled: boolean): void {
    this.onScreenControlsEnabled = this.isMobileDevice ? true : enabled;
    this.refreshOnScreenControlsVisibility();
  }

  private resetJoystickVisual(): void {
    this.steerPointerId = null;
    this.joystickSteer = 0;
    this.joystickTrackEl.classList.remove('active');
    this.joystickKnobEl.style.transform = 'translate3d(0, 0, 0)';
    this.joystickTrackEl.setAttribute('aria-valuenow', '0');
    this.joystickLeftArrowEl.classList.remove('active');
    this.joystickRightArrowEl.classList.remove('active');
  }

  clearOnScreenInput(): void {
    this.resetJoystickVisual();
    this.glidePointers.clear();
    this.lookBackPointers.clear();
    this.onScreenGlideBtn.classList.remove('pressed');
    this.onScreenLookBackBtn.classList.remove('pressed');
  }

  getOnScreenInput(): OnScreenControlState {
    if (!this.onScreenControlsEnabled || this.currentHudMode !== 'playing') {
      return { steer: 0, glide: false, lookBack: false };
    }
    return {
      steer: this.joystickSteer,
      glide: this.glidePointers.size > 0,
      lookBack: this.lookBackPointers.size > 0,
    };
  }

  private getAnimalLabel(animal: AnimalKind): string {
    return ANIMAL_OPTIONS.find((a) => a.id === animal)?.label ?? animal;
  }

  setSoloStep(step: SoloSetupStep, animate = true): void {
    const prev = this.soloStep;
    this.soloStep = step;
    if (step !== 'audio') {
      this.soloModeSelect.close();
      this.soloTrackSelect.close();
    }

    this.soloSkaterPlate.classList.remove('step-slide-left', 'step-slide-right');
    this.soloAudioPlate.classList.remove('step-slide-left', 'step-slide-right');

    const showSkater = step === 'skater';
    this.soloSkaterPlate.classList.toggle('hidden', !showSkater);
    this.soloAudioPlate.classList.toggle('hidden', showSkater);

    if (animate && prev !== step) {
      const activeEl = showSkater ? this.soloSkaterPlate : this.soloAudioPlate;
      const animClass = showSkater ? 'step-slide-left' : 'step-slide-right';
      // Force reflow so animation replays cleanly every time
      void activeEl.offsetWidth;
      activeEl.classList.add(animClass);
    }
  }

  private createAnimalPicker(
    initialAnimal: AnimalKind,
    onSelect: (animal: AnimalKind) => void
  ): HTMLDivElement {
    const grid = document.createElement('div');
    grid.className = 'skater-roster-grid';

    for (const opt of ANIMAL_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `skater-tile compact${opt.id === initialAnimal ? ' selected' : ''}`;

      const thumb = document.createElement('div');
      thumb.className = 'skater-tile-thumb';
      thumb.append(createAnimalPortraitElement(opt.id, opt.label));

      const nameEl = document.createElement('span');
      nameEl.className = 'skater-tile-name';
      nameEl.textContent = opt.label;

      btn.append(thumb, nameEl);
      btn.addEventListener('click', () => {
        this.setSelectedAnimal(opt.id);
        onSelect(opt.id);
      });
      this.animalButtons.push({ kind: opt.id, el: btn });
      grid.appendChild(btn);
    }

    return grid;
  }

  setSelectedAnimal(animal: AnimalKind): void {
    for (const item of this.animalButtons) {
      item.el.classList.toggle('selected', item.kind === animal);
    }
    const label = this.getAnimalLabel(animal).toUpperCase();
    this.selectedSkaterLabelEl.textContent = label;
    this.soloAudioSkaterBadge.textContent = `SKATER: ${label}`;
  }

  setSelectedAudio(choice: SelectedAudioChoice, detail?: string): void {
    this.liveBtn.classList.toggle('active', choice === 'live');
    this.fileBtn.classList.toggle('active', choice === 'file');

    if (choice === 'builtin') {
      this.soloModeSelect.setValue('builtin');
      this.soloBuiltInWrap.classList.remove('hidden');
      this.soloFileWrap.classList.add('hidden');
      this.soloLiveWrap.classList.add('hidden');
      if (detail) {
        this.soloTrackSelect.setValue(detail);
      }
      this.fileTitleEl.textContent = 'Choose Audio File';
      this.liveTitleEl.textContent = 'Share Tab / System Audio';
    } else if (choice === 'file') {
      this.soloModeSelect.setValue('file');
      this.soloBuiltInWrap.classList.add('hidden');
      this.soloFileWrap.classList.remove('hidden');
      this.soloLiveWrap.classList.add('hidden');
      this.soloTrackSelect.setValue('');
      this.fileTitleEl.textContent = detail ? `File: ${detail}` : 'File Ready';
      this.liveTitleEl.textContent = 'Share Tab / System Audio';
    } else if (choice === 'live') {
      this.soloModeSelect.setValue('live');
      this.soloBuiltInWrap.classList.add('hidden');
      this.soloFileWrap.classList.add('hidden');
      this.soloLiveWrap.classList.remove('hidden');
      this.soloTrackSelect.setValue('');
      this.fileTitleEl.textContent = 'Choose Audio File';
      this.liveTitleEl.textContent = detail
        ? `Sharing: ${detail}`
        : 'Sharing Tab / System Audio (Click to Change)';
    } else {
      this.soloTrackSelect.setValue('');
      this.fileTitleEl.textContent = 'Choose Audio File';
      this.liveTitleEl.textContent = 'Share Tab / System Audio';
    }

    this.playBtn.disabled = choice === 'none';
  }

  private setSfxMuted(muted: boolean): void {
    this.sfxMuted = muted;
    this.homeSfxBtn.setAttribute('aria-pressed', String(!muted));
    this.homeSfxEqBars.classList.toggle('paused', muted);
    this.homeSfxIconEl.textContent = muted ? 'volume_off' : 'volume_up';
    this.homeSfxIconEl.style.color = muted
      ? 'var(--on-surface-variant)'
      : 'var(--secondary)';
    this.homeSfxLabelEl.textContent = muted ? 'SFX Off' : 'SFX';
    this.settingsSfxOffBtn?.classList.toggle('active', muted);
    this.settingsSfxOnBtn?.classList.toggle('active', !muted);
  }

  private createSettingsControls(
    initial: TuningState,
    callbacks: HudCallbacks
  ): HTMLDivElement {
    const list = document.createElement('div');
    list.className = 'settings-toggle-list';

    // Sound Effects (Skating & Orb SFX)
    const sfxRow = document.createElement('div');
    sfxRow.className = 'setting-toggle-row';
    const sfxLabel = document.createElement('span');
    sfxLabel.className = 'setting-row-label';
    sfxLabel.textContent = 'Sound Effects (SFX)';
    const sfxSeg = document.createElement('div');
    sfxSeg.className = 'segmented-toggle';

    const sfxOffBtn = document.createElement('button');
    sfxOffBtn.type = 'button';
    sfxOffBtn.className = `seg-btn${this.sfxMuted ? ' active' : ''}`;
    sfxOffBtn.textContent = 'OFF';

    const sfxOnBtn = document.createElement('button');
    sfxOnBtn.type = 'button';
    sfxOnBtn.className = `seg-btn${!this.sfxMuted ? ' active' : ''}`;
    sfxOnBtn.textContent = 'ON';

    this.settingsSfxOffBtn = sfxOffBtn;
    this.settingsSfxOnBtn = sfxOnBtn;

    sfxOffBtn.addEventListener('click', () => {
      this.setSfxMuted(true);
      callbacks.onSfxMuteChange(true);
    });
    sfxOnBtn.addEventListener('click', () => {
      this.setSfxMuted(false);
      callbacks.onSfxMuteChange(false);
    });

    sfxSeg.append(sfxOffBtn, sfxOnBtn);
    sfxRow.append(sfxLabel, sfxSeg);
    list.appendChild(sfxRow);

    // Speed Units
    const unitRow = document.createElement('div');
    unitRow.className = 'setting-toggle-row';
    const unitLabel = document.createElement('span');
    unitLabel.className = 'setting-row-label';
    unitLabel.textContent = 'Speed Units';
    const segGroup = document.createElement('div');
    segGroup.className = 'segmented-toggle';

    const mphBtn = document.createElement('button');
    mphBtn.type = 'button';
    mphBtn.className = `seg-btn${initial.speedUnit === 'mph' ? ' active' : ''}`;
    mphBtn.textContent = 'MPH';

    const kmhBtn = document.createElement('button');
    kmhBtn.type = 'button';
    kmhBtn.className = `seg-btn${initial.speedUnit === 'kmh' ? ' active' : ''}`;
    kmhBtn.textContent = 'KM/H';

    const selectUnit = (unit: SpeedUnit) => {
      this.setSpeedUnit(unit);
      mphBtn.classList.toggle('active', unit === 'mph');
      kmhBtn.classList.toggle('active', unit === 'kmh');
      callbacks.onSpeedUnitChange(unit);
    };

    mphBtn.addEventListener('click', () => selectUnit('mph'));
    kmhBtn.addEventListener('click', () => selectUnit('kmh'));

    segGroup.append(mphBtn, kmhBtn);
    unitRow.append(unitLabel, segGroup);
    list.appendChild(unitRow);

    // On-Screen Controls (always locked ON for mobile browsers)
    const onScreenLocked = Boolean(initial.isMobile);
    const onScreenInitOn = onScreenLocked || initial.onScreenControls;
    const onScreenRow = document.createElement('div');
    onScreenRow.className = 'setting-toggle-row';
    const onScreenLabel = document.createElement('span');
    onScreenLabel.className = 'setting-row-label';
    onScreenLabel.textContent = 'On-Screen Controls';
    const onScreenSeg = document.createElement('div');
    onScreenSeg.className = `segmented-toggle${onScreenLocked ? ' locked' : ''}`;
    if (onScreenLocked) {
      onScreenSeg.title = 'Locked on for mobile devices';
      onScreenSeg.setAttribute('aria-disabled', 'true');
    }

    const onScreenOffBtn = document.createElement('button');
    onScreenOffBtn.type = 'button';
    onScreenOffBtn.className = `seg-btn${!onScreenInitOn ? ' active' : ''}`;
    onScreenOffBtn.textContent = 'OFF';
    onScreenOffBtn.disabled = onScreenLocked;

    const onScreenOnBtn = document.createElement('button');
    onScreenOnBtn.type = 'button';
    onScreenOnBtn.className = `seg-btn${onScreenInitOn ? ' active' : ''}`;
    onScreenOnBtn.disabled = onScreenLocked;
    if (onScreenLocked) {
      onScreenOnBtn.append(
        createMaterialIcon('lock', 'seg-lock-icon'),
        document.createTextNode('ON')
      );
    } else {
      onScreenOnBtn.textContent = 'ON';
    }

    const selectOnScreen = (enabled: boolean) => {
      if (onScreenLocked) return;
      onScreenOffBtn.classList.toggle('active', !enabled);
      onScreenOnBtn.classList.toggle('active', enabled);
      this.setOnScreenControlsEnabled(enabled);
      callbacks.onOnScreenControlsChange(enabled);
    };

    onScreenOffBtn.addEventListener('click', () => selectOnScreen(false));
    onScreenOnBtn.addEventListener('click', () => selectOnScreen(true));

    onScreenSeg.append(onScreenOffBtn, onScreenOnBtn);
    onScreenRow.append(onScreenLabel, onScreenSeg);
    list.appendChild(onScreenRow);

    // Fullscreen (F) — desktop only (hidden on mobile browsers)
    if (!initial.isMobile) {
      const fsRow = document.createElement('div');
      fsRow.className = 'setting-toggle-row';
      const fsLabel = document.createElement('span');
      fsLabel.className = 'setting-row-label';
      fsLabel.textContent = 'Fullscreen (F)';
      const fsSeg = document.createElement('div');
      fsSeg.className = 'segmented-toggle';

      const fsOffBtn = document.createElement('button');
      fsOffBtn.type = 'button';
      fsOffBtn.className = `seg-btn${!document.fullscreenElement ? ' active' : ''}`;
      fsOffBtn.textContent = 'OFF';

      const fsOnBtn = document.createElement('button');
      fsOnBtn.type = 'button';
      fsOnBtn.className = `seg-btn${document.fullscreenElement ? ' active' : ''}`;
      fsOnBtn.textContent = 'ON';

      const syncFsState = () => {
        const isFs = Boolean(document.fullscreenElement);
        fsOffBtn.classList.toggle('active', !isFs);
        fsOnBtn.classList.toggle('active', isFs);
      };

      fsOffBtn.addEventListener('click', () => {
        if (document.fullscreenElement) {
          callbacks.onToggleFullscreen();
        }
      });
      fsOnBtn.addEventListener('click', () => {
        if (!document.fullscreenElement) {
          callbacks.onToggleFullscreen();
        }
      });
      document.addEventListener('fullscreenchange', syncFsState);

      fsSeg.append(fsOffBtn, fsOnBtn);
      fsRow.append(fsLabel, fsSeg);
      list.appendChild(fsRow);
    }

    return list;
  }

  openMenuSettings(): void {
    this.menuSettingsOpen = true;
    this.configureSettingsModal('menu');
    this.pauseOverlay.classList.remove('hidden');
    this.refreshOnScreenControlsVisibility();
  }

  closeMenuSettings(): void {
    if (!this.menuSettingsOpen) return;
    this.menuSettingsOpen = false;
    this.pauseOverlay.classList.add('hidden');
    this.refreshOnScreenControlsVisibility();
  }

  isMenuSettingsOpen(): boolean {
    return this.menuSettingsOpen;
  }

  setSpeedUnit(unit: SpeedUnit): void {
    this.speedUnit = unit;
    this.speedUnitEl.textContent = unit === 'mph' ? 'MPH' : 'KM/H';
    const mult = unit === 'mph' ? 2.236936 : 3.6;
    this.speedValueEl.textContent = String(Math.round(this.lastSpeedMps * mult));
  }

  setMode(mode: HudMode): void {
    this.currentHudMode = mode;
    this.menuSettingsOpen = false;
    this.mpSettingsModalOpen = false;
    if (mode !== 'solo') {
      this.soloModeSelect.close();
      this.soloTrackSelect.close();
    }
    this.homeOverlay.classList.toggle('hidden', mode !== 'home');
    this.startOverlay.classList.toggle('hidden', mode !== 'solo');
    this.pauseOverlay.classList.toggle('hidden', mode !== 'paused');

    if (mode === 'paused') {
      this.configureSettingsModal('solo_pause');
    }

    const inGame = mode === 'playing' || mode === 'paused';
    this.spectrumHud.classList.toggle('hidden', !inGame);
    this.speedHud.classList.toggle('hidden', !inGame);
    this.orbTrayWrap.classList.toggle('hidden', !inGame);
    this.topRightEl.style.display = inGame ? 'flex' : 'none';
    this.refreshOnScreenControlsVisibility();
    if (!inGame) {
      this.spectrumSmoothed.fill(0);
      this.spectrumPulse.fill(0);
      this.spectrumPeakLevels.fill(0);
      this.spectrumPeakHoldTimers.fill(0);
      this.spectrumSharedPeak = SPECTRUM_PEAK_FLOOR;
      for (let i = 0; i < 7; i++) {
        this.spectrumCols[i]?.classList.remove('sustained', 'riding');
        if (this.spectrumPeaks[i]) {
          this.spectrumPeaks[i].style.opacity = '0';
        }
      }
    }
  }

  setMultiplayerSettingsOpen(open: boolean, isHost = false): void {
    this.menuSettingsOpen = false;
    this.mpSettingsModalOpen = open;
    this.configureSettingsModal(isHost ? 'mp_host_settings' : 'mp_guest_settings');
    this.pauseOverlay.classList.toggle('hidden', !open);
    this.refreshOnScreenControlsVisibility();
  }

  private configureSettingsModal(ctx: SettingsContext): void {
    if (ctx === 'menu') {
      this.pauseTitleEl.textContent = 'SETTINGS';
      this.pauseCloseBtn.setAttribute('aria-label', 'Close settings');
      this.pauseCloseBtn.title = 'Close';
      this.pauseResetRaceBtn.style.display = 'none';
      this.pauseResumeBtn.style.display = 'none';
      this.pauseExitHomeBtn.style.display = 'none';
    } else if (ctx === 'mp_host_settings') {
      this.pauseTitleEl.textContent = 'SETTINGS';
      this.pauseCloseBtn.setAttribute('aria-label', 'Resume game');
      this.pauseCloseBtn.title = 'Resume';
      this.pauseResetRaceBtn.style.display = '';
      this.pauseResumeBtn.style.display = '';
      this.pauseExitHomeBtn.style.display = '';
    } else if (ctx === 'mp_guest_settings') {
      this.pauseTitleEl.textContent = 'SETTINGS';
      this.pauseCloseBtn.setAttribute('aria-label', 'Resume game');
      this.pauseCloseBtn.title = 'Resume';
      this.pauseResetRaceBtn.style.display = 'none';
      this.pauseResumeBtn.style.display = '';
      this.pauseExitHomeBtn.style.display = '';
    } else {
      this.pauseTitleEl.textContent = 'SETTINGS';
      this.pauseCloseBtn.setAttribute('aria-label', 'Resume game');
      this.pauseCloseBtn.title = 'Resume';
      this.pauseResetRaceBtn.style.display = 'none';
      this.pauseResumeBtn.style.display = '';
      this.pauseExitHomeBtn.style.display = '';
    }
  }

  showWarning(msg: string): void {
    this.warningEl.textContent = msg;
    this.warningEl.classList.add('visible');
  }

  clearWarning(): void {
    this.warningEl.textContent = '';
    this.warningEl.classList.remove('visible');
  }

  setDropHighlight(active: boolean): void {
    this.dropBanner.classList.toggle('active', active);
  }

  update(
    skater: SkaterState,
    bandLevels?: readonly number[],
    triggeredBands?: readonly number[],
    bandSustained?: readonly boolean[],
    dt = 1 / 60
  ): void {
    // Update bottom-left 7-color audio spectrum bar with adaptive soft-knee headroom
    if (bandLevels) {
      const safeDt = Math.max(0.001, Math.min(0.1, dt));
      const weighted = new Float32Array(7);
      let maxWeighted = 0;
      for (let i = 0; i < 7; i++) {
        const w = Math.max(0, (bandLevels[i] ?? 0) - 0.02) * SPECTRUM_TILT_WEIGHTS[i];
        weighted[i] = w;
        if (w > maxWeighted) maxWeighted = w;
      }

      // Shared slow-decaying song peak preserves bass-to-treble tonal balance while lifting quiet tracks
      const peakDecay = Math.exp(-safeDt / 3.5);
      this.spectrumSharedPeak = Math.max(
        SPECTRUM_PEAK_FLOOR,
        maxWeighted,
        this.spectrumSharedPeak * peakDecay
      );

      const attackAlpha = 1 - Math.exp(-safeDt * 42);
      const releaseAlpha = 1 - Math.exp(-safeDt * 7.5);
      const pulseDecay = 4.6 * safeDt;

      for (let i = 0; i < 7; i++) {
        const normalized = weighted[i] / this.spectrumSharedPeak;
        const target = applySoftKneeHeadroom(normalized);
        const cur = this.spectrumSmoothed[i];
        const alpha = target > cur ? attackAlpha : releaseAlpha;
        const next = cur + (target - cur) * alpha;
        this.spectrumSmoothed[i] = next;

        const isTriggered =
          triggeredBands !== undefined && triggeredBands.includes(i);
        if (isTriggered) {
          this.spectrumPulse[i] = 1;
        } else {
          this.spectrumPulse[i] = Math.max(0, this.spectrumPulse[i] - pulseDecay);
        }

        const level = Math.max(
          0.08,
          Math.min(1, applySoftKneeHeadroom(normalized + this.spectrumPulse[i] * 0.24))
        );
        const displayLevel = Math.max(0.08, Math.min(1, next + this.spectrumPulse[i] * 0.14));
        this.spectrumFills[i].style.transform = `scaleY(${displayLevel.toFixed(3)})`;

        // Floating peak-hold cap snaps up on beats/peaks, holds briefly, then glides down
        const peakCandidate = isTriggered ? Math.max(level, displayLevel + 0.08) : displayLevel;
        if (peakCandidate >= this.spectrumPeakLevels[i]) {
          this.spectrumPeakLevels[i] = Math.min(1, peakCandidate);
          this.spectrumPeakHoldTimers[i] = 0.18;
        } else if (this.spectrumPeakHoldTimers[i] > 0) {
          this.spectrumPeakHoldTimers[i] = Math.max(0, this.spectrumPeakHoldTimers[i] - safeDt);
        } else {
          this.spectrumPeakLevels[i] = Math.max(
            displayLevel,
            this.spectrumPeakLevels[i] - 0.58 * safeDt
          );
        }

        const peakEl = this.spectrumPeaks[i];
        const peakVal = this.spectrumPeakLevels[i];
        if (peakVal > 0.14) {
          const pct = Math.min(96, Math.max(6, peakVal * 100 - 3));
          peakEl.style.bottom = `${pct.toFixed(1)}%`;
          peakEl.style.opacity = isTriggered || this.spectrumPulse[i] > 0.2 ? '1' : '0.78';
        } else {
          peakEl.style.opacity = '0';
        }

        const isSustained = Boolean(bandSustained?.[i]);
        const isRidingBand = skater.onActiveRibbon && skater.activeRibbonBand === i;
        this.spectrumCols[i].classList.toggle('sustained', isSustained);
        this.spectrumCols[i].classList.toggle('riding', isRidingBand);
        this.spectrumDots[i].classList.toggle(
          'hot',
          isSustained || isRidingBand || this.spectrumPulse[i] > 0.25 || next > 0.58
        );
      }
    }

    this.lastSpeedMps = skater.speed;
    const mult = this.speedUnit === 'mph' ? 2.236936 : 3.6;
    this.speedValueEl.textContent = String(Math.round(skater.speed * mult));

    if (skater.activeCombo !== 'none' && skater.comboLevel > 0) {
      const isMax = skater.comboLevel >= MAX_COMBO_LEVEL;
      const levelText = isMax ? 'MAX' : String(skater.comboLevel);
      this.speedComboEl.classList.remove('hidden');
      this.speedComboEl.classList.toggle('is-max', isMax);

      if (skater.activeCombo === 'ultimate') {
        this.speedComboEl.textContent = `RAINBOW ${levelText}`;
        this.speedComboEl.classList.add('rainbow');
        this.speedComboEl.style.color = '';
        this.speedComboEl.style.borderColor = '';
      } else {
        const band = RAINBOW_BANDS[skater.activeComboBand];
        const colorName = band?.colorName ?? 'COMBO';
        this.speedComboEl.textContent = `${colorName} ${levelText}`;
        this.speedComboEl.classList.remove('rainbow');
        this.speedComboEl.style.color = band?.cssColor ?? '#e2e2e9';
        this.speedComboEl.style.borderColor = band?.cssColor ?? '';
      }
    } else {
      this.speedComboEl.classList.add('hidden');
      this.speedComboEl.classList.remove('rainbow', 'is-max');
    }

    const orbs = skater.collectedOrbs;
    const isShielded =
      skater.activeCombo !== 'none' && skater.comboShieldTimer > 0;
    const isLiveCombo =
      skater.activeCombo !== 'none' && skater.comboShieldTimer <= 0;

    this.orbTrayEl.classList.toggle('shielded', isShielded);
    this.orbTrayEl.classList.toggle('combo-live', isLiveCombo);

    if (isShielded) {
      let fireCss = '#ff7a14';
      if (skater.activeCombo === 'same_color' && skater.activeComboBand >= 0) {
        fireCss = RAINBOW_BANDS[skater.activeComboBand]?.cssColor ?? '#ff7a14';
      } else if (skater.activeCombo === 'ultimate') {
        const idx = Math.floor((performance.now() * 0.001 * 2.2) % 7);
        fireCss = RAINBOW_BANDS[idx]?.cssColor ?? '#ff7a14';
      }
      const shieldFrac =
        skater.comboShieldDuration > 0
          ? Math.max(
              0,
              Math.min(1, skater.comboShieldTimer / skater.comboShieldDuration)
            )
          : 0;
      this.orbTrayEl.style.setProperty('--fire-color', fireCss);
      this.orbTrayEl.style.borderColor = '';
      this.orbMeterFillEl.style.width = `${(shieldFrac * 100).toFixed(2)}%`;
      this.orbMeterFillEl.style.opacity = '1';
      this.orbTrayEl.classList.toggle('shield-low', shieldFrac < 0.2);
    } else if (isLiveCombo && skater.activeCombo === 'same_color') {
      const b = RAINBOW_BANDS[skater.activeComboBand];
      this.orbTrayEl.style.borderColor = b ? b.cssColor : '';
      this.orbMeterFillEl.style.width = '0%';
      this.orbMeterFillEl.style.opacity = '0';
      this.orbTrayEl.classList.remove('shield-low');
    } else {
      this.orbTrayEl.style.borderColor = '';
      this.orbMeterFillEl.style.width = '0%';
      this.orbMeterFillEl.style.opacity = '0';
      this.orbTrayEl.classList.remove('shield-low');
    }

    for (let i = 0; i < 7; i++) {
      const slot = this.orbSlots[i];
      const inCombo = skater.activeCombo !== 'none' && orbs.length === 7;
      const isNextTarget = inCombo && i === skater.comboProgressIndex;
      const isAlreadyRepeated = inCombo && i < skater.comboProgressIndex;

      slot.classList.toggle('next-match', isNextTarget);
      slot.classList.toggle('progress-done', isAlreadyRepeated);

      if (i < orbs.length) {
        const band = RAINBOW_BANDS[orbs[i]];
        slot.classList.add('filled');
        slot.style.background = `radial-gradient(circle at 38% 35%, #ffffff 8%, ${band.pastelCss} 38%, ${band.cssColor} 84%)`;
        slot.style.borderColor = band.cssColor;
        slot.style.boxShadow = `0 0 12px ${band.glowCss}`;
      } else {
        slot.classList.remove('filled');
        slot.style.background = '';
        slot.style.borderColor = '';
        slot.style.boxShadow = '';
      }
    }
  }
}
