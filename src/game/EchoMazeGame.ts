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
import { ItemPickup } from './item-pickup';
import { SynthAudio } from './synth-audio';
import { createRandomSeed, createSeededRandom } from '../utils/random';
import { worldToCell } from './level';
import { Leaderboard } from './leaderboard';
import { Minimap } from './minimap';
import { exitNavigation } from './exit-navigation';
import { JumpscareSequence } from './jumpscare';
import { segmentHitsWall } from './walls';
import { renderVictoryMedal } from '../ui/medal-art';
import {
  loadMedals,
  renderMedalProgressSummary,
  renderMedalRack,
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
      seed: this.seed,
      echo: this.echo.state,
      map: this.minimap?.lastDraw,
      objective: (() => {
        const point = cellCentre(this.level.exit.col, this.level.exit.row, this.level.cols, this.level.rows);
        return exitNavigation(this.player.position.x, this.player.position.z, this.player.yaw, point.x, point.z);
      })(),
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

  private activeEffects = new Map<ItemKind, number>();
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
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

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

    this.setupEvents(canvas);

    // Minimap is optional: if the canvas is missing the game still runs, it
    // just loses the navigation aid.
    const minimapCanvas = document.getElementById('minimap') as HTMLCanvasElement | null;
    this.minimap = minimapCanvas ? new Minimap(minimapCanvas) : null;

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
    this.render();

    const startBtn = document.getElementById('start-game');
    startBtn?.addEventListener('click', (event) => {
      if (startBtn instanceof HTMLElement) triggerRipple(startBtn, event.clientX, event.clientY);
      uiAudio.play('start');
      this.startGame();
    });
    document.getElementById('restart')?.addEventListener('click', () => {
      uiAudio.play('start');
      this.restart();
    });
    document.getElementById('menu-from-pause')?.addEventListener('click', () => {
      uiAudio.play('back');
      this.showMenu();
    });
    document.getElementById('resume')?.addEventListener('click', () => {
      uiAudio.play('click');
      this.resumeGame();
    });
    document.getElementById('audio-toggle')?.addEventListener('click', () => {
      setAudioMuted(!isAudioMuted());
    });
    document.getElementById('menu-from-victory')?.addEventListener('click', () => {
      uiAudio.play('back');
      this.showMenu();
    });
    document.getElementById('menu-from-death')?.addEventListener('click', () => {
      uiAudio.play('back');
      this.showMenu();
    });
    document.getElementById('next-level')?.addEventListener('click', () => {
      uiAudio.play('start');
      this.nextLevel();
    });

    const medalRack = document.getElementById('medal-rack');
    medalRack?.addEventListener('click', (event) => {
      const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-difficulty], [data-medal-tier]') : null;
      const tier = (card?.dataset.difficulty ?? card?.dataset.medalTier) as DifficultyId | undefined;
      if (!tier || !DIFFICULTY_ORDER.includes(tier)) return;
      this.difficulty = tier;
      this.renderDifficultySelection();
      void this.audio.start();
    });
    medalRack?.addEventListener('keydown', (event) => {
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
      medalRack.querySelector<HTMLElement>(`[data-difficulty="${this.difficulty}"]`)?.focus();
      void this.audio.start();
      uiAudio.play('select', nextIdx);
    });
    this.renderDifficultySelection();
  }

  private syncAudioToggleUi(muted: boolean): void {
    const pauseButton = document.getElementById('audio-toggle');
    if (pauseButton) {
      pauseButton.textContent = muted ? '声音关闭 · M' : '声音开启 · M';
      pauseButton.setAttribute('aria-pressed', String(muted));
    }
  }

  private syncMedalDeck(state: MedalsState): void {
    this.currentMedalsState = state;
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
    specs.textContent = `${cfg.cols}×${cfg.rows} · ${cfg.hunters} 猎手 · 回声 ${cfg.pulseRange}m`;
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
    document.querySelectorAll<HTMLElement>('[data-difficulty], [data-medal-tier]').forEach((element) => {
      const tier = (element.dataset.difficulty ?? element.dataset.medalTier) as DifficultyId | undefined;
      const selected = tier === this.difficulty;
      element.classList.toggle('active', selected);
      element.classList.toggle('is-selected', selected);
      element.setAttribute('aria-pressed', String(selected));
      if (tier && activeDifficulties[tier]) {
        const meta = element.querySelector<HTMLElement>('.diff-meta');
        if (meta) meta.textContent = `${activeDifficulties[tier].cols}×${activeDifficulties[tier].rows}`;
      }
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
      this.keyState.add(e.code);
      if (e.code === 'KeyE' || e.code === 'KeyQ' || e.code === 'Space') {
        if (this.state === 'playing') {
          e.preventDefault();
          this.tryPulse();
        }
      }
      if (e.code === 'Escape' && this.state === 'playing') {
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
    const onVisibility = () => { if (this.routeActive && !document.hidden && !this.testMode && this.state === 'menu') void this.refreshMenuBoard(); };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('click', onCanvasClick);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    this.cleanups.push(() => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('click', onCanvasClick);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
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

    if (this.world) { this.scene.remove(this.world.group); this.world.dispose(); }
    this.hunters.forEach((h) => {
      this.scene.remove(h.group);
      h.dispose();
    });
    this.hunters.length = 0;
    this.items.forEach((i) => {
      this.scene.remove(i.group);
      i.dispose();
    });
    this.items.length = 0;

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

    // Face the only open side of the spawn dead end. A random yaw would leave
    // the player staring at a wall on their first frame, which reads as a bug
    // in a game where the whole point is that you cannot see.
    const spawnYaw = this.spawnYawFacingOpenCorridor(this.level.start);
    this.player.reset(this.level.start.col, this.level.start.row, this.level.cols, this.level.rows, spawnYaw);
    this.camera.position.copy(this.player.position);
    this.camera.rotation.set(0, 0, 0, 'YXZ');
    this.camera.rotation.y = this.player.yaw;
  }

  /**
   * Yaw that looks down the spawn cell's only opening.
   * Camera forward is (-sin yaw, 0, -cos yaw), so we solve for the open side.
   */
  private spawnYawFacingOpenCorridor(cell: { col: number; row: number }): number {
    const mazeCell = this.level.maze.cells[cell.row * this.level.cols + cell.col];
    if (!mazeCell) return 0;

    // Prefer the longest-looking exit: any opening that leads somewhere.
    if (!mazeCell.s) return Math.PI;   // south: forward +z  -> yaw = PI
    if (!mazeCell.n) return 0;         // north: forward -z  -> yaw = 0
    if (!mazeCell.e) return -Math.PI / 2; // east: forward +x -> yaw = -PI/2
    if (!mazeCell.w) return Math.PI / 2;  // west: forward -x -> yaw = PI/2
    return 0;
  }

  private clearInput(): void {
    this.keyState.clear(); this.mouseMovement.x = 0; this.mouseMovement.y = 0;
    this.player.velocity.set(0, 0, 0);
  }

  private requestPointerLock(): void {
    const result = this.renderer.domElement.requestPointerLock();
    if (result) void result.catch(() => {});
  }

  private renderScene(): void {
    if (!this.world) return;
    this.world.updateReveal({ playerPos: this.player.position, echo: this.echo.state, time: this.time });
    this.minimap?.draw(this.player.position.x, this.player.position.z, this.player.yaw, this.echo.state, {
      hunters: this.hunters.map((hunter) => ({ x: hunter.position.x, z: hunter.position.z, frozen: hunter.isFrozen })),
      items: this.items.filter((item) => !item.collected).map((item) => ({ x: item.group.position.x, z: item.group.position.z, kind: item.kind })),
    });
    this.player.applyCamera(this.camera, 72);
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
    this.activeEffects.clear();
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
    this.renderScene();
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
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
      return;
    }
    this.lastTime = performance.now();
    this.resize();
    if (!this.rafId) this.rafId = requestAnimationFrame(this.loop);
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
  }

  private resumeGame(): void {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.emitState();
    this.hideAllScreens();
    document.getElementById('hud')!.classList.remove('hidden');
    this.requestPointerLock();
  }

  private showMenu(): void {
    this.audio.setMusicEnabled(false);
    this.state = 'menu';
    this.emitState();
    this.waitingScareModel = null;
    this.activeScareHunter?.endJumpscare();
    this.activeScareHunter = null;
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
    const crosshair = document.querySelector<HTMLElement>('.crosshair');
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

    if (this.player.isRunning) {
      this.stepTimer -= delta;
      if (this.stepTimer <= 0) {
        this.stepTimer = 0.28;
        this.audio.step(speed / 8);
      }
    }

    const playerCell = worldToCell(this.player.position.x, this.player.position.z, this.level.cols, this.level.rows);

    for (const hunter of this.hunters) {
      hunter.update(delta, this.player.position, playerCell);
      const distance = Math.hypot(hunter.position.x - this.player.position.x, hunter.position.z - this.player.position.z);
      if (!hunter.isFrozen && distance < 1.15 &&
          !segmentHitsWall(hunter.position.x, hunter.position.z, this.player.position.x, this.player.position.z, this.level.wallSegments)) {
        this.beginJumpscare(hunter);
        return; // Freeze the entire world; no pickup or victory can override death.
      }
    }

    this.items.forEach((item) => {
      if (item.collected) return;
      item.update(delta, this.time);
      const x = item.group.position.x, z = item.group.position.z;
      const d = Math.hypot(x - this.player.position.x, z - this.player.position.z);
      const playerCanClaim = d < 1.2 &&
        !segmentHitsWall(x, z, this.player.position.x, this.player.position.z, this.level.wallSegments);
      if (playerCanClaim) {
        item.animateCollect(() => {});
        this.pickupCount += 1;
        this.audio.pickup(item.kind);
        const def = ITEMS[item.kind];
        this.activeEffects.set(item.kind, def.duration);
        if (item.kind === 'freeze') {
          this.hunters.forEach((h) => h.freeze(def.duration));
        } else if (item.kind === 'speed') {
          this.player.speedBoost = 1.7;
        } else if (item.kind === 'phase') {
          this.player.phasing = true;
        }
        return;
      }
      const claimant = this.hunters.find((h) => !h.isFrozen &&
        Math.hypot(x - h.position.x, z - h.position.z) < 1.2 &&
        !segmentHitsWall(x, z, h.position.x, h.position.z, this.level.wallSegments));
      if (!claimant) return;
      item.animateCollect(() => {});
      claimant.claimItem(item.kind);
      if (item.kind === 'freeze') {
        // Its owner stays mobile; only the other hunters are frozen. This
        // avoids immobilising the player for an item somebody else collected.
        this.hunters.forEach((h) => { if (h !== claimant) h.freeze(ITEMS.freeze.duration); });
      }
      this.audio.alert();
    });

    this.echo.update(delta);

    this.renderScene();

    const proximities = this.hunters.map((h) => h.proximityTo(this.player.position));
    const maxProx = Math.max(0, ...proximities);
    this.audio.updateHunters(proximities, frozenHunters);
    this.audio.updateHeartbeat(delta, maxProx);
    this.audio.setDanger(maxProx);
    this.audio.duck(1 - this.echo.energy * 0.4);

    this.updateHUD();

    const exitCentre = cellCentre(this.level.exit.col, this.level.exit.row, this.level.cols, this.level.rows);
    const exitDist = Math.hypot(this.player.position.x - exitCentre.x, this.player.position.z - exitCentre.z);
    if (exitDist < 1.45) {
      // Freeze actual attempt statistics before any async identity/cloud work.
      const result = scoreRun({ runId: this.runId, difficulty: this.difficulty,
        timeMs: this.runTime * 1000, echoes: this.echoCount, pickups: this.pickupCount,
        spawnedItems: this.level.items.length, seed: this.seed }, this.runSettings);
      this.state = 'victory';
      this.emitState();
      this.lastResult = result;
      this.audio.victory();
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
    const cooldown = document.getElementById('echo-cooldown')!;
    cooldown.style.width = `${this.echo.cooldownRatio * 100}%`;
    cooldown.classList.toggle('is-ready', this.echo.ready);

    const timeEl = document.getElementById('run-time')!;
    timeEl.textContent = this.formatTime(this.runTime);
    const echoesEl = document.getElementById('run-echoes');
    const pickupsEl = document.getElementById('run-pickups');
    if (echoesEl) echoesEl.textContent = String(this.echoCount);
    if (pickupsEl) pickupsEl.textContent = String(this.pickupCount);

    const itemsEl = document.getElementById('active-items')!;
    itemsEl.innerHTML = '';
    this.activeEffects.forEach((remaining, kind) => {
      const def = ITEMS[kind];
      const div = document.createElement('div');
      div.className = `item-badge item-badge--${kind}`;
      const ratio = Math.max(0, Math.min(1, remaining / Math.max(0.1, def.duration)));
      div.style.setProperty('--effect-ratio', `${(ratio * 100).toFixed(1)}%`);
      div.textContent = `${def.label} ${remaining.toFixed(1)}s`;
      itemsEl.appendChild(div);
    });

    // User-requested objective compass: point toward the gate, not through a
    // solved route. A straight-line distance avoids implying walkable distance.
    const centre = cellCentre(this.level.exit.col, this.level.exit.row, this.level.cols, this.level.rows);
    const target = exitNavigation(this.player.position.x, this.player.position.z, this.player.yaw, centre.x, centre.z);
    const distanceEl = document.getElementById('exit-distance');
    const directionEl = document.getElementById('exit-direction');
    const arrowEl = document.getElementById('exit-bearing-arrow');
    if (distanceEl) distanceEl.textContent = target.distanceM.toFixed(1);
    if (directionEl) directionEl.textContent = target.direction;
    if (arrowEl) arrowEl.style.transform = `rotate(${target.bearingDegrees.toFixed(1)}deg)`;
  }

  private formatTime(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  render(): void {
    if (this.jumpscare.render(this.renderer, this.renderer.domElement.clientWidth, this.renderer.domElement.clientHeight)) return;
    this.renderScene();
    this.renderer.render(this.scene, this.camera);
  }

  private resize(): void {
    const canvas = this.renderer.domElement;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width <= 0 || height <= 0) return;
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

  private lastTime = 0;

  loop = (time: number): void => {
    if (!this.routeActive) {
      this.rafId = 0;
      return;
    }
    const elapsed = Math.max(0, (time - this.lastTime) / 1000);
    const delta = this.state === 'jumpscare' ? elapsed : Math.min(0.05, elapsed);
    this.lastTime = time;
    if (!this.screenshotPaused) this.update(delta);
    this.render();
    if (this.testMode) {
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
    this.rafId = requestAnimationFrame(this.loop);
  };

  start(): void {
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  dispose(): void {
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
    this.audio.dispose();
    this.world?.dispose();
    this.hunters.forEach((h) => h.dispose());
    this.items.forEach((i) => i.dispose());
    this.envRenderTarget.dispose();
  }
}
