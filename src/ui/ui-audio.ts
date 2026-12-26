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

/**
 * Subtle keycap/cavity pitch scale across the 4 difficulty tiers:
 * progressively chunkier, deeper mechanical spacebar thock from 新手 to 困难.
 */
const TIER_PITCH_SCALES = [1.08, 1.0, 0.92, 0.84];

/**
 * Tactile mechanical-keyboard / spacebar procedural UI sound synthesizer.
 *
 * Models the physical acoustics of a heavy lubed PBT mechanical spacebar:
 *  1) Broadband plastic-on-plate impact crack (1.1-3.4 kHz, 3-5 ms half-life)
 *  2) Hollow 6.25u PBT spacebar cavity knock (~340-950 Hz damped resonant modes)
 *  3) Heavy desk / chassis bottom-out thock (175 -> 78 Hz physical punch)
 *  4) Subtle stabilizer top-out rebound (~30-42 ms after bottom-out)
 *
 * Strictly respects global mute state and initializes only on user gesture.
 */
class UiAudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private dryBus: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private lastHoverAt = 0;
  private lastActionAt = 0;
  private suppressed = false;
  private noiseOffsetSeed = 0;

  constructor() {
    onAudioMuteChange((muted) => {
      if (!this.ctx || !this.master) return;
      this.master.gain.setTargetAtTime(muted ? 0 : 0.9, this.ctx.currentTime, 0.02);
    });
  }

  /** Suppresses menu hover/click audio during active 3D gameplay. */
  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
  }

  /** Returns true if a deliberate non-hover UI action sound just fired. */
  recentlyPlayed(windowMs = 48): boolean {
    return performance.now() - this.lastActionAt < windowMs;
  }

  /** Warms up and resumes the AudioContext on a real user gesture (pointerdown/keydown). */
  unlock(): void {
    if (isAudioMuted() || this.suppressed) return;
    this.ensureContext();
  }

  private ensureContext(): AudioContext | null {
    if (isAudioMuted()) return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        const ctx = new Ctor();
        const master = ctx.createGain();
        master.gain.value = isAudioMuted() ? 0 : 0.9;
        master.connect(ctx.destination);

        // Tight limiter prevents clipping when clicking rapidly while keeping transients sharp.
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -7;
        compressor.knee.value = 8;
        compressor.ratio.value = 4.5;
        compressor.attack.value = 0.0015;
        compressor.release.value = 0.07;
        compressor.connect(master);

        const dryBus = ctx.createGain();
        dryBus.gain.value = 1.0;
        dryBus.connect(compressor);

        // Very short, tight dark room reflection so keystrokes stay crisp and grounded.
        const reverbSend = ctx.createGain();
        reverbSend.gain.value = 1.0;
        const convolver = ctx.createConvolver();
        convolver.buffer = this.createRoomImpulse(ctx, 0.24, 4.2);
        const reverbReturn = ctx.createGain();
        reverbReturn.gain.value = 0.2;
        reverbSend.connect(convolver);
        convolver.connect(reverbReturn);
        reverbReturn.connect(compressor);

        this.ctx = ctx;
        this.master = master;
        this.dryBus = dryBus;
        this.reverbSend = reverbSend;
        this.noiseBuffer = this.createNoiseBuffer(ctx, 0.75);
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private createNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let state = 0x5f3759df;
    for (let i = 0; i < length; i += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      data[i] = (state >>> 0) / 2147483648 - 1;
    }
    return buffer;
  }

  private createRoomImpulse(ctx: AudioContext, seconds: number, decay: number): AudioBuffer {
    const rate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(rate * seconds));
    const buffer = ctx.createBuffer(2, length, rate);
    const alpha = 1 - Math.exp((-2 * Math.PI * 2200) / rate);
    for (let ch = 0; ch < 2; ch += 1) {
      const data = buffer.getChannelData(ch);
      let state = ch === 0 ? 0x243f6a88 : 0x85a308d3;
      let lp = 0;
      for (let i = 0; i < length; i += 1) {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        const white = (state >>> 0) / 2147483648 - 1;
        lp += alpha * (white - lp);
        const env = Math.pow(1 - i / length, decay);
        data[i] = lp * env;
      }
    }
    return buffer;
  }

  play(kind: UiSfxKind, stepIndex = 0): void {
    if (isAudioMuted() || (this.suppressed && kind !== 'start')) return;

    if (kind === 'hover') {
      const nowMs = performance.now();
      if (nowMs - this.lastHoverAt < 56) return;
      // Never allocate or force-resume AudioContext on passive pointerover before user gesture.
      if (!this.ctx || this.ctx.state !== 'running') return;
      this.lastHoverAt = nowMs;
      this.trigger(kind, stepIndex, this.ctx);
      return;
    }

    if (kind !== 'victoryTick') {
      this.lastActionAt = performance.now();
    }

    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'running') {
      this.trigger(kind, stepIndex, ctx);
      return;
    }

    const requestedAt = performance.now();
    void ctx
      .resume()
      .then(() => {
        if (performance.now() - requestedAt > 260) return;
        if (isAudioMuted() || (this.suppressed && kind !== 'start')) return;
        if (ctx.state === 'running') this.trigger(kind, stepIndex, ctx);
      })
      .catch(() => {});
  }

  private trigger(kind: UiSfxKind, stepIndex: number, ctx: AudioContext): void {
    if (!this.dryBus || !this.reverbSend) return;
    const t = Math.max(ctx.currentTime, 0.008);

    switch (kind) {
      case 'hover': {
        // Subtle light finger tap on matte PBT keycap (pre-travel touch).
        this.dampedTone(ctx, {
          type: 'sine',
          freqStart: 220,
          freqEnd: 135,
          gain: 0.048,
          attack: 0.001,
          tau: 0.007,
          duration: 0.032,
          start: t,
          reverb: 0.04,
        });
        this.filteredNoise(ctx, {
          filterType: 'bandpass',
          freqStart: 840,
          freqEnd: 620,
          q: 2.0,
          gain: 0.24,
          attack: 0.0008,
          tau: 0.0055,
          duration: 0.024,
          start: t,
        });
        this.filteredNoise(ctx, {
          filterType: 'bandpass',
          freqStart: 2100,
          freqEnd: 1550,
          q: 1.4,
          gain: 0.14,
          attack: 0.0005,
          tau: 0.003,
          duration: 0.015,
          start: t,
        });
        break;
      }

      case 'click': {
        // Signature heavy mechanical spacebar press ("THOCK-tck").
        this.spacebarStroke(ctx, {
          start: t,
          pitchScale: 1.0,
          level: 0.92,
          reboundDelay: 0.036,
          reboundGain: 0.42,
          reverb: 0.1,
        });
        break;
      }

      case 'select': {
        // Chunky mechanical spacebar thock; slightly deeper per difficulty tier.
        const idx = Math.max(0, Math.min(TIER_PITCH_SCALES.length - 1, stepIndex));
        this.spacebarStroke(ctx, {
          start: t,
          pitchScale: TIER_PITCH_SCALES[idx],
          level: 1.02,
          reboundDelay: 0.038,
          reboundGain: 0.46,
          reverb: 0.12,
        });
        break;
      }

      case 'tab': {
        // Snappier 1u mechanical key switch (tighter cavity, quicker rebound).
        this.spacebarStroke(ctx, {
          start: t,
          pitchScale: 1.24,
          level: 0.82,
          reboundDelay: 0.028,
          reboundGain: 0.36,
          reverb: 0.08,
        });
        break;
      }

      case 'navigate': {
        // Decisive mechanical Enter key press.
        this.spacebarStroke(ctx, {
          start: t,
          pitchScale: 0.92,
          level: 1.0,
          reboundDelay: 0.04,
          reboundGain: 0.42,
          reverb: 0.16,
        });
        break;
      }

      case 'back': {
        // Crisp solid Esc / Backspace key press.
        this.spacebarStroke(ctx, {
          start: t,
          pitchScale: 1.06,
          level: 0.86,
          reboundDelay: 0.032,
          reboundGain: 0.36,
          reverb: 0.1,
        });
        break;
      }

      case 'start': {
        // Heavy decisive Spacebar / Enter bottom-out slam + tight desk lock resonance.
        this.spacebarStroke(ctx, {
          start: t,
          pitchScale: 0.85,
          level: 1.15,
          reboundDelay: 0.046,
          reboundGain: 0.46,
          reverb: 0.18,
        });
        this.dampedTone(ctx, {
          type: 'sine',
          freqStart: 118,
          freqEnd: 54,
          gain: 0.16,
          attack: 0.003,
          tau: 0.036,
          duration: 0.15,
          start: t + 0.003,
          reverb: 0.22,
        });
        break;
      }

      case 'victoryTick': {
        // Crisp rapid mechanical key ticks for score counter roll-up.
        const stepScale = 1.26 + Math.min(6, Math.max(0, stepIndex)) * 0.04;
        this.spacebarStroke(ctx, {
          start: t,
          pitchScale: stepScale,
          level: 0.52,
          reboundDelay: 0,
          reboundGain: 0,
          reverb: 0.04,
        });
        break;
      }

      case 'error': {
        // Double heavy dull mechanical key knock (jammed switch).
        this.spacebarStroke(ctx, {
          start: t,
          pitchScale: 0.84,
          level: 0.86,
          reboundDelay: 0,
          reboundGain: 0,
          reverb: 0.1,
          dull: true,
        });
        this.spacebarStroke(ctx, {
          start: t + 0.088,
          pitchScale: 0.72,
          level: 0.94,
          reboundDelay: 0.032,
          reboundGain: 0.28,
          reverb: 0.12,
          dull: true,
        });
        break;
      }
    }
  }

  /**
   * Physical synthesis of a heavy mechanical keyboard spacebar stroke:
   * - Downstroke bottom-out: crisp plastic impact + hollow PBT bar cavity + desk thock
   * - Upstroke rebound: lighter, slightly brighter stabilizer top-out click
   */
  private spacebarStroke(
    ctx: AudioContext,
    opts: {
      start: number;
      pitchScale: number;
      level: number;
      reboundDelay: number;
      reboundGain: number;
      reverb: number;
      dull?: boolean;
    },
  ): void {
    const { start, pitchScale: s, level, reboundDelay, reboundGain, reverb, dull = false } = opts;
    const snapMul = dull ? 0.52 : 1.0;

    // 1. Deep chassis / desk bottom-out thock (gives solid spacebar mass without sounding boomy)
    this.dampedTone(ctx, {
      type: 'sine',
      freqStart: 178 * s,
      freqEnd: 82 * s,
      gain: 0.165 * level,
      attack: 0.0009,
      tau: 0.011,
      duration: 0.052,
      start,
      reverb,
    });

    // 2. Hollow 6.25u PBT spacebar body resonance (woody/plastic cavity knock)
    this.dampedTone(ctx, {
      type: 'triangle',
      freqStart: 420 * s,
      freqEnd: 255 * s,
      gain: 0.085 * level,
      attack: 0.0007,
      tau: 0.0075,
      duration: 0.036,
      start,
      filterStartHz: 1250 * s,
      filterEndHz: 460 * s,
      reverb,
    });
    this.filteredNoise(ctx, {
      filterType: 'bandpass',
      freqStart: 580 * s,
      freqEnd: 430 * s,
      q: 2.5,
      gain: 1.15 * level,
      attack: 0.0006,
      tau: 0.01,
      duration: 0.046,
      start,
      reverb,
    });
    // Secondary hollow bar stabilizer mode (~1040 Hz) — unmistakable spacebar timbre
    this.filteredNoise(ctx, {
      filterType: 'bandpass',
      freqStart: 1060 * s,
      freqEnd: 780 * s,
      q: 2.1,
      gain: 0.85 * level * snapMul,
      attack: 0.0005,
      tau: 0.006,
      duration: 0.03,
      start,
      reverb: reverb * 0.7,
    });

    // 3. Crisp plastic-on-plate impact crack (1.6-3.2 kHz, ultra-short 3.4ms decay)
    this.filteredNoise(ctx, {
      filterType: 'bandpass',
      freqStart: 2550 * s,
      freqEnd: 1620 * s,
      q: 1.1,
      gain: 0.56 * level * snapMul,
      attack: 0.0003,
      tau: 0.0034,
      duration: 0.017,
      start,
      reverb: reverb * 0.4,
    });

    // 4. Stabilizer key-up / top-out rebound ("tck" right after the downstroke "THOCK")
    if (reboundDelay > 0 && reboundGain > 0) {
      const up = start + reboundDelay;
      const g = level * reboundGain;
      this.dampedTone(ctx, {
        type: 'sine',
        freqStart: 215 * s,
        freqEnd: 132 * s,
        gain: 0.095 * g,
        attack: 0.0007,
        tau: 0.006,
        duration: 0.028,
        start: up,
        reverb: reverb * 0.5,
      });
      this.filteredNoise(ctx, {
        filterType: 'bandpass',
        freqStart: 920 * s,
        freqEnd: 710 * s,
        q: 2.3,
        gain: 0.96 * g,
        attack: 0.0005,
        tau: 0.0065,
        duration: 0.03,
        start: up,
        reverb: reverb * 0.5,
      });
      this.filteredNoise(ctx, {
        filterType: 'bandpass',
        freqStart: 2850 * s,
        freqEnd: 2000 * s,
        q: 1.3,
        gain: 0.52 * g * snapMul,
        attack: 0.0003,
        tau: 0.0026,
        duration: 0.013,
        start: up,
      });
    }
  }

  private routeNode(ctx: AudioContext, node: AudioNode, reverbAmount = 0): GainNode | null {
    if (!this.dryBus || !this.reverbSend) return null;
    node.connect(this.dryBus);
    if (reverbAmount > 0) {
      const send = ctx.createGain();
      send.gain.value = reverbAmount;
      node.connect(send);
      send.connect(this.reverbSend);
      return send;
    }
    return null;
  }

  private dampedTone(
    ctx: AudioContext,
    opts: {
      type: OscillatorType;
      freqStart: number;
      freqEnd: number;
      gain: number;
      attack: number;
      tau: number;
      duration: number;
      start: number;
      filterStartHz?: number;
      filterEndHz?: number;
      reverb?: number;
    },
  ): void {
    const peakAt = opts.start + opts.attack;
    const end = opts.start + opts.duration;
    const osc = ctx.createOscillator();
    osc.type = opts.type;
    osc.frequency.setValueAtTime(Math.max(20, opts.freqStart), opts.start);
    if (opts.freqEnd !== opts.freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), end);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, opts.start);
    env.gain.linearRampToValueAtTime(opts.gain, peakAt);
    env.gain.setTargetAtTime(0.0001, peakAt, opts.tau);
    env.gain.setTargetAtTime(0, end, 0.003);

    let filter: BiquadFilterNode | null = null;
    let chain: AudioNode = osc;
    if (opts.filterStartHz) {
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(Math.max(40, opts.filterStartHz), opts.start);
      if (opts.filterEndHz && opts.filterEndHz !== opts.filterStartHz) {
        filter.frequency.exponentialRampToValueAtTime(Math.max(40, opts.filterEndHz), end);
      }
      chain.connect(filter);
      chain = filter;
    }

    chain.connect(env);
    const send = this.routeNode(ctx, env, opts.reverb ?? 0);
    osc.addEventListener(
      'ended',
      () => {
        osc.disconnect();
        filter?.disconnect();
        env.disconnect();
        send?.disconnect();
      },
      { once: true },
    );
    osc.start(opts.start);
    osc.stop(end + 0.02);
  }

  private filteredNoise(
    ctx: AudioContext,
    opts: {
      filterType: 'lowpass' | 'bandpass';
      freqStart: number;
      freqEnd?: number;
      q: number;
      gain: number;
      attack: number;
      tau: number;
      duration: number;
      start: number;
      reverb?: number;
    },
  ): void {
    if (!this.noiseBuffer) return;
    const peakAt = opts.start + opts.attack;
    const end = opts.start + opts.duration;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = opts.filterType;
    filter.frequency.setValueAtTime(Math.max(40, opts.freqStart), opts.start);
    if (opts.freqEnd && opts.freqEnd !== opts.freqStart) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, opts.freqEnd), end);
    }
    filter.Q.setValueAtTime(opts.q, opts.start);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, opts.start);
    env.gain.linearRampToValueAtTime(opts.gain, peakAt);
    env.gain.setTargetAtTime(0.0001, peakAt, opts.tau);
    env.gain.setTargetAtTime(0, end, 0.003);

    src.connect(filter);
    filter.connect(env);
    const send = this.routeNode(ctx, env, opts.reverb ?? 0);
    src.addEventListener(
      'ended',
      () => {
        src.disconnect();
        filter.disconnect();
        env.disconnect();
        send?.disconnect();
      },
      { once: true },
    );

    const maxOffset = Math.max(0, this.noiseBuffer.duration - opts.duration - 0.04);
    const offset = maxOffset > 0 ? ((this.noiseOffsetSeed++ * 0.113) % maxOffset) : 0;
    src.start(opts.start, offset, opts.duration + 0.02);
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

  const onUserGesture = () => {
    uiAudio.unlock();
  };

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
    if (uiAudio.recentlyPlayed(45)) return;
    const explicit = target.getAttribute('data-sfx') as UiSfxKind | null;
    if (explicit) {
      const step = Number(target.getAttribute('data-sfx-step') ?? '0');
      uiAudio.play(explicit, Number.isFinite(step) ? step : 0);
      return;
    }
    // Internal SPA route links play their transition cue in mountRoute without double-clicking.
    if (target instanceof HTMLAnchorElement) {
      const href = target.getAttribute('href') ?? '';
      if (href.startsWith('/')) return;
    }
    if (target.getAttribute('role') === 'tab') {
      uiAudio.play('tab');
    } else if (
      target.matches('.btn-primary, .btn-secondary, .btn-ghost, .btn-danger, .icon-btn, .pill-btn, .btn-pill')
    ) {
      uiAudio.play('click');
    }
  };

  document.addEventListener('pointerdown', onUserGesture, { passive: true, capture: true });
  document.addEventListener('keydown', onUserGesture, { passive: true, capture: true });
  document.addEventListener('pointerover', onPointerOver, { passive: true });
  document.addEventListener('pointerout', onPointerOut, { passive: true });
  document.addEventListener('click', onClick, { passive: true });

  return () => {
    document.removeEventListener('pointerdown', onUserGesture, { capture: true });
    document.removeEventListener('keydown', onUserGesture, { capture: true });
    document.removeEventListener('pointerover', onPointerOver);
    document.removeEventListener('pointerout', onPointerOut);
    document.removeEventListener('click', onClick);
  };
}
