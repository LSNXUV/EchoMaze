import { CELL, ITEMS, LAMP_RADIUS, type ItemKind } from './config';
import type { Level } from './level';
import { ECHO_SPEED, visibilityAt, type RevealState } from './visibility';

export interface MinimapEntities {
  hunters: ReadonlyArray<{ x: number; z: number; frozen: boolean }>;
  items: ReadonlyArray<{ x: number; z: number; kind: ItemKind }>;
}

export const EXIT_MARKER_SIZE = 16;
/** Minimap radius shows just slightly beyond the level's maximum echo range. */
export const MINIMAP_RANGE_MULTIPLIER = 1.08;
/** Off-radar directional item indicators appear up to this multiple of max echo range. */
export const MINIMAP_ITEM_EDGE_MULTIPLIER = 1.85;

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

  private drawItemGlyph(x: number, y: number, kind: ItemKind, size: number, alpha = 1): void {
    const { ctx } = this;
    const color = ITEMS[kind].color;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(5, 7, 12, 0.92)';
    ctx.strokeStyle = color;
    ctx.lineWidth = size >= 3.1 ? 1.6 : 1.35;
    ctx.beginPath();
    if (kind === 'freeze') {
      ctx.rect(x - size, y - size, size * 2, size * 2);
    } else if (kind === 'speed') {
      ctx.moveTo(x, y - size * 1.25);
      ctx.lineTo(x + size * 1.12, y + size * 0.95);
      ctx.lineTo(x - size * 1.12, y + size * 0.95);
      ctx.closePath();
    } else {
      ctx.moveTo(x, y - size * 1.15);
      ctx.lineTo(x + size * 1.15, y);
      ctx.lineTo(x, y + size * 1.15);
      ctx.lineTo(x - size * 1.15, y);
      ctx.closePath();
    }
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /** Crisp exit flag with no opaque backing rectangle so wall grid stays unobstructed. */
  private drawExitFlag(x: number, y: number, compact = false): void {
    const { ctx } = this;
    const s = compact ? 0.85 : 1;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    ctx.strokeStyle = '#F8FAFC';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-4, 6);
    ctx.lineTo(-4, -6);
    ctx.stroke();
    ctx.fillStyle = '#F6B756';
    ctx.beginPath();
    ctx.moveTo(-3, -6);
    ctx.lineTo(6, -6);
    ctx.lineTo(3, -2);
    ctx.lineTo(6, 1);
    ctx.lineTo(-3, 1);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#F8FAFC';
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
    const width = canvas.clientWidth || 208;
    const height = canvas.clientHeight || 208;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const cx = width / 2;
    const cy = height / 2;
    const half = Math.min(width, height) / 2;
    const parent = canvas.parentElement;
    const frameSize = parent ? Math.min(parent.clientWidth, parent.clientHeight) : 0;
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
    for (const seg of level.wallSegments) {
      const count = Math.ceil((seg.end - seg.start) / 0.45);
      for (let i = 0; i < count; i += 1) {
        const a = seg.start + (seg.end - seg.start) * i / count;
        const b = seg.start + (seg.end - seg.start) * (i + 1) / count;
        const x = seg.axis === 'x' ? (a + b) / 2 : seg.fixed;
        const z = seg.axis === 'x' ? seg.fixed : (a + b) / 2;
        totalFragments += 1;
        if (Math.hypot(x - px, z - pz) > cullRange) continue;
        const light = visibilityAt(x, z, px, pz, reveal);
        if (light <= 0.01) continue;
        visibleFragments += 1;
        ctx.strokeStyle = `rgba(122,228,242,${Math.min(1, light * 1.35)})`;
        ctx.beginPath();
        ctx.moveTo(
          (seg.axis === 'x' ? a - px : seg.fixed - px) * scale,
          (seg.axis === 'x' ? seg.fixed - pz : a - pz) * scale,
        );
        ctx.lineTo(
          (seg.axis === 'x' ? b - px : seg.fixed - px) * scale,
          (seg.axis === 'x' ? seg.fixed - pz : b - pz) * scale,
        );
        ctx.stroke();
      }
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

    // 1. Out-of-range hunters render as compact attenuated edge blips.
    const inRangeHunters: Array<{ x: number; z: number; frozen: boolean; rx: number; ry: number; worldDist: number }> = [];
    for (const hunter of entities.hunters) {
      const { rx, ry, worldDist } = rotateOffset(hunter.x, hunter.z);
      if (worldDist <= viewRange) {
        inRangeHunters.push({ ...hunter, rx, ry, worldDist });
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
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(sx, sy, 2.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (hunter.frozen) {
        ctx.strokeStyle = '#7DD3FC';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(sx, sy, 4.6, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
      markers.push({
        kind: 'hunter', x: hunter.x, z: hunter.z,
        screenX: sx, screenY: sy, clamped: true, distance: worldDist, edgeIndicator: true,
      });
    }

    // 2. Items: full glyphs inside circle; protruding directional edge pointers within itemEdgeRange.
    const edgeItems: Array<{ kind: ItemKind; x: number; z: number; angle: number; worldDist: number }> = [];
    for (const item of entities.items) {
      const { rx, ry, worldDist } = rotateOffset(item.x, item.z);
      if (worldDist <= viewRange) {
        const projected = projectMapMarker(item.x, item.z, px, pz, yaw, scale, radarRadius - 6);
        const sx = cx + projected.x;
        const sy = cy + projected.y;
        this.drawItemGlyph(sx, sy, item.kind, 3.5, 1);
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
    const pointerInner = bleed >= 6 ? radarRadius + 1.5 : radarRadius - 7;
    const itemPointerOuter = bleed >= 6 ? radarRadius + Math.min(9.5, bleed - 1.5) : radarRadius - 1;
    for (const item of edgeItems) {
      const prox = Math.max(0, Math.min(1, 1 - (item.worldDist - viewRange) / Math.max(1, itemEdgeRange - viewRange)));
      const alpha = 0.52 + 0.48 * prox;
      const color = ITEMS[item.kind].color;
      this.drawRimPointer(cx, cy, item.angle, pointerInner, itemPointerOuter, 4, color, '#05070C', alpha);
      const glyphR = bleed >= 6 ? radarRadius - 6.5 : radarRadius - 12;
      const gx = cx + Math.cos(item.angle) * glyphR;
      const gy = cy + Math.sin(item.angle) * glyphR;
      this.drawItemGlyph(gx, gy, item.kind, 2.6, alpha);
      markers.push({
        kind: item.kind, x: item.x, z: item.z,
        screenX: cx + Math.cos(item.angle) * radarRadius,
        screenY: cy + Math.sin(item.angle) * radarRadius,
        clamped: true, distance: item.worldDist, edgeIndicator: true,
      });
    }

    // 3. In-range hunters (high-contrast active threats inside circle).
    for (const hunter of inRangeHunters) {
      const projected = projectMapMarker(hunter.x, hunter.z, px, pz, yaw, scale, radarRadius - 5);
      const sx = cx + projected.x;
      const sy = cy + projected.y;
      ctx.fillStyle = '#F5C528';
      ctx.strokeStyle = '#05070C';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(sx, sy, 3.9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (hunter.frozen) {
        ctx.strokeStyle = '#7DD3FC';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(sx, sy, 6.2, 0, Math.PI * 2);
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
      const projected = projectMapMarker(ex, ez, px, pz, yaw, scale, radarRadius - 8);
      const sx = cx + projected.x;
      const sy = cy + projected.y;
      this.drawExitFlag(sx, sy, false);
      markers.push({
        kind: 'exit', x: ex, z: ez,
        screenX: sx, screenY: sy, clamped: false, distance: exitVec.worldDist, edgeIndicator: false,
      });
    } else {
      const angle = Math.atan2(exitVec.ry, exitVec.rx);
      const exitInner = bleed >= 6 ? radarRadius + 1.5 : radarRadius - 9;
      const exitOuter = bleed >= 6 ? radarRadius + Math.min(11, bleed - 0.5) : radarRadius - 1;
      // Golden highlight arc right on the circular edge marking exit bearing.
      ctx.save();
      ctx.strokeStyle = 'rgba(246, 183, 86, 0.88)';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, radarRadius - 0.5, angle - 0.16, angle + 0.16);
      ctx.stroke();
      ctx.restore();

      this.drawRimPointer(cx, cy, angle, exitInner, exitOuter, 5.2, '#F6B756', '#05070C', 1);
      const flagR = bleed >= 6 ? radarRadius - 9.5 : radarRadius - 15;
      const fx = cx + Math.cos(angle) * flagR;
      const fy = cy + Math.sin(angle) * flagR;
      this.drawExitFlag(fx, fy, true);
      markers.push({
        kind: 'exit', x: ex, z: ez,
        screenX: cx + Math.cos(angle) * radarRadius,
        screenY: cy + Math.sin(angle) * radarRadius,
        clamped: true, distance: exitVec.worldDist, edgeIndicator: true,
      });
    }

    // 5. Player chevron at center.
    markers.push({
      kind: 'player', x: px, z: pz,
      screenX: cx, screenY: cy, clamped: false, distance: 0, edgeIndicator: false,
    });
    ctx.fillStyle = '#38E8D6';
    ctx.strokeStyle = '#05070C';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx, cy - 7);
    ctx.lineTo(cx + 5, cy + 5);
    ctx.lineTo(cx, cy + 2);
    ctx.lineTo(cx - 5, cy + 5);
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
