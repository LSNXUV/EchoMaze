/**
 * Deterministic grid maze generation.
 *
 * Every random draw comes from an injected seeded RNG so that a given
 * (difficulty, seed) pair always rebuilds the identical maze — required by the
 * setState/seed test hooks and by "replay this exact level" leaderboard runs.
 */

export interface Cell {
  col: number;
  row: number;
  /** Walls in grid order. `true` = solid. */
  n: boolean;
  s: boolean;
  e: boolean;
  w: boolean;
  /** Set once the cell has been carved. */
  carved: boolean;
}

export interface Maze {
  cols: number;
  rows: number;
  cells: Cell[];
  seed: number;
}

export interface GridPoint {
  col: number;
  row: number;
}

export function cellIndex(maze: Maze, col: number, row: number): number {
  return row * maze.cols + col;
}

export function getCell(maze: Maze, col: number, row: number): Cell | undefined {
  if (col < 0 || row < 0 || col >= maze.cols || row >= maze.rows) return undefined;
  return maze.cells[cellIndex(maze, col, row)];
}

function createCells(cols: number, rows: number): Cell[] {
  const cells: Cell[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      cells.push({ col, row, n: true, s: true, e: true, w: true, carved: false });
    }
  }
  return cells;
}

function carveBetween(maze: Maze, from: GridPoint, to: GridPoint): void {
  const a = getCell(maze, from.col, from.row);
  const b = getCell(maze, to.col, to.row);
  if (!a || !b) return;
  const dc = to.col - from.col;
  const dr = to.row - from.row;
  if (dc === 1) {
    a.e = false;
    b.w = false;
  } else if (dc === -1) {
    a.w = false;
    b.e = false;
  } else if (dr === 1) {
    a.s = false;
    b.n = false;
  } else if (dr === -1) {
    a.n = false;
    b.s = false;
  }
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [0, 1],
  [1, 0],
  [-1, 0],
];

/** True if carving the wall between `a` and `b` would create an open 2x2 room (4 mutually open cells). */
function wouldCreate2x2Open(maze: Maze, col: number, row: number, dir: 'e' | 's'): boolean {
  if (dir === 'e') {
    // Upper 2x2: (col, row-1), (col+1, row-1), (col, row), (col+1, row)
    if (row > 0) {
      const nw = getCell(maze, col, row - 1);
      const ne = getCell(maze, col + 1, row - 1);
      if (nw && ne && !nw.e && !nw.s && !ne.s) return true;
    }
    // Lower 2x2: (col, row), (col+1, row), (col, row+1), (col+1, row+1)
    if (row < maze.rows - 1) {
      const sw = getCell(maze, col, row + 1);
      const a = getCell(maze, col, row);
      const b = getCell(maze, col + 1, row);
      if (sw && a && b && !a.s && !b.s && !sw.e) return true;
    }
    return false;
  }
  // dir === 's'
  // Left 2x2: (col-1, row), (col, row), (col-1, row+1), (col, row+1)
  if (col > 0) {
    const nw = getCell(maze, col - 1, row);
    const sw = getCell(maze, col - 1, row + 1);
    if (nw && sw && !nw.e && !nw.s && !sw.e) return true;
  }
  // Right 2x2: (col, row), (col+1, row), (col, row+1), (col+1, row+1)
  if (col < maze.cols - 1) {
    const a = getCell(maze, col, row);
    const ne = getCell(maze, col + 1, row);
    const sw = getCell(maze, col, row + 1);
    if (a && ne && sw && !a.e && !ne.s && !sw.e) return true;
  }
  return false;
}

function cellDegree(cell: Cell): number {
  return (cell.n ? 0 : 1) + (cell.s ? 0 : 1) + (cell.e ? 0 : 1) + (cell.w ? 0 : 1);
}

let localStampBuf = new Uint32Array(512);
let localStamp = 0;

function nextLocalStamp(size: number): number {
  if (localStampBuf.length < size) {
    localStampBuf = new Uint32Array(size);
    localStamp = 0;
  }
  localStamp = (localStamp + 1) >>> 0;
  if (localStamp === 0) {
    localStampBuf.fill(0);
    localStamp = 1;
  }
  return localStamp;
}

/** Tiny bounded BFS: returns true if `targetIdx` is reachable from `startIdx` within `maxSteps`. */
function isWithinSteps(maze: Maze, startIdx: number, targetIdx: number, maxSteps: number): boolean {
  if (startIdx === targetIdx) return true;
  const { cols, rows, cells } = maze;
  const total = cols * rows;
  ensureBfsBuffers(total);
  const stamp = nextLocalStamp(total);
  localStampBuf[startIdx] = stamp;
  bfsQueueBuf[0] = startIdx;
  bfsDistBuf[0] = 0;
  let head = 0;
  let tail = 1;

  while (head < tail) {
    const idx = bfsQueueBuf[head];
    const d = bfsDistBuf[head];
    head += 1;
    if (d >= maxSteps) continue;
    const nd = d + 1;
    const cell = cells[idx];

    if (!cell.n && cell.row > 0) {
      const nIdx = idx - cols;
      if (nIdx === targetIdx) return true;
      if (localStampBuf[nIdx] !== stamp) {
        localStampBuf[nIdx] = stamp;
        bfsQueueBuf[tail] = nIdx;
        bfsDistBuf[tail] = nd;
        tail += 1;
      }
    }
    if (!cell.s && cell.row < rows - 1) {
      const sIdx = idx + cols;
      if (sIdx === targetIdx) return true;
      if (localStampBuf[sIdx] !== stamp) {
        localStampBuf[sIdx] = stamp;
        bfsQueueBuf[tail] = sIdx;
        bfsDistBuf[tail] = nd;
        tail += 1;
      }
    }
    if (!cell.e && cell.col < cols - 1) {
      const eIdx = idx + 1;
      if (eIdx === targetIdx) return true;
      if (localStampBuf[eIdx] !== stamp) {
        localStampBuf[eIdx] = stamp;
        bfsQueueBuf[tail] = eIdx;
        bfsDistBuf[tail] = nd;
        tail += 1;
      }
    }
    if (!cell.w && cell.col > 0) {
      const wIdx = idx - 1;
      if (wIdx === targetIdx) return true;
      if (localStampBuf[wIdx] !== stamp) {
        localStampBuf[wIdx] = stamp;
        bfsQueueBuf[tail] = wIdx;
        bfsDistBuf[tail] = nd;
        tail += 1;
      }
    }
  }
  return false;
}

/** Measure how many unbranched corridor cells lie between a dead-end tip and its nearest junction. */
function deadEndCorridorLength(maze: Maze, tipIdx: number): { length: number; penultIdx: number } {
  const { cols, rows, cells } = maze;
  let cur = tipIdx;
  let prev = -1;
  let length = 0;
  let penultIdx = tipIdx;

  while (length < cols * rows) {
    const cell = cells[cur];
    const deg = cellDegree(cell);
    if (length > 0 && deg !== 2) break;
    length += 1;
    let next = -1;
    if (!cell.n && cell.row > 0 && cur - cols !== prev) next = cur - cols;
    else if (!cell.s && cell.row < rows - 1 && cur + cols !== prev) next = cur + cols;
    else if (!cell.e && cell.col < cols - 1 && cur + 1 !== prev) next = cur + 1;
    else if (!cell.w && cell.col > 0 && cur - 1 !== prev) next = cur - 1;
    if (next === -1) break;
    if (length === 1) penultIdx = next;
    prev = cur;
    cur = next;
  }

  return { length, penultIdx };
}

interface InteriorWall {
  col: number;
  row: number;
  dir: 'e' | 's';
  aIdx: number;
  bIdx: number;
}

function isWallSolid(maze: Maze, wall: InteriorWall): boolean {
  const cell = maze.cells[wall.aIdx];
  return wall.dir === 'e' ? cell.e : cell.s;
}

function carveWall(maze: Maze, wall: InteriorWall): void {
  if (wall.dir === 'e') {
    carveBetween(maze, { col: wall.col, row: wall.row }, { col: wall.col + 1, row: wall.row });
  } else {
    carveBetween(maze, { col: wall.col, row: wall.row }, { col: wall.col, row: wall.row + 1 });
  }
}

/**
 * Recursive-backtracker carve, then selectively knock out extra interior walls
 * to create meaningful tactical loops while avoiding empty 2x2 rooms and
 * excessively deep single-exit dead-end traps.
 */
export function generateMaze(cols: number, rows: number, rng: () => number, loopChance: number): Maze {
  const maze: Maze = { cols, rows, cells: createCells(cols, rows), seed: 0 };

  const stack: GridPoint[] = [];
  const start: GridPoint = { col: Math.floor(rng() * cols), row: Math.floor(rng() * rows) };
  const startCell = getCell(maze, start.col, start.row);
  if (startCell) startCell.carved = true;
  stack.push(start);

  while (stack.length > 0) {
    const current = stack[stack.length - 1];
    const options: GridPoint[] = [];
    for (const [dc, dr] of NEIGHBOURS) {
      const nc = current.col + dc;
      const nr = current.row + dr;
      const neighbour = getCell(maze, nc, nr);
      if (neighbour && !neighbour.carved) options.push({ col: nc, row: nr });
    }

    if (options.length === 0) {
      stack.pop();
      continue;
    }

    const pick = options[Math.floor(rng() * options.length)];
    carveBetween(maze, current, pick);
    const picked = getCell(maze, pick.col, pick.row);
    if (picked) picked.carved = true;
    stack.push(pick);
  }

  // Collect all remaining solid interior walls and draw an exact loop-count budget.
  const solidWalls: InteriorWall[] = [];
  let targetLoops = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const idx = row * cols + col;
      const cell = maze.cells[idx];
      if (col < cols - 1 && cell.e) {
        solidWalls.push({ col, row, dir: 'e', aIdx: idx, bIdx: idx + 1 });
        if (rng() < loopChance) targetLoops += 1;
      }
      if (row < rows - 1 && cell.s) {
        solidWalls.push({ col, row, dir: 's', aIdx: idx, bIdx: idx + cols });
        if (rng() < loopChance) targetLoops += 1;
      }
    }
  }

  if (targetLoops <= 0 || solidWalls.length === 0) {
    return maze;
  }

  // Deterministic Fisher-Yates shuffle of candidate walls.
  for (let i = solidWalls.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = solidWalls[i];
    solidWalls[i] = solidWalls[j];
    solidWalls[j] = tmp;
  }

  let carved = 0;

  // Pass 1: Relieve deep single-exit dead-end pockets (corridor length >= 3) into real loops,
  // while leaving crisp 1-2 cell alcoves intact for risk/reward item placements.
  const deepTrapBudget = Math.ceil(targetLoops * 0.45);
  const deepTips: Array<{ idx: number; penultIdx: number; length: number; tie: number }> = [];
  for (let idx = 0; idx < maze.cells.length; idx += 1) {
    if (cellDegree(maze.cells[idx]) !== 1) continue;
    const info = deadEndCorridorLength(maze, idx);
    if (info.length >= 3) {
      deepTips.push({ idx, penultIdx: info.penultIdx, length: info.length, tie: rng() });
    }
  }
  deepTips.sort((a, b) => (b.length - a.length) || (a.tie - b.tie));

  const tryOpenAdjacentWall = (cellIdx: number, minLoopSteps: number): boolean => {
    const cell = maze.cells[cellIdx];
    const dirs: Array<{ col: number; row: number; dir: 'e' | 's'; otherIdx: number }> = [];
    if (cell.e && cell.col < cols - 1) dirs.push({ col: cell.col, row: cell.row, dir: 'e', otherIdx: cellIdx + 1 });
    if (cell.w && cell.col > 0) dirs.push({ col: cell.col - 1, row: cell.row, dir: 'e', otherIdx: cellIdx - 1 });
    if (cell.s && cell.row < rows - 1) dirs.push({ col: cell.col, row: cell.row, dir: 's', otherIdx: cellIdx + cols });
    if (cell.n && cell.row > 0) dirs.push({ col: cell.col, row: cell.row - 1, dir: 's', otherIdx: cellIdx - cols });
    // Shuffle candidate directions for this tip.
    for (let i = dirs.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = dirs[i];
      dirs[i] = dirs[j];
      dirs[j] = tmp;
    }
    for (const cand of dirs) {
      if (wouldCreate2x2Open(maze, cand.col, cand.row, cand.dir)) continue;
      if (minLoopSteps > 0 && isWithinSteps(maze, cellIdx, cand.otherIdx, minLoopSteps)) continue;
      carveWall(maze, { col: cand.col, row: cand.row, dir: cand.dir, aIdx: cellIdx, bIdx: cand.otherIdx });
      return true;
    }
    return false;
  };

  for (const tip of deepTips) {
    if (carved >= deepTrapBudget || carved >= targetLoops) break;
    if (cellDegree(maze.cells[tip.idx]) !== 1) continue;
    if (tryOpenAdjacentWall(tip.idx, 4) || tryOpenAdjacentWall(tip.penultIdx, 4)) {
      carved += 1;
    }
  }

  // Pass 2: Prioritize long tactical bypass loops (endpoints >= 6 steps apart, no 2x2 voids).
  for (let i = 0; i < solidWalls.length && carved < targetLoops; i += 1) {
    const w = solidWalls[i];
    if (!isWallSolid(maze, w)) continue;
    if (wouldCreate2x2Open(maze, w.col, w.row, w.dir)) continue;
    if (isWithinSteps(maze, w.aIdx, w.bIdx, 5)) continue;
    carveWall(maze, w);
    carved += 1;
  }

  // Pass 3: Medium tactical loops (endpoints >= 4 steps apart, no 2x2 voids).
  for (let i = 0; i < solidWalls.length && carved < targetLoops; i += 1) {
    const w = solidWalls[i];
    if (!isWallSolid(maze, w)) continue;
    if (wouldCreate2x2Open(maze, w.col, w.row, w.dir)) continue;
    if (isWithinSteps(maze, w.aIdx, w.bIdx, 3)) continue;
    carveWall(maze, w);
    carved += 1;
  }

  // Pass 4: Fallback for high admin loopChance — avoid 2x2 voids first; only break 2x2
  // walls when admin explicitly configures an ultra-open maze (loopChance > 0.35).
  for (let i = 0; i < solidWalls.length && carved < targetLoops; i += 1) {
    const w = solidWalls[i];
    if (!isWallSolid(maze, w)) continue;
    if (wouldCreate2x2Open(maze, w.col, w.row, w.dir)) continue;
    carveWall(maze, w);
    carved += 1;
  }
  if (loopChance > 0.35) {
    for (let i = 0; i < solidWalls.length && carved < targetLoops; i += 1) {
      const w = solidWalls[i];
      if (!isWallSolid(maze, w)) continue;
      carveWall(maze, w);
      carved += 1;
    }
  }

  return maze;
}

let bfsQueueBuf = new Int32Array(512);
let bfsDistBuf = new Int32Array(512);

function ensureBfsBuffers(size: number): void {
  if (bfsQueueBuf.length < size) {
    bfsQueueBuf = new Int32Array(size);
    bfsDistBuf = new Int32Array(size);
  }
}

/** Breadth-first distances from `origin`, in cells. Unreachable cells keep -1. */
export function distanceField(maze: Maze, origin: GridPoint): Int32Array {
  const { cols, rows, cells } = maze;
  const total = cols * rows;
  const dist = new Int32Array(total).fill(-1);
  if (origin.col < 0 || origin.row < 0 || origin.col >= cols || origin.row >= rows) return dist;

  ensureBfsBuffers(total);
  const startIdx = origin.row * cols + origin.col;
  dist[startIdx] = 0;
  let head = 0;
  let tail = 0;
  bfsQueueBuf[tail++] = startIdx;

  while (head < tail) {
    const idx = bfsQueueBuf[head++];
    const nextDist = dist[idx] + 1;
    const cell = cells[idx];
    const col = cell.col;
    const row = cell.row;

    if (!cell.n && row > 0) {
      const nIdx = idx - cols;
      if (dist[nIdx] === -1) { dist[nIdx] = nextDist; bfsQueueBuf[tail++] = nIdx; }
    }
    if (!cell.s && row < rows - 1) {
      const sIdx = idx + cols;
      if (dist[sIdx] === -1) { dist[sIdx] = nextDist; bfsQueueBuf[tail++] = sIdx; }
    }
    if (!cell.e && col < cols - 1) {
      const eIdx = idx + 1;
      if (dist[eIdx] === -1) { dist[eIdx] = nextDist; bfsQueueBuf[tail++] = eIdx; }
    }
    if (!cell.w && col > 0) {
      const wIdx = idx - 1;
      if (dist[wIdx] === -1) { dist[wIdx] = nextDist; bfsQueueBuf[tail++] = wIdx; }
    }
  }

  return dist;
}

/** Cell with the highest BFS distance from `origin` (the natural exit). */
export function farthestCell(maze: Maze, origin: GridPoint): GridPoint {
  const dist = distanceField(maze, origin);
  let best = origin;
  let bestDist = -1;
  for (let row = 0; row < maze.rows; row += 1) {
    for (let col = 0; col < maze.cols; col += 1) {
      const d = dist[cellIndex(maze, col, row)];
      if (d > bestDist) {
        bestDist = d;
        best = { col, row };
      }
    }
  }
  return best;
}

/** Shortest path between two cells, inclusive of both ends. Empty if unreachable. */
export function shortestPath(maze: Maze, from: GridPoint, to: GridPoint): GridPoint[] {
  const { cols, rows, cells } = maze;
  if (from.col < 0 || from.row < 0 || from.col >= cols || from.row >= rows) return [];
  if (to.col < 0 || to.row < 0 || to.col >= cols || to.row >= rows) return [];

  const startIdx = from.row * cols + from.col;
  const targetIdx = to.row * cols + to.col;
  if (startIdx === targetIdx) return [{ col: from.col, row: from.row }];

  const total = cols * rows;
  ensureBfsBuffers(total);
  const dist = bfsDistBuf;
  dist.fill(-1, 0, total);
  dist[startIdx] = 0;

  let head = 0;
  let tail = 0;
  bfsQueueBuf[tail++] = startIdx;

  // Early-exit BFS stops as soon as `targetIdx` is reached (zero per-cell allocations).
  while (head < tail) {
    const idx = bfsQueueBuf[head++];
    if (idx === targetIdx) break;
    const nextDist = dist[idx] + 1;
    const cell = cells[idx];
    const col = cell.col;
    const row = cell.row;

    if (!cell.n && row > 0) {
      const nIdx = idx - cols;
      if (dist[nIdx] === -1) { dist[nIdx] = nextDist; bfsQueueBuf[tail++] = nIdx; }
    }
    if (!cell.s && row < rows - 1) {
      const sIdx = idx + cols;
      if (dist[sIdx] === -1) { dist[sIdx] = nextDist; bfsQueueBuf[tail++] = sIdx; }
    }
    if (!cell.e && col < cols - 1) {
      const eIdx = idx + 1;
      if (dist[eIdx] === -1) { dist[eIdx] = nextDist; bfsQueueBuf[tail++] = eIdx; }
    }
    if (!cell.w && col > 0) {
      const wIdx = idx - 1;
      if (dist[wIdx] === -1) { dist[wIdx] = nextDist; bfsQueueBuf[tail++] = wIdx; }
    }
  }

  if (dist[targetIdx] === -1) return [];

  const pathLen = dist[targetIdx] + 1;
  const path = new Array<GridPoint>(pathLen);
  let curIdx = targetIdx;
  for (let step = pathLen - 1; step >= 0; step -= 1) {
    const cell = cells[curIdx];
    path[step] = { col: cell.col, row: cell.row };
    if (curIdx === startIdx) break;
    const want = dist[curIdx] - 1;
    if (!cell.n && cell.row > 0 && dist[curIdx - cols] === want) curIdx -= cols;
    else if (!cell.s && cell.row < rows - 1 && dist[curIdx + cols] === want) curIdx += cols;
    else if (!cell.e && cell.col < cols - 1 && dist[curIdx + 1] === want) curIdx += 1;
    else if (!cell.w && cell.col > 0 && dist[curIdx - 1] === want) curIdx -= 1;
    else break;
  }

  return path;
}

/** Cells with exactly one open side — the natural hiding spots for items. */
export function deadEndCells(maze: Maze): GridPoint[] {
  const result: GridPoint[] = [];
  for (const cell of maze.cells) {
    const open =
      (cell.n ? 0 : 1) + (cell.s ? 0 : 1) + (cell.e ? 0 : 1) + (cell.w ? 0 : 1);
    if (open === 1) result.push({ col: cell.col, row: cell.row });
  }
  return result;
}

/** Junction cells with three or more open sides — good hunter posts. */
export function junctionCells(maze: Maze): GridPoint[] {
  const result: GridPoint[] = [];
  for (const cell of maze.cells) {
    const open =
      (cell.n ? 0 : 1) + (cell.s ? 0 : 1) + (cell.e ? 0 : 1) + (cell.w ? 0 : 1);
    if (open >= 3) result.push({ col: cell.col, row: cell.row });
  }
  return result;
}

/** True when a straight walk between two adjacent cells is blocked by a wall. */
export function isBlocked(maze: Maze, from: GridPoint, to: GridPoint): boolean {
  const cell = getCell(maze, from.col, from.row);
  if (!cell) return true;
  const dc = to.col - from.col;
  const dr = to.row - from.row;
  if (dc === 1) return cell.e;
  if (dc === -1) return cell.w;
  if (dr === 1) return cell.s;
  if (dr === -1) return cell.n;
  return true;
}

/** Immediate open neighbor cells of `point`. */
export function openNeighbors(maze: Maze, point: GridPoint): GridPoint[] {
  const cell = getCell(maze, point.col, point.row);
  if (!cell) return [];
  const result: GridPoint[] = [];
  if (!cell.n && point.row > 0) result.push({ col: point.col, row: point.row - 1 });
  if (!cell.s && point.row < maze.rows - 1) result.push({ col: point.col, row: point.row + 1 });
  if (!cell.e && point.col < maze.cols - 1) result.push({ col: point.col + 1, row: point.row });
  if (!cell.w && point.col > 0) result.push({ col: point.col - 1, row: point.row });
  return result;
}

/** Number of straight open corridor steps visible from `start` looking along `dir`. */
export function corridorSightLength(maze: Maze, start: GridPoint, dir: 'n' | 's' | 'e' | 'w'): number {
  let col = start.col;
  let row = start.row;
  let steps = 0;
  const dc = dir === 'e' ? 1 : dir === 'w' ? -1 : 0;
  const dr = dir === 's' ? 1 : dir === 'n' ? -1 : 0;
  while (true) {
    const cell = getCell(maze, col, row);
    if (!cell || cell[dir]) break;
    col += dc;
    row += dr;
    if (col < 0 || row < 0 || col >= maze.cols || row >= maze.rows) break;
    steps += 1;
  }
  return steps;
}

export interface MazeTopology {
  /** Number of open exits per cell (0..4). */
  degree: Uint8Array;
  /** Number of open non-bridge exits per cell (edges that lie on a true cycle). */
  nonBridgeDegree: Uint8Array;
  /** 2-edge-connected component id per cell. */
  compId: Int32Array;
  /** Cell count of each 2-edge-connected component. */
  compSize: Int32Array;
  /** Component id of the largest 2-edge-connected core. */
  largestCoreId: number;
  /** Cell count of the largest 2-edge-connected core. */
  largestCoreSize: number;
}

const BIT_N = 1;
const BIT_S = 2;
const BIT_E = 4;
const BIT_W = 8;

/**
 * Iterative O(V + E) Tarjan bridge analysis & 2-edge-connected component decomposition.
 * Cells inside the largest core with `nonBridgeDegree >= 2` mathematically guarantee
 * at least 2 edge-disjoint escape routes into the main maze (never a dead-end trap).
 */
export function analyzeMazeTopology(maze: Maze): MazeTopology {
  const { cols, rows, cells } = maze;
  const total = cols * rows;
  const tin = new Int32Array(total);
  const low = new Int32Array(total);
  const bridgeMask = new Uint8Array(total);
  const stackNode = new Int32Array(total);
  const stackParent = new Int32Array(total);
  const stackDir = new Int8Array(total);

  let timer = 0;

  for (let root = 0; root < total; root += 1) {
    if (tin[root] !== 0) continue;
    let sp = 0;
    stackNode[0] = root;
    stackParent[0] = -1;
    stackDir[0] = 0;
    tin[root] = low[root] = ++timer;

    while (sp >= 0) {
      const u = stackNode[sp];
      const parent = stackParent[sp];
      const dir = stackDir[sp];
      if (dir >= 4) {
        sp -= 1;
        if (parent !== -1) {
          if (low[u] < low[parent]) low[parent] = low[u];
          if (low[u] > tin[parent]) {
            const diff = u - parent;
            if (diff === -cols) {
              bridgeMask[parent] |= BIT_N;
              bridgeMask[u] |= BIT_S;
            } else if (diff === cols) {
              bridgeMask[parent] |= BIT_S;
              bridgeMask[u] |= BIT_N;
            } else if (diff === 1) {
              bridgeMask[parent] |= BIT_E;
              bridgeMask[u] |= BIT_W;
            } else if (diff === -1) {
              bridgeMask[parent] |= BIT_W;
              bridgeMask[u] |= BIT_E;
            }
          }
        }
        continue;
      }

      stackDir[sp] = dir + 1;
      const cell = cells[u];
      let v = -1;
      if (dir === 0 && !cell.n && cell.row > 0) v = u - cols;
      else if (dir === 1 && !cell.s && cell.row < rows - 1) v = u + cols;
      else if (dir === 2 && !cell.e && cell.col < cols - 1) v = u + 1;
      else if (dir === 3 && !cell.w && cell.col > 0) v = u - 1;

      if (v === -1 || v === parent) continue;
      if (tin[v] === 0) {
        tin[v] = low[v] = ++timer;
        sp += 1;
        stackNode[sp] = v;
        stackParent[sp] = u;
        stackDir[sp] = 0;
      } else if (tin[v] < low[u]) {
        low[u] = tin[v];
      }
    }
  }

  const degree = new Uint8Array(total);
  const nonBridgeDegree = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const cell = cells[i];
    const b = bridgeMask[i];
    let deg = 0;
    let nonBridge = 0;
    if (!cell.n && cell.row > 0) { deg += 1; if ((b & BIT_N) === 0) nonBridge += 1; }
    if (!cell.s && cell.row < rows - 1) { deg += 1; if ((b & BIT_S) === 0) nonBridge += 1; }
    if (!cell.e && cell.col < cols - 1) { deg += 1; if ((b & BIT_E) === 0) nonBridge += 1; }
    if (!cell.w && cell.col > 0) { deg += 1; if ((b & BIT_W) === 0) nonBridge += 1; }
    degree[i] = deg;
    nonBridgeDegree[i] = nonBridge;
  }

  const compId = new Int32Array(total).fill(-1);
  const compSizes: number[] = [];
  ensureBfsBuffers(total);
  let largestCoreId = 0;
  let largestCoreSize = 0;

  for (let i = 0; i < total; i += 1) {
    if (compId[i] !== -1) continue;
    const id = compSizes.length;
    compId[i] = id;
    let head = 0;
    let tail = 0;
    bfsQueueBuf[tail++] = i;
    while (head < tail) {
      const u = bfsQueueBuf[head++];
      const cell = cells[u];
      const b = bridgeMask[u];
      if (!cell.n && cell.row > 0 && (b & BIT_N) === 0 && compId[u - cols] === -1) {
        compId[u - cols] = id;
        bfsQueueBuf[tail++] = u - cols;
      }
      if (!cell.s && cell.row < rows - 1 && (b & BIT_S) === 0 && compId[u + cols] === -1) {
        compId[u + cols] = id;
        bfsQueueBuf[tail++] = u + cols;
      }
      if (!cell.e && cell.col < cols - 1 && (b & BIT_E) === 0 && compId[u + 1] === -1) {
        compId[u + 1] = id;
        bfsQueueBuf[tail++] = u + 1;
      }
      if (!cell.w && cell.col > 0 && (b & BIT_W) === 0 && compId[u - 1] === -1) {
        compId[u - 1] = id;
        bfsQueueBuf[tail++] = u - 1;
      }
    }
    compSizes.push(tail);
    if (tail > largestCoreSize) {
      largestCoreSize = tail;
      largestCoreId = id;
    }
  }

  return {
    degree,
    nonBridgeDegree,
    compId,
    compSize: Int32Array.from(compSizes),
    largestCoreId,
    largestCoreSize,
  };
}

/**
 * Fast allocation-free BFS checking reachability from `origin` while treating any cell
 * with `blocked[idx] !== 0` as impassable. Optionally reports whether `target` was reached.
 */
export function reachableAvoiding(
  maze: Maze,
  origin: GridPoint,
  target: GridPoint | null,
  blocked: Uint8Array,
): { count: number; reachedTarget: boolean } {
  const { cols, rows, cells } = maze;
  const total = cols * rows;
  const startIdx = origin.row * cols + origin.col;
  const targetIdx = target ? target.row * cols + target.col : -1;
  if (startIdx < 0 || startIdx >= total || blocked[startIdx]) {
    return { count: 0, reachedTarget: false };
  }

  ensureBfsBuffers(total);
  const stamp = nextLocalStamp(total);
  localStampBuf[startIdx] = stamp;
  let head = 0;
  let tail = 0;
  bfsQueueBuf[tail++] = startIdx;
  let reachedTarget = startIdx === targetIdx;

  while (head < tail) {
    const u = bfsQueueBuf[head++];
    const cell = cells[u];
    if (!cell.n && cell.row > 0) {
      const v = u - cols;
      if (!blocked[v] && localStampBuf[v] !== stamp) {
        localStampBuf[v] = stamp;
        if (v === targetIdx) reachedTarget = true;
        bfsQueueBuf[tail++] = v;
      }
    }
    if (!cell.s && cell.row < rows - 1) {
      const v = u + cols;
      if (!blocked[v] && localStampBuf[v] !== stamp) {
        localStampBuf[v] = stamp;
        if (v === targetIdx) reachedTarget = true;
        bfsQueueBuf[tail++] = v;
      }
    }
    if (!cell.e && cell.col < cols - 1) {
      const v = u + 1;
      if (!blocked[v] && localStampBuf[v] !== stamp) {
        localStampBuf[v] = stamp;
        if (v === targetIdx) reachedTarget = true;
        bfsQueueBuf[tail++] = v;
      }
    }
    if (!cell.w && cell.col > 0) {
      const v = u - 1;
      if (!blocked[v] && localStampBuf[v] !== stamp) {
        localStampBuf[v] = stamp;
        if (v === targetIdx) reachedTarget = true;
        bfsQueueBuf[tail++] = v;
      }
    }
  }

  return { count: tail, reachedTarget };
}
