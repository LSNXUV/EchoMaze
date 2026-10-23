export type AudioCueKind = 'echo' | 'contact';
export interface AudioCue {
  kind: AudioCueKind;
  sampleRate: number;
  duration: number;
  channels: [Float32Array, Float32Array];
}

export const AUDIO_CUE_DURATION = { echo: 0.94, contact: 1.12 } as const;

/** Repeatable texture: previews, spectral tests and the actual game use one DSP. */
function noise(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value ^= value << 13; value ^= value >>> 17; value ^= value << 5;
    return (value >>> 0) / 2147483648 - 1;
  };
}
const tau = Math.PI * 2;
const smooth = (value: number) => {
  const x = Math.max(0, Math.min(1, value));
  return x * x * (3 - 2 * x);
};

/** Struck scanner bell and a bright contact stinger, not copied game samples. */
export function createAudioCue(kind: AudioCueKind, sampleRate: number): AudioCue {
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new RangeError('Audio cue sample rate must be 8000–192000 Hz');
  }
  const duration = AUDIO_CUE_DURATION[kind], count = Math.ceil(duration * sampleRate);
  const dry = new Float32Array(count), left = new Float32Array(count), right = new Float32Array(count);
  const random = noise(kind === 'echo' ? 0x1ec04a2 : 0x61a07b3);
  let phase = 0, secondPhase = 0, thirdPhase = 0;
  let air1 = 0, air2 = 0, air3 = 0, airDc = 0, warmth = 0, dc = 0;
  let biteLow1 = 0, biteLow2 = 0, biteHigh1 = 0, biteHigh2 = 0;
  const dcAlpha = 1 - Math.exp(-tau * 28 / sampleRate);
  for (let i = 0; i < count; i++) {
    const t = i / sampleRate;
    const attack = smooth(t / (kind === 'echo' ? 0.004 : 0.009));
    const release = smooth((duration - t) / 0.14);
    let value: number;
    if (kind === 'echo') {
      // Scanner reference: one struck "donk/ding", not a whistle sweeping down.
      // The brief 210Hz knock leads a stable bell, delayed just 25ms.
      const body = Math.sin(tau * 210 * t) * 0.27 * Math.exp(-t * 29);
      const bellTime = Math.max(0, t - 0.025), bellAttack = smooth(bellTime / 0.004);
      const bell = Math.sin(tau * 760 * bellTime) * 0.52 * Math.exp(-bellTime * 7.4) +
        Math.sin(tau * 1178 * bellTime + 0.08) * 0.2 * Math.exp(-bellTime * 12) +
        Math.sin(tau * 1862 * bellTime + 0.16) * 0.115 * Math.exp(-bellTime * 18) +
        Math.sin(tau * 2721 * bellTime) * 0.045 * Math.exp(-bellTime * 32);
      const alpha = 1 - Math.exp(-tau * 2500 / sampleRate);
      air1 += alpha * (random() - air1); air2 += alpha * (air1 - air2);
      airDc += dcAlpha * (air2 - airDc);
      const strike = (air2 - airDc) * 0.085 * Math.exp(-t * 65);
      value = release * (attack * (body + strike) + bellAttack * bell);
    } else {
      // A short inharmonic shriek over breath/growl. Threat comes from roughness
      // and a quick rise, not increased peak level or a mechanical door slam.
      const hz = 64 + 66 * Math.exp(-t * 3.1) + Math.sin(tau * 12 * t) * 3;
      phase += tau * hz / sampleRate;
      const tension = 1030 + 480 * Math.exp(-t * 6.3) + 27 * Math.sin(tau * 34 * t);
      secondPhase += tau * tension / sampleRate;
      thirdPhase += tau * (tension * 1.109 + 34 * Math.sin(tau * 41 * t)) / sampleRate;
      const grain = random(), alpha = 1 - Math.exp(-tau * 780 / sampleRate);
      air1 += alpha * (grain - air1); air2 += alpha * (air1 - air2); air3 += alpha * (air2 - air3);
      const top = 1 - Math.exp(-tau * 3700 / sampleRate), bottom = 1 - Math.exp(-tau * 520 / sampleRate);
      biteHigh1 += top * (grain - biteHigh1); biteHigh2 += top * (biteHigh1 - biteHigh2);
      biteLow1 += bottom * (grain - biteLow1); biteLow2 += bottom * (biteLow1 - biteLow2);
      const rasp = biteHigh2 - biteLow2;
      const throat = Math.sin(phase) * 0.24 + Math.sin(phase * 2 + 0.4) * 0.11 + Math.sin(phase * 3) * 0.05;
      const tremor = 0.8 + 0.12 * Math.sin(tau * 29 * t) + 0.08 * Math.sin(tau * 47 * t);
      const shriek = (Math.sin(secondPhase + 0.15 * Math.sin(tau * 61 * t)) * 0.32 +
        Math.sin(thirdPhase) * 0.27 + Math.sin(secondPhase * 1.57 + 0.16) * 0.08) * tremor;
      const brightness = smooth(t / 0.012) * Math.exp(-t * 4.6);
      const bodyEnvelope = attack * release * Math.exp(-t * 3.8);
      value = release * brightness * (shriek + rasp * 0.4) + bodyEnvelope * (throat * 0.55 + air3 * 0.45);
    }
    // Preserve the clear attack/mid-high sting, roll off persistent ultrasonic
    // hiss and remove subsonic DC rather than burying both cues under 1kHz.
    const alpha = 1 - Math.exp(-tau * (kind === 'echo' ? 3900 : 3800) / sampleRate);
    warmth += alpha * (value - warmth); dc += dcAlpha * (warmth - dc);
    dry[i] = warmth - dc;
  }
  const delays = kind === 'echo' ? [0.11, 0.22] : [0.053, 0.121];
  const a = Math.round(delays[0] * sampleRate), b = Math.round(delays[1] * sampleRate);
  let peak = 0;
  for (let i = 0; i < count; i++) {
    const fade = smooth((duration - i / sampleRate) / 0.12);
    const first = i >= a ? dry[i - a] : 0, second = i >= b ? dry[i - b] : 0;
    left[i] = (dry[i] + first * 0.14 + second * 0.075) * fade;
    right[i] = (dry[i] + first * 0.075 + second * 0.14) * fade;
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  }
  // Only attenuate, never amplify noise into a loud stinger. Runtime master and
  // SFX mute/gain still apply; no cue connects directly to the destination.
  const gain = Math.min(1, (kind === 'echo' ? 0.5 : 0.62) / Math.max(peak, 0.0001));
  for (const channel of [left, right]) {
    for (let i = 0; i < count; i++) channel[i] *= gain;
    channel[0] = 0; channel[count - 1] = 0;
  }
  return { kind, sampleRate, duration, channels: [left, right] };
}
