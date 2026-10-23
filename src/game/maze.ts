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

/** Breadth-first distances from `origin`, in cells. Unreachable cells keep -1. */
export function distanceField(maze: Maze, origin: GridPoint): Int32Array {
  const dist = new Int32Array(maze.cols * maze.rows).fill(-1);
  const originCell = getCell(maze, origin.col, origin.row);
  if (!originCell) return dist;

  dist[cellIndex(maze, origin.col, origin.row)] = 0;
  const queue: GridPoint[] = [origin];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    const base = dist[cellIndex(maze, current.col, current.row)];
    const cell = getCell(maze, current.col, current.row);
    if (!cell) continue;

    const steps: Array<[boolean, number, number]> = [
      [!cell.n, current.col, current.row - 1],
      [!cell.s, current.col, current.row + 1],
      [!cell.e, current.col + 1, current.row],
      [!cell.w, current.col - 1, current.row],
    ];

    for (const [open, nc, nr] of steps) {
      if (!open) continue;
      const next = getCell(maze, nc, nr);
      if (!next) continue;
      const idx = cellIndex(maze, nc, nr);
      if (dist[idx] !== -1) continue;
      dist[idx] = base + 1;
      queue.push({ col: nc, row: nr });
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
  const dist = distanceField(maze, from);
  const targetIdx = cellIndex(maze, to.col, to.row);
  if (dist[targetIdx] === -1) return [];

  const path: GridPoint[] = [to];
  let current = to;
  let guard = maze.cols * maze.rows + 4;

  while ((current.col !== from.col || current.row !== from.row) && guard > 0) {
    guard -= 1;
    const cell = getCell(maze, current.col, current.row);
    if (!cell) break;
    const here = dist[cellIndex(maze, current.col, current.row)];
    const candidates: Array<[boolean, number, number]> = [
      [!cell.n, current.col, current.row - 1],
      [!cell.s, current.col, current.row + 1],
      [!cell.e, current.col + 1, current.row],
      [!cell.w, current.col - 1, current.row],
    ];
    let advanced = false;
    for (const [open, nc, nr] of candidates) {
      if (!open) continue;
      const next = getCell(maze, nc, nr);
      if (!next) continue;
      if (dist[cellIndex(maze, nc, nr)] === here - 1) {
        current = { col: nc, row: nr };
        path.push(current);
        advanced = true;
        break;
      }
    }
    if (!advanced) break;
  }

  return path.reverse();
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
