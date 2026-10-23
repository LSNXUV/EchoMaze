/**
 * Deterministic seeded RNG (mulberry32). Route ALL gameplay randomness through
 * a seeded generator instead of Math.random so the __THREE_GAME_TEST_HOOKS__
 * seed() hook keeps visual baselines and bot playtests reproducible.
 */
/** Fresh production seed. Deterministic gameplay still starts from this seed. */
export function createRandomSeed(previous?: number): number {
  const value = new Uint32Array(1);
  globalThis.crypto.getRandomValues(value);
  const candidate = value[0];
  // Extremely unlikely repeat, but a new start must not reuse the last layout.
  return candidate === previous ? (candidate + 1) >>> 0 : candidate;
}

export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
