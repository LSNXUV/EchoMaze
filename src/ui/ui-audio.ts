import { isAudioMuted, onAudioMuteChange } from './sound-state';

export type UiSfxKind =
  | 'hover'
  | 'click'
  | 'select'
  | 'tab'
  | 'navigate'
  | 'back'
  | 'start'
  | 'victoryTick'
  | 'error';

const TIER_FREQUENCIES = [523.25, 587.33, 698.46, 880.0]; // C5, D5, F5, A5

/**
 * Tactile sonar-inspired procedural UI sound synthesizer.
 * Strictly respects global mute state and initializes only on user gesture.
 */
class UiAudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private lastHoverAt = 0;
  private suppressed = false;

  constructor() {
    onAudioMuteChange((muted) => {
      if (!this.ctx || !this.master) return;
      this.master.gain.setTargetAtTime(muted ? 0 : 0.72, this.ctx.currentTime, 0.025);
    });
  }

  /** Suppresses menu hover/click audio during active 3D gameplay. */
  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
  }

  private ensureContext(): AudioContext | null {
    if (isAudioMuted() || this.suppressed) return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
        this.master = this.ctx.createGain();
        this.master.gain.value = isAudioMuted() ? 0 : 0.72;
        this.master.connect(this.ctx.destination);
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  play(kind: UiSfxKind, stepIndex = 0): void {
    if (isAudioMuted() || this.suppressed) return;
    if (kind === 'hover') {
      const nowMs = performance.now();
      if (nowMs - this.lastHoverAt < 52) return;
      this.lastHoverAt = nowMs;
    }
    const ctx = this.ensureContext();
    const out = this.master;
    if (!ctx || !out || ctx.state !== 'running') return;
    const t = ctx.currentTime;

    switch (kind) {
      case 'hover': {
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 1320,
          freqEnd: 1680,
          gain: 0.026,
          attack: 0.003,
          decay: 0.042,
          start: t,
        });
        break;
      }
      case 'click': {
        this.tone(ctx, out, {
          type: 'triangle',
          freqStart: 620,
          freqEnd: 310,
          gain: 0.075,
          attack: 0.002,
          decay: 0.055,
          start: t,
        });
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 1440,
          freqEnd: 1080,
          gain: 0.032,
          attack: 0.002,
          decay: 0.045,
          start: t + 0.008,
        });
        break;
      }
      case 'select': {
        const base = TIER_FREQUENCIES[Math.max(0, Math.min(TIER_FREQUENCIES.length - 1, stepIndex))];
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: base,
          freqEnd: base * 1.015,
          gain: 0.07,
          attack: 0.004,
          decay: 0.19,
          start: t,
        });
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: base * 2,
          freqEnd: base * 2.02,
          gain: 0.024,
          attack: 0.005,
          decay: 0.14,
          start: t + 0.015,
        });
        break;
      }
      case 'tab': {
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 780,
          freqEnd: 1040,
          gain: 0.052,
          attack: 0.003,
          decay: 0.095,
          start: t,
        });
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 1170,
          freqEnd: 1560,
          gain: 0.028,
          attack: 0.003,
          decay: 0.085,
          start: t + 0.028,
        });
        break;
      }
      case 'navigate': {
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 420,
          freqEnd: 680,
          gain: 0.058,
          attack: 0.012,
          decay: 0.18,
          start: t,
        });
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 840,
          freqEnd: 1260,
          gain: 0.032,
          attack: 0.014,
          decay: 0.22,
          start: t + 0.035,
        });
        break;
      }
      case 'back': {
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 660,
          freqEnd: 410,
          gain: 0.055,
          attack: 0.006,
          decay: 0.15,
          start: t,
        });
        this.tone(ctx, out, {
          type: 'triangle',
          freqStart: 330,
          freqEnd: 240,
          gain: 0.038,
          attack: 0.008,
          decay: 0.16,
          start: t + 0.025,
        });
        break;
      }
      case 'start': {
        // Deep cinematic sonar ignition pulse
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 138,
          freqEnd: 56,
          gain: 0.16,
          attack: 0.01,
          decay: 0.42,
          start: t,
        });
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 528,
          freqEnd: 792,
          gain: 0.075,
          attack: 0.008,
          decay: 0.36,
          start: t + 0.03,
        });
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 1056,
          freqEnd: 1056,
          gain: 0.038,
          attack: 0.015,
          decay: 0.48,
          start: t + 0.075,
        });
        break;
      }
      case 'victoryTick': {
        this.tone(ctx, out, {
          type: 'sine',
          freqStart: 920 + stepIndex * 30,
          freqEnd: 960 + stepIndex * 30,
          gain: 0.024,
          attack: 0.002,
          decay: 0.036,
          start: t,
        });
        break;
      }
      case 'error': {
        this.tone(ctx, out, {
          type: 'sawtooth',
          freqStart: 210,
          freqEnd: 165,
          gain: 0.048,
          attack: 0.004,
          decay: 0.09,
          start: t,
          filterHz: 620,
        });
        this.tone(ctx, out, {
          type: 'sawtooth',
          freqStart: 175,
          freqEnd: 135,
          gain: 0.045,
          attack: 0.004,
          decay: 0.12,
          start: t + 0.095,
          filterHz: 520,
        });
        break;
      }
    }
  }

  private tone(
    ctx: AudioContext,
    destination: AudioNode,
    opts: {
      type: OscillatorType;
      freqStart: number;
      freqEnd: number;
      gain: number;
      attack: number;
      decay: number;
      start: number;
      filterHz?: number;
    },
  ): void {
    const osc = ctx.createOscillator();
    osc.type = opts.type;
    osc.frequency.setValueAtTime(Math.max(20, opts.freqStart), opts.start);
    if (opts.freqEnd !== opts.freqStart) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(20, opts.freqEnd),
        opts.start + opts.attack + opts.decay,
      );
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, opts.start);
    env.gain.linearRampToValueAtTime(opts.gain, opts.start + opts.attack);
    env.gain.exponentialRampToValueAtTime(0.0001, opts.start + opts.attack + opts.decay);

    let chain: AudioNode = osc;
    if (opts.filterHz) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(opts.filterHz, opts.start);
      chain.connect(filter);
      chain = filter;
    }

    chain.connect(env);
    env.connect(destination);
    osc.start(opts.start);
    osc.stop(opts.start + opts.attack + opts.decay + 0.03);
  }
}

export const uiAudio = new UiAudioEngine();

/**
 * Installs subtle delegated hover/click acoustic feedback for buttons, tabs,
 * and navigation links. Never triggers while gameplay suppresses UI sounds.
 */
export function installDelegatedUiAudio(): () => void {
  let lastHovered: Element | null = null;
  const interactiveSelector =
    'button:not(:disabled), a[href], [role="tab"], .medal-badge, .diff-pill';

  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    const target = event.target instanceof Element ? event.target.closest(interactiveSelector) : null;
    if (!target || target === lastHovered) return;
    lastHovered = target;
    uiAudio.play('hover');
  };

  const onPointerOut = (event: PointerEvent) => {
    if (!lastHovered) return;
    const next = event.relatedTarget instanceof Element ? event.relatedTarget.closest(interactiveSelector) : null;
    if (next !== lastHovered) lastHovered = null;
  };

  const onClick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target.closest(interactiveSelector) : null;
    if (!target) return;
    const explicit = target.getAttribute('data-sfx') as UiSfxKind | null;
    if (explicit) {
      const step = Number(target.getAttribute('data-sfx-step') ?? '0');
      uiAudio.play(explicit, Number.isFinite(step) ? step : 0);
      return;
    }
    if (target.getAttribute('role') === 'tab') {
      uiAudio.play('tab');
    } else if (target.matches('.btn-primary, .btn-secondary, .btn-ghost, .btn-danger, .icon-btn, .pill-btn')) {
      uiAudio.play('click');
    }
  };

  document.addEventListener('pointerover', onPointerOver, { passive: true });
  document.addEventListener('pointerout', onPointerOut, { passive: true });
  document.addEventListener('click', onClick, { passive: true });

  return () => {
    document.removeEventListener('pointerover', onPointerOver);
    document.removeEventListener('pointerout', onPointerOut);
    document.removeEventListener('click', onClick);
  };
}
