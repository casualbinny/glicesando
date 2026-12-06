import { BUILT_IN_TRACKS } from '../audio/audioSourceManager';
import { RAINBOW_BANDS } from '../audio/BandPalette';
import { LeaderboardEntry } from '../game/RemoteSkaterManager';
import { ANIMAL_OPTIONS, AnimalKind } from '../game/SkaterAvatar';
import {
  GamePhase,
  MAX_PLAYERS,
  PlayerInfo,
  ROOM_ID_LENGTH,
  generateWinterName,
  normalizeRoomId,
  sanitizeDisplayName,
} from '../net/protocol';
import { createAnimalPortraitElement } from './AnimalAvatars';
import { SlateDropdown } from './SlateDropdown';

export interface PrivateRoomView {
  roomId: string;
  selfPeerId: string;
  isHost: boolean;
  phase: GamePhase;
  maxPlayers: number;
  players: readonly PlayerInfo[];
  audioSourceLabel: string;
  hasActiveAudioSource: boolean;
}

export type HostPickerMode = 'builtin' | 'file' | 'display';

interface HostAudioPickerControl {
  root: HTMLDivElement;
  modeSelect: SlateDropdown;
  builtinWrap: HTMLDivElement;
  trackSelect: SlateDropdown;
  fileWrap: HTMLDivElement;
  fileBtn: HTMLButtonElement;
  fileBtnTitle: HTMLSpanElement;
  displayWrap: HTMLDivElement;
  displayBtn: HTMLButtonElement;
  displayBtnTitle: HTMLSpanElement;
}

export interface LobbyCallbacks {
  onCreateRoom: (name: string) => void;
  onJoinRoom: (roomId: string, name: string) => void;
  onLeaveRoom: () => void;
  onBackToHome: () => void;
  onSelectBuiltInTrack: (trackId: string) => void;
  onSelectLocalFile: (file: File) => void;
  onSelectMicrophone?: () => void;
  onShareDisplayAudio: () => void;
  onUnlockGuestAudio: () => void;
  onToggleReady: (ready: boolean) => void;
  onJoinInProgressRace: () => void;
  onSetMaxPlayers: (maxPlayers: number) => void;
  onKickPlayer: (peerId: string) => void;
  onStartRun: () => void;
  onResumeRun: () => void;
  onResetRace: () => void;
  onSelectAnimal: (animal: AnimalKind) => void;
}

const STORAGE_NAME_KEY = 'glicesando_player_name';

function loadSavedName(): string {
  try {
    const saved = window.localStorage.getItem(STORAGE_NAME_KEY);
    if (saved && saved.trim().length > 0 && !/^Skater\d{3}$/.test(saved.trim())) {
      return sanitizeDisplayName(saved);
    }
  } catch {
    // ignore storage errors
  }
  return generateWinterName();
}

function saveName(name: string): void {
  try {
    window.localStorage.setItem(STORAGE_NAME_KEY, name);
  } catch {
    // ignore
  }
}

function createMaterialIcon(name: string, extraClass = ''): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `material-symbols-outlined${extraClass ? ` ${extraClass}` : ''}`;
  span.setAttribute('aria-hidden', 'true');
  span.textContent = name;
  return span;
}

interface LobbyAnimalCardItem {
  kind: AnimalKind;
  cardEl: HTMLDivElement;
  thumbEl: HTMLDivElement;
  badgeGroupEl: HTMLDivElement;
  initialEl: HTMLSpanElement;
  statusEl: HTMLSpanElement;
  statusIconEl: HTMLSpanElement;
  kickBtnEl: HTMLButtonElement;
  ownerId: string | null;
  isSelfOwned: boolean;
}

export interface RankedLeaderboardRow {
  rank: number;
  entry: LeaderboardEntry;
}

/**
 * Selects compact mobile leaderboard entries (at most 2 rows):
 * - Always includes #1 (the leader).
 * - Includes the local player's actual row (preserving true rank), OR if the
 *   local player is #1, includes #2 when present.
 */
export function selectCompactLeaderboardEntries(
  leaderboard: readonly LeaderboardEntry[]
): RankedLeaderboardRow[] {
  if (leaderboard.length === 0) return [];
  const rows: RankedLeaderboardRow[] = [{ rank: 1, entry: leaderboard[0] }];
  if (leaderboard.length === 1) return rows;

  const selfIdx = leaderboard.findIndex((e) => e.isSelf);
  if (selfIdx > 0) {
    rows.push({ rank: selfIdx + 1, entry: leaderboard[selfIdx] });
  } else {
    rows.push({ rank: 2, entry: leaderboard[1] });
  }
  return rows;
}

export class LobbyOverlay {
  private readonly root: HTMLDivElement;
  private readonly backdrop: HTMLDivElement;

  // Entry view (PRIVATE ROOM)
  private readonly entrySection: HTMLDivElement;
  private readonly nameInput: HTMLInputElement;
  private readonly entryAudioBadgeEl: HTMLSpanElement;
  private readonly entryAudioTextEl: HTMLSpanElement;
  private readonly createRoomBtn: HTMLButtonElement;
  private readonly createRoomBtnLabelEl: HTMLSpanElement;
  private readonly roomTokenInput: HTMLInputElement;
  private readonly joinRoomBtn: HTMLButtonElement;
  private readonly joinRoomBtnLabelEl: HTMLSpanElement;
  private readonly entryErrorEl: HTMLDivElement;
  private preselectedHostAudio = false;

  // Invite Link Join view (PRIVATE INVITE)
  private readonly inviteSection: HTMLDivElement;
  private readonly inviteRoomPill: HTMLSpanElement;
  private readonly inviteNameInput: HTMLInputElement;
  private readonly inviteJoinBtn: HTMLButtonElement;
  private readonly inviteJoinBtnLabelEl: HTMLSpanElement;
  private readonly inviteErrorEl: HTMLDivElement;
  private inviteRoomId = '';

  // Room Lobby view (Single-screen Party Roster)
  private readonly roomSection: HTMLDivElement;
  private readonly roomCodeBadge: HTMLSpanElement;
  private readonly maxDecBtn: HTMLButtonElement;
  private readonly playersCountEl: HTMLSpanElement;
  private readonly maxIncBtn: HTMLButtonElement;
  private readonly copyLinkBtn: HTMLButtonElement;
  private readonly copyLinkLabelEl: HTMLSpanElement;
  private readonly rosterPlate: HTMLElement;
  private readonly rosterTagEl: HTMLSpanElement;
  private readonly rosterStatusBadgeEl: HTMLSpanElement;
  private readonly readyWaitingNoteEl: HTMLSpanElement;

  // Host inline audio-swap drawer + Guest autoplay unlock panel
  private readonly hostAudioDrawer: HTMLDivElement;
  private hostAudioDrawerOpen = false;
  private readonly hostPickers: HostAudioPickerControl[] = [];
  private selectedPickerMode: HostPickerMode = 'builtin';
  private selectedBuiltInTrackId = '';
  private selectedFileName = '';
  private displayAudioActive = false;
  private readonly localFileInput: HTMLInputElement;
  private readonly guestAudioWrap: HTMLDivElement;
  private readonly guestSourceLabelEl: HTMLSpanElement;
  private readonly guestUnlockBtn: HTMLButtonElement;
  private readonly lobbyAudioLevelFill: HTMLDivElement;

  private readonly guestControlsEl: HTMLDivElement;
  private readonly readyBtn: HTMLButtonElement;
  private readonly readyBtnLabelEl: HTMLSpanElement;
  private readonly hostControlsEl: HTMLDivElement;
  private readonly switchAudioQuickBtn: HTMLButtonElement;
  private readonly startRunBtn: HTMLButtonElement;
  private readonly roomErrorEl: HTMLDivElement;

  // Pause / Audio-Ended Modal (mid-run pause + Host audio swap)
  private readonly pauseModal: HTMLDivElement;
  private readonly pauseTitleEl: HTMLHeadingElement;
  private readonly pauseMessageEl: HTMLParagraphElement;
  private readonly pauseHostSourcesEl: HTMLDivElement;
  private readonly pauseResetRaceBtn: HTMLButtonElement;
  private readonly pauseResumeBtn: HTMLButtonElement;

  // Connection status banner
  private readonly connectingBannerEl: HTMLDivElement;
  private wakeHintTimer: ReturnType<typeof setTimeout> | null = null;

  // Countdown overlay
  private readonly countdownOverlay: HTMLDivElement;
  private readonly countdownNumEl: HTMLDivElement;

  // In-game multiplayer HUD pills & live leaderboard
  private readonly inGameLeftHud: HTMLDivElement;
  private readonly inGameRoomPill: HTMLDivElement;
  private readonly inGameCodeEl: HTMLSpanElement;
  private readonly inGameCountEl: HTMLSpanElement;
  private readonly leaderboardCard: HTMLDivElement;
  private readonly leaderboardRows: Array<{
    rowEl: HTMLDivElement;
    rankEl: HTMLSpanElement;
    badgeEl: HTMLSpanElement;
    nameEl: HTMLSpanElement;
    gapEl: HTMLSpanElement;
  }> = [];
  private lastLeaderboardSig = '';

  private readonly animalCards: LobbyAnimalCardItem[] = [];
  private readonly callbacks: LobbyCallbacks;
  private readonly isMobileDevice: boolean;

  private currentRoom: PrivateRoomView | null = null;
  private localAudioReady = false;
  private guestAutoplayBlocked = false;
  private guestHasRemoteAudio = false;

  constructor(
    container: HTMLElement,
    initialAnimal: AnimalKind,
    callbacks: LobbyCallbacks,
    isMobile = false
  ) {
    this.callbacks = callbacks;
    this.isMobileDevice = isMobile;

    this.root = document.createElement('div');
    this.root.className = 'lobby-root';

    this.localFileInput = document.createElement('input');
    this.localFileInput.type = 'file';
    this.localFileInput.accept = 'audio/*,.mp3,.wav,.ogg,.flac,.m4a';
    this.localFileInput.style.display = 'none';
    this.localFileInput.addEventListener('change', () => {
      const f = this.localFileInput.files?.[0];
      if (f) {
        this.selectedPickerMode = 'file';
        this.selectedFileName = f.name;
        this.displayAudioActive = false;
        this.syncHostPickers();
        callbacks.onSelectLocalFile(f);
      }
      this.localFileInput.value = '';
    });
    this.root.appendChild(this.localFileInput);

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'stage-overlay scrim-setup interactive hidden';

    // =========================================================================
    // VIEW 1: PRIVATE ROOM ENTRY
    // =========================================================================
    this.entrySection = document.createElement('div');
    this.entrySection.className = 'stage-overlay';
    this.entrySection.style.position = 'relative';
    this.entrySection.style.flex = '1';

    const entryHeader = document.createElement('header');
    entryHeader.className = 'stage-header';

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'btn-pill-ghost uppercase';
    const backIcon = createMaterialIcon('arrow_back', 'icon-md');
    backIcon.style.color = 'var(--secondary)';
    const backText = document.createElement('span');
    backText.textContent = 'Home';
    backBtn.append(backIcon, backText);
    backBtn.addEventListener('click', () => callbacks.onBackToHome());

    const entryTitle = document.createElement('h1');
    entryTitle.className = 'page-headline';
    entryTitle.textContent = 'PRIVATE ROOM';

    const entrySpacer = document.createElement('div');
    entrySpacer.style.width = '88px';
    entryHeader.append(backBtn, entryTitle, entrySpacer);

    const entryMain = document.createElement('main');
    entryMain.className = 'stage-main';

    // Skater Callsign Plate
    const callsignPlate = document.createElement('section');
    callsignPlate.className = 'slate-plate';
    const callsignRow = document.createElement('div');
    callsignRow.className = 'callsign-row';

    const nameLabel = document.createElement('label');
    nameLabel.className = 'mono-tag frost';
    nameLabel.htmlFor = 'partyDisplayName';
    nameLabel.textContent = 'SKATER NAME';

    this.nameInput = document.createElement('input');
    this.nameInput.id = 'partyDisplayName';
    this.nameInput.type = 'text';
    this.nameInput.className = 'slate-input callsign-input';
    this.nameInput.maxLength = 24;
    this.nameInput.placeholder = 'Your skater name';
    this.nameInput.value = loadSavedName();
    this.nameInput.addEventListener('change', () => {
      const raw = this.nameInput.value.trim();
      const cleaned = raw.length > 0 ? sanitizeDisplayName(raw) : generateWinterName();
      this.nameInput.value = cleaned;
      saveName(cleaned);
    });

    callsignRow.append(nameLabel, this.nameInput);
    callsignPlate.append(callsignRow);

    // Host vs Join 2-Col Split
    const splitGrid = document.createElement('section');
    splitGrid.className = 'two-col-grid lg-gap';

    // Host Private Room Plate (Host picks neutral audio source before creating room)
    const hostCard = document.createElement('article');
    hostCard.className = 'slate-plate rim-crimson';
    hostCard.style.justifyContent = 'space-between';

    const hostTop = document.createElement('div');
    hostTop.style.display = 'flex';
    hostTop.style.flexDirection = 'column';
    hostTop.style.gap = 'var(--gutter-sm)';

    const hostHeadRow = document.createElement('div');
    hostHeadRow.className = 'plate-header-row';
    const hostHeading = document.createElement('h2');
    hostHeading.className = 'plate-headline';
    hostHeading.textContent = 'HOST PRIVATE ROOM';

    this.entryAudioBadgeEl = document.createElement('span');
    this.entryAudioBadgeEl.className = 'badge-audio-status';
    const entryDot = document.createElement('span');
    entryDot.className = 'status-dot';
    entryDot.setAttribute('aria-hidden', 'true');
    this.entryAudioTextEl = document.createElement('span');
    this.entryAudioTextEl.textContent = 'Pick audio first';
    this.entryAudioBadgeEl.append(entryDot, this.entryAudioTextEl);
    hostHeadRow.append(hostHeading, this.entryAudioBadgeEl);

    const entryPicker = this.createHostAudioPicker('entry');
    hostTop.append(hostHeadRow, entryPicker.root);

    this.createRoomBtn = document.createElement('button');
    this.createRoomBtn.type = 'button';
    this.createRoomBtn.className = 'btn-arcade btn-arcade-primary';
    this.createRoomBtn.style.width = '100%';
    this.createRoomBtn.disabled = true;
    this.createRoomBtn.append(createMaterialIcon('add_circle', 'icon-md'));
    this.createRoomBtnLabelEl = document.createElement('span');
    this.createRoomBtnLabelEl.textContent = 'PICK AUDIO TO CREATE ROOM';
    this.createRoomBtn.append(this.createRoomBtnLabelEl);
    this.createRoomBtn.addEventListener('click', () => {
      this.clearError();
      if (!this.preselectedHostAudio) {
        this.showError('Select an audio source before creating a private room.');
        return;
      }
      const raw = this.nameInput.value.trim();
      const name = raw.length > 0 ? sanitizeDisplayName(raw) : generateWinterName();
      this.nameInput.value = name;
      saveName(name);
      callbacks.onCreateRoom(name);
    });

    hostCard.append(hostTop, this.createRoomBtn);

    // Join Private Room Plate
    const joinCard = document.createElement('article');
    joinCard.className = 'slate-plate rim-ice';
    joinCard.style.justifyContent = 'space-between';

    const joinTop = document.createElement('div');
    joinTop.style.display = 'flex';
    joinTop.style.flexDirection = 'column';
    joinTop.style.gap = 'var(--gutter-md)';

    const joinHeading = document.createElement('h2');
    joinHeading.className = 'plate-headline';
    joinHeading.textContent = 'JOIN PRIVATE ROOM';

    const tokenField = document.createElement('div');
    tokenField.className = 'field-group';
    const tokenLabel = document.createElement('label');
    tokenLabel.className = 'mono-tag muted';
    tokenLabel.htmlFor = 'partyRoomToken';
    tokenLabel.textContent = '4-LETTER CODE';

    this.roomTokenInput = document.createElement('input');
    this.roomTokenInput.id = 'partyRoomToken';
    this.roomTokenInput.type = 'text';
    this.roomTokenInput.required = true;
    this.roomTokenInput.className = 'slate-input code-input';
    this.roomTokenInput.maxLength = ROOM_ID_LENGTH;
    this.roomTokenInput.placeholder = 'ABCD';
    this.roomTokenInput.addEventListener('input', () => {
      this.roomTokenInput.value = normalizeRoomId(this.roomTokenInput.value);
    });
    tokenField.append(tokenLabel, this.roomTokenInput);
    joinTop.append(joinHeading, tokenField);

    const submitJoinRoom = () => {
      this.clearError();
      const raw = this.nameInput.value.trim();
      const name = raw.length > 0 ? sanitizeDisplayName(raw) : generateWinterName();
      this.nameInput.value = name;
      saveName(name);
      const token = normalizeRoomId(this.roomTokenInput.value);
      if (token.length !== ROOM_ID_LENGTH) {
        this.showError('Enter a 4-letter room code (e.g. ABCD).');
        return;
      }
      this.setJoiningPending(true);
      callbacks.onJoinRoom(token, name);
    };

    this.roomTokenInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitJoinRoom();
      }
    });

    this.joinRoomBtn = document.createElement('button');
    this.joinRoomBtn.type = 'button';
    this.joinRoomBtn.className = 'btn-arcade btn-arcade-secondary';
    this.joinRoomBtn.style.width = '100%';
    this.joinRoomBtn.append(createMaterialIcon('login', 'icon-md'));
    this.joinRoomBtnLabelEl = document.createElement('span');
    this.joinRoomBtnLabelEl.textContent = 'JOIN ROOM';
    this.joinRoomBtn.append(this.joinRoomBtnLabelEl);
    this.joinRoomBtn.addEventListener('click', submitJoinRoom);

    joinCard.append(joinTop, this.joinRoomBtn);
    splitGrid.append(hostCard, joinCard);

    this.entryErrorEl = document.createElement('div');
    this.entryErrorEl.className = 'inline-warning';

    entryMain.append(callsignPlate, splitGrid, this.entryErrorEl);

    const entryFooterSpacer = document.createElement('div');
    entryFooterSpacer.className = 'stage-spacer';
    this.entrySection.append(entryHeader, entryMain, entryFooterSpacer);

    // =========================================================================
    // VIEW 2: PRIVATE INVITE LINK VIEW
    // =========================================================================
    this.inviteSection = document.createElement('div');
    this.inviteSection.className = 'stage-overlay hidden';
    this.inviteSection.style.position = 'relative';
    this.inviteSection.style.flex = '1';

    const inviteHeader = document.createElement('header');
    inviteHeader.className = 'stage-header';

    const inviteBackBtn = document.createElement('button');
    inviteBackBtn.type = 'button';
    inviteBackBtn.className = 'btn-pill-ghost uppercase';
    const invBackIcon = createMaterialIcon('arrow_back', 'icon-md');
    invBackIcon.style.color = 'var(--secondary)';
    const invBackText = document.createElement('span');
    invBackText.textContent = 'Home';
    inviteBackBtn.append(invBackIcon, invBackText);
    inviteBackBtn.addEventListener('click', () => callbacks.onBackToHome());

    const inviteTitle = document.createElement('h1');
    inviteTitle.className = 'page-headline';
    inviteTitle.textContent = 'PRIVATE INVITE';

    const inviteSpacer = document.createElement('div');
    inviteSpacer.style.width = '88px';
    inviteHeader.append(inviteBackBtn, inviteTitle, inviteSpacer);

    const inviteMain = document.createElement('main');
    inviteMain.className = 'stage-main narrow-main';

    const invitePlate = document.createElement('section');
    invitePlate.className = 'slate-plate rim-ice';
    invitePlate.style.padding = 'var(--gutter-xl)';
    invitePlate.style.gap = 'var(--gutter-lg)';

    const inviteHeaderRow = document.createElement('div');
    inviteHeaderRow.className = 'invite-header-row';

    const inviteHostMeta = document.createElement('div');
    inviteHostMeta.className = 'invite-host-meta';

    const inviteThumb = document.createElement('div');
    inviteThumb.className = 'invite-thumb';
    inviteThumb.append(createAnimalPortraitElement('penguin', 'Host skater'));

    const inviteCopy = document.createElement('div');
    inviteCopy.style.display = 'flex';
    inviteCopy.style.flexDirection = 'column';
    inviteCopy.style.gap = '4px';

    const inviteEyebrow = document.createElement('span');
    inviteEyebrow.className = 'mono-tag frost';
    inviteEyebrow.textContent = 'LIVE STEREO P2P AUDIO';

    const inviteHeading = document.createElement('h2');
    inviteHeading.className = 'plate-headline';
    inviteHeading.textContent = 'INVITED TO SKATE';

    inviteCopy.append(inviteEyebrow, inviteHeading);
    inviteHostMeta.append(inviteThumb, inviteCopy);

    this.inviteRoomPill = document.createElement('span');
    this.inviteRoomPill.className = 'badge-room-code';
    this.inviteRoomPill.textContent = 'PRIVATE ROOM';

    inviteHeaderRow.append(inviteHostMeta, this.inviteRoomPill);

    const inviteNameField = document.createElement('div');
    inviteNameField.className = 'field-group';
    const inviteNameLabel = document.createElement('label');
    inviteNameLabel.className = 'mono-tag muted';
    inviteNameLabel.htmlFor = 'inviteDisplayName';
    inviteNameLabel.textContent = 'SKATER NAME';

    this.inviteNameInput = document.createElement('input');
    this.inviteNameInput.id = 'inviteDisplayName';
    this.inviteNameInput.type = 'text';
    this.inviteNameInput.className = 'slate-input';
    this.inviteNameInput.maxLength = 24;
    this.inviteNameInput.placeholder = 'Your skater name';
    inviteNameField.append(inviteNameLabel, this.inviteNameInput);

    const submitInviteJoin = () => {
      this.clearError();
      const raw = this.inviteNameInput.value.trim();
      if (raw.length === 0) {
        this.showError('Please enter a skater name before joining.');
        this.inviteNameInput.focus();
        return;
      }
      const name = sanitizeDisplayName(raw);
      this.inviteNameInput.value = name;
      this.nameInput.value = name;
      saveName(name);
      this.setJoiningPending(true);
      callbacks.onJoinRoom(this.inviteRoomId, name);
    };

    this.inviteNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitInviteJoin();
      }
    });

    this.inviteJoinBtn = document.createElement('button');
    this.inviteJoinBtn.type = 'button';
    this.inviteJoinBtn.className = 'btn-arcade btn-arcade-secondary btn-arcade-cta-lg';
    this.inviteJoinBtn.style.width = '100%';
    this.inviteJoinBtn.append(createMaterialIcon('login', 'icon-lg'));
    this.inviteJoinBtnLabelEl = document.createElement('span');
    this.inviteJoinBtnLabelEl.textContent = 'JOIN PRIVATE ROOM';
    this.inviteJoinBtn.append(this.inviteJoinBtnLabelEl);
    this.inviteJoinBtn.addEventListener('click', submitInviteJoin);

    this.inviteErrorEl = document.createElement('div');
    this.inviteErrorEl.className = 'inline-warning';

    invitePlate.append(
      inviteHeaderRow,
      inviteNameField,
      this.inviteJoinBtn,
      this.inviteErrorEl
    );
    inviteMain.append(invitePlate);

    const inviteFooterSpacer = document.createElement('div');
    inviteFooterSpacer.className = 'stage-spacer';
    this.inviteSection.append(inviteHeader, inviteMain, inviteFooterSpacer);

    // =========================================================================
    // VIEW 3: PRIVATE ROOM LOBBY (3-Step Flow)
    // =========================================================================
    this.roomSection = document.createElement('div');
    this.roomSection.className = 'stage-overlay hidden';
    this.roomSection.style.position = 'relative';
    this.roomSection.style.flex = '1';

    const roomHeader = document.createElement('header');
    roomHeader.className = 'stage-header';

    const roomBadges = document.createElement('div');
    roomBadges.className = 'room-badge-group';

    this.roomCodeBadge = document.createElement('span');
    this.roomCodeBadge.className = 'badge-room-code';
    this.roomCodeBadge.textContent = 'ROOM';

    const playersPill = document.createElement('div');
    playersPill.className = 'badge-players-pill';
    const groupIcon = createMaterialIcon('group', 'icon-sm');
    groupIcon.style.color = 'var(--secondary)';

    this.maxDecBtn = document.createElement('button');
    this.maxDecBtn.type = 'button';
    this.maxDecBtn.className = 'lobby-step-btn hidden';
    this.maxDecBtn.textContent = '−';
    this.maxDecBtn.title = 'Decrease max players';
    this.maxDecBtn.addEventListener('click', () => {
      if (!this.currentRoom || !this.currentRoom.isHost) return;
      const minAllowed = Math.max(1, this.currentRoom.players.length);
      const next = Math.max(minAllowed, this.currentRoom.maxPlayers - 1);
      if (next !== this.currentRoom.maxPlayers) {
        callbacks.onSetMaxPlayers(next);
      }
    });

    this.playersCountEl = document.createElement('span');
    this.playersCountEl.textContent = `1 / ${MAX_PLAYERS}`;

    this.maxIncBtn = document.createElement('button');
    this.maxIncBtn.type = 'button';
    this.maxIncBtn.className = 'lobby-step-btn hidden';
    this.maxIncBtn.textContent = '+';
    this.maxIncBtn.title = 'Increase max players';
    this.maxIncBtn.addEventListener('click', () => {
      if (!this.currentRoom || !this.currentRoom.isHost) return;
      const next = Math.min(MAX_PLAYERS, this.currentRoom.maxPlayers + 1);
      if (next !== this.currentRoom.maxPlayers) {
        callbacks.onSetMaxPlayers(next);
      }
    });

    playersPill.append(
      groupIcon,
      this.maxDecBtn,
      this.playersCountEl,
      this.maxIncBtn
    );
    roomBadges.append(this.roomCodeBadge, playersPill);

    const headerActions = document.createElement('div');
    headerActions.className = 'utility-controls';

    this.copyLinkBtn = document.createElement('button');
    this.copyLinkBtn.type = 'button';
    this.copyLinkBtn.className = 'btn-pill-ghost';
    const linkIcon = createMaterialIcon('link', 'icon-md');
    linkIcon.style.color = 'var(--secondary)';
    this.copyLinkLabelEl = document.createElement('span');
    this.copyLinkLabelEl.textContent = 'Copy Invite Link';
    this.copyLinkBtn.append(linkIcon, this.copyLinkLabelEl);
    this.copyLinkBtn.addEventListener('click', () => this.copyInviteLink());

    const leaveBtn = document.createElement('button');
    leaveBtn.type = 'button';
    leaveBtn.className = 'btn-pill-ghost muted-text danger-hover';
    leaveBtn.textContent = 'Leave';
    leaveBtn.addEventListener('click', () => callbacks.onLeaveRoom());

    headerActions.append(this.copyLinkBtn, leaveBtn);
    roomHeader.append(roomBadges, headerActions);

    const roomMain = document.createElement('main');
    roomMain.className = 'stage-main top-stage';

    // --- Single-Screen Party Roster & Live Audio Lobby ---
    this.rosterPlate = document.createElement('section');
    this.rosterPlate.className = 'slate-plate rim-ice';

    const rosterHeadRow = document.createElement('div');
    rosterHeadRow.className = 'plate-header-row';
    this.rosterTagEl = document.createElement('span');
    this.rosterTagEl.className = 'mono-tag frost';
    this.rosterTagEl.textContent = 'PARTY ROSTER';

    this.rosterStatusBadgeEl = document.createElement('span');
    this.rosterStatusBadgeEl.className = 'selected-skater-badge';
    this.rosterStatusBadgeEl.textContent = '1 / 1 READY';

    rosterHeadRow.append(this.rosterTagEl, this.rosterStatusBadgeEl);

    const lobbyAnimalPicker = this.createAnimalPicker(
      initialAnimal,
      callbacks.onSelectAnimal
    );

    // Compact horizontal audio level indicator (mirrors live Host audio for all clients)
    const lobbyAudioTrack = document.createElement('div');
    lobbyAudioTrack.className = 'audio-level-track';
    lobbyAudioTrack.setAttribute('aria-label', 'Live audio level');
    this.lobbyAudioLevelFill = document.createElement('div');
    this.lobbyAudioLevelFill.className = 'audio-level-fill';
    lobbyAudioTrack.appendChild(this.lobbyAudioLevelFill);

    // Optional collapsible Host audio-swap drawer (hidden by default since Host picked audio before creating room)
    const lobbyPicker = this.createHostAudioPicker('lobby');
    this.hostAudioDrawer = lobbyPicker.root;
    this.hostAudioDrawer.classList.add('hidden');

    // Guest autoplay unlock banner (shown inline only when browser blocks Guest autoplay)
    this.guestAudioWrap = document.createElement('div');
    this.guestAudioWrap.className = 'guest-audio-banner hidden';

    const guestMeta = document.createElement('div');
    guestMeta.style.display = 'flex';
    guestMeta.style.flexDirection = 'column';
    guestMeta.style.gap = '4px';

    const guestEyebrow = document.createElement('span');
    guestEyebrow.className = 'mono-tag muted';
    guestEyebrow.textContent = 'HOST STEREO STREAM';
    this.guestSourceLabelEl = document.createElement('span');
    this.guestSourceLabelEl.style.fontWeight = '700';
    this.guestSourceLabelEl.style.fontSize = '14px';
    this.guestSourceLabelEl.textContent = 'Click to enable live stereo audio from the Host.';
    guestMeta.append(guestEyebrow, this.guestSourceLabelEl);

    this.guestUnlockBtn = document.createElement('button');
    this.guestUnlockBtn.type = 'button';
    this.guestUnlockBtn.className = 'btn-arcade btn-arcade-primary';
    this.guestUnlockBtn.append(createMaterialIcon('volume_up', 'icon-md'));
    const unlockLbl = document.createElement('span');
    unlockLbl.textContent = 'Click to Enable Audio';
    this.guestUnlockBtn.append(unlockLbl);
    this.guestUnlockBtn.addEventListener('click', () => {
      this.clearError();
      callbacks.onUnlockGuestAudio();
    });

    this.guestAudioWrap.append(guestMeta, this.guestUnlockBtn);

    // Single Lobby Footer: status note + Host (Change Audio + START RUN) or Guest (READY UP)
    const readyRosterFooter = document.createElement('div');
    readyRosterFooter.className = 'ready-status-bar';

    this.readyWaitingNoteEl = document.createElement('span');
    this.readyWaitingNoteEl.className = 'ready-waiting-note';
    this.readyWaitingNoteEl.textContent = 'Pick your skater above';

    this.hostControlsEl = document.createElement('div');
    this.hostControlsEl.className = 'hidden';
    this.hostControlsEl.style.display = 'flex';
    this.hostControlsEl.style.gap = '10px';
    this.hostControlsEl.style.alignItems = 'center';

    this.switchAudioQuickBtn = document.createElement('button');
    this.switchAudioQuickBtn.type = 'button';
    this.switchAudioQuickBtn.className = 'btn-pill-ghost';
    this.switchAudioQuickBtn.textContent = 'Change Audio';
    this.switchAudioQuickBtn.addEventListener('click', () => {
      this.clearError();
      this.hostAudioDrawerOpen = !this.hostAudioDrawerOpen;
      if (!this.hostAudioDrawerOpen) {
        this.closeHostPickerDropdowns();
      }
      this.hostAudioDrawer.classList.toggle('hidden', !this.hostAudioDrawerOpen);
      this.switchAudioQuickBtn.textContent = this.hostAudioDrawerOpen
        ? 'Hide Audio'
        : 'Change Audio';
    });

    this.startRunBtn = document.createElement('button');
    this.startRunBtn.type = 'button';
    this.startRunBtn.className = 'btn-arcade btn-arcade-primary btn-arcade-cta-lg';
    this.startRunBtn.disabled = true;
    this.startRunBtn.append(createMaterialIcon('play_arrow', 'icon-lg'));
    const startText = document.createElement('span');
    startText.textContent = 'START RUN';
    this.startRunBtn.append(startText);
    this.startRunBtn.addEventListener('click', () => {
      this.clearError();
      callbacks.onStartRun();
    });

    this.hostControlsEl.append(this.switchAudioQuickBtn, this.startRunBtn);

    this.guestControlsEl = document.createElement('div');
    this.guestControlsEl.className = 'hidden';
    this.guestControlsEl.style.display = 'flex';
    this.guestControlsEl.style.alignItems = 'center';

    this.readyBtn = document.createElement('button');
    this.readyBtn.type = 'button';
    this.readyBtn.className = 'btn-arcade btn-arcade-tertiary btn-arcade-cta-lg';
    this.readyBtn.disabled = true;
    this.readyBtn.append(createMaterialIcon('check_circle', 'icon-lg'));
    this.readyBtnLabelEl = document.createElement('span');
    this.readyBtnLabelEl.textContent = 'CONNECTING AUDIO...';
    this.readyBtn.append(this.readyBtnLabelEl);
    this.readyBtn.addEventListener('click', () => {
      this.clearError();
      if (this.guestAutoplayBlocked || !this.guestHasRemoteAudio) return;
      const phase = this.currentRoom?.phase;
      if (phase === 'PLAYING' || phase === 'PAUSED') {
        callbacks.onJoinInProgressRace();
      } else {
        callbacks.onToggleReady(!this.localAudioReady);
      }
    });

    this.guestControlsEl.append(this.readyBtn);
    readyRosterFooter.append(
      this.readyWaitingNoteEl,
      this.hostControlsEl,
      this.guestControlsEl
    );

    this.rosterPlate.append(
      rosterHeadRow,
      lobbyAnimalPicker,
      lobbyAudioTrack,
      this.hostAudioDrawer,
      this.guestAudioWrap,
      readyRosterFooter
    );

    this.roomErrorEl = document.createElement('div');
    this.roomErrorEl.className = 'inline-warning';

    roomMain.append(this.rosterPlate, this.roomErrorEl);

    const roomFooterSpacer = document.createElement('div');
    roomFooterSpacer.className = 'stage-spacer';
    this.roomSection.append(roomHeader, roomMain, roomFooterSpacer);

    // Connecting status banner
    this.connectingBannerEl = document.createElement('div');
    this.connectingBannerEl.className = 'connecting-banner hidden';
    this.connectingBannerEl.style.margin = '0 auto 16px';
    this.connectingBannerEl.style.maxWidth = '540px';
    this.connectingBannerEl.textContent = 'Connecting to signaling server...';

    this.backdrop.append(
      this.entrySection,
      this.inviteSection,
      this.roomSection,
      this.connectingBannerEl
    );
    this.root.appendChild(this.backdrop);

    // =========================================================================
    // PAUSE / AUDIO-SWAP MODAL (mid-run pause or audio capture ended)
    // =========================================================================
    this.pauseModal = document.createElement('div');
    this.pauseModal.className = 'p2p-pause-modal interactive hidden';

    const pauseCard = document.createElement('section');
    pauseCard.className = 'slate-plate rim-ice p2p-pause-card';

    this.pauseTitleEl = document.createElement('h2');
    this.pauseTitleEl.className = 'plate-headline';
    this.pauseTitleEl.textContent = 'RUN PAUSED';

    this.pauseMessageEl = document.createElement('p');
    this.pauseMessageEl.className = 'browser-support-note';
    this.pauseMessageEl.style.margin = '0';
    this.pauseMessageEl.textContent = 'The Host paused the run.';

    const pausePicker = this.createHostAudioPicker('pause');
    this.pauseHostSourcesEl = pausePicker.root;
    this.pauseHostSourcesEl.classList.add('hidden');

    const pauseActions = document.createElement('div');
    pauseActions.className = 'plate-step-footer';

    const pauseLeaveBtn = document.createElement('button');
    pauseLeaveBtn.type = 'button';
    pauseLeaveBtn.className = 'btn-pill-ghost danger-hover';
    pauseLeaveBtn.textContent = 'Leave Room';
    pauseLeaveBtn.addEventListener('click', () => {
      this.setPauseModal(false, false, '');
      callbacks.onLeaveRoom();
    });

    const pauseRightActions = document.createElement('div');
    pauseRightActions.style.display = 'flex';
    pauseRightActions.style.flexWrap = 'wrap';
    pauseRightActions.style.gap = '10px';
    pauseRightActions.style.alignItems = 'center';

    this.pauseResetRaceBtn = document.createElement('button');
    this.pauseResetRaceBtn.type = 'button';
    this.pauseResetRaceBtn.className = 'btn-arcade btn-arcade-secondary';
    this.pauseResetRaceBtn.append(createMaterialIcon('restart_alt', 'icon-md'));
    const resetLbl = document.createElement('span');
    resetLbl.textContent = 'RESET RACE';
    this.pauseResetRaceBtn.append(resetLbl);
    this.pauseResetRaceBtn.addEventListener('click', () => {
      callbacks.onResetRace();
    });

    this.pauseResumeBtn = document.createElement('button');
    this.pauseResumeBtn.type = 'button';
    this.pauseResumeBtn.className = 'btn-arcade btn-arcade-primary';
    this.pauseResumeBtn.append(createMaterialIcon('play_arrow', 'icon-md'));
    const resumeLbl = document.createElement('span');
    resumeLbl.textContent = 'RESUME RUN';
    this.pauseResumeBtn.append(resumeLbl);
    this.pauseResumeBtn.addEventListener('click', () => callbacks.onResumeRun());

    pauseRightActions.append(this.pauseResetRaceBtn, this.pauseResumeBtn);
    pauseActions.append(pauseLeaveBtn, pauseRightActions);
    pauseCard.append(
      this.pauseTitleEl,
      this.pauseMessageEl,
      this.pauseHostSourcesEl,
      pauseActions
    );
    this.pauseModal.appendChild(pauseCard);
    document.body.appendChild(this.pauseModal);

    // =========================================================================
    // COUNTDOWN OVERLAY
    // =========================================================================
    this.countdownOverlay = document.createElement('div');
    this.countdownOverlay.className = 'countdown-overlay hidden';
    this.countdownNumEl = document.createElement('div');
    this.countdownNumEl.className = 'countdown-number';
    this.countdownNumEl.textContent = '3';
    this.countdownOverlay.append(this.countdownNumEl);
    this.root.appendChild(this.countdownOverlay);

    // =========================================================================
    // IN-GAME MULTIPLAYER HUD PILLS
    // =========================================================================
    this.inGameLeftHud = document.createElement('div');
    this.inGameLeftHud.className = 'mp-left-hud hidden';

    this.inGameRoomPill = document.createElement('div');
    this.inGameRoomPill.className = 'mp-room-pill interactive';

    this.inGameCodeEl = document.createElement('span');
    this.inGameCodeEl.className = 'mp-room-code';
    this.inGameCodeEl.textContent = 'PRIVATE';

    const sep = document.createElement('span');
    sep.className = 'mp-room-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '·';

    this.inGameCountEl = document.createElement('span');
    this.inGameCountEl.className = 'mp-room-count';
    this.inGameCountEl.textContent = '1 SKATER';

    const inGameCopyBtn = document.createElement('button');
    inGameCopyBtn.type = 'button';
    inGameCopyBtn.className = 'mp-mini-copy';
    inGameCopyBtn.textContent = 'Invite';
    inGameCopyBtn.addEventListener('click', () => {
      this.copyInviteLink();
      inGameCopyBtn.textContent = 'Copied!';
      setTimeout(() => {
        inGameCopyBtn.textContent = 'Invite';
      }, 1400);
    });

    this.inGameRoomPill.append(
      this.inGameCodeEl,
      sep,
      this.inGameCountEl,
      inGameCopyBtn
    );

    this.leaderboardCard = document.createElement('div');
    this.leaderboardCard.className = 'mp-leaderboard';
    this.leaderboardCard.setAttribute('aria-label', 'Race Standings');

    const lbHeader = document.createElement('div');
    lbHeader.className = 'mp-lb-header';
    const lbTitle = document.createElement('span');
    lbTitle.textContent = 'STANDINGS';
    const lbDist = document.createElement('span');
    lbDist.textContent = 'GAP';
    lbHeader.append(lbTitle, lbDist);

    const lbList = document.createElement('div');
    lbList.className = 'mp-lb-list';

    for (let i = 0; i < MAX_PLAYERS; i++) {
      const rowEl = document.createElement('div');
      rowEl.className = 'mp-lb-row hidden';
      const rankEl = document.createElement('span');
      rankEl.className = 'mp-lb-rank';
      const badgeEl = document.createElement('span');
      badgeEl.className = 'mp-lb-badge';
      const nameEl = document.createElement('span');
      nameEl.className = 'mp-lb-name';
      const gapEl = document.createElement('span');
      gapEl.className = 'mp-lb-gap';
      rowEl.append(rankEl, badgeEl, nameEl, gapEl);
      lbList.appendChild(rowEl);
      this.leaderboardRows.push({ rowEl, rankEl, badgeEl, nameEl, gapEl });
    }

    this.leaderboardCard.append(lbHeader, lbList);
    this.inGameLeftHud.append(this.inGameRoomPill, this.leaderboardCard);
    this.root.appendChild(this.inGameLeftHud);

    container.appendChild(this.root);
  }

  private createHostAudioPicker(idPrefix: string): HostAudioPickerControl {
    const root = document.createElement('div');
    root.className = 'host-audio-picker';

    // 1. Primary Audio Source Dropdown
    const modeField = document.createElement('div');
    modeField.className = 'field-group';
    const modeLabel = document.createElement('label');
    modeLabel.className = 'mono-tag muted';
    modeLabel.htmlFor = `${idPrefix}AudioMode`;
    modeLabel.textContent = 'AUDIO SOURCE';

    const modeOptions = [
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
      ...(this.isMobileDevice
        ? []
        : [
            {
              value: 'display',
              label: 'Share Tab/System Audio',
              subtitle: 'BROWSER AUDIO CAPTURE',
              icon: 'present_to_all',
            },
          ]),
    ];

    const modeSelect = new SlateDropdown({
      id: `${idPrefix}AudioMode`,
      ariaLabel: 'Audio Source',
      initialValue: this.selectedPickerMode,
      options: modeOptions,
      onChange: (val) => {
        this.clearError();
        this.selectedPickerMode = val as HostPickerMode;
        this.syncHostPickers();
      },
    });

    modeField.append(modeLabel, modeSelect.root);

    // 2a. Contextual selector for "In Game Music": built-in soundtrack dropdown
    const builtinWrap = document.createElement('div');
    builtinWrap.className = 'field-group';
    const trackLabel = document.createElement('label');
    trackLabel.className = 'mono-tag muted';
    trackLabel.htmlFor = `${idPrefix}TrackSelect`;
    trackLabel.textContent = 'SELECT INITIAL SONG';

    const trackSelect = new SlateDropdown({
      id: `${idPrefix}TrackSelect`,
      ariaLabel: 'Select initial song',
      placeholder: 'Select initial song...',
      initialValue: this.selectedBuiltInTrackId,
      options: BUILT_IN_TRACKS.map((track) => ({
        value: track.id,
        label: track.label,
        subtitle: track.tag
          ? `${track.tag.toUpperCase()} · ${track.duration}`
          : track.duration,
        icon: 'graphic_eq',
      })),
      onChange: (trackId) => {
        this.clearError();
        if (!trackId) return;
        this.selectedPickerMode = 'builtin';
        this.selectedBuiltInTrackId = trackId;
        this.displayAudioActive = false;
        this.syncHostPickers();
        this.callbacks.onSelectBuiltInTrack(trackId);
      },
    });

    builtinWrap.append(trackLabel, trackSelect.root);

    // 2b. Contextual selector for "Local File": button to open file search
    const fileWrap = document.createElement('div');
    fileWrap.className = 'field-group hidden';

    const fileBtn = document.createElement('button');
    fileBtn.type = 'button';
    fileBtn.className = 'p2p-source-btn';
    const fileTextWrap = document.createElement('span');
    const fileBtnTitle = document.createElement('span');
    fileBtnTitle.textContent = 'Choose Audio File';
    const fileBtnSub = document.createElement('span');
    fileBtnSub.className = 'p2p-source-sub';
    fileBtnSub.textContent = 'Browse local MP3 / WAV / OGG / FLAC';
    fileTextWrap.append(fileBtnTitle, fileBtnSub);
    fileBtn.append(fileTextWrap, createMaterialIcon('folder_open', 'icon-md'));
    fileBtn.addEventListener('click', () => {
      this.clearError();
      this.localFileInput.click();
    });
    fileWrap.appendChild(fileBtn);

    // 2c. Contextual selector for "Share Tab/System Audio": button for browser sharing popup
    const displayWrap = document.createElement('div');
    displayWrap.className = 'field-group hidden';

    const displayBtn = document.createElement('button');
    displayBtn.type = 'button';
    displayBtn.className = 'p2p-source-btn';
    const displayTextWrap = document.createElement('span');
    const displayBtnTitle = document.createElement('span');
    displayBtnTitle.textContent = 'Share Tab / System Audio';
    const displayBtnSub = document.createElement('span');
    displayBtnSub.className = 'p2p-source-sub';
    displayBtnSub.textContent = 'Open browser sharing popup (audio only)';
    displayTextWrap.append(displayBtnTitle, displayBtnSub);
    displayBtn.append(displayTextWrap, createMaterialIcon('present_to_all', 'icon-md'));
    displayBtn.addEventListener('click', () => {
      this.clearError();
      this.callbacks.onShareDisplayAudio();
    });
    displayWrap.appendChild(displayBtn);

    root.append(modeField, builtinWrap, fileWrap, displayWrap);

    const control: HostAudioPickerControl = {
      root,
      modeSelect,
      builtinWrap,
      trackSelect,
      fileWrap,
      fileBtn,
      fileBtnTitle,
      displayWrap,
      displayBtn,
      displayBtnTitle,
    };
    this.hostPickers.push(control);
    this.syncHostPickers();
    return control;
  }

  private closeHostPickerDropdowns(): void {
    for (const p of this.hostPickers) {
      p.modeSelect.close();
      p.trackSelect.close();
    }
  }

  private syncHostPickers(): void {
    for (const p of this.hostPickers) {
      p.modeSelect.setValue(this.selectedPickerMode);
      p.builtinWrap.classList.toggle('hidden', this.selectedPickerMode !== 'builtin');
      p.fileWrap.classList.toggle('hidden', this.selectedPickerMode !== 'file');
      p.displayWrap.classList.toggle('hidden', this.selectedPickerMode !== 'display');

      p.trackSelect.setValue(this.selectedBuiltInTrackId);
      p.fileBtnTitle.textContent = this.selectedFileName
        ? `File: ${this.selectedFileName}`
        : 'Choose Audio File';
      p.fileBtn.classList.toggle('active', Boolean(this.selectedFileName));

      p.displayBtnTitle.textContent = this.displayAudioActive
        ? 'Sharing Tab / System Audio (Click to Change)'
        : 'Share Tab / System Audio';
      p.displayBtn.classList.toggle('active', this.displayAudioActive);
    }
  }

  private createAnimalPicker(
    initialAnimal: AnimalKind,
    onSelect: (animal: AnimalKind) => void
  ): HTMLDivElement {
    const grid = document.createElement('div');
    grid.className = 'skater-roster-grid';

    for (const opt of ANIMAL_OPTIONS) {
      const cardEl = document.createElement('div');
      cardEl.className = `skater-tile lobby-tile${
        opt.id === initialAnimal ? ' selected' : ''
      }`;
      cardEl.setAttribute('role', 'button');
      cardEl.tabIndex = 0;

      const badgeGroupEl = document.createElement('div');
      badgeGroupEl.className = 'lobby-tile-top-left hidden';

      const initialEl = document.createElement('span');
      initialEl.className = 'lobby-initial-badge';

      const statusEl = document.createElement('span');
      statusEl.className = 'lobby-status-icon status-waiting';
      const statusIconEl = createMaterialIcon('schedule');
      statusEl.append(statusIconEl);

      badgeGroupEl.append(initialEl, statusEl);

      const kickBtnEl = document.createElement('button');
      kickBtnEl.type = 'button';
      kickBtnEl.className = 'lobby-kick-icon-btn hidden';
      kickBtnEl.setAttribute('aria-label', 'Kick player');
      kickBtnEl.append(createMaterialIcon('person_remove'));

      const thumbEl = document.createElement('div');
      thumbEl.className = 'skater-tile-thumb';
      thumbEl.append(createAnimalPortraitElement(opt.id, opt.label));

      const animalNameEl = document.createElement('span');
      animalNameEl.className = 'skater-tile-name';
      animalNameEl.textContent = opt.label;

      const item: LobbyAnimalCardItem = {
        kind: opt.id,
        cardEl,
        thumbEl,
        badgeGroupEl,
        initialEl,
        statusEl,
        statusIconEl,
        kickBtnEl,
        ownerId: null,
        isSelfOwned: false,
      };

      kickBtnEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!item.ownerId || item.isSelfOwned || !this.currentRoom?.isHost) {
          return;
        }
        this.clearError();
        this.callbacks.onKickPlayer(item.ownerId);
      });

      const handleUnready = (e: Event) => {
        if (!this.localAudioReady || !item.isSelfOwned || this.currentRoom?.isHost) {
          return;
        }
        e.stopPropagation();
        this.clearError();
        this.callbacks.onToggleReady(false);
      };
      statusEl.addEventListener('click', handleUnready);

      const handlePick = () => {
        if (
          cardEl.classList.contains('taken') ||
          cardEl.classList.contains('locked')
        ) {
          return;
        }
        this.clearError();
        onSelect(opt.id);
      };
      cardEl.addEventListener('click', handlePick);
      cardEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handlePick();
        }
      });

      cardEl.append(badgeGroupEl, kickBtnEl, thumbEl, animalNameEl);
      this.animalCards.push(item);
      grid.appendChild(cardEl);
    }

    return grid;
  }

  private refreshRosterHeader(): void {
    const room = this.currentRoom;
    if (!room) return;

    const readyCount = room.players.filter((p) => p.audioReady).length;
    const totalCount = room.players.length;
    const guestsNotReady = room.players.filter(
      (p) => p.slot !== 0 && !p.audioReady
    ).length;

    this.rosterTagEl.textContent = `PARTY ROSTER · ${room.audioSourceLabel}`;
    this.rosterStatusBadgeEl.textContent = `${readyCount} / ${totalCount} READY`;

    if (room.isHost) {
      if (!room.hasActiveAudioSource) {
        this.readyWaitingNoteEl.textContent =
          'Select an audio source to enable START RUN';
      } else if (guestsNotReady > 0) {
        this.readyWaitingNoteEl.textContent = `Waiting for ${guestsNotReady} ${
          guestsNotReady === 1 ? 'skater' : 'skaters'
        } to ready up (or kick to start)`;
      } else {
        this.readyWaitingNoteEl.textContent =
          'Pick your skater above · Ready to START RUN';
      }
    } else if (this.guestAutoplayBlocked) {
      this.readyWaitingNoteEl.textContent =
        'Click "Click to Enable Audio" above to hear the Host stream';
    } else if (room.phase === 'PLAYING' || room.phase === 'PAUSED') {
      this.readyWaitingNoteEl.textContent =
        'Race in progress · Pick your skater above and click JOIN RACE';
    } else if (this.localAudioReady) {
      this.readyWaitingNoteEl.textContent =
        'Ready! Waiting for Host to start · Click READY ✓ to unready';
    } else {
      this.readyWaitingNoteEl.textContent =
        'Pick your skater above and click READY UP';
    }
  }

  setSelectedAnimal(animal: AnimalKind): void {
    for (const item of this.animalCards) {
      item.cardEl.classList.toggle('selected', item.kind === animal);
    }
  }

  setVisible(visible: boolean): void {
    if (!visible) {
      this.closeHostPickerDropdowns();
    }
    this.backdrop.classList.toggle('hidden', !visible);
  }

  private setJoiningPending(pending: boolean): void {
    this.joinRoomBtn.disabled = pending;
    this.joinRoomBtnLabelEl.textContent = pending ? 'JOINING...' : 'JOIN ROOM';
    this.inviteJoinBtn.disabled = pending;
    this.inviteJoinBtnLabelEl.textContent = pending
      ? 'JOINING...'
      : 'JOIN PRIVATE ROOM';
  }

  showEntryView(): void {
    this.setJoiningPending(false);
    this.closeHostPickerDropdowns();
    this.currentRoom = null;
    this.localAudioReady = false;
    this.guestAutoplayBlocked = false;
    this.guestHasRemoteAudio = false;
    this.hostAudioDrawerOpen = false;
    this.hostAudioDrawer.classList.add('hidden');
    this.switchAudioQuickBtn.textContent = 'Change Audio';
    this.preselectedHostAudio = false;
    this.selectedPickerMode = 'builtin';
    this.selectedBuiltInTrackId = '';
    this.selectedFileName = '';
    this.displayAudioActive = false;
    this.syncHostPickers();
    this.refreshCreateRoomButton();
    this.entryAudioTextEl.textContent = 'Pick audio first';
    this.entryAudioBadgeEl.className = 'badge-audio-status';
    this.lobbyAudioLevelFill.style.width = '0%';
    this.lobbyAudioLevelFill.classList.remove('live');
    this.inviteRoomId = '';
    this.entrySection.classList.remove('hidden');
    this.inviteSection.classList.add('hidden');
    this.roomSection.classList.add('hidden');
    this.pauseModal.classList.add('hidden');
    this.inGameLeftHud.classList.add('hidden');
    this.lastLeaderboardSig = '';
    this.setCountdownVisible(false);
    this.clearError();
  }

  setPreselectedHostAudio(
    hasSource: boolean,
    label: string,
    sourceKey?: string
  ): void {
    this.preselectedHostAudio = hasSource;
    if (!hasSource) {
      this.selectedBuiltInTrackId = '';
      this.selectedFileName = '';
      this.displayAudioActive = false;
    } else if (sourceKey === 'file') {
      this.selectedPickerMode = 'file';
      this.selectedFileName = label;
      this.selectedBuiltInTrackId = '';
      this.displayAudioActive = false;
    } else if (sourceKey === 'display') {
      this.selectedPickerMode = 'display';
      this.displayAudioActive = true;
      this.selectedBuiltInTrackId = '';
      this.selectedFileName = '';
    } else if (sourceKey?.startsWith('builtin:')) {
      this.selectedPickerMode = 'builtin';
      this.selectedBuiltInTrackId = sourceKey.slice('builtin:'.length);
      this.selectedFileName = '';
      this.displayAudioActive = false;
    }
    this.syncHostPickers();
    this.refreshCreateRoomButton();
    if (!hasSource) {
      this.entryAudioTextEl.textContent = 'Pick audio first';
      this.entryAudioBadgeEl.className = 'badge-audio-status';
    } else {
      this.entryAudioTextEl.textContent = `Ready · ${label}`;
      this.entryAudioBadgeEl.className = 'badge-audio-status live';
    }
  }

  private refreshCreateRoomButton(): void {
    this.createRoomBtn.disabled = !this.preselectedHostAudio;
    this.createRoomBtnLabelEl.textContent = this.preselectedHostAudio
      ? 'CREATE PRIVATE ROOM'
      : 'PICK AUDIO TO CREATE ROOM';
  }

  showInvitePrompt(roomId: string): void {
    this.setJoiningPending(false);
    this.closeHostPickerDropdowns();
    const normalized = normalizeRoomId(roomId);
    this.currentRoom = null;
    this.localAudioReady = false;
    this.inviteRoomId = normalized;
    this.roomTokenInput.value = normalized;
    this.inviteRoomPill.textContent = `ROOM ${normalized}`;
    this.inviteNameInput.value = loadSavedName();
    this.entrySection.classList.add('hidden');
    this.roomSection.classList.add('hidden');
    this.inviteSection.classList.remove('hidden');
    this.pauseModal.classList.add('hidden');
    this.inGameLeftHud.classList.add('hidden');
    this.lastLeaderboardSig = '';
    this.setCountdownVisible(false);
    this.clearError();
    setTimeout(() => this.inviteNameInput.focus(), 50);
  }

  updateRoomState(room: PrivateRoomView): void {
    this.setJoiningPending(false);
    this.currentRoom = room;
    this.entrySection.classList.add('hidden');
    this.inviteSection.classList.add('hidden');
    this.roomSection.classList.remove('hidden');

    this.roomCodeBadge.textContent = `ROOM ${room.roomId}`;
    this.roomCodeBadge.title = `Room Code: ${room.roomId}`;
    this.inGameCodeEl.textContent = room.roomId;
    this.inGameCountEl.textContent = `${room.players.length} ${
      room.players.length === 1 ? 'SKATER' : 'SKATERS'
    }`;
    this.playersCountEl.textContent = `${room.players.length} / ${room.maxPlayers}`;
    const canAdjustMax = room.isHost && room.phase === 'LOBBY';
    this.maxDecBtn.classList.toggle('hidden', !canAdjustMax);
    this.maxIncBtn.classList.toggle('hidden', !canAdjustMax);
    const minAllowed = Math.max(1, room.players.length);
    this.maxDecBtn.disabled = room.maxPlayers <= minAllowed;
    this.maxIncBtn.disabled = room.maxPlayers >= MAX_PLAYERS;

    if (!room.isHost) {
      this.hostAudioDrawerOpen = false;
      this.hostAudioDrawer.classList.add('hidden');
    }

    this.guestSourceLabelEl.textContent =
      room.audioSourceLabel && room.audioSourceLabel !== 'No Audio Selected'
        ? `Host stream: ${room.audioSourceLabel}`
        : 'Waiting for Host audio stream...';

    const self = room.players.find((p) => p.peerId === room.selfPeerId);
    this.localAudioReady = Boolean(self?.audioReady);
    this.refreshRosterHeader();

    // Sync animal cards
    const playerByAnimal = new Map<AnimalKind, PlayerInfo>();
    for (const p of room.players) {
      if (p.animal) {
        playerByAnimal.set(p.animal as AnimalKind, p);
      }
    }

    for (const item of this.animalCards) {
      const owner = playerByAnimal.get(item.kind);
      const isSelfOwned = owner?.peerId === room.selfPeerId;
      const isTakenByOther = Boolean(owner && !isSelfOwned);
      const isLockedByReady = !room.isHost && this.localAudioReady && !isSelfOwned;

      item.ownerId = owner?.peerId ?? null;
      item.isSelfOwned = isSelfOwned;
      item.cardEl.classList.toggle('selected', isSelfOwned);
      item.cardEl.classList.toggle('taken', isTakenByOther);
      item.cardEl.classList.toggle('locked', isLockedByReady);

      if (owner) {
        const playerColor = owner.color || '#38bdf8';
        const initialChar = (owner.name.trim()[0] || '?').toUpperCase();
        const ownerLabel =
          owner.slot === 0 ? `★ ${owner.name} (Host)` : owner.name;

        item.cardEl.style.borderColor = playerColor;
        item.cardEl.style.boxShadow = isSelfOwned
          ? `0 0 0 1px ${playerColor}, 0 0 16px -4px ${playerColor}`
          : '';
        item.thumbEl.style.borderColor = playerColor;

        item.initialEl.textContent = initialChar;
        item.initialEl.style.backgroundColor = playerColor;
        item.initialEl.title = ownerLabel;

        item.statusIconEl.textContent = owner.audioReady ? 'check' : 'schedule';
        item.statusEl.className = `lobby-status-icon ${
          owner.audioReady ? 'status-ready' : 'status-waiting'
        }${!room.isHost && isSelfOwned && owner.audioReady ? ' interactive-unready' : ''}`;
        item.statusEl.title = owner.audioReady
          ? `${owner.name} is audio-ready`
          : `${owner.name} is connecting audio`;
        item.badgeGroupEl.classList.remove('hidden');

        const canKick =
          room.isHost && room.phase === 'LOBBY' && isTakenByOther;
        item.kickBtnEl.classList.toggle('hidden', !canKick);
        if (canKick) {
          item.kickBtnEl.title = `Kick ${owner.name}`;
          item.kickBtnEl.setAttribute('aria-label', `Kick ${owner.name}`);
        }
      } else {
        item.cardEl.style.borderColor = '';
        item.cardEl.style.boxShadow = '';
        item.thumbEl.style.borderColor = '';
        item.badgeGroupEl.classList.add('hidden');
        item.kickBtnEl.classList.add('hidden');
      }
    }

    this.hostControlsEl.classList.toggle(
      'hidden',
      !room.isHost || room.phase !== 'LOBBY'
    );
    this.guestControlsEl.classList.toggle(
      'hidden',
      room.isHost || room.phase === 'COUNTDOWN'
    );
    const allPlayersReady =
      room.players.length > 0 && room.players.every((p) => p.audioReady);
    this.startRunBtn.disabled = !room.hasActiveAudioSource || !allPlayersReady;
    this.refreshAudioControls();
  }

  setGuestAudioState(hasStream: boolean, autoplayBlocked: boolean): void {
    this.guestHasRemoteAudio = hasStream;
    this.guestAutoplayBlocked = autoplayBlocked;
    this.refreshAudioControls();
    this.refreshRosterHeader();
  }

  updateAudioLevel(level: number, hasSignal: boolean): void {
    const pct = Math.max(0, Math.min(100, Math.round(level * 100)));
    this.lobbyAudioLevelFill.style.width = `${pct}%`;
    this.lobbyAudioLevelFill.classList.toggle('live', hasSignal && pct > 2);
  }

  setPauseModal(
    visible: boolean,
    isHost: boolean,
    message: string,
    canResume = true
  ): void {
    if (!visible) {
      this.closeHostPickerDropdowns();
    }
    this.pauseModal.classList.toggle('hidden', !visible);
    if (!visible) return;
    this.pauseTitleEl.textContent = 'RUN PAUSED';
    this.pauseMessageEl.textContent = message;
    this.pauseHostSourcesEl.classList.toggle('hidden', !isHost);
    this.pauseResetRaceBtn.classList.toggle('hidden', !isHost);
    this.pauseResetRaceBtn.disabled = !canResume;
    this.pauseResumeBtn.classList.toggle('hidden', !isHost);
    this.pauseResumeBtn.disabled = !canResume;
  }

  private refreshAudioControls(): void {
    const room = this.currentRoom;
    if (!room) return;

    const showGuestUnlock = !room.isHost && this.guestAutoplayBlocked;
    this.guestAudioWrap.classList.toggle('hidden', !showGuestUnlock);

    if (!room.isHost) {
      if (this.guestAutoplayBlocked) {
        this.readyBtn.disabled = true;
        this.readyBtnLabelEl.textContent = 'ENABLE AUDIO FIRST';
      } else if (!this.guestHasRemoteAudio) {
        this.readyBtn.disabled = true;
        this.readyBtnLabelEl.textContent = 'CONNECTING AUDIO...';
      } else if (room.phase === 'PLAYING' || room.phase === 'PAUSED') {
        this.readyBtn.disabled = false;
        this.readyBtnLabelEl.textContent = 'JOIN RACE';
      } else {
        this.readyBtn.disabled = false;
        this.readyBtnLabelEl.textContent = this.localAudioReady
          ? 'READY ✓'
          : 'READY UP';
      }
    }
  }

  setCountdownVisible(visible: boolean, remainingSec = 3): void {
    this.countdownOverlay.classList.toggle('hidden', !visible);
    if (!visible) return;
    if (remainingSec > 0.05) {
      this.countdownNumEl.textContent = String(Math.ceil(remainingSec));
    } else {
      this.countdownNumEl.textContent = 'SKATE!';
    }
  }

  updateInGameHud(
    inMultiplayerRun: boolean,
    _isDrafting: boolean,
    leaderboard?: readonly LeaderboardEntry[],
    compactMobile = false
  ): void {
    const showHud = inMultiplayerRun && Boolean(this.currentRoom);
    this.inGameLeftHud.classList.toggle('hidden', !showHud);

    if (showHud && leaderboard && leaderboard.length > 0) {
      this.leaderboardCard.classList.remove('hidden');
      const leaderS = leaderboard[0].s;
      const visibleRows: RankedLeaderboardRow[] = compactMobile
        ? selectCompactLeaderboardEntries(leaderboard)
        : leaderboard
            .slice(0, MAX_PLAYERS)
            .map((entry, idx) => ({ rank: idx + 1, entry }));

      let sig = '';
      for (const item of visibleRows) {
        const gapM =
          item.rank === 1 ? 0 : Math.max(0, Math.round(leaderS - item.entry.s));
        sig += `${item.rank}:${item.entry.id}:${item.entry.name}:${item.entry.color}:${gapM}:${item.entry.activeCombo}:${item.entry.activeComboBand}|`;
      }
      if (sig !== this.lastLeaderboardSig) {
        this.lastLeaderboardSig = sig;
        for (let i = 0; i < this.leaderboardRows.length; i++) {
          const row = this.leaderboardRows[i];
          const item = visibleRows[i];
          if (!item) {
            row.rowEl.classList.add('hidden');
            continue;
          }
          const { rank, entry } = item;
          const rankClass = rank <= 3 ? ` rank-${rank}` : '';
          let comboClass = '';
          if (entry.activeCombo === 'ultimate') {
            comboClass = ' combo-rainbow';
            row.rowEl.style.removeProperty('--lb-combo-color');
          } else if (
            entry.activeCombo === 'same_color' &&
            entry.activeComboBand >= 0 &&
            entry.activeComboBand < RAINBOW_BANDS.length
          ) {
            comboClass = ' combo-color';
            row.rowEl.style.setProperty(
              '--lb-combo-color',
              RAINBOW_BANDS[entry.activeComboBand].cssColor
            );
          } else {
            row.rowEl.style.removeProperty('--lb-combo-color');
          }
          row.rowEl.className = `mp-lb-row${rankClass}${entry.isSelf ? ' is-self' : ''}${comboClass}`;
          row.rankEl.textContent = String(rank);
          row.badgeEl.textContent = (entry.name.trim()[0] || '?').toUpperCase();
          row.badgeEl.style.backgroundColor = entry.color || '#38bdf8';
          row.nameEl.textContent = entry.name;
          if (rank === 1) {
            row.gapEl.textContent = leaderboard.length === 1 ? '1ST' : 'LEAD';
          } else {
            const gapM = Math.max(0, Math.round(leaderS - entry.s));
            row.gapEl.textContent = gapM < 1 ? 'TIED' : `-${gapM}m`;
          }
        }
      }
    } else {
      this.leaderboardCard.classList.add('hidden');
      this.lastLeaderboardSig = '';
    }
  }

  setConnectionStatus(status: 'disconnected' | 'connecting' | 'connected'): void {
    if (this.wakeHintTimer) {
      clearTimeout(this.wakeHintTimer);
      this.wakeHintTimer = null;
    }

    if (status === 'connecting') {
      this.connectingBannerEl.textContent = 'Connecting to signaling server...';
      this.connectingBannerEl.classList.remove('hidden');
      this.wakeHintTimer = setTimeout(() => {
        this.connectingBannerEl.textContent =
          'Waking up signaling server (first connection can take ~30 s)...';
      }, 3000);
    } else {
      if (status === 'disconnected') {
        this.setJoiningPending(false);
      }
      this.connectingBannerEl.classList.add('hidden');
    }
  }

  showError(message: string): void {
    this.setJoiningPending(false);
    const el = this.currentRoom
      ? this.roomErrorEl
      : !this.inviteSection.classList.contains('hidden')
        ? this.inviteErrorEl
        : this.entryErrorEl;
    el.textContent = message;
    el.classList.add('visible');
  }

  clearError(): void {
    this.entryErrorEl.textContent = '';
    this.entryErrorEl.classList.remove('visible');
    this.inviteErrorEl.textContent = '';
    this.inviteErrorEl.classList.remove('visible');
    this.roomErrorEl.textContent = '';
    this.roomErrorEl.classList.remove('visible');
  }

  private copyInviteLink(): void {
    if (!this.currentRoom) return;
    const url = `${window.location.origin}/?room=${this.currentRoom.roomId}`;
    navigator.clipboard?.writeText(url).catch(() => {
      window.prompt('Copy private room invite link:', url);
    });
    this.copyLinkLabelEl.textContent = 'Copied!';
    setTimeout(() => {
      this.copyLinkLabelEl.textContent = 'Copy Invite Link';
    }, 1500);
  }
}
