/**
 * Difficulty contract for Echo Maze.
 * Every tier scales map size, hunter count/speed, item density and the cost of pulsing.
 */
export type DifficultyId = 'tutorial' | 'easy' | 'normal' | 'hard';

export interface DifficultyConfig {
  id: DifficultyId;
  label: string;
  /** Maze grid is `cols` x `rows` cells. */
  cols: number;
  rows: number;
  /** Fraction of interior walls removed to create loops (lower = more dead ends). */
  loopChance: number;
  hunters: number;
  hunterSpeed: number;
  /** Seconds a hunter pursues the last known echo position. */
  hunterMemory: number;
  /** Speed multiplier applied for `pulseBoostDuration` seconds after a pulse. */
  hunterPulseBoost: number;
  /** How long the post-pulse speed boost lasts, in seconds. */
  pulseBoostDuration: number;
  /** Minimum shortest-path distance from player spawn, in cells. */
  hunterSpawnDistance: number;
  /** Candidate slots, not a guaranteed number of items. */
  items: number;
  /** Each candidate independently survives this Bernoulli draw. */
  itemSpawnChance: number;
  /** Top up failed draws to this floor (without exceeding candidate slots). */
  itemMinimum: number;
  itemWeights: Record<ItemKind, number>;
  /** Seconds between echo pulses. */
  pulseCooldown: number;
  /** How far the scan ring travels, in world units. */
  pulseRange: number;
  /** Seconds the revealed geometry stays faintly visible. */
  revealDuration: number;
  /** Max continuous Shift sprint duration on a full bar, in seconds. */
  sprintDuration: number;
  /** Seconds required to recharge sprint bar from 0% to 100%. */
  sprintRecovery: number;
  medal: string;
}

export const CELL = 4;
export const WALL_HEIGHT = 3.4;
export const WALL_THICKNESS = 0.5;

/**
 * Hard visibility radius of the player's lamp, in world units.
 * Inside this radius surfaces are lit with a smooth inverse falloff; outside it
 * they are *exactly* black. A soft exponential falloff is what made the first
 * build feel like "dim room" rather than "you are blind past three metres".
 */
export const LAMP_RADIUS = 8.0;
/** Still-visible fraction of full brightness right at the lamp's surface. */
export const LAMP_CORE = 1.0;

export const DEFAULT_DIFFICULTIES: Readonly<Record<DifficultyId, DifficultyConfig>> = {
  tutorial: {
    id: 'tutorial',
    label: '新手',
    cols: 7,
    rows: 7,
    loopChance: 0.22,
    hunters: 1,
    hunterSpeed: 1.85,
    hunterMemory: 2.0,
    hunterPulseBoost: 1.2,
    pulseBoostDuration: 1.8,
    hunterSpawnDistance: 4,
    itemSpawnChance: 1,
    itemMinimum: 3,
    itemWeights: { freeze: 40, speed: 35, phase: 25 },
    items: 6,
    pulseCooldown: 1.5,
    pulseRange: 28,
    revealDuration: 3.0,
    sprintDuration: 6.0,
    sprintRecovery: 3.5,
    medal: '初入迷宫',
  },
  easy: {
    id: 'easy',
    label: '简单',
    cols: 13,
    rows: 13,
    loopChance: 0.18,
    hunters: 3,
    hunterSpeed: 3.1,
    hunterMemory: 4,
    hunterPulseBoost: 1.45,
    pulseBoostDuration: 3.0,
    hunterSpawnDistance: 5,
    itemSpawnChance: 0.8,
    itemMinimum: 2,
    itemWeights: { freeze: 40, speed: 40, phase: 20 },
    items: 8,
    pulseCooldown: 2.5,
    pulseRange: 30,
    revealDuration: 2,
    sprintDuration: 4.8,
    sprintRecovery: 4.5,
    medal: '寻路者',
  },
  normal: {
    id: 'normal',
    label: '普通',
    cols: 17,
    rows: 17,
    loopChance: 0.15,
    hunters: 4,
    hunterSpeed: 3.3,
    hunterMemory: 4.5,
    hunterPulseBoost: 1.46,
    pulseBoostDuration: 3.0,
    hunterSpawnDistance: 6,
    itemSpawnChance: 0.78,
    itemMinimum: 3,
    itemWeights: { freeze: 35, speed: 40, phase: 25 },
    items: 10,
    pulseCooldown: 2.7,
    pulseRange: 34,
    revealDuration: 2.0,
    sprintDuration: 3.8,
    sprintRecovery: 5.5,
    medal: '回声行者',
  },
  hard: {
    id: 'hard',
    label: '困难',
    cols: 21,
    rows: 21,
    loopChance: 0.12,
    hunters: 5,
    hunterSpeed: 3.55,
    hunterMemory: 5.5,
    hunterPulseBoost: 1.52,
    pulseBoostDuration: 3.2,
    hunterSpawnDistance: 7,
    itemSpawnChance: 0.72,
    itemMinimum: 4,
    itemWeights: { freeze: 30, speed: 45, phase: 25 },
    items: 11,
    pulseCooldown: 3.0,
    pulseRange: 36,
    revealDuration: 1.8,
    sprintDuration: 3.0,
    sprintRecovery: 6.5,
    medal: '虚空漫步者',
  },
};

/** Active configuration is replaced only at a menu/new-level boundary. */
export const DIFFICULTIES: Record<DifficultyId, DifficultyConfig> = JSON.parse(JSON.stringify(DEFAULT_DIFFICULTIES));
export function applyDifficultyConfig(config: Record<DifficultyId, DifficultyConfig>): void {
  for (const id of DIFFICULTY_ORDER) DIFFICULTIES[id] = { ...config[id], itemWeights: { ...config[id].itemWeights } };
}

export const DIFFICULTY_ORDER: DifficultyId[] = ['tutorial', 'easy', 'normal', 'hard'];

export type ItemKind = 'freeze' | 'speed' | 'phase';

export interface ItemDef {
  kind: ItemKind;
  label: string;
  hint: string;
  color: string;
  duration: number;
}

export const ITEMS: Record<ItemKind, ItemDef> = {
  freeze: {
    kind: 'freeze',
    label: '冰冻',
    hint: '怪物冰冻 6 秒',
    color: '#38BDF8',
    duration: 6,
  },
  speed: {
    kind: 'speed',
    label: '加速',
    hint: '移动速度提升 70%，持续 7 秒',
    color: '#FBBF24',
    duration: 7,
  },
  phase: {
    kind: 'phase',
    label: '穿墙',
    hint: '可穿过墙体，持续 4 秒',
    color: '#A78BFA',
    duration: 4,
  },
};

/** World-space centre of a grid cell. */
export function cellToWorld(col: number, row: number, cols: number, rows: number): { x: number; z: number } {
  return {
    x: (col - (cols - 1) / 2) * CELL,
    z: (row - (rows - 1) / 2) * CELL,
  };
}
