import { DEFAULT_DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyConfig, type DifficultyId } from './config';
import { freshMediaDefaults, validateMedia, type MediaSettings } from './media-contract';

export const SETTINGS_ROW_ID = 'active';

export const SETTINGS_SCHEMA_VERSION = 1;
export const CHALLENGE_VERSION = 3;
export interface ScoreRule { base: number; referenceSeconds: number; timeBonusCap: number; pickupValue: number; echoCost: number }
export interface GameSettings {
  schemaVersion: number;
  /** Independent from scoring revisions: replacing media never invalidates runs. */
  mediaRevision: number;
  media: MediaSettings;
  revision: number;
  /** Incremented on clear: previously running clients cannot restore stale medals/runs. */
  scoreEpoch: number;
  difficulties: Record<DifficultyId, DifficultyConfig>;
  medalWeights: Record<DifficultyId, number>;
  scoreRules: Record<DifficultyId, ScoreRule>;
}
export const DEFAULT_SETTINGS: Readonly<GameSettings> = {
  schemaVersion: SETTINGS_SCHEMA_VERSION, revision: 1, scoreEpoch: 1,
  mediaRevision: 1, media: freshMediaDefaults(),
  difficulties: JSON.parse(JSON.stringify(DEFAULT_DIFFICULTIES)),
  medalWeights: { tutorial: 1, easy: 3, normal: 6, hard: 10 },
  scoreRules: {
    tutorial: { base: 1000, referenceSeconds: 60, timeBonusCap: 500, pickupValue: 50, echoCost: 20 },
    easy: { base: 2000, referenceSeconds: 180, timeBonusCap: 1000, pickupValue: 90, echoCost: 35 },
    normal: { base: 3500, referenceSeconds: 300, timeBonusCap: 1750, pickupValue: 140, echoCost: 45 },
    hard: { base: 5500, referenceSeconds: 480, timeBonusCap: 2750, pickupValue: 200, echoCost: 60 },
  },
};
export const freshDefaults = (): GameSettings => structuredClone(DEFAULT_SETTINGS);
export const ITEM_TYPES = ['freeze', 'speed', 'phase'] as const;
export interface NumericField { key: keyof DifficultyConfig; label: string; min: number; max: number; step: number; hint?: string }
export const DIFFICULTY_FIELDS: NumericField[] = [
  { key: 'cols', label: '地图列数', min: 5, max: 41, step: 1 },
  { key: 'rows', label: '地图行数', min: 5, max: 41, step: 1 },
  { key: 'hunters', label: '怪物数量', min: 0, max: 30, step: 1 },
  { key: 'hunterSpeed', label: '怪物速度', min: 0.5, max: 12, step: 0.05 },
  { key: 'items', label: '道具候选数量', min: 0, max: 200, step: 1, hint: '实际生成数受概率和保底影响' },
  { key: 'itemMinimum', label: '道具保底数量', min: 0, max: 200, step: 1 },
  { key: 'itemSpawnChance', label: '道具生成概率', min: 0, max: 1, step: 0.01, hint: '0～1，0.8 即 80%' },
  { key: 'loopChance', label: '迷宫环路概率', min: 0, max: 0.5, step: 0.001 },
  { key: 'hunterSpawnDistance', label: '怪物出生安全距离', min: 1, max: 40, step: 1 },
  { key: 'hunterMemory', label: '怪物记忆时长（秒）', min: 0.5, max: 60, step: 0.1 },
  { key: 'hunterPulseBoost', label: '回声后怪物加速倍率', min: 1, max: 4, step: 0.05 },
  { key: 'pulseBoostDuration', label: '回声加速持续（秒）', min: 0, max: 30, step: 0.1 },
  { key: 'pulseCooldown', label: '回声冷却（秒）', min: 0.5, max: 15, step: 0.1 },
  { key: 'pulseRange', label: '回声扫描范围', min: 8, max: 120, step: 1 },
  { key: 'revealDuration', label: '亮屏余晖（秒）', min: 0.2, max: 10, step: 0.1 },
  { key: 'sprintDuration', label: '冲刺蓄力时长（秒）', min: 1, max: 30, step: 0.1, hint: '满格按住 Shift 可持续冲刺的时间' },
  { key: 'sprintRecovery', label: '冲刺恢复耗时（秒）', min: 1, max: 30, step: 0.1, hint: '从空槽恢复至满格所需时间' },
];
const OPTIONAL_DIFFICULTY_DEFAULTS = new Set<keyof DifficultyConfig>(['sprintDuration', 'sprintRecovery']);
export const SCORE_FIELDS: Array<{ key: keyof ScoreRule; label: string; min: number; max: number }> = [
  { key: 'base', label: '基础分', min: 0, max: 100000 },
  { key: 'referenceSeconds', label: '时间参考（秒）', min: 1, max: 14400 },
  { key: 'timeBonusCap', label: '时间加分上限', min: 0, max: 100000 },
  { key: 'pickupValue', label: '每个道具加分', min: 0, max: 10000 },
  { key: 'echoCost', label: '每次回声扣分', min: 0, max: 10000 },
];
function number(value: unknown, label: string, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isSafeInteger(value))) {
    throw new Error(`${label}必须是 ${min}～${max} 范围内的${integer ? '整数' : '数字'}`);
  }
  return value;
}
/** Pick only declared keys; reject invalid bounds and impossible crowding. */
export function validateSettings(value: unknown): GameSettings {
  if (!value || typeof value !== 'object') throw new Error('配置格式错误');
  const input = value as GameSettings, result = freshDefaults();
  if (input.schemaVersion !== SETTINGS_SCHEMA_VERSION) throw new Error('不支持的配置格式');
  result.revision = number(input.revision, '参数版本', 1, 2147483647, true);
  result.scoreEpoch = number(input.scoreEpoch, '成绩批次', 1, 2147483647, true);
  // Pre-media payloads remain readable without a production migration/write.
  result.mediaRevision = number(input.mediaRevision ?? 1, '素材版本', 1, 2147483647, true);
  result.media = input.media === undefined ? freshMediaDefaults() : validateMedia(input.media);
  for (const id of DIFFICULTY_ORDER) {
    const cfg = input.difficulties?.[id];
    if (!cfg) throw new Error(`缺少${DEFAULT_DIFFICULTIES[id].label}配置`);
    for (const field of DIFFICULTY_FIELDS) {
      // Pre-stamina payloads remain readable without a production DB migration.
      const rawValue =
        cfg[field.key] === undefined && OPTIONAL_DIFFICULTY_DEFAULTS.has(field.key)
          ? DEFAULT_DIFFICULTIES[id][field.key]
          : cfg[field.key];
      (result.difficulties[id] as unknown as Record<string, number>)[field.key] = number(
        rawValue,
        field.label,
        field.min,
        field.max,
        field.step === 1,
      );
    }
    if (cfg.itemMinimum > cfg.items) throw new Error('道具保底不能大于候选数量');
    if (cfg.itemMinimum + cfg.hunters + 2 > cfg.cols * cfg.rows) throw new Error('地图空间不足，无法容纳道具保底、怪物和出入口');
    // Manhattan upper bound for a graph-distance safety zone; conservatively
    // leave a full zone plus spawn/exit cells on even the smallest maze.
    const reserved = 2 + 2 * cfg.hunterSpawnDistance * (cfg.hunterSpawnDistance - 1);
    if (cfg.hunters && cfg.hunters + Math.min(cfg.items, cfg.itemMinimum) + reserved > cfg.cols * cfg.rows) {
      throw new Error(`${result.difficulties[id].label}地图太小，无法容纳怪物与安全距离`);
    }
    for (const kind of ITEM_TYPES) result.difficulties[id].itemWeights[kind] = number(cfg.itemWeights?.[kind], '道具类型权重', 0, 1000, true);
    if (ITEM_TYPES.every((kind) => cfg.itemWeights[kind] === 0)) throw new Error('道具类型权重不能全部为 0');
    result.medalWeights[id] = number(input.medalWeights?.[id], '勋章权重', 1, 1000, true);
    for (const field of SCORE_FIELDS) result.scoreRules[id][field.key] = number(input.scoreRules?.[id]?.[field.key], field.label, field.min, field.max, true);
  }
  return result;
}

let activeSettings: GameSettings = freshDefaults();
export function getActiveSettings(): GameSettings { return structuredClone(activeSettings); }
export function setActiveSettings(value: unknown): GameSettings {
  activeSettings = validateSettings(value);
  return getActiveSettings();
}
export function medalWeightTotal(settings = activeSettings): number {
  return DIFFICULTY_ORDER.reduce((total, id) => total + settings.medalWeights[id], 0);
}
