import { CELL, type ItemKind } from './config';
import type { Level } from './level';
import { visibilityAt, type RevealState } from './visibility';

export interface MinimapEntities {
  hunters: ReadonlyArray<{ x: number; z: number; frozen: boolean }>;
  items: ReadonlyArray<{ x: number; z: number; kind: ItemKind }>;
}

export const EXIT_MARKER_SIZE = 16;

export interface MapMarker {
  kind: 'player' | 'hunter' | 'exit' | ItemKind;
  x: number;
  z: number;
  screenX: number;
  screenY: number;
  clamped: boolean;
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

/** Wall fragments fade after a pulse; live entity positions remain readable. */
export class Minimap {
  private readonly ctx: CanvasRenderingContext2D;
  private level: Level | null = null;
  lastDraw = { visibleFragments: 0, totalFragments: 0, hunters: 0, items: 0, markers: [] as MapMarker[] };

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Minimap requires a 2D canvas context');
    this.ctx = ctx;
  }

  setLevel(level: Level): void { this.level = level; }

  draw(px: number, pz: number, yaw: number, reveal: RevealState,
       entities: MinimapEntities = { hunters: [], items: [] }): void {
    const level = this.level;
    if (!level) return;
    const { ctx, canvas } = this;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 168;
    const height = canvas.clientHeight || 168;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    const cx = width / 2, cy = height / 2;
    // Stable level-wide scale: only illumination expands, not the map zoom.
    const range = Math.hypot(level.cols * CELL, level.rows * CELL) * 0.6;
    const scale = (Math.min(width, height) / 2 - 9) / range;
    let visibleFragments = 0, totalFragments = 0;

    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, Math.min(width, height) / 2 - 1, 0, Math.PI * 2); ctx.clip();
    ctx.translate(cx, cy);
    // Camera's forward is (-sin(yaw), -cos(yaw)); this maps it to (0,-1).
    ctx.rotate(yaw);
    ctx.lineWidth = 1.3;
    ctx.lineCap = 'butt';
    for (const seg of level.wallSegments) {
      const count = Math.ceil((seg.end - seg.start) / 0.3);
      for (let i = 0; i < count; i += 1) {
        const a = seg.start + (seg.end - seg.start) * i / count;
        const b = seg.start + (seg.end - seg.start) * (i + 1) / count;
        const x = seg.axis === 'x' ? (a + b) / 2 : seg.fixed;
        const z = seg.axis === 'x' ? seg.fixed : (a + b) / 2;
        const light = visibilityAt(x, z, px, pz, reveal);
        totalFragments += 1;
        if (light <= 0.01) continue;
        visibleFragments += 1;
        ctx.strokeStyle = `rgba(122,228,242,${Math.min(1, light * 1.35)})`;
        ctx.beginPath();
        ctx.moveTo((seg.axis === 'x' ? a - px : seg.fixed - px) * scale,
                   (seg.axis === 'x' ? seg.fixed - pz : a - pz) * scale);
        ctx.lineTo((seg.axis === 'x' ? b - px : seg.fixed - px) * scale,
                   (seg.axis === 'x' ? seg.fixed - pz : b - pz) * scale);
        ctx.stroke();
      }
    }
    if (reveal.active && reveal.elapsed * 34 <= reveal.range) {
      ctx.strokeStyle = 'rgba(122,228,242,0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc((reveal.originX - px) * scale, (reveal.originZ - pz) * scale,
        reveal.radius * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    // No gradient underneath hidden walls: the rest of the map is pure black.
    ctx.restore();
    const markers: MapMarker[] = [];
    const markerRadius = Math.min(width, height) / 2 - 8;
    const record = (kind: MapMarker['kind'], x: number, z: number) => {
      // Bigger target flag needs its own padding so its silhouette never clips.
      const radius = kind === 'exit' ? Math.min(width, height) / 2 - 13 : markerRadius;
      const projected = projectMapMarker(x, z, px, pz, yaw, scale, radius);
      const marker = { kind, x, z, screenX: cx + projected.x, screenY: cy + projected.y, clamped: projected.clamped };
      markers.push(marker);
      return marker;
    };
    ctx.lineWidth = 1.4;
    for (const item of entities.items) {
      const marker = record(item.kind, item.x, item.z);
      const x = marker.screenX, y = marker.screenY;
      ctx.fillStyle = '#000000';
      ctx.strokeStyle = '#D4D4D8';
      ctx.beginPath();
      if (item.kind === 'freeze') {
        ctx.rect(x - 3.5, y - 3.5, 7, 7);
      } else if (item.kind === 'speed') {
        ctx.moveTo(x, y - 4.5); ctx.lineTo(x + 4, y + 3.5); ctx.lineTo(x - 4, y + 3.5); ctx.closePath();
      } else {
        ctx.moveTo(x, y - 4); ctx.lineTo(x + 4, y); ctx.lineTo(x, y + 4); ctx.lineTo(x - 4, y); ctx.closePath();
      }
      ctx.fill(); ctx.stroke();
    }
    for (const hunter of entities.hunters) {
      const marker = record('hunter', hunter.x, hunter.z);
      ctx.fillStyle = '#F5C528'; ctx.strokeStyle = '#000000'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(marker.screenX, marker.screenY, 3.9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (hunter.frozen) {
        ctx.strokeStyle = '#F4F4F5'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(marker.screenX, marker.screenY, 6, 0, Math.PI * 2); ctx.stroke();
      }
    }
    // Persistent objective marker. This discloses a target, not hidden walls.
    const ex = (level.exit.col - (level.cols - 1) / 2) * CELL;
    const ez = (level.exit.row - (level.rows - 1) / 2) * CELL;
    const exit = record('exit', ex, ez), x = exit.screenX, y = exit.screenY;
    // No filled/stroked backing rectangle: grid fragments remain unobstructed.
    ctx.strokeStyle = '#F4F4F5'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x - 4, y + 6); ctx.lineTo(x - 4, y - 6); ctx.stroke();
    ctx.fillStyle = '#FF6A2B';
    ctx.beginPath(); ctx.moveTo(x - 3, y - 6); ctx.lineTo(x + 6, y - 6);
    ctx.lineTo(x + 3, y - 2); ctx.lineTo(x + 6, y + 1); ctx.lineTo(x - 3, y + 1); ctx.closePath(); ctx.fill();
    ctx.lineWidth = 0.6; ctx.stroke();
    record('player', px, pz);
    ctx.fillStyle = '#FF6A2B'; ctx.strokeStyle = '#000000'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(cx, cy - 7); ctx.lineTo(cx + 5, cy + 5);
    ctx.lineTo(cx, cy + 2); ctx.lineTo(cx - 5, cy + 5); ctx.closePath(); ctx.fill(); ctx.stroke();
    this.lastDraw = { visibleFragments, totalFragments, hunters: entities.hunters.length, items: entities.items.length, markers };
  }
}
