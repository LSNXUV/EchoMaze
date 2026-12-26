import { CELL, ITEMS, LAMP_RADIUS, type ItemKind } from './config';
import type { Level } from './level';
import { ECHO_SPEED, visibilityAt, type RevealState } from './visibility';

export interface MinimapEntities {
  hunters: ReadonlyArray<{ x: number; z: number; frozen: boolean }>;
  items: ReadonlyArray<{ x: number; z: number; kind: ItemKind }>;
}

/** Minimap radius shows just slightly beyond the level's maximum echo range. */
export const MINIMAP_RANGE_MULTIPLIER = 1.08;
/** Off-radar directional item indicators appear up to this multiple of max echo range. */
export const MINIMAP_ITEM_EDGE_MULTIPLIER = 1.85;

const WALL_BUCKETS = 8;
const WALL_BUCKET_STYLES: readonly string[] = Array.from({ length: WALL_BUCKETS }, (_, i) =>
  `rgba(122,228,242,${((i + 1) / WALL_BUCKETS).toFixed(3)})`,
);

export interface MapMarker {
  kind: 'player' | 'hunter' | 'exit' | ItemKind;
  x: number;
  z: number;
  screenX: number;
  screenY: number;
  clamped: boolean;
  /** World-space straight-line distance from the player in meters. */
  distance?: number;
  /** True when rendered as an edge directional indicator outside radar range. */
  edgeIndicator?: boolean;
}

/** Map rotates around the player. Distant markers clamp to the edge, never vanish. */
export function projectMapMarker(
  x: number, z: number, px: number, pz: number, yaw: number,
  scale: number, radius: number,
): { x: number; y: number; clamped: boolean } {
  const dx = (x - px) * scale, dz = (z - pz) * scale;
  let screenX = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  let screenY = dx * Math.sin(yaw) + dz * Math.cos(yaw);
  const distance = Math.hypot(screenX, screenY);
  const clamped = distance > radius;
  if (clamped) { screenX *= radius / distance; screenY *= radius / distance; }
  return { x: screenX, y: screenY, clamped };
}

/** Circular radar scaled to max echo range; rim indicators protrude cleanly past the edge. */
export class Minimap {
  private readonly ctx: CanvasRenderingContext2D;
  private level: Level | null = null;
  // Cached layout dimensions avoid per-frame clientWidth/clientHeight reads (Forced Synchronous Layout).
  private cachedWidth = 208;
  private cachedHeight = 208;
  private cachedFrameSize = 0;
  private layoutDirty = true;
  private readonly resizeObserver: ResizeObserver | null = null;
  private readonly onWindowResize: () => void;
  // Preallocated per-opacity coordinate buckets eliminate ~300-500 Canvas2D stroke() calls/frame.
  private readonly wallBuckets: number[][] = Array.from({ length: WALL_BUCKETS }, () => []);
  private readonly inRangeHuntersScratch: Array<{ x: number; z: number; frozen: boolean; rx: number; ry: number; worldDist: number }> = [];
  private readonly edgeItemsScratch: Array<{ kind: ItemKind; x: number; z: number; angle: number; worldDist: number }> = [];
  lastDraw = {
    visibleFragments: 0,
    totalFragments: 0,
    hunters: 0,
    items: 0,
    viewRange: 0,
    itemEdgeRange: 0,
    markers: [] as MapMarker[],
  };

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Minimap requires a 2D canvas context');
    this.ctx = ctx;

    this.onWindowResize = () => { this.layoutDirty = true; };
    window.addEventListener('resize', this.onWindowResize, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => { this.layoutDirty = true; });
      this.resizeObserver.observe(canvas);
      if (canvas.parentElement) this.resizeObserver.observe(canvas.parentElement);
    }
  }

  /** Mark cached CSS geometry dirty when the HUD becomes visible after being hidden. */
  invalidateLayout(): void {
    this.layoutDirty = true;
  }

  dispose(): void {
    window.removeEventListener('resize', this.onWindowResize);
    this.resizeObserver?.disconnect();
  }

  setLevel(level: Level): void { this.level = level; }

  private drawRimPointer(
    cx: number, cy: number, angle: number,
    innerR: number, outerR: number, halfWidth: number,
    fill: string, stroke: string, alpha = 1,
  ): void {
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(outerR, 0);
    ctx.lineTo(innerR, -halfWidth);
    ctx.lineTo(innerR + (outerR - innerR) * 0.22, 0);
    ctx.lineTo(innerR, halfWidth);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 0.9;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Borderless high-contrast vector icon for each item (no outer ring/disc):
   * - freeze: 6-point cryo snowflake crystal
   * - speed:  sharp kinetic lightning bolt
   * - phase:  dual intersecting quantum orbital rings + 4-point prism core
   * Compactly scaled to fit cleanly inside corridor cells without obscuring walls.
   */
  private drawItemGlyph(x: number, y: number, kind: ItemKind, iconR: number, alpha = 1): void {
    const { ctx } = this;
    const tight = iconR <= 3.8;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);

    if (kind === 'freeze') {
      // 6-point crystalline snowflake: slim dark edge + sky-blue axes + crisp tip barbs + frost core.
      const strokeSnowflake = (): void => {
        for (let i = 0; i < 3; i += 1) {
          const a = (i * Math.PI) / 3 - Math.PI / 2;
          const dx = Math.cos(a) * iconR;
          const dy = Math.sin(a) * iconR;
          ctx.beginPath();
          ctx.moveTo(-dx, -dy);
          ctx.lineTo(dx, dy);
          ctx.stroke();
        }
      };
      const strokeBarbs = (): void => {
        const stem = iconR * 0.54;
        const tip = iconR * 0.90;
        const spread = 0.46;
        for (let i = 0; i < 6; i += 1) {
          const a = (i * Math.PI) / 3 - Math.PI / 2;
          const bx = Math.cos(a) * stem;
          const by = Math.sin(a) * stem;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a - spread) * tip, Math.sin(a - spread) * tip);
          ctx.lineTo(bx, by);
          ctx.lineTo(Math.cos(a + spread) * tip, Math.sin(a + spread) * tip);
          ctx.stroke();
        }
      };

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Razor-slim dark contour so adjacent walls stay visible.
      ctx.strokeStyle = 'rgba(5, 7, 12, 0.88)';
      ctx.lineWidth = tight ? 1.8 : 2.1;
      strokeSnowflake();
      ctx.lineWidth = tight ? 1.35 : 1.55;
      strokeBarbs();

      // Luminous ice-cyan crystal strokes.
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = tight ? 1.0 : 1.15;
      strokeSnowflake();
      ctx.strokeStyle = '#BAE6FD';
      ctx.lineWidth = tight ? 0.72 : 0.82;
      strokeBarbs();

      // Frost-white core glint.
      ctx.fillStyle = '#F0F9FF';
      ctx.beginPath();
      ctx.arc(0, 0, tight ? 0.85 : 1.0, 0, Math.PI * 2);
      ctx.fill();
    } else if (kind === 'speed') {
      // Pure borderless kinetic lightning bolt with slim dark edge.
      const s = iconR * 1.08;
      ctx.beginPath();
      ctx.moveTo(0.18 * s, -0.98 * s);
      ctx.lineTo(-0.66 * s, 0.10 * s);
      ctx.lineTo(-0.04 * s, 0.10 * s);
      ctx.lineTo(-0.24 * s, 0.98 * s);
      ctx.lineTo(0.68 * s, -0.14 * s);
      ctx.lineTo(0.06 * s, -0.14 * s);
      ctx.closePath();

      ctx.strokeStyle = 'rgba(5, 7, 12, 0.90)';
      ctx.lineWidth = tight ? 1.5 : 1.8;
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.fillStyle = '#FDE68A';
      ctx.fill();
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = tight ? 0.6 : 0.7;
      ctx.stroke();
    } else {
      // Pure borderless quantum phase portal: dual crossed orbital rings + 4-point amethyst prism star.
      const rx = iconR * 1.02;
      const ry = iconR * 0.43;

      const drawOrbit = (angle: number, color: string, width: number): void => {
        ctx.save();
        ctx.rotate(angle);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      };

      const darkW = tight ? 1.65 : 1.95;
      drawOrbit(-0.68, 'rgba(5, 7, 12, 0.88)', darkW);
      drawOrbit(0.68, 'rgba(5, 7, 12, 0.88)', darkW);

      const ringW = tight ? 0.88 : 1.02;
      drawOrbit(-0.68, '#A78BFA', ringW);
      drawOrbit(0.68, '#DDD6FE', ringW);

      // Glowing 4-point amethyst prism star at center.
      const rOuter = iconR * 0.46;
      const rInner = iconR * 0.18;
      ctx.beginPath();
      for (let i = 0; i < 8; i += 1) {
        const r = i % 2 === 0 ? rOuter : rInner;
        const a = (i * Math.PI) / 4;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = '#F5F3FF';
      ctx.fill();
    }

    ctx.restore();
  }

  /**
   * Open-frame golden extraction gate arch + floating beacon crystal (matches 3D exit-gate.glb).
   * Compactly scaled with no opaque backing rectangle so the maze wall grid stays unobstructed.
   */
  private drawExitGate(x: number, y: number, scaleFactor: number): void {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scaleFactor, scaleFactor);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const traceArch = (): void => {
      ctx.beginPath();
      ctx.moveTo(-4.8, 5.0);
      ctx.lineTo(-4.8, -1.9);
      ctx.lineTo(-2.4, -5.0);
      ctx.lineTo(2.4, -5.0);
      ctx.lineTo(4.8, -1.9);
      ctx.lineTo(4.8, 5.0);
      // Compact pylon base feet.
      ctx.moveTo(-5.8, 5.0);
      ctx.lineTo(-3.6, 5.0);
      ctx.moveTo(3.6, 5.0);
      ctx.lineTo(5.8, 5.0);
    };

    // Slim dark edge for contrast without carving out nearby wall lines.
    traceArch();
    ctx.strokeStyle = 'rgba(5, 7, 12, 0.88)';
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Warm golden extraction gate pylons & chamfered overhead arch.
    traceArch();
    ctx.strokeStyle = '#F6B756';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Bright crown highlight along the top bevel.
    ctx.beginPath();
    ctx.moveTo(-2.1, -5.0);
    ctx.lineTo(2.1, -5.0);
    ctx.strokeStyle = '#FEF3C7';
    ctx.lineWidth = 0.95;
    ctx.stroke();

    // Floating 4-point golden beacon crystal inside the open doorway.
    ctx.beginPath();
    ctx.moveTo(0, -2.7);
    ctx.lineTo(1.2, -0.4);
    ctx.lineTo(2.9, 0.5);
    ctx.lineTo(1.2, 1.4);
    ctx.lineTo(0, 3.6);
    ctx.lineTo(-1.2, 1.4);
    ctx.lineTo(-2.9, 0.5);
    ctx.lineTo(-1.2, -0.4);
    ctx.closePath();
    ctx.fillStyle = '#FFFBEB';
    ctx.fill();
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 0.65;
    ctx.stroke();

    ctx.restore();
  }

  draw(px: number, pz: number, yaw: number, reveal: RevealState,
       entities: MinimapEntities = { hunters: [], items: [] }): void {
    const level = this.level;
    if (!level) return;
    const { ctx, canvas } = this;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (this.layoutDirty) {
      const cw = canvas.clientWidth;
      const ch = canvas.clientHeight;
      if (cw > 0 && ch > 0) {
        this.cachedWidth = cw;
        this.cachedHeight = ch;
        const parent = canvas.parentElement;
        this.cachedFrameSize = parent ? Math.min(parent.clientWidth, parent.clientHeight) : 0;
        this.layoutDirty = false;
      }
    }
    const width = this.cachedWidth;
    const height = this.cachedHeight;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const cx = width / 2;
    const cy = height / 2;
    const half = Math.min(width, height) / 2;
    const frameSize = this.cachedFrameSize;
    const hasBleed = frameSize > 0 && frameSize < Math.min(width, height) - 2;
    // The entire circular minimap itself represents the maximum display range.
    const radarRadius = hasBleed ? Math.max(24, frameSize / 2) : Math.max(24, half - 1);
    const bleed = Math.max(0, half - radarRadius);

    // Scale the circle just slightly wider than max echo reach so high-difficulty
    // levels stay legible without excessive pitch-black borders.
    const maxDetectRange = Math.max(
      LAMP_RADIUS,
      reveal.range > 0 ? reveal.range : level.config.pulseRange,
    );
    const mazeDiagonal = Math.hypot(level.cols * CELL, level.rows * CELL);
    const viewRange = Math.max(
      LAMP_RADIUS * 1.25,
      Math.min(maxDetectRange * MINIMAP_RANGE_MULTIPLIER, mazeDiagonal * 0.9),
    );
    const itemEdgeRange = Math.max(viewRange * 1.5, maxDetectRange * MINIMAP_ITEM_EDGE_MULTIPLIER);
    const scale = radarRadius / viewRange;

    // Pure black circular radar interior (no hidden-wall glow, no extra inner rings).
    ctx.fillStyle = '#000000';
    ctx.beginPath();
    ctx.arc(cx, cy, radarRadius, 0, Math.PI * 2);
    ctx.fill();

    let visibleFragments = 0;
    let totalFragments = 0;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radarRadius - 0.75, 0, Math.PI * 2);
    ctx.clip();
    ctx.translate(cx, cy);
    // Camera's forward is (-sin(yaw), -cos(yaw)); this maps it to (0,-1).
    ctx.rotate(yaw);
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    const cullRange = viewRange + 2;
    const cullRangeSq = cullRange * cullRange;
    const lampRadiusSq = LAMP_RADIUS * LAMP_RADIUS;
    const echoActive = reveal.active && reveal.range > 0;
    const echoReach = echoActive ? Math.min(reveal.range, reveal.radius + 0.5) : 0;
    const echoReachSq = echoReach * echoReach;
    const echoOriginX = reveal.originX;
    const echoOriginZ = reveal.originZ;
    const buckets = this.wallBuckets;
    for (let b = 0; b < WALL_BUCKETS; b += 1) buckets[b].length = 0;

    for (const seg of level.wallSegments) {
      const span = seg.end - seg.start;
      const count = Math.ceil(span / 0.45);
      // Fast segment-level AABB cull: skip segments outside radar range OR outside BOTH
      // the player's lamp disc and the active echo wavefront while keeping exact totalFragments.
      const isX = seg.axis === 'x';
      const along = isX ? px : pz;
      const normal = isX ? pz : px;
      const da = Math.max(seg.start - along, 0, along - seg.end);
      const dn = normal - seg.fixed;
      const playerSegD2 = da * da + dn * dn;
      if (playerSegD2 > cullRangeSq) {
        totalFragments += count;
        continue;
      }
      if (playerSegD2 >= lampRadiusSq) {
        if (!echoActive) {
          totalFragments += count;
          continue;
        }
        const eAlong = isX ? echoOriginX : echoOriginZ;
        const eNormal = isX ? echoOriginZ : echoOriginX;
        const eda = Math.max(seg.start - eAlong, 0, eAlong - seg.end);
        const edn = eNormal - seg.fixed;
        if (eda * eda + edn * edn > echoReachSq) {
          totalFragments += count;
          continue;
        }
      }
      const step = span / count;
      for (let i = 0; i < count; i += 1) {
        const a = seg.start + step * i;
        const b = a + step;
        const x = isX ? a + step * 0.5 : seg.fixed;
        const z = isX ? seg.fixed : a + step * 0.5;
        totalFragments += 1;
        const fdx = x - px;
        const fdz = z - pz;
        const fd2 = fdx * fdx + fdz * fdz;
        if (fd2 > cullRangeSq) continue;
        if (fd2 >= lampRadiusSq) {
          if (!echoActive) continue;
          const edx = x - echoOriginX;
          const edz = z - echoOriginZ;
          if (edx * edx + edz * edz > echoReachSq) continue;
        }
        const light = visibilityAt(x, z, px, pz, reveal);
        if (light <= 0.01) continue;
        visibleFragments += 1;
        const alpha = Math.min(1, light * 1.35);
        const bucketIdx = Math.min(WALL_BUCKETS - 1, Math.max(0, Math.floor(alpha * WALL_BUCKETS)));
        const coords = buckets[bucketIdx];
        if (isX) {
          const sy = (seg.fixed - pz) * scale;
          coords.push((a - px) * scale, sy, (b - px) * scale, sy);
        } else {
          const sx = (seg.fixed - px) * scale;
          coords.push(sx, (a - pz) * scale, sx, (b - pz) * scale);
        }
      }
    }

    for (let b = 0; b < WALL_BUCKETS; b += 1) {
      const coords = buckets[b];
      if (coords.length === 0) continue;
      ctx.strokeStyle = WALL_BUCKET_STYLES[b];
      ctx.beginPath();
      for (let i = 0; i < coords.length; i += 4) {
        ctx.moveTo(coords[i], coords[i + 1]);
        ctx.lineTo(coords[i + 2], coords[i + 3]);
      }
      ctx.stroke();
    }
    if (reveal.active && reveal.elapsed * ECHO_SPEED <= reveal.range) {
      const ox = (reveal.originX - px) * scale;
      const oz = (reveal.originZ - pz) * scale;
      const waveR = reveal.radius * scale;
      const progress = reveal.range > 0 ? Math.min(1, reveal.radius / reveal.range) : 0;
      const waveAlpha = Math.max(0.18, 0.65 * (1 - progress * 0.45));
      ctx.strokeStyle = `rgba(56, 232, 214, ${(waveAlpha * 0.34).toFixed(3)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(ox, oz, waveR, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = `rgba(124, 247, 236, ${waveAlpha.toFixed(3)})`;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(ox, oz, waveR, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Outer circular boundary of the minimap itself.
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 232, 214, 0.34)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, radarRadius - 0.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    const cosYaw = Math.cos(yaw);
    const sinYaw = Math.sin(yaw);
    const rotateOffset = (x: number, z: number) => {
      const dx = x - px;
      const dz = z - pz;
      return {
        rx: dx * cosYaw - dz * sinYaw,
        ry: dx * sinYaw + dz * cosYaw,
        worldDist: Math.hypot(dx, dz),
      };
    };

    const markers: MapMarker[] = [];

    // Scale marker footprints cleanly to corridor width & radar radius so icons stay
    // crisp inside cells and never blot out surrounding maze walls (desktop & mobile).
    const cellPx = CELL * scale;
    const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
    const uiScale = clamp(radarRadius / 92, 0.64, 1);
    const itemIconR = clamp(cellPx * 0.42, 3.2, 4.3);
    const edgeItemIconR = clamp(radarRadius * 0.039, 3.0, 3.6);
    const exitScale = clamp(cellPx * 0.072, 0.54, 0.72);
    const edgeExitScale = clamp(radarRadius * 0.0065, 0.48, 0.60);
    const hunterR = clamp(cellPx * 0.30, 2.3, 3.0);
    const edgeHunterR = clamp(radarRadius * 0.025, 1.9, 2.3);

    // 1. Out-of-range hunters render as compact attenuated edge blips.
    const inRangeHunters = this.inRangeHuntersScratch;
    inRangeHunters.length = 0;
    for (const hunter of entities.hunters) {
      const dx = hunter.x - px;
      const dz = hunter.z - pz;
      const rx = dx * cosYaw - dz * sinYaw;
      const ry = dx * sinYaw + dz * cosYaw;
      const worldDist = Math.hypot(dx, dz);
      if (worldDist <= viewRange) {
        inRangeHunters.push({ x: hunter.x, z: hunter.z, frozen: hunter.frozen, rx, ry, worldDist });
        continue;
      }
      const angle = Math.atan2(ry, rx);
      const blipR = radarRadius - 1;
      const sx = cx + Math.cos(angle) * blipR;
      const sy = cy + Math.sin(angle) * blipR;
      const alpha = Math.max(0.38, 0.85 - (worldDist - viewRange) / (viewRange * 2.4));
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#F5C528';
      ctx.strokeStyle = '#05070C';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(sx, sy, edgeHunterR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (hunter.frozen) {
        ctx.strokeStyle = '#7DD3FC';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(sx, sy, edgeHunterR + 1.4, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
      markers.push({
        kind: 'hunter', x: hunter.x, z: hunter.z,
        screenX: sx, screenY: sy, clamped: true, distance: worldDist, edgeIndicator: true,
      });
    }

    // 2. Items: compact borderless glyphs inside corridors; protruding rim pointer + compact glyph within itemEdgeRange.
    const edgeItems = this.edgeItemsScratch;
    edgeItems.length = 0;
    const itemClampR = radarRadius - itemIconR - 2;
    for (const item of entities.items) {
      const dx = item.x - px;
      const dz = item.z - pz;
      const rx = dx * cosYaw - dz * sinYaw;
      const ry = dx * sinYaw + dz * cosYaw;
      const worldDist = Math.hypot(dx, dz);
      if (worldDist <= viewRange) {
        let pxScreen = rx * scale;
        let pyScreen = ry * scale;
        const pDist = worldDist * scale;
        if (pDist > itemClampR) {
          const ratio = itemClampR / pDist;
          pxScreen *= ratio;
          pyScreen *= ratio;
        }
        const sx = cx + pxScreen;
        const sy = cy + pyScreen;
        this.drawItemGlyph(sx, sy, item.kind, itemIconR, 1);
        markers.push({
          kind: item.kind, x: item.x, z: item.z,
          screenX: sx, screenY: sy, clamped: false, distance: worldDist, edgeIndicator: false,
        });
      } else if (worldDist <= itemEdgeRange) {
        edgeItems.push({ kind: item.kind, x: item.x, z: item.z, angle: Math.atan2(ry, rx), worldDist });
      }
    }

    // Draw farthest off-radar items first so closer items sit cleanly on top.
    edgeItems.sort((a, b) => b.worldDist - a.worldDist);
    const pointerInner = bleed >= 6 ? radarRadius + 1.5 : radarRadius - 6.5;
    const itemPointerOuter = bleed >= 6 ? radarRadius + Math.min(8.5, bleed - 1.5) : radarRadius - 1;
    for (const item of edgeItems) {
      const prox = Math.max(0, Math.min(1, 1 - (item.worldDist - viewRange) / Math.max(1, itemEdgeRange - viewRange)));
      const alpha = 0.62 + 0.38 * prox;
      const color = ITEMS[item.kind].color;
      ctx.save();
      ctx.globalAlpha = alpha * 0.85;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.7;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, radarRadius - 0.5, item.angle - 0.085, item.angle + 0.085);
      ctx.stroke();
      ctx.restore();

      this.drawRimPointer(cx, cy, item.angle, pointerInner, itemPointerOuter, 3.2 * uiScale, color, '#05070C', alpha);
      const glyphR = bleed >= 6 ? radarRadius - (edgeItemIconR + 3.0) : radarRadius - (edgeItemIconR + 7.5);
      const gx = cx + Math.cos(item.angle) * glyphR;
      const gy = cy + Math.sin(item.angle) * glyphR;
      this.drawItemGlyph(gx, gy, item.kind, edgeItemIconR, alpha);
      markers.push({
        kind: item.kind, x: item.x, z: item.z,
        screenX: cx + Math.cos(item.angle) * radarRadius,
        screenY: cy + Math.sin(item.angle) * radarRadius,
        clamped: true, distance: item.worldDist, edgeIndicator: true,
      });
    }

    // 3. In-range hunters (high-contrast active threats inside corridors).
    const hunterClampR = radarRadius - hunterR - 2;
    for (const hunter of inRangeHunters) {
      let hxScreen = hunter.rx * scale;
      let hyScreen = hunter.ry * scale;
      const hDist = hunter.worldDist * scale;
      if (hDist > hunterClampR) {
        const ratio = hunterClampR / hDist;
        hxScreen *= ratio;
        hyScreen *= ratio;
      }
      const sx = cx + hxScreen;
      const sy = cy + hyScreen;
      ctx.fillStyle = '#F5C528';
      ctx.strokeStyle = '#05070C';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(sx, sy, hunterR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (hunter.frozen) {
        ctx.strokeStyle = '#7DD3FC';
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.arc(sx, sy, hunterR + 1.6, 0, Math.PI * 2);
        ctx.stroke();
      }
      markers.push({
        kind: 'hunter', x: hunter.x, z: hunter.z,
        screenX: sx, screenY: sy, clamped: false, distance: hunter.worldDist, edgeIndicator: false,
      });
    }

    // 4. Persistent objective marker (ALWAYS shown — inside circle or protruding golden edge beacon).
    const ex = (level.exit.col - (level.cols - 1) / 2) * CELL;
    const ez = (level.exit.row - (level.rows - 1) / 2) * CELL;
    const exitVec = rotateOffset(ex, ez);
    if (exitVec.worldDist <= viewRange) {
      const exitClampR = radarRadius - 6;
      let exScreen = exitVec.rx * scale;
      let eyScreen = exitVec.ry * scale;
      const eDist = exitVec.worldDist * scale;
      if (eDist > exitClampR) {
        const ratio = exitClampR / eDist;
        exScreen *= ratio;
        eyScreen *= ratio;
      }
      const sx = cx + exScreen;
      const sy = cy + eyScreen;
      this.drawExitGate(sx, sy, exitScale);
      markers.push({
        kind: 'exit', x: ex, z: ez,
        screenX: sx, screenY: sy, clamped: false, distance: exitVec.worldDist, edgeIndicator: false,
      });
    } else {
      const angle = Math.atan2(exitVec.ry, exitVec.rx);
      const exitInner = bleed >= 6 ? radarRadius + 1.5 : radarRadius - 8;
      const exitOuter = bleed >= 6 ? radarRadius + Math.min(10, bleed - 0.5) : radarRadius - 1;
      // Golden highlight arc right on the circular edge marking exit bearing.
      ctx.save();
      ctx.strokeStyle = 'rgba(246, 183, 86, 0.88)';
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, radarRadius - 0.5, angle - 0.14, angle + 0.14);
      ctx.stroke();
      ctx.restore();

      this.drawRimPointer(cx, cy, angle, exitInner, exitOuter, 4.3 * uiScale, '#F6B756', '#05070C', 1);
      const gateR = bleed >= 6 ? radarRadius - (edgeExitScale * 5.2 + 3.2) : radarRadius - 11.5;
      const fx = cx + Math.cos(angle) * gateR;
      const fy = cy + Math.sin(angle) * gateR;
      this.drawExitGate(fx, fy, edgeExitScale);
      markers.push({
        kind: 'exit', x: ex, z: ez,
        screenX: cx + Math.cos(angle) * radarRadius,
        screenY: cy + Math.sin(angle) * radarRadius,
        clamped: true, distance: exitVec.worldDist, edgeIndicator: true,
      });
    }

    // 5. Player chevron at center (proportioned to corridor cell).
    markers.push({
      kind: 'player', x: px, z: pz,
      screenX: cx, screenY: cy, clamped: false, distance: 0, edgeIndicator: false,
    });
    const pScale = clamp(cellPx * 0.088, 0.62, 0.84);
    ctx.fillStyle = '#38E8D6';
    ctx.strokeStyle = '#05070C';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 6.4 * pScale);
    ctx.lineTo(cx + 4.6 * pScale, cy + 4.6 * pScale);
    ctx.lineTo(cx, cy + 1.8 * pScale);
    ctx.lineTo(cx - 4.6 * pScale, cy + 4.6 * pScale);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    this.lastDraw = {
      visibleFragments,
      totalFragments,
      hunters: entities.hunters.length,
      items: entities.items.length,
      viewRange,
      itemEdgeRange,
      markers,
    };
  }
}
