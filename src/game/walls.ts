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
  return segments;
}

/**
 * Does a circle of radius `radius` at (x, z) overlap any wall?
 *
 * Closest-point test against each segment's box. The segment end caps are
 * therefore rounded, which is what stops the player edging in at a wall's
 * endpoint — the old per-cell band test had square ends and a visible gap
 * exactly there.
 */
export function circleHitsWall(x: number, z: number, radius: number, segments: WallSegment[]): boolean {
  const halfT = WALL_THICKNESS / 2;
  const r2 = radius * radius;

  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i];
    // Box corners in world space.
    const ax = s.axis === 'x' ? s.start : s.fixed - halfT;
    const bx = s.axis === 'x' ? s.end : s.fixed + halfT;
    const az = s.axis === 'x' ? s.fixed - halfT : s.start;
    const bz = s.axis === 'x' ? s.fixed + halfT : s.end;

    const cx = x < ax ? ax : x > bx ? bx : x;
    const cz = z < az ? az : z > bz ? bz : z;
    const dx = x - cx;
    const dz = z - cz;
    if (dx * dx + dz * dz < r2) return true;
  }
  return false;
}

/** Exact segment/box intersection; prevents contact damage through a wall. */
export function segmentHitsWall(
  x0: number, z0: number, x1: number, z1: number, segments: WallSegment[],
): boolean {
  const halfT = WALL_THICKNESS / 2;
  const dx = x1 - x0, dz = z1 - z0;
  for (const s of segments) {
    const ax = s.axis === 'x' ? s.start : s.fixed - halfT;
    const bx = s.axis === 'x' ? s.end : s.fixed + halfT;
    const az = s.axis === 'x' ? s.fixed - halfT : s.start;
    const bz = s.axis === 'x' ? s.fixed + halfT : s.end;
    let enter = 0, leave = 1;
    const clip = (origin: number, delta: number, min: number, max: number): boolean => {
      if (Math.abs(delta) < 1e-9) return origin >= min && origin <= max;
      const a = (min - origin) / delta, b = (max - origin) / delta;
      enter = Math.max(enter, Math.min(a, b));
      leave = Math.min(leave, Math.max(a, b));
      return enter <= leave;
    };
    if (clip(x0, dx, ax, bx) && clip(z0, dz, az, bz)) return true;
  }
  return false;
}

/** Distance from a point to the nearest wall box; positive outside. */
export function wallDistance(x: number, z: number, segments: WallSegment[]): number {
  const halfT = WALL_THICKNESS / 2;
  let best = Infinity;
  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i];
    const ax = s.axis === 'x' ? s.start : s.fixed - halfT;
    const bx = s.axis === 'x' ? s.end : s.fixed + halfT;
    const az = s.axis === 'x' ? s.fixed - halfT : s.start;
    const bz = s.axis === 'x' ? s.fixed + halfT : s.end;
    const cx = x < ax ? ax : x > bx ? bx : x;
    const cz = z < az ? az : z > bz ? bz : z;
    const d = Math.hypot(x - cx, z - cz);
    if (d < best) best = d;
  }
  return best;
}
