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

/**
 * Recursive-backtracker carve, then knock out extra interior walls to create
 * loops. Loops matter for this game: a perfect maze is a single path, which
 * removes the "which way did I come from" tension the echo mechanic depends on.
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

  // Extra openings turn corridors into real junctions.
  for (const cell of maze.cells) {
    if (cell.col < cols - 1 && cell.e) {
      if (rng() < loopChance) {
        carveBetween(maze, { col: cell.col, row: cell.row }, { col: cell.col + 1, row: cell.row });
      }
    }
    if (cell.row < rows - 1 && cell.s) {
      if (rng() < loopChance) {
        carveBetween(maze, { col: cell.col, row: cell.row }, { col: cell.col, row: cell.row + 1 });
      }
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
