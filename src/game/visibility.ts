import { LAMP_CORE, LAMP_RADIUS } from './config';

/** One visibility contract for the 3D shaders and the 2D map. */
export const ECHO_SPEED = 34;
export const ECHO_MEMORY_SECONDS = 2.4;

export interface RevealState {
  originX: number;
  originZ: number;
  elapsed: number;
  range: number;
  radius: number;
  active: boolean;
  /** Per-point afterimage lifetime. Optional for older diagnostics fixtures. */
  memorySeconds?: number;
}

export const EMPTY_REVEAL: RevealState = {
  originX: 0, originZ: 0, elapsed: -1, range: 0, radius: 0, active: false,
};

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function lampBrightness(distance: number): number {
  if (distance >= LAMP_RADIUS) return 0;
  const t = 1 - smoothstep(LAMP_CORE, LAMP_RADIUS, distance);
  return t * t * t * (0.62 + 0.38 * t);
}

export function echoBrightness(distance: number, reveal: RevealState): number {
  if (!reveal.active || distance > reveal.range) return 0;
  const age = reveal.elapsed - distance / ECHO_SPEED;
  if (age < 0 || age >= (reveal.memorySeconds ?? ECHO_MEMORY_SECONDS)) return 0;
  // Each point fades according to when the crest reached it, not when the
  // pulse began. A merged wall cannot light up its entire length at once.
  const memory = 0.88 * (1 - smoothstep(0.12, reveal.memorySeconds ?? ECHO_MEMORY_SECONDS, age));
  const crest = Math.exp(-age * age * 220) * 0.24;
  return Math.min(1, memory + crest);
}

export function visibilityAt(
  x: number, z: number, playerX: number, playerZ: number, reveal: RevealState,
): number {
  return Math.max(
    lampBrightness(Math.hypot(x - playerX, z - playerZ)),
    echoBrightness(Math.hypot(x - reveal.originX, z - reveal.originZ), reveal),
  );
}

// Kept beside the CPU implementation so tests can enforce a single contract.
export const VISIBILITY_GLSL = `
  uniform vec3 uPlayerPos;
  uniform vec3 uEchoOrigin;
  uniform float uEchoElapsed;
  uniform float uEchoRange;
  uniform float uEchoActive;
  uniform float uEchoMemory;
  float lampBrightness(float d) {
    float t = 1.0 - smoothstep(${LAMP_CORE.toFixed(2)}, ${LAMP_RADIUS.toFixed(2)}, d);
    return t * t * t * (0.62 + 0.38 * t);
  }
  float echoBrightness(float d) {
    if (uEchoActive < 0.5 || d > uEchoRange) return 0.0;
    float age = uEchoElapsed - d / ${ECHO_SPEED.toFixed(2)};
    if (age < 0.0 || age >= uEchoMemory) return 0.0;
    float memory = 0.88 * (1.0 - smoothstep(0.12, uEchoMemory, age));
    float crest = exp(-age * age * 220.0) * 0.24;
    return min(1.0, memory + crest);
  }
  float visibilityAt(vec2 p) {
    return max(lampBrightness(distance(p, uPlayerPos.xz)),
               echoBrightness(distance(p, uEchoOrigin.xz)));
  }
`;
