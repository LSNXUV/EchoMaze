import { CELL, type DifficultyConfig, type ItemKind } from './config';
import { buildWallSegments, type WallSegment } from './walls';
import {
  deadEndCells,
  distanceField,
  farthestCell,
  generateMaze,
  getCell,
  junctionCells,
  type GridPoint,
  type Maze,
} from './maze';

export interface ItemSpawn {
  kind: ItemKind;
  col: number;
  row: number;
}

export interface HunterSpawn {
  col: number;
  row: number;
  /** Starting phase offset so multiple hunters do not move in lockstep. */
  phase: number;
}

export interface Level {
  maze: Maze;
  cols: number;
  rows: number;
  start: GridPoint;
  exit: GridPoint;
  items: ItemSpawn[];
  hunters: HunterSpawn[];
  /** Graph-distance spawn zone from which initial hunters are excluded. */
  safeCells: Set<number>;
  config: DifficultyConfig;
  seed: number;
  /**
   * Merged wall boxes. Both the renderer and collision read this, which is what
   * keeps "visible" and "solid" identical.
   */
  wallSegments: WallSegment[];
}

function pickDistinct<T>(pool: T[], count: number, rng: () => number, taken: Set<string>, key: (v: T) => string): T[] {
  const result: T[] = [];
  const available = pool.filter((candidate) => !taken.has(key(candidate)));
  while (result.length < count && available.length > 0) {
    const [candidate] = available.splice(Math.floor(rng() * available.length), 1);
    taken.add(key(candidate));
    result.push(candidate);
  }
  return result;
}

/**
 * Build one playable level.
 *
 * Layout rules that matter for the mechanic:
 * - start sits in a dead end so the player's first orientation is unambiguous
 * - exit is the graph-farthest cell, never visible from spawn
 * - items prefer dead ends (risk: you must give up a known route to fetch one)
 * - hunters prefer junctions outside the graph-distance spawn safety zone
 * - reserve a safe exit-approach guard before placing items, never relocate it
 */
export function buildLevel(config: DifficultyConfig, seed: number, rng: () => number): Level {
  const maze = generateMaze(config.cols, config.rows, rng, config.loopChance);
  maze.seed = seed;

  const deadEnds = deadEndCells(maze);
  const junctions = junctionCells(maze);

  const startPool = deadEnds.length > 0 ? deadEnds : [{ col: 0, row: 0 }];
  const start = startPool[Math.floor(rng() * startPool.length)];
  const exit = farthestCell(maze, start);

  const key = (point: GridPoint): string => `${point.col},${point.row}`;
  const taken = new Set<string>([key(start), key(exit)]);
  const distances = distanceField(maze, start);
  const safeCells = new Set<number>();
  distances.forEach((distance, index) => {
    if (distance >= 0 && distance < config.hunterSpawnDistance) safeCells.add(index);
  });
  const isHunterSafe = (point: GridPoint): boolean =>
    distances[point.row * maze.cols + point.col] >= config.hunterSpawnDistance && !taken.has(key(point));
  const allCells = maze.cells.filter((cell) => cell.carved).map(({ col, row }) => ({ col, row }));

  // Reserve the guard first: replacing a hunter afterwards could overlap another
  // hunter/item or silently break the spawn-distance constraint.
  const hunterSpots: GridPoint[] = [];
  if (config.hunters > 1) {
    const exitCell = getCell(maze, exit.col, exit.row)!;
    const approaches: GridPoint[] = [];
    if (!exitCell.n) approaches.push({ col: exit.col, row: exit.row - 1 });
    if (!exitCell.s) approaches.push({ col: exit.col, row: exit.row + 1 });
    if (!exitCell.e) approaches.push({ col: exit.col + 1, row: exit.row });
    if (!exitCell.w) approaches.push({ col: exit.col - 1, row: exit.row });
    hunterSpots.push(...pickDistinct(approaches.filter(isHunterSafe), 1, rng, taken, key));
  }
  hunterSpots.push(...pickDistinct(junctions.filter(isHunterSafe), config.hunters - hunterSpots.length, rng, taken, key));
  hunterSpots.push(...pickDistinct(allCells.filter(isHunterSafe), config.hunters - hunterSpots.length, rng, taken, key));
  if (hunterSpots.length !== config.hunters) {
    throw new Error(`Insufficient safe hunter cells for ${config.id}: seed=${seed}`);
  }
  const hunters: HunterSpawn[] = hunterSpots.map((spot, index) => ({
    ...spot,
    phase: (index / Math.max(1, hunterSpots.length)) * Math.PI * 2 + rng() * 0.4,
  }));

  // Dead-end slots first, then fill from other cells. A slot is a unique position
  // drawn without replacement; its survival draw is independent of all other slots.
  const candidates = pickDistinct(deadEnds, config.items, rng, taken, key);
  candidates.push(...pickDistinct(allCells, config.items - candidates.length, rng, taken, key));
  const selected: GridPoint[] = [];
  const rejected: GridPoint[] = [];
  for (const spot of candidates) {
    (rng() < config.itemSpawnChance ? selected : rejected).push(spot);
  }
  // The floor necessarily changes final count probabilities near zero. Keep the
  // Bernoulli draws untouched and select the extra slots uniformly from failures.
  selected.push(...pickDistinct(rejected, Math.max(0, config.itemMinimum - selected.length), rng, new Set(), key));
  const kinds: ItemKind[] = ['freeze', 'speed', 'phase'];
  const totalWeight = kinds.reduce((sum, kind) => sum + config.itemWeights[kind], 0);
  if (!(totalWeight > 0) || kinds.some((kind) => config.itemWeights[kind] < 0)) {
    throw new Error(`Invalid item weights for ${config.id}`);
  }
  const items: ItemSpawn[] = selected.map((spot) => {
    let draw = rng() * totalWeight;
    let kind: ItemKind = kinds[kinds.length - 1];
    for (const candidateKind of kinds) {
      draw -= config.itemWeights[candidateKind];
      if (draw < 0) { kind = candidateKind; break; }
    }
    return { ...spot, kind };
  });

  return {
    maze,
    cols: config.cols,
    rows: config.rows,
    start,
    exit,
    items,
    hunters,
    safeCells,
    config,
    seed,
    wallSegments: buildWallSegments(maze, config.cols, config.rows),
  };
}

export interface WorldRect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export function worldExtents(cols: number, rows: number): WorldRect {
  const halfW = (cols * CELL) / 2;
  const halfD = (rows * CELL) / 2;
  return { minX: -halfW, maxX: halfW, minZ: -halfD, maxZ: halfD };
}

/** Cells derived from a world position (clamped into the grid). */
export function worldToCell(x: number, z: number, cols: number, rows: number): GridPoint {
  const col = Math.floor((x + (cols * CELL) / 2) / CELL);
  const row = Math.floor((z + (rows * CELL) / 2) / CELL);
  return {
    col: Math.min(cols - 1, Math.max(0, col)),
    row: Math.min(rows - 1, Math.max(0, row)),
  };
}

export function cellCentre(col: number, row: number, cols: number, rows: number): { x: number; z: number } {
  return {
    x: (col - (cols - 1) / 2) * CELL,
    z: (row - (rows - 1) / 2) * CELL,
  };
}
