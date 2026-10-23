import { DIFFICULTY_ORDER, type DifficultyId } from './config';

import { getActiveSettings, type GameSettings } from './settings-contract';
export { CHALLENGE_VERSION } from './settings-contract';
import { CHALLENGE_VERSION } from './settings-contract';
export const MEDAL_WEIGHTS: Readonly<Record<DifficultyId, number>> = getActiveSettings().medalWeights;
export const SCORE_RULES = getActiveSettings().scoreRules;
export function applyScoringSettings(settings: GameSettings): void {
  Object.assign(MEDAL_WEIGHTS, settings.medalWeights);
  for (const id of DIFFICULTY_ORDER) SCORE_RULES[id] = { ...settings.scoreRules[id] };
}

export interface ScoreInput {
  runId: string;
  difficulty: DifficultyId;
  timeMs: number;
  echoes: number;
  pickups: number;
  spawnedItems: number;
  seed: number;
}
export interface RunResult extends ScoreInput {
  configRevision: number;
  scoreEpoch: number;
  score: number;
  rulesVersion: typeof CHALLENGE_VERSION;
  breakdown: { base: number; timeBonus: number; pickupBonus: number; echoPenalty: number };
}

/** Pure public formula. Invalid statistics fail closed rather than silently clamp. */
export function scoreRun(input: ScoreInput, settings: GameSettings = getActiveSettings()): RunResult {
  if (!input || typeof input.runId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/.test(input.runId)) throw new Error('Invalid runId');
  if (!DIFFICULTY_ORDER.includes(input.difficulty)) throw new Error('Invalid difficulty');
  if (!Number.isFinite(input.timeMs) || input.timeMs < 0 || input.timeMs > Number.MAX_SAFE_INTEGER) throw new Error('Invalid timeMs');
  for (const key of ['echoes', 'pickups', 'spawnedItems', 'seed'] as const) {
    if (!Number.isSafeInteger(input[key]) || input[key] < 0) throw new Error(`Invalid ${key}`);
  }
  if (input.pickups > input.spawnedItems) throw new Error('Pickups exceed spawned items');
  const timeMs = Math.max(1, Math.round(input.timeMs));
  const rule = settings.scoreRules[input.difficulty];
  const breakdown = {
    base: rule.base,
    timeBonus: Math.round(rule.timeBonusCap * Math.max(0, 1 - timeMs / (rule.referenceSeconds * 1000))),
    pickupBonus: input.pickups * rule.pickupValue,
    echoPenalty: input.echoes * rule.echoCost,
  };
  for (const value of Object.values(breakdown)) if (!Number.isSafeInteger(value)) throw new Error('Score arithmetic overflow');
  const rawScore = breakdown.base + breakdown.timeBonus + breakdown.pickupBonus - breakdown.echoPenalty;
  if (!Number.isSafeInteger(rawScore)) throw new Error('Score arithmetic overflow');
  return { ...input, timeMs, score: Math.max(0, rawScore), rulesVersion: CHALLENGE_VERSION,
    configRevision: settings.revision, scoreEpoch: settings.scoreEpoch, breakdown };
}
