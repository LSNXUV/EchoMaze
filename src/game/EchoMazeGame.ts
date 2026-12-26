/**
 * Echo Maze — Main Game
 *
 * Design contract:
 * Player emits an echo to navigate a black maze toward the exit, while each
 * echo reveals their position to hunters; success grants a medal and leaderboard
 * time, failure costs a level restart.
 *
 * Core mechanics shipped:
 * - First-person body with grid-aligned collision
 * - Echo system: pulse reveals geometry + alerts hunters
 * - Memory decay: lit walls fade, forcing the player to hold a mental map
 * - Hunter graph navigation: patrols corridors, hunts last known pulse position
 * - Item pickups: freeze/speed/phase with distinct silhouettes
 * - Procedural audio: synthesized sonar, heartbeat, hunter drones, impacts
 * - Leaderboard via Cloudflare Pages Functions + D1 (Google OAuth session)
 *
 * This build is a complete vertical slice: tutorial + 3 difficulties, working
 * leaderboard, full game loop with restart, medals, and victory screen.
 */

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { buildLevel, cellCentre, type Level } from './level';
import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId, ITEMS, type ItemKind } from './config';
import { PlayerBody } from './player-body';
import { EchoSystem } from './echo';
import { buildWorld, type WorldHandles } from './world';
import { Hunter } from './hunter';
import { ItemPickup, preloadItemTemplates } from './item-pickup';
import { preloadMilkDragonTemplate } from './milk-dragon';
import { SynthAudio } from './synth-audio';
import { createRandomSeed, createSeededRandom } from '../utils/random';
import { worldToCell } from './level';
import { corridorSightLength, distanceField } from './maze';
import { Leaderboard } from './leaderboard';
import { Minimap } from './minimap';
import { exitNavigation } from './exit-navigation';
import { JumpscareSequence } from './jumpscare';
import { segmentHitsWall, type WallSegment } from './walls';
import { renderVictoryMedal } from '../ui/medal-art';
import {
  loadMedals,
  renderMedalProgressSummary,
  renderMedalRack,
  renderStageSelector,
  saveMedal,
  setMedalPlayer,
  replaceCloudMedals,
  clearOldMedalCaches,
  type MedalsState,
} from './medals';
import { scoreRun, type RunResult } from './scoring';
import type { CompetitionSnapshot } from './competition';
import { loadGameSettings } from './settings';
import { getActiveSettings, type GameSettings } from './settings-contract';
import { formatTimeMs, formatNumber, renderPersonalSummary, renderSettlement } from '../ui/competition-view';
import { isAudioMuted, onAudioMuteChange, setAudioMuted } from '../ui/sound-state';
import { animateScoreCounter, triggerRipple } from '../ui/effects';
import { uiAudio } from '../ui/ui-audio';

export type GameState = 'menu' | 'playing' | 'paused' | 'jumpscare' | 'victory' | 'death';

export interface EchoMazeGameOptions {
  onStateChange?: (state: GameState) => void;
  onPulse?: () => void;
}

export class EchoMazeGame {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(72, 1, 0.1, 90);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly envRenderTarget: THREE.WebGLRenderTarget;
  private viewportWidth = 0;
  private viewportHeight = 0;
  private viewportDirty = true;
  private disposed = false;

  private level!: Level;
  private world!: WorldHandles;
  private readonly player = new PlayerBody();
  private screenshotPaused = false;
  private readonly testMode = new URLSearchParams(location.search).get("test") === "1";
  private readonly echo = new EchoSystem();
  private readonly hunters: Hunter[] = [];
  private readonly items: ItemPickup[] = [];
  private readonly audio = new SynthAudio();
  private readonly leaderboard = new Leaderboard();
  private readonly minimap: Minimap | null;

  /** Read-only snapshot for automated verification. */
  debugState(): Record<string, unknown> {
    return {
      state: this.state,
      difficulty: this.difficulty,
      runTime: this.runTime,
      runStats: { runId: this.runId, echoes: this.echoCount, pickups: this.pickupCount, spawnedItems: this.level?.items.length ?? 0 },
      lastResult: this.lastResult,
      configuration: { revision: this.runSettings.revision, scoreEpoch: this.runSettings.scoreEpoch,
        cols: this.level.cols, rows: this.level.rows, hunters: this.level.config.hunters },
      player: { x: this.player.position.x, z: this.player.position.z, yaw: this.player.yaw },
      hunters: this.hunters.map((h) => ({
        x: h.position.x,
        z: h.position.z,
        distance: Math.hypot(h.position.x - this.player.position.x, h.position.z - this.player.position.z),
        frozen: h.isFrozen,
        speed: h.currentSpeed,
        gait: h.gaitState,
      })),
      items: this.items.filter((i) => !i.collected).length,
      inventory: {
        freeze: this.inventory.freeze,
        speed: this.inventory.speed,
        phase: this.inventory.phase,
        selected: this.selectedItem,
      },
      activeEffects: Object.fromEntries(this.activeEffects),
      stamina: {
        ratio: this.player.stamina,
        seconds: this.player.stamina * this.player.sprintMax,
        maxSeconds: this.player.sprintMax,
        recoverySeconds: this.player.sprintRecovery,
        exhausted: this.player.sprintExhausted,
        sprinting: this.player.sprinting,
      },
      seed: this.seed,
      echo: { ...this.echo.state },
      map: this.minimap?.lastDraw,
      objective: exitNavigation(this.player.position.x, this.player.position.z, this.player.yaw, this.exitCentre.x, this.exitCentre.z),
      wallCount: this.world.wallCount,
      wallSegments: this.level.wallSegments.length,
      modelsLoaded: this.hunters.every((hunter) => hunter.modelLoaded),
      renderInfo: {
        calls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles,
        geometries: this.renderer.info.memory.geometries, textures: this.renderer.info.memory.textures,
      },
      testMode: this.testMode,
      audio: this.audio.diagnostics(),
      jumpscare: { ...this.jumpscare.diagnostics(), waitingForModel: this.waitingScareModel !== null },
    };
  }

  private state: GameState = 'menu';
  private difficulty: DifficultyId = 'tutorial';
  private seed = this.testMode ? 1 : createRandomSeed();
  private lockedTestSeed: number | null = null;
  private rng = createSeededRandom(this.seed);
  private time = 0;
  private runTime = 0;
  private runId = '';
  private echoCount = 0;
  private pickupCount = 0;
  private lastResult: RunResult | null = null;
  private runSettings: GameSettings = getActiveSettings();
  private settingsAvailable = false;
  private cloudConfigVerified = false;
  private runCloudEligible = false;
  private settingsRefresh: Promise<boolean> | null = null;
  private competitionSnapshot: CompetitionSnapshot | null = null;
  private currentMedalsState: MedalsState = { best: {} };
  private stepTimer = 0;
  private attemptId = 0;
  private boardRefreshId = 0;

  private mouseMovement = { x: 0, y: 0 };
  private keyState = new Set<string>();
  private pointerLocked = false;

  private static readonly ITEM_ORDER: readonly ItemKind[] = ['freeze', 'speed', 'phase'];
  private inventory: Record<ItemKind, number> = { freeze: 0, speed: 0, phase: 0 };
  private selectedItem: ItemKind | null = null;
  private beltDirty = true;
  private activeEffects = new Map<ItemKind, number>();
  private activeEffectDuration = new Map<ItemKind, number>();
  private fxBurstTimers: Partial<Record<ItemKind, number>> = {};
  private beltAnimTimers: Partial<Record<ItemKind, number>> = {};
  private emptyShakeTimer: number | null = null;
  private fxUiState: Record<ItemKind, { active: boolean; expiring: boolean }> = {
    freeze: { active: false, expiring: false },
    speed: { active: false, expiring: false },
    phase: { active: false, expiring: false },
  };
  private readonly activeItemBadges = new Map<ItemKind, { el: HTMLDivElement; textNode: Text; lastText: string; lastRatio: string }>();
  private hudCache = {
    time: '',
    echoes: '',
    pickups: '',
    exitDist: '',
    exitDir: '',
    cooldown: '',
    bearing: '',
    staminaRatio: '',
    staminaValue: '',
    staminaLabel: '',
    staminaSprinting: false,
    staminaExhausted: false,
    staminaLow: false,
    staminaRecharging: false,
  };
  private hudEls: {
    cooldown: HTMLElement | null;
    runTime: HTMLElement | null;
    runEchoes: HTMLElement | null;
    runPickups: HTMLElement | null;
    activeItems: HTMLElement | null;
    exitDist: HTMLElement | null;
    exitDir: HTMLElement | null;
    exitArrow: HTMLElement | null;
    staminaMeter: HTMLElement | null;
    staminaLabel: HTMLElement | null;
    staminaValue: HTMLElement | null;
    staminaFill: HTMLElement | null;
    itemBelt: HTMLElement | null;
    beltHint: HTMLElement | null;
    crosshair: HTMLElement | null;
    pauseAudioHint: HTMLElement | null;
    pauseAudioText: HTMLElement | null;
    pauseAudioAction: HTMLElement | null;
    beltSlots: Record<ItemKind, { slot: HTMLElement | null; count: HTMLElement | null }>;
    fxLayers: Record<ItemKind, HTMLElement | null>;
  };
  private exitCentre = { x: 0, z: 0 };
  // Fixed-size pooled PointLights keep NUM_POINT_LIGHTS constant (2 exit + 3 item + 4 hunter = 9)
  // across ALL difficulties, random item spawns, and pickups — eliminating mid-run WebGL shader compiles
  // and slashing fragment shader point-light loops by >55% on Hard.
  private static readonly ITEM_LIGHT_POOL_SIZE = 3;
  private static readonly HUNTER_LIGHT_PAIRS = 2;
  private readonly itemLightPool: THREE.PointLight[] = [];
  private readonly hunterLightPool: Array<{ body: THREE.PointLight; rim: THREE.PointLight }> = [];
  private readonly cullFrustum = new THREE.Frustum();
  private readonly cullProjScreen = new THREE.Matrix4();
  private readonly cullSphere = new THREE.Sphere(new THREE.Vector3(), 2.25);
  private readonly minimapHunters: Array<{ x: number; z: number; frozen: boolean }> = [];
  private readonly minimapItems: Array<{ x: number; z: number; kind: ItemKind }> = [];
  private readonly hunterProximities: number[] = [];
  private readonly nearestItemsScratch: Array<{ item: ItemPickup; d2: number }> = [];
  private readonly nearestHuntersScratch: Array<{ hunter: Hunter; d2: number }> = [];
  private readonly jumpscare = new JumpscareSequence();
  private waitingScareModel: Hunter | null = null;
  private activeScareHunter: Hunter | null = null;
  private routeActive = true;
  private rafId = 0;
  private cancelScoreAnim: (() => void) | null = null;
  private readonly cleanups: Array<() => void> = [];
  private readonly onStateChange?: (state: GameState) => void;
  private readonly onPulse?: () => void;

  constructor(canvas: HTMLCanvasElement, options: EchoMazeGameOptions = {}) {
    this.onStateChange = options.onStateChange;
    this.onPulse = options.onPulse;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.98;
    // No scene light or mesh casts/receives shadows; keeping shadowMap disabled avoids
    // unused USE_SHADOWMAP shader code and empty shadow passes every frame.
    this.renderer.shadowMap.enabled = false;

    // Lightweight procedural studio IBL gives metallic items, exit gate bevels,
    // revealed steel conduits, and Naiwa's glossy frog eyes razor-sharp reflections.
    // Unrevealed maze geometry still clips to exact #000000 via visibilityAt().
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = 0.85;
    this.jumpscare.setEnvironment(this.envRenderTarget.texture);
    roomEnv.dispose();
    pmrem.dispose();

    this.scene.background = new THREE.Color('#000000');
    this.scene.fog = new THREE.FogExp2('#000000', 0.02);

    this.camera.position.y = 1.62;

    // No real SpotLight: visibility is decided entirely by the reveal shader
    // in world.ts. Mixing a Three light with a shader that clips at a hard
    // radius produced two contradictory falloffs, and the real light leaked
    // illumination past the point where the shader had already gone black.
    this.scene.add(this.camera);

    // Initialize fixed-size PointLight pools permanently attached to the scene.
    for (let i = 0; i < EchoMazeGame.ITEM_LIGHT_POOL_SIZE; i += 1) {
      const light = new THREE.PointLight('#ffffff', 0, 6.8, 2);
      this.itemLightPool.push(light);
      this.scene.add(light);
    }
    for (let i = 0; i < EchoMazeGame.HUNTER_LIGHT_PAIRS; i += 1) {
      const body = new THREE.PointLight('#FFE6B3', 0, 5.4, 2);
      const rim = new THREE.PointLight('#FFD27A', 0, 4.0, 2);
      this.hunterLightPool.push({ body, rim });
      this.scene.add(body, rim);
    }

    const beltSlot = (kind: ItemKind) => {
      const slot = document.querySelector<HTMLElement>(`[data-belt-item="${kind}"]`);
      return { slot, count: slot?.querySelector<HTMLElement>('.belt-slot-count') ?? null };
    };
    this.hudEls = {
      cooldown: document.getElementById('echo-cooldown'),
      runTime: document.getElementById('run-time'),
      runEchoes: document.getElementById('run-echoes'),
      runPickups: document.getElementById('run-pickups'),
      activeItems: document.getElementById('active-items'),
      exitDist: document.getElementById('exit-distance'),
      exitDir: document.getElementById('exit-direction'),
      exitArrow: document.getElementById('exit-bearing-arrow'),
      staminaMeter: document.getElementById('stamina-meter'),
      staminaLabel: document.getElementById('stamina-label'),
      staminaValue: document.getElementById('stamina-value'),
      staminaFill: document.getElementById('stamina-fill'),
      itemBelt: document.getElementById('item-belt'),
      beltHint: document.getElementById('belt-selected-hint'),
      crosshair: document.querySelector<HTMLElement>('.crosshair'),
      pauseAudioHint: document.getElementById('pause-audio-hint'),
      pauseAudioText: document.getElementById('pause-audio-text'),
      pauseAudioAction: document.getElementById('pause-audio-action'),
      beltSlots: {
        freeze: beltSlot('freeze'),
        speed: beltSlot('speed'),
        phase: beltSlot('phase'),
      },
      fxLayers: {
        freeze: document.getElementById('fx-freeze'),
        speed: document.getElementById('fx-speed'),
        phase: document.getElementById('fx-phase'),
      },
    };

    this.setupEvents(canvas);

    // Minimap is optional: if the canvas is missing the game still runs, it
    // just loses the navigation aid.
    const minimapCanvas = document.getElementById('minimap') as HTMLCanvasElement | null;
    this.minimap = minimapCanvas ? new Minimap(minimapCanvas) : null;

    preloadItemTemplates();
    preloadMilkDragonTemplate();
    this.buildLevel(this.difficulty, this.seed);
    clearOldMedalCaches();
    this.audio.setMuted(isAudioMuted());
    this.syncAudioToggleUi(isAudioMuted());
    this.cleanups.push(
      onAudioMuteChange((muted) => {
        this.audio.setMuted(muted);
        this.syncAudioToggleUi(muted);
      }),
    );
    this.syncMedalDeck({ best: {} });
    if (!this.testMode) {
      void this.refreshMenuBoard();
    }
    this.resize(true);
    this.render();

    const bindClick = (id: string, handler: (event: MouseEvent) => void): void => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('click', handler);
      this.cleanups.push(() => el.removeEventListener('click', handler));
    };

    const startBtn = document.getElementById('start-game');
    bindClick('start-game', (event) => {
      if (startBtn instanceof HTMLElement) triggerRipple(startBtn, event.clientX, event.clientY);
      uiAudio.play('start');
      this.startGame();
    });
    bindClick('restart', () => {
      uiAudio.play('start');
      this.restart();
    });
    bindClick('restart-from-pause', () => {
      uiAudio.play('start');
      this.restart();
    });
    bindClick('menu-from-pause', () => {
      uiAudio.play('back');
      this.showMenu();
    });
    bindClick('resume', () => {
      uiAudio.play('click');
      this.resumeGame();
    });
    bindClick('menu-from-victory', () => {
      uiAudio.play('back');
      this.showMenu();
    });
    bindClick('menu-from-death', () => {
      uiAudio.play('back');
      this.showMenu();
    });
    bindClick('next-level', () => {
      uiAudio.play('start');
      this.nextLevel();
    });

    const stageSelector = document.getElementById('stage-selector');
    const medalRack = document.getElementById('medal-rack');
    const selectTier = (tier: DifficultyId | undefined) => {
      if (!tier || !DIFFICULTY_ORDER.includes(tier)) return;
      this.difficulty = tier;
      this.renderDifficultySelection();
      void this.audio.start();
    };
    const onStageClick = (event: MouseEvent) => {
      const btn = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-difficulty]') : null;
      selectTier(btn?.dataset.difficulty as DifficultyId | undefined);
    };
    const onStageKeyDown = (event: KeyboardEvent) => {
      const idx = DIFFICULTY_ORDER.indexOf(this.difficulty);
      let nextIdx = -1;
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % DIFFICULTY_ORDER.length;
      else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + DIFFICULTY_ORDER.length) % DIFFICULTY_ORDER.length;
      else if (event.key === 'Home') nextIdx = 0;
      else if (event.key === 'End') nextIdx = DIFFICULTY_ORDER.length - 1;
      if (nextIdx < 0) return;
      event.preventDefault();
      this.difficulty = DIFFICULTY_ORDER[nextIdx];
      this.renderDifficultySelection();
      stageSelector?.querySelector<HTMLElement>(`[data-difficulty="${this.difficulty}"]`)?.focus();
      void this.audio.start();
      uiAudio.play('select', nextIdx);
    };
    const onMedalRackClick = (event: MouseEvent) => {
      const slot = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-medal-tier]') : null;
      selectTier(slot?.dataset.medalTier as DifficultyId | undefined);
    };
    if (stageSelector) {
      stageSelector.addEventListener('click', onStageClick);
      stageSelector.addEventListener('keydown', onStageKeyDown);
      this.cleanups.push(() => {
        stageSelector.removeEventListener('click', onStageClick);
        stageSelector.removeEventListener('keydown', onStageKeyDown);
      });
    }
    if (medalRack) {
      medalRack.addEventListener('click', onMedalRackClick);
      this.cleanups.push(() => medalRack.removeEventListener('click', onMedalRackClick));
    }
    this.renderDifficultySelection();
  }

  private syncAudioToggleUi(muted: boolean): void {
    const { pauseAudioHint, pauseAudioText, pauseAudioAction } = this.hudEls;
    if (pauseAudioHint) pauseAudioHint.dataset.muted = String(muted);
    if (pauseAudioText) pauseAudioText.textContent = muted ? '已静音' : '声音已开启';
    if (pauseAudioAction) pauseAudioAction.textContent = muted ? '开启' : '静音';
  }

  private syncMedalDeck(state: MedalsState): void {
    this.currentMedalsState = state;
    renderStageSelector(document.getElementById('stage-selector'), state, this.difficulty);
    renderMedalRack(document.getElementById('medal-rack'), state, this.difficulty);
    renderMedalProgressSummary(document.getElementById('medal-progress-summary'), state);
    this.renderStageBrief();
  }

  private renderStageBrief(): void {
    const brief = document.getElementById('launch-stage-brief');
    if (!brief) return;
    const cfg = getActiveSettings().difficulties[this.difficulty];
    const earned = this.currentMedalsState.best[this.difficulty] !== undefined;
    brief.replaceChildren();

    const identity = document.createElement('div');
    identity.className = 'brief-identity';
    const dot = document.createElement('span');
    dot.className = `diff-dot tier-${this.difficulty}`;
    dot.setAttribute('aria-hidden', 'true');
    const name = document.createElement('strong');
    name.className = 'brief-name';
    name.textContent = cfg.label;
    const specs = document.createElement('span');
    specs.className = 'brief-specs mono';
    specs.textContent = `${cfg.cols}×${cfg.rows} · ${cfg.hunters} 猎手 · 回声 ${cfg.pulseRange}m · 冲刺 ${cfg.sprintDuration}s`;
    identity.append(dot, name, specs);

    const status = document.createElement('span');
    status.className = `brief-medal-chip tier-${this.difficulty}${earned ? ' is-earned' : ' is-locked'}`;
    status.textContent = earned ? `已解锁「${cfg.medal}」` : `通关解锁「${cfg.medal}」`;

    brief.append(identity, status);
  }

  private emitState(): void {
    this.onStateChange?.(this.state);
  }

  private renderDifficultySelection(): void {
    const activeDifficulties = getActiveSettings().difficulties;
    document.querySelectorAll<HTMLElement>('[data-difficulty]').forEach((element) => {
      const tier = element.dataset.difficulty as DifficultyId | undefined;
      const selected = tier === this.difficulty;
      element.classList.toggle('active', selected);
      element.classList.toggle('is-selected', selected);
      element.setAttribute('aria-pressed', String(selected));
      if (tier && activeDifficulties[tier]) {
        const meta = element.querySelector<HTMLElement>('.diff-meta');
        if (meta) meta.textContent = `${activeDifficulties[tier].cols}×${activeDifficulties[tier].rows}`;
        const hunters = element.querySelector<HTMLElement>('.stage-hunter-meta');
        if (hunters) hunters.textContent = `${activeDifficulties[tier].hunters} 猎手`;
      }
    });
    document.querySelectorAll<HTMLElement>('[data-medal-tier]').forEach((element) => {
      const tier = element.dataset.medalTier as DifficultyId | undefined;
      const linked = tier === this.difficulty;
      element.classList.toggle('is-linked', linked);
    });
    this.renderStageBrief();
    renderPersonalSummary(
      document.getElementById('personal-summary'),
      this.competitionSnapshot,
      this.difficulty,
      this.currentMedalsState,
      { showTime: false },
    );
  }

  private setupEvents(canvas: HTMLCanvasElement): void {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'KeyM' && !e.repeat) {
        const target = e.target instanceof HTMLElement ? e.target : null;
        if (target && target.closest('input, textarea, select, [contenteditable="true"]')) return;
        setAudioMuted(!isAudioMuted());
        return;
      }
      if (!this.routeActive || this.state !== 'playing') return;
      if (e.code === 'Tab') {
        e.preventDefault();
        if (!e.repeat) this.cycleSelectedItem();
        return;
      }
      if (e.code === 'KeyE') {
        e.preventDefault();
        if (!e.repeat) this.useSelectedItem();
        return;
      }
      this.keyState.add(e.code);
      if (e.code === 'KeyQ' || e.code === 'Space') {
        e.preventDefault();
        this.tryPulse();
      }
      if (e.code === 'Escape') {
        this.pauseGame();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.keyState.delete(e.code);
    };

    const onMouseMove = (e: MouseEvent) => {
      if (this.routeActive && this.pointerLocked && this.state === 'playing') {
        this.mouseMovement.x += e.movementX;
        this.mouseMovement.y += e.movementY;
      }
    };

    const onCanvasClick = async () => {
      if (!this.routeActive) return;
      if (this.state === 'playing' && !this.pointerLocked) {
        try {
          await canvas.requestPointerLock();
          await this.audio.start();
        } catch {
          // Pointer lock failed or already locked
        }
      }
      if (this.state === 'playing' && this.pointerLocked) {
        this.tryPulse();
      }
    };

    const onPointerLockChange = () => {
      const wasLocked = this.pointerLocked;
      this.pointerLocked = document.pointerLockElement === canvas;
      // Browsers can consume Esc before a DOM keydown while releasing the
      // pointer. Losing an active gameplay lock must pause, not keep moving.
      if (wasLocked && !this.pointerLocked && this.state === 'playing') {
        this.clearInput(); this.pauseGame();
      }
    };

    const onBlur = () => { this.clearInput(); this.pauseGame(); };
    const onFocus = () => { if (this.routeActive && !this.testMode && this.state === 'menu') void this.refreshMenuBoard(); };
    const onVisibility = () => {
      this.syncLoopState();
      if (this.routeActive && !document.hidden && !this.testMode && this.state === 'menu') void this.refreshMenuBoard();
    };
    const onViewportResize = () => {
      this.viewportDirty = true;
      if (this.routeActive && !this.rafId && this.world) {
        this.resize(true);
        this.render();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('click', onCanvasClick);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    window.addEventListener('resize', onViewportResize, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    let canvasObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      canvasObserver = new ResizeObserver(onViewportResize);
      canvasObserver.observe(canvas);
    }

    this.cleanups.push(() => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('click', onCanvasClick);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('resize', onViewportResize);
      document.removeEventListener('visibilitychange', onVisibility);
      canvasObserver?.disconnect();
    });
  }

  private buildLevel(difficultyId: DifficultyId, seed: number): void {
    this.waitingScareModel = null;
    this.activeScareHunter?.endJumpscare();
    this.activeScareHunter = null;
    this.jumpscare.clear();
    this.audio.resetAfterScare();
    this.runSettings = getActiveSettings();
    this.audio.configureMedia(this.runSettings.media);
    const config = this.runSettings.difficulties[difficultyId];
    this.rng = createSeededRandom(seed);
    this.level = buildLevel(config, seed, () => this.rng());
    this.exitCentre = cellCentre(this.level.exit.col, this.level.exit.row, this.level.cols, this.level.rows);

    // Detach previous level objects from the scene before building the next level,
    // but defer material/geometry disposal until AFTER renderer.compile() so Three.js's
    // WebGLProgram cache refcounts stay > 0 across restarts & difficulty switches (0 recompiles).
    const prevWorld = this.world;
    const prevHunters = this.hunters.splice(0);
    const prevItems = this.items.splice(0);
    if (prevWorld) this.scene.remove(prevWorld.group);
    prevHunters.forEach((h) => this.scene.remove(h.group));
    prevItems.forEach((i) => this.scene.remove(i.group));

    this.world = buildWorld(this.level, this.renderer.capabilities.getMaxAnisotropy());
    this.scene.add(this.world.group);
    this.minimap?.setLevel(this.level);
    if (!this.scene.children.includes(this.camera)) this.scene.add(this.camera);

    this.echo.configure(config.pulseRange, config.pulseCooldown, config.revealDuration);

    for (let i = 0; i < config.hunters; i += 1) {
      const hunter = new Hunter(i);
      const spawn = this.level.hunters[i];
      hunter.spawn(
        this.level,
        {
          speed: config.hunterSpeed,
          memory: config.hunterMemory,
          pulseBoost: config.hunterPulseBoost,
          pulseBoostDuration: config.pulseBoostDuration,
        },
        spawn.phase,
        () => this.rng(),
      );
      hunter.placeAt(spawn.col, spawn.row);
      this.hunters.push(hunter);
      this.scene.add(hunter.group);
    }

    this.level.items.forEach((spawn, index) => {
      const centre = cellCentre(spawn.col, spawn.row, this.level.cols, this.level.rows);
      const item = new ItemPickup(spawn.kind, spawn.col, spawn.row, centre.x, centre.z, index * 0.7);
      this.items.push(item);
      this.scene.add(item.group);
    });

    // Face the cleanest, longest hunter-free open corridor leaving the spawn cell so the
    // player opens onto a legible, safe escape route rather than a wall or oncoming hunter.
    const spawnYaw = this.spawnYawFacingOpenCorridor(this.level.start);
    this.player.reset(this.level.start.col, this.level.start.row, this.level.cols, this.level.rows, spawnYaw);
    this.player.configureSprint(config.sprintDuration, config.sprintRecovery);
    this.camera.position.copy(this.player.position);
    this.camera.rotation.set(0, 0, 0, 'YXZ');
    this.camera.rotation.y = this.player.yaw;

    // Pre-compile (or bind cached programs for) all new scene materials before disposing
    // the previous level so restarting/switching difficulties never recompiles shaders.
    this.world.setExitRenderVisible(true);
    for (const item of this.items) item.setRenderVisible(true);
    for (const hunter of this.hunters) hunter.setRenderVisible(true);
    this.renderer.compile(this.scene, this.camera);

    const firstHunter = this.hunters[0];
    if (firstHunter) {
      if (firstHunter.modelLoaded) {
        this.jumpscare.precompile(this.renderer, firstHunter.group);
      } else {
        void firstHunter.modelReady.then(() => {
          if (this.disposed || this.hunters[0] !== firstHunter || !firstHunter.modelLoaded) return;
          firstHunter.setRenderVisible(true);
          this.renderer.compile(this.scene, this.camera);
          this.jumpscare.precompile(this.renderer, firstHunter.group);
          if (this.world) this.syncPooledLightsAndCulling();
        });
      }
    }

    prevWorld?.dispose();
    prevHunters.forEach((h) => h.dispose());
    prevItems.forEach((i) => i.dispose());
  }

  /**
   * Pick the best initial yaw among the spawn cell's open exits:
   * prefers an escape direction leading away from nearby hunters with the longest clear sightline.
   * Camera forward is (-sin yaw, 0, -cos yaw).
   */
  private spawnYawFacingOpenCorridor(cell: { col: number; row: number }): number {
    const { maze, cols, rows, hunters } = this.level;
    const mazeCell = maze.cells[cell.row * cols + cell.col];
    if (!mazeCell) return 0;

    const dirs: ReadonlyArray<{
      key: 'n' | 's' | 'e' | 'w';
      dc: number;
      dr: number;
      yaw: number;
    }> = [
      { key: 'n', dc: 0, dr: -1, yaw: 0 },
      { key: 's', dc: 0, dr: 1, yaw: Math.PI },
      { key: 'e', dc: 1, dr: 0, yaw: -Math.PI / 2 },
      { key: 'w', dc: -1, dr: 0, yaw: Math.PI / 2 },
    ];

    const startDist = distanceField(maze, cell);
    let bestYaw = 0;
    let bestScore = -Infinity;

    for (const d of dirs) {
      if (mazeCell[d.key]) continue;
      const nc = cell.col + d.dc;
      const nr = cell.row + d.dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;

      const sight = corridorSightLength(maze, cell, d.key);
      const nbDist = distanceField(maze, { col: nc, row: nr });
      let nearestHunterDist = cols + rows;
      let huntersOnBranch = 0;
      for (const h of hunters) {
        const hIdx = h.row * cols + h.col;
        const distFromNb = nbDist[hIdx];
        if (distFromNb >= 0 && distFromNb < nearestHunterDist) nearestHunterDist = distFromNb;
        if (distFromNb >= 0 && startDist[hIdx] >= 0 && distFromNb < startDist[hIdx]) {
          huntersOnBranch += 1;
        }
      }
      // Strongly prefer corridors with no hunter approaching down them, farther nearest hunter,
      // and a longer straight sightline on frame 1.
      const score = (huntersOnBranch === 0 ? 100 : -huntersOnBranch * 25) + nearestHunterDist * 3 + Math.min(sight, 6) * 4;
      if (score > bestScore) {
        bestScore = score;
        bestYaw = d.yaw;
      }
    }

    return bestYaw;
  }

  private clearInput(): void {
    this.keyState.clear(); this.mouseMovement.x = 0; this.mouseMovement.y = 0;
    this.player.velocity.set(0, 0, 0);
  }

  private requestPointerLock(): void {
    const result = this.renderer.domElement.requestPointerLock();
    if (result) void result.catch(() => {});
  }

  /**
   * 5-ray horizontal visibility check against solid floor-to-ceiling maze walls.
   * Always returns true inside 4.5m or while phasing so peeking entities never pop.
   */
  private isSphereUnoccluded(
    px: number,
    pz: number,
    tx: number,
    tz: number,
    margin: number,
    segments: WallSegment[],
  ): boolean {
    const dx = tx - px;
    const dz = tz - pz;
    const distSq = dx * dx + dz * dz;
    if (this.player.phasing || distSq <= 4.5 * 4.5) return true;
    if (!segmentHitsWall(px, pz, tx, tz, segments)) return true;
    const invDist = 1 / Math.sqrt(distSq);
    const perpX = -dz * invDist;
    const perpZ = dx * invDist;
    const txL = tx + perpX * margin;
    const tzL = tz + perpZ * margin;
    const txR = tx - perpX * margin;
    const tzR = tz - perpZ * margin;
    if (!segmentHitsWall(px, pz, txL, tzL, segments)) return true;
    if (!segmentHitsWall(px, pz, txR, tzR, segments)) return true;
    const camX = perpX * 0.45;
    const camZ = perpZ * 0.45;
    if (!segmentHitsWall(px + camX, pz + camZ, txL, tzL, segments)) return true;
    if (!segmentHitsWall(px - camX, pz - camZ, txR, tzR, segments)) return true;
    return false;
  }

  private syncPooledLightsAndCulling(): void {
    const px = this.player.position.x;
    const pz = this.player.position.z;
    const segments = this.level.wallSegments;

    this.camera.updateMatrixWorld();
    this.cullProjScreen.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.cullFrustum.setFromProjectionMatrix(this.cullProjScreen);

    // 1. Frustum + wall-occlusion cull items, and bind fixed item PointLight pool to nearest active items.
    const nearItems = this.nearestItemsScratch;
    nearItems.length = 0;
    const maxVisibleItemD2 = 22 * 22;
    const maxOccludedItemD2 = 9 * 9;
    for (let i = 0; i < this.items.length; i += 1) {
      const item = this.items[i];
      const lightIntensity = item.activeLightIntensity;
      if (lightIntensity <= 0.01) {
        item.setRenderVisible(false);
        continue;
      }
      const ix = item.group.position.x;
      const iz = item.group.position.z;
      const dx = ix - px;
      const dz = iz - pz;
      const d2 = dx * dx + dz * dz;
      this.cullSphere.center.set(ix, 0.96, iz);
      this.cullSphere.radius = 1.3;
      const inView =
        this.cullFrustum.intersectsSphere(this.cullSphere) &&
        this.isSphereUnoccluded(px, pz, ix, iz, 0.85, segments);
      item.setRenderVisible(inView);
      if (d2 <= (inView ? maxVisibleItemD2 : maxOccludedItemD2)) {
        nearItems.push({ item, d2 });
      }
    }
    nearItems.sort((a, b) => a.d2 - b.d2);
    for (let i = 0; i < this.itemLightPool.length; i += 1) {
      const light = this.itemLightPool[i];
      if (i < nearItems.length) {
        const item = nearItems[i].item;
        item.getLightWorldPosition(light.position);
        light.color.copy(item.lightColor);
        light.intensity = item.activeLightIntensity;
      } else {
        light.intensity = 0;
      }
    }

    // 2. Frustum + wall-occlusion cull 43.8k-tri hunter rigs and bind fixed hunter PointLight pool.
    const nearHunters = this.nearestHuntersScratch;
    nearHunters.length = 0;
    const maxVisibleHunterD2 = 20 * 20;
    const maxOccludedHunterD2 = 8 * 8;
    this.cullSphere.radius = 2.25;
    for (let i = 0; i < this.hunters.length; i += 1) {
      const hunter = this.hunters[i];
      const hx = hunter.position.x;
      const hz = hunter.position.z;
      const dx = hx - px;
      const dz = hz - pz;
      const d2 = dx * dx + dz * dz;

      let inView: boolean;
      if (hunter === this.activeScareHunter) {
        inView = true;
      } else {
        this.cullSphere.center.set(hx, 1.0, hz);
        inView =
          this.cullFrustum.intersectsSphere(this.cullSphere) &&
          this.isSphereUnoccluded(px, pz, hx, hz, 1.0, segments);
      }
      hunter.setRenderVisible(inView);
      if (d2 <= (inView ? maxVisibleHunterD2 : maxOccludedHunterD2)) {
        nearHunters.push({ hunter, d2 });
      }
    }
    nearHunters.sort((a, b) => a.d2 - b.d2);
    for (let i = 0; i < this.hunterLightPool.length; i += 1) {
      const pair = this.hunterLightPool[i];
      if (i < nearHunters.length) {
        nearHunters[i].hunter.writePooledLights(pair.body, pair.rim);
      } else {
        pair.body.intensity = 0;
        pair.rim.intensity = 0;
      }
    }

    // 3. Frustum + wall-occlusion cull the 9.7k-tri exit gate visuals (keeping its PointLights mounted).
    const exitPoint = this.exitCentre;
    this.cullSphere.center.set(exitPoint.x, 1.5, exitPoint.z);
    this.cullSphere.radius = 2.6;
    const exitVisible =
      this.cullFrustum.intersectsSphere(this.cullSphere) &&
      this.isSphereUnoccluded(px, pz, exitPoint.x, exitPoint.z, 1.4, segments);
    this.world.setExitRenderVisible(exitVisible);
  }

  private renderScene(): void {
    if (!this.world) return;
    this.player.applyCamera(this.camera, 72);
    this.syncPooledLightsAndCulling();
    const echoState = this.echo.state;
    this.world.updateReveal({ playerPos: this.player.position, echo: echoState, time: this.time });

    if (this.state !== 'playing') return;

    // Reuse scratch arrays to avoid per-frame GC allocations in minimap.draw.
    const hunters = this.minimapHunters;
    hunters.length = this.hunters.length;
    for (let i = 0; i < this.hunters.length; i += 1) {
      const h = this.hunters[i];
      const slot = hunters[i];
      if (slot) {
        slot.x = h.position.x;
        slot.z = h.position.z;
        slot.frozen = h.isFrozen;
      } else {
        hunters[i] = { x: h.position.x, z: h.position.z, frozen: h.isFrozen };
      }
    }
    const items = this.minimapItems;
    let itemCount = 0;
    for (let i = 0; i < this.items.length; i += 1) {
      const it = this.items[i];
      if (it.collected) continue;
      const slot = items[itemCount];
      if (slot) {
        slot.x = it.group.position.x;
        slot.z = it.group.position.z;
        slot.kind = it.kind;
      } else {
        items[itemCount] = { x: it.group.position.x, z: it.group.position.z, kind: it.kind };
      }
      itemCount += 1;
    }
    items.length = itemCount;

    this.minimap?.draw(this.player.position.x, this.player.position.z, this.player.yaw, echoState, {
      hunters,
      items,
    });
  }

  /** Screenshot hooks never submit scores or grant medals. */
  async setState(name: string): Promise<void> {
    if (!this.testMode) return;
    const supported = ['menu', 'active-play', 'echo', 'hunter', 'hunter-walk', 'hunter-run', 'items', 'exit', 'jumpscare', 'paused', 'victory', 'death', 'hard'];
    if (!supported.includes(name)) throw new Error(`Unknown capture state: ${name}`);
    if (name === 'menu') { this.showMenu(); return; }
    const difficulty: DifficultyId = name === 'hard' ? 'hard' : 'tutorial';
    this.difficulty = difficulty;
    // Respect the seed supplied by the verification hook instead of silently
    // replacing it with a fixed value inside every named state.
    this.restart();
    this.hunters.forEach((hunter) => hunter.freeze(3600));
    if (name === 'echo') { this.tryPulse(); this.echo.update(0.7); }
    if (name === 'hunter' || name === 'hunter-walk' || name === 'hunter-run') {
      const first = this.hunters[0];
      await first.modelReady;
      const dist = name === 'hunter' ? 3.8 : 3.2;
      const x = this.player.position.x - Math.sin(this.player.yaw) * dist;
      const z = this.player.position.z - Math.cos(this.player.yaw) * dist;
      first.position.set(x, 0, z);
      first.group.position.copy(first.position);
      first.group.rotation.y = name === 'hunter' ? this.player.yaw : this.player.yaw + 0.52;
      if (name === 'hunter-walk') first.previewLocomotion(2.3, 0.34, false);
      else if (name === 'hunter-run') first.previewLocomotion(4.8, 0.28, true);
      else first.previewLocomotion(2.1, 0.2, false);
      this.tryPulse();
      this.echo.update(0.55);
    }
    if (name === 'items') {
      const fwdX = -Math.sin(this.player.yaw);
      const fwdZ = -Math.cos(this.player.yaw);
      const rightX = Math.cos(this.player.yaw);
      const rightZ = -Math.sin(this.player.yaw);
      const kinds: ItemKind[] = ['freeze', 'speed', 'phase'];
      this.items.forEach((item) => { item.group.visible = false; });
      kinds.forEach((kind, idx) => {
        const lateral = (idx - 1) * 1.12;
        const px = this.player.position.x + fwdX * 2.55 + rightX * lateral;
        const pz = this.player.position.z + fwdZ * 2.55 + rightZ * lateral;
        const preview = new ItemPickup(kind, 0, 0, px, pz, idx * 0.9);
        preview.update(0.016, 1.2);
        this.items.push(preview);
        this.scene.add(preview.group);
      });
      this.tryPulse();
      this.echo.update(0.45);
      await new Promise((r) => setTimeout(r, 250));
    }
    if (name === 'exit') {
      const exitPoint = cellCentre(this.level.exit.col, this.level.exit.row, this.level.cols, this.level.rows);
      const exitCell = this.level.maze.cells[this.level.exit.row * this.level.cols + this.level.exit.col];
      let dx = 0; let dz = 1;
      if (exitCell && !exitCell.n) { dx = 0; dz = -1; }
      else if (exitCell && !exitCell.s) { dx = 0; dz = 1; }
      else if (exitCell && !exitCell.e) { dx = 1; dz = 0; }
      else if (exitCell && !exitCell.w) { dx = -1; dz = 0; }
      this.player.position.set(exitPoint.x + dx * 3.15, 1.62, exitPoint.z + dz * 3.15);
      this.player.yaw = Math.atan2(dx, dz);
      this.player.pitch = -0.05;
      this.tryPulse();
      this.echo.update(0.45);
      await new Promise((r) => setTimeout(r, 250));
    }
    if (name === 'jumpscare') {
      await this.hunters[0].modelReady;
      this.beginJumpscare(this.hunters[0]);
      this.jumpscare.update(0.22);
      this.activeScareHunter?.animateJumpscare(this.jumpscare.seconds);
    }
    if (name === 'paused') this.pauseGame();
    if (name === 'death') this.finishDeath();
    if (name === 'victory') {
      this.state = name;
      this.emitState();
      this.hideAllScreens();
      document.getElementById(`${name}-screen`)!.classList.remove('hidden');
      const fixture = scoreRun({ runId: this.runId, difficulty: this.difficulty,
        timeMs: 42000, echoes: 4, pickups: Math.min(2, this.level.items.length),
        spawnedItems: this.level.items.length, seed: this.seed });
      this.lastResult = fixture;
      this.paintResult(fixture);
      this.syncLoopState();
    }
    this.render();
  }

  setPausedForScreenshot(paused: boolean): void { if (this.testMode) this.screenshotPaused = paused; }
  setReducedMotion(reduced: boolean): void { this.player.reducedMotion = reduced; }
  hideDebugUi(): void { /* No development UI is visible in production. */ }
  seedLevel(seed: number): void {
    if (this.testMode) {
      this.lockedTestSeed = seed >>> 0;
      this.seed = this.lockedTestSeed;
      this.restart();
    }
  }

  private startGame(): void {
    // Refresh at menu boundaries, but never lose pointer-lock activation awaiting
    // a network round trip. While refreshing, a second intentional click starts.
    if (!this.testMode && !this.settingsAvailable) {
      const originState = this.state;
      const originAttempt = this.attemptId;
      void this.refreshSettings().then(() => {
        if (this.state === originState && this.attemptId === originAttempt) this.startGame();
      });
      return;
    }
    // Normal Start/Retry/Next all draw a fresh maze. Only the explicit QA seed
    // hook overrides randomness so capture and physics tests stay reproducible.
    this.seed = this.lockedTestSeed ?? createRandomSeed(this.seed);
    this.attemptId += 1;
    this.runId = crypto.randomUUID().replaceAll('-', '');
    this.state = 'playing';
    this.runTime = 0;
    this.echoCount = 0;
    this.pickupCount = 0;
    this.lastResult = null;
    this.stepTimer = 0;
    this.waitingScareModel = null;
    this.activeScareHunter?.endJumpscare();
    this.activeScareHunter = null;
    this.resetInventoryAndFx();
    this.hudCache = {
      time: '',
      echoes: '',
      pickups: '',
      exitDist: '',
      exitDir: '',
      cooldown: '',
      bearing: '',
      staminaRatio: '',
      staminaValue: '',
      staminaLabel: '',
      staminaSprinting: false,
      staminaExhausted: false,
      staminaLow: false,
      staminaRecharging: false,
    };
    this.jumpscare.clear();
    this.audio.resetAfterScare();
    this.clearInput();
    this.buildLevel(this.difficulty, this.seed);
    this.runCloudEligible = !this.testMode && this.cloudConfigVerified;
    this.updateHUD();

    this.audio.setMusicEnabled(true);
    this.emitState();
    this.hideAllScreens();
    document.getElementById('hud')!.classList.remove('hidden');
    this.minimap?.invalidateLayout();
    this.resize(true);
    this.render();
    this.syncLoopState();
    // QA-state setup stays silent; an actual Start gesture unlocks audio in
    // either build mode, without awaiting asset loads or losing activation.
    if (!this.testMode || navigator.userActivation?.isActive) {
      void this.audio.start(); this.requestPointerLock();
    }
  }

  private restart(): void {
    if (!this.testMode) this.settingsAvailable = false;
    this.startGame();
  }

  private async refreshSettings(): Promise<boolean> {
    if (this.testMode) { this.settingsAvailable = true; return true; }
    if (this.settingsRefresh) return this.settingsRefresh;
    this.settingsAvailable = false;
    this.cloudConfigVerified = false;
    const status = document.getElementById('settings-status');
    if (status) status.textContent = '正在准备关卡…';
    const task = (async () => {
      try {
        await loadGameSettings(true);
        this.settingsAvailable = true;
        this.cloudConfigVerified = true;
        if (status) status.textContent = '关卡已就绪';
        if (this.state === 'menu') {
          this.audio.configureMedia(getActiveSettings().media);
          this.syncMedalDeck(loadMedals());
          this.renderDifficultySelection();
        }
        return true;
      } catch {
        this.settingsAvailable = true; // The local defaults still allow offline play, never cloud scores.
        if (status) status.textContent = '离线模式 · 可随时探索';
        return false;
      }
    })();
    this.settingsRefresh = task;
    try { return await task; }
    finally { if (this.settingsRefresh === task) this.settingsRefresh = null; }
  }

  /** Preserve the current run when navigating to another SPA route. */
  prepareForAdminNavigation(): void {
    this.clearInput();
    this.pauseGame();
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Suspends/resumes RAF loop across SPA route transitions without recreating WebGL. */
  setRouteActive(active: boolean): void {
    if (this.routeActive === active) return;
    this.routeActive = active;
    if (!active) {
      this.prepareForAdminNavigation();
      this.audio.setMusicEnabled(false);
      this.syncLoopState();
      return;
    }
    this.lastTime = performance.now();
    this.resize(true);
    if (!this.needsAnimationLoop()) this.render();
    this.syncLoopState();
    if (this.state === 'menu') {
      if (!this.testMode) void this.refreshMenuBoard();
    }
    this.emitState();
  }

  /** Re-syncs cached leaderboard identity after SPA sign-out without full page reload. */
  refreshAuthAndBoard(): void {
    this.leaderboard.resetIdentity();
    this.competitionSnapshot = null;
    if (!this.testMode) void this.refreshMenuBoard();
  }

  get currentState(): GameState {
    return this.state;
  }

  private pauseGame(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.emitState();
    this.clearInput();
    this.hideAllScreens();
    document.getElementById('pause-screen')!.classList.remove('hidden');
    document.exitPointerLock();
    this.render();
    this.syncLoopState();
  }

  private resumeGame(): void {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.emitState();
    this.hideAllScreens();
    document.getElementById('hud')!.classList.remove('hidden');
    this.minimap?.invalidateLayout();
    this.syncLoopState();
    this.requestPointerLock();
  }

  private showMenu(): void {
    this.audio.setMusicEnabled(false);
    this.state = 'menu';
    this.emitState();
    this.waitingScareModel = null;
    this.activeScareHunter?.endJumpscare();
    this.activeScareHunter = null;
    this.resetInventoryAndFx();
    this.jumpscare.clear();
    this.audio.resetAfterScare();
    this.clearInput();
    this.hideAllScreens();
    document.getElementById('menu-screen')!.classList.remove('hidden');
    this.syncMedalDeck(this.testMode ? this.currentMedalsState : loadMedals());
    this.renderDifficultySelection();
    if (!this.testMode) {
      void this.refreshMenuBoard();
    }
    document.exitPointerLock();
    this.render();
    this.syncLoopState();
  }

  private nextLevel(): void {
    const index = DIFFICULTY_ORDER.indexOf(this.difficulty);
    if (index < DIFFICULTY_ORDER.length - 1) {
      this.difficulty = DIFFICULTY_ORDER[index + 1];
    }
    this.renderDifficultySelection();
    if (!this.testMode) this.settingsAvailable = false;
    this.startGame();
  }

  private clearActiveItemBadges(): void {
    this.activeItemBadges.forEach(({ el }) => el.remove());
    this.activeItemBadges.clear();
  }

  private resetInventoryAndFx(): void {
    this.inventory = { freeze: 0, speed: 0, phase: 0 };
    this.selectedItem = null;
    this.activeEffects.clear();
    this.activeEffectDuration.clear();
    this.clearActiveItemBadges();
    this.clearScreenFx();
    for (const kind of EchoMazeGame.ITEM_ORDER) {
      const slotTimer = this.beltAnimTimers[kind];
      if (slotTimer !== undefined) {
        window.clearTimeout(slotTimer);
        delete this.beltAnimTimers[kind];
      }
      this.hudEls.beltSlots[kind].slot?.classList.remove('is-just-picked', 'is-just-used');
    }
    if (this.emptyShakeTimer !== null) {
      window.clearTimeout(this.emptyShakeTimer);
      this.emptyShakeTimer = null;
    }
    this.hudEls.itemBelt?.classList.remove('is-empty-shake');
    this.hudEls.staminaMeter?.classList.remove('is-sprinting', 'is-exhausted', 'is-low', 'is-recharging');
    this.beltDirty = true;
    this.renderItemBelt();
  }

  private clearScreenFx(): void {
    for (const kind of EchoMazeGame.ITEM_ORDER) {
      const timer = this.fxBurstTimers[kind];
      if (timer !== undefined) {
        window.clearTimeout(timer);
        delete this.fxBurstTimers[kind];
      }
      const layer = this.hudEls.fxLayers[kind];
      if (layer) layer.classList.remove('is-active', 'is-bursting', 'is-expiring');
      this.fxUiState[kind] = { active: false, expiring: false };
    }
  }

  private pulseBeltSlot(kind: ItemKind, className: 'is-just-picked' | 'is-just-used'): void {
    const slot = this.hudEls.beltSlots[kind].slot;
    if (!slot) return;
    const prev = this.beltAnimTimers[kind];
    if (prev !== undefined) window.clearTimeout(prev);
    slot.classList.remove('is-just-picked', 'is-just-used');
    requestAnimationFrame(() => {
      if (this.state !== 'playing') return;
      slot.classList.add(className);
    });
    this.beltAnimTimers[kind] = window.setTimeout(() => {
      slot.classList.remove(className);
      delete this.beltAnimTimers[kind];
    }, 380);
  }

  private shakeEmptyBelt(): void {
    const belt = this.hudEls.itemBelt;
    if (!belt) return;
    if (this.emptyShakeTimer !== null) window.clearTimeout(this.emptyShakeTimer);
    belt.classList.remove('is-empty-shake');
    requestAnimationFrame(() => {
      if (this.state !== 'playing') return;
      belt.classList.add('is-empty-shake');
    });
    this.emptyShakeTimer = window.setTimeout(() => {
      belt.classList.remove('is-empty-shake');
      this.emptyShakeTimer = null;
    }, 300);
  }

  private collectPlayerItem(kind: ItemKind): void {
    this.pickupCount += 1;
    this.inventory[kind] += 1;
    if (!this.selectedItem || this.inventory[this.selectedItem] <= 0) {
      this.selectedItem = kind;
    }
    this.audio.pickup(kind);
    this.beltDirty = true;
    this.pulseBeltSlot(kind, 'is-just-picked');
  }

  private cycleSelectedItem(): void {
    const owned = EchoMazeGame.ITEM_ORDER.filter((kind) => this.inventory[kind] > 0);
    if (owned.length === 0) {
      this.audio.emptyItem();
      this.shakeEmptyBelt();
      return;
    }
    if (owned.length === 1) {
      this.selectedItem = owned[0];
    } else {
      const idx = this.selectedItem ? owned.indexOf(this.selectedItem) : -1;
      this.selectedItem = owned[(idx + 1) % owned.length];
    }
    this.audio.switchItem();
    this.beltDirty = true;
    this.renderItemBelt();
  }

  private useSelectedItem(): void {
    let kind = this.selectedItem;
    if (!kind || this.inventory[kind] <= 0) {
      kind = EchoMazeGame.ITEM_ORDER.find((k) => this.inventory[k] > 0) ?? null;
      this.selectedItem = kind;
    }
    if (!kind || this.inventory[kind] <= 0) {
      this.audio.emptyItem();
      this.shakeEmptyBelt();
      return;
    }

    this.inventory[kind] -= 1;
    const def = ITEMS[kind];
    const nextRemaining = (this.activeEffects.get(kind) ?? 0) + def.duration;
    this.activeEffects.set(kind, nextRemaining);
    this.activeEffectDuration.set(kind, Math.max(def.duration, nextRemaining));

    if (kind === 'freeze') {
      this.hunters.forEach((h) => h.freeze(nextRemaining));
      this.player.trauma = Math.max(this.player.trauma, 0.16);
    } else if (kind === 'speed') {
      this.player.speedBoost = 1.7;
      this.player.fovPunch = Math.max(this.player.fovPunch, 8.5);
    } else if (kind === 'phase') {
      this.player.phasing = true;
      this.player.fovPunch = Math.max(this.player.fovPunch, 6.0);
    }

    this.audio.useItem(kind);
    this.triggerItemScreenFx(kind);
    this.pulseBeltSlot(kind, 'is-just-used');

    if (this.inventory[kind] <= 0) {
      const startIdx = EchoMazeGame.ITEM_ORDER.indexOf(kind);
      let nextSelected: ItemKind | null = null;
      for (let offset = 1; offset <= EchoMazeGame.ITEM_ORDER.length; offset += 1) {
        const candidate = EchoMazeGame.ITEM_ORDER[(startIdx + offset) % EchoMazeGame.ITEM_ORDER.length];
        if (this.inventory[candidate] > 0) {
          nextSelected = candidate;
          break;
        }
      }
      this.selectedItem = nextSelected;
    }

    this.beltDirty = true;
    this.renderItemBelt();
    this.syncItemScreenFx();
  }

  private triggerItemScreenFx(kind: ItemKind): void {
    const layer = this.hudEls.fxLayers[kind];
    if (!layer) return;
    const prev = this.fxBurstTimers[kind];
    if (prev !== undefined) window.clearTimeout(prev);
    layer.classList.remove('is-bursting', 'is-expiring');
    layer.classList.add('is-active');
    this.fxUiState[kind] = { active: true, expiring: false };
    requestAnimationFrame(() => {
      if (this.state !== 'playing') return;
      layer.classList.add('is-bursting');
    });
    this.fxBurstTimers[kind] = window.setTimeout(() => {
      layer.classList.remove('is-bursting');
      delete this.fxBurstTimers[kind];
    }, 840);
  }

  private syncItemScreenFx(): void {
    for (const kind of EchoMazeGame.ITEM_ORDER) {
      const layer = this.hudEls.fxLayers[kind];
      if (!layer) continue;
      const remaining = this.activeEffects.get(kind) ?? 0;
      const active = remaining > 0;
      const expiring = active && remaining <= 1.2;
      const prev = this.fxUiState[kind];
      if (active !== prev.active) {
        prev.active = active;
        layer.classList.toggle('is-active', active);
      }
      if (expiring !== prev.expiring) {
        prev.expiring = expiring;
        layer.classList.toggle('is-expiring', expiring);
      }
    }
  }

  private renderItemBelt(): void {
    if (!this.beltDirty) return;
    this.beltDirty = false;
    for (const kind of EchoMazeGame.ITEM_ORDER) {
      const entry = this.hudEls.beltSlots[kind];
      const count = this.inventory[kind];
      const selected = this.selectedItem === kind && count > 0;
      if (entry.count) entry.count.textContent = `×${count}`;
      if (entry.slot) {
        entry.slot.classList.toggle('is-empty', count === 0);
        entry.slot.classList.toggle('has-item', count > 0);
        entry.slot.classList.toggle('is-selected', selected);
      }
    }
    const hint = this.hudEls.beltHint;
    if (hint) {
      hint.classList.remove('is-freeze', 'is-speed', 'is-phase');
      if (this.selectedItem && this.inventory[this.selectedItem] > 0) {
        const def = ITEMS[this.selectedItem];
        hint.textContent = def.hint;
        hint.classList.add(`is-${this.selectedItem}`);
      } else {
        hint.textContent = '暂未持有道具';
      }
    }
  }

  private createItemBadgeIcon(kind: ItemKind): SVGSVGElement {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', `legend-symbol legend-${kind}`);
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    if (kind === 'freeze') {
      const line = document.createElementNS(NS, 'path');
      line.setAttribute('class', 'sym-line');
      line.setAttribute('d', 'M8 1.6v12.8M2.5 4.8l11 6.4M13.5 4.8l-11 6.4');
      const barb = document.createElementNS(NS, 'path');
      barb.setAttribute('class', 'sym-barb');
      barb.setAttribute('d', 'M6.0 3.0 8 4.5l2.0-1.5M6.0 13.0 8 11.5l2.0 1.5M3.2 7.5 5.1 6.3 5.0 4.0M12.8 8.5 10.9 9.7 11.0 12.0M12.8 7.5 10.9 6.3 11.0 4.0M3.2 8.5 5.1 9.7 5.0 12.0');
      const core = document.createElementNS(NS, 'circle');
      core.setAttribute('class', 'sym-core');
      core.setAttribute('cx', '8');
      core.setAttribute('cy', '8');
      core.setAttribute('r', '1.45');
      svg.append(line, barb, core);
    } else if (kind === 'speed') {
      const bolt = document.createElementNS(NS, 'path');
      bolt.setAttribute('class', 'sym-bolt');
      bolt.setAttribute('d', 'M9.1 1.4 3.6 8.6h4.1l-1.3 6.0 6.0-7.2H8.3Z');
      svg.appendChild(bolt);
    } else {
      const orbitA = document.createElementNS(NS, 'ellipse');
      orbitA.setAttribute('class', 'sym-orbit-a');
      orbitA.setAttribute('cx', '8');
      orbitA.setAttribute('cy', '8');
      orbitA.setAttribute('rx', '6.4');
      orbitA.setAttribute('ry', '2.65');
      orbitA.setAttribute('transform', 'rotate(-39 8 8)');
      const orbitB = document.createElementNS(NS, 'ellipse');
      orbitB.setAttribute('class', 'sym-orbit-b');
      orbitB.setAttribute('cx', '8');
      orbitB.setAttribute('cy', '8');
      orbitB.setAttribute('rx', '6.4');
      orbitB.setAttribute('ry', '2.65');
      orbitB.setAttribute('transform', 'rotate(39 8 8)');
      const star = document.createElementNS(NS, 'path');
      star.setAttribute('class', 'sym-star');
      star.setAttribute('d', 'M8 5.0 9.1 6.9 11.0 8 9.1 9.1 8 11.0 6.9 9.1 5.0 8 6.9 6.9Z');
      svg.append(orbitA, orbitB, star);
    }
    return svg;
  }

  private hideAllScreens(): void {
    ['menu-screen', 'pause-screen', 'victory-screen', 'death-screen', 'hud'].forEach((id) => {
      document.getElementById(id)?.classList.add('hidden');
    });
  }

  private tryPulse(): void {
    if (this.state !== 'playing' || !this.echo.ready) return;
    if (!this.echo.pulse(this.player.position.x, this.player.position.z)) return;
    this.echoCount += 1;

    this.audio.echoPing();
    this.audio.duck(0.6);
    this.onPulse?.();
    const crosshair = this.hudEls.crosshair;
    if (crosshair) {
      crosshair.classList.remove('is-pulsing');
      void crosshair.offsetWidth;
      crosshair.classList.add('is-pulsing');
    }

    const playerCell = worldToCell(this.player.position.x, this.player.position.z, this.level.cols, this.level.rows);
    this.hunters.forEach((h) => {
      h.hearPulse(playerCell, this.player.position, this.level.config.pulseRange);
    });

  }

  private beginJumpscare(hunter: Hunter): void {
    if (this.state !== 'playing') return;
    this.state = 'jumpscare';
    this.emitState();
    this.clearInput();
    this.clearScreenFx();
    this.hideAllScreens();
    document.exitPointerLock();
    const show = () => {
      if (this.state !== 'jumpscare' || this.waitingScareModel !== hunter) return;
      this.waitingScareModel = null;
      if (!hunter.modelLoaded) { this.finishDeath(); return; }
      this.activeScareHunter = hunter;
      hunter.animateJumpscare(0);
      this.jumpscare.begin(hunter.group);
      this.audio.jumpscare();
    };
    this.waitingScareModel = hunter;
    this.syncLoopState();
    if (hunter.modelLoaded) show();
    else void hunter.modelReady.then(show);
  }

  private finishDeath(): void {
    this.waitingScareModel = null;
    this.activeScareHunter?.endJumpscare();
    this.activeScareHunter = null;
    this.jumpscare.clear();
    this.audio.resetAfterScare();
    this.state = 'death';
    this.emitState();
    this.clearInput();
    this.hideAllScreens();
    document.getElementById('death-screen')!.classList.remove('hidden');
    document.getElementById('death-time')!.textContent = this.formatTime(this.runTime);
    document.getElementById('death-difficulty')!.textContent = this.level.config.label;
    this.render();
    this.syncLoopState();
  }

  update(delta: number): void {
    this.time += delta;
    this.resize();
    if (this.state === 'jumpscare') {
      if (!this.waitingScareModel) {
        const done = this.jumpscare.update(delta);
        this.activeScareHunter?.animateJumpscare(this.jumpscare.seconds);
        if (done) this.finishDeath();
      }
      return;
    }
    if (this.state !== 'playing') return;
    this.runTime += delta;

    const frozenHunters = this.activeEffects.has('freeze');
    this.activeEffects.forEach((remaining, kind) => {
      const next = remaining - delta;
      if (next <= 0) {
        this.activeEffects.delete(kind);
        this.activeEffectDuration.delete(kind);
        if (kind === 'speed') this.player.speedBoost = 1;
        if (kind === 'phase') this.player.phasing = false;
      } else {
        this.activeEffects.set(kind, next);
      }
    });

    // Forward is +1 on the intent's Y axis (see PlayerBody.setIntent):
    // W / ArrowUp push into the screen, S / ArrowDown back out of it.
    const wishX = (this.keyState.has('KeyD') || this.keyState.has('ArrowRight') ? 1 : 0) -
                (this.keyState.has('KeyA') || this.keyState.has('ArrowLeft') ? 1 : 0);
    const wishY = (this.keyState.has('KeyW') || this.keyState.has('ArrowUp') ? 1 : 0) -
                (this.keyState.has('KeyS') || this.keyState.has('ArrowDown') ? 1 : 0);

    const sprint = this.keyState.has('ShiftLeft') || this.keyState.has('ShiftRight');

    this.player.look(this.mouseMovement.x, this.mouseMovement.y);
    this.mouseMovement.x = 0;
    this.mouseMovement.y = 0;

    this.player.setIntent(wishX, wishY, sprint);
    // The player is never frozen: freeze is an anti-hunter tool, and passing the
    // hunter freeze flag here locked the player out of their own pickup.
    const speed = this.player.update(delta, this.level.wallSegments, this.level.cols, this.level.rows, false);
    // Wall contact is resolved by PlayerBody: stop or slide, never kill.
    if (this.player.justExhausted) {
      this.audio.sprintExhausted();
    }

    if (this.player.isRunning) {
      this.stepTimer -= delta;
      if (this.stepTimer <= 0) {
        this.stepTimer = 0.28;
        this.audio.step(speed / 8);
      }
    }

    const playerCell = worldToCell(this.player.position.x, this.player.position.z, this.level.cols, this.level.rows);

    const px = this.player.position.x;
    const pz = this.player.position.z;
    const segments = this.level.wallSegments;
    const contactSq = 1.15 * 1.15;
    for (let i = 0; i < this.hunters.length; i += 1) {
      const hunter = this.hunters[i];
      hunter.update(delta, this.player.position, playerCell);
      if (hunter.isFrozen) continue;
      const dx = hunter.position.x - px;
      const dz = hunter.position.z - pz;
      if (dx * dx + dz * dz < contactSq &&
          !segmentHitsWall(hunter.position.x, hunter.position.z, px, pz, segments)) {
        this.beginJumpscare(hunter);
        return; // Freeze the entire world; no pickup or victory can override death.
      }
    }

    const pickupSq = 1.2 * 1.2;
    for (let i = 0; i < this.items.length; i += 1) {
      const item = this.items[i];
      item.update(delta, this.time);
      if (item.collected) continue;
      const x = item.group.position.x;
      const z = item.group.position.z;
      const pdx = x - px;
      const pdz = z - pz;
      if (pdx * pdx + pdz * pdz < pickupSq && !segmentHitsWall(x, z, px, pz, segments)) {
        item.animateCollect(() => {});
        this.collectPlayerItem(item.kind);
        continue;
      }
      let claimant: Hunter | null = null;
      for (let hIdx = 0; hIdx < this.hunters.length; hIdx += 1) {
        const h = this.hunters[hIdx];
        if (h.isFrozen) continue;
        const hdx = x - h.position.x;
        const hdz = z - h.position.z;
        if (hdx * hdx + hdz * hdz < pickupSq && !segmentHitsWall(x, z, h.position.x, h.position.z, segments)) {
          claimant = h;
          break;
        }
      }
      if (!claimant) continue;
      item.animateCollect(() => {});
      claimant.claimItem(item.kind);
      if (item.kind === 'freeze') {
        // Its owner stays mobile; only the other hunters are frozen. This
        // avoids immobilising the player for an item somebody else collected.
        for (let hIdx = 0; hIdx < this.hunters.length; hIdx += 1) {
          const h = this.hunters[hIdx];
          if (h !== claimant) h.freeze(ITEMS.freeze.duration);
        }
      }
      this.audio.alert();
    }

    this.echo.update(delta);

    const proximities = this.hunterProximities;
    proximities.length = this.hunters.length;
    let maxProx = 0;
    let allHuntersFrozen = this.hunters.length > 0;
    for (let i = 0; i < this.hunters.length; i += 1) {
      const h = this.hunters[i];
      if (!h.isFrozen) allHuntersFrozen = false;
      const p = h.proximityTo(this.player.position);
      proximities[i] = p;
      if (p > maxProx) maxProx = p;
    }
    this.audio.updateHunters(proximities, frozenHunters || allHuntersFrozen);
    this.audio.updateHeartbeat(delta, maxProx);
    this.audio.setDanger(maxProx);
    this.audio.duck(1 - this.echo.energy * 0.4);

    this.updateHUD();

    const exitDx = px - this.exitCentre.x;
    const exitDz = pz - this.exitCentre.z;
    if (exitDx * exitDx + exitDz * exitDz < 1.45 * 1.45) {
      // Freeze actual attempt statistics before any async identity/cloud work.
      const result = scoreRun({ runId: this.runId, difficulty: this.difficulty,
        timeMs: this.runTime * 1000, echoes: this.echoCount, pickups: this.pickupCount,
        spawnedItems: this.level.items.length, seed: this.seed }, this.runSettings);
      this.state = 'victory';
      this.emitState();
      this.lastResult = result;
      this.audio.victory();
      this.clearScreenFx();
      this.hideAllScreens();
      document.getElementById('victory-screen')!.classList.remove('hidden');
      this.paintResult(result);
      document.exitPointerLock();

      // Medal progress stays available offline. A local clear is never silently
      // fabricated into a cloud ranking or stored as a different attempt.
      if (!this.testMode) saveMedal(result.difficulty, result.timeMs / 1000);
      this.syncMedalDeck(this.testMode ? this.currentMedalsState : loadMedals());
      this.clearInput();
      if (!this.testMode) void this.reportVictory(result);
    }
  }

  private paintResult(result: RunResult): void {
    const text = (id: string, value: string): void => {
      const el = document.getElementById(id); if (el) el.textContent = value;
    };
    text('final-time', formatTimeMs(result.timeMs));
    this.cancelScoreAnim?.();
    if (this.testMode) {
      text('final-score', formatNumber(result.score));
    } else {
      this.cancelScoreAnim = animateScoreCounter(document.getElementById('final-score'), result.score);
    }
    text('final-difficulty', DIFFICULTIES[result.difficulty].label);
    text('final-echoes', String(result.echoes));
    text('final-pickups', `${result.pickups} / ${result.spawnedItems}`);
    text('medal-earned', this.runSettings.difficulties[result.difficulty].medal);
    const medalHost = document.getElementById('victory-medal-art');
    if (medalHost) {
      medalHost.dataset.tier = result.difficulty;
      const stage = medalHost.closest<HTMLElement>('.victory-medal-stage');
      if (stage) stage.dataset.tier = result.difficulty;
    }
    renderVictoryMedal(medalHost, result.difficulty);
    renderSettlement(document.getElementById('final-breakdown'), result);
    const ranks = document.getElementById('victory-personal-ranks');
    if (ranks) {
      ranks.replaceChildren();
      const note = document.createElement('p');
      note.className = 'victory-rank-note';
      note.textContent = this.testMode
        ? '当前为验证场景，不写入本机勋章或云端竞技榜。'
        : '正在计算本局最新名次与勋章权重…';
      ranks.append(note);
    }
    text('board-status', this.testMode ? '验证场景 · 不保存勋章或云端成绩' : '正在保存本局真实成绩…');
    const next = document.getElementById('next-level');
    if (next) next.textContent = result.difficulty === 'hard' ? '再次挑战 · 新随机地图' : '下一关';
  }

  /** Submit an immutable completion; later runs cannot replace its statistics. */
  private async reportVictory(result: RunResult): Promise<void> {
    const completed = { ...result, breakdown: { ...result.breakdown } };
    const attempt = this.attemptId;
    const boardStatus = document.getElementById('board-status');
    const showingAttempt = (): boolean => this.state === 'victory' && this.attemptId === attempt;
    const status = (text: string, hint?: string): void => {
      if (showingAttempt() && boardStatus) boardStatus.textContent = text;
      if (showingAttempt() && hint) {
        const el = document.getElementById('victory-personal-ranks');
        if (el) {
          el.replaceChildren();
          const p = document.createElement('p');
          p.textContent = hint;
          el.append(p);
        }
      }
    };
    if (!this.runCloudEligible) {
      status('离线对局 · 勋章已保存在本机', '离线模式下仅保存本机通关勋章；连接云端并登录 Google 后可同步全球竞技榜名次。');
      return;
    }
    await this.leaderboard.init();
    if (!this.leaderboard.ready) {
      status('离线模式 · 勋章已保存在本机', '登录 Google 账号后，新一局通关成绩将自动计入云端用时榜、单关分数榜与总分榜。');
      return;
    }
    setMedalPlayer(this.leaderboard.playerId);
    saveMedal(completed.difficulty, completed.timeMs / 1000);
    this.syncMedalDeck(loadMedals());
    status('正在提交真实单局 · ' + this.leaderboard.playerName);
    const submitted = await this.leaderboard.recordRun(completed);
    if (!submitted) {
      status('勋章已保存在本机 · 提交失败', '网络异常或配置已更新，本局未能写入云端竞技榜。');
      void this.refreshMenuBoard();
      return;
    }
    const snapshot = await this.leaderboard.competition();
    if (showingAttempt()) {
      status(snapshot ? '本局已保存 · ' + this.leaderboard.playerName : '本局已保存 · 名次暂时读取失败');
      if (snapshot) {
        const own = snapshot.personal.levels[completed.difficulty];
        const el = document.getElementById('victory-personal-ranks');
        if (el) {
          el.replaceChildren();
          const grid = document.createElement('div');
          grid.className = 'victory-rank-grid';
          const items: Array<[string, string]> = [
            [`${DIFFICULTIES[completed.difficulty].label} · 用时榜`, own.timeRank == null ? '未上榜' : `第 ${own.timeRank} 名`],
            [`${DIFFICULTIES[completed.difficulty].label} · 分数榜`, own.scoreRank == null ? '未上榜' : `第 ${own.scoreRank} 名`],
            ['全局勋章榜', snapshot.personal.medalRank == null ? '未上榜' : `第 ${snapshot.personal.medalRank} 名`],
            ['全局总分榜', snapshot.personal.totalScoreRank == null ? '未上榜' : `第 ${snapshot.personal.totalScoreRank} 名`],
          ];
          for (const [label, value] of items) {
            const row = document.createElement('div');
            row.className = 'victory-rank-row';
            const k = document.createElement('span'); k.textContent = label;
            const v = document.createElement('strong'); v.textContent = value;
            row.append(k, v);
            grid.append(row);
          }
          el.append(grid);
        }
      }
    }
    void this.refreshMenuBoard(snapshot);
  }

  /** Homepage contains personal records only. Full rankings live on their own page. */
  private async refreshMenuBoard(known?: CompetitionSnapshot | null): Promise<void> {
    const refresh = ++this.boardRefreshId;
    const status = document.getElementById('menu-board-status');
    const body = document.getElementById('personal-summary');
    if (!body) return;
    if (status) status.textContent = '正在同步个人成绩与名次…';
    await this.refreshSettings();
    const ok = await this.leaderboard.init();
    if (refresh !== this.boardRefreshId) return;
    if (!ok) {
      this.competitionSnapshot = null;
      setMedalPlayer(null);
      const cached = loadMedals();
      this.syncMedalDeck(cached);
      renderPersonalSummary(body, null, this.difficulty, cached, { showTime: false });
      if (status) status.textContent = '离线模式';
      return;
    }
    const playerId = this.leaderboard.playerId;
    setMedalPlayer(playerId);
    const config = getActiveSettings();
    const snapshot = known?.playerId === playerId && known.configRevision === config.revision && known.scoreEpoch === config.scoreEpoch
      ? known : await this.leaderboard.competition();
    if (refresh !== this.boardRefreshId || this.leaderboard.playerId !== playerId) return;
    this.competitionSnapshot = snapshot;
    let record = loadMedals();
    if (snapshot) {
      const best: Partial<Record<DifficultyId, number>> = {};
      for (const id of DIFFICULTY_ORDER) {
        const own = snapshot.personal.levels[id];
        if (own.bestTimeMs !== null) best[id] = own.bestTimeMs / 1000;
      }
      record = replaceCloudMedals(best);
    }
    this.syncMedalDeck(record);
    renderPersonalSummary(body, snapshot, this.difficulty, record, { showTime: false });
    if (status) status.textContent = snapshot ? '云端已同步' : '显示本机缓存';
  }

  private updateHUD(): void {
    const {
      cooldown,
      runTime,
      runEchoes,
      runPickups,
      activeItems,
      exitDist,
      exitDir,
      exitArrow,
      staminaMeter,
      staminaLabel,
      staminaValue,
      staminaFill,
    } = this.hudEls;
    if (cooldown) {
      const ratioStr = this.echo.cooldownRatio.toFixed(3);
      if (ratioStr !== this.hudCache.cooldown) {
        this.hudCache.cooldown = ratioStr;
        cooldown.style.transform = `scaleX(${ratioStr})`;
      }
      cooldown.classList.toggle('is-ready', this.echo.ready);
    }

    // Per-difficulty Shift sprint stamina gauge (GPU transform: scaleX, diff-cached).
    const staminaRatio = this.player.stamina;
    const staminaRatioStr = staminaRatio.toFixed(3);
    if (staminaFill && staminaRatioStr !== this.hudCache.staminaRatio) {
      this.hudCache.staminaRatio = staminaRatioStr;
      staminaFill.style.transform = `scaleX(${staminaRatioStr})`;
    }
    const staminaValText = `${(staminaRatio * this.player.sprintMax).toFixed(1)}s`;
    if (staminaValue && staminaValText !== this.hudCache.staminaValue) {
      this.hudCache.staminaValue = staminaValText;
      staminaValue.textContent = staminaValText;
    }
    const exhausted = this.player.sprintExhausted;
    const sprinting = this.player.sprinting;
    const recharging = this.player.isRechargingSprint;
    const low = !exhausted && staminaRatio < 0.28;
    const nextStaminaLabel = exhausted
      ? '冲刺过载 · 恢复中'
      : sprinting
        ? 'SHIFT · 冲刺中'
        : recharging
          ? 'SHIFT · 蓄力恢复'
          : 'SHIFT · 冲刺蓄力';
    if (staminaLabel && nextStaminaLabel !== this.hudCache.staminaLabel) {
      this.hudCache.staminaLabel = nextStaminaLabel;
      staminaLabel.textContent = nextStaminaLabel;
    }
    if (staminaMeter) {
      if (sprinting !== this.hudCache.staminaSprinting) {
        this.hudCache.staminaSprinting = sprinting;
        staminaMeter.classList.toggle('is-sprinting', sprinting);
      }
      if (exhausted !== this.hudCache.staminaExhausted) {
        this.hudCache.staminaExhausted = exhausted;
        staminaMeter.classList.toggle('is-exhausted', exhausted);
      }
      if (low !== this.hudCache.staminaLow) {
        this.hudCache.staminaLow = low;
        staminaMeter.classList.toggle('is-low', low);
      }
      if (recharging !== this.hudCache.staminaRecharging) {
        this.hudCache.staminaRecharging = recharging;
        staminaMeter.classList.toggle('is-recharging', recharging);
      }
    }

    this.renderItemBelt();
    this.syncItemScreenFx();

    const timeText = this.formatTime(this.runTime);
    if (timeText !== this.hudCache.time) {
      this.hudCache.time = timeText;
      if (runTime) runTime.textContent = timeText;
    }
    const echoesText = String(this.echoCount);
    if (echoesText !== this.hudCache.echoes) {
      this.hudCache.echoes = echoesText;
      if (runEchoes) runEchoes.textContent = echoesText;
    }
    const pickupsText = String(this.pickupCount);
    if (pickupsText !== this.hudCache.pickups) {
      this.hudCache.pickups = pickupsText;
      if (runPickups) runPickups.textContent = pickupsText;
    }

    if (activeItems) {
      for (const [kind, entry] of this.activeItemBadges) {
        if (!this.activeEffects.has(kind)) {
          entry.el.remove();
          this.activeItemBadges.delete(kind);
        }
      }
      this.activeEffects.forEach((remaining, kind) => {
        const def = ITEMS[kind];
        let entry = this.activeItemBadges.get(kind);
        if (!entry) {
          const el = document.createElement('div');
          el.className = `item-badge item-badge--${kind}`;
          const label = `${def.label} ${remaining.toFixed(1)}s`;
          const textNode = document.createTextNode(label);
          const span = document.createElement('span');
          span.appendChild(textNode);
          el.append(this.createItemBadgeIcon(kind), span);
          entry = { el, textNode, lastText: label, lastRatio: '' };
          this.activeItemBadges.set(kind, entry);
          activeItems.appendChild(el);
        }
        const maxDur = Math.max(0.1, this.activeEffectDuration.get(kind) ?? def.duration);
        const ratio = Math.max(0, Math.min(1, remaining / maxDur));
        const ratioText = ratio.toFixed(3);
        if (ratioText !== entry.lastRatio) {
          entry.lastRatio = ratioText;
          entry.el.style.setProperty('--effect-ratio', ratioText);
        }
        const label = `${def.label} ${remaining.toFixed(1)}s`;
        if (label !== entry.lastText) {
          entry.lastText = label;
          entry.textNode.nodeValue = label;
        }
      });
    }

    // User-requested objective compass: point toward the gate, not through a
    // solved route. A straight-line distance avoids implying walkable distance.
    const target = exitNavigation(this.player.position.x, this.player.position.z, this.player.yaw, this.exitCentre.x, this.exitCentre.z);
    const distText = target.distanceM.toFixed(1);
    if (distText !== this.hudCache.exitDist) {
      this.hudCache.exitDist = distText;
      if (exitDist) exitDist.textContent = distText;
    }
    if (target.direction !== this.hudCache.exitDir) {
      this.hudCache.exitDir = target.direction;
      if (exitDir) exitDir.textContent = target.direction;
    }
    const bearingText = target.bearingDegrees.toFixed(1);
    if (bearingText !== this.hudCache.bearing) {
      this.hudCache.bearing = bearingText;
      if (exitArrow) exitArrow.style.transform = `rotate(${bearingText}deg)`;
    }
  }

  private formatTime(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  private publishDiagnostics(): void {
    if (!this.testMode) return;
    (window as unknown as Record<string, unknown>).__THREE_GAME_DIAGNOSTICS__ = {
      ...this.debugState(),
      renderer: {
        calls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        geometries: this.renderer.info.memory.geometries,
        textures: this.renderer.info.memory.textures,
      },
    };
  }

  render(): void {
    if (this.viewportDirty) this.resize();
    if (this.jumpscare.render(this.renderer, this.viewportWidth || this.renderer.domElement.clientWidth, this.viewportHeight || this.renderer.domElement.clientHeight)) {
      this.publishDiagnostics();
      return;
    }
    this.renderScene();
    this.renderer.render(this.scene, this.camera);
    this.publishDiagnostics();
  }

  private resize(force = false): void {
    if (!force && !this.viewportDirty) return;
    const canvas = this.renderer.domElement;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return;
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.viewportDirty = false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH || this.renderer.getPixelRatio() !== dpr) {
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
    }
  }

  private needsAnimationLoop(): boolean {
    return this.routeActive && !document.hidden && (this.state === 'playing' || this.state === 'jumpscare');
  }

  private syncLoopState(): void {
    if (this.disposed) return;
    if (this.needsAnimationLoop()) {
      if (!this.rafId) {
        this.lastTime = performance.now();
        this.rafId = requestAnimationFrame(this.loop);
      }
    } else if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private lastTime = 0;

  loop = (time: number): void => {
    if (!this.needsAnimationLoop()) {
      this.rafId = 0;
      return;
    }
    const elapsed = Math.max(0, (time - this.lastTime) / 1000);
    const delta = this.state === 'jumpscare' ? elapsed : Math.min(0.05, elapsed);
    this.lastTime = time;
    if (!this.screenshotPaused) this.update(delta);
    this.render();
    if (this.needsAnimationLoop()) {
      this.rafId = requestAnimationFrame(this.loop);
    } else {
      this.rafId = 0;
    }
  };

  start(): void {
    this.syncLoopState();
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.cancelScoreAnim?.();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups.length = 0;
    this.waitingScareModel = null;
    this.activeScareHunter?.endJumpscare();
    this.activeScareHunter = null;
    this.jumpscare.clear();
    this.minimap?.dispose();
    this.audio.dispose();
    this.world?.dispose();
    this.hunters.forEach((h) => h.dispose());
    this.items.forEach((i) => i.dispose());
    this.resetInventoryAndFx();
    this.envRenderTarget.dispose();
  }
}
