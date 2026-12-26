import { CELL, WALL_THICKNESS } from './config';
import { getCell, type Maze } from './maze';

/**
 * The single source of truth for walls.
 *
 * Both the renderer and the collision test read this list. That is the whole
 * point of the module: the previous build derived visual walls from cell flags
 * one way and collision from the same flags another way, so the two could
 * disagree — which is exactly how you get a wall you can see but walk through,
 * and a wall you cannot see but bump into.
 *
 * Two facts matter here:
 *
 * 1. **A boundary is a wall if *either* adjacent cell says so.** Maze carving
 *    is meant to be symmetric, but enforcing it here means a single flipped
 *    flag can never produce a one-sided phantom.
 * 2. **Collinear runs are merged.** Twelve adjacent 4-unit segments become one
 *    48-unit segment, so there are no internal seams to z-fight on and no
 *    interior faces to draw.
 *
 * Segments are axis-aligned boxes of thickness WALL_THICKNESS centred on the
 * cell boundary. Their physical runs extend half a wall thickness beyond both
 * grid endpoints: perpendicular runs overlap in a full square cap, rather than
 * meeting at a line and leaving an outside-corner notch. Rendering, collision
 * and sight tests all use these exact extended boxes.
 */

export interface WallSegment {
  /** 'x': runs along X at a fixed Z. 'z': runs along Z at a fixed X. */
  axis: 'x' | 'z';
  /** The coordinate the segment is centred on (its Z for 'x', its X for 'z'). */
  fixed: number;
  /** Start and end along the run direction, in world units. */
  start: number;
  end: number;
}

const HALF_CELL = CELL / 2;
const HALF_WALL = WALL_THICKNESS / 2;

interface WallSpatialIndex {
  count: number;
  cols: number;
  rows: number;
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  invCell: number;
  ax: Float64Array;
  bx: Float64Array;
  az: Float64Array;
  bz: Float64Array;
  cellOffsets: Int32Array;
  cellSegs: Int32Array;
  visited: Uint32Array;
  stamp: number;
}

const spatialIndexCache = new WeakMap<WallSegment[], WallSpatialIndex>();

function buildWallSpatialIndex(segments: WallSegment[], cols: number, rows: number): WallSpatialIndex {
  const count = segments.length;
  const ax = new Float64Array(count);
  const bx = new Float64Array(count);
  const az = new Float64Array(count);
  const bz = new Float64Array(count);

  const gridCols = Math.max(1, cols);
  const gridRows = Math.max(1, rows);
  const halfW = (gridCols * CELL) / 2;
  const halfD = (gridRows * CELL) / 2;
  const minX = -halfW - HALF_WALL;
  const minZ = -halfD - HALF_WALL;
  const maxX = halfW + HALF_WALL;
  const maxZ = halfD + HALF_WALL;
  const invCell = 1 / CELL;
  // Extra border cell accommodates the outer-perimeter wall end-cap overhang cleanly.
  const idxCols = gridCols + 1;
  const idxRows = gridRows + 1;
  const numCells = idxCols * idxRows;
  const counts = new Int32Array(numCells);

  for (let i = 0; i < count; i += 1) {
    const s = segments[i];
    const x0 = s.axis === 'x' ? s.start : s.fixed - HALF_WALL;
    const x1 = s.axis === 'x' ? s.end : s.fixed + HALF_WALL;
    const z0 = s.axis === 'x' ? s.fixed - HALF_WALL : s.start;
    const z1 = s.axis === 'x' ? s.fixed + HALF_WALL : s.end;
    ax[i] = x0;
    bx[i] = x1;
    az[i] = z0;
    bz[i] = z1;

    const c0 = Math.max(0, Math.min(idxCols - 1, Math.floor((x0 - minX) * invCell)));
    const c1 = Math.max(0, Math.min(idxCols - 1, Math.floor((x1 - minX) * invCell)));
    const r0 = Math.max(0, Math.min(idxRows - 1, Math.floor((z0 - minZ) * invCell)));
    const r1 = Math.max(0, Math.min(idxRows - 1, Math.floor((z1 - minZ) * invCell)));
    for (let r = r0; r <= r1; r += 1) {
      const rowOff = r * idxCols;
      for (let c = c0; c <= c1; c += 1) {
        counts[rowOff + c] += 1;
      }
    }
  }

  const cellOffsets = new Int32Array(numCells + 1);
  for (let i = 0; i < numCells; i += 1) {
    cellOffsets[i + 1] = cellOffsets[i] + counts[i];
  }
  const cellSegs = new Int32Array(cellOffsets[numCells]);
  const writePos = cellOffsets.slice(0, numCells);

  for (let i = 0; i < count; i += 1) {
    const c0 = Math.max(0, Math.min(idxCols - 1, Math.floor((ax[i] - minX) * invCell)));
    const c1 = Math.max(0, Math.min(idxCols - 1, Math.floor((bx[i] - minX) * invCell)));
    const r0 = Math.max(0, Math.min(idxRows - 1, Math.floor((az[i] - minZ) * invCell)));
    const r1 = Math.max(0, Math.min(idxRows - 1, Math.floor((bz[i] - minZ) * invCell)));
    for (let r = r0; r <= r1; r += 1) {
      const rowOff = r * idxCols;
      for (let c = c0; c <= c1; c += 1) {
        const cellIdx = rowOff + c;
        cellSegs[writePos[cellIdx]++] = i;
      }
    }
  }

  return {
    count,
    cols: idxCols,
    rows: idxRows,
    minX,
    minZ,
    maxX,
    maxZ,
    invCell,
    ax,
    bx,
    az,
    bz,
    cellOffsets,
    cellSegs,
    visited: new Uint32Array(count),
    stamp: 0,
  };
}

function nextStamp(index: WallSpatialIndex): number {
  let stamp = (index.stamp + 1) >>> 0;
  if (stamp === 0) {
    index.visited.fill(0);
    stamp = 1;
  }
  index.stamp = stamp;
  return stamp;
}

function getSpatialIndex(segments: WallSegment[]): WallSpatialIndex | null {
  const index = spatialIndexCache.get(segments);
  return index && index.count === segments.length ? index : null;
}

/** Inline Liang-Barsky slab intersection against a single axis-aligned box. */
function segmentHitsBox(
  x0: number,
  z0: number,
  dx: number,
  dz: number,
  ax: number,
  bx: number,
  az: number,
  bz: number,
): boolean {
  let enter = 0;
  let leave = 1;

  if (Math.abs(dx) < 1e-9) {
    if (x0 < ax || x0 > bx) return false;
  } else {
    const invDx = 1 / dx;
    let a = (ax - x0) * invDx;
    let b = (bx - x0) * invDx;
    if (a > b) {
      const tmp = a;
      a = b;
      b = tmp;
    }
    if (a > enter) enter = a;
    if (b < leave) leave = b;
    if (enter > leave) return false;
  }

  if (Math.abs(dz) < 1e-9) {
    if (z0 < az || z0 > bz) return false;
  } else {
    const invDz = 1 / dz;
    let a = (az - z0) * invDz;
    let b = (bz - z0) * invDz;
    if (a > b) {
      const tmp = a;
      a = b;
      b = tmp;
    }
    if (a > enter) enter = a;
    if (b < leave) leave = b;
    if (enter > leave) return false;
  }

  return true;
}

/** World-space centre of a cell. Kept local so walls.ts stays dependency-light. */
function centreX(col: number, cols: number): number {
  return (col - (cols - 1) / 2) * CELL;
}

function centreZ(row: number, rows: number): number {
  return (row - (rows - 1) / 2) * CELL;
}

/**
 * Collect every wall boundary in the maze, then merge collinear neighbours.
 *
 * Boundaries are keyed by their integer grid position so a shared edge is only
 * considered once. Both sides are consulted, so a half-carved boundary still
 * produces a solid wall.
 */
export function buildWallSegments(maze: Maze, cols: number, rows: number): WallSegment[] {
  // Boundaries running along X (i.e. north/south walls), keyed by "row boundary".
  const horiz = new Map<number, boolean[]>();
  // Boundaries running along Z (west/east walls), keyed by "column boundary".
  const vert = new Map<number, boolean[]>();

  const markH = (rowBoundary: number, col: number): void => {
    let line = horiz.get(rowBoundary);
    if (!line) {
      line = new Array<boolean>(cols).fill(false);
      horiz.set(rowBoundary, line);
    }
    line[col] = true;
  };

  const markV = (colBoundary: number, row: number): void => {
    let line = vert.get(colBoundary);
    if (!line) {
      line = new Array<boolean>(rows).fill(false);
      vert.set(colBoundary, line);
    }
    line[row] = true;
  };

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const cell = getCell(maze, col, row);
      if (!cell) continue;

      const north = getCell(maze, col, row - 1);
      const south = getCell(maze, col, row + 1);
      const east = getCell(maze, col + 1, row);
      const west = getCell(maze, col - 1, row);

      // North boundary sits between row-1 and row; treat it as wall if either
      // neighbour claims it, or if it is the outer edge of the maze.
      if (cell.n || !north || north.s) markH(row, col);
      if (cell.s || !south || south.n) markH(row + 1, col);
      if (cell.w || !west || west.e) markV(col, row);
      if (cell.e || !east || east.w) markV(col + 1, row);
    }
  }

  const segments: WallSegment[] = [];

  // Merge each horizontal line into maximal runs.
  horiz.forEach((line, rowBoundary) => {
    const z = (rowBoundary - rows / 2) * CELL;
    let run = -1;
    for (let col = 0; col <= cols; col += 1) {
      const solid = col < cols && line[col];
      if (solid && run < 0) run = col;
      if (!solid && run >= 0) {
        segments.push({
          axis: 'x',
          fixed: z,
          start: centreX(run, cols) - HALF_CELL,
          end: centreX(col - 1, cols) + HALF_CELL,
        });
        run = -1;
      }
    }
  });

  vert.forEach((line, colBoundary) => {
    const x = (colBoundary - cols / 2) * CELL;
    let run = -1;
    for (let row = 0; row <= rows; row += 1) {
      const solid = row < rows && line[row];
      if (solid && run < 0) run = row;
      if (!solid && run >= 0) {
        segments.push({
          axis: 'z',
          fixed: x,
          start: centreZ(run, rows) - HALF_CELL,
          end: centreZ(row - 1, rows) + HALF_CELL,
        });
        run = -1;
      }
    }
  });

  // Fill the square at every grid intersection (including L/T junctions).
  // Keep caps in the source segments, not in a render-only pillar or collision
  // padding, so the visible wall footprint and all physical tests agree.
  for (const segment of segments) {
    segment.start -= HALF_WALL;
    segment.end += HALF_WALL;
  }

  spatialIndexCache.set(segments, buildWallSpatialIndex(segments, cols, rows));
  return segments;
}

/**
 * Does a circle of radius `radius` at (x, z) overlap any wall?
 *
 * Closest-point test against each segment's box. Uses the grid spatial index
 * when available for O(1) candidate lookups with mathematically identical bounds.
 */
export function circleHitsWall(x: number, z: number, radius: number, segments: WallSegment[]): boolean {
  const r2 = radius * radius;
  const index = getSpatialIndex(segments);
  if (index) {
    if (x + radius < index.minX || x - radius > index.maxX || z + radius < index.minZ || z - radius > index.maxZ) {
      return false;
    }
    const { cols, rows, minX, minZ, invCell, ax, bx, az, bz, cellOffsets, cellSegs, visited } = index;
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((x - radius - minX) * invCell)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((x + radius - minX) * invCell)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((z - radius - minZ) * invCell)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((z + radius - minZ) * invCell)));
    const stamp = nextStamp(index);

    for (let r = r0; r <= r1; r += 1) {
      const rowOff = r * cols;
      for (let c = c0; c <= c1; c += 1) {
        const cellIdx = rowOff + c;
        const start = cellOffsets[cellIdx];
        const end = cellOffsets[cellIdx + 1];
        for (let k = start; k < end; k += 1) {
          const segIdx = cellSegs[k];
          if (visited[segIdx] === stamp) continue;
          visited[segIdx] = stamp;

          const xMin = ax[segIdx];
          const xMax = bx[segIdx];
          const zMin = az[segIdx];
          const zMax = bz[segIdx];
          const cx = x < xMin ? xMin : x > xMax ? xMax : x;
          const cz = z < zMin ? zMin : z > zMax ? zMax : z;
          const dx = x - cx;
          const dz = z - cz;
          if (dx * dx + dz * dz < r2) return true;
        }
      }
    }
    return false;
  }

  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i];
    const xMin = s.axis === 'x' ? s.start : s.fixed - HALF_WALL;
    const xMax = s.axis === 'x' ? s.end : s.fixed + HALF_WALL;
    const zMin = s.axis === 'x' ? s.fixed - HALF_WALL : s.start;
    const zMax = s.axis === 'x' ? s.fixed + HALF_WALL : s.end;

    const cx = x < xMin ? xMin : x > xMax ? xMax : x;
    const cz = z < zMin ? zMin : z > zMax ? zMax : z;
    const dx = x - cx;
    const dz = z - cz;
    if (dx * dx + dz * dz < r2) return true;
  }
  return false;
}

/**
 * Exact squared distance from (x, z) to the nearest wall box, capped at `maxDistSq`.
 * Used by static contact-AO baking to avoid O(W*H*N) scans across all wall segments.
 */
export function minWallDistanceSq(x: number, z: number, maxDistSq: number, segments: WallSegment[]): number {
  let minD2 = maxDistSq;
  const maxD = Math.sqrt(maxDistSq);
  const index = getSpatialIndex(segments);
  if (index) {
    if (x + maxD < index.minX || x - maxD > index.maxX || z + maxD < index.minZ || z - maxD > index.maxZ) {
      return minD2;
    }
    const { cols, rows, minX, minZ, invCell, ax, bx, az, bz, cellOffsets, cellSegs, visited } = index;
    const c0 = Math.max(0, Math.min(cols - 1, Math.floor((x - maxD - minX) * invCell)));
    const c1 = Math.max(0, Math.min(cols - 1, Math.floor((x + maxD - minX) * invCell)));
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor((z - maxD - minZ) * invCell)));
    const r1 = Math.max(0, Math.min(rows - 1, Math.floor((z + maxD - minZ) * invCell)));
    const stamp = nextStamp(index);

    for (let r = r0; r <= r1; r += 1) {
      const rowOff = r * cols;
      for (let c = c0; c <= c1; c += 1) {
        const cellIdx = rowOff + c;
        const start = cellOffsets[cellIdx];
        const end = cellOffsets[cellIdx + 1];
        for (let k = start; k < end; k += 1) {
          const segIdx = cellSegs[k];
          if (visited[segIdx] === stamp) continue;
          visited[segIdx] = stamp;

          const dz = z < az[segIdx] ? az[segIdx] - z : z > bz[segIdx] ? z - bz[segIdx] : 0;
          if (dz * dz >= minD2) continue;
          const dx = x < ax[segIdx] ? ax[segIdx] - x : x > bx[segIdx] ? x - bx[segIdx] : 0;
          const d2 = dx * dx + dz * dz;
          if (d2 < minD2) {
            minD2 = d2;
            if (minD2 === 0) return 0;
          }
        }
      }
    }
    return minD2;
  }

  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i];
    const xMin = s.axis === 'x' ? s.start : s.fixed - HALF_WALL;
    const xMax = s.axis === 'x' ? s.end : s.fixed + HALF_WALL;
    const zMin = s.axis === 'x' ? s.fixed - HALF_WALL : s.start;
    const zMax = s.axis === 'x' ? s.fixed + HALF_WALL : s.end;
    const dz = z < zMin ? zMin - z : z > zMax ? z - zMax : 0;
    if (dz * dz >= minD2) continue;
    const dx = x < xMin ? xMin - x : x > xMax ? x - xMax : 0;
    const d2 = dx * dx + dz * dz;
    if (d2 < minD2) {
      minD2 = d2;
      if (minD2 === 0) return 0;
    }
  }
  return minD2;
}

function testSegmentCell(
  index: WallSpatialIndex,
  c: number,
  r: number,
  stamp: number,
  x0: number,
  z0: number,
  dx: number,
  dz: number,
): boolean {
  if (c < 0 || c >= index.cols || r < 0 || r >= index.rows) return false;
  const cellIdx = r * index.cols + c;
  const start = index.cellOffsets[cellIdx];
  const end = index.cellOffsets[cellIdx + 1];
  const { cellSegs, visited, ax, bx, az, bz } = index;
  for (let k = start; k < end; k += 1) {
    const segIdx = cellSegs[k];
    if (visited[segIdx] === stamp) continue;
    visited[segIdx] = stamp;
    if (segmentHitsBox(x0, z0, dx, dz, ax[segIdx], bx[segIdx], az[segIdx], bz[segIdx])) {
      return true;
    }
  }
  return false;
}

/**
 * Exact segment/box intersection; prevents contact damage and visibility leaks through walls.
 * Uses Amanatides-Woo grid DDA over the wall spatial index for O(rayLength) queries.
 */
export function segmentHitsWall(
  x0: number, z0: number, x1: number, z1: number, segments: WallSegment[],
): boolean {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const index = getSpatialIndex(segments);
  if (index) {
    const { cols, rows, minX, minZ, maxX, maxZ, invCell } = index;

    // Clip segment [0, 1] to the spatial grid bounds first.
    let tEnter = 0;
    let tLeave = 1;
    if (Math.abs(dx) < 1e-9) {
      if (x0 < minX || x0 > maxX) return false;
    } else {
      const invDx = 1 / dx;
      let a = (minX - x0) * invDx;
      let b = (maxX - x0) * invDx;
      if (a > b) { const tmp = a; a = b; b = tmp; }
      if (a > tEnter) tEnter = a;
      if (b < tLeave) tLeave = b;
      if (tEnter > tLeave) return false;
    }
    if (Math.abs(dz) < 1e-9) {
      if (z0 < minZ || z0 > maxZ) return false;
    } else {
      const invDz = 1 / dz;
      let a = (minZ - z0) * invDz;
      let b = (maxZ - z0) * invDz;
      if (a > b) { const tmp = a; a = b; b = tmp; }
      if (a > tEnter) tEnter = a;
      if (b < tLeave) tLeave = b;
      if (tEnter > tLeave) return false;
    }

    const sx = x0 + dx * tEnter;
    const sz = z0 + dz * tEnter;
    const ex = x0 + dx * tLeave;
    const ez = z0 + dz * tLeave;

    const cStart = Math.max(0, Math.min(cols - 1, Math.floor((sx - minX) * invCell)));
    const rStart = Math.max(0, Math.min(rows - 1, Math.floor((sz - minZ) * invCell)));
    const cEnd = Math.max(0, Math.min(cols - 1, Math.floor((ex - minX) * invCell)));
    const rEnd = Math.max(0, Math.min(rows - 1, Math.floor((ez - minZ) * invCell)));

    const stamp = nextStamp(index);

    // Fast path for short rays (contact/pickup checks & same-corridor rays spanning <= 2x2 cells).
    const spanC = Math.abs(cEnd - cStart);
    const spanR = Math.abs(rEnd - rStart);
    if (spanC <= 1 && spanR <= 1) {
      const cMin = Math.min(cStart, cEnd);
      const cMax = Math.max(cStart, cEnd);
      const rMin = Math.min(rStart, rEnd);
      const rMax = Math.max(rStart, rEnd);
      for (let r = rMin; r <= rMax; r += 1) {
        for (let c = cMin; c <= cMax; c += 1) {
          if (testSegmentCell(index, c, r, stamp, x0, z0, dx, dz)) return true;
        }
      }
      return false;
    }

    // Amanatides-Woo grid DDA with conservative corner tie-breaking.
    let c = cStart;
    let r = rStart;
    const stepC = dx > 1e-9 ? 1 : dx < -1e-9 ? -1 : 0;
    const stepR = dz > 1e-9 ? 1 : dz < -1e-9 ? -1 : 0;
    const tDeltaX = stepC !== 0 ? Math.abs(CELL / dx) : Infinity;
    const tDeltaZ = stepR !== 0 ? Math.abs(CELL / dz) : Infinity;
    let tMaxX = stepC !== 0
      ? ((minX + (c + (stepC > 0 ? 1 : 0)) * CELL) - x0) / dx
      : Infinity;
    let tMaxZ = stepR !== 0
      ? ((minZ + (r + (stepR > 0 ? 1 : 0)) * CELL) - z0) / dz
      : Infinity;

    const maxSteps = cols + rows + 4;
    for (let step = 0; step < maxSteps; step += 1) {
      if (testSegmentCell(index, c, r, stamp, x0, z0, dx, dz)) return true;
      if (c === cEnd && r === rEnd) break;
      const diff = tMaxX - tMaxZ;
      if (Math.abs(diff) <= 1e-9) {
        // Ray passes through (or within 1e-9 of) a grid corner: inspect both adjacent cells.
        if (stepC !== 0 && testSegmentCell(index, c + stepC, r, stamp, x0, z0, dx, dz)) return true;
        if (stepR !== 0 && testSegmentCell(index, c, r + stepR, stamp, x0, z0, dx, dz)) return true;
        c += stepC;
        r += stepR;
        tMaxX += tDeltaX;
        tMaxZ += tDeltaZ;
      } else if (diff < 0) {
        c += stepC;
        tMaxX += tDeltaX;
      } else {
        r += stepR;
        tMaxZ += tDeltaZ;
      }
      if (c < 0 || c >= cols || r < 0 || r >= rows) break;
    }
    return false;
  }

  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i];
    const xMin = s.axis === 'x' ? s.start : s.fixed - HALF_WALL;
    const xMax = s.axis === 'x' ? s.end : s.fixed + HALF_WALL;
    const zMin = s.axis === 'x' ? s.fixed - HALF_WALL : s.start;
    const zMax = s.axis === 'x' ? s.fixed + HALF_WALL : s.end;
    if (segmentHitsBox(x0, z0, dx, dz, xMin, xMax, zMin, zMax)) return true;
  }
  return false;
}
