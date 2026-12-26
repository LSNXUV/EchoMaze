import * as THREE from 'three';
import { CELL, ITEMS, type ItemKind } from './config';
import type { Level } from './level';
import { cellCentre, worldToCell } from './level';
import { distanceField, getCell, shortestPath, type GridPoint, type Maze } from './maze';
import { createSeededRandom } from '../utils/random';
import { MilkDragonModel } from './milk-dragon';
import { circleHitsWall } from './walls';

export type HunterMode = 'patrol' | 'hunt' | 'search';

/**
 * A hunter that navigates the maze graph, not the raw 3D space.
 *
 * Why graph navigation: in a pitch-black maze the player can only reason about
 * corridors and junctions. A hunter that moved in straight lines would break
 * that model (and slide through corners). Following the same cell graph the
 * player navigates makes its approach legible once the player learns the maze —
 * which is exactly the skill the game rewards.
 */
export class Hunter {
  readonly group = new THREE.Group();
  readonly position = new THREE.Vector3();
  mode: HunterMode = 'patrol';
  /** 0..1 — visual + audio intensity. High while hunting. */
  aggression = 0;

  private maze!: Maze;
  private level!: Level;
  private speed = 3;
  private memorySeconds = 3.5;
  memoryRemaining = 0;
  private lastKnown: GridPoint | null = null;

  /** Post-pulse surge: temporary speed multiplier and its remaining time. */
  private pulseBoost = 1;
  private pulseBoostRemaining = 0;
  private pulseBoostDuration = 3;
  private itemSpeedRemaining = 0;
  private itemPhaseRemaining = 0;

  private path: GridPoint[] = [];
  private pathIndex = 0;
  private patrolTarget: GridPoint | null = null;
  private repathTimer = 0;
  private rng: () => number = createSeededRandom(7);
  private model!: MilkDragonModel;
  private readonly hunterIndex: number;
  private time = 0;
  private frozen = 0;
  private lastPos = new THREE.Vector3();
  private currentSpeedMps = 0;

  constructor(index: number) {
    this.hunterIndex = index;
    this.model = new MilkDragonModel();
    this.model.group.name = `hunter-${index}`;
    this.group.add(this.model.group);
  }

  spawn(
    level: Level,
    config: { speed: number; memory: number; pulseBoost?: number; pulseBoostDuration?: number },
    phase: number,
    rng: () => number,
  ): void {
    this.maze = level.maze;
    this.level = level;
    this.speed = config.speed;
    this.memorySeconds = config.memory;
    this.pulseBoost = config.pulseBoost ?? 1.4;
    this.pulseBoostDuration = config.pulseBoostDuration ?? 3;
    this.rng = rng;

    this.mode = 'hunt';
    this.aggression = 0.5;
    this.path = [];
    this.pathIndex = 0;
    this.patrolTarget = null;
    this.lastKnown = null;
    this.memoryRemaining = 0;
    // Stagger repath timers across hunters so Hard (5 hunters) never runs 5 BFS calls on the same frame.
    this.repathTimer = (this.hunterIndex % 5) * 0.09;
    this.frozen = 0;
    this.pulseBoostRemaining = 0;
    this.itemSpeedRemaining = 0;
    this.itemPhaseRemaining = 0;
    this.currentSpeedMps = 0;
    this.time = phase;
    this.model.endJumpscare();
  }

  get modelLoaded(): boolean { return this.model.modelRoot !== null; }
  get modelReady(): Promise<void> { return this.model.loaded; }
  get currentSpeed(): number { return this.currentSpeedMps; }
  get gaitState(): 'idle' | 'walk' | 'run' | 'jumpscare' { return this.model.gaitState; }

  /** Toggle skinned mesh visibility when outside the camera frustum. */
  setRenderVisible(visible: boolean): void {
    this.model.setRenderVisible(visible);
  }

  /** Populate world-space coordinates & intensity for EchoMazeGame's pooled hunter PointLights. */
  writePooledLights(bodyLight: THREE.PointLight, rimLight: THREE.PointLight): void {
    const yaw = this.group.rotation.y;
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    const px = this.position.x;
    const pz = this.position.z;
    // Local offsets (0, 1.52, 1.32) and (0, 2.05, -0.95) rotated by group.rotation.y.
    bodyLight.position.set(px + sin * 1.32, 1.52, pz + cos * 1.32);
    bodyLight.color.copy(this.model.bodyLightColor);
    bodyLight.intensity = this.model.bodyLightIntensity;

    rimLight.position.set(px - sin * 0.95, 2.05, pz - cos * 0.95);
    rimLight.color.copy(this.model.rimLightColor);
    rimLight.intensity = this.model.rimLightIntensity;
  }

  /** True while the hunter is surging because it heard an echo. */
  get isSurging(): boolean {
    return this.pulseBoostRemaining > 0;
  }

  placeAt(col: number, row: number): void {
    const centre = cellCentre(col, row, this.level.cols, this.level.rows);
    this.position.set(centre.x, 0, centre.z);
    this.group.position.copy(this.position);
    this.lastPos.copy(this.position);
    this.currentSpeedMps = 0;
    this.path = [];
    this.pathIndex = 0;
    this.patrolTarget = null;
  }

  freeze(seconds: number): void {
    this.frozen = Math.max(this.frozen, seconds);
  }

  get isFrozen(): boolean {
    return this.frozen > 0;
  }

  get isSpeedBoosted(): boolean { return this.itemSpeedRemaining > 0; }
  get isPhasing(): boolean { return this.itemPhaseRemaining > 0; }

  /** Drive dynamic skeletal pose during the 1.25s camera-space jumpscare. */
  animateJumpscare(elapsed: number): void {
    this.model.animateJumpscare(elapsed);
  }

  /** Restore normal locomotion pose after a jumpscare completes or resets. */
  endJumpscare(): void {
    this.model.endJumpscare();
  }

  /** Pose the hunter explicitly for deterministic verification / QA states. */
  previewLocomotion(speedMps: number, elapsedSeconds: number, surging = false): void {
    this.currentSpeedMps = speedMps;
    this.model.setRenderVisible(true);
    this.model.endJumpscare();
    const step = 1 / 60;
    const steps = Math.max(1, Math.round(elapsedSeconds / step));
    for (let i = 0; i < steps; i += 1) {
      this.time += step;
      this.model.animate(step, this.time, speedMps, surging ? 1 : 0.55, false, surging);
    }
  }

  /** A hunter can claim the same shared pickup pool as the player. */
  claimItem(kind: ItemKind): void {
    if (kind === 'speed') this.itemSpeedRemaining = ITEMS.speed.duration;
    if (kind === 'phase') this.itemPhaseRemaining = ITEMS.phase.duration;
  }

  /** The player just pulsed: every hunter hears it and surges toward them. */
  hearPulse(playerCell: GridPoint, playerPos: THREE.Vector3, range: number): void {
    const d = Math.hypot(playerPos.x - this.position.x, playerPos.z - this.position.z);
    const heard = d <= range;
    this.lastKnown = { col: playerCell.col, row: playerCell.row };
    this.memoryRemaining = this.memorySeconds;
    this.mode = 'hunt';
    this.aggression = Math.min(1, this.aggression + (heard ? 0.85 : 0.45));
    this.pulseBoostRemaining = heard ? this.pulseBoostDuration : this.pulseBoostDuration * 0.55;
    this.repathTimer = 0;
  }

  update(delta: number, playerPos: THREE.Vector3, playerCell: GridPoint): void {
    this.time += delta;
    this.itemSpeedRemaining = Math.max(0, this.itemSpeedRemaining - delta);
    const wasPhasing = this.isPhasing;
    this.itemPhaseRemaining = Math.max(0, this.itemPhaseRemaining - delta);
    if (wasPhasing && !this.isPhasing) {
      const c = worldToCell(this.position.x, this.position.z, this.level.cols, this.level.rows);
      this.placeAt(c.col, c.row);
    }

    if (this.frozen > 0) {
      this.frozen = Math.max(0, this.frozen - delta);
      this.pulseBoostRemaining = 0;
      this.animateVisuals(delta, 0.15);
      return;
    }

    this.lastKnown = { col: playerCell.col, row: playerCell.row };
    this.mode = 'hunt';

    if (this.pulseBoostRemaining > 0) {
      this.pulseBoostRemaining = Math.max(0, this.pulseBoostRemaining - delta);
    }

    const distanceToPlayer = Math.hypot(
      playerPos.x - this.position.x,
      playerPos.z - this.position.z,
    );

    this.aggression = THREE.MathUtils.damp(
      this.aggression,
      this.isSurging ? 1 : 0.55,
      2.2,
      delta,
    );

    this.repathTimer -= delta;
    if (this.repathTimer <= 0) {
      this.repathTimer = 0.45;
      this.repath(playerCell, distanceToPlayer);
    }

    const currentCell = worldToCell(this.position.x, this.position.z, this.level.cols, this.level.rows);
    if (this.isPhasing || (currentCell.col === playerCell.col && currentCell.row === playerCell.row)) {
      const dx = playerPos.x - this.position.x;
      const dz = playerPos.z - this.position.z;
      const distance = Math.hypot(dx, dz);
      const boost = (this.isSurging ? this.pulseBoost : 1) * (this.isSpeedBoosted ? 1.7 : 1);
      const step = Math.min(distance, this.speed * boost * delta);
      if (distance > 0.0001) {
        const x = this.position.x + (dx / distance) * step;
        const z = this.position.z + (dz / distance) * step;
        if (this.isPhasing || !circleHitsWall(x, z, 0.38, this.level.wallSegments)) {
          this.position.x = x;
          this.position.z = z;
          this.group.rotation.y = Math.atan2(dx, dz);
          this.group.position.set(this.position.x, 0, this.position.z);
        }
      }
    } else {
      this.advance(delta);
    }
    this.animateVisuals(delta, this.aggression);
  }

  private repath(playerCell: GridPoint, distanceToPlayer: number): void {
    const currentCell = worldToCell(this.position.x, this.position.z, this.level.cols, this.level.rows);

    let target: GridPoint | null = null;
    if (this.mode === 'hunt' && this.lastKnown) {
      target = this.lastKnown;
      if (currentCell.col === playerCell.col && currentCell.row === playerCell.row) {
        target = playerCell;
      }
    } else if (this.mode === 'search') {
      if (!this.patrolTarget) this.patrolTarget = this.randomReachableCell(currentCell);
      target = this.patrolTarget;
    } else {
      if (!this.patrolTarget || (currentCell.col === this.patrolTarget.col && currentCell.row === this.patrolTarget.row)) {
        this.patrolTarget = this.randomReachableCell(currentCell);
      }
      target = this.patrolTarget;
    }

    if (!target) return;

    // Exact path reuse: maze walls are static, so if our current path already terminates at
    // `target` and the hunter is still positioned on the current or previous waypoint cell,
    // running another BFS would return the exact same shortest-path suffix.
    if (this.path.length > 0 && this.pathIndex < this.path.length) {
      const endNode = this.path[this.path.length - 1];
      if (endNode.col === target.col && endNode.row === target.row) {
        const curNode = this.path[this.pathIndex];
        const prevNode = this.pathIndex > 0 ? this.path[this.pathIndex - 1] : null;
        if (
          (curNode.col === currentCell.col && curNode.row === currentCell.row) ||
          (prevNode !== null && prevNode.col === currentCell.col && prevNode.row === currentCell.row)
        ) {
          return;
        }
      }
    }

    const nextPath = shortestPath(this.maze, currentCell, target);
    if (nextPath.length > 1) {
      const stillValid =
        this.path.length > 0 &&
        this.pathIndex < this.path.length &&
        this.path[this.pathIndex].col === nextPath[1]?.col &&
        this.path[this.pathIndex].row === nextPath[1]?.row;
      if (!stillValid) {
        this.path = nextPath;
        this.pathIndex = 1;
      }
    } else if (distanceToPlayer < 2.2) {
      this.path = [];
    }
  }

  private randomReachableCell(from: GridPoint): GridPoint {
    const dist = distanceField(this.maze, from);
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const col = Math.floor(this.rng() * this.level.cols);
      const row = Math.floor(this.rng() * this.level.rows);
      const idx = row * this.level.cols + col;
      if (dist[idx] > 2 && dist[idx] < this.level.cols + this.level.rows) {
        return { col, row };
      }
    }
    const cell = getCell(this.maze, from.col, from.row + 1);
    return cell ? { col: from.col, row: from.row + 1 } : from;
  }

  private advance(delta: number): void {
    if (this.path.length === 0 || this.pathIndex >= this.path.length) {
      this.group.position.y = 0;
      return;
    }

    const node = this.path[this.pathIndex];
    const target = cellCentre(node.col, node.row, this.level.cols, this.level.rows);
    const dx = target.x - this.position.x;
    const dz = target.z - this.position.z;
    const dist = Math.hypot(dx, dz);

    const stepSpeed = this.speed * (this.isSurging ? this.pulseBoost : 1) * (this.isSpeedBoosted ? 1.7 : 1);
    const step = stepSpeed * delta;

    if (dist <= step || dist < 0.08) {
      this.position.x = target.x;
      this.position.z = target.z;
      this.pathIndex += 1;
      if (this.pathIndex >= this.path.length) {
        this.path = [];
        this.patrolTarget = null;
      }
    } else {
      this.position.x += (dx / dist) * step;
      this.position.z += (dz / dist) * step;
    }

    // Keep feet grounded at y = 0; skeletal pelvis animation supplies natural stride bounce.
    this.group.position.set(this.position.x, 0, this.position.z);
  }

  private animateVisuals(delta: number, aggression: number): void {
    // Derive real horizontal ground speed (m/s) from actual displacement so walk <-> run
    // transitions and leg stride cadence faithfully reflect velocity.
    const moved = Math.hypot(
      this.position.x - this.lastPos.x,
      this.position.z - this.lastPos.z,
    );
    this.lastPos.copy(this.position);
    const instantSpeed = delta > 1e-4 ? moved / delta : 0;
    this.currentSpeedMps = THREE.MathUtils.damp(this.currentSpeedMps, instantSpeed, 8, delta);

    // Face the direction of travel smoothly.
    const node = this.path[this.pathIndex];
    if (node) {
      const target = cellCentre(node.col, node.row, this.level.cols, this.level.rows);
      const dx = target.x - this.position.x;
      const dz = target.z - this.position.z;
      if (Math.hypot(dx, dz) > 0.05) {
        const want = Math.atan2(dx, dz);
        let diff = want - this.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.group.rotation.y += diff * Math.min(1, delta * 9);
      }
    }

    const fastPursuit = this.isSurging || this.isSpeedBoosted;
    this.model.animate(delta, this.time, this.currentSpeedMps, aggression, this.frozen > 0, fastPursuit);
  }

  proximityTo(point: THREE.Vector3): number {
    const d = Math.hypot(point.x - this.position.x, point.z - this.position.z);
    return Math.max(0, 1 - d / (CELL * 3.2)) ** 1.6;
  }

  dispose(): void {
    this.model.dispose();
  }
}
