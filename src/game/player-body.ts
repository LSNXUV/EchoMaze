import * as THREE from 'three';
import { CELL, type ItemKind } from './config';
import { isBlocked, type GridPoint, type Maze } from './maze';
import { cellCentre, worldToCell } from './level';
import { circleHitsWall, type WallSegment } from './walls';

export const PLAYER_RADIUS = 0.55;
export const SPRINT_RECOVER_THRESHOLD = 0.22;
const EYE_HEIGHT = 1.62;
const WALK_SPEED = 4.6;
const SPRINT_MULT = 1.72;
const SPRINT_REGEN_DELAY = 0.50;
const SPRINT_EXHAUST_DELAY = 1.05;
const ACCEL = 26;
const FRICTION = 14;
const MOUSE_SENS = 0.0022;

export interface PlayerState {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  yaw: number;
  pitch: number;
  sprinting: boolean;
  phasing: boolean;
  speedBoost: number;
  /** Seconds of an explicit movement stun; ordinary wall contact never adds it. */
  stun: number;
}

/**
 * First-person walker with grid-aware collision.
 *
 * Collision is resolved per-axis against the maze wall flags rather than with a
 * physics engine: the maze is axis-aligned boxes, so a swept AABB test per axis
 * is exact, allocation-free and deterministic.
 */
export class PlayerBody {
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  yaw = 0;
  pitch = 0;

  sprinting = false;
  phasing = false;
  speedBoost = 1;
  stun = 0;

  /** Sprint stamina parameters (configured per difficulty). */
  sprintMax = 4.8;
  sprintRecovery = 4.5;
  /** Normalised sprint stamina in [0, 1]. */
  stamina = 1;
  /** True after draining to 0 until stamina recovers past SPRINT_RECOVER_THRESHOLD. */
  sprintExhausted = false;
  /** One-frame edge triggers for HUD/audio cues. */
  justExhausted = false;
  justRecoveredSprint = false;

  /** Camera-shake trauma, fed by wall impacts and hunter proximity. */
  trauma = 0;
  /** Extra FOV kick in degrees, decays in update. */
  fovPunch = 0;

  private readonly moveIntent = new THREE.Vector2();
  private wantSprint = false;
  private sprintRegenDelay = 0;
  private dynamicFovOffset = 0;
  private bobPhase = 0;
  private bobAmount = 0;
  private readonly lastSafe = new THREE.Vector3();
  reducedMotion = false;
  collidedThisFrame = false;

  configureSprint(durationSeconds: number, recoverySeconds: number): void {
    this.sprintMax = Math.max(0.5, durationSeconds);
    this.sprintRecovery = Math.max(0.5, recoverySeconds);
    this.stamina = 1;
    this.sprintExhausted = false;
    this.sprintRegenDelay = 0;
    this.justExhausted = false;
    this.justRecoveredSprint = false;
  }

  reset(col: number, row: number, cols: number, rows: number, yaw: number): void {
    const centre = cellCentre(col, row, cols, rows);
    this.position.set(centre.x, EYE_HEIGHT, centre.z);
    this.lastSafe.copy(this.position);
    this.collidedThisFrame = false;
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = 0;
    this.sprinting = false;
    this.wantSprint = false;
    this.phasing = false;
    this.speedBoost = 1;
    this.stun = 0;
    this.stamina = 1;
    this.sprintExhausted = false;
    this.sprintRegenDelay = 0;
    this.justExhausted = false;
    this.justRecoveredSprint = false;
    this.trauma = 0;
    this.fovPunch = 0;
    this.dynamicFovOffset = 0;
    this.bobPhase = 0;
    this.bobAmount = 0;
  }

  look(dx: number, dy: number): void {
    this.yaw -= dx * MOUSE_SENS;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * MOUSE_SENS, -1.15, 1.15);
  }

  setIntent(x: number, y: number, sprint: boolean): void {
    this.moveIntent.set(x, y);
    if (this.moveIntent.lengthSq() > 1) this.moveIntent.normalize();
    this.wantSprint = sprint;
  }

  get isRechargingSprint(): boolean {
    return !this.sprinting && this.stamina < 0.999 && this.sprintRegenDelay <= 0;
  }

  /** Absolute forward direction on the XZ plane (camera space -> world). */
  forward(target: THREE.Vector3): THREE.Vector3 {
    return target.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }

  update(delta: number, segments: WallSegment[], cols: number, rows: number, frozen: boolean): number {
    if (this.stun > 0) this.stun = Math.max(0, this.stun - delta);
    this.justExhausted = false;
    this.justRecoveredSprint = false;

    const canMove = !frozen && this.stun <= 0;
    const isTryingToMove = canMove && this.moveIntent.lengthSq() > 0.01;
    const canSprintNow = !this.sprintExhausted && this.stamina > 0.0001;
    const activeSprint = isTryingToMove && this.wantSprint && canSprintNow;
    this.sprinting = activeSprint;

    if (activeSprint) {
      this.stamina = Math.max(0, this.stamina - delta / this.sprintMax);
      if (this.stamina <= 0) {
        this.stamina = 0;
        this.sprintExhausted = true;
        this.sprinting = false;
        this.sprintRegenDelay = SPRINT_EXHAUST_DELAY;
        this.justExhausted = true;
      } else {
        this.sprintRegenDelay = SPRINT_REGEN_DELAY;
      }
    } else if (this.sprintRegenDelay > 0) {
      this.sprintRegenDelay = Math.max(0, this.sprintRegenDelay - delta);
    } else if (this.stamina < 1) {
      this.stamina = Math.min(1, this.stamina + delta / this.sprintRecovery);
      if (this.sprintExhausted && this.stamina >= SPRINT_RECOVER_THRESHOLD) {
        this.sprintExhausted = false;
        this.justRecoveredSprint = true;
      }
    }

    const boost = this.speedBoost;
    const sprintFactor = this.sprinting ? SPRINT_MULT : 1;
    const maxSpeed = WALK_SPEED * boost * sprintFactor;

    // Desired velocity in world space from the yaw basis.
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const wishX = this.moveIntent.x * cos - this.moveIntent.y * sin;
    const wishZ = -this.moveIntent.x * sin - this.moveIntent.y * cos;
    const wishLen = Math.hypot(wishX, wishZ);

    const targetX = canMove ? (wishLen > 0.001 ? (wishX / wishLen) * maxSpeed : 0) : 0;
    const targetZ = canMove ? (wishLen > 0.001 ? (wishZ / wishLen) * maxSpeed : 0) : 0;

    const rate = wishLen > 0.001 ? ACCEL : FRICTION;
    this.velocity.x = THREE.MathUtils.damp(this.velocity.x, targetX, rate, delta);
    this.velocity.z = THREE.MathUtils.damp(this.velocity.z, targetZ, rate, delta);

    // Resolve X/Z separately: discard only the wall-normal component. Never
    // renormalise the tangent to full speed or stun both axes on wall contact.
    const moveX = this.velocity.x * delta;
    const moveZ = this.velocity.z * delta;
    this.collidedThisFrame = false;
    if (!this.phasing) this.resolveEmbedded(segments, cols, rows);
    const startX = this.position.x, startZ = this.position.z;

    if (!this.phasing) {
      // Small sweeps prevent tunnelling even with sprint + speed pickup during
      // a stalled frame. Recheck after tangential movement to round an end cap.
      const steps = Math.max(1, Math.ceil(Math.hypot(moveX, moveZ) / 0.15));
      let blockedX = false, blockedZ = false;
      for (let step = 0; step < steps; step += 1) {
        blockedX = this.slideAxis('x', moveX / steps, segments, cols, rows) || blockedX;
        blockedZ = this.slideAxis('z', moveZ / steps, segments, cols, rows) || blockedZ;
      }
      if (blockedX) this.velocity.x = 0;
      if (blockedZ) this.velocity.z = 0;
      this.collidedThisFrame = blockedX || blockedZ;
      this.lastSafe.copy(this.position);
    } else {
      // Phase actually passes through interior walls. Do not eject the player
      // every frame; only resolve their position when the effect expires.
      const halfW = cols * CELL / 2 - PLAYER_RADIUS - 0.25;
      const halfD = rows * CELL / 2 - PLAYER_RADIUS - 0.25;
      this.position.x = THREE.MathUtils.clamp(this.position.x + moveX, -halfW, halfW);
      this.position.z = THREE.MathUtils.clamp(this.position.z + moveZ, -halfD, halfD);
      if (this.canOccupy(this.position.x, this.position.z, segments, cols, rows)) this.lastSafe.copy(this.position);
    }

    // Camera bob and footsteps use achieved movement, not rejected input.
    const speed = delta > 0 ? Math.hypot(this.position.x - startX, this.position.z - startZ) / delta : 0;
    const normalised = Math.min(1, speed / (WALK_SPEED * SPRINT_MULT));
    this.bobAmount = THREE.MathUtils.damp(this.bobAmount, normalised, 8, delta);
    this.bobPhase += delta * (6 + normalised * 7);

    this.trauma = Math.max(0, this.trauma - delta * 1.5);
    this.fovPunch *= Math.exp(-delta / 0.22);
    if (this.fovPunch < 0.001) this.fovPunch = 0;

    const targetFovOffset = (this.sprinting ? 3.4 : 0) + (this.speedBoost > 1.01 ? 5.6 : 0);
    this.dynamicFovOffset = THREE.MathUtils.damp(this.dynamicFovOffset, targetFovOffset, 7, delta);
    if (this.dynamicFovOffset < 0.005) this.dynamicFovOffset = 0;

    return speed;
  }

  applyCamera(camera: THREE.PerspectiveCamera, baseFov: number): void {
    const bob = this.reducedMotion ? 0 : Math.sin(this.bobPhase) * 0.045 * this.bobAmount;
    const roll = this.reducedMotion ? 0 : Math.cos(this.bobPhase * 0.5) * 0.012 * this.bobAmount;

    camera.position.set(this.position.x, this.position.y + bob, this.position.z);
    camera.rotation.set(0, 0, 0);
    camera.rotation.order = 'YXZ';
    camera.rotation.y = this.yaw;
    camera.rotation.x = this.pitch;
    camera.rotation.z = roll;

    const traumaShake = this.trauma * this.trauma;
    if (!this.reducedMotion && traumaShake > 0.0001) {
      const t = performance.now() * 0.001;
      camera.position.x += Math.sin(t * 47.3) * 0.16 * traumaShake;
      camera.position.y += Math.sin(t * 61.7) * 0.14 * traumaShake;
      camera.rotation.z += Math.sin(t * 53.1) * 0.05 * traumaShake;
    }

    const desiredFov = baseFov + this.fovPunch + (this.reducedMotion ? 0 : this.dynamicFovOffset);
    if (Math.abs(camera.fov - desiredFov) > 0.005) {
      camera.fov = desiredFov;
      camera.updateProjectionMatrix();
    }
  }

  get isRunning(): boolean {
    return Math.hypot(this.velocity.x, this.velocity.z) > WALK_SPEED * 1.2;
  }

  /**
   * Collision against the merged wall segments.
   *
   * A circle-vs-box test with the player radius substituted in. The old version
   * tested four AABB corners against per-cell wall bands, which had two flaws:
   * corner probes can straddle a thin wall without any corner landing inside it,
   * and the band test only fired for the cell you were standing in — so the
   * player could walk parallel to a wall and enter the wall's own footprint at
   * its endpoint.
   */
  /** Move as far as this axis allows; the other axis remains unconstrained. */
  private slideAxis(axis: 'x' | 'z', amount: number, segments: WallSegment[], cols: number, rows: number): boolean {
    if (Math.abs(amount) < 1e-10) return false;
    const origin = this.position[axis];
    const fits = (fraction: number): boolean => this.canOccupy(
      axis === 'x' ? origin + amount * fraction : this.position.x,
      axis === 'z' ? origin + amount * fraction : this.position.z,
      segments, cols, rows,
    );
    if (fits(1)) { this.position[axis] += amount; return false; }
    // Find the first contact instead of rejecting a whole frame's displacement.
    // The sweep is at most 0.15m, so twelve refinements leave <0.04mm error.
    let safe = 0, blocked = 1;
    for (let i = 0; i < 12; i += 1) {
      const middle = (safe + blocked) / 2;
      if (fits(middle)) safe = middle; else blocked = middle;
    }
    this.position[axis] = origin + amount * safe;
    return true;
  }

  private canOccupy(x: number, z: number, segments: WallSegment[], cols: number, rows: number): boolean {
    const halfW = (cols * CELL) / 2;
    const halfD = (rows * CELL) / 2;
    if (x < -halfW + PLAYER_RADIUS || x > halfW - PLAYER_RADIUS) return false;
    if (z < -halfD + PLAYER_RADIUS || z > halfD - PLAYER_RADIUS) return false;
    return !circleHitsWall(x, z, PLAYER_RADIUS, segments);
  }

  private resolveEmbedded(segments: WallSegment[], cols: number, rows: number): void {
    if (this.canOccupy(this.position.x, this.position.z, segments, cols, rows)) return;
    // Try the last known safe position first. This handles the phase-expired
    // ejection in one step instead of iterating towards the cell centre.
    if (this.canOccupy(this.lastSafe.x, this.lastSafe.z, segments, cols, rows)) {
      this.position.x = this.lastSafe.x; this.position.z = this.lastSafe.z; return;
    }
    let guard = 8;
    while (guard > 0 && !this.canOccupy(this.position.x, this.position.z, segments, cols, rows)) {
      guard -= 1;
      const { col, row } = worldToCell(this.position.x, this.position.z, cols, rows);
      const centre = cellCentre(col, row, cols, rows);
      this.position.x = THREE.MathUtils.lerp(this.position.x, centre.x, 0.6);
      this.position.z = THREE.MathUtils.lerp(this.position.z, centre.z, 0.6);
    }
  }
}

/** Whether a straight segment crosses a wall — used for pulse line-of-sight. */
export function segmentClear(
  maze: Maze,
  from: GridPoint,
  to: GridPoint,
  maxSteps = 64,
): boolean {
  let cursor = from;
  let guard = maxSteps;
  while (guard > 0) {
    guard -= 1;
    if (cursor.col === to.col && cursor.row === to.row) return true;
    const next: GridPoint = {
      col: cursor.col + Math.sign(to.col - cursor.col),
      row: cursor.row + Math.sign(to.row - cursor.row),
    };
    if (isBlocked(maze, cursor, next)) return false;
    if (next.col !== cursor.col && next.row !== cursor.row) {
      // Diagonal step: require both orthogonal legs to be open.
      const horizontalOk = !isBlocked(maze, cursor, { col: next.col, row: cursor.row });
      const verticalOk = !isBlocked(maze, { col: next.col, row: cursor.row }, next);
      if (!(horizontalOk && verticalOk)) return false;
    }
    cursor = next;
  }
  return false;
}

export type { ItemKind };
