import { ECHO_MEMORY_SECONDS, ECHO_SPEED, type RevealState } from './visibility';

/** Fixed-origin scan and a two-second, point-local afterimage. */
export class EchoSystem {
  active = false;
  radius = 0;
  elapsed = -1;
  energy = 0;
  readonly origin = { x: 0, z: 0 };
  private range = 30;
  private cooldown = 2.4;
  private cooldownRemaining = 0;
  private memorySeconds = ECHO_MEMORY_SECONDS;
  private readonly snapshot: RevealState = {
    originX: 0,
    originZ: 0,
    elapsed: -1,
    range: 30,
    radius: 0,
    active: false,
    memorySeconds: ECHO_MEMORY_SECONDS,
  };

  configure(range: number, cooldown: number, fade: number): void {
    this.range = range; this.cooldown = cooldown;
    this.memorySeconds = Number.isFinite(fade) ? Math.max(0.13, fade) : ECHO_MEMORY_SECONDS;
    this.reset();
  }
  reset(): void {
    this.active = false; this.radius = 0; this.elapsed = -1;
    this.energy = 0; this.cooldownRemaining = 0;
  }
  get ready(): boolean { return this.cooldownRemaining <= 0; }
  get cooldownRatio(): number {
    return this.cooldown <= 0 ? 1 : 1 - Math.min(1, this.cooldownRemaining / this.cooldown);
  }
  get state(): RevealState {
    const s = this.snapshot;
    s.originX = this.origin.x;
    s.originZ = this.origin.z;
    s.elapsed = this.elapsed;
    s.range = this.range;
    s.radius = this.radius;
    s.active = this.active;
    s.memorySeconds = this.memorySeconds;
    return s;
  }
  pulse(x: number, z: number): boolean {
    if (!this.ready) return false;
    this.origin.x = x; this.origin.z = z;
    this.active = true; this.radius = 0; this.elapsed = 0;
    this.energy = 1; this.cooldownRemaining = this.cooldown;
    return true;
  }
  update(delta: number): void {
    this.cooldownRemaining = Math.max(0, this.cooldownRemaining - delta);
    if (!this.active) return;
    this.elapsed += delta;
    this.radius = Math.min(this.range, this.elapsed * ECHO_SPEED);
    this.energy = Math.max(0, 1 - this.elapsed / (this.range / ECHO_SPEED + this.memorySeconds));
    if (this.elapsed >= this.range / ECHO_SPEED + this.memorySeconds) {
      this.active = false; this.energy = 0;
    }
  }
}
