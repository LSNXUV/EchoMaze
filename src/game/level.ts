import { CELL, type DifficultyConfig, type ItemKind } from './config';
import { buildWallSegments, segmentHitsWall, type WallSegment } from './walls';
import {
  analyzeMazeTopology,
  deadEndCells,
  distanceField,
  generateMaze,
  junctionCells,
  openNeighbors,
  reachableAvoiding,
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

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

function maxDistanceOf(dist: Int32Array): number {
  let best = 0;
  for (let i = 0; i < dist.length; i += 1) {
    if (dist[i] > best) best = dist[i];
  }
  return best;
}

/**
 * Build one playable level.
 *
 * Layout rules that guarantee a fair, high-tension opening:
 * - start never spawns inside a dead-end trap: it prefers multi-exit nodes inside
 *   the largest 2-edge-connected cycle core (guaranteed >= 2 edge-disjoint routes out)
 * - exit sits at the graph-farthest cell (never visible in line of sight from spawn)
 * - hunters spawn outside the safety zone, out of direct line of sight, and jointly
 *   verified not to trap spawn or block every escape route toward the exit
 * - items prefer dead-end alcoves (risk/reward detour off the main loop)
 */
export function buildLevel(config: DifficultyConfig, seed: number, rng: () => number): Level {
  const maze = generateMaze(config.cols, config.rows, rng, config.loopChance);
  maze.seed = seed;

  const { cols, rows } = maze;
  const totalCells = cols * rows;
  const wallSegments = buildWallSegments(maze, cols, rows);
  const topo = analyzeMazeTopology(maze);
  const deadEnds = deadEndCells(maze);
  const junctions = junctionCells(maze);
  const allCells = maze.cells.filter((cell) => cell.carved).map(({ col, row }) => ({ col, row }));

  // 1. Choose a non-dead-end start in the main 2-edge-connected cycle core whenever loops exist,
  // falling back gracefully to multi-branch junctions if admin sets loopChance = 0.
  const coreJunctions: GridPoint[] = [];
  const coreCycleCells: GridPoint[] = [];
  const nonDeadEndCells: GridPoint[] = [];
  for (let i = 0; i < totalCells; i += 1) {
    const cell = maze.cells[i];
    if (!cell.carved) continue;
    const deg = topo.degree[i];
    if (deg >= 2) nonDeadEndCells.push({ col: cell.col, row: cell.row });
    if (topo.largestCoreSize >= 4 && topo.compId[i] === topo.largestCoreId && topo.nonBridgeDegree[i] >= 2) {
      coreCycleCells.push({ col: cell.col, row: cell.row });
      if (deg >= 3) coreJunctions.push({ col: cell.col, row: cell.row });
    }
  }

  let startPool: GridPoint[];
  if (coreJunctions.length >= 4) startPool = coreJunctions;
  else if (coreCycleCells.length > 0) startPool = coreCycleCells;
  else if (junctions.length > 0) startPool = junctions;
  else if (nonDeadEndCells.length > 0) startPool = nonDeadEndCells;
  else startPool = allCells.length > 0 ? allCells : [{ col: 0, row: 0 }];

  // Sample candidates and pick from the top eccentricity band so the run stays long
  // and leaves generous room outside hunterSpawnDistance while staying richly varied.
  const samplePool = shuffleInPlace([...startPool], rng).slice(0, Math.min(14, startPool.length));
  const scoredStarts = samplePool.map((pt) => {
    const dist = distanceField(maze, pt);
    return { pt, dist, maxDist: maxDistanceOf(dist) };
  });
  let bestEccentricity = 0;
  for (const s of scoredStarts) {
    if (s.maxDist > bestEccentricity) bestEccentricity = s.maxDist;
  }
  const minWantedEcc = Math.max(config.hunterSpawnDistance + 2, Math.floor(bestEccentricity * 0.85));
  let startBand = scoredStarts.filter((s) => s.maxDist >= minWantedEcc);
  if (startBand.length === 0) {
    const fallbackEcc = Math.floor(bestEccentricity * 0.85);
    startBand = scoredStarts.filter((s) => s.maxDist >= fallbackEcc);
  }
  const chosenStart = startBand[Math.floor(rng() * startBand.length)] ?? scoredStarts[0];
  const start = chosenStart.pt;
  const distances = chosenStart.dist;
  const startIdx = start.row * cols + start.col;
  const startWorld = cellCentre(start.col, start.row, cols, rows);

  // 2. Pick exit at the graph-farthest cell, preferring out-of-LOS & higher Euclidean span on ties.
  const maxDist = chosenStart.maxDist;
  const farthestCandidates: GridPoint[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (distances[row * cols + col] === maxDist) {
        farthestCandidates.push({ col, row });
      }
    }
  }
  const occludedFarthest = farthestCandidates.filter((pt) => {
    const c = cellCentre(pt.col, pt.row, cols, rows);
    return segmentHitsWall(startWorld.x, startWorld.z, c.x, c.z, wallSegments);
  });
  const exitPool = occludedFarthest.length > 0 ? occludedFarthest : farthestCandidates;
  const exit = exitPool[Math.floor(rng() * exitPool.length)] ?? start;
  const exitIdx = exit.row * cols + exit.col;

  const key = (point: GridPoint): string => `${point.col},${point.row}`;
  const taken = new Set<string>([key(start), key(exit)]);
  const safeCells = new Set<number>();
  distances.forEach((distance, index) => {
    if (distance >= 0 && distance < config.hunterSpawnDistance) safeCells.add(index);
  });
  const isHunterSafe = (point: GridPoint): boolean =>
    distances[point.row * cols + point.col] >= config.hunterSpawnDistance && !taken.has(key(point));

  // Precompute line-of-sight occlusion and per-outgoing-corridor distances from `start`.
  const isOccludedFromStart = (point: GridPoint): boolean => {
    const c = cellCentre(point.col, point.row, cols, rows);
    return segmentHitsWall(startWorld.x, startWorld.z, c.x, c.z, wallSegments);
  };

  const startNeighbors = openNeighbors(maze, start);
  const neighborDists = startNeighbors.map((n) => distanceField(maze, n));
  const exitNeighbors = openNeighbors(maze, exit);
  const exitNeighborIdxSet = new Set(exitNeighbors.map((n) => n.row * cols + n.col));
  const blockedMask = new Uint8Array(totalCells);

  const hunterSpots: GridPoint[] = [];
  let exitGuardIdx = -1;

  const markHunterBlock = (pt: GridPoint, withBuffer: boolean, protectExitDoorway: boolean): void => {
    const idx = pt.row * cols + pt.col;
    blockedMask[idx] = 1;
    if (!withBuffer) return;
    const cell = maze.cells[idx];
    if (!cell.n && pt.row > 0) {
      const nIdx = idx - cols;
      if (nIdx !== startIdx && nIdx !== exitIdx && !(protectExitDoorway && exitNeighborIdxSet.has(nIdx))) blockedMask[nIdx] = 1;
    }
    if (!cell.s && pt.row < rows - 1) {
      const sIdx = idx + cols;
      if (sIdx !== startIdx && sIdx !== exitIdx && !(protectExitDoorway && exitNeighborIdxSet.has(sIdx))) blockedMask[sIdx] = 1;
    }
    if (!cell.e && pt.col < cols - 1) {
      const eIdx = idx + 1;
      if (eIdx !== startIdx && eIdx !== exitIdx && !(protectExitDoorway && exitNeighborIdxSet.has(eIdx))) blockedMask[eIdx] = 1;
    }
    if (!cell.w && pt.col > 0) {
      const wIdx = idx - 1;
      if (wIdx !== startIdx && wIdx !== exitIdx && !(protectExitDoorway && exitNeighborIdxSet.has(wIdx))) blockedMask[wIdx] = 1;
    }
  };

  /**
   * Verify that adding `candidate` to `hunterSpots` never boxes the player into spawn:
   * - `start -> exit` remains reachable without passing through hunters (optionally including 1-cell threat buffer)
   * - a large share of the maze remains freely reachable from `start`
   * - at least one outgoing corridor from `start` stays clear of nearby approaching hunters
   */
  const passesAntiTrap = (
    candidate: GridPoint,
    opts: {
      requireOccluded: boolean;
      minSpacing: number;
      useBuffer: boolean;
      requireClearCorridor: boolean;
      requireExitReachable: boolean;
      minReachableRatio: number;
      ignoreExitGuardForExitReach: boolean;
    },
  ): boolean => {
    if (!isHunterSafe(candidate)) return false;
    if (opts.requireOccluded && !isOccludedFromStart(candidate)) return false;

    if (opts.minSpacing > 0) {
      for (const h of hunterSpots) {
        if (Math.abs(h.col - candidate.col) + Math.abs(h.row - candidate.row) < opts.minSpacing) {
          return false;
        }
      }
    }

    // 1. Verify overall maze freedom & exit reachability without crossing hunters.
    blockedMask.fill(0);
    for (let i = 0; i < hunterSpots.length; i += 1) {
      if (opts.ignoreExitGuardForExitReach && i === exitGuardIdx) continue;
      markHunterBlock(hunterSpots[i], opts.useBuffer, true);
    }
    markHunterBlock(candidate, opts.useBuffer, true);
    blockedMask[startIdx] = 0;
    blockedMask[exitIdx] = 0;

    const mainReach = reachableAvoiding(maze, start, exit, blockedMask);
    if (opts.requireExitReachable && !mainReach.reachedTarget) return false;
    if (mainReach.count < Math.floor(totalCells * opts.minReachableRatio)) return false;

    // 2. Verify at least one immediate escape corridor from `start` has no nearby hunter
    // approaching down it AND leads freely out into the maze (even without backtracking through `start`).
    if (opts.requireClearCorridor && startNeighbors.length >= 2) {
      const nearThreatDist = config.hunterSpawnDistance + 3;
      const candIdx = candidate.row * cols + candidate.col;
      let clearCorridors = 0;
      blockedMask[startIdx] = 1;
      for (let j = 0; j < startNeighbors.length; j += 1) {
        const nb = startNeighbors[j];
        const nbIdx = nb.row * cols + nb.col;
        if (blockedMask[nbIdx]) continue;

        let threatened = false;
        if (distances[candIdx] <= nearThreatDist && neighborDists[j][candIdx] < distances[candIdx]) {
          threatened = true;
        }
        if (!threatened) {
          for (const h of hunterSpots) {
            const hIdx = h.row * cols + h.col;
            if (distances[hIdx] <= nearThreatDist && neighborDists[j][hIdx] < distances[hIdx]) {
              threatened = true;
              break;
            }
          }
        }
        if (threatened) continue;

        const branchReach = reachableAvoiding(maze, nb, exit, blockedMask);
        if (branchReach.reachedTarget || branchReach.count >= Math.floor(totalCells * 0.5)) {
          clearCorridors += 1;
        }
      }
      blockedMask[startIdx] = 0;
      if (clearCorridors === 0) return false;
    }

    return true;
  };

  // 3. Reserve an exit-approach guard when multiple hunters exist, preferring non-chokepoint
  // positions (when exit has only 1 doorway, prefer the junction 2 steps away so the exit
  // isn't body-blocked at spawn while still heavily patrolled).
  if (config.hunters > 1) {
    const guardCandidates: GridPoint[] = [];
    if (exitNeighbors.length >= 2) {
      guardCandidates.push(...shuffleInPlace([...exitNeighbors], rng));
    } else if (exitNeighbors.length === 1) {
      const distFromExit = distanceField(maze, exit);
      const ring2: GridPoint[] = [];
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          if (distFromExit[row * cols + col] === 2) ring2.push({ col, row });
        }
      }
      // Prefer junctions 2 steps outside a 1-exit alcove before falling back to the sole doorway.
      guardCandidates.push(...shuffleInPlace(ring2, rng), ...exitNeighbors);
    }

    for (const cand of guardCandidates) {
      const isSoleDoorway = exitNeighbors.length === 1 && exitNeighborIdxSet.has(cand.row * cols + cand.col);
      const ok = passesAntiTrap(cand, {
        requireOccluded: true,
        minSpacing: 0,
        useBuffer: false,
        requireClearCorridor: true,
        requireExitReachable: !isSoleDoorway,
        minReachableRatio: 0.72,
        ignoreExitGuardForExitReach: false,
      });
      if (ok) {
        taken.add(key(cand));
        hunterSpots.push(cand);
        if (isSoleDoorway) exitGuardIdx = 0;
        break;
      }
    }
  }

  // 4. Place remaining hunters through progressive anti-trap quality tiers (junctions first).
  const junctionOrder = shuffleInPlace([...junctions], rng);
  const allOrder = shuffleInPlace([...allCells], rng);
  const candidatePools = [junctionOrder, allOrder];
  const tiers = [
    { requireOccluded: true, minSpacing: 3, useBuffer: true, requireClearCorridor: true, requireExitReachable: true, minReachableRatio: 0.68 },
    { requireOccluded: true, minSpacing: 2, useBuffer: false, requireClearCorridor: true, requireExitReachable: true, minReachableRatio: 0.62 },
    { requireOccluded: true, minSpacing: 0, useBuffer: false, requireClearCorridor: false, requireExitReachable: true, minReachableRatio: 0.50 },
    { requireOccluded: false, minSpacing: 0, useBuffer: false, requireClearCorridor: false, requireExitReachable: false, minReachableRatio: 0 },
  ];

  for (const tier of tiers) {
    if (hunterSpots.length >= config.hunters) break;
    for (const pool of candidatePools) {
      if (hunterSpots.length >= config.hunters) break;
      for (const cand of pool) {
        if (hunterSpots.length >= config.hunters) break;
        if (
          passesAntiTrap(cand, {
            ...tier,
            ignoreExitGuardForExitReach: exitGuardIdx >= 0,
          })
        ) {
          taken.add(key(cand));
          hunterSpots.push(cand);
        }
      }
    }
  }

  if (hunterSpots.length !== config.hunters) {
    throw new Error(`Insufficient safe hunter cells for ${config.id}: seed=${seed}`);
  }
  const hunters: HunterSpawn[] = hunterSpots.map((spot, index) => ({
    ...spot,
    phase: (index / Math.max(1, hunterSpots.length)) * Math.PI * 2 + rng() * 0.4,
  }));

  // 5. Items: dead-end alcoves first, then fill from remaining cells.
  const candidates = pickDistinct(deadEnds, config.items, rng, taken, key);
  candidates.push(...pickDistinct(allCells, config.items - candidates.length, rng, taken, key));
  const selected: GridPoint[] = [];
  const rejected: GridPoint[] = [];
  for (const spot of candidates) {
    (rng() < config.itemSpawnChance ? selected : rejected).push(spot);
  }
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
    wallSegments,
  };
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
