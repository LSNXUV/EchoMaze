/**
 * Lightweight atmospheric sonar canvas for menu & SPA overlay screens.
 * Draws subtle expanding acoustic wavefronts, faint telemetry grid, and drifting
 * bioluminescent motes. Pauses completely during active 3D gameplay.
 */

interface SonarWave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  speed: number;
  alpha: number;
  warm: boolean;
}

interface DustMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  phase: number;
}

export class AmbientSonarBackdrop {
  private readonly ctx: CanvasRenderingContext2D | null;
  private rafId = 0;
  private active = false;
  private lastTs = 0;
  private pulseCooldown = 0.8;
  private waves: SonarWave[] = [];
  private motes: DustMote[] = [];
  private width = 0;
  private height = 0;
  private pointerX = 0.5;
  private pointerY = 0.42;
  private readonly onResize: () => void;
  private readonly onPointerMove: (e: PointerEvent) => void;
  private readonly onVisibilityChange: () => void;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d');
    this.canvas.classList.add('is-paused');

    this.onResize = () => this.resize();
    window.addEventListener('resize', this.onResize, { passive: true });

    this.onPointerMove = (e: PointerEvent) => {
      if (!this.active || this.width <= 0 || this.height <= 0) return;
      this.pointerX = e.clientX / this.width;
      this.pointerY = e.clientY / this.height;
      document.documentElement.style.setProperty('--pointer-x', `${(this.pointerX * 100).toFixed(1)}%`);
      document.documentElement.style.setProperty('--pointer-y', `${(this.pointerY * 100).toFixed(1)}%`);
    };
    window.addEventListener('pointermove', this.onPointerMove, { passive: true });

    this.onVisibilityChange = () => {
      if (!this.active) return;
      if (document.hidden) {
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = 0;
        }
      } else if (!this.rafId) {
        this.lastTs = performance.now();
        this.rafId = requestAnimationFrame(this.frame);
      }
    };
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    this.resize();
    this.seedMotes();
  }

  private resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.canvas.width = Math.max(1, Math.round(this.width * dpr));
    this.canvas.height = Math.max(1, Math.round(this.height * dpr));
    if (this.ctx) this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private seedMotes(): void {
    this.motes = [];
    for (let i = 0; i < 34; i += 1) {
      this.motes.push({
        x: Math.random() * Math.max(1, this.width),
        y: Math.random() * Math.max(1, this.height),
        vx: (Math.random() - 0.5) * 9,
        vy: -4 - Math.random() * 8,
        size: 0.9 + Math.random() * 1.5,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  /** Trigger a responsive visual sonar burst at normalized or client coordinates. */
  emitWave(clientX?: number, clientY?: number, warm = false): void {
    if (!this.active) return;
    const x = clientX ?? this.width * 0.5;
    const y = clientY ?? this.height * 0.36;
    const maxRadius = Math.hypot(this.width, this.height) * 0.58;
    this.waves.push({
      x,
      y,
      radius: 18,
      maxRadius,
      speed: warm ? 320 : 210,
      alpha: warm ? 0.34 : 0.24,
      warm,
    });
    if (this.waves.length > 7) this.waves.shift();
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.canvas.classList.toggle('is-paused', !active);
    if (active) {
      this.resize();
      this.lastTs = performance.now();
      this.emitWave(this.width * 0.5, this.height * 0.34, false);
      if (!document.hidden) this.rafId = requestAnimationFrame(this.frame);
    } else if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private drawGrid(ctx: CanvasRenderingContext2D, timeSec: number): void {
    const spacing = 64;
    const cols = Math.ceil(this.width / spacing);
    const rows = Math.ceil(this.height / spacing);
    const px = this.pointerX * this.width;
    const py = this.pointerY * this.height;

    ctx.strokeStyle = 'rgba(130, 174, 210, 0.036)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = spacing * 0.5; x < this.width; x += spacing) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, this.height);
    }
    for (let y = spacing * 0.5; y < this.height; y += spacing) {
      ctx.moveTo(0, y);
      ctx.lineTo(this.width, y);
    }
    ctx.stroke();

    // Subtle sonar cross-ticks near pointer or active wavefronts
    const pointerR2 = 230 * 230;
    for (let c = 0; c <= cols; c += 1) {
      const gx = c * spacing + spacing * 0.5;
      for (let r = 0; r <= rows; r += 1) {
        const gy = r * spacing + spacing * 0.5;
        const pdx = gx - px;
        const pdy = gy - py;
        const pd2 = pdx * pdx + pdy * pdy;
        let energy = pd2 < pointerR2 ? (1 - Math.sqrt(pd2) / 230) * 0.35 : 0;
        for (const w of this.waves) {
          const wdx = gx - w.x;
          const wdy = gy - w.y;
          const minR = Math.max(0, w.radius - 48);
          const maxR = w.radius + 48;
          const wd2 = wdx * wdx + wdy * wdy;
          if (wd2 < minR * minR || wd2 > maxR * maxR) continue;
          const band = Math.abs(Math.sqrt(wd2) - w.radius);
          if (band < 48) {
            const crest = (1 - band / 48) * w.alpha * (1 - w.radius / w.maxRadius);
            energy = Math.max(energy, crest * 2.2);
          }
        }
        if (energy <= 0.03) continue;
        const pulse = 0.85 + 0.15 * Math.sin(timeSec * 2 + c * 0.7 + r * 0.5);
        ctx.fillStyle = `rgba(56, 232, 214, ${(Math.min(0.45, energy) * pulse).toFixed(3)})`;
        ctx.fillRect(gx - 1.5, gy - 1.5, 3, 3);
      }
    }
  }

  private frame = (ts: number): void => {
    if (!this.active || document.hidden) {
      this.rafId = 0;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
    this.lastTs = ts;
    const timeSec = ts / 1000;

    this.pulseCooldown -= dt;
    if (this.pulseCooldown <= 0) {
      this.pulseCooldown = 4.6 + Math.random() * 1.8;
      this.emitWave(
        this.width * (0.42 + Math.random() * 0.16),
        this.height * (0.28 + Math.random() * 0.18),
        false,
      );
    }

    const ctx = this.ctx;
    if (ctx) {
      ctx.clearRect(0, 0, this.width, this.height);

      // Soft cursor-reactive nebula glow
      const gx = this.pointerX * this.width;
      const gy = this.pointerY * this.height;
      const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, 340);
      glow.addColorStop(0, 'rgba(56, 232, 214, 0.055)');
      glow.addColorStop(0.55, 'rgba(20, 96, 130, 0.02)');
      glow.addColorStop(1, 'rgba(5, 7, 12, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, this.width, this.height);

      this.drawGrid(ctx, timeSec);

      // Expanding acoustic sonar rings
      for (let i = this.waves.length - 1; i >= 0; i -= 1) {
        const w = this.waves[i];
        w.radius += w.speed * dt;
        const progress = w.radius / w.maxRadius;
        if (progress >= 1) {
          this.waves.splice(i, 1);
          continue;
        }
        const fade = (1 - progress) * (1 - progress) * w.alpha;
        const rgb = w.warm ? '246, 183, 86' : '56, 232, 214';

        ctx.beginPath();
        ctx.arc(w.x, w.y, w.radius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${rgb}, ${fade.toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        if (w.radius > 26) {
          ctx.beginPath();
          ctx.arc(w.x, w.y, w.radius - 18, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(${rgb}, ${(fade * 0.35).toFixed(3)})`;
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
      }

      // Drifting bioluminescent particles
      for (const mote of this.motes) {
        mote.x += mote.vx * dt;
        mote.y += mote.vy * dt;
        if (mote.y < -12) {
          mote.y = this.height + 12;
          mote.x = Math.random() * this.width;
        }
        if (mote.x < -12) mote.x = this.width + 12;
        if (mote.x > this.width + 12) mote.x = -12;
        const shimmer = 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(timeSec * 1.6 + mote.phase));
        ctx.fillStyle = `rgba(124, 247, 236, ${shimmer.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(mote.x, mote.y, mote.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    this.rafId = requestAnimationFrame(this.frame);
  };

  dispose(): void {
    this.setActive(false);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointermove', this.onPointerMove);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }
}
