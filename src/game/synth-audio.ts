import type { ItemKind } from './config';
import { createAudioCue, type AudioCueKind } from './audio-cues';
import { DEFAULT_MEDIA, MUSIC_LAYERS, freshMediaDefaults, mediaFingerprint, validateMedia, type MediaSettings } from './media-contract';
import { AudioResources } from './audio-resources';

/**
 * Audio engine.
 *
 * Two layers, deliberately separated:
 *
 * - **Sampler layer** — real recorded material (CC0 packs from OpenGameArt:
 *   Kenney's RPG SFX, plus dark ambient beds). This is what makes the game
 *   sound like a place rather than a synthesizer demo.
 * - **Reactive layer** — oscillators and noise that are *driven by game state*
 *   (hunter proximity, heartbeat BPM, echo sweep). No sample library can do
 *   this, because the parameters change every frame.
 *
 * Design rule: the sample layer carries texture, the synth layer carries
 * information. Anything the player needs to *read* from sound stays synthetic
 * so it can be continuous and precisely mapped to state.
 */

interface SampleMap {
  [key: string]: AudioBuffer;
}

const SAMPLE_FILES: Record<string, string> = {
  step0: 'step-0.ogg',
  step1: 'step-1.ogg',
  step2: 'step-2.ogg',
  step3: 'step-3.ogg',
  click: 'click.ogg',
  latch: 'latch.ogg',
  page: 'page.ogg',
  coin: 'pickup-coin.ogg',
  creak: 'creak.ogg',
  cloth: 'cloth.ogg',
  slice: 'slice.ogg',
  doorClose: 'door-close.ogg',
};

export class SynthAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private reverb: ConvolverNode | null = null;
  private started = false;
  private muted = false;

  private samples: SampleMap = {};
  private bedSources: AudioBufferSourceNode[] = [];
  private bedGains: { dark: GainNode; cavern: GainNode; tension: GainNode } | null = null;

  private hunterVoices: Array<{
    osc: OscillatorNode;
    gain: GainNode;
    filter: BiquadFilterNode;
    lastGain: number;
    lastFilter: number;
    lastFreq: number;
  }> = [];
  private readonly topProximities = new Float64Array(4);
  private lastDanger = -1;
  private lastDuckTarget = -1;

  private heartbeatTimer = 0;
  private readonly loadingErrors: string[] = [];
  private readonly scareSources = new Set<AudioScheduledSourceNode>();
  private readonly cueSources = new Set<AudioBufferSourceNode>();
  private readonly cueBuffers = new Map<AudioCueKind, AudioBuffer>();
  private echoCueCount = 0;
  private noiseBuffer: AudioBuffer | null = null;
  private media: MediaSettings = freshMediaDefaults();
  private mediaToken = 0;
  private resources: AudioResources | null = null;
  private resolvedCues: Partial<Record<AudioCueKind, { buffer: AudioBuffer; url: string; fallback: boolean }>> = {};
  private resolvedMusic: Record<string, { url: string; fallback: boolean }> = {};
  private musicEnabled = false;
  private mediaReady: Promise<void> = Promise.resolve();
  private lastCue: { kind: AudioCueKind; url: string; volume: number; duration: number; fallback: boolean } | null = null;

  async start(): Promise<void> {
    if (this.started) {
      if (this.ctx?.state === 'suspended') await this.ctx.resume().catch(() => {});
      return;
    }
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;

    const ctx = new Ctor();
    this.ctx = ctx;
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Autoplay policy: the next gesture resumes it.
      }
    }

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.85;
    this.master.connect(ctx.destination);

    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = this.musicEnabled ? 0.45 : 0;
    this.musicGain.connect(this.master);

    this.sfxGain = ctx.createGain();
    this.sfxGain.gain.value = 0.8;
    this.sfxGain.connect(this.master);

    // Reverb send. Short-ish and dark: a concrete corridor, not a cathedral.
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.makeImpulse(2.2, 2.6);
    const wet = ctx.createGain();
    wet.gain.value = 0.3;
    this.reverb.connect(wet).connect(this.master);

    this.noiseBuffer = this.makeNoiseBuffer(2);
    this.cueBuffer('echo');
    this.cueBuffer('contact');

    this.resources = new AudioResources(ctx, message => {
      if (this.loadingErrors.length >= 24) this.loadingErrors.shift();
      this.loadingErrors.push(`Media ${message}`);
    });
    this.started = true;

    // Preload all configured cues without blocking movement; invalid remote
    // links recover to local defaults. Config completion has a generation guard.
    void this.loadSamples();
    this.mediaReady = this.loadConfiguredMedia(++this.mediaToken);

    this.buildHunterDrones();
  }

  private async loadSamples(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx) return;

    await Promise.all(
      Object.entries(SAMPLE_FILES).map(async ([key, file]) => {
        try {
          const response = await fetch(`audio/${file}`);
          if (!response.ok) { this.loadingErrors.push(`SFX ${file}: HTTP ${response.status}`); return; }
          const data = await response.arrayBuffer();
          this.samples[key] = await ctx.decodeAudioData(data);
        } catch {
          this.loadingErrors.push(`SFX ${file}: decode failed`);
        }
      }),
    );
  }

  configureMedia(value: MediaSettings): void {
    const next = validateMedia(value);
    if (mediaFingerprint(next) === mediaFingerprint(this.media)) return;
    this.media = next;
    this.resolvedCues = {}; this.resolvedMusic = {};
    this.resetAfterScare(); this.stopBeds();
    const token = ++this.mediaToken;
    if (this.started) this.mediaReady = this.loadConfiguredMedia(token);
  }

  private async loadConfiguredMedia(token: number): Promise<void> {
    const loader = this.resources, config = structuredClone(this.media);
    if (!loader) return;
    await Promise.all([
      ...(['echo', 'contact'] as const).map(async kind => {
        const resource = kind === 'echo' ? config.echo : config.death;
        const fallback = kind === 'echo' ? DEFAULT_MEDIA.echo : DEFAULT_MEDIA.death;
        const result = await loader.withFallback(resource.url, fallback.url, 30);
        if (token === this.mediaToken && result.buffer) this.resolvedCues[kind] = { ...result, buffer: result.buffer };
      }),
      this.loadBeds(token, config),
    ]);
  }

  private async loadBeds(token: number, config: MediaSettings): Promise<void> {
    const ctx = this.ctx, music = this.musicGain, loader = this.resources;
    if (!ctx || !music || !loader) return;
    const results = await Promise.all(MUSIC_LAYERS.map(layer =>
      loader.withFallback(config.music[layer].url, DEFAULT_MEDIA.music[layer].url, 300)));
    if (token !== this.mediaToken || !this.started) return;
    this.stopBeds();
    const dark = ctx.createGain(), cavern = ctx.createGain(), tension = ctx.createGain();
    this.bedGains = { dark, cavern, tension };
    [dark, cavern, tension].forEach(gain => gain.connect(music));
    const gains = [cavern, tension, dark];
    MUSIC_LAYERS.forEach((layer, index) => {
      const result = results[index]; this.resolvedMusic[layer] = { url: result.url, fallback: result.fallback };
      if (!result.buffer) return;
      const source = ctx.createBufferSource(); source.buffer = result.buffer; source.loop = true;
      source.connect(gains[index]); source.start(); this.bedSources.push(source);
    });
    this.setDanger(0);
  }

  private stopBeds(): void {
    this.bedSources.forEach(source => { try { source.stop(); } catch { /* ended */ } source.disconnect(); });
    this.bedSources = [];
    if (this.bedGains) Object.values(this.bedGains).forEach(gain => gain.disconnect());
    this.bedGains = null;
    this.lastDanger = -1;
  }

  setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled; this.duck(1);
  }

  /**
   * Crossfade the ambient beds against danger level.
   * @param danger 0 (safe) .. 1 (hunter on top of you)
   */
  setDanger(danger: number): void {
    const beds = this.bedGains;
    const ctx = this.ctx;
    if (!beds || !ctx) return;
    const d = Math.max(0, Math.min(1, danger));
    if (Math.abs(d - this.lastDanger) < 0.002) return;
    this.lastDanger = d;
    const t = ctx.currentTime;

    // The environment is the continuous bed, not a proximity-only cue. Leave
    // it audible at d=0; the drone supports it rather than masking it. Danger
    // gently lowers the environment and introduces the separate chase layer.
    beds.dark.gain.setTargetAtTime(0.18 * (1 - d) * this.media.music.drone.volume, t, 0.6);
    beds.cavern.gain.setTargetAtTime(0.5 * (1 - 0.25 * d) * this.media.music.ambient.volume, t, 0.6);
    beds.tension.gain.setTargetAtTime(0.55 * d * d * this.media.music.tension.volume, t, 0.8);
  }

  private makeImpulse(seconds: number, decay: number): AudioBuffer {
    const ctx = this.ctx!;
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * seconds);
    const buffer = ctx.createBuffer(2, length, rate);
    for (let channel = 0; channel < 2; channel += 1) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < length; i += 1) {
        const t = i / length;
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay);
      }
    }
    return buffer;
  }

  private makeNoiseBuffer(seconds: number): AudioBuffer {
    const ctx = this.ctx!;
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * seconds);
    const buffer = ctx.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  /** One-shot sample playback with optional pitch/level shaping. */
  private playSample(
    key: string,
    opts: { gain?: number; rate?: number; pan?: number; reverb?: number; scare?: boolean; duration?: number } = {},
  ): boolean {
    const ctx = this.ctx;
    const sfx = this.sfxGain;
    if (!ctx || !sfx) return false;

    const buffer = this.samples[key];
    if (!buffer) return false;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = opts.rate ?? 1;

    const gain = ctx.createGain();
    gain.gain.value = opts.gain ?? 0.6;

    let panner: StereoPannerNode | null = null;
    let tail: AudioNode = gain;
    if (opts.pan !== undefined && ctx.createStereoPanner) {
      panner = ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, opts.pan));
      gain.connect(panner);
      tail = panner;
    }

    src.connect(gain);
    tail.connect(sfx);
    let send: GainNode | null = null;
    if (this.reverb && (opts.reverb ?? 0) > 0) {
      send = ctx.createGain();
      send.gain.value = opts.reverb!;
      tail.connect(send).connect(this.reverb);
    }

    src.addEventListener('ended', () => {
      src.disconnect();
      gain.disconnect();
      panner?.disconnect();
      send?.disconnect();
    }, { once: true });

    if (opts.scare) this.trackScareSource(src);
    src.start();
    if (opts.duration) src.stop(ctx.currentTime + opts.duration);
    return true;
  }

  /** Hunter proximity voices: synthetic, because they must track state. */
  private buildHunterDrones(): void {
    const ctx = this.ctx;
    const music = this.musicGain;
    if (!ctx || !music) return;

    for (let i = 0; i < 4; i += 1) {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = 55 + i * 9;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 320;
      filter.Q.value = 2.5;

      const gain = ctx.createGain();
      gain.gain.value = 0;

      osc.connect(filter).connect(gain).connect(music);
      osc.start();
      this.hunterVoices.push({ osc, gain, filter, lastGain: -1, lastFilter: -1, lastFreq: -1 });
    }
  }

  updateHunters(proximities: number[], frozen: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;

    // Route the top-N closest hunters into the 4 voice slots so 5+ hunters (Hard / custom configs)
    // never leave a nearby hunter silent just because its index >= 4.
    const voiceCount = this.hunterVoices.length;
    const top = this.topProximities;
    top.fill(0);
    for (let i = 0; i < proximities.length; i += 1) {
      const p = Math.max(0, Math.min(1, proximities[i] ?? 0));
      if (p <= top[voiceCount - 1]) continue;
      let slot = voiceCount - 1;
      while (slot > 0 && p > top[slot - 1]) {
        top[slot] = top[slot - 1];
        slot -= 1;
      }
      top[slot] = p;
    }

    for (let index = 0; index < voiceCount; index += 1) {
      const voice = this.hunterVoices[index];
      const prox = top[index];
      // Frozen hunters drop to a thin, high, glassy whine — audibly harmless.
      const targetGain = frozen ? 0.02 + prox * 0.04 : 0.02 + prox * 0.3;
      const targetFilter = frozen ? 2200 : 200 + prox * 900;
      const targetFreq = frozen ? (110 + index * 14) * 2 : (55 + index * 9) * (1 + prox * 0.45);
      if (Math.abs(targetGain - voice.lastGain) >= 0.001) {
        voice.lastGain = targetGain;
        voice.gain.gain.setTargetAtTime(targetGain, t, 0.12);
      }
      if (Math.abs(targetFilter - voice.lastFilter) >= 1) {
        voice.lastFilter = targetFilter;
        voice.filter.frequency.setTargetAtTime(targetFilter, t, 0.2);
      }
      if (Math.abs(targetFreq - voice.lastFreq) >= 0.15) {
        voice.lastFreq = targetFreq;
        voice.osc.frequency.setTargetAtTime(targetFreq, t, 0.25);
      }
    }
  }

  updateHeartbeat(delta: number, intensity: number): void {
    if (!this.ctx || intensity <= 0.02) {
      this.heartbeatTimer = 0;
      return;
    }
    // Faster and louder as the hunter closes. 40 bpm floor, 150 bpm peak.
    const bpm = 40 + intensity * 110;
    this.heartbeatTimer -= delta;
    if (this.heartbeatTimer <= 0) {
      this.heartbeatTimer = 60 / bpm;
      this.thump(intensity);
    }
  }

  private thump(intensity: number): void {
    const ctx = this.ctx;
    const sfx = this.sfxGain;
    if (!ctx || !sfx) return;
    const t = ctx.currentTime;

    // Two-part heartbeat: a low body thump plus a soft closing valve click.
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(72, t);
    osc.frequency.exponentialRampToValueAtTime(34, t + 0.16);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.16 + intensity * 0.3, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0006, t + 0.22);

    osc.connect(gain).connect(sfx);
    osc.addEventListener('ended', () => { osc.disconnect(); gain.disconnect(); }, { once: true });
    osc.start(t);
    osc.stop(t + 0.25);
  }

  private cueBuffer(kind: AudioCueKind): AudioBuffer {
    const cached = this.cueBuffers.get(kind);
    if (cached) return cached;
    const cue = createAudioCue(kind, this.ctx!.sampleRate);
    const buffer = this.ctx!.createBuffer(2, cue.channels[0].length, cue.sampleRate);
    cue.channels.forEach((channel, index) => buffer.copyToChannel(channel, index));
    this.cueBuffers.set(kind, buffer);
    return buffer;
  }

  /** Pre-shaped stereo cue: a bounded tail, always through SFX and master. */
  private playCue(kind: AudioCueKind, scare = false): void {
    const ctx = this.ctx, sfx = this.sfxGain;
    if (!ctx || !sfx || !this.started) return;
    const resource = this.resolvedCues[kind];
    const setting = kind === 'echo' ? this.media.echo : this.media.death;
    const source = ctx.createBufferSource(), gain = ctx.createGain();
    source.buffer = resource?.buffer ?? this.cueBuffer(kind);
    gain.gain.value = setting.volume;
    source.connect(gain).connect(sfx);
    this.lastCue = { kind, url: resource?.url ?? `synthetic:${kind}`, volume: setting.volume,
      duration: source.buffer.duration, fallback: resource?.fallback ?? true };
    this.cueSources.add(source);
    if (scare) this.trackScareSource(source);
    source.addEventListener('ended', () => {
      this.cueSources.delete(source);
      source.disconnect(); gain.disconnect();
    }, { once: true });
    source.start(ctx.currentTime);
    source.stop(ctx.currentTime + source.buffer.duration);
  }

  /** Echo: configured scanner sample (uploaded MP3 by default), one trigger. */
  echoPing(): void {
    if (!this.ctx || !this.started) return;
    this.echoCueCount += 1;
    this.playCue('echo');
  }

  /** Item pickup: lighter stow chime when placing an item into the manual belt. */
  pickup(kind: ItemKind): void {
    if (!this.ctx || !this.started) return;

    if (kind === 'freeze') {
      this.playSample('coin', { gain: 0.44, rate: 1.42, reverb: 0.45 });
      this.playSample('page', { gain: 0.24, rate: 1.65, reverb: 0.3 });
    } else if (kind === 'speed') {
      this.playSample('coin', { gain: 0.46, rate: 1.18, reverb: 0.25 });
      this.playSample('cloth', { gain: 0.3, rate: 1.45, reverb: 0.18 });
    } else {
      this.playSample('page', { gain: 0.34, rate: 0.96, reverb: 0.48 });
      this.playSample('coin', { gain: 0.32, rate: 0.78, reverb: 0.4 });
    }
  }

  /** Manual belt selection switch (Tab). */
  switchItem(): void {
    const ctx = this.ctx;
    const sfx = this.sfxGain;
    if (!ctx || !sfx || !this.started) return;
    this.playSample('click', { gain: 0.26, rate: 1.28, reverb: 0.12 });
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, t);
    osc.frequency.exponentialRampToValueAtTime(740, t + 0.042);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.06, t);
    gain.gain.exponentialRampToValueAtTime(0.0004, t + 0.055);
    osc.connect(gain).connect(sfx);
    osc.addEventListener('ended', () => {
      osc.disconnect();
      gain.disconnect();
    }, { once: true });
    osc.start(t);
    osc.stop(t + 0.06);
  }

  /** Dry mechanical click when pressing E with an empty belt. */
  emptyItem(): void {
    if (!this.ctx || !this.started) return;
    this.playSample('click', { gain: 0.2, rate: 0.72, reverb: 0.08 });
  }

  /** Distinct cinematic activation cue when releasing an item manually with E. */
  useItem(kind: ItemKind): void {
    const ctx = this.ctx;
    const sfx = this.sfxGain;
    if (!ctx || !sfx || !this.started) return;
    const t = ctx.currentTime;

    if (kind === 'freeze') {
      this.playSample('slice', { gain: 0.28, rate: 1.75, reverb: 0.65 });
      this.playSample('page', { gain: 0.32, rate: 1.9, reverb: 0.55 });
      // Deep cryo stasis lock + icy crystalline triad
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(118, t);
      sub.frequency.exponentialRampToValueAtTime(42, t + 0.42);
      const subGain = ctx.createGain();
      subGain.gain.setValueAtTime(0.24, t);
      subGain.gain.exponentialRampToValueAtTime(0.0005, t + 0.46);
      sub.connect(subGain).connect(sfx);
      sub.addEventListener('ended', () => { sub.disconnect(); subGain.disconnect(); }, { once: true });
      sub.start(t);
      sub.stop(t + 0.48);

      [1318, 988, 659].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        const start = t + i * 0.045;
        osc.frequency.setValueAtTime(freq, start);
        osc.frequency.exponentialRampToValueAtTime(freq * 0.94, start + 0.5);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.linearRampToValueAtTime(0.085, start + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0004, start + 0.54);
        osc.connect(gain).connect(sfx);
        if (this.reverb) gain.connect(this.reverb);
        osc.addEventListener('ended', () => { osc.disconnect(); gain.disconnect(); }, { once: true });
        osc.start(start);
        osc.stop(start + 0.56);
      });
      return;
    }

    if (kind === 'speed') {
      this.playSample('cloth', { gain: 0.48, rate: 1.75, reverb: 0.35 });
      this.playSample('latch', { gain: 0.34, rate: 1.38, reverb: 0.2 });
      // Rising kinetic overdrive turbine sweep
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(195, t);
      osc.frequency.exponentialRampToValueAtTime(640, t + 0.34);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(420, t);
      filter.frequency.exponentialRampToValueAtTime(2400, t + 0.32);
      filter.Q.value = 2.4;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.16, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0004, t + 0.42);
      osc.connect(filter).connect(gain).connect(sfx);
      if (this.reverb) gain.connect(this.reverb);
      osc.addEventListener('ended', () => { osc.disconnect(); filter.disconnect(); gain.disconnect(); }, { once: true });
      osc.start(t);
      osc.stop(t + 0.44);
      return;
    }

    // phase: ethereal quantum shift warp
    this.playSample('page', { gain: 0.38, rate: 0.72, reverb: 0.7 });
    [310, 316].forEach((baseHz, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(baseHz, t);
      osc.frequency.exponentialRampToValueAtTime(baseHz * (idx === 0 ? 1.92 : 1.98), t + 0.44);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(520, t);
      filter.frequency.exponentialRampToValueAtTime(1680, t + 0.38);
      filter.Q.value = 3.2;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.11, t + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0004, t + 0.58);
      osc.connect(filter).connect(gain).connect(sfx);
      if (this.reverb) gain.connect(this.reverb);
      osc.addEventListener('ended', () => { osc.disconnect(); filter.disconnect(); gain.disconnect(); }, { once: true });
      osc.start(t);
      osc.stop(t + 0.6);
    });
  }

  /** Subtle low exhale/power-down pulse when sprint stamina bottoms out. */
  sprintExhausted(): void {
    const ctx = this.ctx;
    const sfx = this.sfxGain;
    if (!ctx || !sfx || !this.started) return;
    this.playSample('cloth', { gain: 0.16, rate: 0.72, reverb: 0.12 });
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(132, t);
    osc.frequency.exponentialRampToValueAtTime(64, t + 0.18);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.11, t);
    gain.gain.exponentialRampToValueAtTime(0.0004, t + 0.2);
    osc.connect(gain).connect(sfx);
    osc.addEventListener('ended', () => { osc.disconnect(); gain.disconnect(); }, { once: true });
    osc.start(t);
    osc.stop(t + 0.22);
  }

  /** Wall impact: recorded thud scaled by strength. */
  impact(strength = 1): void {
    if (!this.ctx || !this.started) return;
    const played = this.playSample('doorClose', {
      gain: 0.28 * strength,
      rate: 0.85 + Math.random() * 0.2,
      reverb: 0.2,
    });
    if (played) return;

    // Fallback synth thud.
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.16);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.26 * strength, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.22);
    osc.connect(gain).connect(this.sfxGain!);
    osc.addEventListener('ended', () => { osc.disconnect(); gain.disconnect(); }, { once: true });
    osc.start(t);
    osc.stop(t + 0.25);
  }

  /** Footstep: rotates through four recorded steps, pitch follows speed. */
  step(speedFactor: number): void {
    if (!this.ctx || !this.started) return;

    const key = `step${Math.floor(Math.random() * 4)}`;
    const rate = 0.92 + speedFactor * 0.14 + Math.random() * 0.06;
    const ok = this.playSample(key, {
      gain: 0.16 + speedFactor * 0.12,
      rate,
      pan: (Math.random() - 0.5) * 0.35,
      reverb: 0.12,
    });
    if (ok) return;

    // Fallback: filtered noise click.
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const noise = ctx.createBufferSource();
    noise.buffer = this.noiseBuffer ?? this.makeNoiseBuffer(0.09);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 420 + speedFactor * 520;
    filter.Q.value = 2.2;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.055 + speedFactor * 0.05, t);
    gain.gain.exponentialRampToValueAtTime(0.0004, t + 0.09);
    noise.connect(filter).connect(gain).connect(this.sfxGain!);
    noise.addEventListener('ended', () => { noise.disconnect(); filter.disconnect(); gain.disconnect(); }, { once: true });
    noise.start(t);
    noise.stop(t + 0.1);
  }

  private trackScareSource(source: AudioScheduledSourceNode): void {
    this.scareSources.add(source);
    source.addEventListener('ended', () => this.scareSources.delete(source), { once: true });
  }

  /** Retry/menu cannot inherit the previous shock or proximity drone settings. */
  resetAfterScare(): void {
    for (const source of this.scareSources) { try { source.stop(); } catch { /* Already ended. */ } }
    this.scareSources.clear();
    for (const source of this.cueSources) { try { source.stop(); } catch { /* Already ended. */ } }
    this.cueSources.clear();
    this.heartbeatTimer = 0;
    const ctx = this.ctx;
    if (!ctx) return;
    this.hunterVoices.forEach((voice) => {
      voice.lastGain = -1;
      voice.lastFilter = -1;
      voice.lastFreq = -1;
      voice.gain.gain.cancelScheduledValues(ctx.currentTime);
      voice.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
    });
    this.lastDanger = -1;
    this.lastDuckTarget = -1;
    this.setDanger(0);
    this.duck(1);
  }

  private jumpscareCount = 0;

  /** Contact: a brief sharp inharmonic sting with breath, no door-slam sample. */
  jumpscare(): void {
    if (!this.ctx || !this.started) return;
    this.resetAfterScare();
    this.jumpscareCount += 1;
    this.playCue('contact', true);
    this.duck(0.03);
  }

  /** Compatibility entry uses the same bounded contact cue, not a second slam. */
  death(): void {
    this.jumpscare();
  }

  /** Victory: recorded chime plus a rising synthetic major triad. */
  victory(): void {
    const ctx = this.ctx;
    if (!ctx || !this.started) return;

    this.playSample('coin', { gain: 0.5, rate: 1.0, reverb: 0.55 });
    this.playSample('page', { gain: 0.4, rate: 1.2, reverb: 0.4 });

    const t = ctx.currentTime;
    [392, 494, 587, 784].forEach((freq, index) => {
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const gain = ctx.createGain();
      const start = t + index * 0.11;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(0.11, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0004, start + 0.9);
      osc.connect(gain);
      gain.connect(this.sfxGain!);
      if (this.reverb) gain.connect(this.reverb);
      osc.addEventListener('ended', () => { osc.disconnect(); gain.disconnect(); }, { once: true });
      osc.start(start);
      osc.stop(start + 1.0);
    });
  }

  ui(kind: 'hover' | 'click' | 'back' = 'click'): void {
    if (!this.ctx || !this.started) return;
    if (kind === 'click') {
      this.playSample('click', { gain: 0.3, rate: 1.1 });
    } else if (kind === 'back') {
      this.playSample('click', { gain: 0.26, rate: 0.86 });
    } else {
      this.playSample('click', { gain: 0.12, rate: 1.35 });
    }
  }

  /** Alert sting when a hunter first sees the player. */
  alert(): void {
    const ctx = this.ctx;
    if (!ctx || !this.started) return;
    this.playSample('latch', { gain: 0.42, rate: 0.8, reverb: 0.4 });

    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(180, t);
    osc.frequency.exponentialRampToValueAtTime(90, t + 0.4);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 700;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.14, t);
    gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.45);
    osc.connect(filter).connect(gain).connect(this.sfxGain!);
    osc.addEventListener('ended', () => { osc.disconnect(); filter.disconnect(); gain.disconnect(); }, { once: true });
    osc.start(t);
    osc.stop(t + 0.5);
  }

  /**
   * Duck the ambient bed briefly after a pulse so the wave reads clearly
   * against the music. Called every frame with a 0..1 factor.
   */
  duck(amount: number): void {
    const ctx = this.ctx;
    const music = this.musicGain;
    if (!ctx || !music) return;
    const target = this.musicEnabled ? 0.45 * Math.max(0.2, Math.min(1, amount)) : 0;
    if (Math.abs(target - this.lastDuckTarget) < 0.001) return;
    this.lastDuckTarget = target;
    music.gain.setTargetAtTime(target, ctx.currentTime, 0.15);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master) return;
    master.gain.setTargetAtTime(muted ? 0 : 0.85, ctx.currentTime, 0.05);
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /** Read-only audio health data; no control objects escape production. */
  diagnostics(): Record<string, unknown> {
    return {
      contextState: this.ctx?.state ?? 'not-started',
      started: this.started,
      errors: [...this.loadingErrors],
      samples: Object.keys(this.samples).length,
      beds: this.bedSources.length,
      muted: this.muted,
      masterGain: this.master?.gain.value ?? 0,
      echoCueCount: this.echoCueCount,
      cueBuffers: [...this.cueBuffers.keys()],
      cueSources: this.cueSources.size,
      scareSources: this.scareSources.size,
      jumpscareCount: this.jumpscareCount,
      configured: structuredClone(this.media),
      resolvedCues: Object.fromEntries(Object.entries(this.resolvedCues).map(([kind, value]) =>
        [kind, { url: value.url, fallback: value.fallback, duration: value.buffer.duration }])),
      resolvedMusic: structuredClone(this.resolvedMusic),
      resourceCache: this.resources?.diagnostics() ?? { entries: 0, requests: 0 },
      musicEnabled: this.musicEnabled, lastCue: this.lastCue ? { ...this.lastCue } : null,
      musicVolumes: this.bedGains ? Object.fromEntries(Object.entries(this.bedGains).map(([key, gain]) => [key, gain.gain.value])) : {},
    };
  }

  async whenMediaReady(): Promise<void> { await this.mediaReady; }

  dispose(): void {
    this.mediaToken++; this.resources?.dispose(); this.resources = null;
    this.resetAfterScare(); this.stopBeds();
    this.resolvedCues = {}; this.resolvedMusic = {};
    this.hunterVoices.forEach((v) => {
      try {
        v.osc.stop();
      } catch {
        // Already stopped.
      }
    });
    this.hunterVoices = [];
    this.cueBuffers.clear();
    void this.ctx?.close();
    this.started = false;
  }
}
